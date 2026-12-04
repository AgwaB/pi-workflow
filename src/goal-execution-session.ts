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
import { redactSensitiveWorkflowText } from "./workflow-sensitive-query.js";

/** "waiting-approval" and "denied" are never written any more (the Goal consent
 * is the only human decision); they stay in the union so journals written by
 * older builds still parse. Nothing is ever resumed from a journal. */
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
	/** Sanitized, capped original failure text for an UNKNOWN outcome. Diagnostic
	 * DATA only: never part of the durable record, never a retry/authority input. */
	readonly error?: string;
}
export interface GoalExecutionRecord extends Omit<GoalExecutionStatus, "error"> {
	readonly schema: "goal-execution-session/v1";
	readonly ownerId: string;
	readonly epoch: number;
	readonly revision: number;
	readonly request: GoalExecutionRequest;
	readonly profile: GoalExecutionProfile;
	readonly snapshot: GoalExecutionSnapshot | null;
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
const driverGrantBrand: unique symbol = Symbol("goal.execution.original-driver");
/** Private live grant, minted ONLY when the original Core launches its driver.
 * JSON, status records, copied symbols and an offline grant are never paid consent. */
export interface GoalExecutionDriverGrant { readonly [driverGrantBrand]: true }
const driverGrants = new WeakMap<GoalExecutionDriverGrant, {
  owner: GoalExecutionHostReference; epoch: number; operationId: string;
  profileHash: string; snapshotHash: string; kind: GoalExecutionProfile["kind"];
  current(): void;
}>();
export function assertGoalExecutionDriverGrantCurrent(grant: GoalExecutionDriverGrant,
  owner: GoalExecutionHostReference, epoch: number, operationId: string,
  profileHash: string, snapshotHash: string): GoalExecutionProfile["kind"] {
  const state = driverGrants.get(grant);
  if (!state || state.owner !== owner || state.epoch !== epoch || state.operationId !== operationId ||
      state.profileHash !== profileHash || state.snapshotHash !== snapshotHash)
    throw new Error("Goal original execution driver grant unavailable or mismatched");
  state.current();
  return state.kind;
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
	/** Optional original paid release check, paid only. Absence denies paid release.
	 * The human decision is the Goal consent made before this session existed; this
	 * synchronous check only proves the consented envelope still holds. It asks nothing. */
	readonly assertPaidAuthority?: (
		snapshot: GoalExecutionSnapshot,
		profile: GoalExecutionProfile,
	) => void;
	/** Fixed trusted host driver. Candidate code, serialized records and outputs are data. */
	readonly driver: (
		input: Readonly<{
			request: GoalExecutionRequest;
			profile: GoalExecutionProfile;
			snapshot: GoalExecutionSnapshot;
			grant: GoalExecutionDriverGrant;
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
	status(identity: GoalExecutionIdentity): GoalExecutionStatus;
	/** Settled bounded immutable JSON only, never an execution capability. */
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
export const GOAL_HOST_WORK_ERROR_MAX = 1200;
const GOAL_HOST_WORK_ERROR_PART_MAX = 240;
const GOAL_HOST_WORK_ERROR_MEMBERS = 4;
const GOAL_HOST_WORK_ERROR_DEPTH = 3;
/** Bounded, ordered AggregateError member / nested cause expansion. Getter traps
 * and cycles degrade to omission; never throws. */
function describeGoalHostWorkError(error: unknown, depth: number, seen: Set<unknown>): string {
	let text = "";
	try {
		if (error instanceof Error) text = `${String(error.name)}: ${String(error.message)}`;
		else if (typeof error === "string") text = error;
		else if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string")
			text = (error as { message: string }).message;
	} catch {
		text = "";
	}
	text = text.slice(0, depth === 0 ? 8192 : GOAL_HOST_WORK_ERROR_PART_MAX);
	if (!(error instanceof Error) || seen.has(error) || depth >= GOAL_HOST_WORK_ERROR_DEPTH) return text;
	seen.add(error);
	try {
		const members = error instanceof AggregateError ? (error as AggregateError).errors : undefined;
		if (Array.isArray(members) && members.length > 0) {
			const shown = members.slice(0, GOAL_HOST_WORK_ERROR_MEMBERS).map((member: unknown, index: number) =>
				`[${index + 1}/${members.length}] ${describeGoalHostWorkError(member, depth + 1, seen) || "unknown"}`);
			text += ` { ${shown.join(" ; ")}${members.length > shown.length ? ` ; +${members.length - shown.length} more` : ""} }`;
		}
	} catch { /* hostile errors getter: members omitted */ }
	try {
		const cause = (error as { cause?: unknown }).cause;
		if (cause !== undefined && !seen.has(cause)) text += ` (cause: ${describeGoalHostWorkError(cause, depth + 1, seen) || "unknown"})`;
	} catch { /* hostile cause getter: cause omitted */ }
	return text;
}
/**
 * Original host/driver failure text kept as evidence instead of being dropped.
 * Control characters, env assignments, credentials, home/temp paths and long
 * token-like runs are removed and the result is capped. Diagnostic text only;
 * it never changes UNKNOWN classification and never triggers a retry.
 */
export function sanitizeGoalHostWorkError(error: unknown): string {
	let text = "";
	try {
		text = describeGoalHostWorkError(error, 0, new Set());
	} catch {
		text = "";
	}
	text = redactSensitiveWorkflowText(text.slice(0, 8192).replace(/[\u0000-\u001f\u007f]+/g, " "))
		.replace(/\b([A-Za-z_][A-Za-z0-9_]{0,63})=(?:"[^"]*"|'[^']*'|\S+)/g, (_whole, key: string) =>
			/^[A-Z][A-Z0-9_]*$/.test(key) || /token|secret|password|passwd|key|auth|cookie|session/i.test(key) ? `${key}=[redacted]` : _whole)
		.replace(/\b(authorization|proxy-authorization|x-api-key|api[-_]?key|cookie|set-cookie)\s*:\s*("[^"]*"|\S+(?:\s+[^\s,;]+)?)/gi, "$1: [redacted]")
		.replace(/\bBearer\s+(?!\[redacted\]|REDACTED)[^\s,;"']+/gi, "Bearer [redacted]")
		.replace(/\b((?:access|refresh|id)?_?token|secret|password|passwd)\s*:\s*("[^"]*"|[^\s,;]+)/gi, "$1: [redacted]")
		.replace(/\bsk-[A-Za-z0-9_-]{4,}/g, "[redacted]")
		.replace(/(?:\/private)?\/(?:tmp|var\/folders)\/[^\s:'")]+/g, "[path]")
		// Keep UPPER_SNAKE diagnostic codes (e.g. GOAL_OFFLINE_OWNED_CLEANUP_UNRESOLVED);
		// they are fixed vocabulary, not token-like secrets.
		.replace(/[A-Za-z0-9_\-+=]{24,}/g, run => /^[A-Z][A-Z0-9]{0,15}(?:_[A-Z0-9]{1,16}){2,}$/.test(run) ? run : "[redacted]")
		.replace(/\s+/g, " ")
		.trim();
	if (!text) return "unknown error (no message)";
	return text.length > GOAL_HOST_WORK_ERROR_MAX ? `${text.slice(0, GOAL_HOST_WORK_ERROR_MAX - 1)}…` : text;
}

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
	error: string | null;
	revision: number;
	owned: boolean;
	publicationFailed: boolean;
	launched: boolean;
	output: GoalExecutionData;
	tail: Promise<void>;
	reservation: Promise<GoalExecutionStatus>;
	work: Promise<GoalExecutionStatus> | null;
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
		assertPaidAuthority,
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
	const cancellation = new AbortController();
	let closed = stopped.aborted;
	let unsafe = false;
	let stopping: Promise<void> | null = null;
	if (closed) cancellation.abort();

	const durableStatus = (operation: Operation): GoalExecutionStatus => ({
		operationId: operation.request.operationId,
		requestFingerprint: operation.request.requestFingerprint,
		phase: operation.phase,
		acknowledged: operation.acknowledged,
		snapshotHash: operation.snapshot?.snapshotHash ?? null,
		reason: operation.reason,
	});
	const status = (operation: Operation): GoalExecutionStatus =>
		Object.freeze({
			...durableStatus(operation),
			...(operation.error !== null ? { error: operation.error } : {}),
		});
	const record = (
		operation: Operation,
		phase = operation.phase,
	): GoalExecutionRecord =>
		Object.freeze({
			...durableStatus(operation),
			phase,
			schema: "goal-execution-session/v1",
			ownerId,
			epoch,
			revision: operation.revision,
			request: operation.request,
			profile: operation.profile,
			snapshot: operation.snapshot,
		});
	const fence = (operation: Operation | undefined, reason: string): void => {
		// A currentness/publication uncertainty closes the whole original effect coordinator.
		unsafe = true;
		for (const pending of operations.values()) {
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
	const fail = (operation: Operation, reason: string, ...cause: [] | [unknown]): GoalExecutionStatus => {
		// A stop before launch is a definite revocation, not a late capture/ACK grant.
		if (closed && !operation.launched && operation.phase === "revoked" && !operation.publicationFailed)
			return status(operation);
		fence(operation, reason);
		// Keep the original cause as sanitized evidence; classification stays UNKNOWN.
		if (cause.length && operation.phase === "unknown" && operation.error === null)
			operation.error = sanitizeGoalHostWorkError(cause[0]);
		return status(operation);
	};
	/** Original release authority for the operation's own profile kind: offline
	 * admission, or the paid consent envelope. Synchronous; never asks anyone. */
	const authority = (operation: Operation): void => {
		const kind = operation.profile.kind;
		const check = kind === "offline" ? assertOfflineAuthority : kind === "paid" ? assertPaidAuthority : undefined;
		if (!check || !operation.snapshot)
			throw new Error(`Goal execution original ${kind} authority unavailable`);
		const result: unknown = check(operation.snapshot, operation.profile);
		if (result !== undefined) {
			void Promise.resolve(result).catch(() => undefined); // Observe, never accept async authority.
			throw new Error(`Goal execution ${kind} authority check must be synchronous`);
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
				error: null,
				revision: 0,
				owned: false,
				publicationFailed: false,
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
				// No capture, publication, release or effect is run inside this hook.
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
						await publish(operation);
						live();
					}
					// Immutable capture AND the original authenticated submission ACK are necessary.
					if (!operation.acknowledged) return status(operation);
					await current(operation);
					// Offline and paid release the same way: the original authority
					// check (offline admission / paid consent envelope), no question.
					authority(operation);
					operation.phase = "approved";
					await publish(operation);
					await current(operation);
					if (operation.phase !== "approved" || operation.launched)
						throw new Error("Goal execution release not original/current");
					operation.phase = "running";
					await publish(operation);
					await current(operation);
					authority(operation);
					// current() has its own continuation: revocation can run between its
					// last live check and ours. No await may follow this final launch guard.
					live();
					if (operation.phase !== "running" || operation.launched)
						throw new Error("Goal execution launch no longer original/current");
					if (!operation.acknowledged)
						throw new Error("Goal execution release authority missing");
					operation.launched = true;
					const grant = Object.freeze({ [driverGrantBrand]: true as const });
					driverGrants.set(grant, { owner, epoch, operationId: operation.request.operationId,
						profileHash: operation.profile.profileHash, snapshotHash: operation.snapshot!.snapshotHash,
						kind: operation.profile.kind, current() {
							live(); cancellation.signal.throwIfAborted();
							if (operation.phase !== "running" || !operation.launched || !operation.acknowledged)
								throw new Error("Goal original execution driver no longer current");
						} });
					let outcome: GoalExecutionDriverOutcome;
					try {
						outcome = await driver(Object.freeze({ request: operation.request, profile: operation.profile,
							snapshot: operation.snapshot!, grant, signal: cancellation.signal }));
					} finally { driverGrants.delete(grant); }
					live();
					// JV-C1: a driver's own {kind:"unknown"} is a legitimate outcome, not a malformed one: say so instead of the
					// secondary parse error ("Goal unknown/missing key") that hid the cause. Still UNKNOWN (advance-unknown).
					if (outcome && typeof outcome === "object" && !Array.isArray(outcome) && Object.keys(outcome).length === 1
						&& (outcome as { kind?: unknown }).kind === "unknown")
						throw new Error("Goal execution driver reported UNKNOWN (a paid frame outcome is not known; see goal-paid-unknown evidence)");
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
				.catch((error: unknown) => fail(operation, "advance-unknown", error));
			operation.work = work;
			void work.then(() => {
				if (operation.work === work) operation.work = null;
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
				const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
				if (failures.length === 1) throw failures[0];
				if (failures.length) throw new AggregateError(failures, "Goal execution session owned cleanup failed");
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
	Object.freeze(api);
	return api;
}
