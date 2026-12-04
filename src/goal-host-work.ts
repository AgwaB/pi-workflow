import {
  assertWorkflowGoalHostLifetimeCurrent, assertWorkflowGoalHostLifetimeSourcesCurrent,
  bindWorkflowGoalHostLifetimeFence, revokeWorkflowGoalHostLifetime,
  workflowGoalHostLifetimeSignal, type PreparedWorkflowGoalHostLifetime,
} from "./goal-workflow-runtime.js";
import { GOAL_MAX_EVENTS, digest, id, obj, parse } from "./goal-json.js";
import { GOAL_HOST_WORK_ERROR_MAX, sanitizeGoalHostWorkError } from "./goal-execution-session.js";
export { GOAL_HOST_WORK_ERROR_MAX, sanitizeGoalHostWorkError };

/** In-memory scheduling observations, never execution/paid permission or verdicts.
 * Saved waiting JSON cannot reconstruct this queue. Cold recovery without its
 * original live owner is blocked by the scheduler, never resumed/retried. */
export interface GoalHostWorkObservation {
  readonly id: string;
  readonly fingerprint: string;
  readonly phase: "staged" | "running" | "settled" | "denied" | "unknown" | "revoked";
  /** Sanitized original failure text, present only for UNKNOWN work that
   * reported/threw one, or DENIED work that reported its cause. Evidence only;
   * never a retry or authority input. */
  readonly error?: string;
}
/** Work may report UNKNOWN with its sanitized original cause instead of dropping it. */
export type GoalHostWorkResult = "known" | "denied" | "unknown" | Readonly<{ phase: "unknown" | "denied"; error: string }>;
const HOST_WORK_DENIED = "Host work was denied; it is not resumed or retried.";
const HOST_WORK_UNAVAILABLE = "Host work stopped with an UNKNOWN outcome; it is not resumed or retried.";
/** User-visible blocked reason. Includes the preserved original error when known. */
export function goalHostWorkBlockedMessage(observed: GoalHostWorkObservation | undefined): string {
  const error = (observed?.phase === "unknown" || observed?.phase === "denied") && typeof observed.error === "string"
    ? sanitizeGoalHostWorkError(observed.error) : undefined;
  if (observed?.phase === "denied" && error) return `${HOST_WORK_DENIED} Details: ${error}`;
  return error ? `${HOST_WORK_UNAVAILABLE} Details: ${error}` : HOST_WORK_UNAVAILABLE;
}
/** Canonical original host-work queue id for a Goal generation. The ONE
 * derivation shared by every native factory lane (offline and paid) that
 * stages generation work and by the engine that observes it. Lanes are kept
 * apart by queue/factory ownership (one queue per original lifetime/task) and
 * lane-specific operation ids, never by divergent queue ids. */
export function goalHostGenerationWorkId(generation: number): string {
  if (!Number.isSafeInteger(generation) || generation < 0) throw new Error("Goal host work generation must be a nonnegative integer");
  return `generation-${generation}`;
}
export interface GoalHostWorkQueue {
  stage(identity: Readonly<{ id: string; fingerprint: string }>,
    work: (signal: AbortSignal) => Promise<GoalHostWorkResult>): GoalHostWorkObservation;
  observe(id: string): GoalHostWorkObservation | undefined;
  /** Original store post-release observer only. No driver promise is joined here. */
  startAfterLease(): undefined;
  readonly wakeGeneration: number;
  readonly dirty: boolean;
  consumeWake(generation: number): void;
  /** Fixed synchronous restriction for the original native driver. This checks
   * pause/hold state only and NEVER grants SDK/request/paid permission. */
  assertMayStartRequest(): void;
  /** Prevent new jobs without aborting in-flight physical requests. */
  holdStarts(): { release(): void; deny(): void };
  stop(): Promise<void>;
}
const check = obj({ id, fingerprint: digest });

/** Original trusted host callbacks only; no actor-provided functions/permissions.
 * stopOwned joins existing publication/channel cleanup, NEVER the work/UI promise.
 * This queue does not issue model requests, allocate a budget or approve effects.
 */
export function createGoalHostWorkQueue(input: {
  lifetime: PreparedWorkflowGoalHostLifetime;
  stopOwned: () => Promise<void>;
}): GoalHostWorkQueue {
  const { lifetime, stopOwned } = input;
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const signal = workflowGoalHostLifetimeSignal(lifetime);
  const entries = new Map<string, { identity: { id: string; fingerprint: string };
    phase: GoalHostWorkObservation["phase"];
    started: boolean;
    error?: string;
    work: (signal: AbortSignal) => Promise<GoalHostWorkResult> }>();
  let wake = 0, consumed = 0, holds = 0;
  const changed = () => { wake++; };
  const observe = (key: string): GoalHostWorkObservation | undefined => {
    const entry = entries.get(key);
    return entry && Object.freeze({ ...entry.identity, phase: entry.phase,
      ...((entry.phase === "unknown" || entry.phase === "denied") && entry.error !== undefined ? { error: entry.error } : {}) });
  };
  signal.addEventListener("abort", () => {
    for (const entry of entries.values()) {
      if (entry.phase === "staged") entry.phase = "revoked";
      else if (entry.phase === "running") entry.phase = entry.started ? "unknown" : "revoked";
    }
    changed();
  }, { once: true });
  bindWorkflowGoalHostLifetimeFence(lifetime, stopOwned);
  return Object.freeze({
    stage(identity: { id: string; fingerprint: string }, work: (signal: AbortSignal) => Promise<GoalHostWorkResult>) {
      assertWorkflowGoalHostLifetimeCurrent(lifetime);
      const captured = parse<{ id: string; fingerprint: string }>(identity, check);
      const previous = entries.get(captured.id);
      if (previous) {
        if (previous.identity.fingerprint !== captured.fingerprint)
          throw new Error("Original host work identity changed; no replacement/replay");
        return observe(captured.id)!;
      }
      if (entries.size >= GOAL_MAX_EVENTS || typeof work !== "function")
        throw new Error("Original host work capacity/callback unavailable");
      entries.set(captured.id, { identity: captured, phase: "staged", started: false, work });
      changed(); return observe(captured.id)!;
    },
    observe,
    startAfterLease() {
      assertWorkflowGoalHostLifetimeCurrent(lifetime);
      if (holds) return undefined;
      for (const entry of entries.values()) {
        if (entry.phase !== "staged") continue;
        // Reserve synchronously before the first yield; a second scheduler cannot
        // start another original operation while source checks/UI/driver wait.
        entry.phase = "running"; changed();
        void (async () => {
          try {
            await assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime);
            assertWorkflowGoalHostLifetimeCurrent(lifetime);
            if (entry.phase !== "running") return;
            if (holds) { entry.phase = "staged"; return; }
            entry.started = true;
            let result: GoalHostWorkResult;
            try { result = await entry.work(signal); }
            catch (error) {
              // GD: the work may revoke the lifetime (controller UNKNOWN fence /
              // stopOwned) before rejecting; the abort listener then already made it
              // UNKNOWN. The original cause is still kept (evidence only, no retry).
              if (entry.phase === "running") entry.phase = "unknown";
              if (entry.phase === "unknown" && entry.error === undefined) entry.error = sanitizeGoalHostWorkError(error);
              return;
            }
            // GD: the work may itself fence/revoke the lifetime (controller UNKNOWN,
            // stopOwned) before reporting; the abort listener already made it UNKNOWN.
            // Keep the reported cause as evidence only; never upgrade/retry.
            const observedPhase = entry.phase as GoalHostWorkObservation["phase"]; // abort listener may have changed it
            if (observedPhase === "unknown" && entry.error === undefined && typeof result === "object" && result !== null)
              entry.error = sanitizeGoalHostWorkError((result as { error?: unknown }).error);
            assertWorkflowGoalHostLifetimeCurrent(lifetime);
            if (entry.phase !== "running") return;
            entry.phase = result === "known" ? "settled" : result === "denied" ? "denied"
              : typeof result === "object" && result !== null && result.phase === "denied" ? "denied" : "unknown";
            if ((entry.phase === "unknown" || entry.phase === "denied") && typeof result === "object" && result !== null)
              entry.error = sanitizeGoalHostWorkError((result as { error?: unknown }).error);
          } catch (error) {
            // Keep UNKNOWN/no-retry, but never discard the original cause.
            if (entry.phase === "running") { entry.phase = "unknown"; entry.error = sanitizeGoalHostWorkError(error); }
          }
          finally { changed(); }
        })();
      }
      return undefined;
    },
    get wakeGeneration() { return wake; },
    get dirty() { return wake !== consumed; },
    consumeWake(generation: number) {
      if (!Number.isSafeInteger(generation) || generation < 0 || generation > wake)
        throw new Error("Original host wake generation unavailable");
      consumed = Math.max(consumed, generation);
    },
    assertMayStartRequest() {
      assertWorkflowGoalHostLifetimeCurrent(lifetime);
      if (holds) throw new Error("Original host request starts are held; no dispatch");
    },
    holdStarts() {
      assertWorkflowGoalHostLifetimeCurrent(lifetime);
      holds++; let released = false;
      const release = () => { if (!released) { released = true; holds--; changed(); } };
      return Object.freeze({ release, deny() {
        if (released) return;
        release(); void revokeWorkflowGoalHostLifetime(lifetime).catch(() => undefined);
      } });
    },
    stop: () => revokeWorkflowGoalHostLifetime(lifetime),
  });
}
