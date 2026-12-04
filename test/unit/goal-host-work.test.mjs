// NONAUTHORITY offline plumbing, not real human/Goal/backend qualification.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createGoalHostWorkQueue } from '../../.tmp/unit/goal-host-work.js';
import { workflowGoalHostLifetimeSignal } from '../../.tmp/unit/goal-workflow-runtime.js';
import { goalHostWorkFixture } from './helpers/goal-host-work-fixture.mjs';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const identity = n => ({ id: `generation-${n}`, fingerprint: String(n).repeat(64) });
async function until(predicate) { const end = Date.now() + 5000; while (!predicate()) { assert.ok(Date.now() < end, 'bounded fixture wait'); await delay(5); } }

test('original host queue reserves before yield, starts once, retains precise wakes and fingerprints', async t => {
  const f = await goalHostWorkFixture(t), done = deferred(); let calls = 0;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => { calls++; await done.promise; return 'known'; });
  assert.equal(calls, 0); const stagedWake = queue.wakeGeneration;
  queue.startAfterLease(); queue.startAfterLease();
  await until(() => calls === 1); queue.consumeWake(stagedWake);
  assert.equal(queue.dirty, true, 'reservation wake newer than observed scheduler pass');
  done.resolve(); await until(() => queue.observe('generation-1').phase === 'settled');
  assert.equal(queue.stage(identity(1), async () => { calls++; return 'known'; }).phase, 'settled');
  queue.startAfterLease(); assert.equal(calls, 1);
  assert.throws(() => queue.stage({ ...identity(1), fingerprint: 'b'.repeat(64) }, async () => 'known'), /identity changed/);
  queue.consumeWake(queue.wakeGeneration); assert.equal(queue.dirty, false);
});

test('native hold prevents starts, released hold cannot later deny, active work is not aborted', async t => {
  const f = await goalHostWorkFixture(t), done = deferred(); let calls = 0;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  const hold = queue.holdStarts();
  queue.stage(identity(1), async signal => { calls++; await done.promise; assert.equal(signal.aborted, false); return 'known'; });
  queue.startAfterLease(); await delay(10); assert.equal(calls, 0);
  hold.release(); hold.deny(); queue.startAfterLease(); await until(() => calls === 1);
  const inFlightHold = queue.holdStarts(); assert.equal(workflowGoalHostLifetimeSignal(f.lifetime).aborted, false);
  done.resolve(); await until(() => queue.observe('generation-1').phase === 'settled'); inFlightHold.release();
});

test('hold acquired during source recheck is rechecked before invoking original work', async t => {
  const f = await goalHostWorkFixture(t), source = deferred(), entered = deferred(); let calls = 0;
  f.setSourceHook(async () => { entered.resolve(); await source.promise; });
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => { calls++; return 'known'; }); queue.startAfterLease();
  await entered.promise; const hold = queue.holdStarts(); source.resolve();
  await until(() => queue.observe('generation-1').phase === 'staged'); assert.equal(calls, 0);
  hold.release(); queue.startAfterLease(); await until(() => queue.observe('generation-1').phase === 'settled'); assert.equal(calls, 1);
});

test('stop before work starts is revoked, never UNKNOWN or launched', async t => {
  const f = await goalHostWorkFixture(t); let calls = 0;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => { calls++; return 'known'; }); await queue.stop();
  assert.equal(queue.observe('generation-1').phase, 'revoked'); assert.equal(calls, 0);
  assert.throws(() => queue.startAfterLease(), /revoked|aborted|current/);
});

test('stop joins owned cleanup, not arbitrary work completion; late success cannot clear UNKNOWN', async t => {
  const done = deferred(), cleanup = deferred(), entered = deferred();
  t.after(() => { done.resolve(); cleanup.resolve(); });
  const f = await goalHostWorkFixture(t);
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => { await cleanup.promise; } });
  queue.stage(identity(1), async () => { entered.resolve(); await done.promise; return 'known'; }); queue.startAfterLease();
  await entered.promise; let drained = false; const stopped = queue.stop().then(() => { drained = true; });
  assert.equal(queue.observe('generation-1').phase, 'unknown'); await delay(5); assert.equal(drained, false);
  cleanup.resolve(); await stopped; assert.equal(drained, true);
  done.resolve(); await delay(10); assert.equal(queue.observe('generation-1').phase, 'unknown');
});

test('lost original source refuses work without inventing an execution attempt', async t => {
  const f = await goalHostWorkFixture(t); let calls = 0;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => { calls++; return 'known'; });
  f.setSourceHook(async () => { throw new Error('source lost'); }); queue.startAfterLease();
  await until(() => queue.observe('generation-1').phase === 'revoked'); assert.equal(calls, 0);
});
