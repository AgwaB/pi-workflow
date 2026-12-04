// GJ: an offline-failed driver result maps to host-work "denied". The original
// sanitized cause must survive into the blocked message (evidence only: denied
// stays denied, never retried, never upgraded).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createGoalHostWorkQueue, goalHostWorkBlockedMessage } from '../../.tmp/unit/goal-host-work.js';
import { goalOfflineFailureReason } from '../../.tmp/unit/goal-execution-offline-driver.js';
import { goalHostWorkFixture } from './helpers/goal-host-work-fixture.mjs';
const identity = n => ({ id: `generation-${n}`, fingerprint: String(n).repeat(64) });
async function until(predicate) { const end = Date.now() + 5000; while (!predicate()) { assert.ok(Date.now() < end, 'bounded fixture wait'); await delay(5); } }

test('reported DENIED detail is kept, sanitized, and shown in the blocked message', async t => {
  const f = await goalHostWorkFixture(t); let calls = 0;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => { calls++; return { phase: 'denied',
    error: 'offline-failed: Docker bridge refused stdout protocol/late frame; token=hunter2 at /private/tmp/x/y' }; });
  queue.stage(identity(2), async () => 'denied');
  queue.startAfterLease();
  await until(() => ['generation-1', 'generation-2'].every(key => queue.observe(key).phase !== 'running'));
  const observed = queue.observe('generation-1');
  assert.equal(observed.phase, 'denied');
  assert.match(observed.error, /^offline-failed: Docker bridge refused stdout protocol\/late frame/);
  assert.ok(!observed.error.includes('hunter2') && !observed.error.includes('/private/tmp/x'));
  queue.startAfterLease(); await delay(10); assert.equal(calls, 1, 'DENIED is never retried');
  const message = goalHostWorkBlockedMessage(observed);
  assert.match(message, /Details: offline-failed: Docker bridge refused stdout protocol/);
  assert.match(message, /denied/);
  assert.deepEqual(queue.observe('generation-2'), { ...identity(2), phase: 'denied' });
});

test('offline failure reason names the docker/bridge/entry cause, bounded', () => {
  const reason = goalOfflineFailureReason({
    errors: ['Docker bridge refused stdout protocol/late frame', 'Bridge malformed/unsupported/bounded frame refused'],
    jobStatus: 'failed', entryExitCode: 137, bridgePhase: 'failed', exactFinal: false, finalSeen: false,
    scoringState: 'idle', scoringFailure: null, coverage: false, pending: false });
  assert.match(reason, /Docker bridge refused stdout protocol\/late frame/);
  assert.match(reason, /entry exit 137/);
  assert.match(reason, /bridge failed/);
  assert.match(reason, /no final frame/);
  assert.ok(reason.length <= 1000);
  const many = goalOfflineFailureReason({ errors: Array.from({ length: 200 }, (_, i) => `err-${i} ${'x'.repeat(50)}`),
    jobStatus: 'failed', entryExitCode: null, bridgePhase: null, exactFinal: false, finalSeen: false,
    scoringState: 'failed', scoringFailure: 'bad scorer input', coverage: false, pending: true });
  assert.ok(many.length <= 1000);
  assert.match(many, /scoring failed: bad scorer input/);
});

test('source: driver publishes the failure reason and factory keeps it on denied', async () => {
  const driver = await readFile(new URL('../../src/goal-execution-offline-driver.ts', import.meta.url), 'utf8');
  assert.match(driver, /\.\.\.\(completed \? \{\} : \{ failure: goalOfflineFailureReason\(/);
  const factory = await readFile(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
  assert.match(factory, /if \(data\.status !== "offline-completed"\) return Object\.freeze\(\{ phase: "denied" as const, error:/);
  const engine = await readFile(new URL('../../src/engine.ts', import.meta.url), 'utf8');
  assert.match(engine, /lastMessage: goalHostWorkBlockedMessage\(observed\)/);
});
