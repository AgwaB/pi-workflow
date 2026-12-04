import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

// Fixed local build only: no SDK, auth, configuration/environment or task code.
const { openGoalNativeEvidenceStore, GOAL_NATIVE_EVIDENCE_LIMITS } =
	await import(
		pathToFileURL(resolve(".tmp/unit/goal-native-evidence-store.js"))
	);
const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const leaf = (f, id = "record") => join(f.root, `${sha(id)}.utf8`);
const source = (f) => join(f.root, "instance.json");
function fixture(t, patch = {}) {
	mkdirSync(".tmp", { recursive: true });
	const base = realpathSync(
		mkdtempSync(join(resolve(".tmp"), "native-evidence-store-")),
	);
	const parent = join(base, "parent");
	mkdirSync(parent, { mode: 0o700 });
	const options = {
		root: join(parent, "evidence"),
		owner: {},
		ownerId: "data-custodian",
		epoch: 7,
		maximumRecords: 8,
		maximumRecordBytes: 256 * 1024,
		maximumTotalBytes: 512 * 1024,
		...patch,
	};
	// Intentionally retain ALL fresh fixtures, including the first failure. Never
	// remove pre-existing temp roots or evidence; diagnostics identify each one.
	t.diagnostic(`retained DATA fixture: ${base}`);
	return {
		base,
		parent,
		root: options.root,
		options,
		open: () => openGoalNativeEvidenceStore(options),
	};
}
async function withFs(replacements, action) {
	const saved = new Map(
		Object.keys(replacements).map((name) => [name, fs[name]]),
	);
	for (const [name, replacement] of Object.entries(replacements))
		fs[name] = (...args) => replacement(saved.get(name), ...args);
	syncBuiltinESMExports();
	try {
		return await action();
	} finally {
		for (const [name, original] of saved) fs[name] = original;
		syncBuiltinESMExports();
	}
}
async function rejectedWrites(store) {
	await assert.rejects(store.put("later", "inert data"), /UNKNOWN/);
	await assert.rejects(store.close(), /UNKNOWN/);
}

test("whole exact UTF-8, NUL/BOM, finite fractional-looking DATA and >16k text roundtrip", async (t) => {
	const f = fixture(t),
		store = await f.open();
	const texts = [
		"",
		"\uFEFFplain\u0000雪🙂\r\n",
		'{"usage":0.0125,"price":1.75e-8}',
		"literal UTF-8 evidence 雪🙂\n".repeat(2100),
	];
	assert.ok(texts[3].length > 16384);
	for (const [index, text] of texts.entries()) {
		const id = `data:${index}`,
			pending = store.put(id, text);
		assert.equal(store.put(id, text), pending);
		const receipt = await pending;
		assert.ok(Object.isFrozen(receipt));
		assert.ok(Object.isFrozen(receipt.view));
		assert.deepEqual(receipt.view, {
			id,
			sha256: sha(text),
			bytes: Buffer.byteLength(text),
		});
		assert.deepEqual(Object.keys(receipt), ["view"]);
		assert.equal(
			store.put(id, text),
			pending,
			"sealed duplicates keep the original promise",
		);
		assert.equal(await store.read(receipt), text);
		assert.equal(readFileSync(leaf(f, id), "utf8"), text);
		const info = lstatSync(leaf(f, id));
		assert.ok(info.isFile());
		assert.equal(info.nlink, 1);
		assert.equal(info.mode & 0o7777, 0o600);
		assert.equal(info.uid, process.getuid());
	}
	assert.equal(lstatSync(f.root).mode & 0o7777, 0o700);
	assert.equal(lstatSync(source(f)).mode & 0o7777, 0o600);
	const receipt = await store.put("retained", "forensic literal data");
	const closed = store.close();
	assert.equal(store.close(), closed);
	await closed;
	await assert.rejects(store.put("retained", "forensic literal data"), /closed/);
	assert.equal(await store.read(receipt), "forensic literal data");
});

test("exact plain options and positive safe resource ceilings are required before creation", async (t) => {
	for (const name of Object.keys(GOAL_NATIVE_EVIDENCE_LIMITS)) {
		for (const value of [
			undefined,
			0,
			-0,
			-1,
			0.5,
			NaN,
			Infinity,
			"1",
			GOAL_NATIVE_EVIDENCE_LIMITS[name] + 1,
		]) {
			const f = fixture(t, { [name]: value });
			await assert.rejects(f.open(), /integer resource bound/);
			assert.equal(existsSync(f.root), false);
		}
	}
	for (const patch of [
		{ epoch: -0 },
		{ epoch: 0.5 },
		{ epoch: Number.MAX_SAFE_INTEGER + 1 },
		{ ownerId: "../not-canonical" },
		{ ownerId: {} },
		{ owner: null },
		{
			owner: new Proxy(
				{},
				{
					get() {
						throw new Error("must not inspect owner");
					},
				},
			),
		},
	]) {
		const f = fixture(t, patch);
		await assert.rejects(f.open());
		assert.equal(existsSync(f.root), false);
	}
	const f = fixture(t);
	let invoked = false;
	const accessor = { ...f.options };
	Object.defineProperty(accessor, "root", {
		enumerable: true,
		get() {
			invoked = true;
			throw new Error("getter");
		},
	});
	for (const options of [
		accessor,
		{ ...f.options, extra: 1 },
		new Proxy(f.options, {}),
		Object.assign(Object.create({}), f.options),
		{ ...f.options, [Symbol("extra")]: 1 },
	])
		await assert.rejects(openGoalNativeEvidenceStore(options), /options/);
	assert.equal(invoked, false);
	assert.equal(existsSync(f.root), false);
});

test("fresh-only creation, physical parents and failed-open custody cannot be replayed", async (t) => {
	const f = fixture(t);
	mkdirSync(f.root, { mode: 0o700 });
	writeFileSync(join(f.root, "preserve"), "existing DATA", { mode: 0o600 });
	await assert.rejects(f.open(), /EEXIST/);
	await assert.rejects(f.open(), /cannot reopen/);
	await assert.rejects(
		openGoalNativeEvidenceStore({ ...f.options, owner: {} }),
		/EEXIST/,
	);
	assert.equal(readFileSync(join(f.root, "preserve"), "utf8"), "existing DATA");
	const g = fixture(t);
	chmodSync(g.parent, 0o777);
	await assert.rejects(g.open(), /owner-controlled/);
	assert.equal(existsSync(g.root), false);
	const h = fixture(t),
		alias = join(h.base, "alias");
	symlinkSync(h.parent, alias);
	await assert.rejects(
		openGoalNativeEvidenceStore({ ...h.options, root: join(alias, "evidence") }),
		/physical/,
	);
	for (const root of [
		"relative",
		h.root + "/../alias",
		h.root + "/",
		"/",
		h.root + "\u0000",
	])
		await assert.rejects(
			openGoalNativeEvidenceStore({ ...h.options, root }),
			/canonical/,
		);
	const j = fixture(t),
		first = await j.open();
	await first.close();
	await assert.rejects(
		openGoalNativeEvidenceStore({
			...j.options,
			root: join(j.parent, "another"),
		}),
		/cannot reopen/,
	);
	assert.equal(existsSync(join(j.parent, "another")), false);
});

test("invalid IDs, coercions and malformed UTF-16 are inert pre-admission rejections", async (t) => {
	const f = fixture(t),
		store = await f.open();
	let invoked = false;
	const coercion = {
		toString() {
			invoked = true;
			return "record";
		},
	};
	for (const id of [
		"",
		".",
		"..",
		"../x",
		"/x",
		"a/b",
		"a\\b",
		"a\n",
		"雪",
		"x".repeat(129),
		coercion,
	])
		await assert.rejects(store.put(id, "literal"), /canonical ID/);
	for (const text of [
		undefined,
		null,
		1,
		0.125,
		Buffer.from("literal"),
		new String("literal"),
		coercion,
		Promise.resolve("literal"),
	])
		await assert.rejects(store.put("record", text), /primitive UTF-8 string/);
	for (const text of ["\ud800", "\udfff", "x\ud800x", "\udfff\ud800"])
		await assert.rejects(store.put("record", text), /well-formed/);
	assert.equal(invoked, false);
	assert.deepEqual(readdirSync(f.root), ["instance.json"]);
	const receipt = await store.put("record", "ordinary data");
	assert.equal(await store.read(receipt), "ordinary data");
	await store.close();
});

test("synchronous record reservation and exact duplicate promise coalescing", async (t) => {
	const f = fixture(t, { maximumRecords: 1 }),
		store = await f.open();
	const first = store.put("record", "literal");
	assert.equal(store.put("record", "literal"), first);
	const denied = store.put("second", "literal");
	assert.deepEqual(readdirSync(f.root), ["instance.json"], "no first yield yet");
	await assert.rejects(denied, /record capacity/);
	const receipt = await first;
	assert.equal(store.put("record", "literal"), first);
	assert.equal(await store.read(receipt), "literal");
	assert.equal(readdirSync(f.root).length, 2);
	await store.close();
});

test("UTF-8 byte/cumulative caps are enforced before buffers or leaf creation; refusal does not refund or fence", async (t) => {
	const f = fixture(t, { maximumRecordBytes: 6, maximumTotalBytes: 6 }),
		store = await f.open();
	let opens = 0,
		payloadAllocations = 0;
	const originalFrom = Buffer.from;
	Buffer.from = function (value, ...args) {
		if (value === "🙂🙂" || value === "1234567") payloadAllocations++;
		return originalFrom(value, ...args);
	};
	try {
		await withFs(
			{
				openSync(original, ...args) {
					opens++;
					return original(...args);
				},
			},
			async () => {
				await assert.rejects(store.put("too-wide", "🙂🙂"), /record byte capacity/);
				await assert.rejects(
					store.put("too-long", "1234567"),
					/record byte capacity/,
				);
			},
		);
	} finally {
		Buffer.from = originalFrom;
	}
	assert.equal(opens, 0);
	assert.equal(payloadAllocations, 0);
	const first = store.put("one", "雪");
	const second = store.put("two", "abc");
	await assert.rejects(store.put("three", "x"), /total byte capacity/);
	const [a, b] = await Promise.all([first, second]);
	assert.equal(await store.read(a), "雪");
	assert.equal(await store.read(b), "abc");
	await assert.rejects(store.put("three", "x"), /total byte capacity/);
	assert.equal(readdirSync(f.root).length, 3);
	await store.close();
});

for (const phase of ["pending", "sealed"])
	test(`same-ID ${phase} mismatch permanently fences without overwrite/retry`, async (t) => {
		const f = fixture(t),
			store = await f.open(),
			original = store.put("record", "first literal");
		const receipt = phase === "sealed" ? await original : undefined;
		const collision = store.put("record", "different literal");
		await assert.rejects(collision, /UNKNOWN/);
		if (!receipt) await assert.rejects(original, /UNKNOWN/);
		else {
			assert.equal(readFileSync(leaf(f), "utf8"), "first literal");
			assert.equal(
				await store.read(receipt),
				"first literal",
				"intact sealed forensics survive write fencing",
			);
		}
		await assert.rejects(store.put("record", "first literal"), /UNKNOWN/);
		await rejectedWrites(store);
		assert.equal(readdirSync(f.root).length, receipt ? 2 : 1);
	});

test("only original per-store receipt membership works; public DATA/copies/proxies never authorize reads", async (t) => {
	const f = fixture(t),
		g = fixture(t),
		a = await f.open(),
		b = await g.open();
	const receipt = await a.put("record", "literal");
	for (const fake of [
		null,
		{},
		receipt.view,
		{ ...receipt },
		structuredClone(receipt),
		JSON.parse(JSON.stringify(receipt)),
		new Proxy(receipt, {
			get() {
				throw new Error("must not inspect proxy");
			},
		}),
	])
		await assert.rejects(a.read(fake), /original store receipt/);
	await assert.rejects(b.read(receipt), /original store receipt/);
	assert.equal(await a.read(receipt), "literal");
	await Promise.all([a.close(), b.close()]);
	await assert.rejects(
		openGoalNativeEvidenceStore({ ...f.options, owner: {} }),
		/EEXIST/,
	);
});

for (const mutation of [
	"root-swap",
	"parent-swap",
	"root-mode",
	"root-mode-restored",
	"parent-mode",
	"foreign-entry",
	"leaf-symlink",
	"leaf-hardlink",
	"leaf-directory",
	"leaf-mode",
	"leaf-content",
	"leaf-growth",
	"leaf-replacement",
	"source-missing",
	"source-content",
	"source-hardlink",
	"source-symlink",
	"source-mode",
])
	test(`original source custody rejects ${mutation} and fences new writes`, async (t) => {
		const f = fixture(t),
			store = await f.open(),
			receipt = await store.put("record", "literal DATA");
		const path = leaf(f),
			original = readFileSync(path);
		if (mutation === "root-swap") {
			renameSync(f.root, join(f.parent, "preserved-root"));
			mkdirSync(f.root, { mode: 0o700 });
		}
		if (mutation === "parent-swap") {
			renameSync(f.parent, join(f.base, "preserved-parent"));
			mkdirSync(f.parent, { mode: 0o700 });
		}
		if (mutation === "root-mode" || mutation === "root-mode-restored")
			chmodSync(f.root, 0o750);
		if (mutation === "root-mode-restored") chmodSync(f.root, 0o700);
		if (mutation === "parent-mode") chmodSync(f.parent, 0o777);
		if (mutation === "foreign-entry")
			writeFileSync(join(f.root, "unexpected"), "foreign literal", {
				mode: 0o600,
			});
		if (
			mutation === "leaf-symlink" ||
			mutation === "leaf-directory" ||
			mutation === "leaf-replacement"
		) {
			renameSync(path, join(f.parent, "preserved-leaf"));
			if (mutation === "leaf-symlink")
				symlinkSync(join(f.parent, "preserved-leaf"), path);
			if (mutation === "leaf-directory") mkdirSync(path, { mode: 0o700 });
			if (mutation === "leaf-replacement")
				writeFileSync(path, original, { mode: 0o600 });
		}
		if (mutation === "leaf-hardlink") linkSync(path, join(f.parent, "alias"));
		if (mutation === "leaf-mode") chmodSync(path, 0o640);
		if (mutation === "leaf-content") writeFileSync(path, "altered DATA");
		if (mutation === "leaf-growth")
			writeFileSync(path, "x".repeat(f.options.maximumRecordBytes + 1));
		if (mutation === "source-missing" || mutation === "source-symlink") {
			renameSync(source(f), join(f.parent, "preserved-instance"));
			if (mutation === "source-symlink")
				symlinkSync(join(f.parent, "preserved-instance"), source(f));
		}
		if (mutation === "source-content")
			writeFileSync(source(f), "fabricated DATA custody metadata");
		if (mutation === "source-hardlink")
			linkSync(source(f), join(f.parent, "instance-alias"));
		if (mutation === "source-mode") chmodSync(source(f), 0o644);
		await assert.rejects(store.read(receipt), /UNKNOWN/);
		await rejectedWrites(store);
		if (mutation === "foreign-entry")
			assert.equal(
				readFileSync(join(f.root, "unexpected"), "utf8"),
				"foreign literal",
			);
	});

test("descriptor growth is rejected BEFORE target read allocation", async (t) => {
	const f = fixture(t),
		store = await f.open(),
		text = "descriptor-bound literal";
	const receipt = await store.put("record", text),
		ino = lstatSync(leaf(f), { bigint: true }).ino;
	const alloc = Buffer.alloc;
	let targetAllocations = 0;
	Buffer.alloc = function (size, ...args) {
		if (size === Buffer.byteLength(text) + 1) targetAllocations++;
		return alloc(size, ...args);
	};
	try {
		await withFs(
			{
				fstatSync(original, ...args) {
					const info = original(...args);
					if (info.ino === ino)
						return Object.assign(Object.create(Object.getPrototypeOf(info)), info, {
							size: info.size + 1n,
						});
					return info;
				},
			},
			async () => {
				await assert.rejects(store.read(receipt), /UNKNOWN/);
			},
		);
	} finally {
		Buffer.alloc = alloc;
	}
	assert.equal(targetAllocations, 0);
	await rejectedWrites(store);
});

for (const failure of [
	"early-EOF",
	"extra-byte",
	"descriptor-drift",
	"hash-corruption",
])
	test(`descriptor read rejects ${failure} without accepting partial or truncated DATA`, async (t) => {
		const f = fixture(t),
			store = await f.open(),
			text = "fixed literal DATA";
		const receipt = await store.put("record", text),
			ino = lstatSync(leaf(f), { bigint: true }).ino;
		let armed = true;
		await withFs(
			{
				readSync(original, fd, buffer, offset, length, position) {
					if (fs.fstatSync(fd, { bigint: true }).ino !== ino)
						return original(fd, buffer, offset, length, position);
					if (failure === "early-EOF") return 0;
					if (failure === "extra-byte" && offset === Buffer.byteLength(text)) {
						buffer[offset] = 1;
						return 1;
					}
					const count = original(fd, buffer, offset, length, position);
					if (armed && count) {
						armed = false;
						if (failure === "descriptor-drift")
							writeFileSync(leaf(f), "other literal DATA");
						if (failure === "hash-corruption") buffer[offset] ^= 1;
					}
					return count;
				},
			},
			async () => {
				await assert.rejects(store.read(receipt), /UNKNOWN/);
			},
		);
		await rejectedWrites(store);
		if (failure !== "descriptor-drift")
			assert.equal(await store.read(receipt), text);
	});

for (const failure of ["partial-write", "file-fsync", "directory-fsync"])
	test(`${failure} uncertainty preserves unpublished bytes and never retries/refunds/adopts them`, async (t) => {
		const f = fixture(t),
			store = await f.open(),
			text = "inert publication DATA";
		const old = await store.put("sealed", "previous sealed DATA");
		let writes = 0;
		await withFs(
			{
				writeSync(original, fd, buffer, offset, length, position) {
					writes++;
					if (failure === "partial-write") {
						original(fd, buffer, offset, 3, position);
						throw new Error("injected partial DATA write uncertainty");
					}
					return original(fd, buffer, offset, length, position);
				},
				fsyncSync(original, fd) {
					const info = fs.fstatSync(fd);
					if (
						(failure === "file-fsync" && info.isFile()) ||
						(failure === "directory-fsync" && info.isDirectory())
					)
						throw new Error(`injected ${failure} DATA uncertainty`);
					return original(fd);
				},
			},
			async () => {
				await assert.rejects(store.put("record", text), /UNKNOWN/);
			},
		);
		assert.equal(writes, 1);
		assert.equal(
			readFileSync(leaf(f), "utf8"),
			failure === "partial-write" ? text.slice(0, 3) : text,
		);
		assert.equal(readFileSync(leaf(f, "sealed"), "utf8"), "previous sealed DATA");
		await assert.rejects(store.put("record", text), /UNKNOWN/);
		await assert.rejects(
			store.read(old),
			/UNKNOWN/,
			"unsealed partial namespace is not intact forensic custody",
		);
		await rejectedWrites(store);
		await assert.rejects(
			openGoalNativeEvidenceStore({ ...f.options, owner: {} }),
			/EEXIST/,
		);
	});

test("exclusive-create path substitution neither overwrites nor chmods the foreign original", async (t) => {
	const f = fixture(t),
		store = await f.open(),
		foreign = join(f.parent, "foreign");
	writeFileSync(foreign, "foreign literal DATA", { mode: 0o640 });
	await withFs(
		{
			openSync(original, path, ...args) {
				const fd = original(path, ...args);
				if (path === leaf(f)) {
					renameSync(path, join(f.parent, "preserved-new-leaf"));
					linkSync(foreign, path);
				}
				return fd;
			},
		},
		async () => {
			await assert.rejects(store.put("record", "owned literal DATA"), /UNKNOWN/);
		},
	);
	assert.equal(readFileSync(foreign, "utf8"), "foreign literal DATA");
	assert.equal(lstatSync(foreign).mode & 0o7777, 0o640);
	assert.equal(readFileSync(join(f.parent, "preserved-new-leaf"), "utf8"), "");
	await rejectedWrites(store);
});

test("failed fresh initialization preserves its first private source and consumes original DATA custody", async (t) => {
	const f = fixture(t);
	await withFs(
		{
			fsyncSync() {
				throw new Error("injected initial source durability failure");
			},
		},
		async () => {
			await assert.rejects(f.open(), /injected initial source durability failure/);
		},
	);
	assert.equal(existsSync(source(f)), true);
	assert.ok(
		readFileSync(source(f), "utf8").includes("goal-native-evidence-data/v1"),
	);
	await assert.rejects(f.open(), /cannot reopen/);
	await assert.rejects(
		openGoalNativeEvidenceStore({ ...f.options, owner: {} }),
		/EEXIST/,
	);
});

test("close retires synchronously and joins admitted owned work, not caller promises", async (t) => {
	const f = fixture(t),
		store = await f.open();
	let thenRead = false;
	const foreignPromise = Object.defineProperty({}, "then", {
		get() {
			thenRead = true;
			throw new Error("not owned");
		},
	});
	await assert.rejects(store.put("foreign", foreignPromise), /primitive/);
	assert.equal(thenRead, false);
	const pending = store.put("record", "admitted literal DATA"),
		closed = store.close();
	assert.equal(store.close(), closed);
	await assert.rejects(store.put("late", "late literal DATA"), /closed/);
	await closed;
	const receipt = await pending;
	assert.equal(await store.read(receipt), "admitted literal DATA");
	const read = store.read(receipt);
	assert.equal(await read, "admitted literal DATA");
	assert.equal(readdirSync(f.root).length, 2);
});

test("close joins every owned failure rather than accepting partial publication as success", async (t) => {
	const f = fixture(t),
		store = await f.open();
	writeFileSync(join(f.root, "unowned"), "literal outside census", {
		mode: 0o600,
	});
	const work = store.put("record", "literal"),
		closed = store.close();
	const results = await Promise.allSettled([work, closed]);
	assert.deepEqual(
		results.map((result) => result.status),
		["rejected", "rejected"],
	);
	assert.equal(existsSync(leaf(f)), false);
	assert.equal(
		readFileSync(join(f.root, "unowned"), "utf8"),
		"literal outside census",
	);
});
