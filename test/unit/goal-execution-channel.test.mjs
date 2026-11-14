import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  lstat,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const build = resolve(
  process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit",
);
const load = (name) => import(pathToFileURL(join(build, `${name}.js`)));
const {
  openGoalExecutionSubmissionChannel,
  openGoalExecutionRequestBudgetChannel,
} = await load("goal-execution-channel");
const { createGoalExecutionSession, goalExecutionRequestFingerprint } =
  await load("goal-execution-session");
const { createGoalRequestBudget, openGoalRequestBudgetChannel, GoalHeldRequestDenied, GoalRequestLedgerPending } = await load(
  "workflow-goal-workspace-tools",
);
const { openGoalAuthenticatedLocalSession } = await load(
  "goal-authenticated-local-channel",
);
const { goalHash } = await load("goal-json");
const {
  writeJsonExclusive,
  writeJsonAtomicDurable,
  setRunLeaseTestHooksForTests,
} = await load("store");
const commitment = "a".repeat(64),
  candidateHash = "b".repeat(64),
  profileHash = "c".repeat(64),
  snapshotHash = "d".repeat(64);
const baselineNetworkHandles = new Set(process._getActiveHandles());
const turn = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const cleanupStacks = new WeakMap();
function cleanup(t, callback) {
  let stack = cleanupStacks.get(t);
  if (!stack) {
    stack = [];
    cleanupStacks.set(t, stack);
    t.after(async () => {
      const failures = [];
      for (const close of stack.reverse()) {
        try {
          await close();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length)
        throw new AggregateError(failures, "fixture cleanup failed");
    });
  }
  stack.push(callback);
}
async function temporary(t) {
  // Short, canonical socket paths on both macOS and Linux. Never a user's .pi.
  const root = await realpath(await mkdtemp("/tmp/gexc-"));
  cleanup(t, () => rm(root, { recursive: true, force: true }));
  return root;
}
async function absent(path) {
  await assert.rejects(lstat(path), (error) => error.code === "ENOENT");
}
function submission(
  operationId = "operation",
  profileId = "offline",
  expectedCandidateHash = candidateHash,
) {
  const value = { operationId, profileId, expectedCandidateHash };
  return {
    ...value,
    requestFingerprint: goalExecutionRequestFingerprint(value),
  };
}
const identity = (request) => ({
  operationId: request.operationId,
  requestFingerprint: request.requestFingerprint,
});

async function submissionFixture(t, overrides = {}) {
  const root = await temporary(t),
    socketPath = join(root, "submission.sock");
  const stop = new AbortController();
  const seen = { requests: [], acks: [], creates: 0, captures: 0, effects: 0 };
  let live = true,
    authority = "original-path-mode-content";
  const core = createGoalExecutionSession({
    ownerId: "original-host",
    owner: {},
    epoch: 4,
    stopped: stop.signal,
    profiles: [{ id: "offline", kind: "offline", profileHash }],
    assertLive() {
      assert.ok(live);
    },
    async captureSnapshot() {
      seen.captures++;
      return { candidateHash, profileHash, snapshotHash };
    },
    async assertSnapshotCurrent() {
      assert.ok(live);
    },
    assertOfflineAuthority() {},
    async driver() {
      seen.effects++;
      return { kind: "known", output: { fixture: true } };
    },
    async createExclusive(record) {
      seen.creates++;
      await overrides.beforeCreate?.(record);
      return (await writeJsonExclusive(
        join(root, `${record.request.operationId}.json`),
        record,
      ))
        ? "created"
        : "collision";
    },
    async update(record, previous) {
      const path = join(root, `${record.request.operationId}.json`);
      assert.equal(JSON.parse(await readFile(path, "utf8")).revision, previous);
      await writeJsonAtomicDurable(path, record);
    },
  });
  // Instrumentation delegates to the ORIGINAL real session. All positive peers
  // below come from an actual authenticated server callback, never a fixture peer.
  const session = Object.freeze({
    ...core,
    request(request, peer) {
      seen.requests.push({ request, peer });
      return core.request(request, peer);
    },
    acknowledgeSubmission(peer, key) {
      seen.acks.push({ peer, key });
      return core.acknowledgeSubmission(peer, key);
    },
  });
  const options = {
    session,
    socketPath,
    attemptKey: "submission-attempt",
    stopped: stop.signal,
    live() {
      assert.ok(live, "original owner stale");
    },
    async current() {
      return authority;
    },
    ...overrides.channel,
  };
  const channel = await openGoalExecutionSubmissionChannel(options);
  cleanup(t, async () => {
    await channel.close();
    await core.stop().catch(() => undefined);
    await absent(socketPath);
    assert.deepEqual(
      (await readdir(root)).filter((name) => name.includes(".goal-retired-")),
      [],
    );
  });
  return {
    root,
    socketPath,
    stop,
    seen,
    core,
    session,
    options,
    channel,
    setLive(value) {
      live = value;
    },
    setAuthority(value) {
      authority = value;
    },
  };
}

async function budgetFixture(
  t,
  { limit = 10, rootBudget, publishCoverage, current, live } = {},
) {
  const root = await temporary(t),
    socketPath = join(root, "host.sock"),
    evidenceRoot = join(root, "reservations");
  await mkdir(evidenceRoot);
  const stop = new AbortController(),
    budget = rootBudget ?? createGoalRequestBudget(limit);
  const operations = [],
    peers = [],
    disconnects = [];
  const originalOperate = budget.operate.bind(budget),
    originalDisconnect = budget.disconnect.bind(budget);
  // Instrument the EXACT root object; do not create a replacement budget/facade.
  budget.operate = (input) => {
    operations.push(input);
    if (!peers.includes(input.peer)) peers.push(input.peer);
    return originalOperate(input);
  };
  budget.disconnect = (peer) => {
    disconnects.push(peer);
    return originalDisconnect(peer);
  };
  let currentLive = true,
    currentAuthority = "original-path-mode-content",
    expectedUnknown = false;
  const options = {
    budget,
    evidenceRoot,
    socketPath,
    attemptKey: "host-attempt",
    prefix: "original-host",
    stopped: stop.signal,
    live: live ?? (() => assert.ok(currentLive, "original owner stale")),
    current: current ?? (async () => currentAuthority),
    publishCoverage,
  };
  const channel = await openGoalExecutionRequestBudgetChannel(options);
  cleanup(t, async () => {
    if (expectedUnknown)
      await channel
        .close()
        .catch((error) =>
          assert.match(String(error), /UNKNOWN|unsettled|retired|stopped/),
        );
    else await channel.close();
    await absent(socketPath);
    assert.deepEqual(
      (await readdir(root)).filter((name) => name.includes(".goal-retired-")),
      [],
    );
  });
  return {
    root,
    socketPath,
    evidenceRoot,
    stop,
    budget,
    channel,
    options,
    operations,
    peers,
    disconnects,
    unknown() {
      expectedUnknown = true;
    },
    setLive(value) {
      currentLive = value;
    },
    setAuthority(value) {
      currentAuthority = value;
    },
    async records() {
      return await Promise.all(
        (await readdir(evidenceRoot))
          .filter((name) => name.endsWith(".json"))
          .map(async (name) =>
            JSON.parse(await readFile(join(evidenceRoot, name), "utf8")),
          ),
      );
    },
  };
}
async function ordinary(t, f, id = "ordinary-fake-model") {
  const stop = new AbortController();
  const channel = await openGoalRequestBudgetChannel({
    directory: join(f.root, id),
    evidenceRoot: f.evidenceRoot,
    identity: { fixture: id },
    attemptKey: id,
    model: "fixture/no-provider",
    budget: f.budget,
    current: async () => "original-path-mode-content",
    live() {},
    stopped: stop.signal,
  });
  const text = await readFile(channel.extensionPath, "utf8"),
    marker = "registerGoalRequestBudget(pi, ";
  // The unchanged native extension is read only in this temporary offline test.
  // Neither host factory exposes/serializes its descriptor to obtain this binding.
  const binding = JSON.parse(
    text.slice(
      text.indexOf(marker) + marker.length,
      text.lastIndexOf(', "fixture/no-provider");'),
    ),
  );
  const client = await openGoalAuthenticatedLocalSession(binding);
  cleanup(t, async () => {
    await client.close();
    await channel
      .drain()
      .catch((error) => assert.match(String(error), /UNKNOWN|unsettled/));
  });
  return {
    channel,
    client,
    ack(action, known) {
      return client.exchange(
        { id, commitment, action, ...(action === "settle" ? { known } : {}) },
        { operationId: id, fingerprint: commitment },
      );
    },
  };
}
async function dispatch(f, token) {
  // If preparation awaits after release, this barrier is MANDATORY. There is no
  // await, coverage callback, SDK or physical fetch after the final sync guard.
  await f.budget.assertRequestLaunchAdmissible();
  f.channel.assertDispatchCurrent(token, commitment);
}

test("submission uses real local result/ACK/settled, original peer, and never advances in handlers", async (t) => {
  const f = await submissionFixture(t),
    request = submission();
  assert.deepEqual(Object.keys(f.channel).sort(), ["close", "submit"]);
  assert.equal(JSON.stringify(f.channel), "{}");
  const status = await f.channel.submit(request);
  assert.equal(status.phase, "requested");
  assert.equal(status.acknowledged, true);
  assert.equal(f.seen.requests.length, 1);
  assert.equal(f.seen.acks.length, 1);
  const peer = f.seen.requests[0].peer;
  assert.equal(
    f.seen.acks[0].peer,
    peer,
    "ACTUAL ACK is issued on the original authenticated connection",
  );
  assert.equal(typeof peer.connection, "symbol");
  assert.ok(Object.isFrozen(peer));
  assert.throws(
    () => f.core.acknowledgeSubmission({ ...peer }, identity(request)),
    /original authenticated peer/,
  );
  assert.throws(
    () =>
      f.core.acknowledgeSubmission(peer, {
        ...identity(request),
        requestFingerprint: "f".repeat(64),
      }),
    /unknown operation identity/,
  );
  assert.equal(f.seen.captures, 0);
  assert.equal(f.seen.effects, 0);
  assert.equal(
    (await f.core.advance(identity(request))).phase,
    "settled",
    "only an explicit post-producer host scheduler advances",
  );
  assert.equal(f.seen.effects, 1);
  assert.equal(
    (await f.channel.submit(structuredClone(request))).phase,
    "settled",
  );
  assert.equal(
    f.seen.requests.length,
    1,
    "known original status never replays even a terminal ACK",
  );
  await assert.rejects(
    openGoalExecutionSubmissionChannel(f.options),
    /cannot reopen/,
  );
});

test("concurrent identical submissions share one original durable request and ACK", async (t) => {
  const entered = deferred(),
    gate = deferred();
  const f = await submissionFixture(t, {
    async beforeCreate() {
      entered.resolve();
      await gate.promise;
    },
  });
  const request = submission(),
    first = f.channel.submit(request),
    duplicate = f.channel.submit(structuredClone(request));
  assert.equal(first, duplicate);
  await entered.promise;
  assert.equal(f.seen.acks.length, 0);
  assert.equal(f.seen.effects, 0);
  gate.resolve();
  const [a, b] = await Promise.all([first, duplicate]);
  assert.deepEqual(a, b);
  assert.equal(f.seen.creates, 1);
  assert.equal(f.seen.acks.length, 1);
});

test("submission validates exact data/fingerprint, captures callbacks and rejects identity replacement", async (t) => {
  const f = await submissionFixture(t),
    request = submission();
  for (const bad of [
    { ...request, approved: true },
    { ...request, requestFingerprint: "f".repeat(64) },
    { ...request, operationId: "../operation" },
    { ...request, [Symbol("hidden")]: true },
    {
      ...request,
      get profileId() {
        throw new Error("must not invoke getter");
      },
    },
  ])
    await assert.rejects(f.channel.submit(bad));
  assert.equal(f.seen.requests.length, 0);
  f.options.current = async () => {
    throw new Error("replacement must not be invoked");
  };
  f.options.session = {
    request() {
      throw new Error("replacement session");
    },
  };
  await f.channel.submit(request);
  await assert.rejects(
    f.channel.submit(submission("operation", "offline", "e".repeat(64))),
    /identity collision/,
  );
  await assert.rejects(f.channel.submit(submission("new-id")), /UNKNOWN/);
  assert.equal(f.seen.requests.length, 1);
  assert.equal(f.seen.effects, 0);
});

test("sent submission interrupted by close is not retried, re-ACKed or scheduled under new IDs", {
  timeout: 10_000,
}, async (t) => {
  const entered = deferred(),
    gate = deferred();
  const f = await submissionFixture(t, {
    async beforeCreate() {
      entered.resolve();
      await gate.promise;
    },
  });
  const request = submission(),
    pending = f.channel.submit(request),
    rejected = assert.rejects(pending, /no retry/);
  await entered.promise;
  const closed = f.channel.close();
  await Promise.race([
    closed,
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error("close did not bound callback observation")),
        2_000,
      );
      timer.unref();
    }),
  ]);
  await rejected;
  await assert.rejects(f.channel.submit(request), /no retry/);
  await assert.rejects(
    f.channel.submit(submission("new-id")),
    /UNKNOWN|retired/,
  );
  assert.equal(f.seen.acks.length, 0);
  assert.equal(f.seen.effects, 0);
  gate.resolve();
  // Closing observation does not own/cancel the parent's durable publication.
  // Join that original reservation before removing its temporary ledger.
  await f.core.request(request, f.seen.requests[0].peer);
  await f.core.stop();
});

test("submission custody drift before ACK cannot grant release", async (t) => {
  let checks = 0;
  const f = await submissionFixture(t, {
    channel: {
      async current() {
        return ++checks === 1 ? "original" : "changed";
      },
    },
  });
  await assert.rejects(f.channel.submit(submission()), /no retry/);
  assert.equal(f.seen.acks.length, 0);
  assert.equal(f.seen.captures, 0);
  assert.equal(f.seen.effects, 0);
});

test("host reserve/release/settle compose real ACKs on one original peer and consume dispatch once", async (t) => {
  let coverage;
  const f = await budgetFixture(t, {
    async publishCoverage(value) {
      coverage = value;
      await writeJsonAtomicDurable(join(f.root, "host-coverage.json"), value);
    },
  });
  assert.deepEqual(Object.keys(f.channel).sort(), [
    "assertDispatchCurrent",
    "close",
    "describe",
    "release",
    "reserve",
    "settle",
  ]);
  assert.equal(JSON.stringify(f.channel), "{}");
  const token = await f.channel.reserve({ id: "host-one", commitment });
  assert.equal(JSON.stringify(token), "{}");
  assert.deepEqual(Reflect.ownKeys(token), []);
  assert.ok(Object.isFrozen(token));
  assert.equal(f.channel.describe(token).phase, "reserved");
  await f.channel.release(token);
  assert.deepEqual(coverage, {
    id: "host-one",
    reservationId: "original-host:host-one",
    commitment,
  });
  assert.ok(Object.isFrozen(coverage));
  assert.deepEqual(
    JSON.parse(await readFile(join(f.root, "host-coverage.json"), "utf8")),
    coverage,
  );
  await dispatch(f, token);
  assert.equal(f.channel.describe(token).phase, "dispatched");
  // This test's "send" is only an offline counter, never a provider operation.
  let fakeSends = 0;
  fakeSends++;
  await f.channel.settle(token, true);
  assert.equal(fakeSends, 1);
  assert.equal(f.channel.describe(token).phase, "settled");
  assert.equal(await f.budget.settledRequestCount(), 1);
  assert.deepEqual(
    f.operations.map((operation) => operation.action),
    ["reserve", "release", "settle"],
  );
  assert.equal(f.peers.length, 1);
  assert.ok(
    f.operations.every(
      (operation) =>
        operation.peer === f.peers[0] &&
        operation.id === "original-host:host-one" &&
        operation.commitment === commitment,
    ),
  );
  assert.ok(
    f.operations.every(
      (operation) =>
        operation.nativeReadWitness === undefined &&
        operation.nativeSettlementChannel === undefined,
    ),
  );
  assert.equal((await f.records())[0].phase, "settled");
  await f.channel.close();
  assert.equal(
    f.disconnects[0],
    f.peers[0],
    "actual transport disconnect is joined by host close",
  );
  await f.channel.close();
  await assert.rejects(
    openGoalExecutionRequestBudgetChannel(f.options),
    /cannot reopen/,
  );
});

test("serialized, copied and foreign-channel tokens cannot reserve authority or release effects", async (t) => {
  const f = await budgetFixture(t),
    g = await budgetFixture(t);
  const token = await f.channel.reserve({ id: "original", commitment });
  const before = await f.records();
  for (const forged of [
    { ...token },
    structuredClone(token),
    JSON.parse(JSON.stringify(token)),
    f.channel.describe(token),
    null,
  ]) {
    await assert.rejects(f.channel.release(forged), /original request token/);
    await assert.rejects(
      f.channel.settle(forged, true),
      /original request token/,
    );
    assert.throws(
      () => f.channel.assertDispatchCurrent(forged, commitment),
      /original request token/,
    );
  }
  await assert.rejects(g.channel.release(token), /original request token/);
  assert.throws(() => g.channel.describe(token), /original request token/);
  assert.deepEqual(
    await f.records(),
    before,
    "serialized data cannot rewrite reservation evidence",
  );
  await f.channel.release(token);
  await dispatch(f, token);
  await f.channel.settle(token, true);
});

test("original token phase, exact actual commitment and synchronous live check fence replay", async (t) => {
  for (const fault of [
    "before-release",
    "commitment",
    "replay",
    "live",
    "authority",
  ]) {
    const f = await budgetFixture(t);
    const token = await f.channel.reserve({ id: fault, commitment });
    if (fault !== "before-release") await f.channel.release(token);
    if (fault === "replay") await dispatch(f, token);
    if (fault === "live") f.setLive(false);
    if (fault === "authority") {
      f.setAuthority("replaced-path-mode-content");
      // Async custody assertion is performed at settlement/release; never pass
      // a serialized assertion into the final synchronous check.
      await dispatch(f, token);
      await assert.rejects(f.channel.settle(token, true), /UNKNOWN/);
    } else
      assert.throws(() =>
        f.channel.assertDispatchCurrent(
          token,
          fault === "commitment" ? "f".repeat(64) : commitment,
        ),
      );
    f.setLive(true);
    f.unknown();
    await assert.rejects(
      f.channel.reserve({ id: "new-id", commitment }),
      /UNKNOWN/,
    );
    await assert.rejects(f.channel.release(token));
    await assert.rejects(f.channel.settle(token, true));
    await f.channel.close().catch(() => undefined);
    assert.equal(await f.budget.settledRequestCount(), null);
    assert.equal((await f.records())[0].phase, "unknown");
  }
});

test("a different ACTUAL authenticated peer or commitment cannot mutate an original root reservation", async (t) => {
  const f = await budgetFixture(t);
  const first = await f.channel.reserve({ id: "first", commitment });
  await f.channel.release(first);
  const second = await f.channel.reserve({ id: "second", commitment });
  const [firstPeer, secondPeer] = f.peers;
  assert.notEqual(
    firstPeer,
    secondPeer,
    "both peers were issued by actual authenticated callbacks",
  );
  const original = f.operations[0],
    before = await f.records();
  // Negative root-boundary probes deliberately swap two REAL callback-issued
  // peers. No fabricated peer is used to authorize any positive operation.
  await assert.rejects(
    f.budget.operate({ ...original, action: "release", peer: secondPeer }),
    /another authenticated connection/,
  );
  await assert.rejects(
    f.budget.operate({
      ...original,
      action: "release",
      commitment: "f".repeat(64),
    }),
    /reservation mismatch/,
  );
  assert.deepEqual(await f.records(), before);
  await f.channel.release(second);
  await dispatch(f, first);
  await f.channel.settle(first, true);
  await dispatch(f, second);
  await f.channel.settle(second, true);
  assert.equal(await f.budget.settledRequestCount(), 2);
});

test("host tokens and an ordinary fake model request share the EXACT real root cap", async (t) => {
  const f = await budgetFixture(t, { limit: 3 }),
    native = await ordinary(t, f);
  await native.ack("reserve");
  await native.ack("release");
  let fakeModelSends = 1;
  for (const id of ["host-one", "host-two"]) {
    const token = await f.channel.reserve({ id, commitment });
    await f.channel.release(token);
    await dispatch(f, token);
    fakeModelSends++;
    await f.channel.settle(token, true);
  }
  await native.ack("settle", true);
  assert.equal(fakeModelSends, 3);
  assert.equal(await f.budget.settledRequestCount(), 3);
  await assert.rejects(
    f.channel.reserve({ id: "over-root-cap", commitment }),
    /UNKNOWN/,
  );
  assert.equal(
    (await f.records()).length,
    3,
    "cap refusal cannot mint or refund a charge",
  );
  assert.equal(await f.budget.settledRequestCount(), 3);
});

test("UNKNOWN host settlement fences ordinary and host requests together, without refund or new-ID retry", async (t) => {
  const f = await budgetFixture(t, { limit: 4 }),
    native = await ordinary(t, f);
  f.unknown();
  await native.ack("reserve");
  await native.ack("release");
  const token = await f.channel.reserve({ id: "host-unknown", commitment });
  await f.channel.release(token);
  await dispatch(f, token);
  await assert.rejects(f.channel.settle(token, false), /UNKNOWN/);
  await assert.rejects(native.ack("settle", true));
  await assert.rejects(
    f.channel.reserve({ id: "new-id", commitment }),
    /UNKNOWN/,
  );
  assert.throws(
    () => f.channel.assertDispatchCurrent(token, commitment),
    /UNKNOWN/,
  );
  await f.channel.close().catch(() => undefined);
  await native.client.close();
  await assert.rejects(f.budget.assertRequestLaunchAdmissible(), /UNKNOWN/);
  assert.equal(await f.budget.settledRequestCount(), null);
  const records = await f.records();
  assert.equal(records.length, 2);
  assert.ok(records.every((record) => record.phase === "unknown"));
  const bytes = await Promise.all(
    (await readdir(f.evidenceRoot)).map((name) =>
      readFile(join(f.evidenceRoot, name), "utf8"),
    ),
  );
  await assert.rejects(f.channel.reserve({ id: "host-unknown", commitment }));
  assert.deepEqual(
    await Promise.all(
      (await readdir(f.evidenceRoot)).map((name) =>
        readFile(join(f.evidenceRoot, name), "utf8"),
      ),
    ),
    bytes,
  );
});

test("ordinary disconnect UNKNOWN is observed by host's mandatory post-publication stable-ledger barrier", async (t) => {
  const entered = deferred(),
    gate = deferred();
  const f = await budgetFixture(t, {
    async publishCoverage() {
      entered.resolve();
      await gate.promise;
    },
  });
  const native = await ordinary(t, f);
  await native.ack("reserve");
  await native.ack("release");
  const token = await f.channel.reserve({ id: "host", commitment });
  const releasing = f.channel.release(token),
    rejected = assert.rejects(releasing, /UNKNOWN/);
  await entered.promise;
  await native.client.close();
  // A real server disconnect queues a durable UNKNOWN on the shared root.
  for (
    let i = 0;
    i < 100 &&
    !(await f.records()).some((record) => record.phase === "unknown");
    i++
  )
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok((await f.records()).some((record) => record.phase === "unknown"));
  gate.resolve();
  await rejected;
  f.unknown();
  assert.throws(
    () => f.channel.assertDispatchCurrent(token, commitment),
    /UNKNOWN/,
  );
  assert.equal(await f.budget.settledRequestCount(), null);
});

test("final synchronous dispatch guard rechecks a shared-root UNKNOWN queued after release", async (t) => {
  const f = await budgetFixture(t),
    token = await f.channel.reserve({ id: "host", commitment });
  await f.channel.release(token);
  const native = await ordinary(t, f);
  await native.ack("reserve");
  await native.ack("release");
  await native.client.close();
  await assert.rejects(native.channel.drain(), /UNKNOWN|unsettled/);
  await assert.rejects(f.budget.assertRequestLaunchAdmissible(), /UNKNOWN/);
  // No operation on the host token failed yet: only the ORIGINAL SHARED root
  // can reject this guard. No await is hidden inside assertDispatchCurrent.
  assert.equal(f.channel.describe(token).phase, "released");
  assert.throws(
    () => f.channel.assertDispatchCurrent(token, commitment),
    /UNKNOWN/,
  );
  f.unknown();
  await f.channel.close().catch(() => undefined);
  assert.equal((await f.records()).length, 2);
  assert.ok((await f.records()).every((record) => record.phase === "unknown"));
});

test("real ordinary disconnect queued between stable-barrier resolution and final guard MUST fence dispatch", async (t) => {
  const f = await budgetFixture(t),
    token = await f.channel.reserve({ id: "host-barrier-gap", commitment });
  await f.channel.release(token);
  const native = await ordinary(t, f);
  await native.ack("reserve");
  await native.ack("release");
  const ordinaryPeer = f.operations.find(
    (operation) => !operation.id.startsWith("original-host:"),
  ).peer;
  const callbackEntered = deferred(),
    releaseCallback = deferred();
  const originalDisconnect = f.budget.disconnect.bind(f.budget);
  // Pause ONLY a real native server onDisconnect callback, retaining its exact
  // callback-issued peer. This exposes an otherwise timing-sensitive queue gap
  // without fabricating an authenticated peer or performing a provider send.
  f.budget.disconnect = (peer) => {
    if (peer !== ordinaryPeer) return originalDisconnect(peer);
    callbackEntered.resolve();
    return releaseCallback.promise.then(() => originalDisconnect(peer));
  };
  f.unknown();
  try {
    await native.client.close();
    await callbackEntered.promise;
    const stable = f.budget.assertRequestLaunchAdmissible(f.options.live);
    // The stable observer resumes first. The genuine disconnect then appends a
    // ledger operation BEFORE our await continuation/final synchronous guard.
    releaseCallback.resolve();
    await stable;
    assert.throws(
      () => f.channel.assertDispatchCurrent(token, commitment),
      /UNKNOWN|current|pending/,
      "BLOCKER: the existing root exposes no synchronous pending-generation check",
    );
  } finally {
    releaseCallback.resolve();
    await native.channel.drain().catch(() => undefined);
    f.budget.disconnect = originalDisconnect;
  }
});

test("known ordinary settlement pending blocks dispatch without consuming, inventing UNKNOWN or reserving again", async (t) => {
  const f = await budgetFixture(t), token = await f.channel.reserve({ id: "host-known-pending", commitment });
  await f.channel.release(token);
  const native = await ordinary(t, f);
  await native.ack("reserve"); await native.ack("release");
  const entered = deferred(), gate = deferred(), originalOperate = f.budget.operate.bind(f.budget);
  let held = false;
  // Delay only currentness inside a real ordinary peer's known settlement.
  // This is pending PREPARATION, not an uncertain provider send or ACK.
  f.budget.operate = (input) => originalOperate(input.action === "settle" && !input.id.startsWith("original-host:") ? {
    ...input, current: async () => {
      if (!held) { held = true; entered.resolve(); await gate.promise; }
      return input.current();
    },
  } : input);
  const settling = native.ack("settle", true);
  try {
    await entered.promise;
    assert.throws(() => f.channel.assertDispatchCurrent(token, commitment), GoalRequestLedgerPending);
    assert.equal(f.channel.describe(token).phase, "released", "same token remains unconsumed");
    assert.equal((await f.records()).filter(record => record.phase === "unknown").length, 0);
    gate.resolve(); await settling;
    await f.budget.assertRequestLaunchAdmissible();
    f.channel.assertDispatchCurrent(token, commitment);
    await f.channel.settle(token, true);
    assert.equal(await f.budget.settledRequestCount(), 2);
    assert.equal((await f.records()).length, 2, "no second host reservation or hidden retry");
  } finally {
    gate.resolve(); await settling.catch(() => undefined); f.budget.operate = originalOperate;
  }
});

test("R2: a real reserve is already counted when a synchronous observer starts a hold", async t => {
  const budget = createGoalRequestBudget(1), operate = budget.operate.bind(budget);
  let hold, observed;
  budget.operate = input => {
    const pending = operate(input);
    if (input.action === "reserve" && !hold) {
      hold = budget.beginHold(); observed = hold.inFlight();
    }
    return pending;
  };
  const f = await budgetFixture(t, { rootBudget: budget });
  const token = await f.channel.reserve({ id: "hold-admission-gap", commitment });
  try {
    assert.equal(observed, 1, "no false zero between hold passage and admission accounting");
    await f.channel.release(token); await dispatch(f, token); await f.channel.settle(token, true);
    assert.equal(hold.inFlight(), 0);
  } finally {
    hold?.deny();
    if (f.channel.describe(token).phase !== "settled") f.unknown();
  }
});

test("F1: final live callback cannot dispatch the SAME token twice reentrantly", async (t) => {
  let f, token, armed = false, checks = 0, sends = 0, nestedError, outerError;
  f = await budgetFixture(t, { live() {
    if (armed && ++checks === 2) {
      armed = false;
      try { f.channel.assertDispatchCurrent(token, commitment); sends++; }
      catch (error) { nestedError = error; }
    }
  } });
  token = await f.channel.reserve({ id: "same-token-reentrant", commitment });
  await f.channel.release(token);
  await f.budget.assertRequestLaunchAdmissible();
  armed = true;
  try { f.channel.assertDispatchCurrent(token, commitment); sends++; }
  catch (error) { outerError = error; }
  f.unknown();
  assert.equal(checks, 2, "reentry occurs in the final originalLive callback");
  assert.equal(sends, 1, `outer=${outerError}; nested=${nestedError}`);
  assert.ok(outerError || nestedError);
});

test("F2: authenticated held denial consumes B identity without poisoning released A settlement", async (t) => {
  const held = deferred();
  let f, watching = false;
  f = await budgetFixture(t, { live() {
    if (watching && f.operations.some(operation => operation.id === "original-host:denied-B")) held.resolve();
  } });
  const a = await f.channel.reserve({ id: "known-A", commitment });
  await f.channel.release(a);
  await dispatch(f, a);
  const hold = f.budget.beginHold();
  watching = true;
  const answer = f.channel.reserve({ id: "denied-B", commitment }).then(value => ({ value }), error => ({ error }));
  try {
    await held.promise;
    assert.equal(hold.inFlight(), 1);
    hold.deny(); hold.release();
    const { error, value } = await answer;
    assert.equal(value, undefined);
    let settlementError;
    try { await f.channel.settle(a, true); } catch (cause) { settlementError = cause; }
    assert.deepEqual({ typedDenial: error instanceof GoalHeldRequestDenied, aSettled: !settlementError },
      { typedDenial: true, aSettled: true }, `B=${error}; A=${settlementError}`);
    assert.deepEqual((await f.records()).map(record => record.id), ["original-host:known-A"]);
    assert.equal(hold.inFlight(), 0);
    assert.equal(await f.budget.settledRequestCount(), 1);
    await assert.rejects(f.channel.reserve({ id: "denied-B", commitment }), /identity consumed\/no replay/);
    await f.channel.close();
    assert.equal(await f.budget.settledRequestCount(), 1);
    assert.equal(f.peers.length, 2);
    assert.ok(f.peers.every(peer => f.disconnects.includes(peer)));
    assert.deepEqual(f.operations.map(operation => operation.action), ["reserve", "release", "reserve", "settle"]);
  } finally {
    watching = false; hold.deny(); await answer;
    if (f.channel.describe(a).phase !== "settled") f.unknown();
  }
});

test("F4: host settlement stays in flight through durable publication and final currentness", async (t) => {
  const publication = deferred(), publish = deferred(), currentness = deferred(), current = deferred();
  const budget = createGoalRequestBudget(1), operate = budget.operate.bind(budget);
  budget.operate = input => {
    if (input.action !== "settle") return operate(input);
    let checks = 0;
    return operate({ ...input, current: async () => {
      if (++checks === 2) { currentness.resolve(); await current.promise; }
      return input.current();
    } });
  };
  const f = await budgetFixture(t, { rootBudget: budget });
  const token = await f.channel.reserve({ id: "host-in-flight", commitment });
  await f.channel.release(token); await dispatch(f, token);
  const hold = budget.beginHold();
  let paused = false;
  setRunLeaseTestHooksForTests({ async onBeforeAtomicRename({ file }) {
    if (paused || !file.startsWith(`${f.evidenceRoot}/`)) return;
    paused = true; publication.resolve(); await publish.promise;
  } });
  cleanup(t, () => setRunLeaseTestHooksForTests());
  const settling = f.channel.settle(token, true), observed = [];
  try {
    await publication.promise; observed.push(hold.inFlight());
    assert.equal((await f.records())[0].phase, "released");
    publish.resolve(); await currentness.promise; observed.push(hold.inFlight());
    assert.equal((await f.records())[0].phase, "settled");
    assert.equal(f.channel.describe(token).phase, "settling");
    current.resolve(); await settling;
    assert.deepEqual(observed, [1, 1]);
    assert.equal(hold.inFlight(), 0);
    assert.equal(await budget.settledRequestCount(), 1);
  } finally {
    publish.resolve(); current.resolve(); hold.release();
    await settling.catch(() => undefined); setRunLeaseTestHooksForTests();
  }
});

test("stop after release is rechecked synchronously before any host send", async (t) => {
  const f = await budgetFixture(t),
    token = await f.channel.reserve({ id: "stop-before-dispatch", commitment });
  await f.channel.release(token);
  await f.budget.assertRequestLaunchAdmissible();
  f.stop.abort();
  let sends = 0;
  assert.throws(() => {
    f.channel.assertDispatchCurrent(token, commitment);
    sends++;
  });
  assert.equal(sends, 0);
  f.unknown();
  await f.channel.close().catch(() => undefined);
  assert.equal(await f.budget.settledRequestCount(), null);
});

test("concurrent reserve cannot bypass an unacknowledged prior reservation or root accounting", async (t) => {
  const f = await budgetFixture(t, { limit: 1 });
  const results = await Promise.allSettled([
    f.channel.reserve({ id: "one", commitment }),
    f.channel.reserve({ id: "two", commitment }),
  ]);
  assert.ok(
    results.filter((result) => result.status === "fulfilled").length <= 1,
  );
  assert.ok(results.some((result) => result.status === "rejected"));
  assert.equal((await f.records()).length, 1);
  f.unknown();
  const success = results.find((result) => result.status === "fulfilled");
  if (success)
    await assert.rejects(f.channel.release(success.value), /UNKNOWN/);
  await assert.rejects(
    f.channel.reserve({ id: "third", commitment }),
    /UNKNOWN/,
  );
  await f.channel.close().catch(() => undefined);
  assert.equal((await f.records())[0].phase, "unknown");
  assert.equal(await f.budget.settledRequestCount(), null);
});

test("coverage must durably resolve void before dispatch; pending publication grants nothing", async (t) => {
  const entered = deferred(),
    gate = deferred();
  const f = await budgetFixture(t, {
    async publishCoverage(value) {
      entered.resolve(value);
      await gate.promise;
    },
  });
  const token = await f.channel.reserve({ id: "pending-coverage", commitment });
  const releasing = f.channel.release(token),
    rejected = assert.rejects(releasing);
  await entered.promise;
  assert.equal(f.channel.describe(token).phase, "releasing");
  assert.throws(
    () => f.channel.assertDispatchCurrent(token, commitment),
    /phase/,
  );
  gate.resolve();
  await rejected;
  f.unknown();
  await f.channel.close().catch(() => undefined);
  assert.equal((await f.records())[0].phase, "unknown");
});

test("ambiguous coverage publication retains its data AND root charge and fences retries", async (t) => {
  let path, original;
  const f = await budgetFixture(t, {
    async publishCoverage(value) {
      path = join(f.root, "host-coverage.json");
      await writeJsonAtomicDurable(path, value);
      original = await readFile(path, "utf8");
      throw new Error("publication may have committed");
    },
  });
  const token = await f.channel.reserve({
    id: "ambiguous-coverage",
    commitment,
  });
  await assert.rejects(f.channel.release(token), /may have committed/);
  f.unknown();
  assert.throws(
    () => f.channel.assertDispatchCurrent(token, commitment),
    /UNKNOWN/,
  );
  await assert.rejects(
    f.channel.reserve({ id: "new-id", commitment }),
    /UNKNOWN/,
  );
  await f.channel.close().catch(() => undefined);
  assert.equal(await readFile(path, "utf8"), original);
  assert.deepEqual(JSON.parse(original), {
    id: "ambiguous-coverage",
    reservationId: "original-host:ambiguous-coverage",
    commitment,
  });
  assert.equal((await f.records()).length, 1);
  assert.equal((await f.records())[0].phase, "unknown");
  assert.equal(await f.budget.settledRequestCount(), null);
});

test("false/async assertion and publication returns do not masquerade as durable authority", async (t) => {
  await assert.rejects(
    budgetFixture(t, { live: async () => undefined }),
    /synchronously/,
  );
  for (const returned of [false, { status: "approved" }]) {
    const f = await budgetFixture(t, {
      async publishCoverage() {
        return returned;
      },
    });
    const token = await f.channel.reserve({
      id: "false-publication",
      commitment,
    });
    await assert.rejects(f.channel.release(token), /resolve void/);
    f.unknown();
    assert.throws(
      () => f.channel.assertDispatchCurrent(token, commitment),
      /UNKNOWN/,
    );
  }
});

test("abort during durable reservation publication retains owned UNKNOWN and cannot later grant a token", {
  timeout: 10_000,
}, async (t) => {
  const entered = deferred(),
    gate = deferred();
  const f = await budgetFixture(t);
  f.unknown();
  let paused = false;
  setRunLeaseTestHooksForTests({
    async onBeforeExclusiveLink({ file }) {
      if (paused || !file.startsWith(`${f.evidenceRoot}/`)) return;
      paused = true;
      entered.resolve();
      await gate.promise;
    },
  });
  cleanup(t, () => setRunLeaseTestHooksForTests());
  const pending = f.channel.reserve({ id: "abort-reserve", commitment }),
    rejected = assert.rejects(pending, /UNKNOWN/);
  try {
    await entered.promise;
    f.stop.abort();
    await rejected;
  } finally {
    gate.resolve();
    setRunLeaseTestHooksForTests();
  }
  await f.channel.close().catch(() => undefined);
  assert.equal((await f.records()).length, 1);
  // The unchanged root may retain pre-stop receipt bytes after a failed
  // post-publication live check. They are non-settled evidence, NEVER a grant:
  // do not rewrite ambiguous bytes merely to improve their phase label.
  assert.notEqual((await f.records())[0].phase, "settled");
  assert.equal(await f.budget.settledRequestCount(), null);
  await assert.rejects(
    f.channel.reserve({ id: "new-id", commitment }),
    /UNKNOWN|retired/,
  );
});

test("close/abort during coverage promptly drains real connections and prevents late publication release", {
  timeout: 10_000,
}, async (t) => {
  for (const mode of ["close", "abort"]) {
    const entered = deferred(),
      gate = deferred();
    const f = await budgetFixture(t, {
      async publishCoverage() {
        entered.resolve();
        await gate.promise;
      },
    });
    f.unknown();
    const token = await f.channel.reserve({ id: mode, commitment });
    const pending = f.channel.release(token),
      rejected = assert.rejects(pending);
    await entered.promise;
    if (mode === "abort") f.stop.abort();
    const closing = f.channel.close();
    await rejected;
    await assert.rejects(closing, /UNKNOWN|unsettled/);
    await absent(f.socketPath);
    gate.resolve();
    await turn();
    assert.equal(f.channel.describe(token).phase, "unknown");
    assert.throws(
      () => f.channel.assertDispatchCurrent(token, commitment),
      /UNKNOWN|retired/,
    );
    assert.equal((await f.records())[0].phase, "unknown");
  }
});

test("positive settlement is behind the actual ACK and durable publication; close in that gap stays UNKNOWN", {
  timeout: 10_000,
}, async (t) => {
  const entered = deferred(),
    gate = deferred(),
    f = await budgetFixture(t);
  const token = await f.channel.reserve({ id: "settlement-gap", commitment });
  await f.channel.release(token);
  await dispatch(f, token);
  let paused = false;
  setRunLeaseTestHooksForTests({
    async onBeforeAtomicRename({ file }) {
      if (paused || !file.startsWith(`${f.evidenceRoot}/`)) return;
      paused = true;
      entered.resolve();
      await gate.promise;
    },
  });
  cleanup(t, () => setRunLeaseTestHooksForTests());
  const settling = f.channel.settle(token, true),
    rejected = assert.rejects(settling);
  try {
    await entered.promise;
    assert.equal((await f.records())[0].phase, "released");
    f.unknown();
    f.stop.abort();
    gate.resolve();
    await rejected;
  } finally {
    gate.resolve();
    setRunLeaseTestHooksForTests();
  }
  await f.channel.close().catch(() => undefined);
  assert.equal((await f.records())[0].phase, "unknown");
  assert.equal(await f.budget.settledRequestCount(), null);
});

test("host factories preserve original socket ownership when a foreign endpoint replaces the path", async (t) => {
  const f = await budgetFixture(t),
    held = `${f.socketPath}.held`,
    foreignPath = join(f.root, "foreign.sock");
  await rename(f.socketPath, held);
  const foreign = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      foreign.once("error", reject);
      foreign.listen(foreignPath, resolve);
    });
    const original = await lstat(foreignPath);
    await rename(foreignPath, f.socketPath);
    await f.channel.close();
    const preserved = await lstat(f.socketPath);
    assert.equal(preserved.dev, original.dev);
    assert.equal(preserved.ino, original.ino);
    assert.equal(foreign.listening, true);
    await rename(f.socketPath, foreignPath);
  } finally {
    await new Promise((resolve) => foreign.close(resolve));
  }
  await rm(held, { force: true });
});

test("strict reserve input and evidence collisions never rehydrate a token or authority", async (t) => {
  const f = await budgetFixture(t);
  for (const bad of [
    { id: "one", commitment, nativeReadWitness: {} },
    { id: "one", commitment, token: {} },
    { id: "one", commitment: "wrong" },
  ])
    await assert.rejects(f.channel.reserve(bad));
  assert.equal((await f.records()).length, 0);
  const path = join(
    f.evidenceRoot,
    `${goalHash("original-host:collision")}.json`,
  );
  const sealed = '{"phase":"settled","approved":true}\n';
  await writeFile(path, sealed, { flag: "wx", mode: 0o600 });
  await assert.rejects(
    f.channel.reserve({ id: "collision", commitment }),
    /UNKNOWN/,
  );
  f.unknown();
  await f.channel.close().catch(() => undefined);
  assert.equal(
    await readFile(path, "utf8"),
    sealed,
    "foreign/existing bytes are never publication custody",
  );
  assert.equal(await f.budget.settledRequestCount(), null);
  await assert.rejects(f.channel.reserve({ id: "new-id", commitment }));
});

test("all completed host transports leave no owned network handles or socket residues", async (t) => {
  const submissionHost = await submissionFixture(t),
    request = submission();
  await submissionHost.channel.submit(request);
  await submissionHost.channel.close();
  const f = await budgetFixture(t),
    token = await f.channel.reserve({ id: "cleanup", commitment });
  await f.channel.release(token);
  await dispatch(f, token);
  await f.channel.settle(token, true);
  await f.channel.close();
  await turn();
  await turn();
  await absent(submissionHost.socketPath);
  await absent(f.socketPath);
  const leftovers = process
    ._getActiveHandles()
    .filter(
      (handle) =>
        !baselineNetworkHandles.has(handle) &&
        ["Socket", "Server"].includes(handle.constructor.name),
    );
  assert.deepEqual(
    leftovers,
    [],
    "owned SSH, net sockets and listeners all joined",
  );
});
