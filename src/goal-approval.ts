/**
 * Goal approval is optional by default: Pi shows the Goal's summary and starts
 * it without waiting for a click. PI_WORKFLOW_GOAL_APPROVAL=required restores
 * the blocking Run / Change / Cancel dialog (and the pause/stop/continue
 * confirmations). Any other non-empty value also asks, so a typo never skips
 * an approval the person meant to keep.
 */
export const GOAL_APPROVAL_ENV = "PI_WORKFLOW_GOAL_APPROVAL";

export function goalApprovalRequired(env: NodeJS.ProcessEnv = process.env): boolean {
	const value = env[GOAL_APPROVAL_ENV]?.trim().toLowerCase();
	return !(value === undefined || value === "" || value === "optional");
}

/** Shown under the summary when the Goal starts without a click. */
export const GOAL_APPROVAL_OPTIONAL_NOTE =
	`No approval needed: it starts now. To stop it, ask Pi or use /workflow goal cancel <runId>. ` +
	`To be asked first, start Pi with ${GOAL_APPROVAL_ENV}=required.`;
