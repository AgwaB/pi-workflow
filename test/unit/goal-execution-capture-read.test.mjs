// GENERIC inert capture fixtures only; never original Goal admission or approval.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	truncateSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const build = resolve(
	process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit",
);
const {
	captureGoalExecutionInputs,
	readGoalExecutionCapturedFile,
	goalExecutionCapturedSnapshot,
	goalExecutionDockerInputs,
	assertGoalExecutionCaptureCurrent,
} = await import(pathToFileURL(join(build, "goal-execution-capture.js")));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const MAX_CAPTURE_BYTES = 512 * 1024 * 1024;

function removeFixture(path) {
	if (!existsSync(path)) return;
	function writable(directory) {
		const info = lstatSync(directory);
		if (!info.isDirectory() || info.isSymbolicLink()) return;
		chmodSync(directory, 0o700);
		for (const name of readdirSync(directory)) writable(join(directory, name));
	}
	writable(path);
	rmSync(path, { recursive: true, force: true });
}
function fixture(t, runner = Buffer.from("# inert original bytes\n")) {
	mkdirSync(".tmp", { recursive: true });
	const parent = realpathSync(
		mkdtempSync(join(resolve(".tmp"), "capture-read-")),
	);
	t.after(() => removeFixture(parent));
	const owner = {};
	let checks = 0,
		check = () => {};
	const options = {
		root: join(parent, "inputs"),
		owner,
		ownerId: "generic-host",
		epoch: 1,
		operationId: "inert-read",
		expectedCandidateHash: "a".repeat(64),
		profileHash: "b".repeat(64),
		writePaths: ["runner.py"],
		readPaths: ["ref/data.txt"],
		maxBytes: 4096,
		files: [
			{ path: "runner.py", bytes: runner, mode: 0o750 },
			{
				path: "ref/data.txt",
				bytes: Buffer.from("inert reference\n"),
				mode: 0o640,
			},
		],
		assertSourceCurrent(actualOwner, actualEpoch) {
			assert.equal(actualOwner, owner);
			assert.equal(actualEpoch, 1);
			return check(++checks);
		},
	};
	return {
		parent,
		root: options.root,
		options,
		capture: () => captureGoalExecutionInputs(options),
		source(fn) {
			check = fn;
		},
		get checks() {
			return checks;
		},
	};
}
function deferred() {
	let resolve;
	const promise = new Promise((yes) => {
		resolve = yes;
	});
	return { promise, resolve };
}

// No actor option/JSON/path can create the private capture membership required below.
test("reads exact captured W and R bytes, matching the original manifest and not caller buffers", async (t) => {
	const f = fixture(t),
		expected = Buffer.from(f.options.files[0].bytes),
		handle = await f.capture(),
		before = f.checks;
	f.options.files[0].bytes.fill(0); // The generic constructor already owns its copy.
	const runner = await readGoalExecutionCapturedFile(
			handle,
			"runner.py",
			expected.length,
		),
		ref = await readGoalExecutionCapturedFile(handle, "ref/data.txt", 4096);
	assert.equal(Object.getPrototypeOf(runner), Uint8Array.prototype);
	assert.deepEqual(Buffer.from(runner), expected);
	assert.equal(Buffer.from(ref).toString("utf8"), "inert reference\n");
	assert.ok(f.checks >= before + 4); // Source checks both before AND after each read.
	const manifest = goalExecutionDockerInputs(handle).manifest.files;
	for (const [path, bytes] of [
		["runner.py", runner],
		["ref/data.txt", ref],
	]) {
		const file = manifest.find((entry) => entry.path === path);
		assert.equal(bytes.byteLength, file.bytes);
		assert.equal(sha256(bytes), file.sha256);
	}
	const snapshot = goalExecutionCapturedSnapshot(handle);
	runner.fill(255);
	const again = await readGoalExecutionCapturedFile(
		handle,
		"runner.py",
		MAX_CAPTURE_BYTES,
	);
	assert.deepEqual(Buffer.from(again), expected);
	assert.notEqual(again.buffer, runner.buffer);
	assert.notEqual(again.buffer, f.options.files[0].bytes.buffer);
	assert.equal(goalExecutionCapturedSnapshot(handle), snapshot);
	await assertGoalExecutionCaptureCurrent(handle);
});

test("empty captured files still require a positive explicit cap and exact EOF", async (t) => {
	const f = fixture(t, Buffer.alloc(0)),
		handle = await f.capture();
	assert.equal(
		(await readGoalExecutionCapturedFile(handle, "runner.py", 1)).length,
		0,
	);
	await assert.rejects(
		() => readGoalExecutionCapturedFile(handle, "runner.py", 0),
		/byte ceiling/,
	);
	await assertGoalExecutionCaptureCurrent(handle);
});

test("unknown/copied/proxy handles fail membership FIRST with zero caller getter or coercion effects", async (t) => {
	const f = fixture(t),
		handle = await f.capture(),
		before = f.checks;
	let effects = 0;
	const trap = () => {
		effects++;
		throw Error("must not be invoked");
	};
	const hostile = new Proxy(
		{},
		{
			get: trap,
			ownKeys: trap,
			getPrototypeOf: trap,
			getOwnPropertyDescriptor: trap,
		},
	);
	const revoked = Proxy.revocable({}, {});
	revoked.revoke();
	for (const fake of [
		{},
		structuredClone(handle),
		JSON.parse(JSON.stringify(handle)),
		Object.create(handle),
		goalExecutionCapturedSnapshot(handle),
		goalExecutionDockerInputs(handle),
		new Proxy(handle, { get: trap, ownKeys: trap, getPrototypeOf: trap }),
		revoked.proxy,
		"a".repeat(64),
		null,
		undefined,
		1,
		Symbol("not-custody"),
	]) {
		await assert.rejects(
			() => readGoalExecutionCapturedFile(fake, hostile, hostile),
			/unknown\/forged/,
		);
	}
	assert.equal(effects, 0);
	assert.equal(f.checks, before);
	await assertGoalExecutionCaptureCurrent(handle);
});

test("invalid caller paths and caps reject without source effects and do not fence a good capture", async (t) => {
	const f = fixture(t),
		handle = await f.capture(),
		before = f.checks;
	writeFileSync(join(f.parent, "outside.py"), "not admitted\n");
	let effects = 0;
	const hostile = {
		get path() {
			effects++;
			throw Error("getter");
		},
		toString() {
			effects++;
			throw Error("coercion");
		},
		valueOf() {
			effects++;
			throw Error("coercion");
		},
	};
	for (const path of [
		undefined,
		null,
		1,
		Symbol("path"),
		hostile,
		new String("runner.py"),
		new Proxy(
			{},
			{
				get() {
					effects++;
					throw Error("proxy");
				},
			},
		),
		"outside.py",
		"../outside.py",
		join(f.parent, "outside.py"),
		"RUNNER.py",
		"runner.py/",
		"./runner.py",
		"ref",
		"ref//data.txt",
		"ref/../runner.py",
		"runner.py\0",
		".gjc/runner.py",
	])
		await assert.rejects(() => readGoalExecutionCapturedFile(handle, path, 4096));
	for (const cap of [
		undefined,
		null,
		"4096",
		0,
		-0,
		-1,
		0.5,
		NaN,
		Infinity,
		-Infinity,
		Number.MAX_SAFE_INTEGER + 1,
		MAX_CAPTURE_BYTES + 1,
		hostile,
		new Number(4096),
	])
		await assert.rejects(
			() => readGoalExecutionCapturedFile(handle, "runner.py", cap),
			/byte ceiling/,
		);
	await assert.rejects(
		() => readGoalExecutionCapturedFile(handle, "runner.py", 1),
		/exceeds caller/,
	);
	assert.equal(effects, 0);
	assert.equal(f.checks, before);
	assert.equal(
		(await readGoalExecutionCapturedFile(handle, "runner.py", 4096)).length,
		f.options.files[0].bytes.length,
	);
});

for (const [label, mutate] of [
	[
		"same-size bytes changed",
		(f) => {
			const path = join(f.root, "runner.py");
			chmodSync(path, 0o600);
			writeFileSync(path, Buffer.alloc(f.options.files[0].bytes.length, 120));
			chmodSync(path, 0o555);
		},
	],
	[
		"appended bytes beyond exact EOF",
		(f) => {
			const path = join(f.root, "runner.py");
			chmodSync(path, 0o600);
			appendFileSync(path, "EXTRA");
			chmodSync(path, 0o555);
		},
	],
	[
		"shortened bytes before committed EOF",
		(f) => {
			const path = join(f.root, "runner.py");
			chmodSync(path, 0o600);
			truncateSync(path, 1);
			chmodSync(path, 0o555);
		},
	],
	["mode changed", (f) => chmodSync(join(f.root, "runner.py"), 0o400)],
	[
		"hard link alias",
		(f) => linkSync(join(f.root, "runner.py"), join(f.parent, "alias.py")),
	],
	[
		"symlink substitution",
		(f) => {
			const outside = join(f.parent, "outside.py");
			writeFileSync(outside, f.options.files[0].bytes);
			chmodSync(f.root, 0o700);
			unlinkSync(join(f.root, "runner.py"));
			symlinkSync(outside, join(f.root, "runner.py"));
			chmodSync(f.root, 0o555);
		},
	],
	[
		"new same-content inode",
		(f) => {
			chmodSync(f.root, 0o700);
			unlinkSync(join(f.root, "runner.py"));
			writeFileSync(join(f.root, "runner.py"), f.options.files[0].bytes, {
				mode: 0o555,
			});
			chmodSync(f.root, 0o555);
		},
	],
	[
		"missing file",
		(f) => {
			chmodSync(f.root, 0o700);
			unlinkSync(join(f.root, "runner.py"));
			chmodSync(f.root, 0o555);
		},
	],
	[
		"nonselected captured file changed",
		(f) => chmodSync(join(f.root, "ref/data.txt"), 0o600),
	],
	["captured directory changed", (f) => chmodSync(join(f.root, "ref"), 0o700)],
	["parent mode changed", (f) => chmodSync(f.parent, 0o755)],
	[
		"extra namespace member",
		(f) => {
			chmodSync(f.root, 0o700);
			writeFileSync(join(f.root, "extra.py"), "inert");
			chmodSync(f.root, 0o555);
		},
	],
]) {
	test(`whole original capture is permanently fenced on ${label}`, async (t) => {
		const f = fixture(t),
			handle = await f.capture();
		mutate(f);
		await assert.rejects(
			() => readGoalExecutionCapturedFile(handle, "runner.py", 4096),
			/UNKNOWN/,
		);
		assert.throws(() => goalExecutionDockerInputs(handle), /fenced/);
		const before = f.checks;
		await assert.rejects(
			() => readGoalExecutionCapturedFile(handle, "ref/data.txt", 4096),
			/fenced/,
		);
		await assert.rejects(
			() => assertGoalExecutionCaptureCurrent(handle),
			/fenced/,
		);
		assert.equal(f.checks, before);
	});
}

test("trusted source retirement permanently fences capture even if a later assertion would pass", async (t) => {
	const f = fixture(t),
		handle = await f.capture();
	f.source(() => {
		throw Error("generic source retired");
	});
	await assert.rejects(
		() => readGoalExecutionCapturedFile(handle, "runner.py", 4096),
		/UNKNOWN/,
	);
	f.source(() => {});
	const before = f.checks;
	await assert.rejects(
		() => readGoalExecutionCapturedFile(handle, "runner.py", 4096),
		/fenced/,
	);
	assert.equal(f.checks, before);
});

test("nonvoid source assertion is a custody failure, not new data authority", async (t) => {
	const f = fixture(t),
		handle = await f.capture();
	f.source(() => ({ current: true }));
	await assert.rejects(
		() => readGoalExecutionCapturedFile(handle, "runner.py", 4096),
		/UNKNOWN/,
	);
	assert.throws(() => goalExecutionCapturedSnapshot(handle), /fenced/);
});

test("source and full namespace are checked AFTER descriptor read; no already-read bytes escape", async (t) => {
	const f = fixture(t),
		handle = await f.capture(),
		before = f.checks;
	f.source((count) => {
		if (count === before + 2) chmodSync(join(f.root, "ref/data.txt"), 0o600);
	});
	await assert.rejects(
		() => readGoalExecutionCapturedFile(handle, "runner.py", 4096),
		/UNKNOWN/,
	);
	assert.equal(f.checks, before + 2);
	assert.throws(() => goalExecutionCapturedSnapshot(handle), /fenced/);
});

test("post-read source retirement cannot be bypassed by otherwise valid original bytes", async (t) => {
	const f = fixture(t),
		handle = await f.capture(),
		before = f.checks;
	f.source((count) => {
		if (count === before + 2) throw Error("retired during read");
	});
	await assert.rejects(
		() => readGoalExecutionCapturedFile(handle, "runner.py", 4096),
		/UNKNOWN/,
	);
	assert.throws(() => goalExecutionDockerInputs(handle), /fenced/);
});

test("namespace changed across awaited source check is rejected", async (t) => {
	const f = fixture(t),
		handle = await f.capture(),
		gate = deferred();
	f.source(() => gate.promise);
	const pending = readGoalExecutionCapturedFile(handle, "runner.py", 4096);
	chmodSync(join(f.root, "runner.py"), 0o600);
	gate.resolve();
	await assert.rejects(() => pending, /UNKNOWN/);
	assert.throws(() => goalExecutionCapturedSnapshot(handle), /fenced/);
});

test("an overlapping operation's permanent fence cannot be cleared by a waiting good source check", async (t) => {
	const f = fixture(t),
		handle = await f.capture(),
		gate = deferred(),
		before = f.checks;
	f.source((count) => {
		if (count === before + 1) return gate.promise;
		throw Error("overlapping source retired");
	});
	const pending = readGoalExecutionCapturedFile(handle, "runner.py", 4096);
	await assert.rejects(
		() => readGoalExecutionCapturedFile(handle, "runner.py", 4096),
		/UNKNOWN/,
	);
	gate.resolve();
	await assert.rejects(() => pending, /UNKNOWN/);
	assert.throws(() => goalExecutionCapturedSnapshot(handle), /fenced/);
});

test("owned bytes are evidence only, never recoverable capture or original Goal authority", async (t) => {
	const f = fixture(t),
		handle = await f.capture(),
		bytes = await readGoalExecutionCapturedFile(handle, "runner.py", 4096);
	for (const fake of [
		bytes,
		bytes.buffer,
		{ bytes },
		{ handle },
		{ approved: true },
	]) {
		assert.throws(() => goalExecutionCapturedSnapshot(fake), /unknown\/forged/);
		await assert.rejects(
			() => readGoalExecutionCapturedFile(fake, "runner.py", 4096),
			/unknown\/forged/,
		);
	}
});
