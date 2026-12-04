// NONAUTHORITY offline plumbing. The original host error is diagnostic DATA only:
// it never changes UNKNOWN classification, never retries and never grants authority.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createGoalHostWorkQueue, sanitizeGoalHostWorkError, goalHostWorkBlockedMessage,
  GOAL_HOST_WORK_ERROR_MAX } from '../../.tmp/unit/goal-host-work.js';
import { createGoalExecutionSession, goalExecutionRequestFingerprint } from '../../.tmp/unit/goal-execution-session.js';
import { goalHostWorkFixture } from './helpers/goal-host-work-fixture.mjs';
// Synthetic macOS-style home (assembled so no literal home path is tracked).
const SYNTHETIC_HOME = ['', 'Users', 'someone'].join('/');
const identity = n => ({ id: `generation-${n}`, fingerprint: String(n).repeat(64) });
async function until(predicate) { const end = Date.now() + 5000; while (!predicate()) { assert.ok(Date.now() < end, 'bounded fixture wait'); await delay(5); } }
const secretText = `Cannot connect to the Docker daemon at unix://${SYNTHETIC_HOME}/.docker/run/docker.sock. ` +
  'ANTHROPIC_API_KEY=sk-ant-abcdefghijklmnop Authorization: Bearer abc.def.ghi token=hunter2 ' +
  'blob ' + 'Q'.repeat(40) + ' DOCKER_CONFIG=/private/tmp/x/docker-config';

test('sanitizer keeps the cause, strips secrets/env/home paths and caps length', () => {
  const text = sanitizeGoalHostWorkError(new Error(secretText));
  assert.match(text, /^Error: Cannot connect to the Docker daemon/);
  for (const leaked of ['sk-ant', 'hunter2', 'abc.def.ghi', 'QQQQQQQQQQQQQQQQQQQQQQQQ', SYNTHETIC_HOME, 'private/tmp/x'])
    assert.ok(!text.includes(leaked), `leaked ${leaked}: ${text}`);
  assert.ok(!/[\u0000-\u001f]/.test(sanitizeGoalHostWorkError(new Error('a\nb\u0000c'))));
  const long = sanitizeGoalHostWorkError(new Error('x '.repeat(5000)));
  assert.ok(long.length <= GOAL_HOST_WORK_ERROR_MAX);
  assert.equal(sanitizeGoalHostWorkError('plain'), 'plain');
  assert.equal(sanitizeGoalHostWorkError(undefined), 'unknown error (no message)');
  const cyclic = {}; cyclic.self = cyclic;
  assert.equal(typeof sanitizeGoalHostWorkError(cyclic), 'string');
  assert.equal(typeof sanitizeGoalHostWorkError({ get message() { throw new Error('trap'); } }), 'string');
});

test('thrown host work stays UNKNOWN (no retry) and keeps the sanitized original error', async t => {
  const f = await goalHostWorkFixture(t); let calls = 0;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => { calls++; throw new Error(secretText); });
  queue.startAfterLease();
  await until(() => queue.observe('generation-1').phase === 'unknown');
  const observed = queue.observe('generation-1');
  assert.match(observed.error, /Cannot connect to the Docker daemon/);
  assert.ok(!observed.error.includes('sk-ant'));
  assert.ok(Object.isFrozen(observed));
  queue.startAfterLease(); await delay(10); assert.equal(calls, 1, 'UNKNOWN is never retried');
  const message = goalHostWorkBlockedMessage(observed);
  assert.match(message, /UNKNOWN outcome; it is not resumed or retried/);
  assert.match(message, /Details: Error: Cannot connect to the Docker daemon/);
});

test('reported UNKNOWN detail is kept; plain results keep the old observation shape', async t => {
  const f = await goalHostWorkFixture(t);
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => ({ phase: 'unknown', error: 'advance-unknown: Error: docker ' + 'Z'.repeat(30) }));
  queue.stage(identity(2), async () => 'unknown');
  queue.stage(identity(3), async () => 'known');
  queue.startAfterLease();
  await until(() => ['generation-1', 'generation-2', 'generation-3'].every(key => queue.observe(key).phase !== 'running'));
  assert.equal(queue.observe('generation-1').phase, 'unknown');
  assert.equal(queue.observe('generation-1').error, 'advance-unknown: Error: docker [redacted]');
  assert.deepEqual(queue.observe('generation-2'), { ...identity(2), phase: 'unknown' });
  assert.deepEqual(queue.observe('generation-3'), { ...identity(3), phase: 'settled' });
  assert.equal(goalHostWorkBlockedMessage(undefined), 'Host work stopped with an UNKNOWN outcome; it is not resumed or retried.');
});

test('session driver failure keeps advance-unknown and exposes the sanitized error, not in the durable record', async () => {
  const hash = c => c.repeat(64), records = new Map(); let effects = 0;
  const owner = {}, origin = {};
  const session = createGoalExecutionSession({ ownerId: 'host', owner, epoch: 1, stopped: new AbortController().signal,
    profiles: [{ id: 'offline', kind: 'offline', profileHash: hash('b') }],
    assertLive() {}, assertOfflineAuthority() {},
    captureSnapshot: async () => ({ candidateHash: hash('a'), profileHash: hash('b'), snapshotHash: hash('c') }),
    assertSnapshotCurrent: async () => {},
    driver: async () => { effects++; throw new Error(secretText); },
    createExclusive: async record => { records.set(record.request.operationId, record); return 'created'; },
    update: async record => { records.set(record.request.operationId, record); } });
  const submission = { operationId: 'offline-generation-0', profileId: 'offline', expectedCandidateHash: hash('a') };
  const request = { ...submission, requestFingerprint: goalExecutionRequestFingerprint(submission) };
  const key = { operationId: request.operationId, requestFingerprint: request.requestFingerprint };
  await session.request(request, origin); session.acknowledgeSubmission(origin, key);
  const status = await session.advance(key);
  assert.equal(status.phase, 'unknown'); assert.equal(status.reason, 'advance-unknown');
  assert.match(status.error, /^Error: Cannot connect to the Docker daemon/);
  assert.ok(!status.error.includes('sk-ant'));
  assert.equal(session.status(key).error, status.error);
  assert.equal((await session.advance(key)).phase, 'unknown'); assert.equal(effects, 1, 'no retry');
  for (const record of records.values()) assert.equal('error' in record, false, 'durable session schema unchanged');
  await session.stop();
});
