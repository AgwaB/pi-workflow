import {
  assertWorkflowGoalHostLifetimeCurrent, assertWorkflowGoalHostLifetimeSourcesCurrent,
  bindWorkflowGoalHostLifetimeFence, revokeWorkflowGoalHostLifetime,
  workflowGoalHostLifetimeSignal, type PreparedWorkflowGoalHostLifetime,
} from "./goal-workflow-runtime.js";
import { GOAL_MAX_EVENTS, digest, id, obj, parse } from "./goal-json.js";

/** In-memory scheduling observations, never execution/paid permission or verdicts. */
export interface GoalHostWorkObservation {
  readonly id: string;
  readonly fingerprint: string;
  readonly phase: "staged" | "running" | "settled" | "denied" | "unknown" | "revoked";
}
export interface GoalHostWorkQueue {
  stage(identity: Readonly<{ id: string; fingerprint: string }>,
    work: (signal: AbortSignal) => Promise<"known" | "denied" | "unknown">): GoalHostWorkObservation;
  observe(id: string): GoalHostWorkObservation | undefined;
  /** Original store post-release observer only. No driver promise is joined here. */
  startAfterLease(): undefined;
  readonly wakeGeneration: number;
  readonly dirty: boolean;
  consumeWake(generation: number): void;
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
    work: (signal: AbortSignal) => Promise<"known" | "denied" | "unknown"> }>();
  let wake = 0, consumed = 0, holds = 0;
  const changed = () => { wake++; };
  const observe = (key: string): GoalHostWorkObservation | undefined => {
    const entry = entries.get(key);
    return entry && Object.freeze({ ...entry.identity, phase: entry.phase });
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
    stage(identity: { id: string; fingerprint: string }, work: (signal: AbortSignal) => Promise<"known" | "denied" | "unknown">) {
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
            const result = await entry.work(signal);
            assertWorkflowGoalHostLifetimeCurrent(lifetime);
            if (entry.phase !== "running") return;
            entry.phase = result === "known" ? "settled" : result === "denied" ? "denied" : "unknown";
          } catch { if (entry.phase === "running") entry.phase = "unknown"; }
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
