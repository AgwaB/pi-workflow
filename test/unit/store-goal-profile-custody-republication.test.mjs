// Regression: a writer that re-reads run.json from disk after the published Goal
// profile configuration was replaced outside its owner must not republish it.
// Deterministic: drives the exact readRunRecord -> writeRunRecord path after tampering.
import assert from "node:assert/strict";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
	artifactGraphWorkflowSpec,
	compileWorkflow,
	createRunRecord,
	flushPendingIndexUpdatesForTests,
	makeProject,
	readRunRecord,
	withRunLease,
	writeAgent,
	writeRunRecord,
} from "./unit-test-support.mjs";
import { writeCompiledRunArtifact } from "../../.tmp/unit/store.js";

const original = "d".repeat(64);
const tampered = "f".repeat(64);

async function fixture(t) {
	const cwd = makeProject();
	t.after(async () => {
		await flushPendingIndexUpdatesForTests().catch(() => undefined);
		rmSync(cwd, { recursive: true, force: true });
	});
	writeAgent(cwd, "unit-scout", "read");
	const compiled = await compileWorkflow(artifactGraphWorkflowSpec(), { cwd, task: "Goal profile custody" });
	const policy = compiled.tasks[0];
	policy.goal = { ...(policy.goal ?? {}), definitionFingerprint: original };
	const runId = "workflow_goal_profile_custody_republication";
	const { run } = await createRunRecord(cwd, compiled, join(cwd, "custody.json"), { runId });
	const task = run.tasks.find(candidate => candidate.specId === policy.id);
	task.goalProfileConfiguration = {
		schemaVersion: 1,
		policyDefinitionFingerprint: original,
		confirmationRootProfile: { templateFingerprint: original },
		acceptedRevisions: [],
	};
	await writeCompiledRunArtifact(cwd, runId, compiled);
	await withRunLease(cwd, runId, signal => writeRunRecord(cwd, run, signal));
	return { cwd, runId, specId: policy.id, runFile: join(cwd, ".pi", "workflows", runId, "run.json") };
}

const freshReadWriter = ({ cwd, runId, specId }, detail) => withRunLease(cwd, runId, async signal => {
	const current = await readRunRecord(cwd, runId);
	const task = current.tasks.find(candidate => candidate.specId === specId);
	task.statusDetail = detail;
	await writeRunRecord(cwd, current, signal);
});

test("fresh-read writer still publishes while the sealed Goal profile fingerprint is current", async t => {
	const state = await fixture(t);
	await freshReadWriter(state, "legitimate_transition");
	const durable = JSON.parse(readFileSync(state.runFile, "utf8"));
	const task = durable.tasks.find(candidate => candidate.specId === state.specId);
	assert.equal(task.statusDetail, "legitimate_transition");
	assert.equal(task.goalProfileConfiguration.policyDefinitionFingerprint, original);
});

test("fresh-read writer refuses to republish a tampered Goal profile fingerprint", async t => {
	const state = await fixture(t);
	const root = JSON.parse(readFileSync(state.runFile, "utf8"));
	root.tasks.find(candidate => candidate.specId === state.specId)
		.goalProfileConfiguration.policyDefinitionFingerprint = tampered;
	const bytes = Buffer.from(JSON.stringify(root));
	const temporary = join(state.cwd, ".pi", "workflows", state.runId, ".TEST_ONLY-tamper.json");
	writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 });
	renameSync(temporary, state.runFile);
	const identity = statSync(state.runFile);
	await assert.rejects(freshReadWriter(state, "stale_republication"),
		/Goal profile configuration custody/);
	assert.deepEqual(readFileSync(state.runFile), bytes,
		"a fresh-read writer cannot restore authority or publish stale task state over tampered custody");
	const after = statSync(state.runFile);
	assert.deepEqual([after.dev, after.ino], [identity.dev, identity.ino]);
});
