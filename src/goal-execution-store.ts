import { createHash, randomBytes } from "node:crypto";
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
import {
	arr,
	bool,
	digest,
	goalHash,
	goalJson,
	id,
	nat,
	nullable,
	obj,
	one,
	parse,
	str,
	GOAL_MAX_BYTES,
	GOAL_MAX_EVENTS,
} from "./goal-json.js";
import {
	goalExecutionRequestFingerprint,
	type GoalExecutionRecord,
	type GoalExecutionExclusiveCreate,
	type GoalExecutionOperationCapacity,
} from "./goal-execution-session.js";
import type { GoalExecutionBudgetRecord } from "./goal-execution-budget.js";

export type GoalExecutionStoreFaultPoint =
	| "root-created"
	| "file-created"
	| "file-synced"
	| "directory-synced";
export interface GoalExecutionStoreOptions {
	/** Lifetime bound per namespace, 1..GOAL_MAX_EVENTS. Qualification must
	 * reconcile the whole plan; reaching capacity never permits omitted cells. */
	readonly maximumOperations?: number;
	/** Initially ABSENT canonical absolute root under an existing physical,
	 * current-user-owned parent with owner rwx and no group/other writes. */
	readonly root: string;
	/** Original host identity, retained only in this process. No JSON reopening. */
	readonly owner: object;
	readonly ownerId: string;
	readonly epoch: number;
	/** Exact budget parent ID; session and budget operation IDs have separate slots. */
	readonly parentId: string;
	/** TRUSTED synchronous test seam only; never selected from actor data. */
	readonly faultForTests?: (
		point: GoalExecutionStoreFaultPoint,
		path: string,
	) => void;
}
export interface GoalExecutionStore {
	readonly createSession: GoalExecutionExclusiveCreate<GoalExecutionRecord> & {
		readonly capacity: GoalExecutionOperationCapacity;
	};
	readonly updateSession: (
		record: GoalExecutionRecord,
		expectedRevision: number,
	) => Promise<void>;
	readonly createBudget: GoalExecutionExclusiveCreate<GoalExecutionBudgetRecord> & {
		readonly capacity: GoalExecutionOperationCapacity;
	};
	readonly updateBudget: (
		record: GoalExecutionBudgetRecord,
		expectedRevision: number,
	) => Promise<void>;
}

type Namespace = "sessions" | "budgets";
type ExecutionRecord = GoalExecutionRecord | GoalExecutionBudgetRecord;
type Receipt = { path: string; text: string; info: BigIntStats };
type Slot = {
	tail: Promise<void>;
	directory?: BigIntStats;
	record?: ExecutionRecord;
	binding?: string;
	receipts: Receipt[];
};
const originals = new WeakMap<object, Set<string>>();
const requestCheck = obj({
	operationId: id,
	profileId: id,
	expectedCandidateHash: digest,
	requestFingerprint: digest,
});
const profileCheck = obj({
	id,
	kind: one("offline", "paid"),
	profileHash: digest,
});
const snapshotCheck = obj({
	candidateHash: digest,
	profileHash: digest,
	snapshotHash: digest,
});
const sessionCheck = obj({
	schema: one("goal-execution-session/v1"),
	ownerId: id,
	epoch: nat,
	revision: nat,
	operationId: id,
	requestFingerprint: digest,
	phase: one(
		"requested",
		"capturing",
		"waiting-approval",
		"approved",
		"running",
		"settled",
		"denied",
		"revoked",
		"unknown",
	),
	acknowledged: bool,
	snapshotHash: nullable(digest),
	reason: nullable(str),
	request: requestCheck,
	profile: profileCheck,
	snapshot: nullable(snapshotCheck),
});
function budgetCheck(input: unknown): void {
	// parse() has already eliminated accessors/proxies/non-data before this check.
	const qualified =
		(input as GoalExecutionBudgetRecord | null)?.costQualification !== null;
	const dimensions = [
		"requests",
		"tokens",
		"tools",
		"jobs",
		"concurrency",
		...(qualified ? ["costUnits"] : []),
	];
	const amounts = obj(Object.fromEntries(dimensions.map((key) => [key, nat])));
	const usage = obj(
		Object.fromEntries(
			dimensions.filter((key) => key !== "concurrency").map((key) => [key, nat]),
		),
	);
	obj({
		schema: one("goal-execution-budget/v1"),
		parentId: id,
		scopePath: arr(id, 1, 3),
		operationId: id,
		requestFingerprint: digest,
		allocationFingerprint: digest,
		costQualification: nullable(str),
		revision: nat,
		phase: one(
			"publishing",
			"reserved",
			"starting",
			"running",
			"settling",
			"settled",
			"unknown",
		),
		maximum: amounts,
		actual: nullable(usage),
	})(input);
}
function canonical(path: string): void {
	if (
		typeof path !== "string" ||
		!isAbsolute(path) ||
		resolve(path) !== path ||
		path === sep ||
		/[\u0000-\u001f\u007f,]/.test(path)
	)
		throw new Error("Goal execution store canonical absolute root required");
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
function directory(path: string, uid: bigint, privateMode = true): BigIntStats {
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
			"Goal execution store directory is not physical owner-controlled storage",
		);
	return info;
}
function names(path: string, maximum: number): string[] {
	const result: string[] = [],
		handle = opendirSync(path);
	try {
		for (;;) {
			const entry = handle.readSync();
			if (!entry) break;
			if (result.length >= maximum)
				throw new Error("Goal execution store census limit");
			result.push(entry.name);
		}
	} finally {
		handle.closeSync();
	}
	return result.sort();
}
function exactNames(path: string, expected: readonly string[]): void {
	if (
		JSON.stringify(names(path, expected.length)) !==
		JSON.stringify([...expected].sort())
	)
		throw new Error("Goal execution store namespace census changed");
}
function assertReceipt(receipt: Receipt): void {
	const before = lstatSync(receipt.path, { bigint: true });
	if (
		!before.isFile() ||
		before.nlink !== 1n ||
		version(before) !== version(receipt.info) ||
		realpathSync(receipt.path) !== receipt.path
	)
		throw new Error("Goal execution store receipt identity changed");
	const fd = openSync(
		receipt.path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		if (version(fstatSync(fd, { bigint: true })) !== version(before))
			throw new Error("Goal execution store descriptor changed");
		const expected = Buffer.from(receipt.text),
			bytes = Buffer.alloc(expected.length + 1);
		let offset = 0;
		while (offset < bytes.length) {
			const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
			if (!count) break;
			offset += count;
		}
		if (
			offset !== expected.length ||
			!bytes.subarray(0, offset).equals(expected) ||
			version(fstatSync(fd, { bigint: true })) !== version(before) ||
			version(lstatSync(receipt.path, { bigint: true })) !== version(before)
		)
			throw new Error("Goal execution store receipt bytes/version changed");
	} finally {
		closeSync(fd);
	}
}

/** Durable storage adapter ONLY, not dispatch authority. Returns bound callback
 * methods (safe to pass directly to session/budget constructors). Creation is
 * exclusive; every update creates an immutable revision, never a mutable head.
 * All I/O/CAS uncertainty, including collisions, permanently fences this instance.
 * There is no reader, recovery, retry or serialized-custody API. No AbortSignal or
 * effect-liveness check is used: original-owned UNKNOWN/revocation evidence can
 * still flush after dispatch admission closes. Same-UID/kernel isolation is NOT
 * promised; synchronous no-follow descriptor/name checks detect namespace drift. */
export async function openGoalExecutionStore(
	options: GoalExecutionStoreOptions,
): Promise<GoalExecutionStore> {
	const { root, owner, ownerId, epoch, parentId, faultForTests } = options;
	const maximumOperations = options.maximumOperations ?? GOAL_MAX_EVENTS;
	nat(maximumOperations);
	if (maximumOperations < 1 || maximumOperations > GOAL_MAX_EVENTS)
		throw new Error("Goal execution store invalid maximumOperations");
	if (
		process.platform === "win32" ||
		!constants.O_NOFOLLOW ||
		!constants.O_DIRECTORY ||
		!process.getuid
	)
		throw new Error("Goal execution store requires Unix no-follow storage");
	canonical(root);
	parse(
		{ ownerId, epoch, parentId },
		obj({ ownerId: id, epoch: nat, parentId: id }),
	);
	if (!owner || typeof owner !== "object" || types.isProxy(owner))
		throw new Error("Goal execution store original owner required");
	if (faultForTests !== undefined && typeof faultForTests !== "function")
		throw new Error("Invalid storage test hook");
	const uid = BigInt(process.getuid()),
		parent = dirname(root),
		parentInfo = directory(parent, uid, false);
	const originalKey = goalHash({ ownerId, epoch, parentId });
	const registered = originals.get(owner) ?? new Set<string>();
	if (registered.has(originalKey))
		throw new Error("Goal execution store original instance cannot reopen");
	registered.add(originalKey);
	originals.set(owner, registered);
	const instanceId = randomBytes(32).toString("hex");
	let fenced: unknown;
	const slots = {
		sessions: new Map<string, Slot>(),
		budgets: new Map<string, Slot>(),
	};
	const roots = new Map<string, BigIntStats>();
	const hook = (point: GoalExecutionStoreFaultPoint, path: string): void => {
		const returned: unknown = faultForTests?.(point, path);
		if (returned !== undefined)
			throw new Error("Goal execution store hook must be synchronous void");
	};
	const assertDirectories = (): void => {
		if (identity(directory(parent, uid, false)) !== identity(parentInfo))
			throw new Error("Goal execution store parent directory changed");
		for (const [path, info] of roots)
			if (identity(directory(path, uid)) !== identity(info))
				throw new Error("Goal execution store namespace directory changed");
	};
	const syncDirectory = (path: string, expected: BigIntStats): void => {
		assertDirectories();
		const fd = openSync(
			path,
			constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
		);
		try {
			if (identity(fstatSync(fd, { bigint: true })) !== identity(expected))
				throw new Error("Goal execution store directory descriptor changed");
			fsyncSync(fd); // Unsupported directory durability fails closed; never silently ignored.
		} finally {
			closeSync(fd);
		}
		hook("directory-synced", path);
		assertDirectories();
	};
	const writeReceipt = (path: string, text: string): Receipt => {
		if (Buffer.byteLength(text) > GOAL_MAX_BYTES)
			throw new Error("Goal execution store revision byte limit");
		assertDirectories();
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
				throw new Error("Goal execution store new receipt is not exclusive");
			hook("file-created", path);
			assertDirectories();
			if (version(lstatSync(path, { bigint: true })) !== version(initial))
				throw new Error("Goal execution store new receipt changed");
			const bytes = Buffer.from(text);
			for (let offset = 0; offset < bytes.length; ) {
				const count = writeSync(fd, bytes, offset, bytes.length - offset, offset);
				if (!count) throw new Error("Goal execution store write made no progress");
				offset += count;
			}
			if (fstatSync(fd, { bigint: true }).nlink !== 1n)
				throw new Error("Goal execution store receipt hardlink rejected");
			fchmodSync(fd, 0o400);
			fsyncSync(fd);
			const receipt = { path, text, info: fstatSync(fd, { bigint: true }) };
			hook("file-synced", path);
			assertDirectories();
			assertReceipt(receipt);
			return receipt;
		} finally {
			closeSync(fd);
		}
	};
	// No rollback/unlink/chmod of pre-existing paths, even on partial failure.
	mkdirSync(root, { mode: 0o700 });
	roots.set(root, directory(root, uid));
	hook("root-created", root);
	assertDirectories();
	for (const namespace of ["sessions", "budgets"] as const) {
		const path = join(root, namespace);
		mkdirSync(path, { mode: 0o700 });
		roots.set(path, directory(path, uid));
		syncDirectory(path, roots.get(path)!);
	}
	const instance = writeReceipt(
		join(root, "instance.json"),
		goalJson({
			schema: "goal-execution-store/v1",
			instanceId,
			ownerId,
			epoch,
			parentId,
		}),
	);
	syncDirectory(root, roots.get(root)!);
	syncDirectory(parent, parentInfo);
	const assertStore = (): void => {
		if (fenced !== undefined)
			throw new Error("Goal execution store UNKNOWN; mutation fenced", {
				cause: fenced,
			});
		// Retain the original owner object with the live adapter, not just its ID.
		if (!originals.get(owner)?.has(originalKey))
			throw new Error("Goal execution store original owner binding lost");
		assertDirectories();
		exactNames(root, ["instance.json", "sessions", "budgets"]);
		assertReceipt(instance);
		for (const namespace of ["sessions", "budgets"] as const) {
			const observed = new Set(names(join(root, namespace), GOAL_MAX_EVENTS));
			if (
				[...observed].some((key) => !slots[namespace].has(key)) ||
				[...slots[namespace]].some(
					([key, slot]) => slot.directory && !observed.has(key),
				)
			)
				throw new Error("Goal execution store operation namespace census changed");
		}
	};
	const checked = (namespace: Namespace, input: unknown): ExecutionRecord => {
		const record = parse<ExecutionRecord>(
			input,
			namespace === "sessions" ? sessionCheck : budgetCheck,
		);
		if (record.revision >= GOAL_MAX_EVENTS)
			throw new Error("Goal execution store revision bound");
		if (record.schema === "goal-execution-session/v1") {
			if (
				record.ownerId !== ownerId ||
				record.epoch !== epoch ||
				record.operationId !== record.request.operationId ||
				record.requestFingerprint !== record.request.requestFingerprint ||
				goalExecutionRequestFingerprint({
					operationId: record.operationId,
					profileId: record.request.profileId,
					expectedCandidateHash: record.request.expectedCandidateHash,
				}) !== record.requestFingerprint ||
				record.profile.id !== record.request.profileId ||
				record.snapshotHash !== (record.snapshot?.snapshotHash ?? null) ||
				(record.snapshot !== null &&
					(record.snapshot.candidateHash !== record.request.expectedCandidateHash ||
						record.snapshot.profileHash !== record.profile.profileHash)) ||
				(["waiting-approval", "approved", "running", "settled"].includes(
					record.phase,
				) &&
					record.snapshot === null)
			)
				throw new Error(
					"Goal execution store session owner/operation/snapshot mismatch",
				);
		} else {
			const request = {
				operationId: record.operationId,
				requestFingerprint: record.requestFingerprint,
				maximum: record.maximum,
			};
			if (
				record.parentId !== parentId ||
				record.scopePath[0] !== parentId ||
				record.maximum.requests < 1 ||
				record.maximum.concurrency < 1 ||
				record.allocationFingerprint !==
					goalHash({
						scopePath: record.scopePath,
						request,
						qualification: record.costQualification,
					}) ||
				(record.phase === "settled" && record.actual === null) ||
				(record.actual !== null &&
					Object.entries(record.actual).some(
						([key, value]) =>
							value > record.maximum[key as keyof typeof record.maximum]!,
					))
			)
				throw new Error("Goal execution store budget owner/allocation mismatch");
		}
		return record;
	};
	const binding = (record: ExecutionRecord): string =>
		goalJson(
			record.schema === "goal-execution-session/v1"
				? { request: record.request, profile: record.profile }
				: {
						parentId: record.parentId,
						scopePath: record.scopePath,
						requestFingerprint: record.requestFingerprint,
						allocationFingerprint: record.allocationFingerprint,
						maximum: record.maximum,
						costQualification: record.costQualification,
					},
		);
	const assertSlot = (path: string, slot: Slot): void => {
		if (
			!slot.directory ||
			identity(directory(path, uid)) !== identity(slot.directory)
		)
			throw new Error("Goal execution store slot directory changed");
		exactNames(
			path,
			slot.receipts.map((receipt) => receipt.path.slice(path.length + 1)),
		);
		for (const receipt of slot.receipts) assertReceipt(receipt);
	};
	const enqueue = <T>(slot: Slot, action: () => T): Promise<T> => {
		const work = slot.tail.then(() => {
			try {
				assertStore();
				return action();
			} catch (cause) {
				fenced ??= cause;
				throw new Error("Goal execution store UNKNOWN; mutation fenced", { cause });
			}
		});
		slot.tail = work.then(
			() => undefined,
			() => undefined,
		);
		return work;
	};
	const publish = (
		namespace: Namespace,
		path: string,
		slot: Slot,
		record: ExecutionRecord,
	): void => {
		assertSlot(path, slot);
		const text = goalJson({
			schema: "goal-execution-store-revision/v1",
			instanceId,
			ownerId,
			epoch,
			parentId,
			namespace,
			operationId: record.operationId,
			revision: record.revision,
			previousHash: slot.receipts.length
				? createHash("sha256").update(slot.receipts.at(-1)!.text).digest("hex")
				: null,
			record,
		});
		const receipt = writeReceipt(
			join(path, `${String(record.revision).padStart(10, "0")}.json`),
			text,
		);
		slot.receipts.push(receipt);
		syncDirectory(path, slot.directory!);
		assertStore();
		assertSlot(path, slot);
		slot.record = record;
		slot.binding = binding(record);
	};
	const create = (
		namespace: Namespace,
		input: ExecutionRecord,
	): Promise<"created" | "collision"> => {
		const record = checked(namespace, input); // Snapshot caller data before queuing/awaiting.
		if (
			record.revision !== 0 ||
			(record.schema === "goal-execution-session/v1"
				? record.phase !== "requested" ||
					record.acknowledged ||
					record.snapshot !== null ||
					record.reason !== null
				: record.phase !== "publishing" || record.actual !== null)
		)
			throw new Error("Goal execution store invalid initial revision");
		const key = goalHash({ operationId: record.operationId });
		const existing = slots[namespace].get(key);
		if (!existing && slots[namespace].size >= maximumOperations)
			throw new Error("Goal execution store operation capacity exhausted");
		const slot = existing ?? { tail: Promise.resolve(), receipts: [] };
		slots[namespace].set(key, slot);
		return enqueue(slot, () => {
			if (existing) {
				fenced = new Error("Goal execution store exclusive collision");
				return "collision";
			}
			const path = join(root, namespace, key);
			try {
				mkdirSync(path, { mode: 0o700 });
			} catch (cause) {
				if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
				fenced = cause;
				return "collision";
			}
			slot.directory = directory(path, uid);
			roots.set(path, slot.directory);
			publish(namespace, path, slot, record);
			syncDirectory(join(root, namespace), roots.get(join(root, namespace))!);
			assertStore();
			assertSlot(path, slot);
			return "created";
		});
	};
	const update = (
		namespace: Namespace,
		input: ExecutionRecord,
		expectedRevision: number,
	): Promise<void> => {
		const record = checked(namespace, input);
		parse<number>(expectedRevision, nat);
		const key = goalHash({ operationId: record.operationId }),
			slot = slots[namespace].get(key);
		if (!slot)
			return Promise.reject(
				new Error("Goal execution store record not originally owned"),
			);
		return enqueue(slot, () => {
			if (
				!slot.record ||
				slot.record.revision !== expectedRevision ||
				record.revision !== expectedRevision + 1 ||
				slot.binding !== binding(record)
			)
				throw new Error("Goal execution store revision CAS/identity conflict");
			if (
				record.schema === "goal-execution-session/v1" &&
				slot.record.schema === record.schema &&
				((slot.record.acknowledged && !record.acknowledged) ||
					(slot.record.snapshot !== null &&
						goalJson(slot.record.snapshot) !== goalJson(record.snapshot)))
			)
				throw new Error("Goal execution store committed snapshot/ACK changed");
			publish(namespace, join(root, namespace, key), slot, record);
		});
	};
	const capacity = (namespace: Namespace): GoalExecutionOperationCapacity => Object.freeze({
		maximumOperations,
		get admittedOperations() { return slots[namespace].size; },
	});
	const createPort = (namespace: Namespace) => {
		const observation = capacity(namespace);
		let bound = false;
		const unavailable = () => new Error("Goal execution store namespace already bound; operation capacity belongs to original coordinator");
		return Object.freeze(Object.assign((record: ExecutionRecord) => {
			if (bound) return Promise.reject(unavailable());
			return create(namespace, record);
		}, {
			capacity: observation,
			bindOriginal(originalOwner: object) {
				assertStore();
				if (originalOwner !== owner) throw new Error("Goal execution store original owner required");
				if (bound) throw unavailable();
				if (slots[namespace].size !== 0)
					throw new Error("Goal execution store coordinator requires an initially empty namespace");
				bound = true;
				// Only this original coordinator receives the private create port.
				// Raw-port refusal neither allocates a slot nor fences its siblings.
				return Object.freeze(Object.assign((record: ExecutionRecord) => create(namespace, record), {
					capacity: observation,
				}));
			},
		}));
	};
	assertStore();
	return Object.freeze({
		createSession: createPort("sessions"),
		updateSession: (record: GoalExecutionRecord, expected: number) =>
			update("sessions", record, expected),
		createBudget: createPort("budgets"),
		updateBudget: (record: GoalExecutionBudgetRecord, expected: number) =>
			update("budgets", record, expected),
	});
}
