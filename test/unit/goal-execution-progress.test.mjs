// Paid progress projection (moved from the removed paid approval screen module).
import assert from 'node:assert/strict';
import test from 'node:test';
import { goalPaidExecutionProgress } from '../../.tmp/unit/goal-execution-progress.js';

const hash = letter => letter.repeat(64);

test('T10 progress is bounded secret-free DATA, never request usage inference or permission', () => {
  // Old journals may still carry waiting-approval/denied; they stay readable.
  for (const phase of ['requested', 'capturing', 'waiting-approval', 'approved', 'running', 'settled', 'denied', 'revoked', 'unknown']) {
    const status = { operationId: 'paid-operation', requestFingerprint: hash('1'), phase, acknowledged: true, snapshotHash: hash('b'), reason: 'DO-NOT-DISPLAY-RAW-REASON' };
    const data = goalPaidExecutionProgress(status);
    assert.equal(data.phase, phase); assert.equal(data.requests, 'not-observed'); assert.equal(data.usage, 'not-observed');
    assert(!JSON.stringify(data).includes('DO-NOT-DISPLAY')); assert(Object.isFrozen(data));
    assert.deepEqual(Object.keys(data).sort(), ['acknowledged', 'operationId', 'phase', 'requestFingerprint', 'requests', 'snapshotHash', 'usage'].sort());
  }
});

test('T10 progress projection refuses accessors/proxies and unknown fields without calling them', () => {
  let calls = 0;
  const bad = Object.defineProperty({}, 'phase', { enumerable: true, get() { calls++; return 'settled'; } });
  assert.throws(() => goalPaidExecutionProgress(bad));
  assert.throws(() => goalPaidExecutionProgress(new Proxy({}, { get() { calls++; } })));
  assert.throws(() => goalPaidExecutionProgress({ operationId: 'x', requestFingerprint: hash('1'), phase: 'running', acknowledged: true, snapshotHash: null, reason: null, extra: 1 }));
  assert.equal(calls, 0);
});
