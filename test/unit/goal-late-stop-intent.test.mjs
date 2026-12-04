import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reconcileTerminalWorkflowStopIntent } from '../../.tmp/unit/engine.js';
import { acquireRunFileLease, readWorkflowStopIntent, requestWorkflowStop, setRunLeaseTestHooksForTests,
  workflowRunDir, workflowRunPath, workflowStopIntentPath, writeJsonAtomic } from '../../.tmp/unit/store.js';

test('A9R2-02: late stop reconciles after completion, not while cleanup still owns the lease', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'goal-late-stop-')), id = 'workflow_late_stop';
  t.after(async () => { setRunLeaseTestHooksForTests(); await rm(cwd, { recursive: true, force: true }); });
  await mkdir(workflowRunDir(cwd, id), { recursive: true });
  const publish = status => writeJsonAtomic(workflowRunPath(cwd, id), {
    schemaVersion: 1, runId: id, backend: { type: 'subagent' }, status, tasks: [{ taskId: 'task-1', kind: 'goal', status }],
  });
  await publish('running');
  const publishing = Promise.withResolvers(), finish = Promise.withResolvers();
  setRunLeaseTestHooksForTests({ async onBeforeExclusiveLink({ file }) {
    if (file === workflowStopIntentPath(cwd, id)) { publishing.resolve(); await finish.promise; }
  } });
  const stop = requestWorkflowStop(cwd, id);
  try {
    await publishing.promise;
    await publish('completed'); // original run finishes before the observer publishes its stop
  } finally { finish.resolve(); await stop; }
  assert.ok(await readWorkflowStopIntent(cwd, id));
  const lease = await acquireRunFileLease(cwd, id, 'supervisor');
  assert.ok(lease);
  try {
    assert.equal(await reconcileTerminalWorkflowStopIntent(cwd, id), false);
    assert.ok(await readWorkflowStopIntent(cwd, id), 'cannot clear while original owner holds cleanup lease');
  } finally { await lease.release(); }
  assert.equal(await reconcileTerminalWorkflowStopIntent(cwd, id), true);
  assert.equal(await readWorkflowStopIntent(cwd, id), undefined);

  await publish('running');
  await requestWorkflowStop(cwd, id);
  assert.equal(await reconcileTerminalWorkflowStopIntent(cwd, id), false);
  assert.ok(await readWorkflowStopIntent(cwd, id), 'unconfirmed cleanup stays pending even without a lease');
});
