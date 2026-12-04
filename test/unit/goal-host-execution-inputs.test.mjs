// Real disposable filesystem captures; no Goal, human UI, peer or model execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, chmod, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareGoalWorkspaceHost, observeGoalWorkspaceReferences } from '../../.tmp/unit/goal-workspace-host.js';
import { goalHash } from '../../.tmp/unit/goal-json.js';

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'goal-native-input-')));
  const origin = join(root, 'origin'); await mkdir(origin);
  const code = 'print("original bounded candidate")\n'.repeat(500);
  const reference = 'reference outside candidate\n'.repeat(2000);
  await writeFile(join(origin, 'runner.py'), code);
  await writeFile(join(origin, 'reference.txt'), reference);
  await chmod(join(origin, 'reference.txt'), 0o444);
  await writeFile(join(origin, 'protected-only.txt'), 'not a readable reference');
  let actorActive = true;
  const assertActor = () => { if (!actorActive) throw Error('original actor retired'); };
  const request = { originRoot: origin, workspaceRoot: join(root, 'candidate'),
    artifactRoot: join(root, 'artifacts'), workspaceId: 'original-host-inputs', mode: 'mutation', repository: 'nonGit',
    scope: ['not-created.txt', 'runner.py'], referencePaths: ['reference.txt'],
    protectedPaths: ['protected-only.txt', 'reference.txt'] };
  // Original observed fixture metadata, not a claimed human decision.
  const expectedReferenceManifest = await observeGoalWorkspaceReferences(request);
  const host = await prepareGoalWorkspaceHost({ ...request, expectedReferenceManifest },
    { assertCurrent: assertActor, assertLive: assertActor });
  const candidateHash = goalHash(await host.inspectCandidate());
  t.after(async () => { await host.cleanup(); await rm(root, { recursive: true, force: true }); });
  return { root, origin, host, candidateHash, code, reference, retireActor() { actorActive = false; } };
}

test('original host captures actual large W/R bytes and original reference mode after actor retires', async t => {
  const f = await fixture(t); f.retireActor();
  await assert.rejects(f.host.readSourcePage('runner.py'), /actor retired/);
  const captured = await f.host.captureExecutionInputs(['runner.py', 'reference.txt'], f.candidateHash, 100000);
  assert.equal(captured.candidateHash, f.candidateHash);
  assert.equal(captured.files[0].bytes.toString(), f.code); assert.equal(captured.files[0].mode, 0o644);
  assert.equal(captured.files[1].bytes.toString(), f.reference); assert.equal(captured.files[1].mode, 0o444);
  assert.equal(await readFile(join(f.origin, 'reference.txt'), 'utf8'), f.reference);
  await assert.rejects(f.host.readSourcePage('reference.txt'), /actor retired|guard unavailable or revoked/);
});

test('original host input capture refuses P-only/outside/duplicate/absent paths and wrong commitment', async t => {
  const f = await fixture(t); f.retireActor();
  for (const paths of [['protected-only.txt'], ['foreign.txt'], ['runner.py', 'runner.py'], ['not-created.txt']])
    await assert.rejects(f.host.captureExecutionInputs(paths, f.candidateHash, 100000), /manifest|duplicate|unique|present/i);
  await assert.rejects(f.host.captureExecutionInputs(['runner.py'], 'f'.repeat(64), 100000), /commitment changed/);
  await assert.rejects(f.host.captureExecutionInputs(['runner.py'], f.candidateHash, f.code.length - 1), /byte ceiling/);
});

test('host byte buffers are copies and cannot change original artifact or subsequent capture', async t => {
  const f = await fixture(t); f.retireActor();
  const before = await f.host.captureExecutionInputs(['runner.py', 'reference.txt'], f.candidateHash, 100000);
  before.files[0].bytes.fill(0); before.files[1].bytes.fill(0);
  const after = await f.host.captureExecutionInputs(['runner.py', 'reference.txt'], f.candidateHash, 100000);
  assert.equal(after.files[0].bytes.toString(), f.code); assert.equal(after.files[1].bytes.toString(), f.reference);
});

test('original host capture still rejects protected reference mode drift after actor retirement', async t => {
  const f = await fixture(t); f.retireActor();
  await chmod(join(f.origin, 'reference.txt'), 0o644);
  await assert.rejects(f.host.captureExecutionInputs(['runner.py', 'reference.txt'], f.candidateHash, 100000), /drift|changed/);
});

test('original host capture snapshots data without invoking array accessors', async t => {
  const f = await fixture(t); let called = 0;
  const paths = []; Object.defineProperty(paths, 0, { enumerable: true, get() { called++; return 'runner.py'; } }); paths.length = 1;
  await assert.rejects(f.host.captureExecutionInputs(paths, f.candidateHash, 100000));
  assert.equal(called, 0);
});
