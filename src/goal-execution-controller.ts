import { isAbsolute, resolve, sep } from "node:path";
import { arr, digest, frozen, goalJson, id, nat, obj, parse, unique, GOAL_MAX_EVENTS } from "./goal-json.js";
import { assertGoalExecutionCaptureCurrent, assertGoalExecutionCaptureBinding,
  goalExecutionCapturedSnapshot, type CapturedExecutionInputs } from "./goal-execution-capture.js";
import { openGoalExecutionSubmissionChannel, type GoalExecutionSubmissionChannel } from "./goal-execution-channel.js";
import { openGoalExecutionStore, type GoalExecutionStore } from "./goal-execution-store.js";
import { createGoalExecutionSession, goalExecutionRequestFingerprint, type GoalExecutionData, type GoalExecutionDriverOutcome, type GoalExecutionDriverGrant,
  type GoalExecutionIdentity, type GoalExecutionProfile, type GoalExecutionRequest,
  type GoalExecutionSession, type GoalExecutionSnapshot, type GoalExecutionStatus,
  type GoalExecutionSubmission } from "./goal-execution-session.js";
import { assertWorkflowGoalHostLifetimeCurrent, assertWorkflowGoalHostLifetimeSourcesCurrent,
  bindWorkflowGoalHostLifetimeFence, revokeWorkflowGoalHostLifetime, workflowGoalHostLifetimeSignal,
  type PreparedWorkflowGoalHostLifetime } from "./goal-workflow-runtime.js";

export interface WorkflowGoalExecutionControllerOptions {
  readonly lifetime: PreparedWorkflowGoalHostLifetime;
  /** Labels only. Original authority is the private lifetime, never these bytes. */
  readonly ownerId: string;
  readonly storeRoot: string;
  readonly socketPath: string;
  readonly attemptKey: string;
  /** Whole admitted schedule capacity, not a reason to silently omit jobs. */
  readonly maximumOperations: number;
  /** TRUSTED synchronous registration observer. Receives ONLY this controller's
   * idempotent owned drain, never stop()/Root or its outer construction promise.
   * Must return undefined; the factory may retain this drain for lifetime cleanup. */
  readonly bindOwnedCleanup?: (cleanup: () => Promise<void>) => void;
  readonly profiles: readonly GoalExecutionProfile[];
  /** TRUSTED original workspace reader. Must bind exact W/R bytes/modes/profile
   * to the candidate and retain its independent source-currentness observer.
   * Returned handles must be minted for the owner/epoch supplied here. */
  readonly captureInputs: (input: Readonly<{ request: GoalExecutionRequest; profile: GoalExecutionProfile;
    owner: object; epoch: number; signal: AbortSignal }>) => Promise<CapturedExecutionInputs>;
  /** Effect authority remains the original qualified host's responsibility.
   * Absence refuses offline release. A live lifetime alone grants NO effects. */
  readonly assertOfflineAuthority?: (input: Readonly<{ request: GoalExecutionRequest;
    profile: GoalExecutionProfile; capture: CapturedExecutionInputs }>) => void;
  /** Paid release check against the Goal consent envelope (the only human decision).
   * Synchronous; absence refuses paid release. It never shows a screen or asks. */
  readonly assertPaidAuthority?: (input: Readonly<{ request: GoalExecutionRequest;
    profile: GoalExecutionProfile; capture: CapturedExecutionInputs }>) => void;
  /** Fixed qualified host driver, NOT an actor callback. All physical model sends
   * must use the existing original root budget, never a controller-local budget. */
  readonly driver: (input: Readonly<{ request: GoalExecutionRequest; profile: GoalExecutionProfile;
    capture: CapturedExecutionInputs; grant: GoalExecutionDriverGrant; signal: AbortSignal }>) => Promise<GoalExecutionDriverOutcome>;
}
export interface WorkflowGoalExecutionController {
  /** Host queue only, after the original producer/request drain and physical
   * scheduler-lease release. Coalesces one original request; never reconnects. */
  execute(input: GoalExecutionSubmission): Promise<GoalExecutionStatus>;
  status(identity: GoalExecutionIdentity): GoalExecutionStatus;
  result(identity: GoalExecutionIdentity): GoalExecutionData;
  /** Revoke original lifetime; joins owned construction/channel/journal only,
   * never an arbitrary capture/driver continuation. */
  stop(): Promise<void>;
}

const controllers = new WeakMap<PreparedWorkflowGoalHostLifetime, Promise<WorkflowGoalExecutionController>>();
const submissionCheck = obj({ operationId: id, profileId: id, expectedCandidateHash: digest });
const profileCheck = arr(obj({ id, kind: (value: unknown) => {
  if (value !== "offline" && value !== "paid") throw new Error("Native execution profile kind required");
}, profileHash: digest }), 1);

/** Original-host coordinator, not activation or qualification. The two policy
 * refusal gates remain in place until production compiler/SDK/UI/catalog are
 * installed and qualified. No resource starts merely by importing this module. */
export function createWorkflowGoalExecutionController(options: WorkflowGoalExecutionControllerOptions): Promise<WorkflowGoalExecutionController> {
  const { lifetime } = options;
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const prior = controllers.get(lifetime);
  if (prior) return Promise.reject(new Error("Native execution original controller already allocated; no reopen/rebind"));
  const { ownerId, storeRoot, socketPath, attemptKey, maximumOperations,
    captureInputs, assertOfflineAuthority, assertPaidAuthority, driver, bindOwnedCleanup } = options;
  id(ownerId); id(attemptKey); nat(maximumOperations);
  if (maximumOperations < 1 || maximumOperations > GOAL_MAX_EVENTS)
    throw new Error("Native execution maximumOperations is outside finite bounds");
  const profiles = frozen(parse<GoalExecutionProfile[]>(options.profiles, profileCheck));
  unique(profiles.map(profile => profile.id));
  for (const path of [storeRoot, socketPath])
    if (!isAbsolute(path) || resolve(path) !== path) throw new Error("Native execution requires exact absolute host paths");
  if (socketPath === storeRoot || socketPath.startsWith(storeRoot + sep) || storeRoot.startsWith(socketPath + sep))
    throw new Error("Native execution channel and journal namespaces must be disjoint");
  if (typeof captureInputs !== "function" || typeof driver !== "function") throw new Error("Original native host ports required");
  if (bindOwnedCleanup !== undefined && typeof bindOwnedCleanup !== "function")
    throw new Error("Native execution owned cleanup observer must be a synchronous function");
  // This coordinator epoch is never incremented or recovered. Session/epoch
  // replacement invalidates the original private lifetime, not a JSON counter.
  const epoch = 0, stopped = workflowGoalHostLifetimeSignal(lifetime);
  let closed = false, session: GoalExecutionSession | undefined;
  let storeOpening: Promise<GoalExecutionStore> | undefined;
  let channelOpening: Promise<GoalExecutionSubmissionChannel> | undefined;
  let retiring: Promise<void> | undefined;
  const captures = new Map<string, CapturedExecutionInputs>();
  const requests = new Map<string, Readonly<GoalExecutionRequest>>();
  const snapshots = new Map<string, { request: GoalExecutionRequest; capture: CapturedExecutionInputs }>();
  const runs = new Map<string, { fingerprint: string; promise: Promise<GoalExecutionStatus> }>();
  let tail = Promise.resolve();
  const live = () => {
    if (closed) throw new Error("Native execution controller retired; no replay");
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
  };
  const current = async () => { live(); await assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime); live(); };
  const retireOwned = (): Promise<void> => {
    if (retiring) return retiring;
    closed = true;
    // Publish before Core.stop/close callbacks can reenter original revocation.
    let resolveDrain!: () => void, rejectDrain!: (reason: unknown) => void;
    retiring = new Promise<void>((resolve, reject) => { resolveDrain = resolve; rejectDrain = reject; });
    const owned: Promise<unknown>[] = [];
    if (session) owned.push(session.stop());
    if (storeOpening) owned.push(storeOpening.then(() => undefined));
    if (channelOpening) owned.push(channelOpening.then(channel => channel.close()));
    void Promise.allSettled(owned).then(results => {
      const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (failures.length === 1) rejectDrain(failures[0]);
      else if (failures.length) rejectDrain(new AggregateError(failures, "Native execution controller owned cleanup failed"));
      else resolveDrain();
    });
    void retiring.catch(() => undefined);
    return retiring;
  };
  const assertCapture = async (snapshot: GoalExecutionSnapshot, request: GoalExecutionRequest, profile: GoalExecutionProfile) => {
    live();
    const capture = captures.get(request.operationId);
    if (!capture || requests.get(request.operationId) !== request)
      throw new Error("Native execution original capture/request unavailable");
    assertGoalExecutionCaptureBinding(capture, lifetime, epoch, request.operationId);
    if (goalJson(goalExecutionCapturedSnapshot(capture)) !== goalJson(snapshot) ||
        snapshot.candidateHash !== request.expectedCandidateHash || snapshot.profileHash !== profile.profileHash)
      throw new Error("Native execution capture/request/profile mismatch");
    await assertGoalExecutionCaptureCurrent(capture);
    await current();
  };
  /** Synchronous lookup of the ORIGINAL capture behind a committed snapshot. */
  const originalSnapshot = (snapshot: GoalExecutionSnapshot) => {
    live();
    const entry = snapshots.get(snapshot.snapshotHash);
    if (!entry || goalJson(goalExecutionCapturedSnapshot(entry.capture)) !== goalJson(snapshot))
      throw new Error("Native execution original snapshot unavailable");
    assertGoalExecutionCaptureBinding(entry.capture, lifetime, epoch, entry.request.operationId);
    return entry;
  };
  const constructing = Promise.resolve().then(async () => {
    await current(); live();
    // Publish each owned construction promise before yielding; retirement joins
    // these resources, not the outer source/capture/driver promise.
    storeOpening = openGoalExecutionStore({ root: storeRoot, owner: lifetime, ownerId, epoch,
      parentId: ownerId, maximumOperations });
    const store = await storeOpening; live();
    session = createGoalExecutionSession({ owner: lifetime, ownerId, epoch, stopped, profiles,
      maximumOperations, createExclusive: store.createSession, update: store.updateSession,
      assertLive(owner, observedEpoch) {
        if (owner !== lifetime || observedEpoch !== epoch) throw new Error("Native execution original host/epoch mismatch");
        live();
      },
      async captureSnapshot(request, profile, signal) {
        await current();
        const capture = await captureInputs(Object.freeze({ request, profile, owner: lifetime, epoch, signal }));
        live(); assertGoalExecutionCaptureBinding(capture, lifetime, epoch, request.operationId);
        const snapshot = goalExecutionCapturedSnapshot(capture);
        if (captures.has(request.operationId) || snapshots.has(snapshot.snapshotHash))
          throw new Error("Native execution capture cannot be replaced or aliased");
        captures.set(request.operationId, capture); requests.set(request.operationId, request);
        snapshots.set(snapshot.snapshotHash, { request, capture });
        await assertCapture(snapshot, request, profile); return snapshot;
      },
      assertSnapshotCurrent: assertCapture,
      ...(assertOfflineAuthority ? { assertOfflineAuthority(snapshot: GoalExecutionSnapshot, profile: GoalExecutionProfile) {
        const entry = originalSnapshot(snapshot);
        return assertOfflineAuthority(Object.freeze({ request: entry.request, profile, capture: entry.capture }));
      } } : {}),
      ...(assertPaidAuthority ? { assertPaidAuthority(snapshot: GoalExecutionSnapshot, profile: GoalExecutionProfile) {
        const entry = originalSnapshot(snapshot);
        return assertPaidAuthority(Object.freeze({ request: entry.request, profile, capture: entry.capture }));
      } } : {}),
      async driver(input) {
        await assertCapture(input.snapshot, input.request, input.profile);
        // No yield between final owner fence and invocation of this fixed host
        // port. The driver still must guard every physical effect itself.
        live();
        return driver(Object.freeze({ request: input.request, profile: input.profile,
          capture: captures.get(input.request.operationId)!, grant: input.grant, signal: input.signal }));
      },
    });
    live();
    channelOpening = openGoalExecutionSubmissionChannel({ session, socketPath, attemptKey, stopped,
      live, async current() { await current(); return ownerId; } });
    const channel = await channelOpening; live();
    const core = session;
    return Object.freeze({
      execute(value: GoalExecutionSubmission) {
        let request: Readonly<GoalExecutionRequest>;
        try {
          live(); const submission = frozen(parse<GoalExecutionSubmission>(value, submissionCheck));
          request = Object.freeze({ ...submission, requestFingerprint: goalExecutionRequestFingerprint(submission) });
          const old = runs.get(request.operationId);
          if (old) {
            if (old.fingerprint !== request.requestFingerprint) {
              void revokeWorkflowGoalHostLifetime(lifetime).catch(() => undefined);
              throw new Error("Native execution identity collision; no replay");
            }
            return old.promise;
          }
          if (runs.size >= maximumOperations) throw new Error("Native execution original operation capacity exhausted");
        } catch (error) { return Promise.reject(error); }
        const promise = tail.then(async () => {
          live();
          await channel.submit(request); // Original peer/result/ACK/settled, never a cast.
          const identity = Object.freeze({ operationId: request.operationId, requestFingerprint: request.requestFingerprint });
          live(); const status = await core.advance(identity);
          if (status.phase === "unknown") {
            void revokeWorkflowGoalHostLifetime(lifetime).catch(() => undefined);
            // Keep the sanitized original cause for the host-work record/blocked reason.
            throw new Error(`Execution UNKNOWN (${status.reason ?? "unknown"})${status.error ? `: ${status.error}` : ""}`);
          }
          if (status.phase !== "settled" && status.phase !== "denied" && status.phase !== "revoked")
            throw new Error("Native execution did not reach an original terminal outcome");
          return status;
        }).catch(error => {
          void revokeWorkflowGoalHostLifetime(lifetime).catch(() => undefined);
          throw error;
        });
        // Reserve identity before the first yield, including queued operations.
        runs.set(request.operationId, { fingerprint: request.requestFingerprint, promise });
        tail = promise.then(() => undefined, () => undefined);
        return promise;
      },
      status: (identity: GoalExecutionIdentity) => core.status(identity),
      result: (identity: GoalExecutionIdentity) => core.result(identity),
      stop: () => revokeWorkflowGoalHostLifetime(lifetime),
    });
  }).catch(error => {
    void revokeWorkflowGoalHostLifetime(lifetime).catch(() => undefined);
    throw error;
  });
  controllers.set(lifetime, constructing);
  try {
    bindWorkflowGoalHostLifetimeFence(lifetime, retireOwned);
    // Reserved in controllers before trusted code can reenter. No construction
    // continuation or resource opening runs until this synchronous turn ends.
    const observed: unknown = bindOwnedCleanup?.(retireOwned);
    if (observed !== undefined) {
      // Reject async observers, but never join their arbitrary continuation.
      if (observed instanceof Promise) void observed.catch(() => undefined);
      throw new Error("Native execution owned cleanup observer must return undefined synchronously");
    }
    live();
  } catch (error) {
    void retireOwned().catch(() => undefined);
    void revokeWorkflowGoalHostLifetime(lifetime).catch(() => undefined);
    void constructing.catch(() => undefined);
    return Promise.reject(error);
  }
  return constructing;
}
