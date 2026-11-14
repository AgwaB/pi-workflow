import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const build = resolve(
	process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit",
);
const { createGoalExecutionSession, goalExecutionRequestFingerprint } =
	await import(pathToFileURL(join(build, "goal-execution-session.js")));
const { GOAL_MAX_EVENTS } = await import(pathToFileURL(join(build, "goal-json.js")));
const hash = (character) => character.repeat(64);
const candidateHash = hash("a"),
	profileHash = hash("b"),
	snapshotHash = hash("c");
const identity = (request) => ({
	operationId: request.operationId,
	requestFingerprint: request.requestFingerprint,
});
function request(
	operationId = "operation",
	profileId = "offline",
	expectedCandidateHash = candidateHash,
) {
	const submission = { operationId, profileId, expectedCandidateHash };
	return {
		...submission,
		requestFingerprint: goalExecutionRequestFingerprint(submission),
	};
}
function deferred() {
	let resolve, reject;
	const promise = new Promise((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}
function storage() {
	const records = new Map(),
		writes = [];
	return {
		records,
		writes,
		async createExclusive(record) {
			if (records.has(record.request.operationId)) return "collision";
			records.set(record.request.operationId, structuredClone(record));
			writes.push(record);
			return "created";
		},
		async update(record, previous) {
			assert.equal(
				records.get(record.request.operationId)?.revision,
				previous,
				"host durable CAS",
			);
			assert.equal(record.revision, previous + 1);
			records.set(record.request.operationId, structuredClone(record));
			writes.push(record);
		},
	};
}
// This is an offline host-port fixture, NOT a production UI or proof of human consent.
function fixture(overrides = {}) {
	const durable = overrides.durable ?? storage();
	const owner = {},
		origin = {},
		stop = new AbortController();
	const seen = { captures: 0, effects: 0, prompts: [], signals: [] };
	let current = true,
		ownerCurrent = true;
	const options = {
		ownerId: "original-host",
		owner,
		epoch: 3,
		stopped: stop.signal,
		profiles: [
			{ id: "offline", kind: "offline", profileHash },
			{ id: "paid", kind: "paid", profileHash },
		],
		assertLive(actualOwner, epoch) {
			assert.equal(actualOwner, owner);
			assert.equal(epoch, 3);
			assert.ok(ownerCurrent, "owner stale");
		},
		async captureSnapshot(_request, _profile, signal) {
			seen.captures++;
			seen.signals.push(signal);
			return { candidateHash, profileHash, snapshotHash };
		},
		async assertSnapshotCurrent() {
			assert.ok(current, "snapshot changed");
		},
		assertOfflineAuthority() {},
		presentApproval(prompt, capability) {
			seen.prompts.push({ prompt, capability });
		},
		async driver(input) {
			seen.effects++;
			seen.signals.push(input.signal);
			return { kind: "known", output: { receipt: "host-data", approved: true } };
		},
		createExclusive: durable.createExclusive,
		update: durable.update,
		...overrides,
	};
	delete options.durable;
	const session = createGoalExecutionSession(options);
	return {
		session,
		options,
		owner,
		origin,
		stop,
		seen,
		durable,
		setCurrent(value) {
			current = value;
		},
		setOwnerCurrent(value) {
			ownerCurrent = value;
		},
	};
}
async function waiting(f, input = request("operation", "paid")) {
	await f.session.request(input, f.origin);
	f.session.acknowledgeSubmission(f.origin, identity(input));
	assert.equal(
		(await f.session.advance(identity(input))).phase,
		"waiting-approval",
	);
	return input;
}
async function offered(f) {
	const input = await waiting(f);
	await f.session.offerApproval(identity(input));
	return { input, capability: f.seen.prompts[0].capability };
}

test("session operation bound defaults to GOAL_MAX_EVENTS and can only be narrowed", () => {
	for (const maximumOperations of [0, -0, -1, 1.5, Infinity, NaN, GOAL_MAX_EVENTS + 1])
		assert.throws(() => fixture({ maximumOperations }));
	assert.equal(fixture().session.capacity.maximumOperations, GOAL_MAX_EVENTS);
});

test("immediate stop joins the original creation and flushes durable revocation", async () => {
	const f = fixture(), input = request();
	const reserved = f.session.request(input, f.origin), stopping = f.session.stop();
	assert.equal(f.session.stop(), stopping);
	await stopping;
	assert.equal((await reserved).phase, "revoked");
	assert.equal(f.durable.records.get(input.operationId).phase, "revoked");
	assert.equal(f.durable.records.get(input.operationId).revision, 1);
	assert.equal(f.seen.captures, 0); assert.equal(f.seen.prompts.length, 0); assert.equal(f.seen.effects, 0);
});

for (const site of ["assertLive", "assertOfflineAuthority"])
	test(`rejecting async ${site} is observed but never accepted as synchronous authority`, () => {
		const child = spawnSync(process.execPath, ["--unhandled-rejections=strict", "--input-type=module", "-e", `
			import assert from "node:assert/strict";
			import { createGoalExecutionSession, goalExecutionRequestFingerprint } from ${JSON.stringify(pathToFileURL(join(build, "goal-execution-session.js")).href)};
			const site = ${JSON.stringify(site)}, hash = "a".repeat(64);
			let effects = 0, prompts = 0, creates = 0;
			const options = {
				owner: {}, ownerId: "host", epoch: 1, stopped: new AbortController().signal,
				profiles: [{id: "offline", kind: "offline", profileHash: hash}],
				assertLive() {}, assertOfflineAuthority() {},
				captureSnapshot: async () => ({candidateHash: hash, profileHash: hash, snapshotHash: hash}),
				assertSnapshotCurrent: async () => {}, presentApproval() { prompts++; },
				driver: async () => { effects++; return {kind: "known", output: null}; },
				createExclusive: async () => { creates++; return "created"; }, update: async () => {},
				[site]: async () => { throw new Error("rejected async authority"); },
			};
			const session = createGoalExecutionSession(options);
			const submission = {operationId: "op", profileId: "offline", expectedCandidateHash: hash};
			const input = {...submission, requestFingerprint: goalExecutionRequestFingerprint(submission)};
			if (site === "assertLive") {
				assert.throws(() => session.request(input, {}), /must be synchronous/);
				assert.equal(creates, 0);
			} else {
				const origin = {};
				await session.request(input, origin);
				const key = {operationId: input.operationId, requestFingerprint: input.requestFingerprint};
				session.acknowledgeSubmission(origin, key);
				assert.equal((await session.advance(key)).phase, "unknown");
			}
			await new Promise(setImmediate);
			assert.equal(effects, 0); assert.equal(prompts, 0);
		`], { encoding: "utf8" });
		assert.equal(child.status, 0, child.stderr || child.error?.message);
	});

test("session lifetime capacity rejects new IDs without fencing or evicting originals", async () => {
	const f = fixture({ maximumOperations: 1 }), first = request("first"), next = request("next");
	const reserved = f.session.request(first, f.origin);
	assert.throws(() => f.session.request(next, f.origin), /operation capacity/);
	await reserved; f.session.acknowledgeSubmission(f.origin, identity(first));
	assert.equal((await f.session.advance(identity(first))).phase, "settled");
	assert.throws(() => f.session.request(next, f.origin), /operation capacity/);
	assert.equal((await f.session.request(first, {})).phase, "settled");
	assert.deepEqual(f.session.capacity, { maximumOperations: 1, admittedOperations: 1 });
	assert.equal(f.durable.records.size, 1); assert.equal(f.seen.effects, 1);
});

test("original coordinator identity cannot be replaced or reopened after stop", async () => {
	const f = fixture();
	assert.throws(
		() => createGoalExecutionSession(f.options),
		/already registered/,
	);
	await f.session.stop();
	assert.throws(() => createGoalExecutionSession(f.options), /cannot reopen/);
});

test("request only reserves durably; capture and effect are outside request and behind original ACK", async () => {
	const gate = deferred(),
		entered = deferred();
	const durable = storage();
	let creates = 0;
	const f = fixture({
		createExclusive: async (record) => {
			creates++;
			entered.resolve();
			await gate.promise;
			return durable.createExclusive(record);
		},
		update: durable.update,
	});
	const input = request(),
		key = identity(input);
	const first = f.session.request(input, f.origin);
	const duplicate = f.session.request(structuredClone(input), {});
	await entered.promise;
	assert.equal(creates, 1);
	assert.equal(f.seen.captures, 0);
	assert.equal(f.seen.effects, 0);
	assert.throws(
		() => f.session.acknowledgeSubmission(f.origin, key),
		/ACK not current/,
	);
	// A premature host ACK attempt fences this reservation rather than allowing recovery.
	gate.resolve();
	assert.equal((await first).phase, "unknown");
	assert.equal((await duplicate).phase, "unknown");
	assert.equal((await f.session.advance(key)).phase, "unknown");
	assert.equal(f.seen.effects, 0);
});

test("completed capture without ACK cannot release; duplicate in-memory requests never rerun", async () => {
	const f = fixture(),
		input = request(),
		key = identity(input);
	assert.equal((await f.session.request(input, f.origin)).phase, "requested");
	assert.equal(f.seen.captures, 0);
	assert.equal(f.seen.effects, 0);
	const a = f.session.advance(key),
		b = f.session.advance(key);
	assert.equal(a, b);
	assert.equal((await a).phase, "capturing");
	assert.equal(f.seen.captures, 1);
	assert.equal(f.seen.effects, 0);
	assert.throws(
		() => f.session.acknowledgeSubmission({ ...f.origin }, key),
		/original authenticated peer/,
	);
	f.session.acknowledgeSubmission(f.origin, key);
	assert.equal((await f.session.advance(key)).phase, "settled");
	assert.equal((await f.session.request(input, {})).phase, "settled");
	assert.equal((await f.session.advance(key)).phase, "settled");
	assert.equal(f.seen.captures, 1);
	assert.equal(f.seen.effects, 1);
	assert.deepEqual(f.session.result(key), {
		approved: true,
		receipt: "host-data",
	});
	assert.ok(Object.isFrozen(f.session.result(key)));
	assert.equal(f.session.acknowledgeSubmission(f.origin, key).phase, "settled");
});

test("strict request data cannot carry an ACK, approval, profile kind or wrong fingerprint", () => {
	const f = fixture(),
		input = request();
	for (const bad of [
		{ ...input, approved: true },
		{ ...input, acknowledged: true },
		{ ...input, kind: "offline" },
		{ ...input, requestFingerprint: hash("d") },
	])
		assert.throws(() => f.session.request(bad, f.origin));
	assert.equal(f.durable.records.size, 0);
	assert.equal(f.seen.effects, 0);
});

test("same operation ID with a changed commitment fences rather than replaces the original", async () => {
	const f = fixture(),
		input = request();
	await f.session.request(input, f.origin);
	const changed = request("operation", "paid");
	assert.throws(() => f.session.request(changed, f.origin), /collision/);
	assert.equal((await f.session.advance(identity(input))).phase, "unknown");
	assert.throws(() => f.session.request(request("new"), f.origin), /UNKNOWN/);
	assert.equal(f.seen.captures, 0);
});

test("a colliding request cannot read an old settled result under a different fingerprint", async () => {
	const f = fixture(),
		input = request(),
		key = identity(input);
	await f.session.request(input, f.origin);
	f.session.acknowledgeSubmission(f.origin, key);
	assert.equal((await f.session.advance(key)).phase, "settled");
	assert.throws(
		() => f.session.request(request("operation", "paid"), f.origin),
		/collision/,
	);
	assert.equal(
		(await f.session.request(input, f.origin)).phase,
		"settled",
		"original result remains readable data",
	);
	assert.equal(f.seen.effects, 1);
});

test("fresh coordinators deny durable evidence, including serialized approved records", async () => {
	const durable = storage(),
		f = fixture({ durable }),
		input = request(),
		key = identity(input);
	await f.session.request(input, f.origin);
	const record = durable.records.get(input.operationId);
	durable.records.set(input.operationId, {
		...record,
		phase: "approved",
		acknowledged: true,
		snapshot: { candidateHash, profileHash, snapshotHash },
	});
	const fresh = fixture({ durable });
	assert.equal(
		(await fresh.session.request(input, fresh.origin)).phase,
		"unknown",
	);
	assert.equal((await fresh.session.advance(key)).phase, "unknown");
	assert.throws(
		() =>
			fresh.session.decideApproval(JSON.parse(JSON.stringify(record)), "approve"),
		/untrusted/,
	);
	assert.equal(fresh.seen.effects, 0);
	assert.equal(fresh.seen.captures, 0);
});

test("paid release needs the original UI capability; clones, serialized data and cross-owner tokens fail", async () => {
	const f = fixture(),
		{ input, capability } = await offered(f),
		key = identity(input);
	assert.equal(f.seen.effects, 0);
	assert.equal((await f.session.advance(key)).phase, "waiting-approval");
	for (const forged of [
		{ ...capability },
		structuredClone(capability),
		JSON.parse(JSON.stringify(capability)),
		true,
		{ approved: true },
		f.seen.prompts[0].prompt,
	])
		assert.throws(() => f.session.decideApproval(forged, "approve"), /untrusted/);
	const other = fixture();
	assert.throws(
		() => other.session.decideApproval(capability, "approve"),
		/untrusted/,
	);
	const decision = f.session.decideApproval(capability, "approve");
	assert.throws(
		() => f.session.decideApproval(capability, "approve"),
		/consumed/,
	);
	assert.equal((await decision).phase, "approved");
	assert.equal(f.seen.effects, 0, "decision does not execute the driver");
	assert.throws(() => f.session.offerApproval(key), /not offerable/);
	f.options.driver = async () => {
		throw new Error("mutable options must not replace fixed driver");
	};
	assert.equal((await f.session.advance(key)).phase, "settled");
	assert.equal(f.seen.effects, 1);
	assert.throws(
		() => f.session.decideApproval(f.session.result(key), "approve"),
		/untrusted/,
	);
	assert.ok(
		f.durable.writes.every((record) => !Object.hasOwn(record, "capability")),
	);
});

test("approval is consumed before a suspended currentness check and cannot run while publication is pending", async () => {
	const gate = deferred(),
		publishing = deferred();
	const durable = storage();
	const f = fixture({
		durable,
		async update(record, previous) {
			if (record.phase === "approved") {
				publishing.resolve();
				await gate.promise;
			}
			await durable.update(record, previous);
		},
	});
	const { input, capability } = await offered(f),
		key = identity(input);
	const decision = f.session.decideApproval(capability, "approve");
	assert.throws(
		() => f.session.decideApproval(capability, "approve"),
		/consumed/,
	);
	await publishing.promise;
	await f.session.advance(key);
	assert.equal(f.seen.effects, 0);
	gate.resolve();
	assert.equal((await decision).phase, "approved");
	assert.equal((await f.session.advance(key)).phase, "settled");
});

test("denial never releases effects; failed decision publication latches UNKNOWN without returning capability", async () => {
	for (const decision of ["approve", "deny"]) {
		const f = fixture({
			async update(record) {
				if (record.phase === "approved" || record.phase === "denied")
					throw new Error("uncertain durable decision");
			},
		});
		const { input, capability } = await offered(f);
		assert.equal(
			(await f.session.decideApproval(capability, decision)).phase,
			"unknown",
		);
		assert.throws(
			() => f.session.decideApproval(capability, "approve"),
			/consumed/,
		);
		assert.equal((await f.session.advance(identity(input))).phase, "unknown");
		assert.equal(f.seen.effects, 0);
	}
	const denied = fixture(),
		{ input, capability } = await offered(denied);
	assert.equal(
		(await denied.session.decideApproval(capability, "deny")).phase,
		"denied",
	);
	assert.equal((await denied.session.advance(identity(input))).phase, "denied");
	assert.equal(denied.seen.effects, 0);
});

test("changed snapshot or owner epoch cannot revive approval after currentness fails", async () => {
	for (const stale of [
		(f) => f.setCurrent(false),
		(f) => f.setOwnerCurrent(false),
	]) {
		const f = fixture(),
			{ input, capability } = await offered(f);
		stale(f);
		assert.equal(
			(await f.session.decideApproval(capability, "approve")).phase,
			"unknown",
		);
		f.setCurrent(true);
		f.setOwnerCurrent(true);
		assert.throws(
			() => f.session.decideApproval(capability, "approve"),
			/consumed/,
		);
		assert.equal((await f.session.advance(identity(input))).phase, "unknown");
		assert.equal(f.seen.effects, 0);
	}
});

test("approval cannot survive post-publication currentness loss or stop before launch", async () => {
	let changed;
	changed = fixture({
		async update(record) {
			if (record.phase === "approved") changed.setCurrent(false);
		},
	});
	const first = await offered(changed);
	assert.equal(
		(await changed.session.decideApproval(first.capability, "approve")).phase,
		"unknown",
	);
	assert.equal(changed.seen.effects, 0);
	for (const action of [(f) => f.setCurrent(false), (f) => f.stop.abort()]) {
		const f = fixture(),
			{ input, capability } = await offered(f),
			key = identity(input);
		assert.equal(
			(await f.session.decideApproval(capability, "approve")).phase,
			"approved",
		);
		action(f);
		assert.ok(
			["unknown", "revoked"].includes((await f.session.advance(key)).phase),
		);
		assert.equal(f.seen.effects, 0);
		assert.throws(
			() => f.session.decideApproval(capability, "approve"),
			/consumed|untrusted/,
		);
	}
});

test("capture must exactly match both expected candidate and frozen installed profile", async () => {
	for (const changed of [
		{ candidateHash: hash("d") },
		{ profileHash: hash("e") },
	]) {
		const f = fixture({
			async captureSnapshot() {
				return { candidateHash, profileHash, snapshotHash, ...changed };
			},
		});
		const input = request();
		await f.session.request(input, f.origin);
		f.session.acknowledgeSubmission(f.origin, identity(input));
		assert.equal((await f.session.advance(identity(input))).phase, "unknown");
		assert.equal(f.seen.effects, 0);
	}
});

test("snapshot changes during running-intent publication are caught before the effect", async () => {
	let f;
	f = fixture({
		async update(record) {
			if (record.phase === "running") f.setCurrent(false);
		},
	});
	const input = request();
	await f.session.request(input, f.origin);
	f.session.acknowledgeSubmission(f.origin, identity(input));
	assert.equal((await f.session.advance(identity(input))).phase, "unknown");
	assert.equal(f.seen.effects, 0);
});

test("stop invalidates offered approvals and blocks late ACK or capture completion", async () => {
	const f = fixture(),
		{ input, capability } = await offered(f);
	await f.session.stop();
	assert.equal(f.session.status(identity(input)).phase, "revoked");
	assert.throws(
		() => f.session.decideApproval(capability, "approve"),
		/untrusted/,
	);
	assert.throws(
		() => f.session.acknowledgeSubmission(f.origin, identity(input)),
		/stopped/,
	);
	assert.equal((await f.session.advance(identity(input))).phase, "revoked");
	assert.equal(f.seen.effects, 0);

	const captured = deferred(),
		started = deferred();
	const g = fixture({
		async captureSnapshot() {
			started.resolve();
			return captured.promise;
		},
	});
	const late = request();
	await g.session.request(late, g.origin);
	g.session.acknowledgeSubmission(g.origin, identity(late));
	const advancing = g.session.advance(identity(late));
	await started.promise;
	await g.session.stop();
	captured.resolve({ candidateHash, profileHash, snapshotHash });
	assert.equal((await advancing).phase, "revoked");
	assert.equal(g.seen.effects, 0);
});

test("stop during durable reservation does not release a late reservation or capture", async () => {
	const gate = deferred(),
		entered = deferred(),
		durable = storage();
	const f = fixture({
		createExclusive: async (record) => {
			entered.resolve();
			await gate.promise;
			return durable.createExclusive(record);
		},
		update: durable.update,
	});
	const input = request(),
		reserved = f.session.request(input, f.origin);
	await entered.promise;
	const stopping = f.session.stop();
	let stopped = false;
	void stopping.then(() => { stopped = true; });
	await Promise.resolve();
	assert.equal(stopped, false, "stop must join admitted creation");
	gate.resolve(); await stopping;
	assert.equal(durable.records.get(input.operationId).phase, "revoked");
	assert.equal((await reserved).phase, "revoked");
	assert.equal((await f.session.advance(identity(input))).phase, "revoked");
	assert.equal(f.seen.captures, 0);
});

test("pending-create stop publication failure stays UNKNOWN, not definite revocation", async () => {
	const gate = deferred(), entered = deferred();
	const f = fixture({ async createExclusive() {
		entered.resolve(); await gate.promise; return "created";
	}, async update() { throw new Error("terminal publication uncertain"); } });
	const input = request(), pending = f.session.request(input, f.origin);
	await entered.promise;
	const rejected = assert.rejects(f.session.stop(), /terminal publication uncertain/);
	gate.resolve(); await pending; await rejected;
	assert.equal(f.session.status(identity(input)).phase, "unknown");
	assert.equal(f.seen.captures, 0); assert.equal(f.seen.effects, 0);
});

test("failed stop publication still joins every other admitted creation before rejecting", async () => {
	const gate = deferred(), entered = deferred(), failedWrite = deferred(), durable = storage();
	const f = fixture({ async createExclusive(record) {
		if (record.operationId === "pending") { entered.resolve(); await gate.promise; }
		return durable.createExclusive(record);
	}, async update(record, previous) {
		if (record.operationId === "owned") { failedWrite.resolve(); throw new Error("stop publication uncertain"); }
		return durable.update(record, previous);
	} });
	await f.session.request(request("owned"), f.origin);
	const pending = f.session.request(request("pending"), f.origin);
	await entered.promise;
	const stopping = f.session.stop(), rejected = assert.rejects(stopping, /stop publication uncertain/);
	let completed = false;
	void stopping.then(() => { completed = true; }, () => { completed = true; });
	await failedWrite.promise; await new Promise(setImmediate);
	const premature = completed;
	gate.resolve(); await rejected; await pending;
	assert.equal(premature, false, "one failure cannot detach another admitted creation");
	assert.equal(durable.records.get("pending").phase, "revoked");
	assert.equal(f.seen.effects, 0);
});

test("stop flush does not join a suspended trusted UI presentation", async () => {
	const gate = deferred(), entered = deferred();
	const f = fixture({ presentApproval() { entered.resolve(); return gate.promise; } });
	const input = await waiting(f);
	const offering = f.session.offerApproval(identity(input));
	await entered.promise; await f.session.stop();
	assert.equal(f.durable.records.get(input.operationId).phase, "revoked");
	assert.equal(f.seen.effects, 0);
	gate.resolve(); assert.equal((await offering).phase, "revoked");
});

test("paid launch rechecks synchronous revocation after the last snapshot-await continuation", async () => {
	const gate = deferred(), entered = deferred(), durable = storage();
	let running = false;
	const f = fixture({
		assertSnapshotCurrent() {
			if (running) { entered.resolve(); return gate.promise; }
		},
		async update(record, previous) {
			await durable.update(record, previous);
			if (record.phase === "running") running = true;
		},
		createExclusive: durable.createExclusive,
	});
	const { input, capability } = await offered(f);
	await f.session.decideApproval(capability, "approve");
	const advancing = f.session.advance(identity(input));
	await entered.promise;
	gate.resolve();
	let stopping;
	queueMicrotask(() => { stopping = f.session.stop(); });
	const result = await advancing;
	await stopping;
	assert.equal(f.seen.effects, 0, "no driver invocation after synchronous revocation");
	assert.equal(result.phase, "revoked");
});

test("cancellation never masks a colliding or ambiguously failed durable reservation", async () => {
	for (const kind of ["collision", "rejected"]) {
		const gate = deferred(), entered = deferred();
		const f = fixture({
			async createExclusive() {
				entered.resolve(); await gate.promise;
				if (kind === "collision") return "collision";
				throw new Error("create may already have committed");
			},
		});
		const input = request(), reserved = f.session.request(input, f.origin);
		await entered.promise;
		const stopping = f.session.stop();
		gate.resolve(); await stopping;
		assert.equal((await reserved).phase, "unknown", kind);
		assert.equal((await f.session.advance(identity(input))).phase, "unknown");
		assert.equal(f.seen.effects, 0);
	}
});

test("launched driver observes stop; uncertain completion stays UNKNOWN and never reruns", async () => {
	const entered = deferred(),
		released = deferred();
	let signal;
	const f = fixture({
		async driver(input) {
			signal = input.signal;
			entered.resolve();
			await released.promise;
			return { kind: "unknown" };
		},
	});
	const input = request(),
		key = identity(input);
	await f.session.request(input, f.origin);
	f.session.acknowledgeSubmission(f.origin, key);
	const effect = f.session.advance(key);
	await entered.promise;
	f.stop.abort();
	assert.equal(signal.aborted, true);
	await f.session.stop();
	assert.equal(f.durable.records.get(input.operationId).phase, "unknown");
	released.resolve();
	assert.equal((await effect).phase, "unknown");
	assert.equal((await f.session.advance(key)).phase, "unknown");
	assert.throws(() => f.session.result(key), /not settled/);
});

test("result is not settled before durable publication; publication failure cannot expose it", async () => {
	const gate = deferred(),
		entered = deferred();
	const f = fixture({
		async update(record) {
			if (record.phase === "settled") {
				entered.resolve();
				await gate.promise;
				throw new Error("result uncertainty");
			}
		},
	});
	const input = request(),
		key = identity(input);
	await f.session.request(input, f.origin);
	f.session.acknowledgeSubmission(f.origin, key);
	const result = f.session.advance(key);
	await entered.promise;
	assert.equal(f.session.status(key).phase, "running");
	assert.throws(() => f.session.result(key), /not settled/);
	gate.resolve();
	assert.equal((await result).phase, "unknown");
	assert.throws(() => f.session.result(key), /not settled/);
	assert.equal(f.seen.effects, 1);
});

test("absence of installed trusted UI or initial offline authority cannot grant release", async () => {
	const f = fixture({ presentApproval: undefined }),
		input = await waiting(f);
	assert.throws(() => f.session.offerApproval(identity(input)), /not installed/);
	assert.equal(f.seen.effects, 0);
	const g = fixture({ assertOfflineAuthority: undefined }),
		offlineInput = request();
	await g.session.request(offlineInput, g.origin);
	g.session.acknowledgeSubmission(g.origin, identity(offlineInput));
	assert.equal(
		(await g.session.advance(identity(offlineInput))).phase,
		"unknown",
	);
	assert.equal(g.seen.effects, 0);
});

test("assertion/publication boolean returns cannot masquerade as successful host hooks", async () => {
	for (const overrides of [
		{ assertSnapshotCurrent: async () => false },
		{ update: async () => false },
	]) {
		const f = fixture(overrides),
			input = request(),
			key = identity(input);
		await f.session.request(input, f.origin);
		f.session.acknowledgeSubmission(f.origin, key);
		assert.equal((await f.session.advance(key)).phase, "unknown");
		assert.equal(f.seen.effects, 0);
	}
});

test("repeated stop calls share the original durable revocation publication", async () => {
	const entered = deferred(),
		gate = deferred();
	const f = fixture({
		async update() {
			entered.resolve();
			await gate.promise;
		},
	});
	const input = request();
	await f.session.request(input, f.origin);
	const a = f.session.stop(),
		b = f.session.stop();
	assert.equal(a, b);
	await entered.promise;
	assert.equal(f.session.status(identity(input)).phase, "revoked");
	gate.resolve();
	await a;
});

test("driver uncertainty, throws and non-data results cannot restore execution authority", async () => {
	for (const driver of [
		async () => ({ kind: "unknown" }),
		async () => {
			throw new Error("ambiguous effect");
		},
		async () => ({
			kind: "known",
			output: {
				get approved() {
					throw new Error("getter must not run");
				},
			},
		}),
	]) {
		const f = fixture({ driver }),
			input = request(),
			key = identity(input);
		await f.session.request(input, f.origin);
		f.session.acknowledgeSubmission(f.origin, key);
		assert.equal((await f.session.advance(key)).phase, "unknown");
		assert.throws(() => f.session.result(key), /not settled/);
		assert.equal((await f.session.request(input, f.origin)).phase, "unknown");
	}
});
