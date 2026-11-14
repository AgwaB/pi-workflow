import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const build = resolve(
	process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit",
);
const { createGoalExecutionBudget } = await import(
	pathToFileURL(join(build, "goal-execution-budget.js"))
);
const { GOAL_MAX_EVENTS } = await import(pathToFileURL(join(build, "goal-json.js")));
const fingerprint = "a".repeat(64);
const caps = (overrides = {}) => ({
	requests: 10,
	tokens: 100,
	tools: 10,
	jobs: 10,
	concurrency: 2,
	...overrides,
});
const maximum = (overrides = {}) => ({
	requests: 1,
	tokens: 20,
	tools: 2,
	jobs: 1,
	concurrency: 1,
	...overrides,
});
const usage = (overrides = {}) => ({
	requests: 1,
	tokens: 5,
	tools: 1,
	jobs: 1,
	...overrides,
});
const request = (
	operationId,
	amount = maximum(),
	requestFingerprint = fingerprint,
) => ({ operationId, requestFingerprint, maximum: amount });
function deferred() {
	let resolve;
	const promise = new Promise((yes) => {
		resolve = yes;
	});
	return { promise, resolve };
}
function storage() {
	const records = new Map(),
		writes = [];
	return {
		records,
		writes,
		async createExclusive(record) {
			if (records.has(record.operationId)) return "collision";
			records.set(record.operationId, structuredClone(record));
			writes.push(record);
			return "created";
		},
		async update(record, previous) {
			assert.equal(records.get(record.operationId)?.revision, previous);
			assert.equal(record.revision, previous + 1);
			records.set(record.operationId, structuredClone(record));
			writes.push(record);
		},
	};
}
function fixture(overrides = {}) {
	const durable = overrides.durable ?? storage(),
		stopped = new AbortController(),
		owner = {};
	let current = true;
	const options = {
		owner,
		epoch: 3,
		parentId: "parent",
		caps: caps(),
		stopped: stopped.signal,
		assertLive(actualOwner, epoch) {
			assert.equal(actualOwner, owner);
			assert.equal(epoch, 3);
			assert.ok(current, "owner no longer live");
		},
		createExclusive: durable.createExclusive,
		update: durable.update,
		...overrides,
	};
	delete options.durable;
	const budget = createGoalExecutionBudget(options);
	return {
		budget,
		options,
		stopped,
		durable,
		setCurrent(value) {
			current = value;
		},
	};
}

test("budget operation bound defaults to GOAL_MAX_EVENTS and can only be narrowed", () => {
	for (const maximumOperations of [0, -0, -1, 1.5, Infinity, NaN, GOAL_MAX_EVENTS + 1])
		assert.throws(() => fixture({ maximumOperations }));
	assert.equal(fixture().budget.capacity.maximumOperations, GOAL_MAX_EVENTS);
});

test("immediate stop joins original budget creation and durably retains UNKNOWN charges", async () => {
	const f = fixture(), b = f.budget;
	const pending = b.reserve(b.parent, request("one"));
	const rejected = assert.rejects(pending, /stopped/);
	const stopping = b.stop();
	assert.equal(b.stop(), stopping);
	await stopping; await rejected;
	assert.equal(f.durable.records.get("one").phase, "unknown");
	assert.equal(f.durable.records.get("one").revision, 1);
	assert.deepEqual(b.account(b.parent).charged, maximum());
});

test("budget lifetime operation capacity rejects before charging, preserving original completion and IDs", async () => {
	const f = fixture({ maximumOperations: 1 }), b = f.budget;
	const pending = b.reserve(b.parent, request("one"));
	assert.throws(() => b.reserve(b.parent, request("two")), /operation capacity/);
	assert.deepEqual(b.account(b.parent).charged, maximum());
	const token = await pending;
	await b.start(token); await b.settle(token, { kind: "known", usage: usage() });
	assert.throws(() => b.reserve(b.parent, request("two")), /operation capacity/);
	assert.equal(await b.reserve(b.parent, request("one")), token);
	assert.equal(b.status(token).phase, "settled");
	assert.deepEqual(b.capacity, { maximumOperations: 1, admittedOperations: 1 });
	assert.equal(f.durable.records.size, 1);
});

test("R2: refused async budget assertion is observed under strict rejection handling", () => {
	const child = spawnSync(process.execPath, ["--unhandled-rejections=strict", "--input-type=module", "-e", `
		import assert from "node:assert/strict";
		import { createGoalExecutionBudget } from ${JSON.stringify(pathToFileURL(join(build, "goal-execution-budget.js")).href)};
		let creates = 0;
		const budget = createGoalExecutionBudget({
			owner: {}, epoch: 1, parentId: "parent", stopped: new AbortController().signal,
			caps: {requests: 10, tokens: 100, tools: 10, jobs: 10, concurrency: 2},
			assertLive: async () => { throw new Error("rejected async budget authority"); },
			createExclusive: async () => { creates++; return "created"; }, update: async () => {},
		});
		assert.throws(() => budget.reserve(budget.parent, {operationId: "op", requestFingerprint: "a".repeat(64),
			maximum: {requests: 1, tokens: 1, tools: 1, jobs: 1, concurrency: 1}}), /must be synchronous/);
		await new Promise(setImmediate);
		assert.equal(creates, 0);
	`], { encoding: "utf8" });
	assert.equal(child.status, 0, child.stderr || child.error?.message);
});

test("finite safe-integer caps and explicit qualified cost units only; no prices are inferred", () => {
	for (const bad of [-1, -0, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
		assert.throws(() => fixture({ caps: caps({ tokens: bad }) }));
	assert.throws(
		() => fixture({ caps: caps({ costUnits: 1 }) }),
		/unknown\/missing key/,
	);
	assert.throws(
		() => fixture({ costQualification: "host-qualified/v1" }),
		/unknown\/missing key/,
	);
	const { budget } = fixture({
		costQualification: "host-qualified/v1",
		caps: caps({ costUnits: 20 }),
	});
	assert.throws(
		() => budget.reserve(budget.parent, request("missing-cost")),
		/unknown\/missing key/,
	);
	assert.throws(() =>
		budget.reserve(
			budget.parent,
			request("fraction", maximum({ costUnits: 0.1 })),
		),
	);
	assert.throws(() =>
		budget.reserve(
			budget.parent,
			request("zero-request", maximum({ requests: 0, costUnits: 1 })),
		),
	);
});

test("original parent accounting cannot be replaced or reopened under the same host identity", async () => {
	const f = fixture();
	assert.throws(
		() => createGoalExecutionBudget(f.options),
		/already registered/,
	);
	await f.budget.stop();
	assert.throws(
		() => createGoalExecutionBudget({ ...f.options, epoch: 4 }),
		/cannot reopen/,
	);
});

test("simultaneous sibling trial/agent allocations charge parent synchronously before durable awaits", async () => {
	const gate = deferred(),
		entered = deferred(),
		durable = storage();
	let creates = 0;
	const { budget } = fixture({
		caps: caps({ concurrency: 1 }),
		async createExclusive(record) {
			creates++;
			entered.resolve();
			await gate.promise;
			return durable.createExclusive(record);
		},
	});
	const trialA = budget.createTrial("trial-a", caps({ concurrency: 1 }));
	const trialB = budget.createTrial("trial-b", caps({ concurrency: 1 }));
	const agentA = budget.createAgent(trialA, "agent", caps({ concurrency: 1 }));
	const agentB = budget.createAgent(trialB, "agent", caps({ concurrency: 1 }));
	const a = budget.reserve(agentA, request("a"));
	assert.equal(budget.account(budget.parent).charged.concurrency, 1);
	assert.equal(budget.account(trialA).charged.tokens, 20);
	assert.equal(budget.account(agentA).charged.tokens, 20);
	assert.throws(() => budget.reserve(agentB, request("b")), /exhausted/);
	assert.equal(budget.account(trialB).charged.concurrency, 0);
	await entered.promise;
	assert.equal(creates, 1);
	gate.resolve();
	const reservation = await a;
	assert.equal(budget.status(reservation).phase, "reserved");
});

test("all dimensions and ancestor sums are checked without safe-integer overflow", async () => {
	for (const dimension of [
		"requests",
		"tokens",
		"tools",
		"jobs",
		"concurrency",
	]) {
		const { budget } = fixture({ caps: caps({ [dimension]: 1 }) });
		const amount = maximum({ [dimension]: 1 });
		await budget.reserve(budget.parent, request("a", amount));
		assert.throws(
			() => budget.reserve(budget.parent, request("b", amount)),
			/exhausted/,
		);
		assert.equal(budget.account(budget.parent).charged[dimension], 1);
	}
	const { budget } = fixture({
		caps: caps({ tokens: Number.MAX_SAFE_INTEGER }),
	});
	await budget.reserve(
		budget.parent,
		request("huge", maximum({ tokens: Number.MAX_SAFE_INTEGER })),
	);
	assert.throws(
		() => budget.reserve(budget.parent, request("overflow")),
		/exhausted/,
	);
	assert.equal(
		budget.account(budget.parent).charged.tokens,
		Number.MAX_SAFE_INTEGER,
	);
});

test("original scopes cannot be cloned, reparented, duplicated or rebuilt from serialized records", async () => {
	const f = fixture(),
		b = f.budget;
	const trial = b.createTrial("trial", caps()),
		agent = b.createAgent(trial, "agent", caps());
	assert.throws(() => b.createTrial("trial", caps()), /already exists/);
	assert.throws(() => b.createAgent(trial, "agent", caps()), /already exists/);
	assert.throws(
		() => b.createAgent(agent, "nested", caps()),
		/requires original trial/,
	);
	assert.throws(
		() => b.createTrial("large", caps({ tokens: 101 })),
		/exceeds parent/,
	);
	for (const forged of [
		structuredClone(agent),
		JSON.parse(JSON.stringify(agent)),
		{ ...agent },
		{},
	])
		assert.throws(() => b.reserve(forged, request("forgery")), /untrusted scope/);
	const reservation = await b.reserve(agent, request("real"));
	for (const forged of [
		structuredClone(reservation),
		JSON.parse(JSON.stringify(reservation)),
		f.durable.records.get("real"),
	])
		await assert.rejects(b.start(forged), /untrusted reservation/);
	assert.equal(b.status(reservation).phase, "reserved");
});

test("same in-memory reservation is idempotent data, not a second allocation or reusable effect gate", async () => {
	const { budget, durable } = fixture();
	const input = request("same");
	const a = budget.reserve(budget.parent, input),
		duplicate = budget.reserve(budget.parent, structuredClone(input));
	assert.equal(a, duplicate);
	const reservation = await a;
	assert.equal(budget.account(budget.parent).charged.tokens, 20);
	await budget.start(reservation);
	await budget.settle(reservation, { kind: "known", usage: usage() });
	assert.equal(budget.status(reservation).phase, "settled");
	assert.equal(durable.records.get("same").phase, "settled");
	assert.equal(await budget.reserve(budget.parent, input), reservation);
	const before = budget.account(budget.parent).charged;
	await assert.rejects(budget.start(reservation), /cannot start twice/);
	assert.deepEqual(budget.account(budget.parent).charged, before);
});

test("operation ID collision across fingerprints or scopes retains all charges and closes effects", async () => {
	for (const changedScope of [false, true]) {
		const { budget } = fixture();
		const trial = budget.createTrial("trial", caps());
		const reservation = await budget.reserve(budget.parent, request("same"));
		assert.throws(
			() =>
				budget.reserve(
					changedScope ? trial : budget.parent,
					request("same", maximum(), changedScope ? fingerprint : "b".repeat(64)),
				),
			/collision/,
		);
		assert.equal(budget.status(reservation).phase, "unknown");
		assert.equal(budget.account(budget.parent).charged.tokens, 20);
		await assert.rejects(budget.start(reservation), /UNKNOWN/);
		assert.throws(() => budget.reserve(budget.parent, request("new")), /UNKNOWN/);
	}
});

test("exclusive-create ambiguity or fresh-coordinator collision never refunds/reconstructs authority", async () => {
	for (const createExclusive of [
		async () => "collision",
		async () => {
			throw new Error("write may exist");
		},
	]) {
		const { budget } = fixture({ createExclusive });
		await assert.rejects(budget.reserve(budget.parent, request("one")));
		assert.equal(budget.account(budget.parent).charged.tokens, 20);
		assert.equal(budget.account(budget.parent).charged.concurrency, 1);
		assert.throws(() => budget.reserve(budget.parent, request("two")), /UNKNOWN/);
	}
	const durable = storage(),
		original = fixture({ durable });
	await original.budget.reserve(original.budget.parent, request("one"));
	const fresh = fixture({ durable });
	await assert.rejects(
		fresh.budget.reserve(fresh.budget.parent, request("one")),
		/durable collision/,
	);
	assert.throws(
		() => fresh.budget.reserve(fresh.budget.parent, request("different")),
		/UNKNOWN/,
	);
	assert.equal(fresh.budget.account(fresh.budget.parent).charged.concurrency, 1);
});

test("known durable outcome releases only unused maximum and concurrency, charges actual to every ancestor", async () => {
	const { budget } = fixture({ caps: caps({ concurrency: 1 }) });
	const trial = budget.createTrial("trial", caps({ concurrency: 1 }));
	const agent = budget.createAgent(trial, "agent", caps({ concurrency: 1 }));
	const reservation = await budget.reserve(agent, request("one"));
	await budget.start(reservation);
	await budget.settle(reservation, { kind: "known", usage: usage() });
	for (const scope of [budget.parent, trial, agent])
		assert.deepEqual(budget.account(scope).charged, {
			...usage(),
			concurrency: 0,
		});
	const second = await budget.reserve(agent, request("two"));
	assert.equal(budget.status(second).phase, "reserved");
	assert.equal(budget.account(budget.parent).charged.requests, 2);
});

test("each dispatch must recheck running accounting; UNKNOWN cannot be hidden by an earlier start promise", async () => {
	const { budget } = fixture();
	const reservation = await budget.reserve(budget.parent, request("one"));
	assert.throws(() => budget.assertRunning(reservation), /not running/);
	await budget.start(reservation);
	assert.doesNotThrow(() => budget.assertRunning(reservation));
	await budget.markUnknown(reservation);
	assert.throws(() => budget.assertRunning(reservation), /UNKNOWN/);
});

test("qualified cost reservation and observed usage use the same explicit finite unit basis", async () => {
	const { budget, durable } = fixture({
		caps: caps({ costUnits: 10 }),
		costQualification: "qualified-table-hash/v1",
	});
	const reservation = await budget.reserve(
		budget.parent,
		request("one", maximum({ costUnits: 8 })),
	);
	assert.throws(
		() =>
			budget.reserve(budget.parent, request("two", maximum({ costUnits: 3 }))),
		/exhausted/,
	);
	await budget.start(reservation);
	await budget.settle(reservation, {
		kind: "known",
		usage: usage({ costUnits: 6 }),
	});
	assert.equal(budget.account(budget.parent).charged.costUnits, 6);
	assert.equal(
		durable.records.get("one").costQualification,
		"qualified-table-hash/v1",
	);
	assert.equal(durable.records.get("one").maximum.costUnits, 8);
});

test("uncertain settlement publication cannot free capacity while pending or after failure", async () => {
	const gate = deferred(),
		entered = deferred();
	const { budget } = fixture({
		caps: caps({ concurrency: 1 }),
		async update(record) {
			if (record.phase === "settled") {
				entered.resolve();
				await gate.promise;
				throw new Error("ambiguous settlement");
			}
		},
	});
	const reservation = await budget.reserve(budget.parent, request("one"));
	await budget.start(reservation);
	const settling = budget.settle(reservation, { kind: "known", usage: usage() });
	await entered.promise;
	assert.equal(budget.status(reservation).phase, "settling");
	assert.throws(
		() => budget.reserve(budget.parent, request("two")),
		/exhausted/,
	);
	assert.equal(budget.account(budget.parent).charged.tokens, 20);
	gate.resolve();
	await assert.rejects(settling, /ambiguous/);
	assert.equal(budget.status(reservation).phase, "unknown");
	assert.equal(budget.account(budget.parent).charged.concurrency, 1);
	assert.equal(budget.account(budget.parent).charged.tokens, 20);
	await assert.rejects(
		budget.settle(reservation, { kind: "known", usage: usage() }),
		/UNKNOWN/,
	);
	assert.throws(() => budget.reserve(budget.parent, request("two")), /UNKNOWN/);
});

test("even successful settlement publication cannot refund after original currentness is lost", async () => {
	let f;
	f = fixture({
		async update(record) {
			if (record.phase === "settled") f.setCurrent(false);
		},
	});
	const b = f.budget,
		reservation = await b.reserve(b.parent, request("one"));
	await b.start(reservation);
	await assert.rejects(
		b.settle(reservation, { kind: "known", usage: usage() }),
		/no longer live/,
	);
	assert.equal(b.status(reservation).phase, "unknown");
	assert.deepEqual(b.account(b.parent).charged, maximum());
});

test("duplicate starts cannot return two effect permissions, and uncertain start publication fences everything", async () => {
	const gate = deferred(),
		entered = deferred();
	const { budget } = fixture({
		async update() {
			entered.resolve();
			await gate.promise;
		},
	});
	const reservation = await budget.reserve(budget.parent, request("one"));
	const start = budget.start(reservation);
	await entered.promise;
	await assert.rejects(budget.start(reservation), /twice/);
	gate.resolve();
	await assert.rejects(start, /UNKNOWN/);
	assert.equal(budget.account(budget.parent).charged.concurrency, 1);

	const f = fixture({
		async update() {
			throw new Error("start uncertain");
		},
	});
	const r = await f.budget.reserve(f.budget.parent, request("one"));
	await assert.rejects(f.budget.start(r), /uncertain/);
	assert.equal(f.budget.status(r).phase, "unknown");
	assert.throws(
		() => f.budget.reserve(f.budget.parent, request("two")),
		/UNKNOWN/,
	);
});

test("uncertain outcomes, invalid actual usage and observed overages retain the full reservation", async () => {
	for (const outcome of [
		{ kind: "unknown" },
		{ kind: "known", usage: usage({ tokens: 21 }) },
		{ kind: "known", usage: usage({ tokens: -1 }) },
		{ kind: "known", usage: { ...usage(), concurrency: 0 } },
	]) {
		const { budget } = fixture();
		const reservation = await budget.reserve(budget.parent, request("one"));
		await budget.start(reservation);
		await assert.rejects(budget.settle(reservation, outcome));
		assert.equal(budget.status(reservation).phase, "unknown");
		assert.deepEqual(budget.account(budget.parent).charged, maximum());
	}
});

test("UNKNOWN and stop retain reservations, invalidate siblings and cannot be cleared by later known output", async () => {
	const { budget } = fixture();
	const a = await budget.reserve(budget.parent, request("a"));
	const b = await budget.reserve(budget.parent, request("b"));
	await budget.start(a);
	await budget.markUnknown(a);
	assert.equal(budget.status(a).phase, "unknown");
	assert.equal(budget.status(b).phase, "unknown");
	await assert.rejects(
		budget.settle(a, { kind: "known", usage: usage() }),
		/UNKNOWN/,
	);
	assert.equal(budget.account(budget.parent).charged.concurrency, 2);

	const f = fixture();
	const r = await f.budget.reserve(f.budget.parent, request("one"));
	f.stopped.abort();
	assert.equal(f.budget.status(r).phase, "unknown");
	assert.equal(f.budget.account(f.budget.parent).charged.concurrency, 1);
	await assert.rejects(f.budget.start(r), /stopped/);
});

test("stop during durable create cannot reopen admission on late success", async () => {
	const gate = deferred(),
		entered = deferred(),
		durable = storage();
	const { budget } = fixture({
		async createExclusive(record) {
			entered.resolve();
			await gate.promise;
			return durable.createExclusive(record);
		},
		update: durable.update,
	});
	const pending = budget.reserve(budget.parent, request("one"));
	const rejected = assert.rejects(pending, /stopped/);
	await entered.promise;
	const stopping = budget.stop();
	let stopped = false;
	void stopping.then(() => { stopped = true; });
	await Promise.resolve();
	assert.equal(stopped, false, "stop must join admitted creation");
	gate.resolve();
	await stopping; await rejected;
	assert.equal(durable.records.get("one").phase, "unknown");
	assert.equal(budget.account(budget.parent).charged.tokens, 20);
	assert.throws(() => budget.reserve(budget.parent, request("two")), /stopped/);
});

test("stop never updates a colliding or ambiguous pending budget creation", async () => {
	for (const kind of ["collision", "rejected"]) {
		const gate = deferred(), entered = deferred();
		let updates = 0;
		const f = fixture({ async createExclusive() {
			entered.resolve(); await gate.promise;
			if (kind === "collision") return "collision";
			throw new Error("create may have committed");
		}, async update() { updates++; } });
		const pending = f.budget.reserve(f.budget.parent, request("one"));
		const rejected = assert.rejects(pending, /durable collision|may have committed/);
		await entered.promise;
		const stopping = f.budget.stop();
		gate.resolve(); await stopping; await rejected;
		assert.equal(updates, 0, kind);
		assert.deepEqual(f.budget.account(f.budget.parent).charged, maximum());
		assert.throws(() => f.budget.reserve(f.budget.parent, request("two")), /stopped/);
	}
});

test("failed budget stop publication still joins other admitted creations before rejecting", async () => {
	const gate = deferred(), entered = deferred(), failedWrite = deferred(), durable = storage();
	const f = fixture({ async createExclusive(record) {
		if (record.operationId === "pending") { entered.resolve(); await gate.promise; }
		return durable.createExclusive(record);
	}, async update(record, previous) {
		if (record.operationId === "owned") { failedWrite.resolve(); throw new Error("stop publication uncertain"); }
		return durable.update(record, previous);
	} });
	await f.budget.reserve(f.budget.parent, request("owned"));
	const pending = f.budget.reserve(f.budget.parent, request("pending"));
	const refused = assert.rejects(pending, /stopped/);
	await entered.promise;
	const stopping = f.budget.stop(), rejected = assert.rejects(stopping, /stop publication uncertain/);
	let completed = false;
	void stopping.then(() => { completed = true; }, () => { completed = true; });
	await failedWrite.promise; await new Promise(setImmediate);
	const premature = completed;
	gate.resolve(); await rejected; await refused;
	assert.equal(premature, false, "one failure cannot detach another admitted creation");
	assert.equal(durable.records.get("pending").phase, "unknown");
	assert.equal(f.budget.account(f.budget.parent).charged.tokens, 40);
});

test("pending budget create cannot hide failed stop publication or release charges", async () => {
	const gate = deferred(), entered = deferred();
	const f = fixture({ async createExclusive() {
		entered.resolve(); await gate.promise; return "created";
	}, async update() { throw new Error("terminal publication uncertain"); } });
	const pending = f.budget.reserve(f.budget.parent, request("one"));
	const refused = assert.rejects(pending, /stopped/);
	await entered.promise;
	const rejected = assert.rejects(f.budget.stop(), /terminal publication uncertain/);
	gate.resolve(); await refused; await rejected;
	assert.deepEqual(f.budget.account(f.budget.parent).charged, maximum());
});

test("ambiguous boolean publication retains charges and repeated stop waits for its original write", async () => {
	const f = fixture({ update: async () => false });
	const reservation = await f.budget.reserve(f.budget.parent, request("one"));
	await assert.rejects(f.budget.start(reservation), /must resolve void/);
	assert.equal(f.budget.status(reservation).phase, "unknown");
	assert.deepEqual(f.budget.account(f.budget.parent).charged, maximum());

	const entered = deferred(),
		gate = deferred();
	const g = fixture({
		async update() {
			entered.resolve();
			await gate.promise;
		},
	});
	await g.budget.reserve(g.budget.parent, request("one"));
	const a = g.budget.stop(),
		b = g.budget.stop();
	assert.equal(a, b);
	await entered.promise;
	gate.resolve();
	await a;
});

test("failed original-owner currentness is permanently UNKNOWN, not a temporary boolean pause", async () => {
	const f = fixture();
	const reservation = await f.budget.reserve(f.budget.parent, request("one"));
	f.setCurrent(false);
	await assert.rejects(f.budget.start(reservation), /no longer live/);
	f.setCurrent(true);
	assert.throws(
		() => f.budget.reserve(f.budget.parent, request("two")),
		/UNKNOWN/,
	);
	assert.equal(f.budget.account(f.budget.parent).charged.tokens, 20);
});
