// Offline real filesystem leases only. No Goal/approval/provider authority.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withRunLease, workflowRunDir, assertRunLeaseOwnership,
  setRunLeaseTestHooksForTests } from '../../.tmp/unit/store.js';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'goal-after-lease-'));
  t.after(async () => { setRunLeaseTestHooksForTests(); await rm(cwd, { recursive: true, force: true }); });
  return { cwd, id: 'root', lock: join(workflowRunDir(cwd, 'root'), 'supervisor.lock') };
}

test('post-release kickoff observes physical release and no inherited lease, without joining driver work', async t => {
  const { cwd, id, lock } = await fixture(t), driver = deferred(), entered = deferred();
  let work, callback = 0;
  const value = await withRunLease(cwd, id, async () => {
    await assertRunLeaseOwnership(cwd, id); assert(existsSync(lock)); return 'original';
  }, observation => {
    callback++; assert(Object.isFrozen(observation)); assert.deepEqual(observation, { cwd, runId: id });
    assert.equal(existsSync(lock), false);
    work = (async () => {
      await assert.rejects(assertRunLeaseOwnership(cwd, id), /Missing supervisor lease/);
      assert.equal(await withRunLease(cwd, id, async () => 'fresh'), 'fresh');
      entered.resolve(); await driver.promise;
    })();
    return undefined;
  });
  assert.equal(value, 'original'); assert.equal(callback, 1);
  await entered.promise; driver.resolve(); await work;
});

test('busy original lease does not invoke a release observer', async t => {
  const { cwd, id } = await fixture(t), entered = deferred(), gate = deferred();
  let callback = 0;
  const held = withRunLease(cwd, id, async () => { entered.resolve(); await gate.promise; return 1; });
  await entered.promise;
  try { assert.equal(await withRunLease(cwd, id, async () => 2, () => { callback++; return undefined; }), undefined); }
  finally { gate.resolve(); await held; }
  assert.equal(callback, 0);
});

test('failed action preserves its error and cannot kick background work', async t => {
  const { cwd, id, lock } = await fixture(t); let callback = 0;
  await assert.rejects(withRunLease(cwd, id, async () => { throw Error('original action failed'); },
    () => { callback++; return undefined; }), /original action failed/);
  assert.equal(callback, 0); assert.equal(existsSync(lock), false);
});

test('unconfirmed release preserves action result but cannot kick work', async t => {
  const { cwd, id } = await fixture(t); let callback = 0;
  setRunLeaseTestHooksForTests({ onBeforeReleaseLockRename() { throw Error('injected release failure'); } });
  assert.equal(await withRunLease(cwd, id, async () => 7,
    () => { callback++; return undefined; }), 7);
  assert.equal(callback, 0);
});

test('an async observer is refused and its rejection observed rather than awaited', { timeout: 2000 }, async t => {
  const { cwd, id, lock } = await fixture(t);
  await assert.rejects(withRunLease(cwd, id, async () => 1,
    () => Promise.reject(Error('invalid async observer'))), /return undefined synchronously/);
  assert.equal(existsSync(lock), false); await new Promise(setImmediate);
});

test('observer failure is reported only after successful physical release', async t => {
  const { cwd, id, lock } = await fixture(t);
  await assert.rejects(withRunLease(cwd, id, async () => 1,
    () => { assert.equal(existsSync(lock), false); throw Error('observer failed'); }), /observer failed/);
  assert.equal(await withRunLease(cwd, id, async () => 'not stranded'), 'not stranded');
});
