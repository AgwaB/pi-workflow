import { createHash, randomBytes } from "node:crypto";
import {
	constants,
	closeSync,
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

/** DATA resource ceilings, not request, execution or financial permissions.
 * Configured limits must be positive integers no larger than these ceilings. */
export const GOAL_NATIVE_EVIDENCE_LIMITS = Object.freeze({
	maximumRecords: 4096,
	maximumRecordBytes: 128 * 1024 * 1024,
	maximumTotalBytes: 128 * 1024 * 1024,
});
export interface GoalNativeEvidenceStoreOptions {
	/** Initially absent canonical absolute path beneath an existing physical,
	 * current-user-controlled parent. No reopening, recovery or import. */
	readonly root: string;
	/** Retained process-local DATA custody only; NOT an original SDK result,
	 * Goal context, lifetime, grant, approval or proof of authentic origin. */
	readonly owner: object;
	readonly ownerId: string;
	readonly epoch: number;
	readonly maximumRecords: number;
	readonly maximumRecordBytes: number;
	readonly maximumTotalBytes: number;
}
export interface GoalNativeEvidenceView {
	readonly id: string;
	readonly sha256: string;
	readonly bytes: number;
}
declare const evidenceReceipt: unique symbol;
/** Only original in-memory membership authorizes this store's DATA read.
 * The public view, serialized receipts and copies convey no read capability. */
export interface GoalNativeEvidenceReceipt {
	readonly [evidenceReceipt]: true;
	readonly view: Readonly<GoalNativeEvidenceView>;
}
export interface GoalNativeEvidenceStore {
	readonly put: (id: string, text: string) => Promise<GoalNativeEvidenceReceipt>;
	readonly read: (receipt: GoalNativeEvidenceReceipt) => Promise<string>;
	readonly close: () => Promise<void>;
}
type StoredFile = {
	name: string;
	path: string;
	info: BigIntStats;
	bytes: number;
	sha256: string;
};
type Slot = { text: string; promise: Promise<GoalNativeEvidenceReceipt> };
const originals = new WeakMap<object, Map<string, object>>();
const optionKeys = [
	"root",
	"owner",
	"ownerId",
	"epoch",
	"maximumRecords",
	"maximumRecordBytes",
	"maximumTotalBytes",
];
function optionsData(
	input: GoalNativeEvidenceStoreOptions,
): GoalNativeEvidenceStoreOptions {
	if (
		!input ||
		typeof input !== "object" ||
		types.isProxy(input) ||
		![Object.prototype, null].includes(Object.getPrototypeOf(input))
	)
		throw new Error("Goal native evidence plain options required");
	const descriptors: Record<string, PropertyDescriptor> =
		Object.getOwnPropertyDescriptors(input);
	if (
		Reflect.ownKeys(descriptors).length !== optionKeys.length ||
		optionKeys.some(
			(key) =>
				!Object.hasOwn(descriptors, key) ||
				!("value" in descriptors[key]) ||
				!descriptors[key].enumerable,
		)
	)
		throw new Error("Goal native evidence exact data options required");
	// Copy only checked own data fields; never invoke actor getters or coercions.
	return {
		root: descriptors.root.value,
		owner: descriptors.owner.value,
		ownerId: descriptors.ownerId.value,
		epoch: descriptors.epoch.value,
		maximumRecords: descriptors.maximumRecords.value,
		maximumRecordBytes: descriptors.maximumRecordBytes.value,
		maximumTotalBytes: descriptors.maximumTotalBytes.value,
	};
}
function canonicalId(value: unknown): asserts value is string {
	if (
		typeof value !== "string" ||
		value.length > 128 ||
		!/^[a-zA-Z0-9]/.test(value) ||
		/[^a-zA-Z0-9_.:-]/.test(value)
	)
		throw new Error("Goal native evidence canonical ID required");
}
function integer(value: unknown, minimum: number, maximum: number): void {
	if (
		typeof value !== "number" ||
		!Number.isSafeInteger(value) ||
		Object.is(value, -0) ||
		value < minimum ||
		value > maximum
	)
		throw new Error("Goal native evidence integer resource bound required");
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
function directory(
	path: string,
	uid: bigint,
	privateMode: boolean,
): BigIntStats {
	const info = lstatSync(path, { bigint: true });
	if (
		!info.isDirectory() ||
		info.isSymbolicLink() ||
		realpathSync(path) !== path ||
		info.uid !== uid ||
		(privateMode
			? (info.mode & 0o7777n) !== 0o700n
			: (info.mode & 0o700n) !== 0o700n || (info.mode & 0o7022n) !== 0n)
	)
		throw new Error(
			"Goal native evidence physical owner-controlled directory required",
		);
	return info;
}
function exactNames(path: string, expected: readonly string[]): void {
	const actual: string[] = [],
		handle = opendirSync(path);
	try {
		for (;;) {
			const entry = handle.readSync();
			if (!entry) break;
			if (actual.length >= expected.length)
				throw new Error("Goal native evidence unexpected namespace entry");
			actual.push(entry.name);
		}
	} finally {
		handle.closeSync();
	}
	if (JSON.stringify(actual.sort()) !== JSON.stringify([...expected].sort()))
		throw new Error("Goal native evidence namespace census changed");
}
function regular(info: BigIntStats, uid: bigint): void {
	if (
		!info.isFile() ||
		info.nlink !== 1n ||
		info.uid !== uid ||
		(info.mode & 0o7777n) !== 0o600n
	)
		throw new Error(
			"Goal native evidence private single-link regular leaf required",
		);
}
function assertFile(file: StoredFile, uid: bigint): void {
	const info = lstatSync(file.path, { bigint: true });
	regular(info, uid);
	if (
		version(info) !== version(file.info) ||
		realpathSync(file.path) !== file.path
	)
		throw new Error("Goal native evidence leaf identity/version changed");
}
/** Descriptor size/type/version is pinned BEFORE allocation. Read one byte past
 * the pinned payload for EOF, then check descriptor AND physical name again. */
function readFile(file: StoredFile, uid: bigint): string {
	assertFile(file, uid);
	const fd = openSync(
		file.path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const before = fstatSync(fd, { bigint: true });
		regular(before, uid);
		if (
			version(before) !== version(file.info) ||
			before.size !== BigInt(file.bytes) ||
			file.bytes > GOAL_NATIVE_EVIDENCE_LIMITS.maximumRecordBytes
		)
			throw new Error("Goal native evidence descriptor size/version changed");
		const bytes = Buffer.alloc(file.bytes + 1);
		let offset = 0;
		while (offset < bytes.length) {
			const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
			if (!count) break;
			offset += count;
		}
		if (
			offset !== file.bytes ||
			version(fstatSync(fd, { bigint: true })) !== version(before)
		)
			throw new Error("Goal native evidence EOF/descriptor drift");
		assertFile(file, uid);
		const payload = bytes.subarray(0, offset);
		if (createHash("sha256").update(payload).digest("hex") !== file.sha256)
			throw new Error("Goal native evidence hash changed");
		return payload.toString("utf8");
	} finally {
		closeSync(fd);
	}
}

/** Fresh, closed raw UTF-8 DATA store for host metadata, never executable task
 * code or financial/Goal authority. No SDK/auth/config/network inputs are read.
 *
 * Admission reserves identity and cumulative capacity synchronously. Exact puts
 * share the ORIGINAL promise; they do not re-publish or independently validate a
 * previously issued receipt. Invalid input/capacity refusal does not consume a
 * slot. Conflicting IDs and any uncertain I/O permanently fence ALL new writes;
 * admitted capacity is never refunded. Limits count payloads, not the fixed,
 * separately bounded instance metadata. Partial files are preserved, not retried,
 * overwritten, removed or rolled back. Leaves remain 0600 (API-immutable).
 *
 * close() synchronously retires every put (including duplicates), joins only
 * already-admitted store-owned filesystem operations, and reports a fence as a
 * rejection. It is idempotent, NOT an OS wall-clock bound. Original sealed reads
 * remain available after close or write fencing ONLY while the entire original
 * namespace/source is intact. Unpublished partial files fail that census too.
 * Later forensic reads are not retroactively joined by a prior close().
 *
 * Parent identity/mode and physical paths are rechecked; the private root and
 * every sealed leaf have pinned versions. All I/O is synchronous inside owned
 * microtasks: no caller/UI/source promises are queued or awaited. Node has no
 * atomic openat: these checks do NOT provide same-user adversary isolation,
 * protection against all concurrent path races, whole-transaction atomicity,
 * source authenticity or a sandbox. Parent directory versions are checked over
 * each directory fsync, not pinned for life (unrelated siblings may change).
 */
export async function openGoalNativeEvidenceStore(
	input: GoalNativeEvidenceStoreOptions,
): Promise<GoalNativeEvidenceStore> {
	const {
		root,
		owner,
		ownerId,
		epoch,
		maximumRecords,
		maximumRecordBytes,
		maximumTotalBytes,
	} = optionsData(input);
	if (
		process.platform === "win32" ||
		!process.getuid ||
		!constants.O_NOFOLLOW ||
		!constants.O_DIRECTORY ||
		!constants.O_NONBLOCK
	)
		throw new Error("Goal native evidence requires Unix no-follow storage");
	if (
		typeof root !== "string" ||
		!isAbsolute(root) ||
		resolve(root) !== root ||
		root === sep ||
		/[\u0000-\u001f\u007f,]/.test(root)
	)
		throw new Error("Goal native evidence canonical absolute root required");
	if (!owner || typeof owner !== "object" || types.isProxy(owner))
		throw new Error("Goal native evidence original DATA owner required");
	canonicalId(ownerId);
	integer(epoch, 0, Number.MAX_SAFE_INTEGER);
	integer(maximumRecords, 1, GOAL_NATIVE_EVIDENCE_LIMITS.maximumRecords);
	integer(maximumRecordBytes, 1, GOAL_NATIVE_EVIDENCE_LIMITS.maximumRecordBytes);
	integer(maximumTotalBytes, 1, GOAL_NATIVE_EVIDENCE_LIMITS.maximumTotalBytes);
	const uid = BigInt(process.getuid()),
		parent = dirname(root),
		parentInfo = directory(parent, uid, false),
		key = JSON.stringify([ownerId, epoch]),
		registration = Object.freeze({});
	const registered = originals.get(owner) ?? new Map<string, object>();
	if (registered.has(key))
		throw new Error("Goal native evidence original DATA owner cannot reopen");
	registered.set(key, registration); // Permanent even if exclusive creation fails.
	originals.set(owner, registered);
	const files = new Map<string, StoredFile>(),
		slots = new Map<string, Slot>(),
		receipts = new WeakMap<object, StoredFile>(),
		pending = new Set<Promise<unknown>>();
	let source: StoredFile | undefined,
		usedBytes = 0,
		retired = false,
		fenced: Error | undefined,
		closing: Promise<void> | undefined;
	const fence = (cause: unknown): Error => {
		fenced ??= new Error(
			"Goal native evidence UNKNOWN; writes permanently fenced",
			{ cause },
		);
		return fenced;
	};
	// No existing path is changed, cleaned up or adopted, on any failure.
	mkdirSync(root, { mode: 0o700 });
	let rootInfo = directory(root, uid, true);
	const assertOwner = (): void => {
		if (
			BigInt(process.getuid!()) !== uid ||
			originals.get(owner)?.get(key) !== registration
		)
			throw new Error("Goal native evidence original DATA owner binding lost");
		if (identity(directory(parent, uid, false)) !== identity(parentInfo))
			throw new Error("Goal native evidence parent identity changed");
	};
	const assertDirectories = (): void => {
		assertOwner();
		if (version(directory(root, uid, true)) !== version(rootInfo))
			throw new Error("Goal native evidence root identity/version changed");
	};
	const assertNamespace = (extra?: string): void => {
		assertDirectories();
		exactNames(root, [...files.keys(), ...(extra === undefined ? [] : [extra])]);
		for (const file of files.values()) assertFile(file, uid);
		if (source) readFile(source, uid);
		assertDirectories();
	};
	const syncDirectory = (
		path: string,
		expected: BigIntStats,
		privateMode: boolean,
	): void => {
		assertDirectories();
		const before = directory(path, uid, privateMode);
		if (identity(before) !== identity(expected))
			throw new Error("Goal native evidence directory identity changed");
		const fd = openSync(
			path,
			constants.O_RDONLY |
				constants.O_DIRECTORY |
				constants.O_NOFOLLOW |
				constants.O_NONBLOCK,
		);
		try {
			if (version(fstatSync(fd, { bigint: true })) !== version(before))
				throw new Error("Goal native evidence directory descriptor changed");
			fsyncSync(fd); // Unsupported directory durability is an error, never ignored.
			if (
				version(fstatSync(fd, { bigint: true })) !== version(before) ||
				version(directory(path, uid, privateMode)) !== version(before)
			)
				throw new Error("Goal native evidence directory changed during sync");
		} finally {
			closeSync(fd);
		}
		assertDirectories();
	};
	const writeFile = (
		name: string,
		text: string,
		bytes: number,
		sha256: string,
	): StoredFile => {
		assertNamespace();
		const path = join(root, name),
			fd = openSync(
				path,
				constants.O_RDWR |
					constants.O_CREAT |
					constants.O_EXCL |
					constants.O_NOFOLLOW |
					constants.O_NONBLOCK,
				0o600,
			);
		let file: StoredFile;
		try {
			const initial = fstatSync(fd, { bigint: true });
			regular(initial, uid);
			if (initial.size !== 0n)
				throw new Error("Goal native evidence new leaf is not empty");
			assertOwner();
			const createdRoot = directory(root, uid, true);
			if (identity(createdRoot) !== identity(rootInfo))
				throw new Error("Goal native evidence root replaced during creation");
			// Only this owned exclusive creation may advance the root's version.
			rootInfo = createdRoot;
			assertNamespace(name);
			assertFile({ name, path, info: initial, bytes: 0, sha256 }, uid);
			const payload = Buffer.from(text, "utf8"); // All caps were checked before admission.
			for (let offset = 0; offset < payload.length; ) {
				const count = writeSync(
					fd,
					payload,
					offset,
					payload.length - offset,
					offset,
				);
				if (!count) throw new Error("Goal native evidence write made no progress");
				offset += count;
			}
			const written = fstatSync(fd, { bigint: true });
			regular(written, uid);
			if (
				identity(written) !== identity(initial) ||
				written.size !== BigInt(bytes)
			)
				throw new Error("Goal native evidence written identity/size changed");
			fsyncSync(fd);
			if (version(fstatSync(fd, { bigint: true })) !== version(written))
				throw new Error("Goal native evidence leaf changed during sync");
			file = { name, path, info: written, bytes, sha256 };
			assertNamespace(name);
			if (readFile(file, uid) !== text)
				throw new Error("Goal native evidence UTF-8 roundtrip changed");
		} finally {
			closeSync(fd);
		}
		syncDirectory(root, rootInfo, true);
		assertNamespace(name);
		assertFile(file, uid);
		files.set(name, file); // Known only after file AND directory durability.
		return file;
	};
	const sourceText = JSON.stringify({
		schema: "goal-native-evidence-data/v1",
		instanceId: randomBytes(32).toString("hex"),
		ownerId,
		epoch,
		maximumRecords,
		maximumRecordBytes,
		maximumTotalBytes,
	});
	source = writeFile(
		"instance.json",
		sourceText,
		Buffer.byteLength(sourceText),
		createHash("sha256").update(sourceText, "utf8").digest("hex"),
	);
	syncDirectory(parent, parentInfo, false);
	assertNamespace();
	const owned = <T>(action: () => T): Promise<T> => {
		const work = Promise.resolve().then(() => {
			try {
				return action();
			} catch (cause) {
				throw fence(cause);
			}
		});
		pending.add(work);
		void work.then(
			() => pending.delete(work),
			() => pending.delete(work),
		);
		return work;
	};
	const put = (id: string, text: string): Promise<GoalNativeEvidenceReceipt> => {
		try {
			if (retired) throw new Error("Goal native evidence store closed for writes");
			if (fenced) throw fenced;
			canonicalId(id);
			if (typeof text !== "string")
				throw new Error("Goal native evidence primitive UTF-8 string required");
			const existing = slots.get(id);
			if (existing) {
				if (existing.text !== text)
					throw fence(new Error("Goal native evidence same-ID collision"));
				return existing.promise;
			}
			// Length is a cheap lower bound on UTF-8 bytes. No buffer, hash or FS yet.
			if (text.length > maximumRecordBytes)
				throw new Error("Goal native evidence record byte capacity exhausted");
			const bytes = Buffer.byteLength(text, "utf8");
			if (bytes > maximumRecordBytes)
				throw new Error("Goal native evidence record byte capacity exhausted");
			if (slots.size >= maximumRecords)
				throw new Error("Goal native evidence record capacity exhausted");
			if (bytes > maximumTotalBytes - usedBytes)
				throw new Error("Goal native evidence total byte capacity exhausted");
			if (
				/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
					text,
				)
			)
				throw new Error("Goal native evidence well-formed UTF-8 string required");
			const sha256 = createHash("sha256").update(text, "utf8").digest("hex"),
				name = `${createHash("sha256").update(id, "utf8").digest("hex")}.utf8`;
			usedBytes += bytes; // Synchronous reservation before the FIRST yield; never refunded.
			const promise = owned(() => {
				if (fenced) throw fenced;
				const file = writeFile(name, text, bytes, sha256);
				// SAFETY: nominal typing labels only this freshly issued object; the
				// private WeakMap below, NOT the label/view, enforces read membership.
				const receipt = Object.freeze({
					view: Object.freeze({ id, sha256, bytes }),
				}) as GoalNativeEvidenceReceipt;
				receipts.set(receipt, file);
				return receipt;
			});
			slots.set(id, { text, promise });
			return promise;
		} catch (cause) {
			return Promise.reject(cause);
		}
	};
	const read = (receipt: GoalNativeEvidenceReceipt): Promise<string> => {
		if (
			!receipt ||
			typeof receipt !== "object" ||
			types.isProxy(receipt) ||
			!receipts.has(receipt)
		)
			return Promise.reject(
				new Error("Goal native evidence original store receipt required"),
			);
		const file = receipts.get(receipt)!;
		return owned(() => {
			assertNamespace();
			const text = readFile(file, uid);
			assertNamespace();
			return text;
		});
	};
	const close = (): Promise<void> => {
		retired = true;
		closing ??= Promise.allSettled([...pending]).then(() => {
			if (fenced) throw fenced;
		});
		return closing;
	};
	return Object.freeze({ put, read, close });
}
