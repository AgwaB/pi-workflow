import { createHash } from "node:crypto";
import { GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH } from "./goal-request-ceiling.js";
import {
	constants,
	closeSync,
	fchmodSync,
	fstatSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	opendirSync,
	readSync,
	realpathSync,
	writeSync,
	type BigIntStats,
} from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { types } from "node:util";
import { digest, frozen, goalHash, id, nat, obj, parse } from "./goal-json.js";
import { goalWorkspacePathCheck } from "./goal-workspace.js";
import {
	goalDockerInputManifestDigest,
	type GoalDockerInputFile,
	type GoalDockerInputManifest,
} from "./goal-execution-docker.js";
import { CODE_TOOLS_IMAGE_ID, codeToolsSha256, parseGoalCodeToolsHostSpec, type GoalCodeToolsHostSpec } from "./goal-execution-code-tools-contract.js";
import type { ScienceCodeToolsPlan } from "./goal-execution-science-request-plan.js";
import type { GoalExecutionSnapshot } from "./goal-execution-session.js";

const captureBrand: unique symbol = Symbol("goal.execution.captured-inputs");
/** Identity-only private handle. Its JSON, hash, clone and prototype have no custody. */
export interface CapturedExecutionInputs {
	readonly [captureBrand]: true;
}
export interface GoalExecutionInputBytes {
	readonly path: string;
	/** Host-supplied bytes only; no filenames/archives/URLs are opened or extracted. */
	readonly bytes: Uint8Array;
	/** ACTUAL original permission/special bits (stat.mode & 07777), not normalized. */
	readonly mode: number;
}
export type GoalExecutionCaptureFaultPoint =
	| "root-created"
	| "file-created"
	| "file-synced"
	| "tree-synced";
export interface GoalExecutionCaptureOptions {
	/** New absent canonical absolute path under an existing physical current-user
	 * owned parent (owner rwx, no group/other writes). Never an original input path. */
	readonly root: string;
	readonly owner: object;
	readonly ownerId: string;
	readonly epoch: number;
	readonly operationId: string;
	readonly expectedCandidateHash: string;
	readonly profileHash: string;
	/** Exact disjoint complete W/R file census. Order is normalized, never scope-expanded.
	 * Absent candidate paths are not files: the host must resolve those separately. */
	readonly writePaths: readonly string[];
	readonly readPaths: readonly string[];
	readonly files: readonly GoalExecutionInputBytes[];
	/** Finite integer in [1, 512 MiB], applied BEFORE allocating copied file bytes. */
	readonly maxBytes: number;
	/** TRUSTED original reader/lease check, bound by the host to these exact supplied
	 * bytes, actual modes, candidate/profile and path census. This module cannot
	 * prove that relationship from hashes. Called before/after materialization and
	 * before/after every later assertion, always with the original owner and epoch. */
	readonly assertSourceCurrent: (
		owner: object,
		epoch: number,
	) => void | Promise<void>;
	/** EK: TRUSTED host-compiled paid request plan (or its whole-plan refusal),
	 * compiled from the consented definition over THESE captured bytes at sealing.
	 * Stored only in this private capture; its digest joins the commitment, so the
	 * snapshotHash (consent subject) covers it. Absent = no plan. */
	readonly requestPlan?: unknown;
	/** V2-only host data covered by the private capture and release; never authority. */
	readonly codeToolsHost?: Readonly<{ definitionHash: string; imageId: string; spec: GoalCodeToolsHostSpec }>;
	/** TRUSTED synchronous fault injection only, never actor-selected. */
	readonly faultForTests?: (
		point: GoalExecutionCaptureFaultPoint,
		path: string,
	) => void;
}
export interface GoalExecutionCaptureCommitment {
	readonly schema: "goal-execution-capture/v1";
	readonly ownerId: string;
	readonly epoch: number;
	readonly operationId: string;
	readonly candidateHash: string;
	readonly profileHash: string;
	readonly writePaths: readonly string[];
	readonly readPaths: readonly string[];
	/** Original modes remain committed even though disposable files are read-only. */
	readonly files: readonly {
		readonly path: string;
		readonly bytes: number;
		readonly sha256: string;
		readonly mode: number;
	}[];
	readonly manifestSha256: string;
	readonly codeToolsPlan?: Readonly<{ hash: string; planSha256: string; definitionHash: string; imageId: string;
		spec: GoalCodeToolsHostSpec; roleFrames: number; maxModelTurns: number; toolSlots: number; candidateManifestSha256: string }>;
	/** EK: present only when a request plan was sealed into this capture. */
	readonly requestPlan?: {
		readonly hash: string;
		readonly planSha256: string | null;
		readonly label: string | null;
		readonly requests: number;
		readonly refusal: string | null;
	};
}
export interface GoalExecutionDockerInputs {
	readonly inputRoot: string;
	readonly manifest: GoalDockerInputManifest;
	readonly expectedManifestSha256: string;
	readonly commitment: GoalExecutionCaptureCommitment;
	/** EK: the sealed plan record (deep-frozen JSON data); see commitment.requestPlan. */
	readonly requestPlan?: unknown;
}

type Entry = { path: string; info: BigIntStats };
type Capture = {
	owner: object;
	epoch: number;
	assertSourceCurrent: GoalExecutionCaptureOptions["assertSourceCurrent"];
	parent: Entry;
	directories: Entry[];
	files: Entry[];
	snapshot: GoalExecutionSnapshot;
	docker: GoalExecutionDockerInputs;
	failed?: Error;
};
const captures = new WeakMap<object, Capture>();
const MAX_FILES = 1024,
	MAX_BYTES = 512 * 1024 * 1024,
	MAX_ENTRIES = 20_000;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const bufferOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!
	.get!;
const offsetOf = Object.getOwnPropertyDescriptor(
	typedArrayPrototype,
	"byteOffset",
)!.get!;
const lengthOf = Object.getOwnPropertyDescriptor(
	typedArrayPrototype,
	"byteLength",
)!.get!;
function plain(
	value: unknown,
	keys: readonly string[],
): Record<string, unknown> {
	if (
		!value ||
		typeof value !== "object" ||
		types.isProxy(value) ||
		Array.isArray(value) ||
		![Object.prototype, null].includes(Object.getPrototypeOf(value))
	)
		throw new Error("Goal capture plain data required");
	const descriptors = Object.getOwnPropertyDescriptors(value),
		ownKeys = Reflect.ownKeys(descriptors);
	if (
		ownKeys.length !== keys.length ||
		ownKeys.some((key) => typeof key !== "string" || !keys.includes(key)) ||
		Object.values(descriptors).some(
			(field) => !field.enumerable || !("value" in field),
		)
	)
		throw new Error("Goal capture exact own data fields required");
	return value as Record<string, unknown>;
}
function array(value: unknown, maximum: number): readonly unknown[] {
	if (
		!Array.isArray(value) ||
		types.isProxy(value) ||
		Object.getPrototypeOf(value) !== Array.prototype ||
		value.length > maximum
	)
		throw new Error("Goal capture bounded plain array required");
	const descriptors = Object.getOwnPropertyDescriptors(value);
	if (
		Reflect.ownKeys(descriptors).length !== value.length + 1 ||
		Array.from({ length: value.length }, (_, i) => descriptors[String(i)]).some(
			(field) => !field || !field.enumerable || !("value" in field),
		)
	)
		throw new Error("Goal capture sparse/accessor array rejected");
	return value;
}
function safePath(value: unknown): asserts value is string {
	goalWorkspacePathCheck(value);
	if (
		(value as string).split("/").length > 16 ||
		(value as string)
			.split("/")
			.some((part) => part.length > 255 || part.toLowerCase() === ".gjc")
	)
		throw new Error("Goal capture unsafe/deep path");
}
function paths(value: unknown): string[] {
	return array(value, MAX_FILES)
		.map((path) => {
			safePath(path);
			return path;
		})
		.sort();
}
function census(
	writePaths: readonly string[],
	readPaths: readonly string[],
): void {
	const all = [...writePaths, ...readPaths];
	if (!all.length || all.length > MAX_FILES)
		throw new Error("Goal capture exact nonempty bounded W/R census required");
	const spellings = new Map<string, string>();
	const files = new Set<string>();
	for (const path of all) {
		if (files.has(path.toLowerCase()))
			throw new Error("Goal capture duplicate/aliased W/R path");
		files.add(path.toLowerCase());
		const parts = path.split("/");
		for (let i = 1; i <= parts.length; i++) {
			const spelling = parts.slice(0, i).join("/"),
				key = spelling.toLowerCase();
			if (spellings.has(key) && spellings.get(key) !== spelling)
				throw new Error("Goal capture directory path alias");
			spellings.set(key, spelling);
		}
	}
	for (const path of all) {
		const parts = path.toLowerCase().split("/");
		for (let i = 1; i < parts.length; i++)
			if (files.has(parts.slice(0, i).join("/")))
				throw new Error("Goal capture file/directory path conflict");
	}
	if (spellings.size + 1 > MAX_ENTRIES)
		throw new Error("Goal capture tree census bound");
}
function canonical(path: string): void {
	if (
		typeof path !== "string" ||
		!isAbsolute(path) ||
		resolve(path) !== path ||
		path === sep ||
		/[\u0000-\u001f\u007f,]/.test(path)
	)
		throw new Error("Goal capture canonical absolute root required");
}
function identity(info: BigIntStats): string {
	return [info.dev, info.ino, info.uid, info.gid, info.mode].join(":");
}
function version(info: BigIntStats): string {
	return [
		identity(info),
		info.nlink,
		info.size,
		info.mtimeNs,
		info.ctimeNs,
	].join(":");
}
function physical(path: string, uid: bigint, mode?: number): BigIntStats {
	const info = lstatSync(path, { bigint: true });
	if (
		!info.isDirectory() ||
		info.isSymbolicLink() ||
		realpathSync(path) !== path ||
		info.uid !== uid ||
		(mode === undefined
			? (info.mode & 0o700n) !== 0o700n || (info.mode & 0o7022n) !== 0n
			: (info.mode & 0o7777n) !== BigInt(mode))
	)
		throw new Error(
			"Goal capture directory is not canonical physical owner storage",
		);
	return info;
}
function directoryNames(path: string): string[] {
	const names: string[] = [],
		handle = opendirSync(path);
	try {
		for (;;) {
			const entry = handle.readSync();
			if (!entry) break;
			if (names.length >= MAX_ENTRIES)
				throw new Error("Goal capture directory census limit");
			names.push(entry.name);
		}
	} finally {
		handle.closeSync();
	}
	return names.sort();
}
function heldFile(
	path: string,
	fd: number,
	bytes: number,
	expectedHash: string,
	expected: BigIntStats,
): BigIntStats {
	const before = fstatSync(fd, { bigint: true });
	if (
		!before.isFile() ||
		before.nlink !== 1n ||
		before.size !== BigInt(bytes) ||
		identity(before) !== identity(expected) ||
		version(lstatSync(path, { bigint: true })) !== version(before) ||
		realpathSync(path) !== path
	)
		throw new Error("Goal capture file identity/mode/link changed");
	const hash = createHash("sha256"),
		chunk = Buffer.alloc(64 * 1024);
	let offset = 0;
	for (;;) {
		const count = readSync(
			fd,
			chunk,
			0,
			Math.min(chunk.length, bytes - offset + 1),
			offset,
		);
		if (!count) break;
		offset += count;
		if (offset > bytes) throw new Error("Goal capture bytes exceeded commitment");
		hash.update(chunk.subarray(0, count));
	}
	if (
		offset !== bytes ||
		hash.digest("hex") !== expectedHash ||
		version(fstatSync(fd, { bigint: true })) !== version(before) ||
		version(lstatSync(path, { bigint: true })) !== version(before)
	)
		throw new Error("Goal capture written descriptor commitment changed");
	return before;
}
function inspect(capture: Capture): void {
	const { parent, directories, files, docker } = capture;
	const uid = BigInt(process.getuid!()),
		device = directories[0].info.dev;
	if (identity(physical(parent.path, uid)) !== identity(parent.info))
		throw new Error("Goal capture parent changed");
	const children = new Map(
		directories.map((entry) => [entry.path, [] as string[]]),
	);
	for (const entry of [...directories.slice(1), ...files])
		children
			.get(dirname(entry.path))!
			.push(entry.path.slice(dirname(entry.path).length + 1));
	for (const entry of directories) {
		const now = physical(entry.path, uid, 0o555);
		if (
			now.dev !== device ||
			version(now) !== version(entry.info) ||
			JSON.stringify(directoryNames(entry.path)) !==
				JSON.stringify(children.get(entry.path)!.sort())
		)
			throw new Error("Goal capture directory identity/census changed");
	}
	for (let i = 0; i < files.length; i++) {
		const entry = files[i],
			file = docker.manifest.files[i];
		if (
			entry.info.dev !== device ||
			version(lstatSync(entry.path, { bigint: true })) !== version(entry.info)
		)
			throw new Error("Goal capture file version/filesystem changed");
		const fd = openSync(
			entry.path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			if (
				version(heldFile(entry.path, fd, file.bytes, file.sha256, entry.info)) !==
				version(entry.info)
			)
				throw new Error("Goal capture file changed");
		} finally {
			closeSync(fd);
		}
	}
	for (const entry of directories)
		if (version(physical(entry.path, uid, 0o555)) !== version(entry.info))
			throw new Error("Goal capture namespace changed during inspection");
	if (identity(physical(parent.path, uid)) !== identity(parent.info))
		throw new Error("Goal capture parent changed during inspection");
}
function lookup(handle: CapturedExecutionInputs): Capture {
	const capture = captures.get(handle);
	if (!capture) throw new Error("Goal capture unknown/forged handle");
	if (capture.failed)
		throw new Error("Goal capture UNKNOWN; handle fenced", {
			cause: capture.failed,
		});
	return capture;
}
async function source(
	capture: Pick<Capture, "owner" | "epoch" | "assertSourceCurrent">,
): Promise<void> {
	const result: unknown = await capture.assertSourceCurrent(
		capture.owner,
		capture.epoch,
	);
	if (result !== undefined)
		throw new Error("Goal capture source assertion must resolve void");
}

/** Copies all bounded host bytes synchronously BEFORE the first await. Then checks
 * the original source, exclusively creates and durably freezes the disposable
 * tree, checks the source again, and revalidates every descriptor/path/census.
 * Returns ONLY an identity-branded handle; use the accessors below for plain data.
 * Any partial failure retains the new evidence, never removes it or modifies the
 * supplied original buffers/files. No recovery/dispatch/approval is provided.
 * Call from the post-producer host scheduler, NOT a short loopback request handler:
 * bounded copying, descriptor hashing and durability sync deliberately use sync I/O.
 * Portable checks are not total containment against a hostile same-UID writer. */
export async function captureGoalExecutionInputs(
	options: GoalExecutionCaptureOptions,
): Promise<CapturedExecutionInputs> {
	const {
		root,
		owner,
		ownerId,
		epoch,
		operationId,
		expectedCandidateHash,
		profileHash,
		maxBytes,
		assertSourceCurrent,
		faultForTests,
	} = options;
	if (
		process.platform === "win32" ||
		!constants.O_NOFOLLOW ||
		!constants.O_DIRECTORY ||
		!process.getuid
	)
		throw new Error("Goal capture requires Unix no-follow storage");
	canonical(root);
	parse(
		{ ownerId, epoch, operationId, expectedCandidateHash, profileHash },
		obj({
			ownerId: id,
			epoch: nat,
			operationId: id,
			expectedCandidateHash: digest,
			profileHash: digest,
		}),
	);
	if (
		!owner ||
		typeof owner !== "object" ||
		types.isProxy(owner) ||
		typeof assertSourceCurrent !== "function"
	)
		throw new Error("Goal capture original owner/source assertion required");
	if (faultForTests !== undefined && typeof faultForTests !== "function")
		throw new Error("Goal capture invalid test hook");
	nat(maxBytes);
	if (maxBytes < 1 || maxBytes > MAX_BYTES)
		throw new Error("Goal capture finite byte ceiling required");
	const writePaths = paths(options.writePaths),
		readPaths = paths(options.readPaths);
	census(writePaths, readPaths);
	let total = 0;
	const admitted = new Set([...writePaths, ...readPaths]);
	// No actor-supplied getters, iterators, subclasses, shared buffers or coercion.
	const supplied = array(options.files, MAX_FILES).map((value) => {
		const entry = plain(value, ["path", "bytes", "mode"]);
		safePath(entry.path);
		nat(entry.mode);
		if ((entry.mode as number) > 0o7777 || !admitted.delete(entry.path))
			throw new Error("Goal capture actual mode/exact input census required");
		if (
			!types.isUint8Array(entry.bytes) ||
			types.isProxy(entry.bytes) ||
			![Uint8Array.prototype, Buffer.prototype].includes(
				Object.getPrototypeOf(entry.bytes),
			)
		)
			throw new Error("Goal capture copied Uint8Array bytes required");
		const buffer = bufferOf.call(entry.bytes) as ArrayBuffer;
		if (types.isSharedArrayBuffer(buffer))
			throw new Error("Goal capture shared bytes rejected");
		const length = lengthOf.call(entry.bytes) as number,
			offset = offsetOf.call(entry.bytes) as number;
		total += length;
		if (!Number.isSafeInteger(total) || total > maxBytes)
			throw new Error("Goal capture input byte bound exceeded");
		return {
			path: entry.path,
			mode: entry.mode as number,
			buffer,
			length,
			offset,
		};
	});
	if (
		admitted.size !== 0 ||
		supplied.length !== writePaths.length + readPaths.length
	)
		throw new Error("Goal capture incomplete exact W/R census");
	const copied = supplied
		.map((file) => ({
			path: file.path,
			mode: file.mode,
			bytes: Buffer.from(new Uint8Array(file.buffer, file.offset, file.length)),
		}))
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const manifest: GoalDockerInputManifest = frozen({
		schema: "goal-docker-input-v1",
		files: copied.map(
			(file) =>
				({
					path: file.path,
					bytes: file.bytes.length,
					sha256: createHash("sha256").update(file.bytes).digest("hex"),
					mode: (file.mode & 0o111) !== 0 ? 0o555 : 0o444,
				}) as GoalDockerInputFile,
		),
	});
	const manifestSha256 = goalDockerInputManifestDigest(manifest);
	const hasPlan = Object.hasOwn(options, "requestPlan");
	let sealedPlan: unknown;
	if (hasPlan) {
		// Owned deep copy of plain JSON data; the caller keeps no alias.
		sealedPlan = frozen(JSON.parse(JSON.stringify(options.requestPlan ?? null)) as unknown);
		if (!sealedPlan || typeof sealedPlan !== "object" || Array.isArray(sealedPlan))
			throw new Error("Goal capture request plan must be a plan or refusal object");
	}
	const planView = sealedPlan as { ok?: unknown; planSha256?: unknown; label?: unknown; frames?: unknown; code?: unknown } | undefined;
	const planOk = planView?.ok === true && typeof planView.planSha256 === "string" && Array.isArray(planView.frames);
	const codeToolsPlan = (sealedPlan as ScienceCodeToolsPlan | undefined)?.schema === "science-request-plan-v2"
		? sealedPlan as ScienceCodeToolsPlan : undefined;
	let codeCommit: GoalExecutionCaptureCommitment["codeToolsPlan"];
	if (codeToolsPlan) {
		const host = options.codeToolsHost;
		if (!host || !/^[a-f0-9]{64}$/.test(host.definitionHash) || host.imageId !== CODE_TOOLS_IMAGE_ID || !codeToolsPlan.ok)
			throw new Error("Goal capture code-tools host binding unavailable");
		const { planSha256, ...body } = codeToolsPlan;
		if (codeToolsSha256(stablePlanJson(body)) !== planSha256) throw new Error("Goal capture code-tools digest mismatch");
		codeCommit = { hash: codeToolsSha256(stablePlanJson(codeToolsPlan)), planSha256,
			definitionHash: host.definitionHash, imageId: host.imageId, spec: parseGoalCodeToolsHostSpec(host.spec),
			roleFrames: codeToolsPlan.totals.roleFrames, maxModelTurns: codeToolsPlan.totals.maxModelTurns,
			toolSlots: codeToolsPlan.totals.toolSlots, candidateManifestSha256: codeToolsPlan.task.candidateManifestSha256 };
	} else if (options.codeToolsHost) throw new Error("Goal capture code-tools host requires a compiled v2 plan");
	const commitment: GoalExecutionCaptureCommitment = frozen({
		schema: "goal-execution-capture/v1",
		ownerId,
		epoch,
		operationId,
		candidateHash: expectedCandidateHash,
		profileHash,
		writePaths,
		readPaths,
		files: copied.map((file, i) => ({
			path: file.path,
			bytes: file.bytes.length,
			sha256: manifest.files[i].sha256,
			mode: file.mode,
		})),
		manifestSha256,
		...(codeCommit ? { codeToolsPlan: codeCommit } : hasPlan ? { requestPlan: {
			hash: createHash("sha256").update(stablePlanJson(sealedPlan), "utf8").digest("hex"),
			planSha256: planOk ? (planView!.planSha256 as string) : null,
			label: planOk && typeof planView!.label === "string" ? planView!.label : null,
			requests: planOk ? (planView!.frames as unknown[]).length : 0,
			refusal: planOk ? null : typeof planView!.code === "string" ? planView!.code.slice(0, 64) : "invalid-plan",
			// The model-facing request budget note is part of what the Goal consent
			// and the paid release (over this snapshot commitment) cover.
			budgetNoteTemplateHash: GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH,
		} } : {}),
	});
	// Bounded canonical commitment includes actual original modes and W/R membership.
	const snapshot: GoalExecutionSnapshot = frozen({
		candidateHash: expectedCandidateHash,
		profileHash,
		snapshotHash: goalHash(commitment),
	});
	const uid = BigInt(process.getuid()),
		parent = { path: dirname(root), info: physical(dirname(root), uid) };
	const directories: Entry[] = [],
		files: Entry[] = [];
	const capture: Capture = {
		owner,
		epoch,
		assertSourceCurrent,
		parent,
		directories,
		files,
		snapshot,
		docker: Object.freeze({
			inputRoot: root,
			manifest,
			expectedManifestSha256: manifestSha256,
			commitment,
			...(hasPlan ? { requestPlan: sealedPlan } : {}),
		}),
	};
	const hook = (point: GoalExecutionCaptureFaultPoint, path: string): void => {
		const returned: unknown = faultForTests?.(point, path);
		if (returned !== undefined)
			throw new Error("Goal capture hook must be synchronous void");
	};
	const assertBuilding = (): void => {
		if (identity(physical(parent.path, uid)) !== identity(parent.info))
			throw new Error("Goal capture parent directory changed");
		for (const entry of directories)
			if (
				identity(physical(entry.path, uid, Number(entry.info.mode & 0o7777n))) !==
				identity(entry.info)
			)
				throw new Error("Goal capture building namespace changed");
	};
	await source(capture);
	assertBuilding();
	mkdirSync(root, { mode: 0o700 });
	directories.push({ path: root, info: physical(root, uid, 0o700) });
	hook("root-created", root);
	assertBuilding();
	const implied = new Set<string>();
	for (const file of copied) {
		const parts = file.path.split("/");
		for (let i = 1; i < parts.length; i++)
			implied.add(parts.slice(0, i).join("/"));
	}
	for (const rel of [...implied].sort()) {
		assertBuilding();
		const path = join(root, rel);
		mkdirSync(path, { mode: 0o700 });
		directories.push({ path, info: physical(path, uid, 0o700) });
	}
	for (let i = 0; i < copied.length; i++) {
		assertBuilding();
		const file = copied[i],
			expected = manifest.files[i],
			path = join(root, file.path);
		const fd = openSync(
			path,
			constants.O_RDWR |
				constants.O_CREAT |
				constants.O_EXCL |
				constants.O_NOFOLLOW |
				constants.O_NONBLOCK,
			0o600,
		);
		try {
			const initial = fstatSync(fd, { bigint: true });
			if (
				!initial.isFile() ||
				initial.nlink !== 1n ||
				initial.uid !== uid ||
				(initial.mode & 0o7777n) !== 0o600n
			)
				throw new Error("Goal capture new file is not exclusive owner storage");
			hook("file-created", path);
			assertBuilding();
			if (version(lstatSync(path, { bigint: true })) !== version(initial))
				throw new Error("Goal capture new file changed");
			for (let offset = 0; offset < file.bytes.length; ) {
				const count = writeSync(
					fd,
					file.bytes,
					offset,
					file.bytes.length - offset,
					offset,
				);
				if (!count) throw new Error("Goal capture write made no progress");
				offset += count;
			}
			// Verify identity/link count BEFORE chmod: never chmod a substituted alias.
			heldFile(path, fd, expected.bytes, expected.sha256, initial);
			fchmodSync(fd, expected.mode);
			fsyncSync(fd);
			const sealed = fstatSync(fd, { bigint: true });
			hook("file-synced", path);
			assertBuilding();
			const observed = heldFile(path, fd, expected.bytes, expected.sha256, sealed);
			if (version(observed) !== version(sealed))
				throw new Error("Goal capture sealed file version changed");
			files.push({ path, info: observed });
		} finally {
			closeSync(fd);
		}
	}
	// Deepest children first; descriptor chmod/sync only for newly-owned directories.
	for (const entry of [...directories].reverse()) {
		assertBuilding();
		const fd = openSync(
			entry.path,
			constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
		);
		try {
			if (identity(fstatSync(fd, { bigint: true })) !== identity(entry.info))
				throw new Error("Goal capture directory descriptor changed");
			fchmodSync(fd, 0o555);
			fsyncSync(fd);
			entry.info = fstatSync(fd, { bigint: true });
		} finally {
			closeSync(fd);
		}
	}
	assertBuilding();
	const parentFd = openSync(
		parent.path,
		constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
	);
	try {
		if (identity(fstatSync(parentFd, { bigint: true })) !== identity(parent.info))
			throw new Error("Goal capture parent descriptor changed");
		fsyncSync(parentFd);
	} finally {
		closeSync(parentFd);
	}
	hook("tree-synced", root);
	inspect(capture);
	await source(capture);
	inspect(capture); // Callback/await can change the namespace; never trust a pre-hook census.
	const handle = Object.freeze({}) as CapturedExecutionInputs;
	captures.set(handle, capture);
	return handle;
}

/** Read ONLY an exact member of this original process-local capture. The explicit
 * ceiling is a caller resource bound, not path/read authority. Invalid arguments
 * reject before source effects; any integrity/currentness failure fences custody.
 * Returns fresh owned bytes, never a caller view or a reconstructed JSON capture.
 * Like capture/assertion, this bounded descriptor IO belongs on the host scheduler. */
export async function readGoalExecutionCapturedFile(
	handle: CapturedExecutionInputs,
	path: string,
	maximumBytes: number,
): Promise<Uint8Array> {
	const capture = lookup(handle); // Membership FIRST: no caller coercion or IO.
	safePath(path);
	if (
		typeof maximumBytes !== "number" ||
		!Number.isSafeInteger(maximumBytes) ||
		maximumBytes < 1 ||
		maximumBytes > MAX_BYTES
	)
		throw new Error("Goal capture explicit positive safe byte ceiling required");
	const index = capture.docker.manifest.files.findIndex(
		(file) => file.path === path,
	);
	if (index < 0)
		throw new Error("Goal capture exact admitted file path required");
	const file = capture.docker.manifest.files[index],
		entry = capture.files[index];
	if (file.bytes > maximumBytes)
		throw new Error("Goal capture file exceeds caller byte ceiling");
	try {
		await source(capture);
		inspect(capture); // Complete original census, not just the requested file.
		if (capture.failed) throw capture.failed;
		const fd = openSync(
			entry.path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		let bytes: Uint8Array;
		try {
			if (
				version(heldFile(entry.path, fd, file.bytes, file.sha256, entry.info)) !==
				version(entry.info)
			)
				throw new Error("Goal capture read descriptor version changed");
			bytes = new Uint8Array(file.bytes);
			for (let offset = 0; offset < bytes.length; ) {
				const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
				if (!count) throw new Error("Goal capture read premature EOF");
				offset += count;
			}
			if (
				readSync(fd, new Uint8Array(1), 0, 1, file.bytes) !== 0 ||
				createHash("sha256").update(bytes).digest("hex") !== file.sha256 ||
				version(fstatSync(fd, { bigint: true })) !== version(entry.info) ||
				version(lstatSync(entry.path, { bigint: true })) !== version(entry.info) ||
				realpathSync(entry.path) !== entry.path
			)
				throw new Error("Goal capture read bytes/EOF/identity changed");
		} finally {
			closeSync(fd);
		}
		await source(capture);
		inspect(capture); // Recheck after both descriptor work and the source await.
		if (capture.failed) throw capture.failed;
		return bytes;
	} catch (cause) {
		capture.failed ??= new Error("Goal capture read currentness UNKNOWN", {
			cause,
		});
		throw capture.failed;
	}
}

/** Plain deeply-frozen evidence only. It does not recover capture/dispatch custody. */
export function goalExecutionCapturedSnapshot(
	handle: CapturedExecutionInputs,
): GoalExecutionSnapshot {
	return lookup(handle).snapshot;
}
/** Handle-only access to the exact root, sorted Docker manifest, its independently
 * compatible digest, and original-mode commitment. Does not itself assert live. */
export function goalExecutionDockerInputs(
	handle: CapturedExecutionInputs,
): GoalExecutionDockerInputs {
	return lookup(handle).docker;
}
/** Original process-local custody and operation binding, never a JSON owner claim. */
export function assertGoalExecutionCaptureBinding(
	handle: CapturedExecutionInputs,
	owner: object,
	epoch: number,
	operationId: string,
): void {
	const capture = lookup(handle);
	if (capture.owner !== owner || capture.epoch !== epoch)
		throw new Error("Goal capture belongs to a different original host/epoch");
	if (capture.docker.commitment.operationId !== operationId)
		throw new Error("Goal capture belongs to a different original operation");
}

/** Full source and namespace/content revalidation; any failure permanently fences
 * this original handle. No aborted dispatch signal can suppress evidence checks. */
export async function assertGoalExecutionCaptureCurrent(
	handle: CapturedExecutionInputs,
): Promise<void> {
	const capture = lookup(handle);
	try {
		await source(capture);
		inspect(capture);
		await source(capture);
		inspect(capture);
		if (capture.failed) throw capture.failed;
	} catch (cause) {
		capture.failed ??= new Error("Goal capture currentness UNKNOWN", { cause });
		throw capture.failed;
	}
}

/** Sorted-key JSON for the sealed request-plan digest (plain JSON data only). */
function stablePlanJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stablePlanJson).join(",")}]`;
	if (value && typeof value === "object")
		return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stablePlanJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
	return JSON.stringify(value);
}
