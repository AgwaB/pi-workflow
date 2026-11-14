import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { showGoalConsentDialog } from "./goal-consent-dialog.js";
import { formatGoalPaidExecutionApproval, parseGoalPaidExecutionView, GOAL_PAID_APPROVAL_CHOICES,
  GOAL_PAID_APPROVAL_RUN, GOAL_PAID_APPROVAL_TITLE, type GoalPaidExecutionView } from "./goal-execution-approval.js";
import type { GoalExecutionApproval, GoalExecutionApprovalPrompt, GoalExecutionSession, GoalExecutionStatus } from "./goal-execution-session.js";

/** Trusted extension-local port only. Never register this function, its context,
 * capability or decision as a model tool. The adapter must supply the original
 * interactive context and original admission/snapshot binding, not caller JSON. */
export async function presentGoalPaidExecutionApproval(input: {
  ctx: ExtensionContext;
  session: GoalExecutionSession;
  prompt: GoalExecutionApprovalPrompt;
  capability: GoalExecutionApproval;
  view: unknown;
  signal: AbortSignal;
  assertOriginal(view: GoalPaidExecutionView, prompt: GoalExecutionApprovalPrompt): void;
  width?: number;
}): Promise<GoalExecutionStatus> {
  const { ctx, session, prompt, capability, signal, assertOriginal } = input;
  if (!ctx.hasUI || ctx.mode !== "tui" ||
      (typeof ctx.ui.custom !== "function" && typeof ctx.ui.select !== "function"))
    throw new Error("Paid execution requires the original interactive Pi screen; no headless/RPC decision is accepted");
  const view = parseGoalPaidExecutionView(input.view);
  const current = () => {
    signal.throwIfAborted();
    if (view.operationId !== prompt.request.operationId || view.candidateHash !== prompt.request.expectedCandidateHash ||
        view.candidateHash !== prompt.snapshot.candidateHash || view.snapshotHash !== prompt.snapshot.snapshotHash ||
        view.profileHash !== prompt.profile.profileHash || view.profileHash !== prompt.snapshot.profileHash)
      throw new Error("Paid execution display is not the original committed request/profile/snapshot");
    const result: unknown = assertOriginal(view, prompt);
    if (result !== undefined) {
      void Promise.resolve(result).catch(() => undefined); // Observe, never accept, an invalid async assertion.
      throw new Error("Paid execution original binding check must be synchronous");
    }
    signal.throwIfAborted();
  };
  current();
  const width = input.width ?? (process.stdout.columns ? process.stdout.columns - 4 : undefined);
  const summary = formatGoalPaidExecutionApproval(view, width);
  const choice = await showGoalConsentDialog(ctx, GOAL_PAID_APPROVAL_TITLE, summary,
    GOAL_PAID_APPROVAL_CHOICES, signal);
  // An affirmative reply cannot survive cancellation, ownership loss or a changed
  // commitment while the screen was open. Core consumes the opaque token before await.
  current();
  return session.decideApproval(capability, choice === GOAL_PAID_APPROVAL_RUN ? "approve" : "deny");
}
