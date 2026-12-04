// NONAUTHORITY component fixtures. Genuine consent/SDK/native Goal qualification
// is NOT simulated here. Real local ACKs, exclusive journal and capture files only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile, realpath, readdir, lstat, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkflowGoalExecutionController } from '../../.tmp/unit/goal-execution-controller.js';
import { captureGoalExecutionInputs, assertGoalExecutionCaptureBinding, goalExecutionCapturedSnapshot } from '../../.tmp/unit/goal-execution-capture.js';
import { goalExecutionRequestFingerprint, assertGoalExecutionDriverGrantCurrent } from '../../.tmp/unit/goal-execution-session.js';
import { openWorkflowGoalNativeRequests } from '../../.tmp/unit/goal-execution-native-budget.js';
import { assertWorkflowGoalHostLifetimeCurrent, workflowGoalHostLifetimeSignal, workflowGoalHostRequestBudget,
  bindWorkflowGoalHostLifetimeFence, revokeWorkflowGoalHostLifetime } from '../../.tmp/unit/goal-workflow-runtime.js';
import { goalHash } from '../../.tmp/unit/goal-json.js';
import { goalHostWorkFixture } from './helpers/goal-host-work-fixture.mjs';
// Synthetic macOS-style home (assembled so no literal home path is tracked).
const SYNTHETIC_HOME = ['', 'Users', 'someone'].join('/');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const candidateHash = goalHash({ candidate: 'component-fixture-not-real-goal' });
const profile = kind => ({ id: kind, kind, profileHash: goalHash({ kind }) });
const submission = (id = 'op-one', kind = 'offline') => ({ operationId: id, profileId: kind, expectedCandidateHash: candidateHash });
const identity = value => ({ operationId: value.operationId, requestFingerprint: goalExecutionRequestFingerprint({
  operationId: value.operationId, profileId: value.profileId, expectedCandidateHash: value.expectedCandidateHash }) });
async function fixture(t, ports = {}) {
  const f = await goalHostWorkFixture(t), parent = await realpath(await mkdtemp(join(tmpdir(), 'g-native-')));
  t.after(async () => {
    // New disposable fixture only, after original lifetime retirement. Unseal
    // directories before ONE removal; no rm retry or historical-root cleanup.
    async function writable(path) {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) return;
      await chmod(path, 0o700);
      for (const name of await readdir(path)) await writable(join(path, name));
    }
    await writable(parent); await rm(parent, { recursive: true, force: true });
  });
  const calls = { captures: 0, drivers: 0, offline: 0, paid: 0 };
  let controller;
  const options = { lifetime: f.lifetime, ownerId: 'original-component-fixture', storeRoot: join(parent, 'journal'),
    socketPath: join(parent, 'submit.sock'), attemptKey: 'original-submit', maximumOperations: ports.maximumOperations ?? 4,
    profiles: [profile('offline'), profile('paid')],
    async captureInputs(input) {
      calls.captures++;
      assert.equal(controller.status(identity(input.request)).acknowledged, true,
        'real authenticated submission ACK settles before capture begins');
      if (ports.beforeCapture) await ports.beforeCapture(input);
      const reused = ports.reuseCapture?.(input); if (reused) return reused;
      const owner = ports.foreignOwner ?? input.owner;
      const capture = await captureGoalExecutionInputs({ root: join(parent, `${input.request.operationId}-input`),
        owner, ownerId: options.ownerId, epoch: input.epoch, operationId: input.request.operationId,
        expectedCandidateHash: input.request.expectedCandidateHash, profileHash: input.profile.profileHash,
        writePaths: ['runner.py'], readPaths: ['reference.txt'],
        files: [{ path: 'runner.py', bytes: Buffer.from('print("fixture")\n'), mode: 0o644 },
          { path: 'reference.txt', bytes: Buffer.from('fixed fixture reference\n'), mode: 0o444 }], maxBytes: 4096,
        assertSourceCurrent(actual, epoch) {
          assert.equal(actual, owner); assert.equal(epoch, 0); assertWorkflowGoalHostLifetimeCurrent(f.lifetime);
          return ports.captureSource?.(input);
        } });
      if (ports.onCapture) ports.onCapture(capture, input);
      return capture;
    },
    assertOfflineAuthority(input) {
      // Explicit synthetic host port, NOT an original Goal's effect permission.
      calls.offline++; assert.equal(input.profile.kind, 'offline');
      if (ports.offline) return ports.offline(input);
    },
    async driver(input) {
      calls.drivers++; if (ports.driver) return ports.driver(input);
      return { kind: 'known', output: { operation: input.request.operationId, benchmarkRequests: 0 } };
    },
    // Synthetic stand-in for the Goal consent envelope check (synchronous, asks nothing).
    ...(ports.paid ? { assertPaidAuthority(input) { calls.paid++; assert.equal(input.profile.kind, 'paid'); return ports.paid(input); } } : {}),
  };
  if (ports.noOffline) delete options.assertOfflineAuthority;
  controller = await createWorkflowGoalExecutionController(options);
  return { ...f, parent, controller, options, calls };
}

test('native coordinator uses real submission ACK, original capture and durable exactly-once result', async t => {
  const f = await fixture(t); const value = submission();
  const a = f.controller.execute(value), b = f.controller.execute({ ...value }); assert.equal(a, b);
  const status = await a; assert.equal(status.phase, 'settled'); assert.equal(status.acknowledged, true);
  assert.deepEqual(f.controller.result(identity(value)), { operation: 'op-one', benchmarkRequests: 0 });
  assert.equal(f.calls.captures, 1); assert.equal(f.calls.drivers, 1); assert.ok(f.calls.offline > 0);
  assert.equal((await f.controller.execute(value)).phase, 'settled'); assert.equal(f.calls.drivers, 1);
  await assert.rejects(createWorkflowGoalExecutionController(f.options), /already allocated/);
  const directory = join(f.parent, 'journal', 'sessions', goalHash({ operationId: 'op-one' }));
  const names = (await readdir(directory)).filter(name => /^\d{10}\.json$/.test(name)).sort();
  const journal = JSON.parse(await readFile(join(directory, names.at(-1)), 'utf8'));
  assert.equal(journal.record.phase, 'settled'); assert.equal(journal.record.ownerId, 'original-component-fixture');
});

test('original driver grant is exact owner/operation/snapshot-bound, offline only, and retired after driver exit', async t => {
  let saved, fields;
  const f = await fixture(t, { async driver(input) {
    saved = input.grant;
    fields = [f.lifetime, 0, input.request.operationId, input.profile.profileHash, goalExecutionCapturedSnapshot(input.capture).snapshotHash];
    assert.equal(assertGoalExecutionDriverGrantCurrent(saved, ...fields), 'offline');
    assert.throws(() => assertGoalExecutionDriverGrantCurrent({ ...saved }, ...fields), /grant unavailable|mismatched/);
    assert.throws(() => assertGoalExecutionDriverGrantCurrent(saved, {}, ...fields.slice(1)), /mismatched/);
    assert.throws(() => assertGoalExecutionDriverGrantCurrent(saved, f.lifetime, 0, 'wrong-operation', ...fields.slice(3)), /mismatched/);
    assert.equal(JSON.stringify(saved), '{}', 'live grant has no serialized authority');
    const budget = workflowGoalHostRequestBudget(f.lifetime), before = await budget.settledRequestCount();
    await assert.rejects(openWorkflowGoalNativeRequests({ lifetime: f.lifetime, grant: saved, capture: input.capture,
      operationId: input.request.operationId, evidenceRoot: join(f.parent, 'native-budget'),
      socketPath: join(f.parent, 'native.sock'), attemptKey: 'negative-offline-only' }), /Offline execution cannot/);
    assert.equal(await budget.settledRequestCount(), before, 'offline qualification does not debit real physical requests');
    return { kind: 'known', output: { benchmarkRequests: 0 } };
  } });
  await f.controller.execute(submission());
  assert.throws(() => assertGoalExecutionDriverGrantCurrent(saved, ...fields), /grant unavailable|mismatched/);
});

test('original stop revokes a pending driver grant without joining that driver continuation', async t => {
  const entered = deferred(), release = deferred(); t.after(() => release.resolve()); let grant, fields;
  const f = await fixture(t, { async driver(input) {
    grant = input.grant;
    fields = [f.lifetime, 0, input.request.operationId, input.profile.profileHash, goalExecutionCapturedSnapshot(input.capture).snapshotHash];
    entered.resolve(); await release.promise; return { kind: 'known', output: null };
  } });
  const work = f.controller.execute(submission()); void work.catch(() => undefined); await entered.promise;
  assert.equal(assertGoalExecutionDriverGrantCurrent(grant, ...fields), 'offline');
  await f.controller.stop();
  assert.throws(() => assertGoalExecutionDriverGrantCurrent(grant, ...fields), /revoked|retired|stopped|current|aborted/i);
  release.resolve(); await assert.rejects(work);
});

test('T03 owned retirement preserves every cleanup failure without joining a pending driver', async t => {
  const entered = deferred(), releaseDriver = deferred(), releaseCleanup = deferred();
  t.after(() => { releaseDriver.resolve(); releaseCleanup.resolve(); });
  let driverDone = false, stopped = false, cleanupCalls = 0;
  const first = new Error('T03 first owned cleanup failed');
  const second = new Error('T03 second owned cleanup failed');
  const f = await fixture(t, { async driver({ signal }) {
    entered.resolve(); await releaseDriver.promise; driverDone = true;
    assert.equal(signal.aborted, true); return { kind: 'known', output: null };
  } });
  const work = f.controller.execute(submission()); void work.catch(() => undefined);
  await Promise.race([entered.promise, work.then(() => { throw Error('driver never entered'); })]);
  bindWorkflowGoalHostLifetimeFence(f.lifetime, () => {
    cleanupCalls++; assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, true); throw first;
  });
  bindWorkflowGoalHostLifetimeFence(f.lifetime, async () => {
    cleanupCalls++; assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, true);
    await releaseCleanup.promise; throw second;
  });
  const drain = f.controller.stop();
  assert.equal(revokeWorkflowGoalHostLifetime(f.lifetime), drain);
  const outcome = drain.then(() => { stopped = true; return null; }, error => { stopped = true; return error; });
  assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, true);
  assert.equal(f.controller.status(identity(submission())).phase, 'unknown');
  await new Promise(setImmediate);
  assert.equal(cleanupCalls, 2); assert.equal(stopped, false, 'one rejection cannot detach other owned cleanup');
  assert.equal(driverDone, false);
  releaseCleanup.resolve(); const failure = await outcome;
  assert.equal(driverDone, false, 'all owned cleanup settles while the raw driver is still pending');
  await assert.rejects(f.controller.execute(submission('after-cleanup-failure')), /retired|revoked/);
  releaseDriver.resolve(); await assert.rejects(work, /UNKNOWN|retired|revoked/);
  // Preserve exact original Error identities through an aggregate/cause chain.
  // First-error-only rejection discards evidence and MUST fail this regression.
  const retained = new Set();
  const visit = error => {
    if (!error || retained.has(error)) return;
    retained.add(error);
    if (error instanceof AggregateError) for (const child of error.errors) visit(child);
    if (error.cause) visit(error.cause);
  };
  visit(failure);
  assert(retained.has(first), 'first owned cleanup failure must remain reachable');
  assert(retained.has(second), 'second owned cleanup failure must remain reachable');
});

test('native lifetime does not grant offline authority', async t => {
  const f = await fixture(t, { noOffline: true });
  await assert.rejects(f.controller.execute(submission()), /UNKNOWN/);
  assert.equal(f.controller.status(identity(submission())).phase, 'unknown'); assert.equal(f.calls.drivers, 0);
});

test('native coordinator refuses a copied/different-owner capture before driver launch', async t => {
  const f = await fixture(t, { foreignOwner: Object.freeze({}) });
  await assert.rejects(f.controller.execute(submission()), /UNKNOWN/);
  assert.equal(f.controller.status(identity(submission())).phase, 'unknown'); assert.equal(f.calls.drivers, 0);
});

test('capture custody requires the exact original owner and coordinator epoch', async t => {
  let capture, owner;
  const f = await fixture(t, { onCapture(handle, input) { capture = handle; owner = input.owner; } });
  await f.controller.execute(submission());
  assert.doesNotThrow(() => assertGoalExecutionCaptureBinding(capture, owner, 0, 'op-one'));
  assert.throws(() => assertGoalExecutionCaptureBinding(capture, {}, 0, 'op-one'), /different original host/);
  assert.throws(() => assertGoalExecutionCaptureBinding(capture, owner, 1, 'op-one'), /different original host/);
  assert.throws(() => assertGoalExecutionCaptureBinding(capture, owner, 0, 'op-two'), /different original operation/);
  assert.throws(() => assertGoalExecutionCaptureBinding({ ...capture }, owner, 0, 'op-one'), /original|capture|handle/i);
});

test('native paid operation releases only through the consent check; absence or refusal sends nothing, nothing is asked', async t => {
  const absent = await fixture(t);
  await assert.rejects(absent.controller.execute(submission('paid-one', 'paid')), /UNKNOWN.*paid authority unavailable/);
  assert.equal(absent.calls.drivers, 0);
  const refused = await fixture(t, { paid() { throw new Error('outside the consented envelope'); } });
  await assert.rejects(refused.controller.execute(submission('paid-one', 'paid')), /UNKNOWN.*outside the consented envelope/);
  assert.equal(refused.calls.drivers, 0); assert.equal(refused.calls.paid, 1);
  assert.equal(workflowGoalHostLifetimeSignal(refused.lifetime).aborted, true);
  const seen = [];
  const allowed = await fixture(t, { paid({ request, capture }) { seen.push([request.operationId, assertGoalExecutionCaptureBinding(capture, allowed.lifetime, 0, request.operationId)]); } });
  assert.equal((await allowed.controller.execute(submission('paid-one', 'paid'))).phase, 'settled');
  assert.equal(allowed.calls.paid, 2, 'checked before approved and again right before launch');
  assert.equal(allowed.calls.drivers, 1); assert.deepEqual(seen.map(([id]) => id), ['paid-one', 'paid-one']);
});

test('retirement joins journal/channel, not an arbitrary capture or driver promise', async t => {
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const f = await fixture(t, { async driver({ signal }) { entered.resolve(); await release.promise;
    assert.equal(signal.aborted, true); return { kind: 'known', output: { late: true } }; } });
  const work = f.controller.execute(submission()); void work.catch(() => undefined);
  await Promise.race([entered.promise, work.then(() => { throw Error('driver never entered'); })]);
  await f.controller.stop();
  assert.equal(f.controller.status(identity(submission())).phase, 'unknown');
  release.resolve(); await assert.rejects(work, /retired|revoked|original|stopped/i);
  assert.equal(f.controller.status(identity(submission())).phase, 'unknown');
});

test('UNKNOWN fences the original lifetime and cannot be replayed with another operation ID', async t => {
  const f = await fixture(t, { async driver() { return { kind: 'unknown' }; } });
  await assert.rejects(f.controller.execute(submission()), /UNKNOWN/);
  assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, true);
  await assert.rejects(f.controller.execute(submission('op-two')), /retired|revoked/);
  assert.equal(f.calls.drivers, 1);
});

test('one original controller serializes queued jobs and reserves before yielding', async t => {
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const f = await fixture(t, { async driver({ request }) {
    if (request.operationId === 'op-one') { entered.resolve(); await release.promise; }
    return { kind: 'known', output: { operation: request.operationId } };
  } });
  const first = f.controller.execute(submission());
  await Promise.race([entered.promise, first.then(() => { throw Error('driver never entered'); })]);
  const second = f.controller.execute(submission('op-two')); await delay(5);
  assert.equal(f.calls.drivers, 1); release.resolve();
  assert.equal((await first).phase, 'settled'); assert.equal((await second).phase, 'settled');
  assert.equal(f.calls.drivers, 2);
});

test('stop during original capture does not join it or let its late bytes launch', async t => {
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const f = await fixture(t, { async beforeCapture() { entered.resolve(); await release.promise; } });
  const work = f.controller.execute(submission()); void work.catch(() => undefined);
  await Promise.race([entered.promise, work.then(() => { throw Error('capture never entered'); })]);
  await f.controller.stop(); assert.equal(f.controller.status(identity(submission())).phase, 'revoked');
  release.resolve(); await work;
  assert.equal(f.controller.status(identity(submission())).phase, 'revoked'); assert.equal(f.calls.drivers, 0);
});

test('collision fences before a reserved first operation can start', async t => {
  const f = await fixture(t);
  const first = f.controller.execute(submission()); void first.catch(() => undefined);
  await assert.rejects(f.controller.execute(submission('op-one', 'paid')), /identity collision/);
  await assert.rejects(first, /retired|revoked/);
  assert.equal(f.calls.captures, 0); assert.equal(f.calls.drivers, 0);
});

test('queued original operation capacity is bounded before submission/capture', async t => {
  const f = await fixture(t, { maximumOperations: 1 });
  const first = f.controller.execute(submission());
  await assert.rejects(f.controller.execute(submission('op-two')), /capacity exhausted/);
  assert.equal((await first).phase, 'settled'); assert.equal(f.calls.drivers, 1);
  assert.equal((await f.controller.execute(submission())).phase, 'settled'); assert.equal(f.calls.captures, 1);
});

test('asynchronous offline assertion is refused rather than treated as permission', async t => {
  const f = await fixture(t, { offline: async () => {} });
  await assert.rejects(f.controller.execute(submission()), /UNKNOWN/);
  assert.equal(f.calls.drivers, 0);
});

test('asynchronous paid consent check is refused rather than treated as permission', async t => {
  const f = await fixture(t, { paid: async () => {} });
  await assert.rejects(f.controller.execute(submission('paid-one', 'paid')), /UNKNOWN/);
  assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, true);
  assert.equal(f.calls.drivers, 0);
});

test('original source drift after capture cannot release an offline driver', async t => {
  const f = await fixture(t, { onCapture() { f.setSourceHook(async () => { throw Error('fixture source drift'); }); } });
  assert.equal((await f.controller.execute(submission())).phase, 'revoked');
  assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, true);
  assert.equal(f.calls.drivers, 0);
});

test('F1 capture for operation A cannot authorize or launch operation B', async t => {
  let original;
  const launched = [];
  const f = await fixture(t, { reuseCapture: () => original, onCapture(handle) { original = handle; },
    offline({ request }) { assert.equal(request.operationId, 'op-one'); },
    async driver({ request }) { launched.push(request.operationId); return { kind: 'known', output: null }; } });
  assert.equal((await f.controller.execute(submission())).phase, 'settled');
  await assert.rejects(f.controller.execute(submission('op-two')), /UNKNOWN/);
  assert.deepEqual(launched, ['op-one']);
});

test('F2 late source uncertainty after paid release fences the lifetime before launch', async t => {
  const value = submission('paid-one', 'paid');
  const f = await fixture(t, { paid() {},
    async captureSource() {
      if (f.controller.status(identity(value)).phase === 'approved') throw Error('late original capture uncertainty');
    },
  });
  await assert.rejects(f.controller.execute(value), /UNKNOWN|retired|revoked/);
  assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, true); assert.equal(f.calls.drivers, 0);
});

test('F2 stop during paid release revokes before launch and does not join the pending check', async t => {
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const value = submission('paid-one', 'paid');
  const f = await fixture(t, { paid() {},
    async captureSource() {
      if (f.controller.status(identity(value)).phase === 'approved') { entered.resolve(); await release.promise; }
    },
  });
  const work = f.controller.execute(value); void work.catch(() => undefined);
  await Promise.race([entered.promise, work.then(() => { throw Error('release gate never entered'); })]);
  await f.controller.stop(); assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, true);
  release.resolve(); assert.equal((await work).phase, 'revoked', 'stop before launch is a definite revocation');
  assert.equal(f.calls.drivers, 0);
});

test('thrown driver error stays UNKNOWN/no-replay but its sanitized cause reaches the host-work error', async t => {
  let calls = 0;
  const f = await fixture(t, { async driver() { calls++; throw new Error(`Cannot connect to the Docker daemon at unix://${SYNTHETIC_HOME}/.docker/run/docker.sock API_KEY=sk-ant-secretsecret`); } });
  const rejection = await f.controller.execute(submission()).then(() => assert.fail('must reject'), error => error);
  assert.match(rejection.message, /^Execution UNKNOWN \(advance-unknown\): Error: Cannot connect to the Docker daemon/);
  assert.ok(!rejection.message.includes('sk-ant') && !rejection.message.includes(SYNTHETIC_HOME));
  const status = f.controller.status(identity(submission()));
  assert.equal(status.phase, 'unknown'); assert.equal(status.reason, 'advance-unknown');
  assert.match(status.error, /Docker daemon/);
  assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, true);
  await assert.rejects(f.controller.execute(submission('op-two')), /retired|revoked/);
  assert.equal(calls, 1, 'no retry');
});
