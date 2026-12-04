import { createHash } from "node:crypto";
import { basename, isAbsolute, normalize, posix } from "node:path";
import { types } from "node:util";

/** Public candidate bootstrap DATA. Never a Goal, paid, credential or release grant. */
export interface WorkflowHeadlessBootstrapFileV1 {
	readonly path: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly mode: number;
}
export interface WorkflowHeadlessBootstrapV1 {
	readonly schema: "pi-subagent-headless-bootstrap-v1";
	readonly sessionMode: "memory-only";
	readonly node: WorkflowHeadlessBootstrapFileV1;
	readonly root: string;
	readonly entry: string;
	readonly files: readonly WorkflowHeadlessBootstrapFileV1[];
}

const FAILURE = "Workflow headless bootstrap is unavailable or changed";
const MAX_BYTES = 128 * 1024 * 1024;
const MODES = new Set([0o444, 0o555, 0o644, 0o755]);
const FORBIDDEN = new Set(["auth.json", "credentials.json", ".npmrc", ".netrc"]);
function refuse(): never { throw new Error(FAILURE); }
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
		part === ".." || part === "." || !part || FORBIDDEN.has(part))) refuse();
	return path;
}
function file(value: unknown, absolutePath: boolean): WorkflowHeadlessBootstrapFileV1 {
	const record = fields(value, ["path", "sha256", "bytes", "mode"]);
	const path = absolutePath ? absolute(record.path) : relative(record.path);
	if (FORBIDDEN.has(basename(path)) || typeof record.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(record.sha256) ||
		!Number.isSafeInteger(record.bytes) || Object.is(record.bytes, -0) || (record.bytes as number) < 1 ||
		(record.bytes as number) > MAX_BYTES || !Number.isSafeInteger(record.mode) || Object.is(record.mode, -0) ||
		!MODES.has(record.mode as number)) refuse();
	return Object.freeze({ path, sha256: record.sha256, bytes: record.bytes as number, mode: record.mode as number });
}

/** Mirrors candidate HeadlessBootstrapV1 descriptor semantics; NO FS/auth/import/execute. */
export function snapshotWorkflowHeadlessBootstrapV1(value: unknown): WorkflowHeadlessBootstrapV1 {
	const record = fields(value, ["schema", "sessionMode", "node", "root", "entry", "files"]);
	if (record.schema !== "pi-subagent-headless-bootstrap-v1" || record.sessionMode !== "memory-only") refuse();
	const node = file(record.node, true);
	if ((node.mode & 0o111) === 0) refuse();
	const root = absolute(record.root), entry = relative(record.entry);
	if (!entry.endsWith(".mjs")) refuse();
	const input = record.files;
	if (!Array.isArray(input) || types.isProxy(input)) refuse();
	const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
	if (!Number.isSafeInteger(length) || length < 1 || length > 4096 || Reflect.ownKeys(input).length !== length + 1) refuse();
	const files: WorkflowHeadlessBootstrapFileV1[] = [];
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
export function workflowHeadlessBootstrapDigest(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(snapshotWorkflowHeadlessBootstrapV1(value))).digest("hex");
}

export interface WorkflowHeadlessBootstrapLaunchInput {
	readonly bootstrap: WorkflowHeadlessBootstrapV1 | undefined;
	readonly expectedSha256: string | undefined;
	readonly noExtensions: true | undefined;
	readonly model: string | undefined;
	readonly thinking: string | undefined;
	readonly tools: readonly string[] | undefined;
	readonly skillDiscovery: string | undefined;
	readonly api: { supportsHeadlessBootstrapV1?(): boolean } | undefined;
}
/** Only an already sealed launch may forward DATA to the PUBLIC candidate API.
 * Absence is byte-preserving and does not call a probe. No issuer, source closure,
 * original physical-release/auth binding, SDK installation or fallback is supplied.
 * Candidate engine remains responsible for physical file checks at READY/release.
 */
export function workflowHeadlessBootstrapLaunchOptions(input: WorkflowHeadlessBootstrapLaunchInput): Readonly<{
	headlessBootstrap?: WorkflowHeadlessBootstrapV1;
}> {
	if (input.bootstrap === undefined) {
		if (input.expectedSha256 !== undefined) refuse();
		return Object.freeze({});
	}
	const bootstrap = snapshotWorkflowHeadlessBootstrapV1(input.bootstrap);
	if (workflowHeadlessBootstrapDigest(bootstrap) !== input.expectedSha256 || input.noExtensions !== true ||
		typeof input.model !== "string" || !/^[A-Za-z0-9_-]+\/[^\s:]+$/.test(input.model) ||
		!new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).has(input.thinking ?? "") ||
		input.skillDiscovery !== "disabled" || !Array.isArray(input.tools) || types.isProxy(input.tools)) refuse();
	const length = Object.getOwnPropertyDescriptor(input.tools, "length")?.value;
	if (!Number.isSafeInteger(length) || length > 16384 || Reflect.ownKeys(input.tools).length !== length + 1) refuse();
	const tools = new Set<string>();
	for (let index = 0; index < length; index++) {
		const descriptor = Object.getOwnPropertyDescriptor(input.tools, String(index));
		if (!descriptor || !("value" in descriptor) || !descriptor.enumerable || typeof descriptor.value !== "string" ||
			!/^[A-Za-z][A-Za-z0-9_:-]*$/.test(descriptor.value) || descriptor.value === "subagent" || tools.has(descriptor.value)) refuse();
		tools.add(descriptor.value);
	}
	try { if (input.api?.supportsHeadlessBootstrapV1?.() !== true) refuse(); }
	catch { refuse(); }
	return Object.freeze({ headlessBootstrap: bootstrap });
}
