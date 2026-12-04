// KI: read-only proof of the boundary before the Goal policy can hand off to native work.
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { hashDynamicRequest, parseDynamicEventsText } from "./dynamic-events.js";
import { projectDynamicState } from "./dynamic-state.js";
import { workflowDefinitionFingerprint as fingerprint } from "./execution-profile.js";
import { readPrestartMetadata as metadata } from "./goal-campaign-prestart.js";
import { hasNonSpawnableWorkflowLaunchAuthority } from "./launch-authority.js";
import { workflowTaskSessionId } from "./launch-session.js";
import { workflowRunDir } from "./store.js";
import type { WorkflowRunRecord, WorkflowTaskRunRecord } from "./types.js";

type Row = Record<string, unknown>;
const row = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/u.test(value);
const date = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const absent = (value: Row, keys: string) => keys.split(" ").every(key => !Object.hasOwn(value, key));
const only = (xs: unknown, value: string) => Array.isArray(xs) && xs.length === 1 && xs[0] === value;
const empty = (xs: unknown) => Array.isArray(xs) && xs.length === 0;
const paid = (name: string) => /^(?:goal-native|goal-paid|paid-lane|paid-frames?)(?:[-.]|$)/iu.test(name);
const unexpected = (name: string) => paid(name) || /^(?:goal-(?:evidence|recover(?:y|ed)|prestart|origin-apply)|(?:raw\.invalid|result\.transient)-attempt)(?:[-.]|$)/iu.test(name);
const info = (path: string) => lstat(path).catch(error => { if (error.code === "ENOENT") return null; throw error; });
const isDir = async (path: string) => (await info(path))?.isDirectory() === true;
// KI r2 (KI-R2-01): the pinned SDK registry keeps an (empty) `.locks` directory beside the backend run after a normal exit.
// Accept it only as a real, empty directory; an active lock, a pruning remnant, a symlink or anything else is still refused.
const emptyRealDir = async (path: string) => { const s = await info(path); return !!s && s.isDirectory() && !s.isSymbolicLink() && (await readdir(path)).length === 0; };

// Inspect names and file types, not log/session contents. A single headless mirror is
// ordinary Goal work; a foreign task, run or attempt in the mirror is not.
async function cleanTree(path: string): Promise<boolean> {
	for (const entry of await readdir(path, { withFileTypes: true })) {
		if (unexpected(entry.name) || !(entry.isDirectory() || entry.isFile())) return false;
		if (entry.isDirectory() && !await cleanTree(join(path, entry.name))) return false;
	}
	return true;
}

async function setupWorker(dir: string, mirror: string, run: Row, task: Row): Promise<boolean> {
	const runId = run.runId;
	if (!date(task.startedAt) || !date(task.completedAt) || Date.parse(task.startedAt) > Date.parse(task.completedAt)
		|| !absent(task, "resumeEvents outputRetry launchRetry foreachBatch foreachGenerated dispatchMap goal goalRoot")) return false;
	// Terminal materialization clears the live handle. Use the retained launch
	// barrier and check the terminal artifact and mirror against its identity.
	// A worker PID observed by the SDK may remain after terminal materialization;
	// the live handle, backend files and launch token must still be gone.
	if (!absent(task, "backendHandle backendFiles launchToken")
		|| (task.pid !== undefined && !(typeof task.pid === "number" && Number.isSafeInteger(task.pid) && task.pid > 0))) return false;
	const barrier = task.durableLaunchBarrier;
	if (!row(barrier) || barrier.version !== 2 || !Array.isArray(barrier.records) || barrier.records.length !== 1) return false;
	const b: unknown = barrier.records[0];
	if (!row(b) || !id(b.backendRunId) || !id(b.backendAttemptId) || task.backendTaskId !== b.backendRunId
		|| !["acknowledged", "released"].includes(String(b.phase)) || b.cancellation !== undefined) return false;
	const backend = b.backendRunId, attempt = b.backendAttemptId;
	const descriptor = b.descriptor;
	if (!row(descriptor) || descriptor.schema !== "pi-subagent-durable-launch-barrier-v2" || typeof descriptor.directory !== "string") return false;
	const barrierName = basename(descriptor.directory);
	const bootstrap = task.launchBootstrap, authority = task.launchAuthority;
	if (!row(bootstrap) || !Array.isArray(bootstrap.records) || bootstrap.records.length !== 1
		|| !row(authority) || !Array.isArray(authority.records) || authority.records.length !== 1) return false;
	const launch: unknown = authority.records[0];
	if (!row(launch) || !row(launch.grant) || !row(launch.grant.task) || !row(launch.state)
		|| launch.grant.runId !== runId || launch.grant.task.taskId !== task.taskId || launch.grant.task.specId !== task.specId
		|| launch.grant.attemptKey !== b.attemptKey || launch.grant.identitySha256 !== b.launchAuthoritySha256
		|| launch.state.phase !== "consumed" || launch.state.backendRunId !== backend || launch.state.backendAttemptId !== attempt
		|| !hasNonSpawnableWorkflowLaunchAuthority(run as unknown as WorkflowRunRecord, task as unknown as WorkflowTaskRunRecord,
			"pi-subagent/headless")) return false;
	for (const telemetry of [task.usage, task.timing, task.toolResultBudget]) {
		if (!row(telemetry) || telemetry.attempts === undefined) continue;
		if (!Array.isArray(telemetry.attempts) || telemetry.attempts.length > 1 || telemetry.attempts.some(a =>
			!row(a) || (a.backendRunId !== undefined && a.backendRunId !== backend) || a.backendAttemptId !== attempt)) return false;
	}
	if (!await isDir(dir) || !await cleanTree(dir) || !barrierName.startsWith(".launch-barrier-")
		|| !only((await readdir(dir)).filter(name => name.startsWith(".launch-barrier-")), barrierName)
		|| !await isDir(join(dir, barrierName))) return false;
	const terminal = await metadata(join(dir, "result.json"));
	if (!terminal || terminal.status !== task.status || (task.status === "interrupted" && (terminal.failureKind !== "stale"
		|| !row(terminal.subagent) || terminal.subagent.runId !== backend || terminal.subagent.attemptId !== attempt
		|| terminal.subagent.failureKind !== "stale"))) return false;
	const mirrorRun = join(mirror, backend), attempts = join(mirrorRun, "attempts");
	const mirrorEntries = await isDir(mirror) ? await readdir(mirror) : null;
	if (!mirrorEntries || !only(mirrorEntries.filter(name => name !== ".locks"), backend)
		|| (mirrorEntries.includes(".locks") && !await emptyRealDir(join(mirror, ".locks"))) || !await isDir(mirrorRun) || !await cleanTree(mirrorRun)
		|| !await isDir(attempts) || !only(await readdir(attempts), attempt) || !await isDir(join(attempts, attempt))) return false;
	const m = await metadata(join(mirrorRun, "run.json"));
	const result = await metadata(join(attempts, attempt, "result.json"));
	if (!m || !result || m.runId !== backend || m.correlationId !== `${runId}:${task.taskId}` || m.latestAttemptId !== attempt
		|| m.activeAttemptId !== null || m.interrupt !== undefined || !Array.isArray(m.attempts) || m.attempts.length !== 1 || !row(m.attempts[0])
		|| m.attempts[0].attemptId !== attempt || result.runId !== backend || result.attemptId !== attempt
		|| m.status !== result.status || m.attempts[0].status !== result.status) return false;
	// KI r2 (KI-R2-02): a session the SDK recorded must be this task's session; a terminal failure reason the registry recorded
	// for the run or its attempt must agree with the attempt result (stale reconcile leaves the session optional).
	const expectedSession = workflowTaskSessionId(run as unknown as WorkflowRunRecord, task as unknown as WorkflowTaskRunRecord);
	const meta = row(result.metadata) ? result.metadata : {};
	const sessions = [meta.sessionId, row(meta.session) ? meta.session.id : undefined].filter(value => value !== undefined);
	if (sessions.some(value => value !== expectedSession)) return false;
	if ((m.failureKind !== undefined && m.failureKind !== result.failureKind)
		|| (row(m.attempts[0]) && m.attempts[0].failureKind !== undefined && m.attempts[0].failureKind !== result.failureKind)) return false;
	return task.status === "completed" ? result.status === "completed" : result.status === "failed" && result.failureKind === "stale";
}

// Only positive, immutable lineage evidence can exempt a run from KI's table veto.
// Missing, unreadable and mutable execution evidence cannot.
export async function goalRunHasNonKILineage(cwd: string, runId: string): Promise<boolean> {
	if (!id(runId)) return false;
	const run = await (async () => {
		const dir = workflowRunDir(cwd, runId);
		if (await realpath(dir) !== join(await realpath(cwd), ".pi", "workflows", runId)) return null;
		return await metadata(join(dir, "run.json"));
	})().catch(() => null);
	return !!run && run.schemaVersion === 1 && run.runId === runId && (
		(row(run.goalRecovery) && id(run.goalRecovery.fromRunId) && run.goalRecovery.fromRunId !== runId)
		|| id(run.parentRunId));
}

const rootId = "goal.$rootPlanner.main", policyId = "goal.main", resultId = "goal.result";
export async function interruptedGoalSetupOnly(cwd: string, runId: string): Promise<boolean | "retry"> {
	if (!id(runId)) return false;
	const dir = workflowRunDir(cwd, runId);
	if (await realpath(dir) !== join(await realpath(cwd), ".pi", "workflows", runId)) return false;
	const run = await metadata(join(dir, "run.json")), graph = await metadata(join(dir, "compiled.json"));
	if (!run || run.schemaVersion !== 1 || run.runId !== runId || run.status !== "interrupted" || !row(run.goalParticipation)
		|| !absent(run, "goal goalChild goalRecovery parentRunId goalGeneratedMaterialization foreachBatches loopStates invalidationJournal")
		|| graph?.schemaVersion !== 1 || graph.name !== run.name || graph.type !== run.type
		|| fingerprint(graph.backend) !== fingerprint(run.backend)
		|| !Array.isArray(graph.tasks) || !Array.isArray(run.tasks) || graph.tasks.length !== run.tasks.length) return false;
	// A recorded recovery rules out KI. An unreadable sibling may simply be
	// publishing its initial record; that is not proof of contradictory history.
	const root = join(await realpath(cwd), ".pi", "workflows");
	let inventoryIncomplete = false;
	const entries = await readdir(root, { withFileTypes: true }).catch(() => null);
	if (!entries) return "retry";
	for (const entry of entries) {
		if (entry.name === runId || !entry.name.startsWith("workflow_")) continue;
		if (!entry.isDirectory()) { if (entry.isSymbolicLink()) inventoryIncomplete = true; continue; }
		const other = await metadata(join(root, entry.name, "run.json")).catch(() => null);
		const recovery = other?.goalRecovery;
		if (row(recovery) && recovery.fromRunId === runId) return false;
		if (!other || other.schemaVersion !== 1 || other.runId !== entry.name) inventoryIncomplete = true;
	}
	if (inventoryIncomplete) return "retry";
	const tasks = new Map<string, Row>(), compiled = new Map<string, Row>();
	for (const [i, task] of run.tasks.entries()) {
		const spec: unknown = graph.tasks[i];
		if (!row(task) || !id(task.taskId) || typeof task.specId !== "string" || tasks.has(task.specId) || !row(spec) || spec.id !== task.specId
			|| spec.stageId !== task.stageId || spec.kind !== task.kind || !Array.isArray(spec.dependsOn)
			|| fingerprint(spec.dependsOn) !== fingerprint(task.dependsOn) || task.terminalBarrier !== undefined
			|| !absent(task, "generation sourceGeneration") || !absent(spec, "generation sourceGeneration")) return false;
		tasks.set(task.specId, task); compiled.set(task.specId, spec);
	}
	const planner = tasks.get(rootId), policy = tasks.get(policyId), result = tasks.get(resultId);
	const staticPolicy = compiled.get(policyId), frozenGoal = staticPolicy?.goal;
	if (!planner || planner.taskId !== "task-1" || planner.kind !== "single" || planner.stageId !== "goal.$rootPlanner" || !empty(planner.dependsOn)
		|| !policy || policy.taskId !== "task-2" || policy.kind !== "goal" || policy.stageId !== "goal" || policy.status !== "skipped"
		|| policy.statusDetail !== "skipped_after_dependency_failure" || !date(policy.completedAt) || !staticPolicy || !row(frozenGoal)
		|| !row(frozenGoal.definition) || frozenGoal.definitionFingerprint !== fingerprint(frozenGoal.definition)
		|| policy.backendTaskId !== policy.taskId || !absent(policy, "goal backendHandle backendFiles pid launchToken durableLaunchBarrier launchBootstrap launchAuthority resumeEvents launchRetry outputRetry")) return false;
	const dynamicDir = join(dir, "dynamic"), tasksDir = join(dir, "tasks");
	// The shared ordinary-recovery lease is not execution evidence; its JSON
	// recovery marker (or a successor in the inventory) still vetoes KI.
	const recoveryLock = /^goal-recovery\.lock(?:\.(?:abandoned|reclaim|release)-[a-zA-Z0-9-]+)?$/u;
	if ((await readdir(dir, { withFileTypes: true })).some(e => unexpected(e.name) && !(e.isFile() && recoveryLock.test(e.name)))
		|| !await isDir(tasksDir)) return false;
	const mirrorRoot = join(cwd, ".pi", "workflow-subagents", runId);
	if (await realpath(mirrorRoot) !== join(await realpath(cwd), ".pi", "workflow-subagents", runId)) return false;
	const expected = result ? ["task-1", "task-3"] : ["task-1"];
	if (JSON.stringify((await readdir(mirrorRoot)).sort()) !== JSON.stringify(expected)
		|| (await readdir(tasksDir)).some(name => ![...expected, "task-2"].includes(name))
		|| !await setupWorker(join(tasksDir, "task-1"), join(mirrorRoot, "task-1"), run, planner)) return false;
	const policyDir = join(tasksDir, "task-2"), policyInfo = await info(policyDir);
	// The scheduler never launches a backend for goal.main at this boundary.
	if (policyInfo && (!policyInfo.isDirectory() || !await cleanTree(policyDir) ||
		(await readdir(policyDir)).some(name => !["artifacts", "task.md", "system-prompt.md", "source-manifest.json", "workflow-artifact-extension.ts"].includes(name)))) return false;
	if (!result) return tasks.size === 2 && planner.status === "interrupted" && absent(policy, "startedAt goalRoot")
		&& only(policy.dependsOn, rootId) && (staticPolicy.contextDependsOn === undefined || only(staticPolicy.contextDependsOn, rootId))
		&& !await info(dynamicDir);

	const lineage = policy.goalRoot, producer = compiled.get(resultId)!;
	if (tasks.size !== 3 || planner.status !== "completed" || result.taskId !== "task-3" || result.kind !== "dynamic-agent"
		|| result.stageId !== "goal" || result.status !== "interrupted" || !date(policy.startedAt) || !date(result.startedAt) || !date(result.completedAt)
		|| Date.parse(policy.startedAt) < Date.parse(planner.completedAt as string) || Date.parse(result.startedAt) < Date.parse(policy.startedAt)
		|| Date.parse(policy.completedAt) < Date.parse(result.completedAt)
		|| !only(policy.dependsOn, resultId) || !only(staticPolicy.contextDependsOn, resultId)
		|| !only(result.dependsOn, rootId) || !only(producer.contextDependsOn, rootId)
		|| !row(lineage) || lineage.definitionFingerprint !== frozenGoal.definitionFingerprint
		|| !Array.isArray(lineage.generations) || lineage.generations.length !== 1) return false;
	const gen: unknown = lineage.generations[0];
	const plan = await metadata(join(tasksDir, "task-1", "control.json"));
	if (!row(gen) || gen.generation !== 0 || gen.plannerSpecId !== rootId || gen.workerControllerSpecId !== policyId
		|| !row(gen.slots) || !only(Object.keys(gen.slots), "result") || gen.slots.result !== resultId
		|| !absent(gen, "children verifiers outcome failedCandidateFingerprint") || !plan || plan.schema !== "goal-root-plan-v1"
		|| plan.digest !== frozenGoal.definitionFingerprint || gen.planFingerprint !== fingerprint(plan)
		|| !Array.isArray(plan.proposedTasks) || plan.proposedTasks.length !== 1 || !row(plan.proposedTasks[0])
		|| plan.proposedTasks[0].id !== "result" || plan.proposedTasks[0].workflow !== undefined) return false;
	if (!await isDir(dynamicDir) || (await readdir(dynamicDir)).sort().join(",") !== "events.jsonl,state.json") return false;
	const eventFile = await open(join(dynamicDir, "events.jsonl"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	const events = await (async () => {
		try {
			const stat = await eventFile.stat();
			return stat.isFile() && stat.size <= 32 * 1024 * 1024 ? parseDynamicEventsText(await eventFile.readFile("utf8")) : [];
		} finally { await eventFile.close(); }
	})();
	const event = events[0];
	const generated = producer.dynamicGenerated, request = event?.payload.request;
	if (events.length !== 1 || !event || event.seq !== 1 || event.runId !== runId || event.type !== "task.generated"
		|| event.controllerSpecId !== policyId || event.opId !== `${policyId}:agent:result` || event.payload.taskId !== resultId
		|| !date(event.timestamp) || Date.parse(event.timestamp) < Date.parse(policy.startedAt) || Date.parse(event.timestamp) > Date.parse(result.startedAt)
		|| !row(request) || request.id !== "result" || request.profile !== "worker" || request.branchId !== undefined
		|| event.payload.branchId !== undefined || event.requestHash !== hashDynamicRequest(request)
		|| !row(generated) || generated.controllerSpecId !== policyId || generated.opId !== event.opId || generated.requestHash !== event.requestHash
		|| generated.profileSlot !== "workerDefaults" || !row(result.dynamicGenerated) || fingerprint(result.dynamicGenerated) !== fingerprint(generated)
		|| !row(event.payload.compiledTask) || fingerprint(event.payload.compiledTask) !== fingerprint(producer)
		|| fingerprint(await metadata(join(dynamicDir, "state.json"))) !== fingerprint(projectDynamicState(runId, events))) return false;
	return await setupWorker(join(tasksDir, "task-3"), join(mirrorRoot, "task-3"), run, result);
}
