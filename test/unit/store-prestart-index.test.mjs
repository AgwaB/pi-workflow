import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as s from '../../.tmp/unit/store.js';
const tmp = new URL('../../.tmp/', import.meta.url).pathname;
const enospc = () => Object.assign(new Error('injected ENOSPC'), { code: 'ENOSPC' });
async function project(t) {
  const cwd = await mkdtemp(join(tmp, 'ks-store-'));
  t.after(async () => { s.setRunLeaseTestHooksForTests(); await rm(cwd, { recursive: true, force: true }); });
  return cwd;
}

test('A1: index and run-file locks abandoned in memory when both release and marker fail with ENOSPC', async t => {
  const cwd = await project(t);
  const abandoned = [];
  s.setRunLeaseTestHooksForTests({ onBeforeReleaseLockRename() { throw enospc(); },
    onBeforeAbandonLock({ lockFile }) { abandoned.push(lockFile); throw enospc(); } });
  assert.equal((await s.updateIndex(cwd)).schemaVersion, 1);
  assert.equal(await s.withRunLease(cwd, 'workflow_ks', async () => 42), 42);
  const fileLease = await s.acquireRunFileLease(cwd, 'workflow_ks', 'other');
  await assert.rejects(fileLease.release(), e => e instanceof AggregateError && e.errors.every(x => x.code === 'ENOSPC'));
  const root = s.workflowsRoot(cwd), dir = s.workflowRunDir(cwd, 'workflow_ks');
  assert.deepEqual(abandoned, [join(root, 'index.lock'), join(dir, 'supervisor.lock'), join(dir, 'other.lock')]);
  for (const path of abandoned) assert.equal((await readFile(path, 'utf8')).split('\n')[1], String(process.pid));
  assert.ok((await readdir(dir)).every(x => !x.includes('.abandoned-')));
  s.setRunLeaseTestHooksForTests();
  assert.equal(await s.withRunLease(cwd, 'workflow_ks', async () => 43), 43);
  const replacement = await s.acquireRunFileLease(cwd, 'workflow_ks', 'other');
  assert.ok(replacement); await replacement.release();
  assert.equal((await s.updateIndex(cwd)).schemaVersion, 1);
});

test('A1: an active local owner is not reclaimed while its write or release is in progress', async t => {
  const cwd = await project(t);
  let enter, unblock;
  const entered = new Promise(resolve => { enter = resolve; });
  const release = new Promise(resolve => { unblock = resolve; });
  s.setRunLeaseTestHooksForTests({ async onBeforeReleaseLockRename({ lockFile }) {
    if (lockFile.endsWith('supervisor.lock')) { enter(); await release; }
  } });
  const inFlight = s.withRunLease(cwd, 'workflow_ks', async () => 'owner');
  await entered;
  try { assert.equal(await s.withRunLease(cwd, 'workflow_ks', async () => 'must not run'), undefined); }
  finally { unblock(); await inFlight; }
});

test('A1-OWNER-PROVENANCE: unknown same-PID owners (legacy and current format) are not locally abandoned', async t => {
  const cwd = await project(t);
  const dir = s.workflowRunDir(cwd, 'workflow_foreign_owner');
  await mkdir(dir, { recursive: true });
  for (const length of [12, 24]) {
    const path = join(dir, 'supervisor.lock');
    const issuedByOtherModule = `${process.pid}-${'a'.repeat(length)}\n${process.pid}\n${new Date().toISOString()}\n`;
    await writeFile(path, issuedByOtherModule);
    assert.equal(await s.acquireRunFileLease(cwd, 'workflow_foreign_owner', 'supervisor', 0), undefined);
    assert.equal(await readFile(path, 'utf8'), issuedByOtherModule);
  }
});

test('A2: a post-publication index failure warns, preserves the returned run, and is repairable', async t => {
  const cwd = await project(t);
  const runId = 'workflow_ks_index_failure';
  const compiled = { name: 'cache failure', type: 'chain', cwd, backend: { type: 'local' }, tasks: [{ id: 'never-dispatched', kind: 'model', agent: 'fixture',
    agentPath: '', cwd, roleNames: [], runtime: { approvalMode: 'non-interactive' }, safety: { permission: { status: 'pending' } } }] };
  const { run } = await s.createRunRecord(cwd, compiled, 'fixture.json', { runId });
  let writes = 0;
  s.setRunLeaseTestHooksForTests({ onBeforeAtomicRename({ file }) {
    if (file === s.workflowIndexPath(cwd)) { writes++; throw enospc(); }
  } });
  const warnings = [];
  const observe = warning => { if (warning.code === 'WORKFLOW_INDEX_UPDATE_FAILED') warnings.push(warning.message); };
  process.on('warning', observe);
  try {
    const returned = await s.withRunLease(cwd, runId, async signal => { await s.writeRunRecord(cwd, run, signal); return run.runId; });
    assert.equal(returned, runId);
    assert.equal(writes, 1);
    const onDisk = JSON.parse(await readFile(s.workflowRunPath(cwd, runId), 'utf8'));
    assert.equal(onDisk.tasks[0].status, 'pending');
    assert.equal(onDisk.tasks[0].startedAt, undefined);
    assert.deepEqual(await readdir(join(s.workflowRunDir(cwd, runId), 'tasks')), []);
    assert.equal(warnings.length, 1);
  } finally { process.off('warning', observe); }
  s.setRunLeaseTestHooksForTests();
  assert.equal((await s.updateIndex(cwd)).runs[0].runId, runId);
});
