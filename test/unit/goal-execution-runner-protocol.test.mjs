// Explicit synthetic ABI DATA + GENERIC captures only. No original Goal, SDK,
// credentials, scientific defaults, approval, scorer execution or paid admission.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const build = resolve(
	process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit",
);
const load = (name) => import(pathToFileURL(join(build, `${name}.js`)));
const {
	parseGoalNativeRunnerProtocol,
	parseGoalNativeRunnerProtocolHeader,
	loadGoalExecutionRunnerProtocol,
} = await load("goal-execution-runner-protocol");
const {
	captureGoalExecutionInputs,
	readGoalExecutionCapturedFile,
	goalExecutionCapturedSnapshot,
	goalExecutionDockerInputs,
	assertGoalExecutionCaptureCurrent,
} = await load("goal-execution-capture");
const { GOAL_MAX_BYTES, GOAL_MAX_EVENTS, goalHash, goalJson } =
	await load("goal-json");
const PREFIX = "# goal-native-runner-protocol-v1 ";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function protocolFixture(format = "unscored") {
	return {
		schema: "goal-native-runner-protocol-v1",
		execution: "async-submit-poll",
		concurrency: 1,
		limits: {
			contextBytes: 1,
			contextChunks: 1,
			contextChunkBytes: 2048,
			pendingRequests: 1,
			resultPageBytes: 2048,
		},
		accounting: {
			requests: "submit-no-refund",
			tools: "before-execution-no-refund",
			tokens: "input-output-cache-separate",
			reasoning: "subset-of-output",
			cacheWrite1h: "subset-of-cacheWrite",
			missingUsage: "stop-unknown",
			overrun: "stop-record-no-refund",
			invoiceProof: false,
		},
		clocks: {
			job: "host-job-preparation",
			trial: "host-trial-admission",
			agent: "host-agent-admission",
			model: "min-original-job-trial-agent-sdk",
			control: "original-bridge-wall-operation",
		},
		failure: {
			unknown: "stop-without-retry",
			replay: "forbidden",
			format,
			infrastructure: "stop-unscored",
			unsupported: "not-executed-unscored",
		},
		scoring: {
			scorerPath: "scoring.py",
			outputSchema: "goal-native-score-data-v1",
		},
		final: {
			schema: "goal-native-campaign-results-v1",
			coverage: "all-declared-trials-and-agents",
			dataCodec: "goal-native-evidence-data-v1",
		},
	};
}
const header = (protocol = protocolFixture()) => PREFIX + goalJson(protocol);
function recordPaths(value, path = []) {
	return [
		path,
		...Object.entries(value).flatMap(([key, child]) =>
			child && typeof child === "object" ? recordPaths(child, [...path, key]) : [],
		),
	];
}
const at = (value, path) => path.reduce((record, key) => record[key], value);
function assertFrozen(value) {
	if (value && typeof value === "object") {
		assert.ok(Object.isFrozen(value));
		Object.values(value).forEach(assertFrozen);
	}
}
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
function captureFixture(t, options = {}) {
	mkdirSync(".tmp", { recursive: true });
	const parent = realpathSync(
			mkdtempSync(join(resolve(".tmp"), "runner-protocol-")),
		),
		protocol = options.protocol ?? protocolFixture(),
		runnerPath = options.runnerPath ?? "runner.py",
		runner =
			options.runner ??
			Buffer.from(
				header(protocol) + "\nraise RuntimeError('inert: must not execute')\n",
			),
		scorer =
			options.scorer ??
			Buffer.from("raise RuntimeError('inert scorer: must not execute')\n"),
		owner = {};
	t.after(() => removeFixture(parent));
	let checks = 0,
		check = () => {};
	const captureOptions = {
		root: join(parent, "inputs"),
		owner,
		ownerId: "generic-host",
		epoch: 3,
		operationId: "generic-operation",
		expectedCandidateHash: "a".repeat(64),
		profileHash: "b".repeat(64),
		writePaths: [runnerPath],
		readPaths: ["scoring.py", "ref/data.txt"],
		maxBytes: 256 * 1024,
		files: [
			{ path: runnerPath, bytes: runner, mode: 0o750 },
			{ path: "scoring.py", bytes: scorer, mode: 0o640 },
			{
				path: "ref/data.txt",
				bytes: Buffer.from("inert reference\n"),
				mode: 0o600,
			},
		],
		assertSourceCurrent(actualOwner, actualEpoch) {
			assert.equal(actualOwner, owner);
			assert.equal(actualEpoch, 3);
			return check(++checks);
		},
	};
	return {
		parent,
		root: captureOptions.root,
		protocol,
		runnerPath,
		runner,
		scorer,
		capture: () => captureGoalExecutionInputs(captureOptions),
		source(fn) {
			check = fn;
		},
		get checks() {
			return checks;
		},
	};
}

test("strict required ABI owns and deeply freezes integer DATA without mutating its caller", () => {
	for (const format of ["zero", "unscored"]) {
		const input = protocolFixture(format),
			original = structuredClone(input),
			value = parseGoalNativeRunnerProtocol(input),
			hash = goalHash(value);
		assert.deepEqual(value, original);
		assertFrozen(value);
		assert.equal(Object.isFrozen(input), false);
		input.failure.format = "not-a-policy";
		input.scoring.scorerPath = "changed.py";
		input.limits.contextBytes = 2;
		assert.equal(value.failure.format, format);
		assert.equal(value.scoring.scorerPath, "scoring.py");
		assert.equal(value.limits.contextBytes, 1);
		assert.equal(goalHash(value), hash);
		assert.deepEqual(parseGoalNativeRunnerProtocol(goalJson(original)), value);
	}
	const zero = parseGoalNativeRunnerProtocol(protocolFixture("zero")),
		unscored = parseGoalNativeRunnerProtocol(protocolFixture("unscored"));
	assert.notEqual(goalHash(zero), goalHash(unscored));
	assert.deepEqual(
		parseGoalNativeRunnerProtocol(
			Object.assign(Object.create(null), protocolFixture()),
		),
		unscored,
	);
});

test("every top/nested key is REQUIRED and every extra/authority field is refused", () => {
	for (const path of recordPaths(protocolFixture())) {
		for (const key of Object.keys(at(protocolFixture(), path))) {
			const input = protocolFixture();
			delete at(input, path)[key];
			assert.throws(
				() => parseGoalNativeRunnerProtocol(input),
				undefined,
				`missing ${[...path, key].join(".")}`,
			);
		}
		const input = protocolFixture();
		at(input, path).approved = true;
		assert.throws(() => parseGoalNativeRunnerProtocol(input));
	}
	for (const format of [undefined, null, "", "default", "failure", 0, false]) {
		const input = protocolFixture();
		input.failure.format = format;
		assert.throws(() => parseGoalNativeRunnerProtocol(input));
	}
	for (const key of [
		"owner",
		"grant",
		"origin",
		"goal",
		"credential",
		"model",
		"effort",
		"sdkOptions",
		"W",
		"R",
		"invoiceProof",
	]) {
		const input = protocolFixture();
		input[key] = "untrusted DATA";
		assert.throws(() => parseGoalNativeRunnerProtocol(input));
	}
});

test("all technical literals are exact rather than aliases or inferred policies", () => {
	for (const path of recordPaths(protocolFixture())) {
		for (const [key, value] of Object.entries(at(protocolFixture(), path))) {
			if (value && typeof value === "object") continue;
			if (["contextBytes", "contextChunks", "scorerPath", "format"].includes(key))
				continue;
			const input = protocolFixture();
			at(input, path)[key] =
				typeof value === "string"
					? `${value}-alias`
					: typeof value === "number"
						? value + 1
						: !value;
			assert.throws(
				() => parseGoalNativeRunnerProtocol(input),
				undefined,
				[...path, key].join("."),
			);
		}
	}
});

test("explicit positive safe context bounds do not select any hidden context/science defaults", () => {
	for (const [key, maximum] of [
		["contextBytes", GOAL_MAX_BYTES],
		["contextChunks", GOAL_MAX_EVENTS],
	]) {
		for (const value of [1, maximum]) {
			const input = protocolFixture();
			input.limits[key] = value;
			assert.equal(parseGoalNativeRunnerProtocol(input).limits[key], value);
		}
		for (const value of [
			0,
			-0,
			-1,
			0.5,
			"1",
			null,
			undefined,
			NaN,
			Infinity,
			-Infinity,
			maximum + 1,
			Number.MAX_SAFE_INTEGER + 1,
		]) {
			const input = protocolFixture();
			input.limits[key] = value;
			assert.throws(() => parseGoalNativeRunnerProtocol(input));
		}
	}
	for (const path of ["score.py", "dir/score.py", "score.v1.py"]) {
		const input = protocolFixture();
		input.scoring.scorerPath = path;
		assert.equal(parseGoalNativeRunnerProtocol(input).scoring.scorerPath, path);
	}
	for (const path of [
		"score.PY",
		"score.txt",
		"../score.py",
		"/score.py",
		"./score.py",
		"x//score.py",
		".git/score.py",
		"x\\score.py",
		"score.py\0",
		"x/../score.py",
		"x/" + "a".repeat(512) + ".py",
	]) {
		const input = protocolFixture();
		input.scoring.scorerPath = path;
		assert.throws(() => parseGoalNativeRunnerProtocol(input));
	}
});

test("getters/proxies/coercion/native containers are refused before any caller property effects", () => {
	let effects = 0;
	const trap = () => {
		effects++;
		throw Error("caller code must not run");
	};
	const proxy = () =>
		new Proxy(
			{},
			{
				get: trap,
				ownKeys: trap,
				getPrototypeOf: trap,
				getOwnPropertyDescriptor: trap,
			},
		);
	for (const path of recordPaths(protocolFixture())) {
		for (const key of Object.keys(at(protocolFixture(), path))) {
			const input = protocolFixture();
			Object.defineProperty(at(input, path), key, { enumerable: true, get: trap });
			assert.throws(() => parseGoalNativeRunnerProtocol(input));
		}
		const input = protocolFixture();
		if (!path.length) assert.throws(() => parseGoalNativeRunnerProtocol(proxy()));
		else {
			at(input, path.slice(0, -1))[path.at(-1)] = proxy();
			assert.throws(() => parseGoalNativeRunnerProtocol(input));
		}
	}
	const revoked = Proxy.revocable({}, {});
	revoked.revoke();
	for (const value of [
		revoked.proxy,
		new Map(),
		new Set(),
		new Date(),
		new Uint8Array(1),
		Buffer.from("{}"),
		new String("{}"),
		[],
		null,
		true,
	]) {
		assert.throws(() => parseGoalNativeRunnerProtocol(value));
	}
	for (const change of [
		(x) => {
			Object.defineProperty(x.failure, "format", {
				value: "unscored",
				enumerable: false,
			});
		},
		(x) => {
			x[Symbol("hidden")] = true;
		},
		(x) => {
			x.toJSON = trap;
		},
		(x) => {
			Object.setPrototypeOf(x, {
				get schema() {
					return trap();
				},
			});
		},
		(x) => {
			x.limits.contextBytes = { valueOf: trap, toString: trap };
		},
		(x) => {
			x.scoring.scorerPath = proxy();
		},
		(x) => {
			x.failure.format = x;
		},
	]) {
		const input = protocolFixture();
		change(input);
		assert.throws(() => parseGoalNativeRunnerProtocol(input));
	}
	assert.equal(effects, 0);
});

test("strict text duplicates, escaped aliases, -0, fractions, oversized and complex DATA fail closed", () => {
	const text = goalJson(protocolFixture());
	for (const duplicate of [
		text.replace('"concurrency":1', '"concurrency":1,"concurrency":1'),
		text.replace('"concurrency":1', '"concurrency":1,"\\u0063oncurrency":1'),
		text.replace('"contextBytes":1', '"contextBytes":1,"contextBytes":1'),
	])
		assert.throws(() => parseGoalNativeRunnerProtocol(duplicate), /duplicate/);
	for (const replacement of ["-0", "1.5", "1e999", "9007199254740992"]) {
		assert.throws(() =>
			parseGoalNativeRunnerProtocol(
				text.replace('"concurrency":1', `"concurrency":${replacement}`),
			),
		);
	}
	for (const value of [
		text + "x",
		"{",
		"[]",
		" ".repeat(GOAL_MAX_BYTES + 1) + text,
	]) {
		assert.throws(() => parseGoalNativeRunnerProtocol(value));
	}
	const oversized = protocolFixture();
	oversized.extra = "a".repeat(16_385);
	assert.throws(() => parseGoalNativeRunnerProtocol(oversized));
	const deep = protocolFixture();
	let node = deep;
	for (let i = 0; i < 30; i++) {
		node.extra = {};
		node = node.extra;
	}
	assert.throws(() => parseGoalNativeRunnerProtocol(deep));
	const many = protocolFixture();
	many.extra = Array.from({ length: 4097 }, () => 1);
	assert.throws(() => parseGoalNativeRunnerProtocol(many));
	assert.throws(() => goalJson({ score: 0.5 })); // Original integer authority codec unchanged.
});

test("first-line mandatory canonical header returns the same exact frozen protocol DATA", () => {
	for (const format of ["zero", "unscored"]) {
		const input = protocolFixture(format),
			line = header(input);
		for (const text of [
			line,
			line + "\n",
			line + "\n# inert 한글 😀\nraise RuntimeError('must not execute')\n",
		]) {
			const value = parseGoalNativeRunnerProtocolHeader(text);
			assert.deepEqual(value, parseGoalNativeRunnerProtocol(input));
			assert.equal(goalHash(value), goalHash(input));
			assertFrozen(value);
		}
	}
});

test("header spelling, BOM, duplicate/alternate comment lines and noncanonical JSON are refused", () => {
	const line = header(),
		text = goalJson(protocolFixture());
	for (const runner of [
		"",
		text,
		"\n" + line,
		"#!/usr/bin/python\n" + line,
		"\uFEFF" + line,
		line.replace(PREFIX, "#goal-native-runner-protocol-v1 "),
		line.replace(PREFIX, " # goal-native-runner-protocol-v1 "),
		line.replace(PREFIX, "# goal-native-runner-protocol-v2 "),
		PREFIX + " " + text,
		line + " ",
		line + "\r\n# body\n",
		PREFIX + JSON.stringify(protocolFixture()),
		PREFIX + JSON.stringify(protocolFixture(), null, 2),
		line.replace('"concurrency":1', '"concurrency":1.0'),
		line.replace('"concurrency":1', '"concurrency":1e0'),
		line.replace('"concurrency":1', '"\\u0063oncurrency":1'),
		line + "\n" + line,
		line + "\n#goal-native-runner-protocol-v1 " + text,
		line + "\n\t # goal-native-runner-protocol-v2 {}\n",
	])
		assert.throws(() => parseGoalNativeRunnerProtocolHeader(runner));
	assert.throws(
		() =>
			parseGoalNativeRunnerProtocolHeader(
				line.replace('"concurrency":1', '"concurrency":1,"concurrency":1'),
			),
		/duplicate/,
	);
	assert.throws(() =>
		parseGoalNativeRunnerProtocolHeader(
			line.replace('"concurrency":1', '"concurrency":-0'),
		),
	);
	const missing = protocolFixture();
	delete missing.failure.format;
	assert.throws(() => parseGoalNativeRunnerProtocolHeader(header(missing)));
});

test("form-feed indented duplicate/alternate headers refuse without banning ordinary body whitespace", () => {
	const line = header();
	for (const indent of ["\f", " \t\f\t ", "\f\f"]) {
		for (const comment of [
			line,
			header(protocolFixture("zero")),
			"#goal-native-runner-protocol-v1 {}",
			"#\fgoal-native-runner-protocol-v2 {}",
		]) {
			assert.throws(
				() => parseGoalNativeRunnerProtocolHeader(line + "\n" + indent + comment + "\n"),
				/duplicate\/alternate/,
			);
		}
	}
	assert.deepEqual(
		parseGoalNativeRunnerProtocolHeader(line + "\n# ordinary \f inert body\n"),
		parseGoalNativeRunnerProtocol(protocolFixture()),
	);
});

test("header primitive UTF-8 and 16384-byte limit reject before coercion or implicit decoding", () => {
	let effects = 0;
	const hostile = new Proxy(
		{},
		{
			get() {
				effects++;
				throw Error("must not read");
			},
		},
	);
	for (const value of [
		hostile,
		Buffer.from(header()),
		new String(header()),
		null,
		undefined,
	]) {
		assert.throws(() => parseGoalNativeRunnerProtocolHeader(value), /primitive/);
	}
	assert.equal(effects, 0);
	for (const text of [header() + "\n# \ud800", header() + "\n# \udfff"]) {
		assert.throws(() => parseGoalNativeRunnerProtocolHeader(text), /UTF-8/);
	}
	assert.throws(
		() => parseGoalNativeRunnerProtocolHeader(PREFIX + " ".repeat(16_384)),
		/bounded/,
	);
	const multibyte =
		PREFIX + goalJson({ ...protocolFixture(), extra: "한".repeat(6000) });
	assert.ok(multibyte.length < 16_384 && Buffer.byteLength(multibyte) > 16_384);
	assert.throws(() => parseGoalNativeRunnerProtocolHeader(multibyte), /bounded/);
});

test("loader commits exact original captured runner and distinct scorer without executing either", async (t) => {
	const f = captureFixture(t, { runnerPath: "app/runner.py" }),
		handle = await f.capture(),
		before = f.checks,
		docker = goalExecutionDockerInputs(handle),
		snapshot = goalExecutionCapturedSnapshot(handle),
		loaded = await loadGoalExecutionRunnerProtocol(handle, f.runnerPath, 8192);
	assert.deepEqual(loaded.protocol, parseGoalNativeRunnerProtocol(f.protocol));
	assert.equal(loaded.protocolHash, goalHash(loaded.protocol));
	assert.equal(loaded.runnerPath, f.runnerPath);
	assert.equal(loaded.runnerSha256, sha256(f.runner));
	assert.equal(loaded.runnerBytes, f.runner.length);
	assert.equal(loaded.scorerPath, "scoring.py");
	assert.equal(loaded.scorerSha256, sha256(f.scorer));
	assert.equal(loaded.scorerBytes, f.scorer.length);
	assertFrozen(loaded);
	for (const prefix of ["runner", "scorer"]) {
		const file = docker.manifest.files.find(
			(file) => file.path === loaded[`${prefix}Path`],
		);
		assert.equal(loaded[`${prefix}Sha256`], file.sha256);
		assert.equal(loaded[`${prefix}Bytes`], file.bytes);
	}
	assert.ok(f.checks >= before + 4); // Reader before/after + fresh final whole-capture checks.
	assert.equal(goalExecutionCapturedSnapshot(handle), snapshot);
	assert.deepEqual(
		Object.keys(loaded).sort(),
		[
			"protocol",
			"protocolHash",
			"runnerPath",
			"runnerSha256",
			"runnerBytes",
			"scorerPath",
			"scorerSha256",
			"scorerBytes",
		].sort(),
	);
});

test("commitments distinguish protocol policy, original runner body and original scorer bytes", async (t) => {
	const a = captureFixture(t),
		ah = await a.capture(),
		original = await loadGoalExecutionRunnerProtocol(ah, "runner.py", 8192);
	for (const [label, options] of [
		["protocol", { protocol: protocolFixture("zero") }],
		["runner", { runner: Buffer.from(header() + "\n# different inert body\n") }],
		["scorer", { scorer: Buffer.from("# distinct inert scorer\n") }],
	]) {
		const f = captureFixture(t, options),
			handle = await f.capture(),
			loaded = await loadGoalExecutionRunnerProtocol(handle, "runner.py", 8192);
		if (label === "protocol")
			assert.notEqual(loaded.protocolHash, original.protocolHash);
		else assert.equal(loaded.protocolHash, original.protocolHash);
		if (label === "scorer") {
			assert.notEqual(loaded.scorerSha256, original.scorerSha256);
			assert.equal(loaded.runnerSha256, original.runnerSha256);
		} else assert.notEqual(loaded.runnerSha256, original.runnerSha256);
	}
});

test("loader uses captured bytes, not mutable protocol JSON, caller buffers or a filesystem path claim", async (t) => {
	const protocol = protocolFixture(),
		f = captureFixture(t, { protocol }),
		expectedRunner = Buffer.from(f.runner),
		handle = await f.capture();
	protocol.failure.format = "zero";
	protocol.scoring.scorerPath = "unadmitted.py";
	f.runner.fill(0);
	const loaded = await loadGoalExecutionRunnerProtocol(
		handle,
		"runner.py",
		8192,
	);
	assert.equal(loaded.protocol.failure.format, "unscored");
	assert.equal(loaded.scorerPath, "scoring.py");
	assert.equal(loaded.runnerSha256, sha256(expectedRunner));
	const copy = await readGoalExecutionCapturedFile(handle, "runner.py", 8192);
	copy.fill(0);
	assert.deepEqual(
		await loadGoalExecutionRunnerProtocol(handle, "runner.py", 8192),
		loaded,
	);
});

test("loader bad handles fail reader membership FIRST with zero path/cap getter effects", async (t) => {
	const f = captureFixture(t),
		handle = await f.capture(),
		before = f.checks;
	let effects = 0;
	const trap = () => {
		effects++;
		throw Error("no caller access");
	};
	const hostile = new Proxy(
		{},
		{ get: trap, ownKeys: trap, getPrototypeOf: trap },
	);
	for (const fake of [
		{},
		structuredClone(handle),
		Object.create(handle),
		new Proxy(handle, { get: trap }),
		goalExecutionDockerInputs(handle),
		goalExecutionCapturedSnapshot(handle),
		f.root,
		null,
		undefined,
		{ handle, runnerPath: "runner.py", protocol: protocolFixture() },
	])
		await assert.rejects(
			() => loadGoalExecutionRunnerProtocol(fake, hostile, hostile),
			/unknown\/forged/,
		);
	assert.equal(effects, 0);
	assert.equal(f.checks, before);
	await assert.rejects(() =>
		loadGoalExecutionRunnerProtocol(handle, hostile, 8192),
	);
	assert.equal(effects, 0);
	assert.equal(f.checks, before);
	await assert.rejects(
		() => loadGoalExecutionRunnerProtocol(handle, "runner.py", 1),
		/exceeds caller/,
	);
	assert.equal(f.checks, before);
	await assertGoalExecutionCaptureCurrent(handle);
});

test("loader requires exact captured .py runner spelling, not an outside path or non-Python member", async (t) => {
	const f = captureFixture(t),
		handle = await f.capture(),
		before = f.checks;
	writeFileSync(join(f.parent, "outside.py"), f.runner);
	for (const path of [
		"outside.py",
		"RUNNER.py",
		"./runner.py",
		"../outside.py",
		join(f.parent, "outside.py"),
	]) {
		await assert.rejects(() =>
			loadGoalExecutionRunnerProtocol(handle, path, 8192),
		);
	}
	assert.equal(f.checks, before);
	for (const runnerPath of ["runner.txt", "runner.PY"]) {
		const f = captureFixture(t, { runnerPath }),
			handle = await f.capture(),
			before = f.checks;
		await assert.rejects(
			() => loadGoalExecutionRunnerProtocol(handle, runnerPath, 8192),
			/\.py path/,
		);
		assert.ok(f.checks >= before + 2); // It called the safe reader FIRST, before suffix checks.
		await assertGoalExecutionCaptureCurrent(handle);
	}
});

for (const scorerPath of [
	"missing.py",
	"SCORING.py",
	"runner.py",
	"../outside.py",
	"scoring.txt",
]) {
	test(`loader refuses non-distinct/nonmember/unsafe declared scorer ${scorerPath}`, async (t) => {
		const protocol = protocolFixture();
		protocol.scoring.scorerPath = scorerPath;
		const f = captureFixture(t, { protocol }),
			handle = await f.capture();
		writeFileSync(join(f.parent, "missing.py"), f.scorer); // Generic outside bytes never confer custody.
		await assert.rejects(() =>
			loadGoalExecutionRunnerProtocol(handle, "runner.py", 8192),
		);
		await assertGoalExecutionCaptureCurrent(handle); // Protocol errors alone do not fabricate/fence capture custody.
	});
}

for (const [label, bytes] of [
	["missing mandatory header", Buffer.from("# inert legacy runner\n")],
	[
		"BOM",
		Buffer.concat([
			Buffer.from([0xef, 0xbb, 0xbf]),
			Buffer.from(header() + "\n"),
		]),
	],
	[
		"invalid UTF-8 in body",
		Buffer.concat([Buffer.from(header() + "\n# "), Buffer.from([0xc3, 0x28])]),
	],
	[
		"UTF-8 surrogate bytes",
		Buffer.concat([
			Buffer.from(header() + "\n# "),
			Buffer.from([0xed, 0xa0, 0x80]),
		]),
	],
	[
		"truncated UTF-8",
		Buffer.concat([Buffer.from(header() + "\n# "), Buffer.from([0xf0, 0x9f])]),
	],
	["oversized first line", Buffer.from(PREFIX + " ".repeat(16_384))],
	["duplicate header", Buffer.from(header() + "\n" + header() + "\n")],
	["form-feed duplicate header", Buffer.from(header() + "\n\f" + header() + "\n")],
	[
		"form-feed conflicting alternate header",
		Buffer.from(header() + "\n \t\f#\fgoal-native-runner-protocol-v2 {}\n"),
	],
]) {
	test(`loader refuses ${label} in ORIGINAL captured runner, without replacing the input`, async (t) => {
		const f = captureFixture(t, { runner: bytes }),
			handle = await f.capture();
		await assert.rejects(() =>
			loadGoalExecutionRunnerProtocol(handle, "runner.py", 64 * 1024),
		);
		assert.equal(
			goalExecutionDockerInputs(handle).manifest.files.find(
				(file) => file.path === "runner.py",
			).sha256,
			sha256(bytes),
		);
		await assertGoalExecutionCaptureCurrent(handle);
	});
}

test("whole-capture inspections reject scorer mutation before runner loading and permanently fence", async (t) => {
	const f = captureFixture(t),
		handle = await f.capture();
	chmodSync(join(f.root, "scoring.py"), 0o600);
	await assert.rejects(
		() => loadGoalExecutionRunnerProtocol(handle, "runner.py", 8192),
		/UNKNOWN/,
	);
	assert.throws(() => goalExecutionDockerInputs(handle), /fenced/);
});

test("fresh final source recheck rejects retirement AFTER reader completed", async (t) => {
	const f = captureFixture(t),
		handle = await f.capture(),
		before = f.checks;
	f.source((count) => {
		if (count === before + 3) throw Error("generic source retired after reader");
	});
	await assert.rejects(
		() => loadGoalExecutionRunnerProtocol(handle, "runner.py", 8192),
		/UNKNOWN/,
	);
	assert.equal(f.checks, before + 3);
	assert.throws(() => goalExecutionCapturedSnapshot(handle), /fenced/);
});

test("fresh final whole-namespace recheck rejects scorer mutation on the final awaited source assertion", async (t) => {
	const f = captureFixture(t),
		handle = await f.capture(),
		before = f.checks;
	f.source((count) => {
		if (count === before + 4) chmodSync(join(f.root, "scoring.py"), 0o600);
	});
	await assert.rejects(
		() => loadGoalExecutionRunnerProtocol(handle, "runner.py", 8192),
		/UNKNOWN/,
	);
	assert.equal(f.checks, before + 4);
	assert.throws(() => goalExecutionDockerInputs(handle), /fenced/);
});

test("protocol, hashes and loaded DATA cannot recover capture/Goal/approval/financial authority", async (t) => {
	const f = captureFixture(t),
		handle = await f.capture(),
		loaded = await loadGoalExecutionRunnerProtocol(handle, "runner.py", 8192);
	for (const fake of [
		loaded,
		loaded.protocol,
		loaded.protocolHash,
		loaded.runnerSha256,
		structuredClone(loaded),
		{ approved: true, ...loaded },
	]) {
		assert.throws(() => goalExecutionCapturedSnapshot(fake), /unknown\/forged/);
		await assert.rejects(
			() => loadGoalExecutionRunnerProtocol(fake, "runner.py", 8192),
			/unknown\/forged/,
		);
	}
	for (const key of [
		"approved",
		"grant",
		"owner",
		"origin",
		"credential",
		"model",
		"effort",
		"invoiceProof",
	]) {
		assert.equal(Object.hasOwn(loaded, key), false);
		assert.equal(Object.hasOwn(loaded.protocol, key), false);
	}
	assert.equal(loaded.protocol.accounting.invoiceProof, false);
	assert.throws(() =>
		parseGoalNativeRunnerProtocol({ ...loaded.protocol, invoiceProof: true }),
	);
});
