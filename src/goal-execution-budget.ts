import { digest, goalHash, id, nat, obj, parse, str, GOAL_MAX_EVENTS } from "./goal-json.js";
import type { GoalExecutionExclusiveCreate, GoalExecutionOperationCapacity } from "./goal-execution-session.js";

/** Host accounting units, NOT token prices, invoice totals or a dollar guarantee. */
export interface GoalExecutionBudgetAmounts {
	readonly requests: number;
	readonly tokens: number;
	readonly tools: number;
	readonly jobs: number;
	readonly concurrency: number;
	readonly costUnits?: number;
}
export type GoalExecutionBudgetUsage = Omit<
	GoalExecutionBudgetAmounts,
	"concurrency"
>;
export type GoalExecutionBudgetPhase =
	| "publishing"
	| "reserved"
	| "starting"
	| "running"
	| "settling"
	| "settled"
	| "unknown";
const scopeBrand: unique symbol = Symbol("goal.execution.budget.scope");
const reservationBrand: unique symbol = Symbol(
	"goal.execution.budget.reservation",
);
export interface GoalExecutionBudgetScope {
	readonly [scopeBrand]: true;
}
export interface GoalExecutionBudgetReservation {
	readonly [reservationBrand]: true;
}
export interface GoalExecutionBudgetRequest {
	readonly operationId: string;
	readonly requestFingerprint: string;
	readonly maximum: GoalExecutionBudgetAmounts;
}
export interface GoalExecutionBudgetStatus {
	readonly operationId: string;
	readonly phase: GoalExecutionBudgetPhase;
	readonly maximum: GoalExecutionBudgetAmounts;
	readonly actual: GoalExecutionBudgetUsage | null;
}
export interface GoalExecutionBudgetRecord extends GoalExecutionBudgetStatus {
	readonly schema: "goal-execution-budget/v1";
	readonly parentId: string;
	readonly scopePath: readonly string[];
	readonly requestFingerprint: string;
	readonly allocationFingerprint: string;
	readonly costQualification: string | null;
	readonly revision: number;
}
export interface GoalExecutionBudgetOptions {
	/** Lifetime bound, 1..GOAL_MAX_EVENTS. Storage may only narrow it.
	 * Host qualification must reconcile all planned operations before consent. */
	readonly maximumOperations?: number;
	/** Original live admission identity; never a deserialized parent record. */
	readonly owner: object;
	readonly epoch: number;
	readonly parentId: string;
	readonly caps: GoalExecutionBudgetAmounts;
	/** An explicit host-qualified unit basis; no implicit conversion from tokens. */
	readonly costQualification?: string;
	readonly stopped: AbortSignal;
	readonly assertLive: (
		owner: GoalExecutionBudgetOptions["owner"],
		epoch: number,
	) => void;
	/** Must atomically create durable evidence, never overwrite or recover authority. */
	readonly createExclusive: GoalExecutionExclusiveCreate<GoalExecutionBudgetRecord>;
	/** Must durably compare-and-swap this original record at expectedRevision. */
	readonly update: (
		record: GoalExecutionBudgetRecord,
		expectedRevision: number,
	) => Promise<void>;
}
export interface GoalExecutionBudget {
	readonly capacity: GoalExecutionOperationCapacity;
	readonly parent: GoalExecutionBudgetScope;
	createTrial(
		id: string,
		caps: GoalExecutionBudgetAmounts,
	): GoalExecutionBudgetScope;
	createAgent(
		trial: GoalExecutionBudgetScope,
		id: string,
		caps: GoalExecutionBudgetAmounts,
	): GoalExecutionBudgetScope;
	/** Synchronous in-memory charging precedes the first durable await. Host-only. */
	reserve(
		scope: GoalExecutionBudgetScope,
		request: GoalExecutionBudgetRequest,
	): Promise<GoalExecutionBudgetReservation>;
	/** One-use durable launch accounting. Never retry a failed start. */
	start(reservation: GoalExecutionBudgetReservation): Promise<void>;
	/** Host calls immediately before each dispatch, with no intervening await.
	 * A status record or a previously resolved start promise is NOT effect authority. */
	assertRunning(reservation: GoalExecutionBudgetReservation): void;
	/** Only a positively known, host-observed outcome can release unused capacity. */
	settle(
		reservation: GoalExecutionBudgetReservation,
		outcome: { readonly kind: "known"; readonly usage: GoalExecutionBudgetUsage },
	): Promise<void>;
	markUnknown(reservation: GoalExecutionBudgetReservation): Promise<void>;
	status(reservation: GoalExecutionBudgetReservation): GoalExecutionBudgetStatus;
	account(
		scope: GoalExecutionBudgetScope,
	): Readonly<{
		caps: GoalExecutionBudgetAmounts;
		charged: GoalExecutionBudgetAmounts;
	}>;
	/** Synchronously closes admission; uncertain allocations are retained. */
	stop(): Promise<void>;
}

type Dimension = keyof GoalExecutionBudgetAmounts;
type MutableAmounts = {
	-readonly [K in keyof GoalExecutionBudgetAmounts]: GoalExecutionBudgetAmounts[K];
};
type Account = {
	token: GoalExecutionBudgetScope;
	kind: "parent" | "trial" | "agent";
	path: readonly string[];
	caps: GoalExecutionBudgetAmounts;
	charged: MutableAmounts;
	ancestors: Account[];
};
type Allocation = {
	token: GoalExecutionBudgetReservation;
	request: GoalExecutionBudgetRequest;
	fingerprint: string;
	account: Account;
	phase: GoalExecutionBudgetPhase;
	actual: GoalExecutionBudgetUsage | null;
	revision: number;
	owned: boolean;
	publicationFailed: boolean;
	tail: Promise<void>;
	ready: Promise<GoalExecutionBudgetReservation>;
};

const originalParents = new WeakMap<object, Set<string>>();

/** Construct once per original parent admission, shared by ALL its trials/agents.
 * Serialized records and cloned handles have no authority; no budget is rehydrated. */
export function createGoalExecutionBudget(
	options: GoalExecutionBudgetOptions,
): GoalExecutionBudget {
	const { owner, epoch, assertLive, createExclusive: suppliedCreate, update, stopped } = options;
	const requestedMaximum = options.maximumOperations ?? GOAL_MAX_EVENTS;
	nat(requestedMaximum);
	if (requestedMaximum < 1 || requestedMaximum > GOAL_MAX_EVENTS)
		throw new Error("Goal execution budget invalid maximumOperations");
	if (owner === null || typeof owner !== "object")
		throw new Error("Goal execution budget original owner required");
	nat(epoch);
	id(options.parentId);
	const parentId = options.parentId;
	if (options.costQualification !== undefined) str(options.costQualification);
	const qualification = options.costQualification ?? null;
	const dimensions: readonly Dimension[] =
		qualification === null
			? ["requests", "tokens", "tools", "jobs", "concurrency"]
			: ["requests", "tokens", "tools", "jobs", "concurrency", "costUnits"];
	const amountShape = Object.fromEntries(dimensions.map((key) => [key, nat]));
	const usageShape = Object.fromEntries(
		dimensions.filter((key) => key !== "concurrency").map((key) => [key, nat]),
	);
	const amounts = (value: unknown) =>
		parse<GoalExecutionBudgetAmounts>(value, obj(amountShape));
	const zero = (): MutableAmounts =>
		Object.fromEntries(dimensions.map((key) => [key, 0])) as MutableAmounts;
	const accounts = new WeakMap<object, Account>();
	const scopes = new Set<string>();
	const reservations = new WeakMap<object, Allocation>();
	const operations = new Map<string, Allocation>();
	let closed = stopped.aborted;
	let unknown = false;
	let stopping: Promise<void> | null = null;

	const live = (): void => {
		if (closed || unknown || stopped.aborted)
			throw new Error("Goal execution budget stopped/UNKNOWN");
		try {
			const result: unknown = assertLive(owner, epoch);
			if (result !== undefined) {
				void Promise.resolve(result).catch(() => undefined); // Observe, never accept async authority.
				throw new Error("Goal execution budget assertLive must be synchronous");
			}
		} catch (error) {
			fence();
			throw error;
		}
		if (closed || unknown || stopped.aborted)
			throw new Error("Goal execution budget stopped/UNKNOWN");
	};
	const lookup = (token: GoalExecutionBudgetReservation): Allocation => {
		const allocation = reservations.get(token);
		if (!allocation)
			throw new Error("Goal execution budget untrusted reservation");
		return allocation;
	};
	const scope = (token: GoalExecutionBudgetScope): Account => {
		const account = accounts.get(token);
		if (!account) throw new Error("Goal execution budget untrusted scope");
		return account;
	};
	const status = (allocation: Allocation): GoalExecutionBudgetStatus =>
		Object.freeze({
			operationId: allocation.request.operationId,
			phase: allocation.phase,
			maximum: allocation.request.maximum,
			actual: allocation.actual,
		});
	const record = (
		allocation: Allocation,
		phase = allocation.phase,
	): GoalExecutionBudgetRecord =>
		Object.freeze({
			...status(allocation),
			phase,
			schema: "goal-execution-budget/v1",
			parentId,
			scopePath: allocation.account.path,
			requestFingerprint: allocation.request.requestFingerprint,
			allocationFingerprint: allocation.fingerprint,
			costQualification: qualification,
			revision: allocation.revision,
		});
	const fence = (): void => {
		unknown = true;
		for (const allocation of operations.values()) {
			if (allocation.phase !== "settled") allocation.phase = "unknown";
		}
	};
	const publish = (
		allocation: Allocation,
		phase = allocation.phase,
	): Promise<void> => {
		if (!allocation.owned || allocation.publicationFailed)
			return Promise.reject(
				new Error("Goal execution budget record not originally owned"),
			);
		const previous = allocation.revision++;
		const next = record(allocation, phase);
		const work = allocation.tail.then(async () => {
			const result: unknown = await update(next, previous);
			if (result !== undefined)
				throw new Error("Goal execution budget durable update must resolve void");
		});
		allocation.tail = work;
		void work.catch(() => {
			allocation.publicationFailed = true;
			fence();
		});
		return work;
	};
	const makeAccount = (
		kind: Account["kind"],
		name: string,
		caps: GoalExecutionBudgetAmounts,
		parent?: Account,
	): Account => {
		id(name);
		const path = Object.freeze([...(parent?.path ?? []), name]);
		const key = JSON.stringify(path);
		if (scopes.has(key))
			throw new Error("Goal execution budget scope already exists");
		const validated = amounts(caps);
		if (parent && dimensions.some((key) => validated[key]! > parent.caps[key]!))
			throw new Error("Goal execution budget child cap exceeds parent");
		const token = Object.freeze({}) as GoalExecutionBudgetScope;
		const account: Account = {
			token,
			kind,
			path,
			caps: validated,
			charged: zero(),
			ancestors: [],
		};
		account.ancestors = [...(parent?.ancestors ?? []), account];
		accounts.set(token, account);
		scopes.add(key);
		return account;
	};
	const parent = makeAccount("parent", parentId, options.caps);
	const original = originalParents.get(owner) ?? new Set<string>();
	if (original.has(parentId))
		throw new Error(
			"Goal execution budget original parent already registered; cannot reopen",
		);
	const bindOriginal = suppliedCreate.bindOriginal;
	const createExclusive = bindOriginal === undefined ? suppliedCreate : bindOriginal(owner);
	if (typeof createExclusive !== "function") {
		void Promise.resolve(createExclusive).catch(() => undefined);
		throw new Error("Goal execution budget original storage binding must be synchronous");
	}
	const storageCapacity = createExclusive.capacity;
	const maximumOperations = Math.min(requestedMaximum, storageCapacity?.maximumOperations ?? GOAL_MAX_EVENTS);
	nat(maximumOperations);
	if (maximumOperations < 1)
		throw new Error("Goal execution budget invalid storage operation capacity");
	original.add(parentId);
	originalParents.set(owner, original);

	const api: GoalExecutionBudget = {
		capacity: Object.freeze({
			maximumOperations,
			get admittedOperations() { return operations.size; },
		}),
		parent: parent.token,
		createTrial(name, caps) {
			live();
			return makeAccount("trial", name, caps, parent).token;
		},
		createAgent(trial, name, caps) {
			live();
			const account = scope(trial);
			if (account.kind !== "trial")
				throw new Error(
					"Goal execution budget agent requires original trial scope",
				);
			return makeAccount("agent", name, caps, account).token;
		},
		reserve(token, input) {
			const account = scope(token);
			const request = parse<GoalExecutionBudgetRequest>(
				input,
				obj({
					operationId: id,
					requestFingerprint: digest,
					maximum: obj(amountShape),
				}),
			);
			if (request.maximum.requests < 1 || request.maximum.concurrency < 1)
				throw new Error(
					"Goal execution budget reservation requires request and concurrency capacity",
				);
			const fingerprint = goalHash({
				scopePath: account.path,
				request,
				qualification,
			});
			const existing = operations.get(request.operationId);
			if (existing) {
				if (existing.fingerprint !== fingerprint) {
					fence();
					throw new Error("Goal execution budget operation collision; UNKNOWN");
				}
				// This is a read of the original allocation, never another start or refund.
				return existing.ready;
			}
			live();
			if (operations.size >= maximumOperations ||
				(storageCapacity && storageCapacity.admittedOperations >= storageCapacity.maximumOperations))
				throw new Error("Goal execution budget operation capacity exhausted");
			for (const ancestor of account.ancestors) {
				for (const key of dimensions) {
					if (request.maximum[key]! > ancestor.caps[key]! - ancestor.charged[key]!)
						throw new Error("Goal execution budget exhausted");
				}
			}
			// No user callback or await between checking every ancestor and charging all.
			for (const ancestor of account.ancestors)
				for (const key of dimensions)
					ancestor.charged[key]! += request.maximum[key]!;
			const reservation = Object.freeze({}) as GoalExecutionBudgetReservation;
			const allocation: Allocation = {
				token: reservation,
				request,
				fingerprint,
				account,
				phase: "publishing",
				actual: null,
				revision: 0,
				owned: false,
				publicationFailed: false,
				tail: Promise.resolve(),
				ready: Promise.resolve(reservation),
			};
			reservations.set(reservation, allocation);
			operations.set(request.operationId, allocation);
			const initial = record(allocation);
			const work = Promise.resolve().then(async () => {
				try {
					if ((await createExclusive(initial)) !== "created")
						throw new Error("Goal execution budget durable collision");
					allocation.owned = true;
				} catch (error) {
					allocation.publicationFailed = true;
					throw error;
				}
			});
			allocation.tail = work;
			allocation.ready = work
				.then(() => {
					live();
					if (allocation.phase !== "publishing")
						throw new Error("Goal execution budget reservation UNKNOWN");
					allocation.phase = "reserved";
					return reservation;
				})
				.catch((error) => {
					fence();
					throw error;
				});
			return allocation.ready;
		},
		async start(token) {
			const allocation = lookup(token);
			try {
				live();
				if (allocation.phase !== "reserved")
					throw new Error("Goal execution budget reservation cannot start twice");
				allocation.phase = "starting"; // Consumed synchronously before publication.
				await publish(allocation, "running");
				live();
				if (allocation.phase !== "starting")
					throw new Error("Goal execution budget start UNKNOWN");
				allocation.phase = "running";
			} catch (error) {
				fence();
				throw error;
			}
		},
		assertRunning(token) {
			const allocation = lookup(token);
			live();
			if (allocation.phase !== "running")
				throw new Error("Goal execution budget allocation not running");
		},
		async settle(token, input) {
			const allocation = lookup(token);
			// Invalid/duplicate outcomes never release a charge, even on a live owner.
			try {
				live();
				if (allocation.phase !== "running")
					throw new Error("Goal execution budget outcome not settleable");
				const outcome = parse<{ kind: "known"; usage: GoalExecutionBudgetUsage }>(
					input,
					obj({
						kind: (value) => {
							if (value !== "known")
								throw new Error("Goal execution budget outcome uncertain");
						},
						usage: obj(usageShape),
					}),
				);
				for (const key of dimensions) {
					if (
						key !== "concurrency" &&
						outcome.usage[key]! > allocation.request.maximum[key]!
					)
						throw new Error("Goal execution budget observed overage; UNKNOWN");
				}
				allocation.phase = "settling";
				// Publish the intended known result first; no capacity is released yet.
				allocation.actual = outcome.usage;
				await publish(allocation, "settled");
				live();
				if (allocation.phase !== "settling")
					throw new Error("Goal execution budget settlement UNKNOWN");
				for (const ancestor of allocation.account.ancestors) {
					for (const key of dimensions) {
						const actual = key === "concurrency" ? 0 : outcome.usage[key]!;
						ancestor.charged[key]! -= allocation.request.maximum[key]! - actual;
					}
				}
				allocation.phase = "settled";
			} catch (error) {
				fence();
				throw error;
			}
		},
		async markUnknown(token) {
			const allocation = lookup(token);
			if (allocation.phase === "settled")
				throw new Error("Goal execution budget already settled");
			fence();
			if (allocation.owned) await publish(allocation);
		},
		status(token) {
			return status(lookup(token));
		},
		account(token) {
			const account = scope(token);
			return Object.freeze({
				caps: account.caps,
				charged: Object.freeze({ ...account.charged }),
			});
		},
		stop() {
			if (stopping) return stopping;
			closed = true;
			const writes: Promise<void>[] = [];
			for (const allocation of operations.values()) {
				if (allocation.phase === "settled" || allocation.publicationFailed) continue;
				allocation.phase = "unknown";
				if (allocation.owned) writes.push(publish(allocation));
				else {
					// Join admitted creation, never arbitrary driver/UI work.
					writes.push(allocation.tail.then(() => {
						if (allocation.owned && !allocation.publicationFailed) return publish(allocation);
					}, () => undefined));
				}
			}
			stopping = Promise.allSettled(writes).then(results => {
				const failure = results.find(result => result.status === "rejected");
				if (failure?.status === "rejected") throw failure.reason;
			});
			return stopping;
		},
	};
	stopped.addEventListener(
		"abort",
		() => {
			void api.stop().catch(() => fence());
		},
		{ once: true },
	);
	return Object.freeze(api);
}
