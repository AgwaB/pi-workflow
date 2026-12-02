import { dirname, join, resolve } from "node:path";
import { assertSafeRunId, isSafeRunId, readJson, syncFileAndDirectory, writeJsonExclusive } from "./store.js";

export type GoalRecoveryWinner =
	| { readonly kind: "ordinary"; readonly successorRunId: string; readonly sourceSha256?: string }
	| { readonly kind: "campaign"; readonly campaignId: string; readonly stopSeq: number };

function winnerPath(cwd: string, runId: string): string {
	assertSafeRunId(runId);
	// Preserve the original CAS path for IDs it could already represent. Encode
	// other IDs in a disjoint namespace (bounded components, no Unicode folding).
	const dir = join(resolve(cwd), ".pi", "workflow-goal-recovery-winners");
	if (/^[a-zA-Z0-9_-]{1,250}$/u.test(runId)) return join(dir, `${runId}.json`);
	const chunks = Buffer.from(runId, "utf16le").toString("hex").match(/.{1,100}/gu)!;
	return join(dir, "encoded", ...chunks.slice(0, -1), `${chunks.at(-1)}.json`);
}

export async function readGoalRecoveryWinner(cwd: string, runId: string): Promise<GoalRecoveryWinner | undefined> {
	const saved = await readJson<Record<string, unknown> | null>(winnerPath(cwd, runId));
	if (saved === undefined) return;
	if (saved?.schema === "goal-recovery-winner-v1" && saved.runId === runId) {
		if (saved.kind === "ordinary" && isSafeRunId(saved.successorRunId) && saved.successorRunId !== runId &&
			(saved.sourceSha256 === undefined || (typeof saved.sourceSha256 === "string" && /^[a-f0-9]{64}$/u.test(saved.sourceSha256))))
			return { kind: "ordinary", successorRunId: saved.successorRunId,
				...(saved.sourceSha256 ? { sourceSha256: saved.sourceSha256 } : {}) };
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
		if (winner?.kind === "ordinary") {
			if (choose.kind !== "ordinary" || winner.successorRunId !== choose.successorRunId ||
				(winner.sourceSha256 !== undefined && winner.sourceSha256 !== choose.sourceSha256))
				throw new Error(`Goal run ${runId} already reserved ordinary recovery as ${winner.successorRunId}; check its publication status`);
		} else if (winner?.kind !== "campaign" || choose.kind !== "campaign" || winner.campaignId !== choose.campaignId || winner.stopSeq !== choose.stopSeq)
			throw new Error(`Goal run ${runId} already has a pending campaign restart; check campaign ${winner?.campaignId ?? "status"}`);
		// Only the same reservation can finish an interrupted publication.
	}
	await syncFileAndDirectory(path);
	// Encoded IDs may introduce more than one directory component.
	const root = join(resolve(cwd), ".pi", "workflow-goal-recovery-winners");
	for (let directory = dirname(path); ; directory = dirname(directory)) {
		await syncFileAndDirectory(directory);
		if (directory === root) break;
	}
	await assertOwner();
}
