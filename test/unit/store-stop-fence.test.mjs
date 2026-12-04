// NONAUTHORITY offline stop ordering; not complete descendant containment proof.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerWorkflowStopFence, requestWorkflowStop, readWorkflowStopIntent } from '../../.tmp/unit/store.js';
async function fixture(t) { const cwd = await mkdtemp(join(tmpdir(), 'goal-stop-fence-')); t.after(() => rm(cwd, { recursive: true, force: true })); return cwd; }

test('original native stop fence fires synchronously before first filesystem yield and only once', async t => {
  const cwd = await fixture(t); let calls = 0;
  const unregister = registerWorkflowStopFence(cwd, 'original', () => { calls++; return undefined; });
  const stopping = requestWorkflowStop(cwd, 'original'); assert.equal(calls, 1);
  await stopping; await requestWorkflowStop(cwd, 'original'); assert.equal(calls, 1); unregister();
  assert.equal((await readWorkflowStopIntent(cwd, 'original')).runId, 'original');
});
test('all sibling fences run despite error and durable stop intent is preserved', async t => {
  const cwd = await fixture(t); let siblings = 0;
  registerWorkflowStopFence(cwd, 'original', () => { throw new Error('owned cleanup fence failure'); });
  registerWorkflowStopFence(cwd, 'original', () => { siblings++; return undefined; });
  await assert.rejects(requestWorkflowStop(cwd, 'original'), /fence failed.*durable stop intent/);
  assert.equal(siblings, 1); assert.ok(await readWorkflowStopIntent(cwd, 'original'));
});
test('asynchronous stop fence contract is refused, rejection observed, intent still published', async t => {
  const cwd = await fixture(t);
  registerWorkflowStopFence(cwd, 'original', () => Promise.reject(new Error('bad async fence')));
  await assert.rejects(requestWorkflowStop(cwd, 'original'), /Original stop fence failed/);
  assert.ok(await readWorkflowStopIntent(cwd, 'original'));
});
test('unregister and exact run identity do not affect siblings', async t => {
  const cwd = await fixture(t); let original = 0, sibling = 0;
  const unregister = registerWorkflowStopFence(cwd, 'original', () => { original++; return undefined; });
  const unregisterSibling = registerWorkflowStopFence(cwd, 'sibling', () => { sibling++; return undefined; });
  t.after(unregisterSibling); unregister(); await requestWorkflowStop(cwd, 'original');
  assert.equal(original, 0); assert.equal(sibling, 0);
});
