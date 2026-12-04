import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, posix } from "node:path";
import { types } from "node:util";

/** Proposed code-API DATA only, never a run/Goal/credential/launch permission. */
export interface HeadlessBootstrapFileV1 {
	readonly path: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly mode: number;
}
export interface HeadlessBootstrapV1 {
	readonly schema: "pi-subagent-headless-bootstrap-v1";
	readonly sessionMode: "memory-only";
	readonly node: HeadlessBootstrapFileV1;
	readonly root: string;
	readonly entry: string;
	readonly files: readonly HeadlessBootstrapFileV1[];
}

const MAX_FILES = 4096;
const MAX_BYTES = 128 * 1024 * 1024;
const MODES = new Set([0o444, 0o555, 0o644, 0o755]);
const FORBIDDEN_NAMES = new Set(["auth.json", "credentials.json", ".npmrc", ".netrc"]);
const FAILURE = "Headless bootstrap descriptor or declared source changed";

export class HeadlessBootstrapError extends Error {
	readonly failureKind = "validation" as const;
	constructor() { super(FAILURE); }
}
function refuse(): never { throw new HeadlessBootstrapError(); }
function fields(value: unknown, names: readonly string[]): Record<string, unknown> {
	if (!value || typeof value !== "object" || types.isProxy(value)) refuse();
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== null && prototype !== Object.prototype) refuse();
	const keys = Reflect.ownKeys(value);
	if (keys.length !== names.length || keys.some(key => typeof key !== "string" || !names.includes(key))) refuse();
	const result: Record<string, unknown> = Object.create(null);
	for (const key of names) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) refuse();
		result[key] = descriptor.value;
	}
	return result;
}
function text(value: unknown): string {
	if (typeof value !== "string" || !value || Buffer.byteLength(value) > 4096 || value.includes("\0") ||
		value.includes("\\") || Buffer.from(value, "utf8").toString("utf8") !== value) refuse();
	return value;
}
function absolute(value: unknown): string {
	const path = text(value);
	if (!isAbsolute(path) || normalize(path) !== path || path.endsWith("/")) refuse();
	return path;
}
function relative(value: unknown): string {
	const path = text(value);
	if (isAbsolute(path) || path === "." || posix.normalize(path) !== path || path.split("/").some(part =>
		part === ".." || part === "." || !part || FORBIDDEN_NAMES.has(part))) refuse();
	return path;
}
function file(value: unknown, absolutePath: boolean): HeadlessBootstrapFileV1 {
	const record = fields(value, ["path", "sha256", "bytes", "mode"]);
	const path = absolutePath ? absolute(record.path) : relative(record.path);
	if (FORBIDDEN_NAMES.has(basename(path)) || typeof record.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(record.sha256) ||
		!Number.isSafeInteger(record.bytes) || Object.is(record.bytes, -0) || (record.bytes as number) < 1 ||
		(record.bytes as number) > MAX_BYTES || !Number.isSafeInteger(record.mode) || Object.is(record.mode, -0) ||
		!MODES.has(record.mode as number)) refuse();
	return Object.freeze({ path, sha256: record.sha256, bytes: record.bytes as number, mode: record.mode as number });
}

/** Descriptor-only snapshot: no FS, callbacks, path repair, defaults or authority. */
export function snapshotHeadlessBootstrapV1(value: unknown): HeadlessBootstrapV1 {
	const record = fields(value, ["schema", "sessionMode", "node", "root", "entry", "files"]);
	if (record.schema !== "pi-subagent-headless-bootstrap-v1" || record.sessionMode !== "memory-only") refuse();
	const node = file(record.node, true);
	if ((node.mode & 0o111) === 0) refuse();
	const root = absolute(record.root), entry = relative(record.entry);
	if (!entry.endsWith(".mjs")) refuse();
	const input = record.files;
	if (!Array.isArray(input) || types.isProxy(input)) refuse();
	const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
	if (!Number.isSafeInteger(length) || length < 1 || length > MAX_FILES ||
		Reflect.ownKeys(input).length !== length + 1) refuse();
	const files: HeadlessBootstrapFileV1[] = [];
	let total = 0;
	for (let index = 0; index < length; index++) {
		const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
		if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) refuse();
		const item = file(descriptor.value, false);
		if (index > 0 && files[index - 1]!.path >= item.path) refuse();
		total += item.bytes;
		if (total > MAX_BYTES) refuse();
		files.push(item);
	}
	if (!files.some(item => item.path === entry)) refuse();
	return Object.freeze({ schema: "pi-subagent-headless-bootstrap-v1", sessionMode: "memory-only", node, root, entry, files: Object.freeze(files) });
}
export function headlessBootstrapDigest(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(snapshotHeadlessBootstrapV1(value))).digest("hex");
}

function identity(stat: Awaited<ReturnType<typeof lstat>>): string {
	return [stat.dev, stat.ino, stat.size, stat.mode, stat.uid, stat.nlink, stat.mtimeMs, stat.ctimeMs].join(":");
}
async function verifyFile(path: string, declared: HeadlessBootstrapFileV1, signal?: AbortSignal): Promise<void> {
	signal?.throwIfAborted();
	if (FORBIDDEN_NAMES.has(basename(path)) || await realpath(dirname(path)) !== dirname(path)) refuse();
	const before = await lstat(path);
	if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 ||
		before.size !== declared.bytes || (before.mode & 0o7777) !== declared.mode ||
		(process.getuid && before.uid !== process.getuid())) refuse();
	signal?.throwIfAborted();
	const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		if (identity(await handle.stat()) !== identity(before)) refuse();
		const hash = createHash("sha256"), buffer = Buffer.alloc(65536);
		let position = 0;
		while (position < declared.bytes) {
			signal?.throwIfAborted();
			const count = Math.min(buffer.byteLength, declared.bytes - position);
			const { bytesRead } = await handle.read(buffer, 0, count, position);
			if (!bytesRead) refuse();
			hash.update(buffer.subarray(0, bytesRead)); position += bytesRead;
		}
		const eof = await handle.read(buffer, 0, 1, position);
		signal?.throwIfAborted();
		if (eof.bytesRead !== 0 || hash.digest("hex") !== declared.sha256 ||
			identity(await handle.stat()) !== identity(before) || identity(await lstat(path)) !== identity(before)) refuse();
	} finally { await handle.close(); }
}

/** Declared-file byte observation only, not import-graph completeness or OS atomicity. */
export async function verifyHeadlessBootstrapV1(value: unknown, signal?: AbortSignal): Promise<HeadlessBootstrapV1> {
	const snapshot = snapshotHeadlessBootstrapV1(value);
	signal?.throwIfAborted();
	const root = await lstat(snapshot.root);
	if (!root.isDirectory() || root.isSymbolicLink() || (root.mode & 0o7077) !== 0 ||
		(process.getuid && root.uid !== process.getuid()) || await realpath(snapshot.root) !== snapshot.root) refuse();
	await verifyFile(snapshot.node.path, snapshot.node, signal);
	for (const item of snapshot.files) {
		signal?.throwIfAborted();
		await verifyFile(join(snapshot.root, item.path), item, signal);
	}
	signal?.throwIfAborted();
	const after = await lstat(snapshot.root);
	if (identity(after) !== identity(root) || await realpath(snapshot.root) !== snapshot.root) refuse();
	return snapshot;
}

/** Prefix only: caller must keep the original Pi args and the normal owned spawn. */
export function headlessBootstrapArgv(value: unknown, piArgs: readonly string[]): readonly [string, ...string[]] {
	const snapshot = snapshotHeadlessBootstrapV1(value);
	if (!Array.isArray(piArgs) || types.isProxy(piArgs)) refuse();
	const length = Object.getOwnPropertyDescriptor(piArgs, "length")?.value;
	if (!Number.isSafeInteger(length) || length < 0 || length > 16384 || Reflect.ownKeys(piArgs).length !== length + 1) refuse();
	const args: string[] = [];
	for (let index = 0; index < length; index++) {
		const descriptor = Object.getOwnPropertyDescriptor(piArgs, String(index));
		if (!descriptor || !("value" in descriptor) || !descriptor.enumerable || typeof descriptor.value !== "string" ||
			descriptor.value.includes("\0")) refuse();
		args.push(descriptor.value);
	}
	return Object.freeze([snapshot.node.path, join(snapshot.root, snapshot.entry), ...args]) as readonly [string, ...string[]];
}
