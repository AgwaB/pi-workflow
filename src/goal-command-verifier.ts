import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
	copyFile,
	lstat,
	mkdir,
	mkdtemp,
	open,
	readdir,
	readlink,
	realpath,
	rm,
	symlink,
	writeFile,
	chmod,
	unlink,
	access,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { goalHash } from "./goal-json.js";
import { goalFileContentIdentity, goalWorkspacePathCheck, type GoalFileValue } from "./goal-workspace.js";
import { assertCodeToolsInputPin, type CodeToolsCampaignInputs } from './goal-code-tools-campaign-authority.js';
import type { GoalWorkspaceHostHandle } from "./goal-workspace-host.js";

/** Producer of a Goal criterion judged by a user-authored command's exit code. */
export const GOAL_COMMAND_VERIFIER_PRODUCER = "command-exit-v1";
export const GOAL_COMMAND_DEFAULT_TIMEOUT_MS = 120_000;
export const GOAL_COMMAND_MAX_TIMEOUT_MS = 600_000;
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
/** sandbox-exec's exit status when exec of the sandboxed command fails. */
const SANDBOX_EXEC_FAILURE = 71;
/**
 * Retained output per stream. Evidence and replanning feedback are bounded
 * Goal JSON whose strings must stay under 16384 characters, so the tail plus
 * its truncation marker stays well inside that.
 */
const OUTPUT_TAIL_BYTES = 8_192;
/** After exit or timeout, stop waiting for output held open by escaped descendants. */
const OUTPUT_DRAIN_GRACE_MS = 2_000;
const MAX_COPY_FILES = 50_000;
const MAX_COPY_BYTES = 512 * 1024 * 1024;

export interface GoalCommandVerifierConfig {
	readonly argv: readonly string[];
	readonly timeoutMs?: number;
	/** Relative working directory inside the verification copy. */
	readonly cwd?: string;
}

export interface GoalCommandVerification {
	readonly schema: "goal-command-verification-v1";
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly sandbox: "macos-seatbelt";
	readonly exitCode: number | null;
	readonly signal: string | null;
	readonly timedOut: boolean;
	readonly durationMs: number;
	readonly stdoutTail: string;
	readonly stderrTail: string;
}

/** Validate an authored command verifier config; returns issue messages. */
export function goalCommandVerifierConfigIssues(value: unknown): string[] {
	if (!value || typeof value !== "object" || Array.isArray(value)) return ["must be an object"];
	const config = value as Record<string, unknown>;
	const issues: string[] = [];
	for (const key of Object.keys(config))
		if (!["argv", "timeoutMs", "cwd"].includes(key)) issues.push(`unknown key ${key}`);
	const argv = config.argv;
	if (!Array.isArray(argv) || argv.length < 1 || argv.length > 64 ||
		argv.some(part => typeof part !== "string" || part.length > 4096 || part.includes("\0")) ||
		!(argv[0] as string).trim())
		issues.push("argv must be 1-64 non-empty-first strings without NUL (no shell is used)");
	if (config.timeoutMs !== undefined && (!Number.isSafeInteger(config.timeoutMs) ||
		(config.timeoutMs as number) < 1_000 || (config.timeoutMs as number) > GOAL_COMMAND_MAX_TIMEOUT_MS))
		issues.push(`timeoutMs must be an integer between 1000 and ${GOAL_COMMAND_MAX_TIMEOUT_MS}`);
	if (config.cwd !== undefined) {
		try { goalWorkspacePathCheck(config.cwd); }
		catch { issues.push("cwd must be a safe relative path"); }
	}
	return issues;
}

/**
 * Before consent: the configured cwd must be a directory of the origin and a
 * bare command name must resolve on PATH (a relative path must exist in the
 * cwd), so a misconfigured command is refused instead of judging every
 * candidate not-met.
 */
export async function goalCommandVerifierPreflightIssues(originRoot: string,
	config: GoalCommandVerifierConfig): Promise<string[]> {
	const issues: string[] = [];
	const cwd = config.cwd ? join(originRoot, ...config.cwd.split("/")) : originRoot;
	if (!(await lstat(cwd).catch(() => null))?.isDirectory())
		issues.push(`cwd ${JSON.stringify(config.cwd)} is not a directory of the working tree`);
	else {
		const root = await realpath(originRoot), physical = await realpath(cwd);
		if (physical !== root && !physical.startsWith(`${root}${sep}`))
			issues.push(`cwd ${JSON.stringify(config.cwd)} leaves the working tree through a symbolic link`);
	}
	const command = config.argv[0]!;
	const executable = async (path: string) => {
		try { await access(path, constants.X_OK); return (await lstat(path).catch(() => null))?.isDirectory() !== true; }
		catch { return false; }
	};
	if (command.includes("/")) {
		if (!(await executable(isAbsolute(command) ? command : join(cwd, command))))
			issues.push(`command ${JSON.stringify(command)} is not an executable file`);
	} else {
		// Same lookup as the sandboxed run: relative (and empty) PATH entries
		// resolve against the command's working directory.
		const found = await Promise.all((process.env.PATH ?? "/usr/bin:/bin").split(delimiter)
			.map(directory => executable(join(isAbsolute(directory) ? directory : join(cwd, directory), command))));
		if (!found.includes(true)) issues.push(`command ${JSON.stringify(command)} was not found on PATH`);
	}
	return issues;
}

/** The command verifier only runs under the macOS Seatbelt sandbox. */
export function goalCommandSandboxAvailable(): boolean {
	return process.platform === "darwin" && existsSync(SANDBOX_EXEC);
}

function sbplString(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Seatbelt profile: writes only inside the verification root and device
 * nodes, no IP networking (local Unix sockets stay available), and no reads
 * of common credential stores. Everything else keeps default access, matching
 * the workspace-write sandboxes of other coding agents.
 */
export function goalCommandSandboxProfile(writableRoot: string, home = homedir(),
	readOnlyPaths: readonly string[] = [],
): string {
	const deniedReads = [".ssh", ".aws", ".gnupg", ".config", ".pi", ".gjc", ".docker", ".kube", ".netrc",
		".npmrc", ".pypirc", ".git-credentials", "Library/Keychains"].map(path => join(home, path));
	// Exclude both the files and every ancestor: chmod alone cannot prevent
	// unlink/rename or replacement of a containing directory in a writable copy.
	const protectedNames = new Set<string>();
	for (const file of readOnlyPaths) {
		if (!isAbsolute(file) || !file.startsWith(`${writableRoot}${sep}`))
			throw new Error("Goal sandbox reference escapes verification root");
		for (let path = file; path !== writableRoot; path = dirname(path))
			protectedNames.add(path);
		protectedNames.add(writableRoot);
	}
	const writable = protectedNames.size
		? `(require-all (subpath ${sbplString(writableRoot)}) ${[...protectedNames].map((path) => `(require-not (literal ${sbplString(path)}))`).join(" ")})`
		: `(subpath ${sbplString(writableRoot)})`;
	return [
		"(version 1)",
		"(allow default)",
		"(deny network-outbound (remote ip))",
		"(deny network-inbound (local ip))",
		"(deny network-bind (local ip))",
		`(deny file-read* ${deniedReads.map(path => `(subpath ${sbplString(path)})`).join(" ")})`,
		"(deny file-write*)",
		`(allow file-write* ${writable} (literal "/dev/null") (literal "/dev/zero")`,
		'  (regex #"^/dev/fd/") (regex #"^/dev/tty"))',
	].join("\n");
}

async function copyTree(source: string, target: string,
	budget: { files: number; bytes: number; maxFiles: number; maxBytes: number }, top = true,
	references: readonly string[] = [],
	prefix = "",
	checkPreparation?: () => void,
): Promise<void> {
	checkPreparation?.();
	await mkdir(target, { recursive: true });
	for (const entry of await readdir(source, { withFileTypes: true })) {
		checkPreparation?.();
		// Repository metadata and workflow run state are not part of the tree under test.
		if (top && (entry.name === ".git" || entry.name === ".pi")) continue;
		const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (references.includes(relativePath)) continue; // Host installs captured bytes, never another live epoch.
		const from = join(source, entry.name), to = join(target, entry.name);
		if (entry.name === "node_modules" && entry.isDirectory() &&
			!references.some((path) => path.startsWith(`${relativePath}/`))) {
			// Dependencies are shared read-only: the sandbox denies writes outside the copy.
			await symlink(from, to);
			continue;
		}
		if (entry.isSymbolicLink()) { await symlink(await readlink(from), to); continue; }
		if (entry.isDirectory()) { await copyTree(from, to, budget, false, references, relativePath, checkPreparation); continue; }
		if (!entry.isFile()) continue;
		const info = await lstat(from);
		budget.files += 1; budget.bytes += info.size;
		if (budget.files > budget.maxFiles || budget.bytes > budget.maxBytes)
			throw new Error("Goal command verifier workspace is too large to copy");
		await copyFile(from, to);
		checkPreparation?.();
		await chmod(to, info.mode & 0o777);
	}
}

async function readCandidateFile(path: string): Promise<{ bytes: Buffer; mode: GoalFileValue["mode"] } | null> {
	const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return null;
		throw error;
	});
	if (!info) return null;
	if (!info.isFile() || info.nlink !== 1) throw new Error("Goal candidate path is not a single-link regular file");
	const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	try { return { bytes: await handle.readFile(), mode: (info.mode & 0o111) ? "0755" : "0644" }; }
	finally { await handle.close(); }
}

/**
 * The overlay is written by the unsandboxed host, so no directory on the way
 * to a candidate path may be a symbolic link (for example the shared
 * node_modules link or a symlinked directory copied from the origin).
 */
async function assertRealDirectoryPath(work: string, relativePath: string): Promise<void> {
	const parts = relativePath.split("/");
	let current = work;
	for (const part of parts.slice(0, -1)) {
		current = join(current, part);
		const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return null;
			throw error;
		});
		if (!info) return;
		if (!info.isDirectory())
			throw new Error(`Goal candidate path crosses a non-directory in the verification copy: ${relativePath}`);
	}
}

function tail(chunks: Buffer[], total: number): string {
	const all = Buffer.concat(chunks);
	let start = all.length > OUTPUT_TAIL_BYTES ? all.length - OUTPUT_TAIL_BYTES : 0;
	// Start on a UTF-8 character boundary rather than inside a multibyte character.
	while (start > 0 && start < all.length && (all[start]! & 0xc0) === 0x80) start++;
	const kept = all.subarray(start);
	return (total > kept.length ? "…" : "") + kept.toString("utf8");
}

/**
 * Run a user-authored verification command against a copy of the origin
 * working tree with the current candidate files overlaid. The origin and the
 * candidate workspace are never written. The verdict is the exit code.
 */
export async function runGoalCommandVerifier(input: {
	readonly originRoot: string;
	readonly workspace: GoalWorkspaceHostHandle;
	readonly config: GoalCommandVerifierConfig;
	readonly signal?: AbortSignal;
	/** The candidate observed as the criterion subject; a different candidate is not run. */
	readonly expectedCandidateHash?: string;
	/** Host-only path + digest seal for a code-tools campaign, never authored verifier config. */
	readonly approvedInputs?: CodeToolsCampaignInputs;
	/** Test-only lower copy ceilings. */
	readonly copyLimits?: { readonly files?: number; readonly bytes?: number };
}): Promise<GoalCommandVerification> {
	const issues = goalCommandVerifierConfigIssues(input.config);
	if (issues.length) throw new Error(`Goal command verifier config invalid: ${issues.join("; ")}`);
	if (!goalCommandSandboxAvailable())
		throw new Error("Goal command verifier requires the macOS sandbox (sandbox-exec); the command was not run");
	if (!input.workspace.workspaceRoot)
		throw new Error("Goal command verifier requires a candidate workspace");
	input.signal?.throwIfAborted();
	const root = await realpath(await mkdtemp(join(tmpdir(), "goal-verify-")));
	try {
		const work = join(root, "work");
		const references = input.workspace.baseline?.referenceManifest?.files ?? [];
		// A separate preparation cap preserves the authored command's full run
		// deadline while bounding dense/large reference-copy work before launch.
		const preparationDeadline = performance.now() + (input.config.timeoutMs ?? GOAL_COMMAND_DEFAULT_TIMEOUT_MS);
		const checkPreparation = references.length ? () => {
			input.signal?.throwIfAborted();
			if (performance.now() >= preparationDeadline)
				throw new Error("Goal command reference preparation timed out; command was not run");
		} : undefined;
		if (references.length && !input.workspace.readReferencePage)
			throw new Error("Goal command reference original host observer unavailable");
		const copyBudget = { files: references.length, bytes: references.reduce((sum, file) => sum + file.bytes, 0),
			maxFiles: input.copyLimits?.files ?? MAX_COPY_FILES, maxBytes: input.copyLimits?.bytes ?? MAX_COPY_BYTES };
		if (copyBudget.files > copyBudget.maxFiles || copyBudget.bytes > copyBudget.maxBytes)
			throw new Error("Goal command verifier workspace is too large to copy");
		await copyTree(await realpath(input.originRoot), work, copyBudget, true, references.map((file) => file.path), "", checkPreparation);
		const candidate = await input.workspace.inspectCandidate();
		if (input.expectedCandidateHash !== undefined && goalHash(candidate) !== input.expectedCandidateHash)
			throw new Error("Goal candidate changed before command verification");
		for (const file of candidate.files) {
			checkPreparation?.();
			goalWorkspacePathCheck(file.path);
			const target = join(work, ...file.path.split("/"));
			await assertRealDirectoryPath(work, file.path);
			if (file.value === null) { await unlink(target).catch(() => undefined); continue; }
			const loaded = await readCandidateFile(join(input.workspace.workspaceRoot, ...file.path.split("/")));
			if (!loaded || goalHash(goalFileContentIdentity({ kind: "file", links: 1, mode: loaded.mode,
				hex: loaded.bytes.toString("hex") })) !== goalHash(goalFileContentIdentity(file.value)))
				throw new Error(`Goal candidate bytes changed before command verification: ${file.path}`);
			await mkdir(dirname(target), { recursive: true });
			await rm(target, { force: true });
			await writeFile(target, loaded.bytes, { mode: loaded.mode === "0755" ? 0o755 : 0o644 });
		}
		const protectedCopies: string[] = [];
		for (const reference of references) {
			checkPreparation?.();
			const target = join(work, ...reference.path.split("/"));
			await assertRealDirectoryPath(work, reference.path);
			await mkdir(dirname(target), { recursive: true });
			const destination = await open(
				target,
				constants.O_WRONLY |
					constants.O_CREAT |
					constants.O_EXCL |
					constants.O_NOFOLLOW,
				0o600,
			);
			try {
				const hash = createHash("sha256");
				let bytes = 0,
					cursor: string | undefined;
				if (input.workspace.readReferenceBytes) {
					// Whole-artifact host read (the paged reader re-observes the origin per 4 KiB page); custody is
					// re-asserted once after every reference is copied, below.
					input.signal?.throwIfAborted();
					checkPreparation?.();
					const content = await input.workspace.readReferenceBytes(reference.path);
					checkPreparation?.();
					hash.update(content);
					bytes = content.length;
					if (bytes > reference.bytes)
						throw new Error("Goal command reference copy exceeds consent-bound bytes");
					await destination.writeFile(content);
				} else for (;;) {
					input.signal?.throwIfAborted();
					checkPreparation?.();
					const page = await input.workspace.readReferencePage!(reference.path, cursor);
					checkPreparation?.();
					const content = Buffer.from(page.page.content, page.page.encoding);
					hash.update(content);
					bytes += content.length;
					if (bytes > reference.bytes)
						throw new Error("Goal command reference copy exceeds consent-bound bytes");
					await destination.writeFile(content);
					if (page.page.eof) break;
					if (!page.page.nextCursor || !content.length)
						throw new Error("Goal command reference copy failed to advance");
					cursor = page.page.nextCursor;
				}
				if (bytes !== reference.bytes || hash.digest("hex") !== reference.sha256)
					throw new Error(
						"Goal command reference copy differs from consent-bound bytes",
					);
				// Preserve the observed origin mode in its manifest, not as a write
				// grant (or an unreadable group-only mode) in the private verifier copy.
				await destination.chmod(0o444 | (reference.mode & 0o111));
				await destination.sync();
			} finally {
				await destination.close();
			}
			protectedCopies.push(target);
		}
		// Recheck source/mode drift and private artifact custody before launching.
		if (references.length && input.workspace.readReferenceBytes) {
			if (!input.workspace.assertReferencesCurrent)
				throw new Error("Goal command reference original custody observer unavailable");
			await input.workspace.assertReferencesCurrent();
		}
		if (
			goalHash(await input.workspace.inspectCandidate()) !== goalHash(candidate)
		)
			throw new Error("Goal sources changed during command copy");
		const home = join(root, "home"), temp = join(root, "tmp");
		await mkdir(home); await mkdir(temp);
		const cwd = input.config.cwd ? join(work, ...input.config.cwd.split("/")) : work;
		const cwdInfo = await lstat(cwd).catch(() => null);
		if (!cwdInfo?.isDirectory())
			throw new Error(`Goal command verifier cwd is not a directory in the working tree: ${input.config.cwd}`);
		// A symlinked ancestor must not move the command outside the copy.
		const physicalCwd = await realpath(cwd);
		if (physicalCwd !== work && !physicalCwd.startsWith(`${work}${sep}`))
			throw new Error(`Goal command verifier cwd leaves the working tree copy: ${input.config.cwd}`);
		const approved = input.approvedInputs;
		if (approved) {
			// Isolated interpreter (-I -S): unpinned files in the copy cannot shadow modules the approved oracle imports.
			if (input.config.cwd !== undefined || input.config.argv.length !== 4 || input.config.argv[0] !== '/usr/bin/python3'
				|| input.config.argv[1] !== '-I' || input.config.argv[2] !== '-S'
				|| input.config.argv[3] !== approved.oracle.path) throw new Error('GOAL_CODE_TOOLS_APPROVED_VERIFIER_ARGV_DRIFT');
			// Check what this process is about to execute/read, not the (possibly different) origin epoch.
			for (const pin of [approved.oracle, approved.nativePlan, ...approved.oracleData]) {
				goalWorkspacePathCheck(pin.path);
				await assertRealDirectoryPath(work, pin.path);
				const target = join(work, pin.path), captured = await readCandidateFile(target);
				if (!captured) throw new Error('GOAL_CODE_TOOLS_APPROVED_INPUT_DRIFT');
				assertCodeToolsInputPin(pin, pin.path, captured.bytes);
				protectedCopies.push(target);
			}
		}
		const timeoutMs = input.config.timeoutMs ?? GOAL_COMMAND_DEFAULT_TIMEOUT_MS;
		// A stop during copy/overlay must not start the command.
		input.signal?.throwIfAborted();
		const started = Date.now();
		checkPreparation?.();
		const outcome = await new Promise<{ exitCode: number | null; signal: string | null; timedOut: boolean;
			stdout: string; stderr: string }>((resolve, reject) => {
			if (input.signal?.aborted) { reject(input.signal.reason); return; }
			const child = spawn(SANDBOX_EXEC, ["-p", goalCommandSandboxProfile(root, homedir(), protectedCopies), ...input.config.argv], {
				cwd, detached: true, stdio: ["ignore", "pipe", "pipe"],
				env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: temp, LANG: "en_US.UTF-8",
					TERM: "dumb", CI: "1", NO_COLOR: "1" },
			});
			const capture = () => { const chunks: Buffer[] = []; let kept = 0, total = 0;
				return { chunks, add(chunk: Buffer) { total += chunk.length; chunks.push(chunk); kept += chunk.length;
					while (chunks.length > 1 && kept - chunks[0]!.length >= OUTPUT_TAIL_BYTES) kept -= chunks.shift()!.length; },
				get total() { return total; } }; };
			const stdout = capture(), stderr = capture();
			child.stdout!.on("data", chunk => stdout.add(chunk));
			child.stderr!.on("data", chunk => stderr.add(chunk));
			let timedOut = false, drain: NodeJS.Timeout | undefined;
			const killGroup = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already exited */ } };
			// A descendant that left the process group can hold the output pipes
			// open; stop reading after a short grace so the verdict is not delayed.
			const drainSoon = () => { drain ??= setTimeout(() => {
				child.stdout!.destroy(); child.stderr!.destroy(); }, OUTPUT_DRAIN_GRACE_MS); };
			const timer = setTimeout(() => { timedOut = true; killGroup(); drainSoon(); }, timeoutMs);
			const onAbort = () => { killGroup(); drainSoon(); };
			input.signal?.addEventListener("abort", onAbort, { once: true });
			child.once("error", error => { clearTimeout(timer); clearTimeout(drain);
				input.signal?.removeEventListener("abort", onAbort); reject(error); });
			// The deadline applies to the command, not to draining output held by
			// escaped descendants after it exited.
			child.once("exit", () => { clearTimeout(timer); killGroup(); drainSoon(); });
			child.once("close", (exitCode, signal) => {
				clearTimeout(timer); clearTimeout(drain); input.signal?.removeEventListener("abort", onAbort);
				killGroup();
				resolve({ exitCode, signal, timedOut, stdout: tail(stdout.chunks, stdout.total), stderr: tail(stderr.chunks, stderr.total) });
			});
		});
		input.signal?.throwIfAborted();
		if (
			goalHash(await input.workspace.inspectCandidate()) !== goalHash(candidate)
		)
			throw new Error("Goal sources changed during command verification");
		// sandbox-exec exits 71 when it cannot exec the command itself: that is a
		// definition problem, not a verdict about the candidate.
		if (outcome.exitCode === SANDBOX_EXEC_FAILURE && /^sandbox-exec: execvp\(\) of .* failed/m.test(outcome.stderr))
			throw new Error(`Goal command verifier could not start ${JSON.stringify(input.config.argv[0])}: ${outcome.stderr.trim()}`);
		return Object.freeze({
			schema: "goal-command-verification-v1" as const,
			argv: Object.freeze([...input.config.argv]),
			cwd: input.config.cwd ?? ".",
			sandbox: "macos-seatbelt" as const,
			exitCode: outcome.exitCode, signal: outcome.signal, timedOut: outcome.timedOut,
			durationMs: Date.now() - started,
			stdoutTail: outcome.stdout, stderrTail: outcome.stderr,
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

/** A command criterion is met only by a clean zero exit within the time limit. */
export function goalCommandVerdict(verification: GoalCommandVerification): "met" | "not-met" {
	return verification.exitCode === 0 && verification.signal === null && !verification.timedOut ? "met" : "not-met";
}

export function isGoalCommandVerification(value: unknown): value is GoalCommandVerification {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const v = value as Record<string, unknown>;
	return v.schema === "goal-command-verification-v1" && Array.isArray(v.argv) &&
		v.argv.every(part => typeof part === "string") && typeof v.cwd === "string" && v.sandbox === "macos-seatbelt" &&
		(v.exitCode === null || Number.isSafeInteger(v.exitCode)) && (v.signal === null || typeof v.signal === "string") &&
		typeof v.timedOut === "boolean" && Number.isSafeInteger(v.durationMs) &&
		typeof v.stdoutTail === "string" && typeof v.stderrTail === "string";
}
