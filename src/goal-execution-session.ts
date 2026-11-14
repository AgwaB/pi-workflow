import {
	arr,
	digest,
	goalHash,
	id,
	nat,
	obj,
	one,
	parse,
	parseGoalJsonTextWithCanonical,
	goalJson,
	GOAL_MAX_EVENTS,
} from "./goal-json.js";

export type GoalExecutionPhase =
	| "requested"
	| "capturing"
	| "waiting-approval"
	| "approved"
	| "running"
	| "settled"
	| "denied"
	| "revoked"
	| "unknown";
/** Identity-only host reference: deliberately no inspectable/serialized properties. */
export type GoalExecutionHostReference = object;
export interface GoalExecutionProfile {
	readonly id: string;
	readonly kind: "offline" | "paid";
	readonly profileHash: string;
}
export interface GoalExecutionSubmission {
	readonly operationId: string;
	readonly profileId: string;
	readonly expectedCandidateHash: string;
}
export interface GoalExecutionRequest extends GoalExecutionSubmission {
	readonly requestFingerprint: string;
}
export interface GoalExecutionIdentity {
	readonly operationId: string;
	readonly requestFingerprint: string;
}
/** Host commitment to immutable captured inputs. Hashes alone never restore authority. */
export interface GoalExecutionSnapshot {
	readonly candidateHash: string;
	readonly profileHash: string;
	readonly snapshotHash: string;
}
export interface GoalExecutionStatus extends GoalExecutionIdentity {
	readonly phase: GoalExecutionPhase;
	readonly acknowledged: boolean;
	readonly snapshotHash: string | null;
	readonly reason: string | null;
}
export interface GoalExecutionRecord extends GoalExecutionStatus {
	readonly schema: "goal-execution-session/v1";
	readonly ownerId: string;
	readonly epoch: number;
	readonly revision: number;
	readonly request: GoalExecutionRequest;
	readonly profile: GoalExecutionProfile;
	readonly snapshot: GoalExecutionSnapshot | null;
}
const approvalBrand: unique symbol = Symbol("goal.execution.approval");
export interface GoalExecutionApproval {
	readonly [approvalBrand]: true;
}
export interface GoalExecutionApprovalPrompt {
	readonly ownerId: string;
	readonly epoch: number;
	readonly request: GoalExecutionRequest;
	readonly profile: GoalExecutionProfile;
	readonly snapshot: GoalExecutionSnapshot;
}
export type GoalExecutionData =
	| null
	| boolean
	| string
	| number
	| readonly GoalExecutionData[]
	| { readonly [key: string]: GoalExecutionData };
export type GoalExecutionDriverOutcome =
	| { readonly kind: "known"; readonly output: unknown }
	| { readonly kind: "unknown" };
/** Lifetime admission, not concurrency. IDs are never evicted to create room.
 * Host qualification must reconcile the complete plan, not omit experiments. */
export interface GoalExecutionOperationCapacity {
	readonly maximumOperations: number;
	readonly admittedOperations: number;
}
export interface GoalExecutionExclusiveCreate<Record> {
	(record: Record): Promise<"created" | "collision">;
	readonly capacity?: GoalExecutionOperationCapacity;
	/** Storage may bind an initially empty namespace exclusively to this host.
	 * The returned private port is not serialized or exposed to actors. */
	readonly bindOriginal?: (owner: GoalExecutionHostReference) => GoalExecutionExclusiveCreate<Record>;
}
export interface GoalExecutionSessionOptions {
	/** 1..GOAL_MAX_EVENTS; a storage bound may only narrow it. */
	readonly maximumOperations?: number;
	readonly ownerId: string;
	readonly owner: GoalExecutionHostReference;
	readonly epoch: number;
	readonly stopped: AbortSignal;
	readonly profiles: readonly GoalExecutionProfile[];
	/** Synchronous original-host lease/epoch check, not a serialized approval flag. */
	readonly assertLive: (
		owner: GoalExecutionHostReference,
		epoch: number,
	) => void;
	/** Host must finish immutable input capture, not merely compute an optimistic hash. */
	readonly captureSnapshot: (
		request: GoalExecutionRequest,
		profile: GoalExecutionProfile,
		signal: AbortSignal,
	) => Promise<GoalExecutionSnapshot>;
	readonly assertSnapshotCurrent: (
		snapshot: GoalExecutionSnapshot,
		request: GoalExecutionRequest,
		profile: GoalExecutionProfile,
	) => Promise<void>;
	/** Optional original admission authority, offline only. Absence denies offline release. */
	readonly assertOfflineAuthority?: (
		snapshot: GoalExecutionSnapshot,
		profile: GoalExecutionProfile,
	) => void;
	/** Optional TRUSTED host UI port. Never register/expose this or its token as a worker tool.
	 * This module installs no UI and does not turn a model decision into human consent. */
	readonly presentApproval?: (
		prompt: GoalExecutionApprovalPrompt,
		capability: GoalExecutionApproval,
	) => Promise<void> | void;
	/** Fixed trusted host driver. Candidate code, serialized records and outputs are data. */
	readonly driver: (
		input: Readonly<{
			request: GoalExecutionRequest;
			profile: GoalExecutionProfile;
			snapshot: GoalExecutionSnapshot;
			signal: AbortSignal;
		}>,
	) => Promise<GoalExecutionDriverOutcome>;
	/** Durable exclusive create; existing evidence is UNKNOWN, never recovered authority. */
	readonly createExclusive: GoalExecutionExclusiveCreate<GoalExecutionRecord>;
	/** Durable CAS against the last revision. An ambiguous publication must reject. */
	readonly update: (
		record: GoalExecutionRecord,
		expectedRevision: number,
	) => Promise<void>;
}
export interface GoalExecutionSession {
	readonly capacity: GoalExecutionOperationCapacity;
	/** Fast durable reservation only. origin must be the original authenticated peer object. */
	request(
		input: GoalExecutionRequest,
		origin: GoalExecutionHostReference,
	): Promise<GoalExecutionStatus>;
	/** TRUSTED channel ACK hook, never a JSON argument or tool. Requires that exact peer. */
	acknowledgeSubmission(
		origin: GoalExecutionHostReference,
		identity: GoalExecutionIdentity,
	): GoalExecutionStatus;
	/** Host scheduler only, OUTSIDE onRequest. Captures/runs at most once per operation. */
	advance(identity: GoalExecutionIdentity): Promise<GoalExecutionStatus>;
	/** Host scheduler may offer the committed snapshot to its installed trusted UI port. */
	offerApproval(identity: GoalExecutionIdentity): Promise<GoalExecutionStatus>;
	/** Original UI handler only. Token is consumed synchronously, before all awaits. */
	decideApproval(
		capability: GoalExecutionApproval,
		decision: "approve" | "deny",
	): Promise<GoalExecutionStatus>;
	status(identity: GoalExecutionIdentity): GoalExecutionStatus;
	/** Settled bounded immutable JSON only, never an approval or execution capability. */
	result(identity: GoalExecutionIdentity): GoalExecutionData;
	/** Synchronously revokes pending work and signals launched drivers; no replay/refund. */
	stop(): Promise<void>;
}

const submissionCheck = obj({
	operationId: id,
	profileId: id,
	expectedCandidateHash: digest,
});
const requestCheck = obj({
	operationId: id,
	profileId: id,
	expectedCandidateHash: digest,
	requestFingerprint: digest,
});
const identityCheck = obj({ operationId: id, requestFingerprint: digest });
const snapshotCheck = obj({
	candidateHash: digest,
	profileHash: digest,
	snapshotHash: digest,
});
const profileCheck = obj({
	id,
	kind: one("offline", "paid"),
	profileHash: digest,
});
export function goalExecutionRequestFingerprint(
	input: GoalExecutionSubmission,
): string {
	const submission = parse<GoalExecutionSubmission>(input, submissionCheck);
	return goalHash({ domain: "goal-execution-request/v1", submission });
}

type Operation = {
	request: GoalExecutionRequest;
	profile: GoalExecutionProfile;
	origin: object;
	phase: GoalExecutionPhase;
	acknowledged: boolean;
	snapshot: GoalExecutionSnapshot | null;
	reason: string | null;
	revision: number;
	owned: boolean;
	publicationFailed: boolean;
	approvalOffered: boolean;
	approval: GoalExecutionApproval | null;
	approvalCommitted: boolean;
	launched: boolean;
	output: GoalExecutionData;
	tail: Promise<void>;
	reservation: Promise<GoalExecutionStatus>;
	work: Promise<GoalExecutionStatus> | null;
};
type Approval = {
	operation: Operation;
	owner: object;
	epoch: number;
	snapshot: GoalExecutionSnapshot;
	signal: AbortSignal;
};
const terminal = (phase: GoalExecutionPhase) =>
	["settled", "denied", "revoked", "unknown"].includes(phase);
const originalCoordinators = new WeakMap<
	GoalExecutionHostReference,
	Set<string>
>();

/** Construct once per original owner/admission/epoch. Nothing is rehydrated. */
export function createGoalExecutionSession(
	options: GoalExecutionSessionOptions,
): GoalExecutionSession {
	// Freeze callback identities, not the caller's mutable options object.
	const {
		owner,
		epoch,
		assertLive,
		captureSnapshot,
		assertSnapshotCurrent,
		assertOfflineAuthority,
		presentApproval,
		driver,
		createExclusive: suppliedCreate,
		update,
		stopped,
	} = options;
	const requestedMaximum = options.maximumOperations ?? GOAL_MAX_EVENTS;
	nat(requestedMaximum);
	if (requestedMaximum < 1 || requestedMaximum > GOAL_MAX_EVENTS)
		throw new Error("Goal execution invalid maximumOperations");
	const { ownerId } = parse<{ ownerId: string; epoch: number }>(
		{ ownerId: options.ownerId, epoch },
		obj({ ownerId: id, epoch: nat }),
	);
	if (owner === null || typeof owner !== "object")
		throw new Error("Goal execution original host owner required");
	const profiles = parse<readonly GoalExecutionProfile[]>(
		options.profiles,
		arr(profileCheck, 1),
	);
	const profileMap = new Map(profiles.map((profile) => [profile.id, profile]));
	if (profiles.length !== profileMap.size)
		throw new Error("Goal execution duplicate profile");
	const originalKey = goalHash({ ownerId, epoch });
	const original = originalCoordinators.get(owner) ?? new Set<string>();
	if (original.has(originalKey))
		throw new Error(
			"Goal execution original coordinator already registered; cannot reopen",
		);
	const bindOriginal = suppliedCreate.bindOriginal;
	const createExclusive = bindOriginal === undefined ? suppliedCreate : bindOriginal(owner);
	if (typeof createExclusive !== "function") {
		void Promise.resolve(createExclusive).catch(() => undefined);
		throw new Error("Goal execution original storage binding must be synchronous");
	}
	const storageCapacity = createExclusive.capacity;
	const maximumOperations = Math.min(requestedMaximum, storageCapacity?.maximumOperations ?? GOAL_MAX_EVENTS);
	nat(maximumOperations);
	if (maximumOperations < 1)
		throw new Error("Goal execution invalid storage operation capacity");
	original.add(originalKey);
	originalCoordinators.set(owner, original);
	const operations = new Map<string, Operation>();
	const approvals = new WeakMap<object, Approval>();
	const cancellation = new AbortController();
	let closed = stopped.aborted;
	let unsafe = false;
	let stopping: Promise<void> | null = null;
	if (closed) cancellation.abort();

	const status = (operation: Operation): GoalExecutionStatus =>
		Object.freeze({
			operationId: operation.request.operationId,
			requestFingerprint: operation.request.requestFingerprint,
			phase: operation.phase,
			acknowledged: operation.acknowledged,
			snapshotHash: operation.snapshot?.snapshotHash ?? null,
			reason: operation.reason,
		});
	const record = (
		operation: Operation,
		phase = operation.phase,
	): GoalExecutionRecord =>
		Object.freeze({
			...status(operation),
			phase,
			schema: "goal-execution-session/v1",
			ownerId,
			epoch,
			revision: operation.revision,
			request: operation.request,
			profile: operation.profile,
			snapshot: operation.snapshot,
		});
	const invalidate = (operation: Operation): void => {
		if (operation.approval) approvals.delete(operation.approval);
		operation.approval = null;
	};
	const fence = (operation: Operation | undefined, reason: string): void => {
		// A currentness/publication uncertainty closes the whole original effect coordinator.
		unsafe = true;
		for (const pending of operations.values()) {
			invalidate(pending);
			if (!terminal(pending.phase)) {
				pending.phase = "unknown";
				pending.reason = pending === operation ? reason : "session-fenced";
			}
		}
		// A terminal revoked/denied decision publication can itself become uncertain.
		if (operation && operation.phase !== "settled") {
			operation.phase = "unknown";
			operation.reason = reason;
		}
		cancellation.abort();
	};
	const live = (): void => {
		if (closed || stopped.aborted || unsafe)
			throw new Error("Goal execution session stopped/UNKNOWN");
		try {
			const result: unknown = assertLive(owner, epoch);
			if (result !== undefined) {
				void Promise.resolve(result).catch(() => undefined); // Observe, never accept async authority.
				throw new Error("Goal execution assertLive must be synchronous");
			}
		} catch (error) {
			fence(undefined, "owner-not-current");
			throw error;
		}
		if (closed || stopped.aborted || unsafe)
			throw new Error("Goal execution session stopped/UNKNOWN");
	};
	const find = (input: GoalExecutionIdentity): Operation => {
		const identity = parse<GoalExecutionIdentity>(input, identityCheck);
		const operation = operations.get(identity.operationId);
		if (
			!operation ||
			operation.request.requestFingerprint !== identity.requestFingerprint
		)
			throw new Error("Goal execution unknown operation identity");
		return operation;
	};
	const publish = (
		operation: Operation,
		phase = operation.phase,
	): Promise<void> => {
		if (!operation.owned || operation.publicationFailed)
			return Promise.reject(
				new Error("Goal execution record not originally owned/current"),
			);
		const previous = operation.revision++;
		const next = record(operation, phase);
		const work = operation.tail.then(async () => {
			const result: unknown = await update(next, previous);
			if (result !== undefined)
				throw new Error("Goal execution durable update must resolve void");
		});
		operation.tail = work;
		void work.catch(() => {
			operation.publicationFailed = true;
			fence(operation, "publication-unknown");
		});
		return work;
	};
	const current = async (operation: Operation): Promise<void> => {
		live();
		if (!operation.snapshot)
			throw new Error("Goal execution immutable capture missing");
		const result: unknown = await assertSnapshotCurrent(
			operation.snapshot,
			operation.request,
			operation.profile,
		);
		if (result !== undefined)
			throw new Error("Goal execution snapshot assertion must resolve void");
		live();
	};
	const fail = (operation: Operation, reason: string): GoalExecutionStatus => {
		// A stop before launch is a definite revocation, not a late capture/ACK grant.
		if (closed && !operation.launched && operation.phase === "revoked" && !operation.publicationFailed)
			return status(operation);
		fence(operation, reason);
		return status(operation);
	};
	const offline = (operation: Operation): void => {
		if (
			operation.profile.kind !== "offline" ||
			!assertOfflineAuthority ||
			!operation.snapshot
		)
			throw new Error("Goal execution original offline authority unavailable");
		const result: unknown = assertOfflineAuthority(
			operation.snapshot,
			operation.profile,
		);
		if (result !== undefined) {
			void Promise.resolve(result).catch(() => undefined); // Observe, never accept async authority.
			throw new Error("Goal execution offline authority check must be synchronous");
		}
		live();
	};

	const api: GoalExecutionSession = {
		capacity: Object.freeze({
			maximumOperations,
			get admittedOperations() { return operations.size; },
		}),
		request(input, origin) {
			const request = parse<GoalExecutionRequest>(input, requestCheck);
			const expected = goalExecutionRequestFingerprint({
				operationId: request.operationId,
				profileId: request.profileId,
				expectedCandidateHash: request.expectedCandidateHash,
			});
			if (request.requestFingerprint !== expected)
				throw new Error("Goal execution request fingerprint mismatch");
			if (origin === null || typeof origin !== "object")
				throw new Error("Goal execution authenticated origin required");
			const existing = operations.get(request.operationId);
			if (existing) {
				if (existing.request.requestFingerprint !== request.requestFingerprint) {
					fence(existing, "operation-collision");
					throw new Error("Goal execution operation collision; UNKNOWN");
				}
				return existing.reservation.then(() => status(existing));
			}
			live();
			const profile = profileMap.get(request.profileId);
			if (!profile) throw new Error("Goal execution uninstalled profile");
			if (operations.size >= maximumOperations ||
				(storageCapacity && storageCapacity.admittedOperations >= storageCapacity.maximumOperations))
				throw new Error("Goal execution operation capacity exhausted");
			const operation: Operation = {
				request,
				profile,
				origin,
				phase: "requested",
				acknowledged: false,
				snapshot: null,
				reason: null,
				revision: 0,
				owned: false,
				publicationFailed: false,
				approvalOffered: false,
				approval: null,
				approvalCommitted: false,
				launched: false,
				output: null,
				tail: Promise.resolve(),
				reservation: Promise.resolve({
					operationId: request.operationId,
					requestFingerprint: request.requestFingerprint,
					phase: "requested",
					acknowledged: false,
					snapshotHash: null,
					reason: null,
				}),
				work: null,
			};
			operations.set(request.operationId, operation); // Reserve synchronously before durable callback/await.
			const initial = record(operation);
			const work = Promise.resolve().then(async () => {
				try {
					if ((await createExclusive(initial)) !== "created")
						throw new Error("Goal execution durable collision");
					operation.owned = true;
				} catch (error) {
					operation.publicationFailed = true;
					throw error;
				}
			});
			operation.tail = work;
			operation.reservation = work
				.then(() => {
					live();
					return status(operation);
				})
				.catch(() => fail(operation, "reservation-unknown"));
			return operation.reservation;
		},
		acknowledgeSubmission(origin, input) {
			const operation = find(input);
			if (operation.origin !== origin)
				throw new Error("Goal execution ACK requires original authenticated peer");
			try {
				live();
				if (operation.acknowledged && operation.phase === "settled")
					return status(operation);
				if (!operation.owned || terminal(operation.phase))
					throw new Error("Goal execution ACK not current");
				operation.acknowledged = true;
				// No capture, publication, approval or effect is run inside this hook.
				return status(operation);
			} catch (error) {
				fail(operation, "ack-not-current");
				throw error;
			}
		},
		advance(input) {
			const operation = find(input);
			if (operation.work) return operation.work;
			if (terminal(operation.phase)) return Promise.resolve(status(operation));
			const work = Promise.resolve()
				.then(async () => {
					await operation.reservation;
					if (terminal(operation.phase)) return status(operation);
					live();
					if (!operation.owned)
						throw new Error("Goal execution reservation not owned");
					if (!operation.snapshot) {
						operation.phase = "capturing";
						await publish(operation);
						live();
						const snapshot = parse<GoalExecutionSnapshot>(
							await captureSnapshot(
								operation.request,
								operation.profile,
								cancellation.signal,
							),
							snapshotCheck,
						);
						live();
						if (
							snapshot.candidateHash !== operation.request.expectedCandidateHash ||
							snapshot.profileHash !== operation.profile.profileHash
						)
							throw new Error(
								"Goal execution candidate/profile changed during capture",
							);
						operation.snapshot = snapshot;
						await current(operation);
						if (operation.profile.kind === "paid")
							operation.phase = "waiting-approval";
						await publish(operation);
						live();
					}
					// Immutable capture AND the original authenticated submission ACK are necessary.
					if (!operation.acknowledged) return status(operation);
					if (operation.profile.kind === "paid" && !operation.approvalCommitted)
						return status(operation);
					await current(operation);
					if (operation.profile.kind === "offline") {
						offline(operation);
						operation.phase = "approved";
						await publish(operation);
						await current(operation);
					}
					if (operation.phase !== "approved" || operation.launched)
						throw new Error("Goal execution release not original/current");
					operation.phase = "running";
					await publish(operation);
					await current(operation);
					if (operation.profile.kind === "offline") offline(operation);
					// current() has its own continuation: revocation can run between its
					// last live check and ours. No await may follow this final launch guard.
					live();
					if (operation.phase !== "running" || operation.launched)
						throw new Error("Goal execution launch no longer original/current");
					// Paid authority exists only in this original memory after one-use UI consumption.
					if (
						!operation.acknowledged ||
						(operation.profile.kind === "paid" && !operation.approvalCommitted)
					)
						throw new Error("Goal execution release authority missing");
					operation.launched = true;
					const outcome = await driver(
						Object.freeze({
							request: operation.request,
							profile: operation.profile,
							snapshot: operation.snapshot!,
							signal: cancellation.signal,
						}),
					);
					live();
					// A trusted driver still returns bounded data; outputs can never mint authority.
					const data = parse<{ kind: "known"; output: unknown }>(
						outcome,
						obj({
							kind: one("known"),
							output: (value) => {
								goalJson(value);
							},
						}),
					);
					const output = parseGoalJsonTextWithCanonical(goalJson(data.output)).value;
					await publish(operation, "settled");
					live();
					if (operation.phase !== "running")
						throw new Error("Goal execution settlement no longer current");
					operation.output = output;
					operation.phase = "settled";
					return status(operation);
				})
				.catch(() => fail(operation, "advance-unknown"));
			operation.work = work;
			void work.then(() => {
				if (operation.work === work) operation.work = null;
			});
			return work;
		},
		offerApproval(input) {
			const operation = find(input);
			live();
			if (!presentApproval)
				throw new Error("Goal execution trusted UI port not installed");
			if (
				operation.profile.kind !== "paid" ||
				operation.phase !== "waiting-approval" ||
				!operation.snapshot ||
				!operation.acknowledged ||
				operation.approvalOffered
			)
				throw new Error("Goal execution approval not offerable");
			const capability = Object.freeze({}) as GoalExecutionApproval;
			operation.approvalOffered = true;
			operation.approval = capability;
			approvals.set(capability, {
				operation,
				owner,
				epoch,
				snapshot: operation.snapshot,
				signal: cancellation.signal,
			});
			const prompt = Object.freeze({
				ownerId,
				epoch,
				request: operation.request,
				profile: operation.profile,
				snapshot: operation.snapshot,
			});
			return Promise.resolve()
				.then(async () => {
					await current(operation);
					await presentApproval(prompt, capability);
					return status(operation);
				})
				.catch(() => fail(operation, "approval-presentation-unknown"));
		},
		decideApproval(capability, decision) {
			const approval = approvals.get(capability);
			if (!approval)
				throw new Error("Goal execution untrusted/consumed approval capability");
			// Never put an await, host hook or publication before this deletion.
			approvals.delete(capability);
			const operation = approval.operation;
			operation.approval = null;
			const work = Promise.resolve()
				.then(async () => {
					live();
					if (
						approval.owner !== owner ||
						approval.epoch !== epoch ||
						approval.snapshot !== operation.snapshot ||
						approval.signal !== cancellation.signal ||
						approval.signal.aborted ||
						operation.phase !== "waiting-approval"
					)
						throw new Error("Goal execution approval stale");
					if (decision !== "approve" && decision !== "deny")
						throw new Error("Goal execution invalid UI decision");
					await current(operation);
					operation.phase = decision === "approve" ? "approved" : "denied";
					await publish(operation);
					await current(operation);
					if (decision === "approve") operation.approvalCommitted = true;
					return status(operation);
				})
				.catch(() => {
					fence(operation, "approval-decision-unknown");
					return status(operation);
				});
			return work;
		},
		status(input) {
			return status(find(input));
		},
		result(input) {
			const operation = find(input);
			if (operation.phase !== "settled")
				throw new Error("Goal execution result not settled");
			return operation.output;
		},
		stop() {
			if (stopping) return stopping;
			closed = true;
			const writes: Promise<void>[] = [];
			for (const operation of operations.values()) {
				invalidate(operation);
				if (!terminal(operation.phase)) {
					operation.phase = operation.launched ? "unknown" : "revoked";
					operation.reason = operation.launched ? "stopped-after-launch" : "stopped";
				} else if (operation.phase !== "unknown") continue;
				if (operation.publicationFailed) continue;
				if (operation.owned) writes.push(publish(operation));
				else {
					// Join only the original create, never capture/UI/driver work.
					// A failed/colliding create grants no mutation custody.
					writes.push(operation.tail.then(() => {
						if (operation.owned && !operation.publicationFailed) return publish(operation);
					}, () => undefined));
				}
			}
			stopping = Promise.allSettled(writes).then(results => {
				const failure = results.find(result => result.status === "rejected");
				if (failure?.status === "rejected") throw failure.reason;
			});
			cancellation.abort();
			return stopping;
		},
	};
	stopped.addEventListener(
		"abort",
		() => {
			void api.stop().catch(() => {
				/* Publication already latches UNKNOWN. */
			});
		},
		{ once: true },
	);
	return Object.freeze(api);
}
