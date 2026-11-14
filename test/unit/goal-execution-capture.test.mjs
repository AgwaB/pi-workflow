import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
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
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const build = resolve(
	process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit",
);
const load = (name) => import(pathToFileURL(join(build, `${name}.js`)));
const {
	captureGoalExecutionInputs,
	goalExecutionCapturedSnapshot,
	goalExecutionDockerInputs,
	assertGoalExecutionCaptureCurrent,
} = await load("goal-execution-capture");
const { goalDockerInputManifestDigest } = await load("goal-execution-docker");
const { goalHash } = await load("goal-json");
const candidateHash = "a".repeat(64),
	profileHash = "b".repeat(64);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
function removeOwnedFixture(path) {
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
function fixture(t, overrides = {}) {
	mkdirSync(".tmp", { recursive: true });
	const parent = realpathSync(
		mkdtempSync(join(resolve(".tmp"), "execution-capture-")),
	);
	t.after(() => removeOwnedFixture(parent));
	const owner = {},
		seen = [];
	const options = {
		root: join(parent, "inputs"),
		owner,
		ownerId: "host",
		epoch: 7,
		operationId: "operation",
		expectedCandidateHash: candidateHash,
		profileHash,
		writePaths: ["runner.py"],
		readPaths: ["ref/data.txt"],
		files: [
			{ path: "ref/data.txt", bytes: Buffer.from("reference\n"), mode: 0o640 },
			{ path: "runner.py", bytes: Buffer.from("print('offline')\n"), mode: 0o751 },
		],
		maxBytes: 1024,
		assertSourceCurrent: (actualOwner, actualEpoch) => {
			assert.equal(actualOwner, owner);
			assert.equal(actualEpoch, 7);
			seen.push("source");
		},
		...overrides,
	};
	return {
		parent,
		options,
		root: options.root,
		seen,
		capture: () => captureGoalExecutionInputs(options),
	};
}
function deferred() {
	let resolve;
	const promise = new Promise((yes) => {
		resolve = yes;
	});
	return { promise, resolve };
}

test("exact copied W/R tree freezes only disposable modes and commits actual originals", async (t) => {
	const f = fixture(t),
		handle = await f.capture(),
		snapshot = goalExecutionCapturedSnapshot(handle),
		docker = goalExecutionDockerInputs(handle);
	assert.ok(Object.isFrozen(handle));
	assert.deepEqual(Object.keys(handle), []);
	assert.equal(docker.inputRoot, f.root);
	assert.deepEqual(
		docker.manifest.files.map((file) => file.path),
		["ref/data.txt", "runner.py"],
	);
	assert.deepEqual(
		docker.manifest.files.map((file) => file.mode),
		[0o444, 0o555],
	);
	assert.deepEqual(
		docker.commitment.files.map((file) => file.mode),
		[0o640, 0o751],
	);
	assert.deepEqual(docker.commitment.writePaths, ["runner.py"]);
	assert.deepEqual(docker.commitment.readPaths, ["ref/data.txt"]);
	assert.equal(snapshot.candidateHash, candidateHash);
	assert.equal(snapshot.profileHash, profileHash);
	assert.equal(snapshot.snapshotHash, goalHash(docker.commitment));
	assert.equal(lstatSync(f.root).mode & 0o7777, 0o555);
	assert.equal(lstatSync(join(f.root, "ref")).mode & 0o7777, 0o555);
	assert.equal(lstatSync(join(f.root, "runner.py")).mode & 0o7777, 0o555);
	assert.equal(lstatSync(join(f.root, "ref/data.txt")).mode & 0o7777, 0o444);
	assert.equal(f.options.files[0].mode, 0o640);
	assert.equal(f.options.files[1].mode, 0o751);
	assert.ok(
		Object.isFrozen(docker) &&
			Object.isFrozen(docker.commitment.files[0]) &&
			Object.isFrozen(docker.manifest.files),
	);
	assert.deepEqual(f.seen, ["source", "source"]);
	await assertGoalExecutionCaptureCurrent(handle);
	assert.deepEqual(f.seen, ["source", "source", "source", "source"]);
});

test("manifest is independently compatible with the Docker manifest contract without any Docker dispatch", async (t) => {
	const f = fixture(t),
		handle = await f.capture(),
		docker = goalExecutionDockerInputs(handle);
	// Independent full tree census, file byte hashing, exact mode and sorted spelling.
	const files = [];
	function visit(path, rel = "") {
		assert.equal(lstatSync(path).mode & 0o7777, 0o555);
		for (const name of readdirSync(path).sort()) {
			const child = join(path, name),
				relative = rel ? `${rel}/${name}` : name,
				info = lstatSync(child);
			if (info.isDirectory()) visit(child, relative);
			else {
				assert.ok(info.isFile() && !info.isSymbolicLink());
				assert.equal(info.nlink, 1);
				const bytes = readFileSync(child);
				files.push({
					path: relative,
					bytes: bytes.length,
					sha256: sha256(bytes),
					mode: info.mode & 0o7777,
				});
			}
		}
	}
	visit(docker.inputRoot);
	files.sort((a, b) => (a.path < b.path ? -1 : 1));
	const independent = { schema: "goal-docker-input-v1", files };
	assert.deepEqual(docker.manifest, independent);
	assert.equal(
		docker.expectedManifestSha256,
		sha256(JSON.stringify(independent)),
	);
	assert.equal(
		goalDockerInputManifestDigest(docker.manifest),
		docker.expectedManifestSha256,
	);
	assert.equal(
		goalDockerInputManifestDigest(independent),
		docker.expectedManifestSha256,
	);
});

test("all supplied bytes and metadata are copied before the first await, without freezing caller data", async (t) => {
	const gate = deferred(),
		f = fixture(t, {
			assertSourceCurrent: async () => {
				await gate.promise;
			},
		});
	const expected = f.options.files.map((file) => Buffer.from(file.bytes));
	const pending = f.capture();
	f.options.files[0].bytes.fill(0);
	f.options.files[1].bytes.fill(1);
	f.options.files[0].mode = 0o777;
	f.options.files[1].path = "renamed.py";
	f.options.writePaths.push("not-admitted");
	f.options.expectedCandidateHash = "c".repeat(64);
	f.options.assertSourceCurrent = () => {
		throw new Error("mutable option must not be used");
	};
	gate.resolve();
	const handle = await pending,
		docker = goalExecutionDockerInputs(handle);
	assert.deepEqual(readFileSync(join(f.root, "ref/data.txt")), expected[0]);
	assert.deepEqual(readFileSync(join(f.root, "runner.py")), expected[1]);
	assert.equal(docker.commitment.files[0].mode, 0o640);
	assert.equal(
		goalExecutionCapturedSnapshot(handle).candidateHash,
		candidateHash,
	);
	await assertGoalExecutionCaptureCurrent(handle);
});

test("different actual original modes change the snapshot even with identical disposable manifest", async (t) => {
	const a = fixture(t),
		b = fixture(t);
	a.options.files[0].mode = 0o600;
	b.options.files[0].mode = 0o644;
	const ah = await a.capture(),
		bh = await b.capture();
	assert.equal(
		goalExecutionDockerInputs(ah).expectedManifestSha256,
		goalExecutionDockerInputs(bh).expectedManifestSha256,
	);
	assert.notEqual(
		goalExecutionCapturedSnapshot(ah).snapshotHash,
		goalExecutionCapturedSnapshot(bh).snapshotHash,
	);
});

test("original modes including special bits are evidence, never copied as writable/special permissions", async (t) => {
	const f = fixture(t);
	f.options.files[0].mode = 0o4600;
	f.options.files[1].mode = 0o2750;
	const docker = goalExecutionDockerInputs(await f.capture());
	assert.deepEqual(
		docker.commitment.files.map((file) => file.mode),
		[0o4600, 0o2750],
	);
	assert.deepEqual(
		docker.manifest.files.map((file) => file.mode),
		[0o444, 0o555],
	);
});

test("JSON, hashes, cloned or prototype-derived handles never resolve capture custody", async (t) => {
	const f = fixture(t),
		handle = await f.capture();
	for (const fake of [
		{},
		structuredClone(handle),
		JSON.parse(JSON.stringify(handle)),
		Object.create(handle),
		goalExecutionCapturedSnapshot(handle),
		goalExecutionDockerInputs(handle),
		candidateHash,
		null,
		undefined,
	]) {
		assert.throws(() => goalExecutionCapturedSnapshot(fake), /unknown\/forged/);
		assert.throws(() => goalExecutionDockerInputs(fake), /unknown\/forged/);
		await assert.rejects(
			() => assertGoalExecutionCaptureCurrent(fake),
			/unknown\/forged/,
		);
	}
	await assertGoalExecutionCaptureCurrent(handle);
});

for (const [label, mutate] of [
	[
		"missing W file",
		(o) => {
			o.files = o.files.slice(0, 1);
		},
	],
	[
		"unadmitted file",
		(o) => {
			o.files.push({ path: "secret", bytes: Buffer.from("no"), mode: 0o600 });
		},
	],
	[
		"duplicate W/R",
		(o) => {
			o.readPaths.push("runner.py");
		},
	],
	[
		"case alias",
		(o) => {
			o.readPaths.push("RUNNER.py");
		},
	],
	[
		"file ancestor",
		(o) => {
			o.readPaths.push("runner.py/child");
		},
	],
	[
		"directory case alias",
		(o) => {
			o.readPaths.push("REF/other");
		},
	],
	[
		"dot component",
		(o) => {
			o.writePaths = ["x/../runner.py"];
		},
	],
	[
		"absolute path",
		(o) => {
			o.writePaths = ["/runner.py"];
		},
	],
	[
		"hidden authority path",
		(o) => {
			o.writePaths = [".Pi/runner.py"];
		},
	],
	[
		"journal path",
		(o) => {
			o.writePaths = [".gjc/runner.py"];
		},
	],
	[
		"Git path",
		(o) => {
			o.writePaths = [".git/config"];
		},
	],
	[
		"trailing dot alias",
		(o) => {
			o.writePaths = ["runner.py."];
		},
	],
	[
		"Windows device alias",
		(o) => {
			o.writePaths = ["CON.txt"];
		},
	],
	[
		"backslash",
		(o) => {
			o.writePaths = ["sub\\runner.py"];
		},
	],
	[
		"deep path",
		(o) => {
			o.writePaths = [Array(17).fill("a").join("/")];
		},
	],
	[
		"long path",
		(o) => {
			o.writePaths = ["a".repeat(513)];
		},
	],
	[
		"oversized component",
		(o) => {
			o.writePaths = ["a".repeat(256)];
		},
	],
	[
		"empty census",
		(o) => {
			o.writePaths = [];
			o.readPaths = [];
			o.files = [];
		},
	],
	[
		"byte ceiling",
		(o) => {
			o.maxBytes = 1;
		},
	],
	[
		"infinite ceiling",
		(o) => {
			o.maxBytes = Infinity;
		},
	],
	[
		"NaN ceiling",
		(o) => {
			o.maxBytes = NaN;
		},
	],
	[
		"fractional ceiling",
		(o) => {
			o.maxBytes = 1.5;
		},
	],
	[
		"zero ceiling",
		(o) => {
			o.maxBytes = 0;
		},
	],
	[
		"unbounded ceiling",
		(o) => {
			o.maxBytes = 512 * 1024 * 1024 + 1;
		},
	],
	[
		"negative mode",
		(o) => {
			o.files[0].mode = -1;
		},
	],
	[
		"fractional mode",
		(o) => {
			o.files[0].mode = 0.5;
		},
	],
	[
		"file type bits as mode",
		(o) => {
			o.files[0].mode = 0o100644;
		},
	],
	[
		"string bytes",
		(o) => {
			o.files[0].bytes = "not copied bytes";
		},
	],
	[
		"shared bytes",
		(o) => {
			o.files[0].bytes = new Uint8Array(new SharedArrayBuffer(3));
		},
	],
	[
		"typed array subclass",
		(o) => {
			o.files[0].bytes = new (class extends Uint8Array {})(3);
		},
	],
	[
		"proxy bytes",
		(o) => {
			o.files[0].bytes = new Proxy(new Uint8Array(3), {});
		},
	],
	[
		"sparse files",
		(o) => {
			delete o.files[0];
		},
	],
	[
		"extended array",
		(o) => {
			o.files.extra = true;
		},
	],
	[
		"file extra fields",
		(o) => {
			o.files[0].hostPath = "/must/not/read";
		},
	],
	[
		"candidate digest",
		(o) => {
			o.expectedCandidateHash = "bad";
		},
	],
	[
		"owner ID",
		(o) => {
			o.ownerId = "../owner";
		},
	],
])
	test(`bounds and exact path/byte census reject ${label} before storage/source access`, async (t) => {
		const f = fixture(t);
		mutate(f.options);
		await assert.rejects(() => f.capture());
		assert.equal(existsSync(f.root), false);
		assert.deepEqual(f.seen, []);
	});

test("getters and toJSON cannot run during file/array validation", async (t) => {
	for (const where of ["file", "array"]) {
		let calls = 0;
		const f = fixture(t);
		Object.defineProperty(
			where === "file" ? f.options.files[0] : f.options.files,
			where === "file" ? "path" : "0",
			{
				enumerable: true,
				get() {
					calls++;
					throw new Error("must not run");
				},
			},
		);
		await assert.rejects(() => f.capture());
		assert.equal(calls, 0);
		assert.equal(existsSync(f.root), false);
	}
});

test("typed-array buffer accessors are ignored; only the original intrinsic bytes are copied", async (t) => {
	let called = 0;
	const f = fixture(t),
		bytes = f.options.files[0].bytes;
	Object.defineProperty(bytes, "buffer", {
		get() {
			called++;
			throw new Error("forged buffer");
		},
	});
	await f.capture();
	assert.equal(called, 0);
	assert.equal(
		readFileSync(join(f.root, "ref/data.txt"), "utf8"),
		"reference\n",
	);
});

test("backing ArrayBuffer byteLength accessor is never executed while copying intrinsic bytes", async (t) => {
	const f = fixture(t), backing = new ArrayBuffer(3), bytes = new Uint8Array(backing);
	bytes.set([17, 21, 33]);
	let called = 0;
	Object.defineProperty(backing, "byteLength", { get() { called++; return 3; } });
	f.options.files[0].bytes = bytes;
	await f.capture();
	assert.equal(called, 0, "backing-buffer accessor must not execute");
	assert.deepEqual([...readFileSync(join(f.root, "ref/data.txt"))], [17, 21, 33]);
	assert.deepEqual([...bytes], [17, 21, 33]);
});

test("zero-length bytes and exact finite byte boundary are supported", async (t) => {
	const f = fixture(t);
	f.options.files[0].bytes = Buffer.alloc(0);
	f.options.maxBytes = f.options.files[1].bytes.length;
	const docker = goalExecutionDockerInputs(await f.capture());
	assert.equal(docker.manifest.files[0].bytes, 0);
	assert.equal(docker.manifest.files[0].sha256, sha256(Buffer.alloc(0)));
});

for (const phase of ["before", "after"])
	test(`trusted source drift ${phase} materialization fails closed and preserves only new evidence`, async (t) => {
		let calls = 0;
		const f = fixture(t, {
			assertSourceCurrent: () => {
				if (++calls === (phase === "before" ? 1 : 2))
					throw new Error("source drift");
			},
		});
		await assert.rejects(() => f.capture(), /source drift/);
		assert.equal(existsSync(f.root), phase === "after");
		if (phase === "after")
			assert.equal(
				readFileSync(join(f.root, "runner.py"), "utf8"),
				"print('offline')\n",
			);
	});

test("later original source drift permanently fences the handle even if source returns current again", async (t) => {
	let current = true;
	const f = fixture(t, {
		assertSourceCurrent: () => {
			if (!current) throw new Error("original mode/path drift");
		},
	});
	const handle = await f.capture();
	current = false;
	await assert.rejects(
		() => assertGoalExecutionCaptureCurrent(handle),
		/UNKNOWN/,
	);
	current = true;
	await assert.rejects(
		() => assertGoalExecutionCaptureCurrent(handle),
		/fenced/,
	);
	assert.throws(() => goalExecutionDockerInputs(handle), /fenced/);
	assert.equal(existsSync(f.root), true);
});

for (const mutation of [
	"content",
	"mode",
	"same-content-replacement",
	"symlink",
	"hardlink",
	"extra-file",
	"extra-directory",
	"missing-file",
	"directory-mode",
	"root-swap",
	"parent-swap",
])
	test(`later capture namespace/content observation rejects ${mutation}`, async (t) => {
		const f = fixture(t),
			handle = await f.capture(),
			file = join(f.root, "runner.py");
		if (mutation === "content") {
			chmodSync(file, 0o755);
			writeFileSync(file, "x".repeat(lstatSync(file).size));
			chmodSync(file, 0o555);
		}
		if (mutation === "mode") chmodSync(file, 0o444);
		if (mutation === "same-content-replacement") {
			const bytes = readFileSync(file);
			chmodSync(f.root, 0o755);
			unlinkSync(file);
			writeFileSync(file, bytes, { mode: 0o555 });
			chmodSync(f.root, 0o555);
		}
		if (mutation === "symlink") {
			chmodSync(f.root, 0o755);
			renameSync(file, `${file}-owned`);
			symlinkSync(`${file}-owned`, file);
			chmodSync(f.root, 0o555);
		}
		if (mutation === "hardlink") linkSync(file, join(f.parent, "alias"));
		if (mutation === "extra-file") {
			chmodSync(f.root, 0o755);
			writeFileSync(join(f.root, "unadmitted"), "x");
			chmodSync(f.root, 0o555);
		}
		if (mutation === "extra-directory") {
			chmodSync(f.root, 0o755);
			mkdirSync(join(f.root, "empty"), { mode: 0o555 });
			chmodSync(f.root, 0o555);
		}
		if (mutation === "missing-file") {
			chmodSync(f.root, 0o755);
			unlinkSync(file);
			chmodSync(f.root, 0o555);
		}
		if (mutation === "directory-mode") chmodSync(join(f.root, "ref"), 0o755);
		if (mutation === "root-swap") {
			chmodSync(f.root, 0o755);
			renameSync(f.root, `${f.root}-owned`);
			chmodSync(`${f.root}-owned`, 0o555);
			mkdirSync(f.root, { mode: 0o555 });
		}
		if (mutation === "parent-swap") {
			const moved = `${f.parent}-owned`;
			renameSync(f.parent, moved);
			mkdirSync(f.parent, { mode: 0o700 });
			t.after(() => removeOwnedFixture(moved));
		}
		await assert.rejects(
			() => assertGoalExecutionCaptureCurrent(handle),
			/UNKNOWN/,
		);
		assert.throws(() => goalExecutionCapturedSnapshot(handle), /fenced/);
	});

test("source callback namespace swaps after final capture check cannot become success", async (t) => {
	let calls = 0;
	const f = fixture(t, {
		assertSourceCurrent: () => {
			if (++calls === 2) {
				chmodSync(f.root, 0o755);
				renameSync(f.root, `${f.root}-owned`);
				chmodSync(`${f.root}-owned`, 0o555);
				mkdirSync(f.root, { mode: 0o555 });
			}
		},
	});
	await assert.rejects(() => f.capture(), /changed/);
	assert.equal(
		readFileSync(join(`${f.root}-owned`, "runner.py"), "utf8"),
		"print('offline')\n",
	);
});

test("later assertion revalidates again after its post-source callback", async (t) => {
	let calls = 0;
	const f = fixture(t, {
		assertSourceCurrent: () => {
			if (++calls === 4) chmodSync(join(f.root, "runner.py"), 0o444);
		},
	});
	const handle = await f.capture();
	await assert.rejects(
		() => assertGoalExecutionCaptureCurrent(handle),
		/UNKNOWN/,
	);
});

for (const point of [
	"root-created",
	"file-created",
	"file-synced",
	"tree-synced",
])
	test(`partial ${point} failure retains new owned evidence, without touching input buffers`, async (t) => {
		const f = fixture(t, {
			faultForTests: (actual) => {
				if (actual === point) throw new Error("injected late capture failure");
			},
		});
		const original = f.options.files.map((file) => Buffer.from(file.bytes));
		await assert.rejects(() => f.capture(), /injected/);
		assert.equal(existsSync(f.root), true);
		assert.deepEqual(
			f.options.files.map((file) => file.bytes),
			original,
		);
		assert.deepEqual(
			f.options.files.map((file) => file.mode),
			[0o640, 0o751],
		);
		await assert.rejects(() => f.capture(), /EEXIST/);
	});

test("newly written file alias before chmod is rejected without changing a linked original", async (t) => {
	const f = fixture(t, {
		faultForTests: (point, path) => {
			if (point === "file-created") {
				unlinkSync(path);
				linkSync(join(f.parent, "original"), path);
			}
		},
	});
	writeFileSync(join(f.parent, "original"), "do not alter", { mode: 0o640 });
	await assert.rejects(() => f.capture(), /changed/);
	assert.equal(readFileSync(join(f.parent, "original"), "utf8"), "do not alter");
	assert.equal(lstatSync(join(f.parent, "original")).mode & 0o7777, 0o640);
});

test("late descriptor bytes cannot be certified just because the planned manifest hash was computed", async (t) => {
	const f = fixture(t, {
		faultForTests: (point, path) => {
			if (point === "file-synced") {
				chmodSync(path, 0o600);
				writeFileSync(path, "z".repeat(lstatSync(path).size));
				chmodSync(path, 0o444);
			}
		},
	});
	await assert.rejects(
		() => f.capture(),
		/commitment changed|identity\/mode\/link changed/,
	);
	assert.equal(existsSync(f.root), true);
});

test("full post-sealing census rejects even an extra empty directory injected late", async (t) => {
	const f = fixture(t, {
		faultForTests: (point, path) => {
			if (point === "tree-synced") {
				chmodSync(path, 0o755);
				mkdirSync(join(path, "unadmitted"), { mode: 0o555 });
				chmodSync(path, 0o555);
			}
		},
	});
	await assert.rejects(() => f.capture(), /changed/);
	assert.equal(existsSync(join(f.root, "unadmitted")), true);
});

test("building namespace swap is rejected before writing any foreign destination", async (t) => {
	const f = fixture(t, {
		faultForTests: (point, path) => {
			if (point === "file-created") {
				renameSync(f.root, `${f.root}-owned`);
				mkdirSync(f.root, { mode: 0o700 });
				writeFileSync(join(f.root, "original"), "preserve", { mode: 0o640 });
				assert.ok(path.startsWith(f.root));
			}
		},
	});
	await assert.rejects(() => f.capture(), /namespace changed/);
	assert.equal(readFileSync(join(f.root, "original"), "utf8"), "preserve");
	assert.equal(lstatSync(join(f.root, "original")).mode & 0o7777, 0o640);
});

test("finite file census rejects oversized admission before copying supplied bytes", async (t) => {
	const f = fixture(t);
	f.options.writePaths = Array.from({ length: 1025 }, (_, i) => `file-${i}.py`);
	await assert.rejects(() => f.capture(), /bounded plain array/);
	assert.equal(existsSync(f.root), false);
	assert.deepEqual(f.seen, []);
});

test("physical root/parent aliases, existing roots and owner-writable-by-others parents are rejected", async (t) => {
	const f = fixture(t);
	mkdirSync(f.root, { mode: 0o700 });
	writeFileSync(join(f.root, "original"), "preserve", { mode: 0o640 });
	await assert.rejects(() => f.capture(), /EEXIST/);
	assert.equal(readFileSync(join(f.root, "original"), "utf8"), "preserve");
	assert.equal(lstatSync(join(f.root, "original")).mode & 0o7777, 0o640);
	const g = fixture(t);
	chmodSync(g.parent, 0o777);
	await assert.rejects(() => g.capture(), /owner storage/);
	assert.equal(existsSync(g.root), false);
	const h = fixture(t),
		alias = `${h.parent}-alias`;
	symlinkSync(h.parent, alias);
	t.after(() => rmSync(alias, { force: true }));
	h.options.root = join(alias, "inputs");
	await assert.rejects(() => h.capture(), /physical/);
	const i = fixture(t);
	symlinkSync(i.parent, i.root);
	await assert.rejects(() => i.capture(), /EEXIST/);
});

test("source checks must resolve void; no serialized status substitutes for original observation", async (t) => {
	const f = fixture(t, { assertSourceCurrent: async () => ({ current: true }) });
	await assert.rejects(() => f.capture(), /resolve void/);
	assert.equal(existsSync(f.root), false);
});
