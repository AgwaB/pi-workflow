import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
	constants,
	closeSync,
	fchmodSync,
	fsyncSync,
	fstatSync,
	openSync,
	readSync,
	writeSync,
	type BigIntStats,
} from "node:fs";
import {
	chmod,
	lstat,
	mkdir,
	open,
	opendir,
	realpath,
	writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { types } from "node:util";
import {
	createGoalExecutionBridge,
	snapshotGoalExecutionBridgeOptions,
	type GoalExecutionBridge,
	type GoalExecutionBridgeEvidence,
	type GoalExecutionBridgeOptions,
} from "./goal-execution-bridge.js";
import { observeGoalDockerProcess, type GoalDockerProcessIdentity,
	type GoalDockerProcessObserver } from "./goal-execution-process.js";

const SCHEMA = "goal-docker-input-v1";
const BACKEND = "python-docker-v1";
const LABEL = "io.pi.goal-execution";
const CONTROL_BYTES = 64 * 1024;
const MAX_FILES = 10_000;
const MAX_INPUT_BYTES = 512 * 1024 * 1024;
const BOOTSTRAP =
	'import runpy,sys; p=sys.argv[1]; sys.argv=[p]; sys.path.insert(0,"/input"); runpy.run_path(p,run_name="__main__")';
// Host-selected inert process, never derived from runner frames or scorer DATA.
const KEEPER = "import time; time.sleep(2147483647)";
const INSPECT =
	'{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Image}},"labels":{{json .Config.Labels}},"state":{{json .State}}}';

export interface GoalDockerInputFile {
	readonly path: string;
	readonly bytes: number;
	readonly sha256: string;
	readonly mode: 0o444 | 0o555;
}
export interface GoalDockerInputManifest {
	readonly schema: "goal-docker-input-v1";
	/** Strictly sorted, complete file census; only implied directories may exist. */
	readonly files: readonly GoalDockerInputFile[];
}
export interface GoalDockerLimits {
	readonly cpus: number;
	readonly memoryBytes: number;
	readonly pids: number;
	/** Size of the private /tmp tmpfs, not a claim about all container writes. */
	readonly scratchBytes: number;
	/** Preparation/execution deadline. Independently bounded cleanup can extend return
	 * latency; daemon failure is reported as retained/uncertain, never as termination.
	 */
	readonly wallMs: number;
	readonly stdoutBytes: number;
	readonly stderrBytes: number;
	readonly controlTimeoutMs: number;
}
/** Trusted host policy, NOT an actor/tool request or a serializable capability.
 * The broker selects every field, including roots, executable and installed image.
 * Requires a Linux container daemon and a safe preprovisioned Python image.
 * Portable path checks are not protection against a hostile same-UID writer or kernel.
 */
export interface GoalDockerJobOptions {
	readonly dockerExecutable: string;
	readonly daemonEndpoint: string;
	readonly imageId: string;
	/** Canonical, read-only materialization: directories 0555, files 0444/0555. */
	readonly inputRoot: string;
	readonly manifest: GoalDockerInputManifest;
	readonly expectedManifestSha256: string;
	readonly entryPath: string;
	/** Canonical initially absent path under an existing host-selected parent. */
	readonly evidenceRoot: string;
	readonly limits: GoalDockerLimits;
	readonly signal?: AbortSignal;
	/** Opt-in ORIGINAL host data bridge, never selected from actor JSON. No model,
	 * admission or approval authority is conferred by this stdin/stdout pipe. */
	readonly bridge?: GoalExecutionBridgeOptions;
	/** Original-owner currentness, not a callback supplied by candidate JSON.
	 * Called at effect boundaries and periodically during execution. Must be side-effect
	 * free; it can receive cancellation when its bounded observation expires.
	 */
	readonly assertCurrent: (signal: AbortSignal) => void | Promise<void>;
}
export type GoalDockerScoredJobOptions = GoalDockerJobOptions & {
	readonly scorer: {
		readonly path: string;
		readonly sha256: string;
		readonly maximumInputBytes: number;
		/** Trusted synchronous getter over already-ready DATA, not preparation work. */
		input(): string;
	};
};
export interface GoalDockerScoredJobResult {
	readonly schema: "goal-docker-scored-job-v1";
	readonly job: GoalDockerJobResult;
	readonly entry: {
		readonly exitCode: number | null;
		readonly signal: string | null;
		readonly closed: boolean;
	} | null;
	readonly scorer: {
		readonly path: string;
		readonly sha256: string;
		readonly inputSha256: string;
		readonly inputBytes: number;
		readonly exitCode: number | null;
		readonly signal: string | null;
		readonly closed: boolean;
		readonly stdout: GoalDockerStreamEvidence;
		readonly stderr: GoalDockerStreamEvidence;
	} | null;
}
export interface GoalDockerCommandRequest {
	readonly executable: string;
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string>>;
	readonly signal: AbortSignal;
	readonly onStdout: (chunk: Buffer) => void;
	readonly onStderr: (chunk: Buffer) => void;
	/** Only attached bridge jobs have stdin. The trusted transport binds a bounded
	 * non-TTY write port and fences it synchronously on EOF/command settlement. */
	readonly stdin?: Pick<GoalExecutionBridge, "connect" | "end" | "abort">;
}
export interface GoalDockerCommandResult {
	readonly exitCode: number | null;
	readonly signal: string | null;
	/** Both process and pipes closed; false means local command settlement is unknown. */
	readonly closed: boolean;
	readonly error?: string;
	/** Original observed CLI process, not authority to signal a saved PID. */
	readonly processIdentity?: GoalDockerProcessIdentity;
	readonly signalRefused?: string;
	readonly processObservationsSettled?: boolean;
	readonly observerPids?: readonly number[];
}
/** Trusted transport injection for deterministic unit tests/host adapters only.
 * Never select this function from actor data. It must honor cancellation, stream
 * in order with bounded chunks, and never emit callbacks after its promise settles.
 */
export type GoalDockerCommandTransport = (
	command: GoalDockerCommandRequest,
) => Promise<GoalDockerCommandResult>;
/** Raw CLI captures. A nonzero attach exit can mix CLI diagnostics with candidate
 * stderr; it never establishes complete candidate streams, even if exit codes match. */
export interface GoalDockerStreamEvidence {
	readonly path: string;
	readonly bytes: number;
	readonly observedBytes: number;
	readonly sha256: string | null;
	readonly complete: boolean;
	readonly overflow: boolean;
	readonly truncated: boolean;
	readonly failure: string | null;
}
export type GoalDockerJobStatus =
	| "completed"
	| "failed"
	| "cancelled"
	| "timed-out"
	| "output-overflow"
	| "stale";
export interface GoalDockerJobResult {
	readonly schema: "goal-docker-job-v1";
	/** Completed means an observed exit with complete evidence and confirmed removal,
	 * NOT a successful candidate verdict (inspect exitCode and oomKilled separately).
	 */
	readonly status: GoalDockerJobStatus;
	readonly imageId: string;
	readonly manifestSha256: string;
	readonly entryPath: string;
	readonly containerName: string;
	readonly containerId: string | null;
	/** Start was attempted; not independent proof the candidate process ran. */
	readonly started: boolean;
	readonly exitCode: number | null;
	readonly oomKilled: boolean | null;
	readonly durationMs: number;
	readonly cleanup: {
		readonly status: "not-created" | "removed" | "retained" | "uncertain";
		readonly reason: string | null;
	};
	/** Includes local command/container cleanup and absence of unresolved bridge work. */
	readonly settled: boolean;
	/** Sealed files are write-once host custody, not immutable against their OS owner. */
	readonly evidenceStatus: "sealed" | "failed";
	readonly stdout: GoalDockerStreamEvidence;
	readonly stderr: GoalDockerStreamEvidence;
	readonly errors: readonly string[];
	readonly bridge?: GoalExecutionBridgeEvidence;
}

interface ScoredOutputCustody {
	readonly path: string;
	readonly bytes: number;
	readonly sha256: string;
	readonly version: string;
	readonly checkDirectories: () => Promise<void>;
}
interface ScoredMode {
	readonly descriptor: GoalDockerScoredJobOptions["scorer"];
	entry: GoalDockerScoredJobResult["entry"];
	scorer: GoalDockerScoredJobResult["scorer"];
	output: ScoredOutputCustody | null;
}
// No serializable option flag, result copy, or actor JSON selects this lifecycle.
const scoredInputs = new WeakMap<GoalDockerJobOptions, ScoredMode>();
const scoredResults = new WeakMap<
	GoalDockerScoredJobResult,
	ScoredOutputCustody | null
>();

/** Fixed host opt-in. Snapshot exact descriptors before filesystem/daemon effects. */
export async function runGoalDockerScoredJob(
	input: GoalDockerScoredJobOptions,
	transport: GoalDockerCommandTransport = spawnDocker,
): Promise<GoalDockerScoredJobResult> {
	const data = record(input);
	exactKeys(data, [
		"dockerExecutable",
		"daemonEndpoint",
		"imageId",
		"inputRoot",
		"manifest",
		"expectedManifestSha256",
		"entryPath",
		"evidenceRoot",
		"limits",
		"assertCurrent",
		"scorer",
		...(Object.hasOwn(data, "signal") ? ["signal"] : []),
		...(Object.hasOwn(data, "bridge") ? ["bridge"] : []),
	]);
	const scorer = record(data.scorer);
	exactKeys(scorer, ["path", "sha256", "maximumInputBytes", "input"]);
	pathCheck(scorer.path);
	if (
		!scorer.path.endsWith(".py") ||
		scorer.path === data.entryPath ||
		!digest(scorer.sha256) ||
		!integer(scorer.maximumInputBytes, 1, 64 * 1024 * 1024) ||
		typeof scorer.input !== "function" ||
		types.isProxy(scorer.input) ||
		types.isAsyncFunction(scorer.input) ||
		types.isGeneratorFunction(scorer.input)
	)
		throw new Error("Exact distinct synchronous scorer descriptor required");
	const { scorer: _scorer, ...baseData } = data;
	// SAFETY: exact own fields were checked above; optionsCopy validates every base value.
	const base = optionsCopy(baseData as unknown as GoalDockerJobOptions);
	if (
		!base.manifest.files.some(
			(file) => file.path === scorer.path && file.sha256 === scorer.sha256,
		)
	)
		throw new Error("Scorer is not the exact committed manifest member");
	const mode: ScoredMode = {
		descriptor: Object.freeze({
			path: scorer.path,
			sha256: scorer.sha256,
			maximumInputBytes: scorer.maximumInputBytes,
			input: scorer.input as GoalDockerScoredJobOptions["scorer"]["input"],
		}),
		entry: null,
		scorer: null,
		output: null,
	};
	scoredInputs.set(base, mode);
	let job: GoalDockerJobResult;
	try {
		job = await runGoalDockerJob(base, transport);
	} finally {
		scoredInputs.delete(base);
	}
	const result: GoalDockerScoredJobResult = Object.freeze({
		schema: "goal-docker-scored-job-v1",
		job,
		entry: mode.entry,
		scorer: mode.scorer,
	});
	scoredResults.set(
		result,
		job.status === "completed" &&
			job.settled &&
			job.evidenceStatus === "sealed" &&
			mode.scorer?.closed &&
			mode.scorer.exitCode === 0 &&
			mode.scorer.signal === null &&
			mode.scorer.stdout.complete &&
			mode.scorer.stderr.complete
			? mode.output
			: null,
	);
	return result;
}

/** Read original complete raw scorer DATA; public JSON is never a read handle. */
export async function readGoalDockerScoredOutput(
	result: GoalDockerScoredJobResult,
): Promise<string> {
	// WeakMap membership precedes ALL caller field/descriptor access, including proxies.
	if (!scoredResults.has(result))
		throw new Error("Original issued scored result required");
	const owned = scoredResults.get(result);
	if (!owned) throw new Error("Complete settled scorer output unavailable");
	await owned.checkDirectories();
	const before = await lstat(owned.path, { bigint: true });
	if (
		!before.isFile() ||
		before.nlink !== 1n ||
		before.uid !== BigInt(process.getuid!()) ||
		(before.mode & 0o7777n) !== 0o400n ||
		version(before) !== owned.version ||
		(await realpath(owned.path)) !== owned.path
	)
		throw new Error("Scorer output custody changed");
	const fd = await open(
		owned.path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		if (version(await fd.stat({ bigint: true })) !== owned.version)
			throw new Error("Scorer output descriptor changed");
		const bytes = Buffer.alloc(owned.bytes),
			hash = createHash("sha256");
		let offset = 0;
		while (offset < bytes.length) {
			const read = await fd.read(
				bytes,
				offset,
				Math.min(64 * 1024, bytes.length - offset),
				offset,
			);
			if (!read.bytesRead) throw new Error("Scorer output incomplete");
			hash.update(bytes.subarray(offset, offset + read.bytesRead));
			offset += read.bytesRead;
		}
		const extra = await fd.read(Buffer.alloc(1), 0, 1, offset);
		if (
			extra.bytesRead ||
			hash.digest("hex") !== owned.sha256 ||
			version(await fd.stat({ bigint: true })) !== owned.version ||
			version(await lstat(owned.path, { bigint: true })) !== owned.version ||
			(await realpath(owned.path)) !== owned.path
		)
			throw new Error("Scorer output bytes, EOF, or pathname changed");
		await owned.checkDirectories();
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		);
	} finally {
		await fd.close();
	}
}

function record(value: unknown): Record<string, unknown> {
	if (
		!value ||
		typeof value !== "object" ||
		types.isProxy(value) ||
		(Object.getPrototypeOf(value) !== Object.prototype &&
			Object.getPrototypeOf(value) !== null)
	)
		throw new Error("Expected plain data object");
	const fields = Object.getOwnPropertyDescriptors(value);
	if (
		Reflect.ownKeys(value).some((key) => typeof key !== "string") ||
		Object.values(fields).some(
			(field) => !field.enumerable || !("value" in field),
		)
	)
		throw new Error("Expected plain data fields");
	return value as Record<string, unknown>;
}
function exactKeys(
	value: Record<string, unknown>,
	keys: readonly string[],
): void {
	if (
		Object.keys(value).length !== keys.length ||
		keys.some((key) => !Object.hasOwn(value, key))
	)
		throw new Error("Unknown or missing data fields");
}
function integer(value: unknown, min: number, max: number): value is number {
	return (
		Number.isSafeInteger(value) &&
		(value as number) >= min &&
		(value as number) <= max
	);
}
function digest(value: unknown): value is string {
	return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
function pathCheck(path: unknown): asserts path is string {
	if (
		typeof path !== "string" ||
		path.length > 1024 ||
		path.split("/").length > 16 ||
		path
			.split("/")
			.some(
				(part) =>
					!/^[A-Za-z0-9_.-]+$/.test(part) ||
					[".", "..", ".pi", ".gjc"].includes(part),
			)
	)
		throw new Error("Invalid exact relative input path");
}
function manifestCopy(input: unknown): GoalDockerInputManifest {
	const manifest = record(input);
	exactKeys(manifest, ["schema", "files"]);
	if (
		manifest.schema !== SCHEMA ||
		!Array.isArray(manifest.files) ||
		types.isProxy(manifest.files) ||
		manifest.files.length < 1 ||
		manifest.files.length > MAX_FILES ||
		Object.keys(manifest.files).length !== manifest.files.length
	)
		throw new Error("Invalid input manifest census");
	let previous = "",
		bytes = 0;
	const files: GoalDockerInputFile[] = [];
	for (let index = 0; index < manifest.files.length; index++) {
		const field = Object.getOwnPropertyDescriptor(manifest.files, String(index));
		if (!field || !("value" in field))
			throw new Error("Invalid manifest array fields");
		const file = record(field.value);
		exactKeys(file, ["path", "bytes", "sha256", "mode"]);
		pathCheck(file.path);
		if (
			file.path <= previous ||
			!integer(file.bytes, 0, MAX_INPUT_BYTES) ||
			!digest(file.sha256) ||
			(file.mode !== 0o444 && file.mode !== 0o555)
		)
			throw new Error("Invalid manifest file commitment");
		bytes += file.bytes;
		if (bytes > MAX_INPUT_BYTES)
			throw new Error("Input manifest exceeds byte bound");
		files.push(
			Object.freeze({
				path: file.path,
				bytes: file.bytes,
				sha256: file.sha256,
				mode: file.mode,
			}),
		);
		previous = file.path;
	}
	const names = new Set(files.map((file) => file.path));
	for (const file of files) {
		const parts = file.path.split("/");
		for (let i = 1; i < parts.length; i++)
			if (names.has(parts.slice(0, i).join("/")))
				throw new Error("Manifest file/directory conflict");
	}
	return Object.freeze({ schema: SCHEMA, files: Object.freeze(files) });
}
/** Canonical commitment to the full sorted manifest, including exact modes. Evidence only. */
export function goalDockerInputManifestDigest(
	manifest: GoalDockerInputManifest,
): string {
	return createHash("sha256")
		.update(JSON.stringify(manifestCopy(manifest)))
		.digest("hex");
}
function canonicalPath(path: unknown): asserts path is string {
	if (
		typeof path !== "string" ||
		!isAbsolute(path) ||
		resolve(path) !== path ||
		path === sep ||
		/[\u0000-\u001f\u007f,]/.test(path)
	)
		throw new Error("Expected canonical absolute host path");
}
function overlaps(left: string, right: string): boolean {
	const within = (a: string, b: string) => {
		const rel = relative(a, b);
		return (
			rel === "" ||
			(!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
		);
	};
	return within(left, right) || within(right, left);
}
function optionsCopy(input: GoalDockerJobOptions): GoalDockerJobOptions {
	if (
		process.platform === "win32" ||
		!constants.O_NOFOLLOW ||
		!constants.O_DIRECTORY ||
		process.getuid === undefined
	)
		throw new Error("Secure Unix host file checks unavailable");
	record(input);
	record(input.limits);
	const options = {
		...input,
		limits: { ...input.limits },
		manifest: manifestCopy(input.manifest),
		...(input.bridge === undefined
			? {}
			: { bridge: snapshotGoalExecutionBridgeOptions(input.bridge) }),
	};
	for (const path of [
		options.inputRoot,
		options.evidenceRoot,
		options.dockerExecutable,
	])
		canonicalPath(path);
	if (
		typeof options.daemonEndpoint !== "string" ||
		!options.daemonEndpoint.startsWith("unix://")
	)
		throw new Error("Only an explicit local Unix daemon endpoint is allowed");
	const socket = options.daemonEndpoint.slice(7);
	canonicalPath(socket);
	if (
		typeof options.imageId !== "string" ||
		!/^sha256:[a-f0-9]{64}$/.test(options.imageId)
	)
		throw new Error("An exact immutable installed image ID is required");
	pathCheck(options.entryPath);
	if (
		!options.entryPath.endsWith(".py") ||
		!options.manifest.files.some((file) => file.path === options.entryPath)
	)
		throw new Error("Python entry must be an exact manifest file");
	if (
		!digest(options.expectedManifestSha256) ||
		goalDockerInputManifestDigest(options.manifest) !==
			options.expectedManifestSha256
	)
		throw new Error("Full input manifest commitment differs");
	if (typeof options.assertCurrent !== "function" || types.isProxy(options.assertCurrent))
		throw new Error("Original-currentness hook required");
	if (
		[options.evidenceRoot, options.dockerExecutable, socket].some((path) =>
			overlaps(options.inputRoot, path),
		)
	)
		throw new Error("Input snapshot overlaps host control storage");
	const l = options.limits;
	exactKeys(record(l), [
		"cpus",
		"memoryBytes",
		"pids",
		"scratchBytes",
		"wallMs",
		"stdoutBytes",
		"stderrBytes",
		"controlTimeoutMs",
	]);
	if (
		typeof l.cpus !== "number" ||
		!Number.isFinite(l.cpus) ||
		l.cpus < 0.001 ||
		l.cpus > 256 ||
		Math.round(l.cpus * 1000) !== l.cpus * 1000 ||
		!integer(l.memoryBytes, 16 * 1024 * 1024, 64 * 1024 ** 3) ||
		!integer(l.pids, 1, 4096) ||
		!integer(l.scratchBytes, 1024 * 1024, 1024 ** 3) ||
		!integer(l.wallMs, 1, 3_600_000) ||
		!integer(l.stdoutBytes, 1, 64 * 1024 * 1024) ||
		!integer(l.stderrBytes, 1, 64 * 1024 * 1024) ||
		!integer(l.controlTimeoutMs, 10, 30_000)
	)
		throw new Error("Finite bounded Docker limits required");
	return Object.freeze({ ...options, limits: Object.freeze(l) });
}
function version(info: BigIntStats): string {
	return [
		info.dev,
		info.ino,
		info.uid,
		info.gid,
		info.mode,
		info.nlink,
		info.size,
		info.mtimeNs,
		info.ctimeNs,
	].join(":");
}
async function physicalDirectory(path: string): Promise<BigIntStats> {
	const info = await lstat(path, { bigint: true });
	if (
		!info.isDirectory() ||
		info.isSymbolicLink() ||
		(await realpath(path)) !== path
	)
		throw new Error("Host directory is not physically canonical");
	return info;
}
/** Full census and descriptor hashing; never extract archives or follow input aliases. */
async function inspectInput(
	options: GoalDockerJobOptions,
	check: () => void,
): Promise<string> {
	const expected = new Map(
		options.manifest.files.map((file) => [file.path, file]),
	);
	const dirs = new Set([""]);
	for (const file of expected.values()) {
		const parts = file.path.split("/");
		for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
	}
	const root = await physicalDirectory(options.inputRoot);
	const seen = new Set<string>(),
		versions: string[] = [];
	let census = 0;
	async function visit(rel: string): Promise<void> {
		check();
		if (++census > 20_000) throw new Error("Input tree census exceeds bound");
		const path = rel ? join(options.inputRoot, rel) : options.inputRoot;
		const before = await lstat(path, { bigint: true });
		if (
			before.dev !== root.dev ||
			before.uid !== BigInt(process.getuid!()) ||
			before.isSymbolicLink()
		)
			throw new Error("Input alias, ownership, or filesystem boundary rejected");
		if (before.isDirectory()) {
			if (!dirs.has(rel) || (before.mode & 0o7777n) !== 0o555n)
				throw new Error("Unexpected or writable input directory");
			// Dirent enumeration is bounded even for a hostile oversized tree.
			const directory = await opendir(path);
			const children: string[] = [];
			try {
				for await (const child of directory) {
					check();
					if (children.length + census >= 20_000)
						throw new Error("Input tree census exceeds bound");
					children.push(child.name);
				}
			} finally {
				await directory.close().catch((error: unknown) => {
					if ((error as NodeJS.ErrnoException).code !== "ERR_DIR_CLOSED")
						throw error;
				});
			}
			for (const child of children.sort())
				await visit(rel ? `${rel}/${child}` : child);
		} else {
			const file = expected.get(rel);
			if (
				!file ||
				!before.isFile() ||
				before.nlink !== 1n ||
				before.size !== BigInt(file.bytes) ||
				(before.mode & 0o7777n) !== BigInt(file.mode)
			)
				throw new Error("Input is not an exact single-link read-only file");
			const descriptor = await open(
				path,
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			try {
				if (version(await descriptor.stat({ bigint: true })) !== version(before))
					throw new Error("Input descriptor identity changed");
				const hash = createHash("sha256"),
					chunk = Buffer.alloc(64 * 1024);
				let bytes = 0;
				for (;;) {
					check();
					const { bytesRead } = await descriptor.read(
						chunk,
						0,
						Math.min(chunk.length, file.bytes - bytes + 1),
						bytes,
					);
					if (!bytesRead) break;
					bytes += bytesRead;
					if (bytes > file.bytes)
						throw new Error("Input file exceeds committed bytes");
					hash.update(chunk.subarray(0, bytesRead));
				}
				if (
					bytes !== file.bytes ||
					hash.digest("hex") !== file.sha256 ||
					version(await descriptor.stat({ bigint: true })) !== version(before)
				)
					throw new Error("Input bytes or version changed");
			} finally {
				await descriptor.close();
			}
			seen.add(rel);
		}
		if (
			(await realpath(path)) !== path ||
			version(await lstat(path, { bigint: true })) !== version(before)
		)
			throw new Error("Input path changed during full observation");
		versions.push(`${rel}\0${version(before)}`);
	}
	await visit("");
	check();
	if (
		seen.size !== expected.size ||
		version(await lstat(options.inputRoot, { bigint: true })) !== version(root)
	)
		throw new Error("Input full manifest census changed");
	return createHash("sha256").update(versions.join("\n")).digest("hex");
}

/** The only production process launch: absolute trusted executable, no shell,
 * stdin closed unless the original host opts in, environment allowlist, and a
 * bounded pipe/exit drain after abort. launch is trusted test injection only.
 */
export async function spawnDocker(
	command: GoalDockerCommandRequest,
	launch: typeof spawn = spawn,
	observeProcess: GoalDockerProcessObserver = observeGoalDockerProcess,
): Promise<GoalDockerCommandResult> {
	if (command.signal.aborted)
		return {
			exitCode: null,
			signal: null,
			closed: true,
			error: "Command cancelled before spawn",
		};
	return new Promise((resolveResult) => {
		let done = false, aborting = false,
			streamFailure = false,
			drain: NodeJS.Timeout | undefined;
		let signalRefused: string | undefined, processObservationsSettled = true;
		let originalProcess: GoalDockerProcessIdentity | undefined;
		const observerPids = new Set<number>();
		const observations: Promise<GoalDockerProcessIdentity | undefined>[] = [];
		const child = launch(command.executable, [...command.argv], {
			cwd: command.cwd,
			env: { ...command.env },
			shell: false,
			detached: true,
			stdio: [command.stdin ? "pipe" : "ignore", "pipe", "pipe"],
		});
		const pid = child.pid;
		const observeOriginal = (signal?: AbortSignal): Promise<GoalDockerProcessIdentity | undefined> => {
			const pending = (async () => {
				if (!Number.isSafeInteger(pid) || pid === undefined || pid <= 0) return undefined;
				const controller = new AbortController();
				let fenced = false, started = false, stop!: () => void;
				const cancelled = new Promise<undefined>(resolve => {
					stop = () => { fenced = true; if (started) processObservationsSettled = false;
						controller.abort(); resolve(undefined); };
				});
				const timer = setTimeout(stop, 250);
				signal?.addEventListener("abort", stop, { once: true });
				if (signal?.aborted) stop();
				try {
					const read = Promise.resolve().then(() => {
						if (fenced) return undefined;
						started = true;
						const value: unknown = observeProcess(pid, controller.signal);
						if (types.isProxy(value) || !types.isPromise(value))
							throw new Error("Native async process observer required");
						if (Object.getPrototypeOf(value) !== Promise.prototype || Object.hasOwn(value, "constructor"))
							throw new Error("Original observer promise required");
						return Promise.prototype.then.call(value, (result: unknown) => {
							if (fenced) return undefined;
							const observed = record(result);
							exactKeys(observed, ["identity", "settled", "observerPid"]);
							if (typeof observed.settled !== "boolean" ||
								(observed.observerPid !== null && !integer(observed.observerPid, 1, Number.MAX_SAFE_INTEGER)))
								throw new Error("Invalid process observation");
							if (observed.observerPid !== null) observerPids.add(observed.observerPid as number);
							if (!observed.settled) { processObservationsSettled = false; return undefined; }
							if (observed.identity === null) return undefined;
							const info = record(observed.identity);
							exactKeys(info, ["pid", "parentPid", "group", "birth"]);
							if (info.pid !== pid || info.parentPid !== process.pid || info.group !== pid ||
								typeof info.birth !== "string" || !info.birth.length || info.birth.length > 256)
								return undefined;
							return Object.freeze({ pid, parentPid: process.pid, group: pid, birth: info.birth });
						}) as Promise<GoalDockerProcessIdentity | undefined>;
					});
					return await Promise.race([read, cancelled]);
				} catch { processObservationsSettled = false; return undefined; }
				finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); controller.abort(); }
			})();
			observations.push(pending);
			return pending;
		};
		const initialObservation = observeOriginal(command.signal).then(value => { originalProcess = value; });
		const output = child.stdout!, diagnostics = child.stderr!;
		const finish = (result: GoalDockerCommandResult) => {
			if (done) return;
			// Fence stdin/parser work BEFORE settling the command promise.
			command.stdin?.end();
			done = true;
			child.stdin?.destroy();
			clearTimeout(drain);
			command.signal.removeEventListener("abort", abort);
			output.destroy();
			diagnostics.destroy();
			void Promise.all(observations).then(() => resolveResult({ ...result,
				closed: result.closed && processObservationsSettled,
				processObservationsSettled, observerPids: Object.freeze([...observerPids]),
				...(originalProcess ? { processIdentity: originalProcess } : {}),
				...(signalRefused ? { signalRefused, error: result.error ?? signalRefused } : {}),
				...(!processObservationsSettled ? { error: result.error ?? "Process observation unresolved" } : {}),
			}));
		};
		const abort = () => {
			if (done || aborting) return;
			aborting = true;
			command.stdin?.abort("Docker CLI cancelled; pending bridge outcome UNKNOWN");
			child.stdin?.destroy();
			signalRefused = "Docker CLI signal refused: original PID/birth/group unavailable or changed";
			void (async () => {
				await initialObservation;
				if (done || !originalProcess) return;
				const currentProcess = await observeOriginal();
				if (!done && currentProcess && currentProcess.birth === originalProcess.birth &&
					child.pid === pid && child.exitCode === null && child.signalCode === null) {
					try {
						signalRefused = child.kill("SIGKILL") ? undefined : "Docker CLI signal delivery unconfirmed";
					} catch { signalRefused = "Docker CLI signal delivery unconfirmed"; }
				}
			})().catch(() => { processObservationsSettled = false; });
			// Never retry signalling or treat a denied signal as known termination.
			drain ??= setTimeout(
				() => finish({ exitCode: null, signal: null, closed: false,
					error: "Docker CLI did not close after cancellation" }),
				1000,
			);
		};
		if (command.stdin) {
			const pipe = child.stdin!;
			pipe.on("error", () => {
				if (!done) {
					streamFailure = true;
					command.stdin!.abort("Docker CLI stdin failed; reply outcome UNKNOWN");
					abort();
				}
			});
			try {
				command.stdin.connect({
					write: (line, signal) => new Promise<void>((resolveWrite, rejectWrite) => {
						let callbackDone = false, drained = false, settled = false;
						const finishWrite = (error?: Error) => {
							if (settled || (!error && (!callbackDone || !drained))) return;
							settled = true;
							pipe.removeListener("drain", onDrain);
							pipe.removeListener("close", onClose);
							signal.removeEventListener("abort", onAbort);
							command.signal.removeEventListener("abort", onAbort);
							if (error) rejectWrite(error); else resolveWrite();
						};
						const live = () => !done && !signal.aborted && !command.signal.aborted &&
							!pipe.destroyed && !pipe.writableEnded;
						const onAbort = () => finishWrite(new Error("Docker stdin write fenced"));
						const onClose = () => finishWrite(new Error("Docker stdin closed during reply"));
						const onDrain = () => { drained = true; if (!live()) onAbort(); else finishWrite(); };
						pipe.on("drain", onDrain);
						pipe.once("close", onClose);
						signal.addEventListener("abort", onAbort, { once: true });
						command.signal.addEventListener("abort", onAbort, { once: true });
						// No scheduling gap between this lifetime check and write.
						if (!live()) { onAbort(); return; }
						try {
							const writable = pipe.write(line, "utf8", (error?: Error | null) => {
								if (settled) return;
								callbackDone = true;
								if (error) finishWrite(error); else if (!live()) onAbort(); else finishWrite();
							});
							drained ||= writable;
							finishWrite();
						} catch { finishWrite(new Error("Docker stdin write failed")); }
					}),
					close: (disposition) => {
						if (disposition === "final" && !done && !command.signal.aborted) pipe.end();
						else pipe.destroy();
					},
				});
			} catch { streamFailure = true; abort(); }
			output.once("end", () => { if (!done) command.stdin!.end(); });
		}
		output.on("data", (chunk: Buffer) => { if (!done) command.onStdout(chunk); });
		diagnostics.on("data", (chunk: Buffer) => { if (!done) command.onStderr(chunk); });
		const streamError = () => { if (done) return; streamFailure = true; abort(); };
		output.on("error", streamError);
		diagnostics.on("error", streamError);
		child.once("error", () => finish({ exitCode: null, signal: null, closed: false,
			error: "Docker CLI spawn failed" }));
		child.once("close", (exitCode: number | null, signal: NodeJS.Signals | null) =>
			finish({ exitCode, signal, closed: true,
				...(streamFailure ? { error: "Docker CLI output stream failed" } : {}) }));
		command.signal.addEventListener("abort", abort, { once: true });
		if (command.signal.aborted) abort();
	});
}

interface Capture {
	add(chunk: Buffer): void;
	seal(complete: boolean): Promise<GoalDockerStreamEvidence>;
	close(): void;
}
function capture(
	path: string,
	maximum: number,
	interrupt: (status: GoalDockerJobStatus, reason: string) => void,
	sealed?: (info: BigIntStats, bytes: number, sha256: string) => void,
): Capture {
	const fd = openSync(
		path,
		constants.O_RDWR |
			constants.O_CREAT |
			constants.O_EXCL |
			constants.O_NOFOLLOW,
		0o600,
	);
	const identity = fstatSync(fd, { bigint: true });
	let bytes = 0,
		observed = 0,
		overflow = false,
		failure: string | null = null,
		closed = false;
	const writtenHash = createHash("sha256");
	const assertNamed = async () => {
		const named = await lstat(path, { bigint: true });
		if (
			!named.isFile() ||
			named.nlink !== 1n ||
			named.dev !== identity.dev ||
			named.ino !== identity.ino ||
			named.uid !== identity.uid ||
			named.size !== BigInt(bytes) ||
			(await realpath(path)) !== path
		)
			throw new Error("Evidence pathname identity changed");
	};
	return {
		add(chunk) {
			observed = Math.min(Number.MAX_SAFE_INTEGER, observed + chunk.length);
			if (closed || failure) return;
			const take = Math.min(chunk.length, maximum - bytes);
			try {
				let offset = 0;
				while (offset < take) {
					const count = writeSync(fd, chunk, offset, take - offset, null);
					if (!count) throw new Error("No evidence write progress");
					writtenHash.update(chunk.subarray(offset, offset + count));
					offset += count;
					bytes += count;
				}
			} catch {
				failure = "Evidence write failed";
				interrupt("failed", failure);
			}
			if (take < chunk.length) {
				overflow = true;
				interrupt(
					"output-overflow",
					"Attached output exceeds retained stream bound",
				);
			}
		},
		async seal(complete) {
			let sha256: string | null = null;
			try {
				await assertNamed();
				const held = fstatSync(fd, { bigint: true });
				if (
					!held.isFile() ||
					held.nlink !== 1n ||
					held.dev !== identity.dev ||
					held.ino !== identity.ino ||
					held.size !== BigInt(bytes)
				)
					throw new Error("Evidence identity changed");
				const hash = createHash("sha256"),
					chunk = Buffer.alloc(64 * 1024);
				let offset = 0;
				while (offset < bytes) {
					const count = readSync(
						fd,
						chunk,
						0,
						Math.min(chunk.length, bytes - offset),
						offset,
					);
					if (!count) throw new Error("Evidence read failed");
					hash.update(chunk.subarray(0, count));
					offset += count;
				}
				const observedHash = hash.digest("hex");
				if (observedHash !== writtenHash.copy().digest("hex"))
					throw new Error("Evidence content changed");
				fchmodSync(fd, 0o400);
				fsyncSync(fd);
				await assertNamed();
				sealed?.(fstatSync(fd, { bigint: true }), bytes, observedHash);
				sha256 = observedHash;
			} catch {
				failure = "Evidence finalization failed";
				interrupt("failed", failure);
			}
			return Object.freeze({
				path,
				bytes,
				observedBytes: observed,
				sha256,
				complete: complete && !overflow && !failure,
				overflow,
				truncated: !complete || overflow || !!failure,
				failure,
			});
		},
		close() {
			if (!closed) {
				closed = true;
				closeSync(fd);
			}
		},
	};
}
interface ContainerObservation {
	id: string;
	state: {
		Status: string;
		Running: boolean;
		Dead: boolean;
		ExitCode: number;
		OOMKilled: boolean;
		Error: string;
	};
}
interface CommandOutcome extends GoalDockerCommandResult {
	stdout: string;
	stderr: string;
	cancelled: boolean;
	overflow: boolean;
}

/** Strict, bounded daemon top DATA: exactly one root and its one keeper child.
 * This operational census is not kernel containment or authority to signal PIDs. */
function idleCensus(text: string): string {
	if (text.length > 1024 || !/^[ \t]*PID[ \t]+PPID[ \t]*\n/.test(text))
		throw new Error("Unknown keeper process census");
	const lines = text.replace(/\n$/, "").split("\n").slice(1);
	if (lines.length !== 2)
		throw new Error("Keeper census must contain init and keeper only");
	const rows = lines.map((line) => {
		const match = /^[ \t]*([1-9][0-9]*)[ \t]+(0|[1-9][0-9]*)[ \t]*$/.exec(line);
		if (!match) throw new Error("Unknown keeper process census row");
		const pid = Number(match[1]),
			ppid = Number(match[2]);
		if (
			!integer(pid, 1, Number.MAX_SAFE_INTEGER) ||
			!integer(ppid, 0, Number.MAX_SAFE_INTEGER) ||
			pid === ppid
		)
			throw new Error("Invalid keeper process identity");
		return { pid, ppid };
	});
	if (rows[0].pid === rows[1].pid)
		throw new Error("Duplicate keeper process identity");
	const roots = rows.filter(
		(row) => !rows.some((other) => other.pid === row.ppid),
	);
	if (roots.length !== 1 || !rows.some((row) => row.ppid === roots[0].pid))
		throw new Error("Unknown init/keeper relationship");
	return rows
		.sort((a, b) => a.pid - b.pid)
		.map((row) => `${row.pid}:${row.ppid}`)
		.join(",");
}

/** One write, one final stdin close, no bridge parser and no retry. Only this
 * fixed-owned write is observed; an uncooperative port remains UNKNOWN. */
function scorerStdin(text: string, signal: AbortSignal) {
	const life = new AbortController();
	let connected = false,
		terminal = false,
		delivered = false,
		active = false,
		unresolved = false;
	let port: Parameters<GoalExecutionBridge["connect"]>[0] | undefined;
	let resolveDone!: () => void;
	const done = new Promise<void>((resolve) => {
		resolveDone = resolve;
	});
	const retire = () => {
		signal.removeEventListener("abort", stopped);
		resolveDone();
	};
	const fail = () => {
		if (terminal) return;
		terminal = true;
		unresolved ||= active;
		life.abort();
		try {
			port?.close("failed");
		} catch {
			unresolved = true;
		}
		retire();
	};
	const stopped = () => fail();
	signal.addEventListener("abort", stopped, { once: true });
	if (signal.aborted) fail();
	const stdin: Pick<GoalExecutionBridge, "connect" | "end" | "abort"> =
		Object.freeze({
			connect(value) {
				if (connected || terminal || signal.aborted) {
					delivered = false;
					unresolved ||= active;
					try {
						value.close("failed");
					} catch {
						unresolved = true;
					}
					fail();
					return;
				}
				connected = true;
				port = value;
				active = true;
				try {
					const pending: unknown = port.write(text, life.signal);
					if (
						types.isProxy(pending) ||
						!types.isPromise(pending) ||
						Object.getPrototypeOf(pending) !== Promise.prototype ||
						Object.hasOwn(pending, "constructor")
					)
						throw new Error("Native one-shot stdin write required");
					void Promise.prototype.then.call(
						pending,
						() => {
							active = false;
							if (terminal) return;
							if (signal.aborted) {
								fail();
								return;
							}
							try {
								port!.close("final");
							} catch {
								fail();
								return;
							}
							delivered = true;
							terminal = true;
							retire();
						},
						() => {
							active = false;
							fail();
						},
					);
				} catch {
					unresolved = true;
					active = false;
					fail();
				}
			},
			end() {
				if (!delivered) fail();
			},
			abort() {
				fail();
			},
		});
	return {
		stdin,
		async drain() {
			await done;
			return { delivered, settled: !unresolved && !active };
		},
	};
}

/** Offline authority only. No registration, credentials, provider transport, pull,
 * build, arbitrary command, image entrypoint, writable bind, or effect protocol.
 * Validation/storage-setup failures reject before Docker is touched. Operational
 * failures return explicit partial evidence and cleanup state; a failed publication
 * must not be admitted to a host read catalog.
 */
export async function runGoalDockerJob(
	input: GoalDockerJobOptions,
	transport: GoalDockerCommandTransport = spawnDocker,
): Promise<GoalDockerJobResult> {
	const scored = scoredInputs.get(input);
	const options = optionsCopy(input),
		start = performance.now(),
		deadline = start + options.limits.wallMs;
	const preparationCheck = () => {
		options.signal?.throwIfAborted();
		if (performance.now() >= deadline)
			throw new Error("Docker job preparation exceeded wall limit");
	};
	preparationCheck();
	const inputVersion = await inspectInput(options, preparationCheck);
	const parent = dirname(options.evidenceRoot),
		parentInfo = await physicalDirectory(parent);
	preparationCheck();
	// Dedicated absent root: never overwrite or recursively clean caller storage.
	await mkdir(options.evidenceRoot, { mode: 0o700 });
	const evidenceInfo = await physicalDirectory(options.evidenceRoot);
	if (
		evidenceInfo.uid !== BigInt(process.getuid!()) ||
		(evidenceInfo.mode & 0o7777n) !== 0o700n
	)
		throw new Error("Evidence root is not exclusive owner storage");
	const config = join(options.evidenceRoot, "docker-config");
	await mkdir(config, { mode: 0o700 });
	await writeFile(join(config, "config.json"), "{}\n", {
		flag: "wx",
		mode: 0o400,
	});
	const configInfo = await physicalDirectory(config);
	const assertEvidence = async () => {
		for (const [path, expected] of [
			[parent, parentInfo],
			[options.evidenceRoot, evidenceInfo],
			[config, configInfo],
		] as const) {
			const observed = await physicalDirectory(path);
			if (
				observed.dev !== expected.dev ||
				observed.ino !== expected.ino ||
				observed.uid !== expected.uid ||
				observed.mode !== expected.mode
			)
				throw new Error(
					"Evidence or private Docker config directory identity changed",
				);
		}
	};
	const nonce = randomBytes(24).toString("hex"),
		name = `pi-goal-${nonce}`;
	const env = Object.freeze({
		PATH: "/usr/bin:/bin",
		HOME: config,
		DOCKER_CONFIG: config,
		LANG: "C",
		LC_ALL: "C",
	});
	const controller = new AbortController();
	const errors: string[] = [];
	let interrupted: GoalDockerJobStatus | null = null;
	const interrupt = (status: GoalDockerJobStatus, reason: string) => {
		if (interrupted === null) interrupted = status;
		if (!errors.includes(reason)) errors.push(reason);
		controller.abort();
	};
	const abort = () =>
		interrupt("cancelled", "Original owner cancelled Docker job");
	options.signal?.addEventListener("abort", abort, { once: true });
	if (options.signal?.aborted) abort();
	const timer = setTimeout(
		() => interrupt("timed-out", "Docker job wall limit expired"),
		Math.max(1, deadline - performance.now()),
	);
	let stdout: Capture | undefined, stderr: Capture | undefined;
	let scoreStdout: Capture | undefined, scoreStderr: Capture | undefined;
	let entryStdoutBytes = 0,
		entryStderrBytes = 0,
		scorerComplete = false;
	let scoreCommand: CommandOutcome | undefined;
	let scoreInput: { bytes: number; sha256: string } | undefined;
	let bridgeEvidence: GoalExecutionBridgeEvidence | undefined;
	let created = false,
		id: string | null = null,
		started = false,
		attachmentComplete = false;
	let exitCode: number | null = null,
		oomKilled: boolean | null = null,
		localUncertain = false;
	let cleanup: GoalDockerJobResult["cleanup"] = {
		status: "not-created",
		reason: null,
	};

	async function invoke(
		argv: readonly string[],
		cleanupCommand = false,
		attached = false,
		scoring?: ReturnType<typeof scorerStdin>,
	): Promise<CommandOutcome> {
		await assertEvidence();
		const commandAbort = new AbortController();
		const onAbort = () => commandAbort.abort();
		if (!cleanupCommand) {
			controller.signal.addEventListener("abort", onAbort, { once: true });
			if (controller.signal.aborted) commandAbort.abort();
		}
		const timeout = attached
			? undefined
			: setTimeout(() => commandAbort.abort(), options.limits.controlTimeoutMs);
		const out: Buffer[] = [],
			err: Buffer[] = [];
		let outputBytes = 0,
			overflow = false,
			accepting = true;
		const bridge =
			attached && !scoring && options.bridge
				? createGoalExecutionBridge(options.bridge, commandAbort.signal)
				: undefined;
		const bridgeDone = bridge?.drain().then((evidence) => {
			bridgeEvidence = evidence;
			if (evidence.phase !== "completed")
				interrupt("failed", evidence.reason ?? "Docker bridge incomplete/UNKNOWN");
		});
		const receive = (stream: "stdout" | "stderr", chunk: Buffer) => {
			if (!accepting) return;
			if (attached) {
				if (!scoring) {
					if (stream === "stdout") entryStdoutBytes += chunk.length;
					else entryStderrBytes += chunk.length;
				}
				(stream === "stdout"
					? scoring
						? scoreStdout
						: stdout
					: scoring
						? scoreStderr
						: stderr)!.add(chunk);
				if (stream === "stdout" && bridge && !bridge.receive(chunk))
					interrupt("failed", "Docker bridge refused stdout protocol/late frame");
				return;
			}
			const remaining = Math.max(0, CONTROL_BYTES - outputBytes),
				take = Math.min(chunk.length, remaining);
			if (take > 0)
				(stream === "stdout" ? out : err).push(
					Buffer.from(chunk.subarray(0, take)),
				);
			outputBytes += take;
			if (take < chunk.length) {
				overflow = true;
				commandAbort.abort();
			}
		};
		let emergency: NodeJS.Timeout | undefined;
		let emergencyResolve!: (result: GoalDockerCommandResult) => void;
		const emergencyResult = new Promise<GoalDockerCommandResult>((settle) => {
			emergencyResolve = settle;
		});
		const onCommandAbort = () => {
			emergency ??= setTimeout(
				() =>
					emergencyResolve({
						exitCode: null,
						signal: null,
						closed: false,
						error: "Transport cancellation did not settle",
					}),
				1500,
			);
		};
		commandAbort.signal.addEventListener("abort", onCommandAbort, { once: true });
		if (commandAbort.signal.aborted) onCommandAbort();
		try {
			const pending = Promise.resolve().then(() =>
				transport(
					Object.freeze({
						executable: options.dockerExecutable,
						argv: Object.freeze([
							"--config",
							config,
							"--host",
							options.daemonEndpoint,
							...argv,
						]),
						cwd: config,
						env,
						signal: commandAbort.signal,
						onStdout: (chunk: Buffer) => receive("stdout", chunk),
						onStderr: (chunk: Buffer) => receive("stderr", chunk),
						...(bridge
							? {
									stdin: Object.freeze({
										connect: bridge.connect,
										end: bridge.end,
										abort: bridge.abort,
									}),
								}
							: scoring
								? { stdin: scoring.stdin }
								: {}),
					}),
				),
			);
			const result = await Promise.race([pending, emergencyResult]);
			if (!result.closed) localUncertain = true;
			return {
				...result,
				stdout: Buffer.concat(out).toString("utf8"),
				stderr: Buffer.concat(err).toString("utf8"),
				cancelled: commandAbort.signal.aborted,
				overflow,
			};
		} catch {
			localUncertain = true;
			return {
				exitCode: null,
				signal: null,
				closed: false,
				error: "Trusted command transport failed",
				stdout: "",
				stderr: "",
				cancelled: commandAbort.signal.aborted,
				overflow,
			};
		} finally {
			accepting = false;
			bridge?.end();
			scoring?.stdin.end();
			await bridgeDone;
			if (scoring && !(await scoring.drain()).settled) localUncertain = true;
			clearTimeout(timeout);
			clearTimeout(emergency);
			controller.signal.removeEventListener("abort", onAbort);
			commandAbort.signal.removeEventListener("abort", onCommandAbort);
		}
	}
	const commandOkay = (result: CommandOutcome) =>
		result.closed &&
		!result.error &&
		!result.cancelled &&
		!result.overflow &&
		result.signal === null;
	async function observe(
		target: string,
		duringCleanup = false,
	): Promise<ContainerObservation | null> {
		const response = await invoke(
			["container", "inspect", "--format", INSPECT, target],
			duringCleanup,
		);
		if (
			commandOkay(response) &&
			response.exitCode === 1 &&
			(response.stdout === "" || response.stdout === "\n") &&
			(response.stderr.trim() === `Error: No such container: ${target}` ||
				response.stderr.trim() === `Error response from daemon: No such container: ${target}`)
		)
			return null;
		if (!commandOkay(response) || response.exitCode !== 0)
			throw new Error("Container inspection failed; absence is not established");
		let data: Record<string, unknown>;
		try {
			data = record(JSON.parse(response.stdout));
		} catch {
			throw new Error("Invalid container inspection response");
		}
		const labels = record(data.labels),
			state = record(data.state);
		if (
			!digest(data.id) ||
			(id !== null && data.id !== id) ||
			data.name !== `/${name}` ||
			data.image !== options.imageId ||
			labels[`${LABEL}.backend`] !== BACKEND ||
			labels[`${LABEL}.nonce`] !== nonce
		)
			throw new Error(
				"Container ownership mismatch; no foreign cleanup permitted",
			);
		if (
			typeof state.Status !== "string" ||
			typeof state.Running !== "boolean" ||
			typeof state.Dead !== "boolean" ||
			!integer(state.ExitCode, 0, 255) ||
			typeof state.OOMKilled !== "boolean" ||
			typeof state.Error !== "string"
		)
			throw new Error("Invalid container state response");
		return {
			id: data.id,
			state: {
				Status: state.Status,
				Running: state.Running,
				Dead: state.Dead,
				ExitCode: state.ExitCode,
				OOMKilled: state.OOMKilled,
				Error: state.Error,
			},
		};
	}
	async function current(): Promise<void> {
		if (controller.signal.aborted) throw new Error("Docker job interrupted");
		const guardAbort = new AbortController();
		let rejectGuard!: (reason: Error) => void;
		const stopped = new Promise<never>((_, reject) => {
			rejectGuard = reject;
		});
		const stop = () => {
			guardAbort.abort();
			rejectGuard(new Error("Currentness check interrupted"));
		};
		controller.signal.addEventListener("abort", stop, { once: true });
		const cap = setTimeout(() => {
			interrupt("stale", "Original-currentness observation exceeded bound");
			stop();
		}, options.limits.controlTimeoutMs);
		try {
			await Promise.race([
				Promise.resolve().then(() => options.assertCurrent(guardAbort.signal)),
				stopped,
			]);
			if (controller.signal.aborted) throw new Error("Docker job interrupted");
		} catch {
			interrupt("stale", "Original-currentness observation failed");
			throw new Error("Original-currentness observation failed");
		} finally {
			clearTimeout(cap);
			controller.signal.removeEventListener("abort", stop);
			guardAbort.abort();
		}
	}
	async function clean(): Promise<void> {
		if (!created) return;
		cleanup = {
			status: "uncertain",
			reason: "Container creation or removal is not yet confirmed",
		};
		try {
			let observed = await observe(id ?? name, true);
			if (!observed) {
				// A create request whose reply was lost can still finish later at the daemon.
				cleanup = {
					status: "uncertain",
					reason:
						"Issued create has no confirmed identity; late creation cannot be excluded",
				};
				return;
			}
			id ??= observed.id;
			if (observed.state.Running) {
				// Exact ownership was just revalidated. No name/prefix/global cleanup.
				const stopped = await invoke(
					interrupted
						? ["container", "kill", "--signal", "KILL", id]
						: ["container", "stop", "--time", "1", id],
					true,
				);
				if (!commandOkay(stopped) || stopped.exitCode !== 0)
					throw new Error("Owned container termination failed");
			}
			// Revalidate separately immediately before non-forced removal.
			observed = await observe(id, true);
			if (
				!observed ||
				observed.state.Running ||
				observed.state.Dead ||
				!["created", "exited"].includes(observed.state.Status)
			)
				throw new Error("Owned container is not confirmed removable");
			if (scored) {
				// These are the real keeper shutdown facts, never an entry/scorer zero.
				exitCode = observed.state.ExitCode;
				oomKilled = observed.state.OOMKilled;
			}
			const removed = await invoke(["container", "rm", id], true);
			if (!commandOkay(removed) || removed.exitCode !== 0)
				throw new Error("Owned container removal failed");
			if ((await observe(id, true)) !== null)
				throw new Error("Container remains after removal response");
			cleanup = { status: "removed", reason: null };
		} catch (error) {
			const reason =
				error instanceof Error ? error.message : "Container cleanup failed";
			cleanup = { status: "retained", reason };
			errors.push(reason);
		}
	}
	async function runScoredStages(): Promise<void> {
		if (!scored || !id) throw new Error("Private scored lifecycle unavailable");
		const descriptor = scored.descriptor;
		const active = () => {
			if (performance.now() >= deadline)
				interrupt("timed-out", "Docker job wall limit expired");
			if (controller.signal.aborted) throw new Error("Scored job interrupted");
		};
		active();
		const startedKeeper = await invoke(["container", "start", id]);
		if (!commandOkay(startedKeeper) || startedKeeper.exitCode !== 0)
			throw new Error("Keeper start failed");
		const idle = async (expected?: string): Promise<string> => {
			active();
			await current();
			const owned = await observe(id!);
			if (
				!owned ||
				!owned.state.Running ||
				owned.state.Dead ||
				owned.state.Status !== "running" ||
				owned.state.Error !== ""
			)
				throw new Error("Owned keeper is not running");
			const top = await invoke(["container", "top", id!, "-eo", "pid,ppid"]);
			if (!commandOkay(top) || top.exitCode !== 0 || top.stderr !== "")
				throw new Error("Keeper process census unavailable");
			const census = idleCensus(top.stdout);
			if (expected !== undefined && census !== expected)
				throw new Error("Keeper process census changed");
			await current();
			active();
			return census;
		};
		const recheckInput = async () => {
			active();
			if ((await inspectInput(options, active)) !== inputVersion)
				throw new Error("Immutable scored input snapshot changed");
		};
		const baseline = await idle();
		await recheckInput();
		await current();
		active();
		const entry = await invoke(
			[
				"container",
				"exec",
				"-i",
				id,
				"python3",
				"-I",
				"-B",
				"-c",
				BOOTSTRAP,
				`/input/${options.entryPath}`,
			],
			false,
			true,
		);
		scored.entry = Object.freeze({
			exitCode: entry.exitCode,
			signal: entry.signal,
			closed: entry.closed,
		});
		attachmentComplete =
			commandOkay(entry) &&
			entry.exitCode === 0 &&
			(!options.bridge || bridgeEvidence?.phase === "completed");
		if (!attachmentComplete)
			throw new Error("Entry exec or original bridge incomplete/UNKNOWN");
		await idle(baseline);
		await recheckInput();
		await current();
		active();
		// Synchronous only: never join a source/construction/Root promise in cleanup.
		const getInput = descriptor.input;
		const text: unknown = getInput();
		if (typeof text !== "string") {
			// Observe a rejected ordinary native promise without awaiting/assimilating
			// preparation work. Arbitrary thenables/getters are never consulted.
			if (
				!types.isProxy(text) &&
				types.isPromise(text) &&
				Object.getPrototypeOf(text) === Promise.prototype &&
				!Object.hasOwn(text, "constructor")
			)
				void Promise.prototype.then.call(text, undefined, () => undefined);
			throw new Error("Scorer input must be synchronous string DATA");
		}
		active();
		const bytes = Buffer.byteLength(text, "utf8");
		if (bytes > descriptor.maximumInputBytes)
			throw new Error("Scorer input exceeds explicit byte bound");
		const encoded = Buffer.from(text, "utf8");
		if (
			new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
				encoded,
			) !== text
		)
			throw new Error("Scorer input is not lossless UTF-8");
		scoreInput = {
			bytes,
			sha256: createHash("sha256").update(encoded).digest("hex"),
		};
		await recheckInput();
		await idle(baseline);
		await current();
		scoreStdout = capture(
			join(options.evidenceRoot, "scorer-stdout.bin"),
			Math.max(0, options.limits.stdoutBytes - entryStdoutBytes),
			interrupt,
			(info, count, sha256) => {
				if (
					!info.isFile() ||
					info.nlink !== 1n ||
					info.uid !== BigInt(process.getuid!()) ||
					(info.mode & 0o7777n) !== 0o400n ||
					info.size !== BigInt(count)
				)
					throw new Error("Scorer output seal custody failed");
				scored.output = Object.freeze({
					path: join(options.evidenceRoot, "scorer-stdout.bin"),
					bytes: count,
					sha256,
					version: version(info),
					checkDirectories: async () => {
						for (const [path, expected, mode] of [
							[parent, parentInfo, parentInfo.mode & 0o7777n],
							[options.evidenceRoot, evidenceInfo, 0o500n],
							[config, configInfo, 0o500n],
						] as const) {
							const observed = await physicalDirectory(path);
							if (
								observed.dev !== expected.dev ||
								observed.ino !== expected.ino ||
								observed.uid !== expected.uid ||
								(observed.mode & 0o7777n) !== mode
							)
								throw new Error("Scorer evidence directory custody changed");
						}
					},
				});
			},
		);
		scoreStderr = capture(
			join(options.evidenceRoot, "scorer-stderr.bin"),
			Math.max(0, options.limits.stderrBytes - entryStderrBytes),
			interrupt,
		);
		active();
		const writer = scorerStdin(text, controller.signal);
		scoreCommand = await invoke(
			[
				"container",
				"exec",
				"-i",
				id,
				"python3",
				"-I",
				"-B",
				"-c",
				BOOTSTRAP,
				`/input/${descriptor.path}`,
			],
			false,
			true,
			writer,
		);
		const written = await writer.drain();
		if (
			!commandOkay(scoreCommand) ||
			scoreCommand.exitCode !== 0 ||
			!written.delivered ||
			!written.settled
		)
			throw new Error("Scorer exec or one-shot stdin incomplete/UNKNOWN");
		await idle(baseline);
		await recheckInput();
		await current();
		active();
		scorerComplete = true;
	}
	try {
		stdout = capture(
			join(options.evidenceRoot, "stdout.bin"),
			options.limits.stdoutBytes,
			interrupt,
		);
		stderr = capture(
			join(options.evidenceRoot, "stderr.bin"),
			options.limits.stderrBytes,
			interrupt,
		);
		await current();
		await assertEvidence();
		if (
			(await inspectInput(options, () => {
				if (controller.signal.aborted) throw new Error("Interrupted");
			})) !== inputVersion
		)
			throw new Error("Immutable input snapshot identity changed");
		await current();
		// Image VOLUME declarations would otherwise create implicit writable volumes.
		// Inspect never fetches an image; create also explicitly forbids pulling.
		const image = await invoke([
			"image",
			"inspect",
			"--format",
			'{"id":{{json .Id}},"os":{{json .Os}},"volumes":{{json (index .Config "Volumes")}}}',
			options.imageId,
		]);
		if (!commandOkay(image) || image.exitCode !== 0)
			throw new Error(
				"Installed image or local daemon unavailable; no fallback attempted",
			);
		const imageData = record(JSON.parse(image.stdout));
		if (
			imageData.id !== options.imageId ||
			imageData.os !== "linux" ||
			(imageData.volumes !== null &&
				Object.keys(record(imageData.volumes)).length !== 0)
		)
			throw new Error(
				"Installed image identity, Linux OS, or implicit-volume policy rejected",
			);
		await current();
		const l = options.limits;
		const args = [
			"container",
			"create",
			...(!scored && options.bridge ? ["-i"] : []),
			"--pull=never",
			"--name",
			name,
			"--label",
			`${LABEL}.backend=${BACKEND}`,
			"--label",
			`${LABEL}.nonce=${nonce}`,
			"--network=none",
			"--read-only",
			"--user",
			"65534:65534",
			"--cap-drop=ALL",
			"--security-opt",
			"no-new-privileges",
			"--init",
			"--cpus",
			String(l.cpus),
			"--memory",
			String(l.memoryBytes),
			"--memory-swap",
			String(l.memoryBytes),
			"--pids-limit",
			String(l.pids),
			"--ipc=none",
			"--cgroupns=private",
			"--restart=no",
			"--log-driver=none",
			"--no-healthcheck",
			"--stop-timeout=1",
			"--tmpfs",
			`/tmp:rw,noexec,nosuid,nodev,size=${l.scratchBytes},nr_inodes=4096,mode=1777`,
			"--mount",
			`type=bind,src=${options.inputRoot},dst=/input,readonly,bind-recursive=disabled,bind-propagation=rprivate`,
			"--workdir",
			"/input",
			"--env",
			"PATH=/usr/local/bin:/usr/bin:/bin",
			"--env",
			"HOME=/tmp",
			"--env",
			"TMPDIR=/tmp",
			"--entrypoint",
			"python3",
			options.imageId,
			"-I",
			"-B",
			"-c",
			...(scored ? [KEEPER] : [BOOTSTRAP, `/input/${options.entryPath}`]),
		];
		if (controller.signal.aborted) throw new Error("Interrupted before create");
		created = true; // An issued request is uncertain even if the CLI loses its reply.
		const creation = await invoke(args);
		if (/^[a-f0-9]{64}\n?$/.test(creation.stdout)) id = creation.stdout.trim();
		if (!commandOkay(creation) || creation.exitCode !== 0 || id === null)
			throw new Error(
				"Docker create failed or returned no exact ID; no fallback attempted",
			);
		const beforeStart = await observe(id);
		if (
			!beforeStart ||
			beforeStart.state.Running ||
			beforeStart.state.Status !== "created"
		)
			throw new Error("New owned container is not in created state");
		if (
			(await inspectInput(options, () => {
				if (controller.signal.aborted) throw new Error("Interrupted");
			})) !== inputVersion
		)
			throw new Error("Immutable input snapshot identity changed before start");
		await current();
		if (controller.signal.aborted) throw new Error("Interrupted before start");
		started = true;
		let monitorDone = false,
			monitorTimer: NodeJS.Timeout | undefined;
		let wakeMonitor: (() => void) | undefined;
		const monitor = (async () => {
			while (!monitorDone && !controller.signal.aborted) {
				await new Promise<void>((resolveDelay) => {
					wakeMonitor = resolveDelay;
					monitorTimer = setTimeout(resolveDelay, 250);
				});
				if (monitorDone || controller.signal.aborted) break;
				try {
					await current();
				} catch {
					break;
				}
			}
		})();
		let attachment!: CommandOutcome;
		try {
			if (scored) {
				await runScoredStages();
			} else
				attachment = await invoke(
					["container", "start", "--attach", ...(options.bridge ? ["-i"] : []), id],
					false,
					true,
				);
		} finally {
			monitorDone = true;
			clearTimeout(monitorTimer);
			wakeMonitor?.();
			await monitor;
		}
		if (!scored) {
			if (controller.signal.aborted) throw new Error("Attached job interrupted");
			const after = await observe(id);
			if (
				!after ||
				after.state.Running ||
				after.state.Dead ||
				after.state.Status !== "exited" ||
				after.state.Error !== ""
			)
				throw new Error("Container exit was not cleanly observed");
			exitCode = after.state.ExitCode;
			oomKilled = after.state.OOMKilled;
			// A CLI operational error and a candidate failure can share the same code.
			// Conservatively certify streams only after affirmative CLI success AND
			// an independently observed zero container exit. Nonzero exits remain
			// observed facts, with sealed but explicitly unqualified partial captures.
			attachmentComplete =
				commandOkay(attachment) &&
				attachment.exitCode === 0 &&
				exitCode === 0 &&
				(!options.bridge || bridgeEvidence?.phase === "completed");
			if (!attachmentComplete)
				throw new Error(
					"Attached streams or Docker start failed; exit alone is insufficient",
				);
			await current();
			if (
				(await inspectInput(options, () => {
					if (controller.signal.aborted) throw new Error("Interrupted");
				})) !== inputVersion
			)
				throw new Error(
					"Immutable input snapshot identity changed after execution",
				);
		}
	} catch (error) {
		if (!controller.signal.aborted)
			interrupt(
				"failed",
				error instanceof Error ? error.message : "Docker job failed",
			);
	} finally {
		clearTimeout(timer);
		options.signal?.removeEventListener("abort", abort);
		await clean();
	}
	let publicationFailed = false;
	try {
		await assertEvidence();
	} catch {
		publicationFailed = true;
		interrupt("failed", "Evidence directory custody failed");
	}
	const unavailable = (path: string): GoalDockerStreamEvidence =>
		Object.freeze({
			path,
			bytes: 0,
			observedBytes: 0,
			sha256: null,
			complete: false,
			overflow: false,
			truncated: true,
			failure: "Evidence file was not created",
		});
	const complete =
		attachmentComplete &&
		(scored !== undefined || interrupted === null) &&
		!publicationFailed;
	const stdoutEvidence = stdout
		? await stdout.seal(complete)
		: unavailable(join(options.evidenceRoot, "stdout.bin"));
	const stderrEvidence = stderr
		? await stderr.seal(complete)
		: unavailable(join(options.evidenceRoot, "stderr.bin"));
	const scoreOutEvidence = scoreStdout
		? await scoreStdout.seal(scorerComplete && !publicationFailed)
		: unavailable(join(options.evidenceRoot, "scorer-stdout.bin"));
	const scoreErrEvidence = scoreStderr
		? await scoreStderr.seal(scorerComplete && !publicationFailed)
		: unavailable(join(options.evidenceRoot, "scorer-stderr.bin"));
	if (scored && scoreCommand && scoreInput)
		scored.scorer = Object.freeze({
			path: scored.descriptor.path,
			sha256: scored.descriptor.sha256,
			inputSha256: scoreInput.sha256,
			inputBytes: scoreInput.bytes,
			exitCode: scoreCommand.exitCode,
			signal: scoreCommand.signal,
			closed: scoreCommand.closed,
			stdout: scoreOutEvidence,
			stderr: scoreErrEvidence,
		});
	if (
		stdoutEvidence.failure ||
		stderrEvidence.failure ||
		(scored &&
			((scoreStdout && scoreOutEvidence.failure) ||
				(scoreStderr && scoreErrEvidence.failure)))
	) {
		publicationFailed = true;
		interrupt("failed", "Attached output evidence publication failed");
	}
	for (const stream of [stdout, stderr, scoreStdout, scoreStderr]) {
		try {
			stream?.close();
		} catch {
			publicationFailed = true;
			interrupt("failed", "Evidence descriptor close failed");
		}
	}
	const settled =
		!localUncertain && !bridgeEvidence?.unresolved &&
		(cleanup.status === "removed" || cleanup.status === "not-created");
	const result = (): GoalDockerJobResult =>
		Object.freeze({
			schema: "goal-docker-job-v1",
			status: interrupted ?? (settled ? "completed" : "failed"),
			imageId: options.imageId,
			manifestSha256: options.expectedManifestSha256,
			entryPath: options.entryPath,
			containerName: name,
			containerId: id,
			started,
			exitCode,
			oomKilled,
			durationMs: Math.ceil(performance.now() - start),
			cleanup: Object.freeze(cleanup),
			settled,
			evidenceStatus: publicationFailed ? "failed" : "sealed",
			stdout: stdoutEvidence,
			stderr: stderrEvidence,
			errors: Object.freeze([...errors]),
			...(bridgeEvidence ? { bridge: bridgeEvidence } : {}),
		});
	if (publicationFailed) return result();
	try {
		await assertEvidence();
		const receipt = await open(
			join(options.evidenceRoot, "receipt.json"),
			constants.O_WRONLY |
				constants.O_CREAT |
				constants.O_EXCL |
				constants.O_NOFOLLOW,
			0o600,
		);
		try {
			await assertEvidence();
			// Seal directories before writing the final receipt through its held descriptor.
			await chmod(config, 0o500);
			await chmod(options.evidenceRoot, 0o500);
			const final = result();
			await receipt.writeFile(JSON.stringify(final));
			await receipt.chmod(0o400);
			await receipt.sync();
			return final;
		} finally {
			await receipt.close();
		}
	} catch {
		publicationFailed = true;
		interrupt("failed", "Evidence receipt or directory sealing failed");
		return result();
	}
}
