// NONAUTHORITY offline plumbing. GD: the real offline lane revokes the original
// lifetime (controller UNKNOWN fence / factory stopOwned) BEFORE the work promise
// rejects. The abort listener then flips running->unknown without a cause and
// the catch used to skip (phase !== running), dropping the original error.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createGoalHostWorkQueue, goalHostWorkBlockedMessage } from '../../.tmp/unit/goal-host-work.js';
import { revokeWorkflowGoalHostLifetime } from '../../.tmp/unit/goal-workflow-runtime.js';
import { goalHostWorkFixture } from './helpers/goal-host-work-fixture.mjs';
const identity = n => ({ id: `generation-${n}`, fingerprint: String(n).repeat(64) });
async function until(predicate) { const end = Date.now() + 5000; while (!predicate()) { assert.ok(Date.now() < end, 'bounded fixture wait'); await delay(5); } }

test('work that revokes the lifetime before throwing keeps UNKNOWN and the original error (no retry)', async t => {
  const f = await goalHostWorkFixture(t); let calls = 0, settled = false;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => {
    calls++;
    try {
      void revokeWorkflowGoalHostLifetime(f.lifetime).catch(() => undefined); // controller UNKNOWN fence
      throw new Error('Execution UNKNOWN (advance-unknown): Error: docker create refused');
    } finally { settled = true; }
  });
  queue.startAfterLease();
  await until(() => settled); await delay(20);
  const observed = queue.observe('generation-1');
  assert.equal(observed.phase, 'unknown');
  assert.match(observed.error ?? '', /UNKNOWN \(advance-unknown\): Error: docker create refused/);
  assert.match(goalHostWorkBlockedMessage(observed), /Details: .*docker create refused/);
  assert.equal(calls, 1);
});

test('work that revokes the lifetime and reports an UNKNOWN object keeps its error', async t => {
  const f = await goalHostWorkFixture(t); let settled = false;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => {
    await revokeWorkflowGoalHostLifetime(f.lifetime).catch(() => undefined);
    settled = true;
    return { phase: 'unknown', error: 'advance-unknown: Error: reported cause' };
  });
  queue.startAfterLease();
  await until(() => settled); await delay(20);
  const observed = queue.observe('generation-1');
  assert.equal(observed.phase, 'unknown');
  assert.match(observed.error ?? '', /reported cause/);
});

test('a lifetime revoke with no work error still yields plain UNKNOWN (no invented cause)', async t => {
  const f = await goalHostWorkFixture(t); let release;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), () => new Promise(resolve => { release = resolve; }));
  queue.startAfterLease();
  await until(() => release);
  await revokeWorkflowGoalHostLifetime(f.lifetime).catch(() => undefined);
  assert.deepEqual(queue.observe('generation-1'), { ...identity(1), phase: 'unknown' });
  release('known'); await delay(20);
  assert.deepEqual(queue.observe('generation-1'), { ...identity(1), phase: 'unknown' }, 'late known never upgrades a fenced UNKNOWN');
});
