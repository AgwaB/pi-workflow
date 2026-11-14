import {
	GOAL_AUTHENTICATED_ACTIVE_TIMEOUT,
	goalAuthenticatedRequestWasSent,
	openGoalAuthenticatedLocalChannel,
	openGoalAuthenticatedLocalSession,
	type GoalAuthenticatedLocalPeer,
	type GoalAuthenticatedLocalSession,
} from "./goal-authenticated-local-channel.js";
import {
	goalExecutionRequestFingerprint,
	type GoalExecutionRequest,
	type GoalExecutionSession,
	type GoalExecutionStatus,
} from "./goal-execution-session.js";
import { bool, digest, goalJson, id, obj, one, parse } from "./goal-json.js";
import { outsideRunLeaseContext } from "./store.js";
import {
	GoalHeldRequestDenied,
	GoalRequestLedgerPending,
	type createGoalRequestBudget,
} from "./workflow-goal-workspace-tools.js";

type RootBudget = ReturnType<typeof createGoalRequestBudget>;
type Json = Record<string, unknown>;
interface Currentness {
	readonly stopped: AbortSignal;
	/** Original host lease/epoch check. Must return void synchronously. */
	readonly live: () => void;
	/** Original path/mode/content custody check; stable authority, not a saved grant. */
	readonly current: () => Promise<string>;
}

// These registries prevent reopening an original issuer, including after close.
const submissions = new WeakSet<GoalExecutionSession>();
const budgetPrefixes = new WeakMap<RootBudget, Set<string>>();

/** Bound observation only. A timed-out publication is NOT cancelled or refunded. */
async function bounded<T>(
	run: () => Promise<T>,
	signal?: AbortSignal,
): Promise<T> {
	signal?.throwIfAborted();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let abort: (() => void) | undefined;
	try {
		return await new Promise<T>((resolve, reject) => {
			timer = setTimeout(
				() => reject(new Error("Goal host channel observation UNKNOWN/timed out")),
				GOAL_AUTHENTICATED_ACTIVE_TIMEOUT,
			);
			abort = () =>
				reject(signal?.reason ?? new Error("Goal host channel stopped"));
			signal?.addEventListener("abort", abort, { once: true });
			Promise.resolve().then(run).then(resolve, reject);
		});
	} finally {
		clearTimeout(timer);
		if (abort) signal?.removeEventListener("abort", abort);
	}
}
function synchronous(check: () => void): void {
	const result: unknown = check();
	if (result !== undefined) {
		// Observe a mistakenly async check without treating it as authority.
		void Promise.resolve(result).catch(() => undefined);
		throw new Error("Goal host live check must return void synchronously");
	}
}
function lifetime(input: Currentness) {
	const { stopped, live: originalLive, current: originalCurrent } = input;
	const controller = new AbortController();
	let closed = false,
		unsafe = false;
	const live = () => {
		if (closed || unsafe) throw new Error("Goal host channel retired/UNKNOWN");
		stopped.throwIfAborted();
		controller.signal.throwIfAborted();
		synchronous(originalLive);
		if (closed || unsafe) throw new Error("Goal host channel retired/UNKNOWN");
		stopped.throwIfAborted();
		controller.signal.throwIfAborted();
	};
	return {
		signal: controller.signal,
		live,
		async current() {
			live();
			const authority = await bounded(originalCurrent, controller.signal);
			if (
				typeof authority !== "string" ||
				!authority.length ||
				authority.length > 16_384
			)
				throw new Error("Goal host original currentness unavailable");
			live();
			return authority;
		},
		fence() {
			unsafe = true;
		},
		retire() {
			closed = true;
			controller.abort(new Error("Goal host channel retired"));
		},
	};
}
const requestCheck = obj({
	operationId: id,
	profileId: id,
	expectedCandidateHash: digest,
	requestFingerprint: digest,
});
function executionRequest(value: unknown): GoalExecutionRequest {
	const request = parse<GoalExecutionRequest>(value, requestCheck);
	const { operationId, profileId, expectedCandidateHash } = request;
	if (
		request.requestFingerprint !==
		goalExecutionRequestFingerprint({
			operationId,
			profileId,
			expectedCandidateHash,
		})
	)
		throw new Error("Goal execution submission fingerprint mismatch");
	return request;
}
function identity(request: GoalExecutionRequest) {
	return {
		operationId: request.operationId,
		requestFingerprint: request.requestFingerprint,
	};
}

export interface GoalExecutionSubmissionChannel {
	/** Reservation + real result/ACK/settled only. Caller schedules advance AFTER success. */
	submit(request: GoalExecutionRequest): Promise<GoalExecutionStatus>;
	/** Retires only this transport, never stops or replaces the parent-owned session. */
	close(): Promise<void>;
}

/** Host-only loopback adapter. No descriptor, secret or callback-issued peer escapes. */
export async function openGoalExecutionSubmissionChannel(
	input: Currentness & {
		readonly session: GoalExecutionSession;
		readonly socketPath: string;
		readonly attemptKey: string;
	},
): Promise<GoalExecutionSubmissionChannel> {
	const { session, socketPath, attemptKey, stopped } = input;
	if (submissions.has(session))
		throw new Error("Goal submission original session cannot reopen");
	const life = lifetime(input);
	life.live();
	submissions.add(session);
	// Capture methods of the existing instance, not a mutable caller's options.
	const requestOriginal = session.request.bind(session);
	const acknowledgeOriginal = session.acknowledgeSubmission.bind(session);
	const statusOriginal = session.status.bind(session);
	type Submission = {
		request: GoalExecutionRequest;
		promise: Promise<GoalExecutionStatus>;
		complete: boolean;
		peer?: GoalAuthenticatedLocalPeer;
		wire?: Json;
		result?: Json;
	};
	const operations = new Map<string, Submission>();
	let transport: Promise<GoalAuthenticatedLocalSession> | undefined;
	const server = await outsideRunLeaseContext(() =>
		openGoalAuthenticatedLocalChannel({
			socketPath,
			attemptKey,
			stopped: life.signal,
			requestLimit: 4_096,
			async onRequest(data, peer) {
				try {
					const request = executionRequest(data),
						entry = operations.get(request.operationId);
					if (!entry || entry.wire || goalJson(entry.request) !== goalJson(request))
						throw new Error("Goal submission original request mismatch/no replay");
					entry.peer = peer;
					entry.wire = data;
					const authority = await life.current();
					await bounded(() => requestOriginal(request, peer), life.signal);
					if ((await life.current()) !== authority)
						throw new Error("Goal submission custody changed");
					const status = statusOriginal(identity(request));
					if (status.phase === "unknown" || status.phase === "revoked")
						throw new Error("Goal submission UNKNOWN/revoked");
					entry.result = { status: "acknowledged" };
					return entry.result;
				} catch {
					life.fence();
					return { status: "unknown" };
				}
			},
			async onAcknowledged(data, result, peer) {
				try {
					const request = executionRequest(data),
						entry = operations.get(request.operationId);
					life.live();
					if (
						!entry ||
						entry.peer !== peer ||
						entry.wire !== data ||
						entry.result !== result ||
						result.status !== "acknowledged"
					)
						throw new Error("Goal submission original ACK mismatch");
					// This hook deliberately performs NO capture, publication, advance or UI wait.
					acknowledgeOriginal(peer, identity(entry.request));
					return { status: "acknowledged" };
				} catch {
					life.fence();
					return { status: "unknown" };
				}
			},
		}),
	);
	let closing: Promise<void> | undefined;
	const close = () =>
		(closing ??= (async () => {
			life.retire();
			try {
				await bounded(async () => {
					// Start both drains: either side may be waiting on the other side's close.
					const results = await Promise.allSettled([
						transport?.then((client) => client.close()),
						server.drain(),
						...Array.from(operations.values(), (entry) =>
							entry.promise.then(
								() => undefined,
								() => undefined,
							),
						),
					]);
					const failure = results.find((result) => result.status === "rejected");
					if (failure?.status === "rejected") throw failure.reason;
				});
			} finally {
				stopped.removeEventListener("abort", abort);
			}
		})());
	const abort = () => {
		void close().catch(() => undefined);
	};
	stopped.addEventListener("abort", abort, { once: true });
	if (stopped.aborted) {
		await close();
		stopped.throwIfAborted();
	}
	return Object.freeze({
		submit(value: GoalExecutionRequest) {
			let request: GoalExecutionRequest;
			try {
				request = executionRequest(value);
			} catch (error) {
				return Promise.reject(error);
			}
			const existing = operations.get(request.operationId);
			if (existing) {
				if (goalJson(existing.request) !== goalJson(request)) {
					life.fence();
					return Promise.reject(
						new Error("Goal submission original identity collision"),
					);
				}
				// Only a positively completed original exchange is a known-status read.
				return existing.complete
					? Promise.resolve(statusOriginal(identity(existing.request)))
					: existing.promise;
			}
			try {
				life.live();
			} catch (error) {
				return Promise.reject(error);
			}
			const entry: Submission = {
				request,
				complete: false,
				promise: Promise.resolve().then(async () => {
					try {
						transport ??= outsideRunLeaseContext(() =>
							openGoalAuthenticatedLocalSession(server, life.signal),
						);
						const client = await transport;
						life.live();
						const result = await client.exchange(
							{ ...request },
							{
								operationId: request.operationId,
								fingerprint: request.requestFingerprint,
							},
							life.signal,
						);
						life.live();
						const status = statusOriginal(identity(request));
						if (
							result.status !== "acknowledged" ||
							!status.acknowledged ||
							status.phase === "unknown" ||
							status.phase === "revoked"
						)
							throw new Error("Goal submission acknowledgement UNKNOWN");
						entry.complete = true;
						return status;
					} catch (cause) {
						life.fence();
						// No reconnect, regenerated ID or retry, even if the result/settled was lost.
						throw new Error(
							goalAuthenticatedRequestWasSent(cause)
								? "Goal submission sent; acknowledgement UNKNOWN/no retry"
								: "Goal submission unavailable/no retry",
							{ cause },
						);
					}
				}),
			};
			operations.set(request.operationId, entry);
			return entry.promise;
		},
		close,
	});
}

const tokenBrand: unique symbol = Symbol("goal.host.request.token");
/** Identity-only, one-use host token. Its empty JSON/clone is never authority. */
export interface GoalExecutionRequestToken {
	readonly [tokenBrand]: true;
}
export type GoalExecutionRequestPhase =
	| "reserving"
	| "reserved"
	| "releasing"
	| "released"
	| "dispatched"
	| "settling"
	| "settled"
	| "denied"
	| "unknown";
export interface GoalExecutionRequestDescription {
	readonly id: string;
	readonly reservationId: string;
	readonly commitment: string;
	readonly phase: GoalExecutionRequestPhase;
}
export interface GoalExecutionRequestBudgetChannel {
	reserve(request: {
		readonly id: string;
		readonly commitment: string;
	}): Promise<GoalExecutionRequestToken>;
	release(token: GoalExecutionRequestToken): Promise<void>;
	/**
	 * One-use synchronous guard; send IMMEDIATELY after it, with NO await/hook.
	 * The owner MUST await the SAME root's async stable-ledger barrier,
	 * assertRequestLaunchAdmissible(originalLive), immediately before this guard
	 * (after all other awaited preparation). release also observes that barrier,
	 * but cannot drain ordinary/native work queued later. No saved status or
	 * completed Promise substitutes for that original root observation.
	 *
	 * Newly queued root work throws GoalRequestLedgerPending WITHOUT consuming
	 * or fencing this token. Await that SAME ledger and revalidate preparation;
	 * do not reserve another request. A genuine UNKNOWN remains terminal. The
	 * final original-root guard also closes the async barrier continuation gap.
	 */
	assertDispatchCurrent(
		token: GoalExecutionRequestToken,
		actualCommitment: string,
	): void;
	/** Only a positively observed outcome may pass true. Uncertainty retains charges. */
	settle(token: GoalExecutionRequestToken, known: boolean): Promise<void>;
	describe(token: GoalExecutionRequestToken): GoalExecutionRequestDescription;
	/** Cleans owned transport even when it rejects for unsettled/UNKNOWN charges. */
	close(): Promise<void>;
}

/**
 * Uses the EXACT supplied root budget, alongside ordinary native requests. No
 * native read witness or backend requestAttempts is minted. Optional coverage
 * is a separate host registry: its bounded callback must DURABLY publish before
 * resolving void, not merely enqueue a write. Its data cannot restore a token.
 * Concurrent unreleased reservations inherit the root's fail-closed admission;
 * this adapter never hides a retry under another ID or a replacement connection.
 */
export async function openGoalExecutionRequestBudgetChannel(
	input: Currentness & {
		readonly budget: RootBudget;
		readonly evidenceRoot: string;
		readonly socketPath: string;
		readonly attemptKey: string;
		readonly prefix: string;
		readonly publishCoverage?: (
			request: Readonly<Omit<GoalExecutionRequestDescription, "phase">>,
		) => Promise<void>;
	},
): Promise<GoalExecutionRequestBudgetChannel> {
	const {
		budget,
		evidenceRoot,
		socketPath,
		attemptKey,
		prefix,
		stopped,
		publishCoverage,
	} = input;
	id(prefix);
	const originalPrefixes = budgetPrefixes.get(budget) ?? new Set<string>();
	if (originalPrefixes.has(prefix))
		throw new Error("Goal host budget original prefix cannot reopen");
	const life = lifetime(input);
	life.live();
	originalPrefixes.add(prefix);
	budgetPrefixes.set(budget, originalPrefixes);
	const operate = budget.operate.bind(budget),
		disconnect = budget.disconnect.bind(budget);
	const assertRoot = budget.assertLaunchCurrent.bind(budget);
	const assertStableRoot = budget.assertStableLaunchCurrent.bind(budget);
	const barrier = budget.assertRequestLaunchAdmissible.bind(budget);
	const assertSettled = budget.assertSettled.bind(budget);
	type Action = "reserve" | "release" | "settle";
	type Entry = {
		id: string;
		commitment: string;
		phase: GoalExecutionRequestPhase;
		client?: Promise<GoalAuthenticatedLocalSession>;
		peer?: GoalAuthenticatedLocalPeer;
		pending?: { action: Action; known?: boolean; wire?: Json; result?: Json };
	};
	const tokens = new WeakMap<object, Entry>(),
		entries = new Map<string, Entry>();
	const disconnects = new Set<Promise<void>>();
	const disconnected = (peer: GoalAuthenticatedLocalPeer) => {
		const work = bounded(() => disconnect(peer));
		disconnects.add(work);
		void work.then(
			() => disconnects.delete(work),
			() => disconnects.delete(work),
		);
		return work;
	};
	const fence = (entry: Entry) => {
		entry.phase = "unknown";
		life.fence();
		// Only a real server callback can have supplied this peer.
		if (entry.peer) void disconnected(entry.peer).catch(() => undefined);
	};
	const find = (token: GoalExecutionRequestToken) => {
		const entry =
			token !== null && typeof token === "object" ? tokens.get(token) : undefined;
		if (!entry) throw new Error("Goal host original request token required");
		return entry;
	};
	const description = (entry: Entry): GoalExecutionRequestDescription =>
		Object.freeze({
			id: entry.id,
			reservationId: `${prefix}:${entry.id}`,
			commitment: entry.commitment,
			phase: entry.phase,
		});
	const binding = (data: Json, peer: GoalAuthenticatedLocalPeer) => {
		const request = parse<{
			id: string;
			commitment: string;
			action: Action;
			known?: boolean;
		}>(
			data,
			data.action === "settle"
				? obj({ id, commitment: digest, action: one("settle"), known: bool })
				: obj({ id, commitment: digest, action: one("reserve", "release") }),
		);
		const entry = entries.get(request.id),
			pending = entry?.pending;
		if (
			!entry ||
			!pending ||
			pending.action !== request.action ||
			pending.known !== request.known ||
			entry.commitment !== request.commitment
		)
			throw new Error("Goal host request original binding mismatch");
		if (entry.peer !== undefined && entry.peer !== peer)
			throw new Error("Goal host request original peer required");
		return { entry, pending };
	};
	const operateOriginal = (
		entry: Entry,
		action: Action,
		peer: GoalAuthenticatedLocalPeer,
		known?: boolean,
	) =>
		bounded(
			() =>
				operate({
					id: `${prefix}:${entry.id}`,
					commitment: entry.commitment,
					action,
					known,
					evidenceRoot,
					current: life.current,
					live: life.live,
					peer,
				}),
			life.signal,
		);
	const server = await outsideRunLeaseContext(() =>
		openGoalAuthenticatedLocalChannel({
			socketPath,
			attemptKey,
			stopped: life.signal,
			requestLimit: 4_096,
			async onRequest(data, peer) {
				let original: Entry | undefined;
				try {
					life.live();
					const { entry, pending } = binding(data, peer);
					original = entry;
					if (pending.wire) throw new Error("Goal host request replay denied");
					entry.peer = peer;
					pending.wire = data;
					// Settlement publication is deferred to the ACTUAL ACK below. This
					// needs no native witness or nativeSettlementChannel impersonation.
					if (pending.action !== "settle") {
						try {
							await operateOriginal(entry, pending.action, peer);
						} catch (error) {
							// Only this typed root refusal proves no admission/charge.
							if (pending.action !== "reserve" || !(error instanceof GoalHeldRequestDenied))
								throw error;
							entry.phase = "denied";
							pending.result = { status: "denied", reason: "held" };
							return pending.result;
						}
					}
					life.live();
					pending.result = { status: "acknowledged" };
					return pending.result;
				} catch {
					if (original) fence(original);
					return { status: "unknown" };
				}
			},
			async onAcknowledged(data, result, peer) {
				let original: Entry | undefined;
				try {
					life.live();
					const { entry, pending } = binding(data, peer);
					original = entry;
					if (
						entry.peer !== peer ||
						pending.wire !== data ||
						pending.result !== result
					)
						throw new Error("Goal host request original ACK required");
					if (pending.action === "reserve" && entry.phase === "denied" &&
						result.status === "denied" && result.reason === "held") return result;
					if (result.status !== "acknowledged")
						throw new Error("Goal host request original ACK required");
					if (pending.action === "settle")
						await operateOriginal(entry, "settle", peer, pending.known);
					life.live();
					return { status: "acknowledged" };
				} catch {
					if (original) fence(original);
					return { status: "unknown" };
				}
			},
			onDisconnect(peer) {
				for (const entry of entries.values()) {
					if (entry.peer === peer && entry.phase !== "settled" && entry.phase !== "denied") {
						entry.phase = "unknown";
						life.fence();
					}
				}
				return disconnected(peer);
			},
		}),
	);
	const exchange = async (entry: Entry, action: Action, known?: boolean) => {
		try {
			life.live();
			if (entry.pending)
				throw new Error("Goal host request operation already pending");
			entry.pending = { action, ...(action === "settle" ? { known } : {}) };
			entry.client ??= outsideRunLeaseContext(() =>
				openGoalAuthenticatedLocalSession(server, life.signal),
			);
			const client = await entry.client;
			life.live();
			const result = await client.exchange(
				{
					id: entry.id,
					commitment: entry.commitment,
					action,
					...(action === "settle" ? { known } : {}),
				},
				{ operationId: entry.id, fingerprint: entry.commitment },
				life.signal,
			);
			life.live();
			if (action === "reserve" && entry.phase === "denied" &&
				result.status === "denied" && result.reason === "held") {
				// The original result/ACK/settled denial consumes this ID only.
				await client.close();
				throw new GoalHeldRequestDenied();
			}
			if (result.status !== "acknowledged")
				throw new Error("Goal host request acknowledgement UNKNOWN");
		} catch (cause) {
			if (entry.phase === "denied" && cause instanceof GoalHeldRequestDenied) throw cause;
			fence(entry);
			throw new Error(
				"Goal host request UNKNOWN/no retry; original charge retained",
				{ cause },
			);
		} finally {
			entry.pending = undefined;
		}
	};
	let closing: Promise<void> | undefined;
	const close = () =>
		(closing ??= (async () => {
			life.retire();
			try {
				await bounded(async () => {
					const outcomes = await Promise.allSettled([
						server.drain(),
						...Array.from(entries.values(), (entry) =>
							entry.client?.then((client) => client.close()),
						),
					]);
					await Promise.all([...disconnects]);
					const failure = outcomes.find((outcome) => outcome.status === "rejected");
					if (failure?.status === "rejected") throw failure.reason;
					// This also drains the stable shared ledger, not only our local tokens.
					await barrier();
					assertSettled(prefix);
				});
			} finally {
				stopped.removeEventListener("abort", abort);
			}
		})());
	const abort = () => {
		void close().catch(() => undefined);
	};
	stopped.addEventListener("abort", abort, { once: true });
	if (stopped.aborted) {
		await close();
		stopped.throwIfAborted();
	}
	return Object.freeze({
		async reserve(value: { readonly id: string; readonly commitment: string }) {
			const request = parse<{ id: string; commitment: string }>(
				value,
				obj({ id, commitment: digest }),
			);
			life.live();
			if (entries.has(request.id))
				throw new Error("Goal host request identity consumed/no replay");
			const entry: Entry = { ...request, phase: "reserving" };
			entries.set(entry.id, entry);
			const token = Object.freeze({}) as GoalExecutionRequestToken;
			tokens.set(token, entry);
			try {
				await exchange(entry, "reserve");
				life.live();
				if (entry.phase !== "reserving")
					throw new Error("Goal host reservation no longer original/current");
				entry.phase = "reserved";
				return token;
			} catch (error) {
				if (entry.phase !== "denied" || !(error instanceof GoalHeldRequestDenied)) fence(entry);
				throw error;
			}
		},
		async release(token: GoalExecutionRequestToken) {
			const entry = find(token);
			try {
				life.live();
				if (entry.phase !== "reserved")
					throw new Error("Goal host request not originally reserved");
				entry.phase = "releasing";
				await exchange(entry, "release");
				if (publishCoverage) {
					const { phase: _phase, ...coverage } = description(entry);
					const result: unknown = await bounded(
						() => publishCoverage(Object.freeze(coverage)),
						life.signal,
					);
					if (result !== undefined)
						throw new Error("Goal host coverage publication must resolve void");
				}
				// Mandatory async stable-ledger barrier, AFTER durable coverage.
				await bounded(() => barrier(life.live), life.signal);
				life.live();
				assertRoot(life.live);
				life.live();
				entry.phase = "released";
			} catch (error) {
				fence(entry);
				throw error;
			}
		},
		assertDispatchCurrent(
			token: GoalExecutionRequestToken,
			actualCommitment: string,
		) {
			const entry = find(token);
			try {
				life.live();
				digest(actualCommitment);
				if (
					entry.phase !== "released" ||
					entry.pending ||
					entry.commitment !== actualCommitment
				)
					throw new Error("Goal host request dispatch phase/commitment mismatch");
				assertStableRoot(life.live);
				// The final live callback may reenter this same token. Consume only
				// after rechecking, with no further callback or await.
				if (entry.phase !== "released" || entry.pending)
					throw new Error("Goal host request dispatch phase changed during final live check");
				entry.phase = "dispatched";
			} catch (error) {
				if (!(error instanceof GoalRequestLedgerPending)) fence(entry);
				throw error;
			}
		},
		async settle(token: GoalExecutionRequestToken, known: boolean) {
			const entry = find(token);
			try {
				life.live();
				bool(known);
				if (entry.phase !== "dispatched")
					throw new Error("Goal host request not originally dispatched");
				entry.phase = "settling";
				await exchange(entry, "settle", known);
				life.live();
				if (entry.phase !== "settling")
					throw new Error("Goal host settlement no longer original/current");
				entry.phase = "settled";
				await (await entry.client!).close();
			} catch (error) {
				fence(entry);
				throw error;
			}
		},
		describe(token: GoalExecutionRequestToken) {
			return description(find(token));
		},
		close,
	});
}
