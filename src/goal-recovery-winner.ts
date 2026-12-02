import { dirname, join, resolve } from "node:path";
import { readJson, syncFileAndDirectory, writeJsonExclusive } from "./store.js";

export type GoalRecoveryWinner =
	| { readonly kind: "ordinary"; readonly successorRunId: string }
	| { readonly kind: "campaign"; readonly campaignId: string; readonly stopSeq: number };

function winnerPath(cwd: string, runId: string): string {
	if (!/^[a-zA-Z0-9_-]+$/u.test(runId)) throw new Error("Invalid Goal recovery source ID");
	// Keep arbitration artifacts (including staging temps) out of the original's
	// strictly enumerated execution evidence and of the workflow run inventory.
	return join(resolve(cwd), ".pi", "workflow-goal-recovery-winners", `${runId}.json`);
}

export async function readGoalRecoveryWinner(cwd: string, runId: string): Promise<GoalRecoveryWinner | undefined> {
	const saved = await readJson<Record<string, unknown> | null>(winnerPath(cwd, runId));
	if (saved === undefined) return;
	if (saved?.schema === "goal-recovery-winner-v1" && saved.runId === runId) {
		if (saved.kind === "ordinary" && typeof saved.successorRunId === "string")
			return { kind: "ordinary", successorRunId: saved.successorRunId };
		if (saved.kind === "campaign" && typeof saved.campaignId === "string" && typeof saved.stopSeq === "number" && Number.isSafeInteger(saved.stopSeq))
			return { kind: "campaign", campaignId: saved.campaignId, stopSeq: saved.stopSeq };
	}
	throw new Error(`Goal run ${runId} has a damaged recovery winner record`);
}

/** The same immutable link decides both routes, even if a lease expires after its final owner check. */
export async function commitGoalRecoveryWinner(cwd: string, runId: string, choose: GoalRecoveryWinner,
	assertOwner: () => Promise<void>): Promise<void> {
	const path = winnerPath(cwd, runId);
	if (!await writeJsonExclusive(path, { schema: "goal-recovery-winner-v1", runId, ...choose }, undefined, assertOwner)) {
		const winner = await readGoalRecoveryWinner(cwd, runId);
		if (winner?.kind === "ordinary")
			throw new Error(`Goal run ${runId} already reserved ordinary recovery as ${winner.successorRunId}; check its publication status`);
		if (winner?.kind !== "campaign" || choose.kind !== "campaign" || winner.campaignId !== choose.campaignId || winner.stopSeq !== choose.stopSeq)
			throw new Error(`Goal run ${runId} already has a pending campaign restart; check campaign ${winner?.campaignId ?? "status"}`);
		// The owning campaign can replay an interrupted publication of the same release.
	}
	await syncFileAndDirectory(path);
	await syncFileAndDirectory(dirname(path));
}
