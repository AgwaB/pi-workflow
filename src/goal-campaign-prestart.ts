// KS: forensic proof for a legacy start that lost its workflow run ID.
// Only frozen workflow metadata is read; never follow task paths or load a host.
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { workflowDefinitionFingerprint } from "./execution-profile.js";
import { goalInvocationRequest } from "./goal-workflow-generated-template.js";
import { parseGoalWorkflowSpec } from "./goal-workflow-schema.js";
import { acquireRunFileLease, isWorkflowRunLeaseLive, syncFileAndDirectory, workflowRunDir, workflowsRoot,
	WORKFLOW_AUTO_ROUTER_RUNS, WORKFLOW_PRESTART_VOID_FILE, writeJsonExclusive } from "./store.js";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
export class PrestartProofError extends Error {}
const fail = (reason: string): never => { throw new PrestartProofError(reason); };

export async function readPrestartMetadata(path: string): Promise<Record<string, unknown> | null> {
	const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
		if (missing(error)) return null; throw error;
	});
	if (!handle) return null;
	try {
		const info = await handle.stat();
		if (!info.isFile() || info.size > 32 * 1024 * 1024) return fail("workflow metadata is not a bounded regular file");
		const value: unknown = JSON.parse(await handle.readFile("utf8"));
		return record(value) ? value : fail("workflow metadata is damaged");
	} finally { await handle.close(); }
}

export interface PrestartSearch {
	readonly definitionPath: string;
	readonly definitionFingerprint: string;
	readonly submittedTask: string;
	readonly requestSha256: string;
	readonly since: number;
	readonly earlierRuns: ReadonlySet<string>;
}

export async function findPrestartWorkflow(cwd: string, expected: PrestartSearch): Promise<string | undefined> {
	const root = workflowsRoot(cwd);
	const physical = await realpath(root).catch(error => { if (missing(error)) return null; throw error; });
	// A missing workflows directory is an empty inventory, but a broken symlink is not.
	if (physical === null) {
		if (await lstat(join(cwd, ".pi")).then(s => s.isSymbolicLink(), error => { if (missing(error)) return false; throw error; }) ||
			await lstat(root).then(() => true, error => { if (missing(error)) return false; throw error; }))
			return fail("workflow inventory path is ambiguous");
		return;
	}
	if (physical !== join(await realpath(cwd), ".pi", "workflows")) return fail("workflow inventory path is ambiguous");
	const candidates: string[] = [], present = new Set<string>();
	let retentionAfterConsent = false;
	for (const dirent of await readdir(root, { withFileTypes: true })) {
		if (dirent.name.startsWith(".goal-retention-") && (await lstat(join(root, dirent.name))).mtimeMs >= expected.since)
			retentionAfterConsent = true;
		if (dirent.isSymbolicLink()) return fail("workflow inventory contains a symlink");
		if (!dirent.isDirectory()) continue;
		const id = dirent.name, dir = workflowRunDir(cwd, id);
		present.add(id);
		if (expected.earlierRuns.has(id)) continue;
		if (await realpath(dir) !== join(physical, id)) return fail("workflow run path is ambiguous");
		// The one-shot auto-router owns this exact reserved container, not a
		// workflow run. Do not ignore arbitrary incomplete run directories.
		if (id === WORKFLOW_AUTO_ROUTER_RUNS) continue;
		const run = await readPrestartMetadata(join(dir, "run.json"));
		// Frozen compile is written before run.json, and preserves the raw submitted task.
		const compiled = await readPrestartMetadata(join(dir, "compiled.json"));
		const samePath = typeof run?.specPath === "string" && resolve(cwd, run.specPath) === expected.definitionPath;
		const policies = Array.isArray(compiled?.tasks) ? compiled.tasks.filter(task => record(task) && task.kind === "goal") : [];
		const sameTask = compiled?.task === expected.submittedTask;
		const policy = policies.length === 1 ? policies[0] : undefined;
		if (!samePath && !sameTask) {
			// A completed inventory entry must have enough frozen data to rule it out.
			// Unpublished directories are also ambiguous: the launch may have failed
			// during publication. No zero-candidate result on such a snapshot.
			if (!run || run.schemaVersion !== 1 || run.runId !== id || !compiled || !Array.isArray(compiled.tasks))
				return fail("workflow inventory is incomplete (run or frozen compile missing)");
			continue;
		}
		if (!run || run.schemaVersion !== 1 || run.runId !== id || !sameTask || !samePath || !record(policy?.goal) ||
			typeof run.createdAt !== "string" || !(Date.parse(run.createdAt) >= expected.since) ||
			policy.stageId !== "goal" || policy.goal.definitionFingerprint !== expected.definitionFingerprint ||
			workflowDefinitionFingerprint(policy.goal.definition) !== expected.definitionFingerprint)
			return fail("workflow identity matching the campaign request is incomplete or changed");
		const definition = parseGoalWorkflowSpec(policy.goal.definition);
		if (sha(goalInvocationRequest(definition, expected.submittedTask)) !== expected.requestSha256)
			return fail("workflow invocation does not match the campaign consent");
		candidates.push(id);
		if (candidates.length > 1) return fail("multiple workflow runs match this attempt's consent");
	}
	if (!candidates.length) {
		if (retentionAfterConsent) return fail("retention may have removed a workflow from this inventory after consent");
		// The cache cannot prove absence, but positive evidence of a missing
		// publication must not be ignored just because its directory is gone.
		const cache = await readPrestartMetadata(join(root, "index.json"));
		if (cache && (!Array.isArray(cache.runs) || cache.runs.some(row => !record(row) || typeof row.runId !== "string" ||
			(!present.has(row.runId) && (typeof row.createdAt !== "string" || !(Date.parse(row.createdAt) < expected.since))))))
			return fail("the index names a workflow that may be missing from the inventory");
	}
	return candidates[0];
}

// Allow only publication-time data. An empty tasks root is created before
// run.json; any entry below it can include attempts, subagents, sessions and
// paid receipts/frames. An unexpected run-level sidecar is evidence too.
const initialRunFields = new Set("schemaVersion nativeHost runId name description type artifactGraph status taskSummary cwd backend goalParticipation failurePolicy createdAt updatedAt specPath provenance routing executionProfile launch tasks".split(" "));
const initialTaskFields = new Set("taskId specId displayName agent agentDescription agentFile roles status statusDetail runtime tools cwd worktree backendTaskId kind stageId dependsOn terminalBarrier artifactGraph generation sourceGeneration dynamicGenerated foreachGenerated files goalProfileConfiguration".split(" "));
const initialFiles = new Set(["run.json", "compiled.json", "spec.json", "launch-command.txt", "supervisor.json", "supervisor-lease.json", WORKFLOW_PRESTART_VOID_FILE]);
const initialDirs = new Set(["bundle", "tasks"]);

async function provePristine(cwd: string, id: string): Promise<void> {
	const dir = workflowRunDir(cwd, id);
	if (await realpath(dir) !== join(await realpath(cwd), ".pi", "workflows", id)) return fail("workflow run path is ambiguous");
	const mirrorRoot = join(cwd, ".pi", "workflow-subagents");
	const mirror = await lstat(mirrorRoot).catch(error => { if (missing(error)) return null; throw error; });
	if (mirror && (!mirror.isDirectory() || mirror.isSymbolicLink() || await lstat(join(mirrorRoot, id))
		.then(() => true, error => { if (missing(error)) return false; throw error; })))
		return fail("workflow subagent mirror contains session or execution evidence");
	const run = await readPrestartMetadata(join(dir, "run.json"));
	const compiled = await readPrestartMetadata(join(dir, "compiled.json"));
	if (!run || run.runId !== id || run.status !== "running" || Object.keys(run).some(key => !initialRunFields.has(key)) ||
		!Array.isArray(run.tasks) || !Array.isArray(compiled?.tasks) || run.tasks.length === 0 || run.tasks.length !== compiled.tasks.length ||
		!record(run.taskSummary) || run.taskSummary.total !== run.tasks.length || run.taskSummary.pending !== run.tasks.length ||
		Object.entries(run.taskSummary).some(([key, n]) => key !== "total" && key !== "pending" && n !== 0) ||
		run.tasks.some((task, i) => !record(task) || task.taskId !== `task-${i + 1}` || task.backendTaskId !== task.taskId ||
			task.specId !== (compiled.tasks as Array<{ id?: unknown }>)[i]?.id || task.status !== "pending" || task.statusDetail !== "pending" ||
			!record(task.worktree) || task.worktree.enabled !== false || task.worktree.path !== null || Object.keys(task.worktree).includes("snapshot") ||
			Object.keys(task).some(key => !initialTaskFields.has(key))))
		return fail("workflow run is not a pristine pending task inventory (task start evidence or damage)");
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if ((entry.isDirectory() && initialDirs.has(entry.name)) || (entry.isFile() && (initialFiles.has(entry.name) ||
			/^(?:supervisor|goal-recovery)\.lock(?:\.(?:abandoned|reclaim|release)-[a-zA-Z0-9-]+)?$/u.test(entry.name)))) continue;
		return fail("workflow run has an unexpected sidecar (start or recovery evidence)");
	}
	const taskEntries = await readdir(join(dir, "tasks")).catch(error => { if (missing(error)) return []; throw error; });
	if (taskEntries.length) return fail("workflow task directories contain start evidence (attempt/session/receipt data)");
	for (const file of ["supervisor.json", "supervisor-lease.json"]) {
		const supervisor = await readPrestartMetadata(join(dir, file));
		if (!supervisor) continue;
		const pid = supervisor.pid;
		if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1 || supervisor.lastTaskTransitionAt !== undefined ||
			supervisor.taskStatusCounts !== undefined) return fail("workflow supervisor evidence is ambiguous");
		try { process.kill(pid, 0); } catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") continue;
		}
		return fail("workflow supervisor is still alive or cannot be ruled out");
	}
}

export async function provePrestartWorkflow(cwd: string, id: string): Promise<void> {
	if (await isWorkflowRunLeaseLive(cwd, id)) return fail("workflow supervisor lease is live or unreadable");
	await provePristine(cwd, id);
}

export async function voidPrestartWorkflow(cwd: string, id: string, marker: Record<string, unknown>): Promise<void> {
	const recovery = await acquireRunFileLease(cwd, id, "goal-recovery");
	if (!recovery) return fail("workflow recovery is in progress");
	try {
		const lease = await acquireRunFileLease(cwd, id, "supervisor");
		if (!lease) return fail("workflow supervisor lease is busy");
		try {
			await provePristine(cwd, id);
			const path = join(workflowRunDir(cwd, id), WORKFLOW_PRESTART_VOID_FILE);
			await writeJsonExclusive(path, marker, undefined, async () => {
				await recovery.assertOwner(); await lease.assertOwner();
			}, workflowsRoot(cwd));
			if (!await hasPrestartVoid(cwd, id, marker)) return fail("workflow void marker differs from the pre-start proof");
			await syncFileAndDirectory(path);
			await syncFileAndDirectory(workflowRunDir(cwd, id));
		} finally { await lease.release(); }
	} finally { await recovery.release(); }
}

export async function hasPrestartVoid(cwd: string, id: string, marker: Record<string, unknown>): Promise<boolean> {
	const dir = workflowRunDir(cwd, id);
	if (await realpath(dir) !== join(await realpath(cwd), ".pi", "workflows", id)) return false;
	const durable = await readPrestartMetadata(join(dir, WORKFLOW_PRESTART_VOID_FILE));
	return durable !== null && Object.keys(durable).length === Object.keys(marker).length &&
		Object.entries(marker).every(([key, value]) => durable[key] === value);
}
