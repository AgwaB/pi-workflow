import assert from "node:assert/strict";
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
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const build = resolve(
	process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit",
);
const load = (name) => import(pathToFileURL(join(build, `${name}.js`)));
const { openGoalExecutionStore } = await load("goal-execution-store");
const { goalHash, goalJson, GOAL_MAX_EVENTS } = await load("goal-json");
const { createGoalExecutionSession, goalExecutionRequestFingerprint } =
	await load("goal-execution-session");
const { createGoalExecutionBudget } = await load("goal-execution-budget");
const candidateHash = "a".repeat(64),
	profileHash = "b".repeat(64);
const maximum = { requests: 2, tokens: 10, tools: 2, jobs: 1, concurrency: 1 };
const rejects = (fn, re) => assert.rejects(async () => fn(), re);
function session(operationId = "operation", patch = {}) {
	const submission = {
		operationId,
		profileId: "offline",
		expectedCandidateHash: candidateHash,
	};
	const request = {
		...submission,
		requestFingerprint: goalExecutionRequestFingerprint(submission),
	};
	return {
		schema: "goal-execution-session/v1",
		ownerId: "host",
		epoch: 7,
		revision: 0,
		operationId,
		requestFingerprint: request.requestFingerprint,
		phase: "requested",
		acknowledged: false,
		snapshotHash: null,
		reason: null,
		request,
		profile: { id: "offline", kind: "offline", profileHash },
		snapshot: null,
		...patch,
	};
}
function budget(operationId = "operation", patch = {}) {
	const scopePath = ["parent", "trial", "agent"],
		requestFingerprint = "c".repeat(64);
	return {
		schema: "goal-execution-budget/v1",
		parentId: "parent",
		scopePath,
		operationId,
		requestFingerprint,
		allocationFingerprint: goalHash({
			scopePath,
			request: { operationId, requestFingerprint, maximum },
			qualification: null,
		}),
		costQualification: null,
		revision: 0,
		phase: "publishing",
		maximum,
		actual: null,
		...patch,
	};
}
function fixture(t, overrides = {}) {
	mkdirSync(".tmp", { recursive: true });
	const parent = realpathSync(
		mkdtempSync(join(resolve(".tmp"), "execution-store-")),
	);
	t.after(() => rmSync(parent, { recursive: true, force: true }));
	const options = {
		root: join(parent, "journal"),
		owner: {},
		ownerId: "host",
		epoch: 7,
		parentId: "parent",
		...overrides,
	};
	return {
		parent,
		options,
		root: options.root,
		open: () => openGoalExecutionStore(options),
	};
}
const slotPath = (f, namespace, operationId = "operation") =>
	join(f.root, namespace, goalHash({ operationId }));
const revisionPath = (f, namespace, revision, operationId) =>
	join(
		slotPath(f, namespace, operationId),
		`${String(revision).padStart(10, "0")}.json`,
	);
function read(f, namespace, revision, operationId) {
	return JSON.parse(
		readFileSync(revisionPath(f, namespace, revision, operationId), "utf8"),
	);
}

test("store operation bound defaults to GOAL_MAX_EVENTS and can only be narrowed", async t => {
	for (const maximumOperations of [0, -0, -1, 1.5, Infinity, NaN, GOAL_MAX_EVENTS + 1]) {
		const f = fixture(t, { maximumOperations });
		await rejects(() => f.open());
		assert.equal(existsSync(f.root), false);
	}
	const f = fixture(t), store = await f.open();
	assert.equal(store.createSession.capacity.maximumOperations, GOAL_MAX_EVENTS);
	assert.equal(store.createBudget.capacity.maximumOperations, GOAL_MAX_EVENTS);
});

test("shared storage budget capacity is ordinary rejection before charging or fencing", async t => {
	const f = fixture(t, { maximumOperations: 1 }), store = await f.open();
	const accounting = createGoalExecutionBudget({
		owner: f.options.owner, parentId: "parent", epoch: 7, stopped: new AbortController().signal,
		caps: { requests: 10, tokens: 100, tools: 10, jobs: 10, concurrency: 3 }, assertLive() {},
		createExclusive: store.createBudget, update: store.updateBudget,
	});
	const input = { operationId: "first", requestFingerprint: "c".repeat(64), maximum };
	const pending = accounting.reserve(accounting.parent, input);
	assert.throws(() => accounting.reserve(accounting.parent, { ...input, operationId: "second" }), /operation capacity/);
	assert.deepEqual(accounting.account(accounting.parent).charged, maximum);
	const reservation = await pending;
	await accounting.start(reservation);
	assert.doesNotThrow(() => accounting.assertRunning(reservation));
	await accounting.settle(reservation, { kind: "known", usage: { requests: 1, tokens: 5, tools: 1, jobs: 1 } });
	assert.throws(() => accounting.reserve(accounting.parent, { ...input, operationId: "second" }), /operation capacity/);
	assert.equal(await accounting.reserve(accounting.parent, input), reservation);
	assert.equal(read(f, "budgets", 2, "first").record.phase, "settled");
	assert.equal(readdirSync(join(f.root, "budgets")).length, 1);
});

test("shared store lifetime capacity rejects before coordinator admission/charging and preserves original flush", async t => {
	const f = fixture(t, { maximumOperations: 1 }), store = await f.open(), stop = new AbortController();
	let effects = 0, captures = 0;
	const coordinator = createGoalExecutionSession({
		owner: f.options.owner, ownerId: "host", epoch: 7, stopped: stop.signal, assertLive() {},
		profiles: [{ id: "offline", kind: "offline", profileHash }],
		captureSnapshot: async () => { captures++; throw new Error("no capture assigned"); },
		assertSnapshotCurrent: async () => {},
		driver: async () => { effects++; throw new Error("no launch assigned"); },
		createExclusive: store.createSession, update: store.updateSession,
	});
	const accounting = createGoalExecutionBudget({
		owner: f.options.owner, parentId: "parent", epoch: 7, stopped: stop.signal,
		caps: { requests: 10, tokens: 100, tools: 10, jobs: 10, concurrency: 3 }, assertLive() {},
		createExclusive: store.createBudget, update: store.updateBudget,
	});
	const input = session().request, pendingSession = coordinator.request(input, {});
	const budgetInput = { operationId: input.operationId, requestFingerprint: input.requestFingerprint, maximum };
	const pendingBudget = accounting.reserve(accounting.parent, budgetInput);
	const before = accounting.account(accounting.parent).charged;
	assert.throws(() => coordinator.request(session("second").request, {}), /operation capacity/);
	assert.throws(() => accounting.reserve(accounting.parent, { ...budgetInput, operationId: "second" }), /operation capacity/);
	assert.deepEqual(accounting.account(accounting.parent).charged, before);
	await pendingSession;
	const reservation = await pendingBudget;
	assert.equal((await coordinator.request(input, {})).phase, "requested");
	assert.equal(await accounting.reserve(accounting.parent, budgetInput), reservation);
	for (const capacity of [coordinator.capacity, accounting.capacity, store.createSession.capacity, store.createBudget.capacity]) {
		assert.deepEqual(capacity, { maximumOperations: 1, admittedOperations: 1 });
		assert.ok(Object.isFrozen(capacity));
	}
	await rejects(() => store.createSession(session("second")), /operation capacity/);
	await rejects(() => store.createBudget(budget("second")), /operation capacity/);
	await Promise.all([coordinator.stop(), accounting.stop()]);
	assert.equal(read(f, "sessions", 1).record.phase, "revoked");
	assert.equal(read(f, "budgets", 1).record.phase, "unknown");
	assert.deepEqual(accounting.account(accounting.parent).charged, maximum);
	assert.equal(captures, 0); assert.equal(effects, 0);
	assert.equal(readdirSync(join(f.root, "sessions")).length, 1);
	assert.equal(readdirSync(join(f.root, "budgets")).length, 1);
});

test("R2: an occupied budget namespace is refused before any new coordinator charges", async t => {
	const f = fixture(t, { maximumOperations: 2 }), store = await f.open(), seed = budget("seed");
	await store.createBudget(seed);
	let accounting, refusal;
	try { accounting = createGoalExecutionBudget({
		owner: f.options.owner, parentId: "parent", epoch: 7, stopped: new AbortController().signal,
		caps: { requests: 10, tokens: 100, tools: 10, jobs: 10, concurrency: 3 }, assertLive() {},
		createExclusive: store.createBudget, update: store.updateBudget,
	}); } catch (error) { refusal = error; }
	if (accounting) {
		const input = { operationId: "first", requestFingerprint: "c".repeat(64), maximum };
		const a = accounting.reserve(accounting.parent, input);
		const b = accounting.reserve(accounting.parent, { ...input, operationId: "second" });
		await Promise.allSettled([a, b]);
		const charged = accounting.account(accounting.parent).charged.requests;
		await accounting.stop().catch(() => undefined);
		assert.fail(`occupied namespace admitted two requests and charged ${charged} model requests for one remaining slot`);
	}
	assert.match(String(refusal), /initially empty|already bound/);
	assert.equal(readdirSync(join(f.root, "budgets")).length, 1);
	await store.updateBudget({ ...seed, revision: 1, phase: "unknown" }, 0);
	assert.equal(read(f, "budgets", 1, "seed").record.phase, "unknown", "refusal cannot fence original evidence");
});

test("R2: an occupied session namespace is refused before two same-turn admissions", async t => {
	const f = fixture(t, { maximumOperations: 2 }), store = await f.open(), seed = session("seed");
	await store.createSession(seed);
	let coordinator, refusal;
	try { coordinator = createGoalExecutionSession({
		owner: f.options.owner, ownerId: "host", epoch: 7, stopped: new AbortController().signal, assertLive() {},
		profiles: [{ id: "offline", kind: "offline", profileHash }],
		captureSnapshot: async () => { throw new Error("no capture assigned"); }, assertSnapshotCurrent: async () => {},
		driver: async () => { throw new Error("no launch assigned"); },
		createExclusive: store.createSession, update: store.updateSession,
	}); } catch (error) { refusal = error; }
	if (coordinator) {
		const a = coordinator.request(session("first").request, {});
		const b = coordinator.request(session("second").request, {});
		await Promise.allSettled([a, b]); await coordinator.stop().catch(() => undefined);
		assert.fail("occupied namespace admitted two requests for one remaining slot");
	}
	assert.match(String(refusal), /initially empty|already bound/);
	assert.equal(readdirSync(join(f.root, "sessions")).length, 1);
	await store.updateSession({ ...seed, revision: 1, phase: "revoked", reason: "stopped" }, 0);
	assert.equal(read(f, "sessions", 1, "seed").record.phase, "revoked");
});

test("R2: exclusive original binding rejects raw allocation without fencing either coordinator", async t => {
	const f = fixture(t, { maximumOperations: 2 }), store = await f.open();
	const accounting = createGoalExecutionBudget({
		owner: f.options.owner, parentId: "parent", epoch: 7, stopped: new AbortController().signal,
		caps: { requests: 10, tokens: 100, tools: 10, jobs: 10, concurrency: 3 }, assertLive() {},
		createExclusive: store.createBudget, update: store.updateBudget,
	});
	const coordinator = createGoalExecutionSession({
		owner: f.options.owner, ownerId: "host", epoch: 7, stopped: new AbortController().signal, assertLive() {},
		profiles: [{ id: "offline", kind: "offline", profileHash }],
		captureSnapshot: async () => { throw new Error("no capture assigned"); }, assertSnapshotCurrent: async () => {},
		driver: async () => { throw new Error("no launch assigned"); },
		createExclusive: store.createSession, update: store.updateSession,
	});
	await rejects(() => store.createBudget(budget("foreign")), /already bound/);
	await rejects(() => store.createSession(session("foreign")), /already bound/);
	assert.equal(store.createBudget.capacity.admittedOperations, 0);
	assert.equal(store.createSession.capacity.admittedOperations, 0);
	const allocations = ["first", "second"].map(operationId => accounting.reserve(accounting.parent,
		{ operationId, requestFingerprint: "c".repeat(64), maximum }));
	const sessions = ["first", "second"].map(operationId => coordinator.request(session(operationId).request, {}));
	const reservations = await Promise.all(allocations);
	await Promise.all(sessions);
	for (const reservation of reservations) {
		await accounting.start(reservation);
		await accounting.settle(reservation, { kind: "known", usage: { requests: 1, tokens: 5, tools: 1, jobs: 1 } });
		assert.equal(accounting.status(reservation).phase, "settled");
	}
	await coordinator.stop();
	assert.equal(store.createBudget.capacity.admittedOperations, 2);
	assert.equal(store.createSession.capacity.admittedOperations, 2);
	for (const operationId of ["first", "second"])
		assert.equal(read(f, "sessions", 1, operationId).record.phase, "revoked");
});

test("exclusive durable root and independent session/budget immutable revision namespaces", async (t) => {
	const points = [],
		f = fixture(t, {
			faultForTests: (point, path) => {
				points.push([point, path]);
			},
		});
	const store = await f.open();
	assert.ok(Object.isFrozen(store));
	const { createSession, updateSession, createBudget, updateBudget } = store;
	assert.equal(await createSession(session()), "created");
	assert.equal(await createBudget(budget()), "created");
	await updateSession(
		session("operation", { revision: 1, phase: "capturing" }),
		0,
	);
	await updateBudget(budget("operation", { revision: 1, phase: "running" }), 0);
	assert.equal(read(f, "sessions", 0).record.phase, "requested");
	assert.equal(read(f, "sessions", 1).record.phase, "capturing");
	assert.equal(read(f, "budgets", 1).record.phase, "running");
	assert.equal(read(f, "sessions", 1).ownerId, "host");
	assert.equal(read(f, "sessions", 1).epoch, 7);
	assert.equal(
		readFileSync(revisionPath(f, "sessions", 1), "utf8"),
		goalJson(read(f, "sessions", 1)),
	);
	assert.equal(lstatSync(revisionPath(f, "sessions", 0)).mode & 0o7777, 0o400);
	assert.equal(lstatSync(slotPath(f, "sessions")).mode & 0o7777, 0o700);
	for (const path of [
		f.parent,
		f.root,
		join(f.root, "sessions"),
		join(f.root, "budgets"),
		slotPath(f, "sessions"),
		slotPath(f, "budgets"),
	])
		assert.ok(
			points.some(
				([point, actual]) => point === "directory-synced" && actual === path,
			),
			`directory synced: ${path}`,
		);
	assert.ok(
		points.some(
			([point, path]) =>
				point === "file-synced" && path === revisionPath(f, "sessions", 1),
		),
	);
});

test("cannot reopen existing roots or reuse an original owner/epoch instance", async (t) => {
	const f = fixture(t),
		store = await f.open();
	await store.createSession(session());
	await rejects(() => f.open(), /cannot reopen/);
	await rejects(
		() => openGoalExecutionStore({ ...f.options, root: join(f.parent, "new") }),
		/cannot reopen/,
	);
	await rejects(
		() => openGoalExecutionStore({ ...f.options, owner: {} }),
		/EEXIST/,
	);
	assert.equal(read(f, "sessions", 0).record.revision, 0);
	assert.equal(existsSync(join(f.parent, "new")), false);
});

test("caller records are copied synchronously before publication and never frozen in place", async (t) => {
	const f = fixture(t),
		store = await f.open(),
		input = session();
	const pending = store.createSession(input);
	input.phase = "unknown";
	input.request.profileId = "changed";
	assert.equal(await pending, "created");
	assert.equal(read(f, "sessions", 0).record.phase, "requested");
	assert.equal(read(f, "sessions", 0).record.request.profileId, "offline");
});

test("per-slot queue admits concurrent successive revisions without head overwrite", async (t) => {
	const f = fixture(t),
		store = await f.open();
	await store.createSession(session());
	await Promise.all(
		Array.from({ length: 12 }, (_, index) =>
			store.updateSession(
				session("operation", { revision: index + 1, phase: "capturing" }),
				index,
			),
		),
	);
	assert.equal(readdirSync(slotPath(f, "sessions")).length, 13);
	for (let revision = 0; revision <= 12; revision++)
		assert.equal(read(f, "sessions", revision).revision, revision);
});

test("concurrent equal-head CAS loses once, retains winner and permanently fences mutation", async (t) => {
	const f = fixture(t),
		store = await f.open();
	await store.createSession(session());
	const results = await Promise.allSettled([
		store.updateSession(
			session("operation", { revision: 1, phase: "capturing" }),
			0,
		),
		store.updateSession(
			session("operation", { revision: 1, phase: "unknown" }),
			0,
		),
	]);
	assert.deepEqual(
		results.map((result) => result.status),
		["fulfilled", "rejected"],
	);
	assert.equal(read(f, "sessions", 1).record.phase, "capturing");
	await rejects(
		() => store.updateSession(session("operation", { revision: 2 }), 1),
		/UNKNOWN/,
	);
	assert.equal(readdirSync(slotPath(f, "sessions")).length, 2);
});

for (const [label, next, expected] of [
	["skipped revision", { revision: 2 }, 0],
	["stale expected", { revision: 1 }, 1],
	[
		"request/profile rebinding",
		{ revision: 1, profile: { id: "offline", kind: "paid", profileHash } },
		0,
	],
])
	test(`CAS rejects ${label} without altering evidence`, async (t) => {
		const f = fixture(t),
			store = await f.open();
		await store.createSession(session());
		await rejects(
			() => store.updateSession(session("operation", next), expected),
			/UNKNOWN/,
		);
		assert.deepEqual(readdirSync(slotPath(f, "sessions")), ["0000000000.json"]);
	});

test("create collision never grants custody, including an externally planted exact slot", async (t) => {
	for (const planted of [false, true]) {
		const f = fixture(t),
			store = await f.open();
		if (planted) {
			mkdirSync(slotPath(f, "sessions"), { mode: 0o700 });
			writeFileSync(join(slotPath(f, "sessions"), "foreign"), "foreign bytes");
		} else await store.createSession(session());
		assert.equal(await store.createSession(session()), "collision");
		await rejects(
			() => store.updateSession(session("operation", { revision: 1 }), 0),
			/UNKNOWN/,
		);
		assert.equal(existsSync(revisionPath(f, "sessions", 1)), false);
		if (planted)
			assert.equal(
				readFileSync(join(slotPath(f, "sessions"), "foreign"), "utf8"),
				"foreign bytes",
			);
	}
});

test("unknown operation JSON and copied durable records cannot acquire update custody", async (t) => {
	const f = fixture(t),
		store = await f.open();
	await rejects(
		() => store.updateSession(session("operation", { revision: 1 }), 0),
		/not originally owned/,
	);
	await store.createSession(session());
	const other = fixture(t),
		foreign = await other.open();
	await rejects(
		() => foreign.updateSession(read(f, "sessions", 0).record, 0),
		/not originally owned/,
	);
});

test("schema, fingerprint, owner, epoch, revision and bounded canonical JSON are validated", async (t) => {
	const f = fixture(t),
		store = await f.open();
	for (const input of [
		session("bad", { extra: true }),
		session("bad", { ownerId: "foreign" }),
		session("bad", { epoch: 8 }),
		session("bad", { revision: 0.1 }),
		session("bad", { revision: 4096 }),
		session("bad", { requestFingerprint: "0".repeat(64) }),
		session("bad", { reason: "x".repeat(17000) }),
		session("bad", { snapshotHash: "d".repeat(64) }),
		new Proxy(session(), {}),
		Object.assign(Object.create({}), session()),
	])
		await rejects(() => store.createSession(input));
	let called = 0;
	const accessor = session();
	Object.defineProperty(accessor, "phase", {
		enumerable: true,
		get() {
			called++;
			return "requested";
		},
	});
	await rejects(() => store.createSession(accessor));
	assert.equal(called, 0);
	await rejects(() =>
		store.createBudget(budget("bad", { allocationFingerprint: "0".repeat(64) })),
	);
	assert.equal(await store.createSession(session()), "created");
});

test("expected revision rejects noncanonical negative zero without publishing", async (t) => {
	const f = fixture(t),
		store = await f.open();
	await store.createSession(session());
	await rejects(() =>
		store.updateSession(session("operation", { revision: 1 }), -0),
	);
	assert.equal(existsSync(revisionPath(f, "sessions", 1)), false);
	await store.updateSession(
		session("operation", { revision: 1, phase: "capturing" }),
		0,
	);
});

test("committed snapshot/ACK cannot be rolled back, but original terminal UNKNOWN evidence can flush", async (t) => {
	const f = fixture(t),
		store = await f.open();
	await store.createSession(session());
	const snapshot = { candidateHash, profileHash, snapshotHash: "d".repeat(64) };
	await store.updateSession(
		session("operation", {
			revision: 1,
			phase: "running",
			acknowledged: true,
			snapshot,
			snapshotHash: snapshot.snapshotHash,
		}),
		0,
	);
	await store.updateSession(
		session("operation", {
			revision: 2,
			phase: "unknown",
			acknowledged: true,
			snapshot,
			snapshotHash: snapshot.snapshotHash,
			reason: "stopped-after-launch",
		}),
		1,
	);
	await rejects(
		() =>
			store.updateSession(
				session("operation", { revision: 3, phase: "unknown" }),
				2,
			),
		/UNKNOWN/,
	);
	assert.equal(read(f, "sessions", 2).record.reason, "stopped-after-launch");
});

for (const mutation of [
	"root-swap",
	"parent-swap",
	"namespace-symlink",
	"slot-swap",
	"receipt-symlink",
	"receipt-hardlink",
	"receipt-content",
	"foreign-revision",
	"receipt-mode",
])
	test(`namespace and exact-content custody rejects ${mutation}`, async (t) => {
		const f = fixture(t),
			store = await f.open();
		await store.createSession(session());
		const receipt = revisionPath(f, "sessions", 0),
			original = readFileSync(receipt);
		if (mutation === "root-swap") {
			renameSync(f.root, `${f.root}-owned`);
			mkdirSync(f.root, { mode: 0o700 });
		}
		if (mutation === "parent-swap") {
			const moved = `${f.parent}-owned`;
			renameSync(f.parent, moved);
			mkdirSync(f.parent, { mode: 0o700 });
			t.after(() => rmSync(moved, { recursive: true, force: true }));
		}
		if (mutation === "namespace-symlink") {
			renameSync(join(f.root, "sessions"), join(f.root, "owned-sessions"));
			symlinkSync(join(f.root, "owned-sessions"), join(f.root, "sessions"));
		}
		if (mutation === "slot-swap") {
			renameSync(slotPath(f, "sessions"), `${slotPath(f, "sessions")}-owned`);
			mkdirSync(slotPath(f, "sessions"), { mode: 0o700 });
		}
		if (mutation === "receipt-symlink") {
			renameSync(receipt, `${receipt}-owned`);
			symlinkSync(`${receipt}-owned`, receipt);
		}
		if (mutation === "receipt-hardlink")
			linkSync(receipt, join(f.parent, "alias"));
		if (mutation === "receipt-content") {
			chmodSync(receipt, 0o600);
			writeFileSync(
				receipt,
				original.toString().replace("requested", "capturing"),
			);
			chmodSync(receipt, 0o400);
		}
		if (mutation === "foreign-revision")
			writeFileSync(revisionPath(f, "sessions", 1), "foreign", {
				flag: "wx",
				mode: 0o400,
			});
		if (mutation === "receipt-mode") chmodSync(receipt, 0o600);
		await rejects(
			() =>
				store.updateSession(
					session("operation", { revision: 1, phase: "capturing" }),
					0,
				),
			/UNKNOWN/,
		);
		await rejects(() => store.createBudget(budget()), /UNKNOWN/);
		if (mutation === "foreign-revision")
			assert.equal(
				readFileSync(revisionPath(f, "sessions", 1), "utf8"),
				"foreign",
			);
	});

for (const point of ["file-created", "file-synced", "directory-synced"])
	test(`late ${point} failure retains evidence and fences create/CAS without replay`, async (t) => {
		let armed = false;
		const f = fixture(t, {
			faultForTests: (actual, path) => {
				if (armed && actual === point && path.startsWith(slotPath(f, "sessions")))
					throw new Error("injected publication uncertainty");
			},
		});
		const store = await f.open();
		await store.createSession(session());
		armed = true;
		await rejects(
			() =>
				store.updateSession(
					session("operation", { revision: 1, phase: "capturing" }),
					0,
				),
			/UNKNOWN/,
		);
		assert.equal(existsSync(revisionPath(f, "sessions", 1)), true);
		assert.equal(read(f, "sessions", 0).record.phase, "requested");
		await rejects(
			() => store.updateSession(session("operation", { revision: 1 }), 0),
			/UNKNOWN/,
		);
	});

test("ambiguous exclusive create retains its receipt but never becomes update custody", async (t) => {
	let armed = false;
	const f = fixture(t, {
		faultForTests: (point, path) => {
			if (armed && point === "file-synced" && path.includes("/sessions/"))
				throw new Error("lost create publication observation");
		},
	});
	const store = await f.open();
	armed = true;
	await rejects(() => store.createSession(session()), /UNKNOWN/);
	assert.equal(read(f, "sessions", 0).record.phase, "requested");
	await rejects(
		() => store.updateSession(session("operation", { revision: 1 }), 0),
		/UNKNOWN/,
	);
	await rejects(() => store.createBudget(budget()), /UNKNOWN/);
	assert.equal(existsSync(revisionPath(f, "sessions", 1)), false);
});

test("publication path substitution cannot overwrite or chmod foreign linked evidence", async (t) => {
	let armed = false;
	const f = fixture(t, {
		faultForTests: (point, path) => {
			if (armed && point === "file-created" && path.includes("/sessions/")) {
				renameSync(path, `${path}-owned`);
				linkSync(join(f.parent, "original"), path);
			}
		},
	});
	writeFileSync(join(f.parent, "original"), "foreign original", { mode: 0o640 });
	const store = await f.open();
	armed = true;
	await rejects(() => store.createSession(session()), /UNKNOWN/);
	assert.equal(
		readFileSync(join(f.parent, "original"), "utf8"),
		"foreign original",
	);
	assert.equal(lstatSync(join(f.parent, "original")).mode & 0o7777, 0o640);
});

test("qualified budget records preserve their exact cost basis and immutable allocation identity", async (t) => {
	const f = fixture(t),
		store = await f.open(),
		initial = budget();
	initial.costQualification = "host-qualified-units";
	initial.maximum = { ...maximum, costUnits: 25 };
	initial.allocationFingerprint = goalHash({
		scopePath: initial.scopePath,
		request: {
			operationId: initial.operationId,
			requestFingerprint: initial.requestFingerprint,
			maximum: initial.maximum,
		},
		qualification: initial.costQualification,
	});
	assert.equal(await store.createBudget(initial), "created");
	await store.updateBudget({ ...initial, revision: 1, phase: "unknown" }, 0);
	assert.equal(
		read(f, "budgets", 1).record.costQualification,
		"host-qualified-units",
	);
	const changed = {
		...initial,
		revision: 2,
		scopePath: ["parent", "different"],
	};
	changed.allocationFingerprint = goalHash({
		scopePath: changed.scopePath,
		request: {
			operationId: changed.operationId,
			requestFingerprint: changed.requestFingerprint,
			maximum: changed.maximum,
		},
		qualification: changed.costQualification,
	});
	await rejects(() => store.updateBudget(changed, 1), /UNKNOWN/);
	assert.equal(existsSync(revisionPath(f, "budgets", 2)), false);
});

test("new root partial initialization is retained and cannot be retried as original custody", async (t) => {
	const f = fixture(t, {
		faultForTests: (point) => {
			if (point === "root-created") throw new Error("late root failure");
		},
	});
	await rejects(() => f.open(), /late root failure/);
	assert.equal(existsSync(f.root), true);
	await rejects(() => f.open(), /cannot reopen/);
});

test("root aliases, writable parents, and existing roots are rejected without modifying originals", async (t) => {
	const f = fixture(t);
	mkdirSync(f.root, { mode: 0o700 });
	writeFileSync(join(f.root, "original"), "preserve");
	await rejects(() => f.open(), /EEXIST/);
	assert.equal(readFileSync(join(f.root, "original"), "utf8"), "preserve");
	const g = fixture(t);
	chmodSync(g.parent, 0o777);
	await rejects(() => g.open(), /owner-controlled/);
	assert.equal(existsSync(g.root), false);
	const h = fixture(t),
		alias = `${h.parent}-alias`;
	symlinkSync(h.parent, alias);
	t.after(() => rmSync(alias, { force: true }));
	await rejects(
		() => openGoalExecutionStore({ ...h.options, root: join(alias, "journal") }),
		/physical/,
	);
	await rejects(
		() =>
			openGoalExecutionStore({
				...h.options,
				root: join(h.parent, "journal") + "/../alias",
			}),
		/canonical/,
	);
});

test("direct session/budget callback adaptation permits durable stop after dispatch admission closes", async (t) => {
	const f = fixture(t),
		store = await f.open(),
		owner = f.options.owner,
		stop = new AbortController();
	let live = true;
	const assertLive = () => {
		assert.ok(live, "effect admission closed");
	};
	const coordinator = createGoalExecutionSession({
		owner,
		ownerId: "host",
		epoch: 7,
		stopped: stop.signal,
		assertLive,
		profiles: [{ id: "offline", kind: "offline", profileHash }],
		captureSnapshot: async () => {
			throw new Error("not assigned to dispatch");
		},
		assertSnapshotCurrent: async () => {},
		driver: async () => {
			throw new Error("must never launch");
		},
		createExclusive: store.createSession,
		update: store.updateSession,
	});
	const accounting = createGoalExecutionBudget({
		owner,
		epoch: 7,
		parentId: "parent",
		caps: maximum,
		stopped: stop.signal,
		assertLive,
		createExclusive: store.createBudget,
		update: store.updateBudget,
	});
	const input = session().request;
	await coordinator.request(input, {});
	const reservation = await accounting.reserve(accounting.parent, {
		operationId: "operation",
		requestFingerprint: input.requestFingerprint,
		maximum,
	});
	live = false;
	stop.abort();
	await Promise.all([coordinator.stop(), accounting.stop()]);
	assert.equal(read(f, "sessions", 1).record.phase, "revoked");
	assert.equal(read(f, "budgets", 1).record.phase, "unknown");
	assert.equal(accounting.status(reservation).phase, "unknown");
});
