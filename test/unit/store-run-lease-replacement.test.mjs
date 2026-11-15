// Offline NW-1 regressions: owned temporary filesystem only, no process signals.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withRunLease, workflowRunDir, setRunLeaseTestHooksForTests } from '../../.tmp/unit/store.js';
for (const mode of ['mismatched-claimed-owner', 'foreign-before-inspection', 'missing-before-rename'])
  test(`post-release observer refuses ${mode} without changing successful action result`, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'goal-release-replacement-'));
    t.after(async () => { setRunLeaseTestHooksForTests(); await rm(cwd, { recursive: true, force: true }); });
    let replaced = false, callback = 0, originalLock;
    const expectedLock = join(workflowRunDir(cwd, 'root'), 'supervisor.lock');
    setRunLeaseTestHooksForTests({ async onBeforeReleaseLockRename({ lockFile }) {
      if (lockFile !== expectedLock || replaced) return;
      replaced = true; originalLock = lockFile;
      const original = (await readFile(lockFile, 'utf8')).split(/\r?\n/);
      await rename(lockFile, `${lockFile}.original-owned-fixture`);
      if (mode !== 'missing-before-rename') await writeFile(lockFile,
        ['foreign-owner-fixture', ...original.slice(1)].join('\n'), { flag: 'wx' });
      if (mode === 'foreign-before-inspection') throw Error('fixture replacement before next inspection');
    } });
    assert.equal(await withRunLease(cwd, 'root', async () => 7, () => { callback++; return undefined; }), 7);
    assert.equal(replaced, true);
    assert.equal(callback, 0, 'a normal no-op release is not confirmed original release');
    if (mode !== 'missing-before-rename')
      assert.equal((await readFile(originalLock, 'utf8')).split(/\r?\n/)[0], 'foreign-owner-fixture');
  });
