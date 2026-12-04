import { goalHash } from "./goal-json.js";
import { assertGoalExecutionDriverGrantCurrent, type GoalExecutionDriverGrant } from "./goal-execution-session.js";
import { assertGoalExecutionCaptureBinding, assertGoalExecutionCaptureCurrent, goalExecutionCapturedSnapshot,
  type CapturedExecutionInputs } from "./goal-execution-capture.js";
import { openGoalExecutionRequestBudgetChannel, type GoalExecutionRequestBudgetChannel,
  type GoalExecutionRequestToken } from "./goal-execution-channel.js";
import { assertWorkflowGoalHostLifetimeCurrent, assertWorkflowGoalHostLifetimeSourcesCurrent,
  bindWorkflowGoalHostLifetimeFence, workflowGoalHostExecutionContext,
  workflowGoalHostLifetimeSignal, workflowGoalHostRequestBudget, type PreparedWorkflowGoalHostLifetime } from "./goal-workflow-runtime.js";

const allocated = new WeakSet<GoalExecutionDriverGrant>();
/** The SAME root ledger, never a constructor for additional model allowance.
 * All methods are private-host ports, not actor tools or serialized authority. */
export interface WorkflowGoalNativeRequests {
  reserve(id: string, commitment: string): Promise<GoalExecutionRequestToken>;
  release(token: GoalExecutionRequestToken): Promise<void>;
  /** All awaited work before the final physical guard, including source/capture
   * rechecks and the SAME root stable-ledger barrier. Reuse only the SAME token
   * after GoalRequestLedgerPending, never another reservation or model attempt. */
  preparePhysical(): Promise<void>;
  assertPhysical(token: GoalExecutionRequestToken, commitment: string): void;
  settle(token: GoalExecutionRequestToken, known: boolean): Promise<void>;
  describe(token: GoalExecutionRequestToken): ReturnType<GoalExecutionRequestBudgetChannel["describe"]>;
  close(): Promise<void>;
}

/** Called only INSIDE the original Core driver, after actual one-use paid Run.
 * Genuine original Goal lifetime + original capture + live Core paid grant are
 * all required. No status/JSON/caller-supplied budget can satisfy these checks.
 * In particular offline qualification cannot acquire real physical send tokens. */
export async function openWorkflowGoalNativeRequests(input: Readonly<{
  lifetime: PreparedWorkflowGoalHostLifetime; grant: GoalExecutionDriverGrant;
  capture: CapturedExecutionInputs; operationId: string;
  evidenceRoot: string; socketPath: string; attemptKey: string;
  publishCoverage?: Parameters<typeof openGoalExecutionRequestBudgetChannel>[0]["publishCoverage"];
}>): Promise<WorkflowGoalNativeRequests> {
  const { lifetime, grant, capture, operationId, evidenceRoot, socketPath, attemptKey, publishCoverage } = input;
  const snapshot = goalExecutionCapturedSnapshot(capture);
  const live = () => {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
    const kind = assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId,
      snapshot.profileHash, snapshot.snapshotHash);
    if (kind !== "paid") throw new Error("Offline execution cannot acquire original paid request tokens");
  };
  live();
  const context = workflowGoalHostExecutionContext(lifetime);
  if (!context.allowedEffects.includes("request-benchmark") || context.execution.paidApproval !== "required")
    throw new Error("Original Goal did not admit benchmark request effects");
  if (allocated.has(grant)) throw new Error("Original native request namespace consumed; no reopen/rebind");
  allocated.add(grant);
  const budget = workflowGoalHostRequestBudget(lifetime);
  let channel: GoalExecutionRequestBudgetChannel | undefined;
  let opening: Promise<GoalExecutionRequestBudgetChannel> | undefined;
  let closePromise: Promise<void> | undefined;
  let closed = false;
  const close = () => {
    if (closePromise) return closePromise;
    closed = true;
    // Publish owned cleanup before any continuation. Do not join a UI, SDK,
    // credential callback or driver promise; only this original local channel.
    closePromise = Promise.resolve().then(async () => {
      const owned = channel ?? await opening?.catch(() => undefined);
      if (owned) await owned.close();
    });
    return closePromise;
  };
  bindWorkflowGoalHostLifetimeFence(lifetime, close);
  const current = () => {
    if (closed) throw new Error("Original native request namespace retired");
    live();
  };
  try {
    opening = openGoalExecutionRequestBudgetChannel({ budget, evidenceRoot, socketPath, attemptKey,
      prefix: `ns-${goalHash({ operationId, snapshotHash: snapshot.snapshotHash })}`, stopped: workflowGoalHostLifetimeSignal(lifetime), live: current,
      async current() { current(); return context.rootRunId; },
      ...(publishCoverage ? { publishCoverage } : {}),
    });
    channel = await opening; current();
    const original = channel;
    return Object.freeze({
      reserve(id: string, commitment: string) { current(); return original.reserve({ id, commitment }); },
      release(token: GoalExecutionRequestToken) { current(); return original.release(token); },
      async preparePhysical() {
        current();
        await assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime);
        await assertGoalExecutionCaptureCurrent(capture);
        current();
        // Last await before the fixed native physical guard. Root ordinary and
        // native calls share this exact serialized ledger, including pending work.
        await budget.assertRequestLaunchAdmissible(current);
        current();
      },
      assertPhysical(token: GoalExecutionRequestToken, commitment: string) {
        current(); original.assertDispatchCurrent(token, commitment);
      },
      settle(token: GoalExecutionRequestToken, known: boolean) { current(); return original.settle(token, known); },
      describe(token: GoalExecutionRequestToken) { current(); return original.describe(token); },
      close,
    });
  } catch (error) {
    try { await close(); }
    catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Original native namespace failed; owned cleanup unresolved");
    }
    throw error;
  }
}
