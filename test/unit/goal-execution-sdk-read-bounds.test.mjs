import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyGoalSdkPinnedSources } from '../../.tmp/unit/goal-execution-sdk-worker.js';
import * as assets from '../../.tmp/unit/goal-execution-sdk-assets.js';

// Public/new-temp file metadata only. No SDK evaluation, credentials, Goal,
// UI/peer, native HTTP or financial authority is constructed.
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'gx-sdk-read-bounds-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root;
}
test('worker seam verification refuses oversized public input without a whole-file read', async t => {
  const root = fixture(t); fs.writeFileSync(join(root, 'package.json'), Buffer.alloc(256 * 1024, 32));
  const original = promises.readFile; let wholeReads = 0;
  promises.readFile = async () => { wholeReads++; throw Error('whole-file spy only'); }; syncBuiltinESMExports();
  try {
    await assert.rejects(verifyGoalSdkPinnedSources(root));
    assert.equal(wholeReads, 0, '128 KiB must be enforced before any whole-file read');
  } finally { promises.readFile = original; syncBuiltinESMExports(); }
});
test('worker bounded reader refuses growth with capped descriptor reads', t => {
  const root = fixture(t), path = join(root, 'public.js'); fs.writeFileSync(path, 'x'.repeat(32));
  const original = fs.readSync; let reads = 0, largest = 0;
  fs.readSync = (fd, buffer, offset, length, position) => {
    reads++; largest = Math.max(largest, length);
    if (reads === 1) fs.appendFileSync(path, 'y'.repeat(256 * 1024));
    return original(fd, buffer, offset, length, position);
  }; syncBuiltinESMExports();
  try { assert.throws(() => assets.readGoalSdkAssetBytes(path, 64)); assert.ok(reads > 0); assert.ok(largest <= 64); }
  finally { fs.readSync = original; syncBuiltinESMExports(); }
});
test('build input reader refuses growth with capped descriptor reads', async t => {
  const { readBuildInput } = await import('../../tools/release/read-build-input.mjs');
  const root = fixture(t), path = join(root, 'public.ts'); fs.writeFileSync(path, 'x'.repeat(32));
  const original = fs.readSync; let reads = 0, largest = 0;
  fs.readSync = (fd, buffer, offset, length, position) => {
    reads++; largest = Math.max(largest, length);
    if (reads === 1) fs.appendFileSync(path, 'y'.repeat(256 * 1024));
    return original(fd, buffer, offset, length, position);
  }; syncBuiltinESMExports();
  try { assert.throws(() => readBuildInput(path, 64)); assert.ok(reads > 0); assert.ok(largest <= 64); }
  finally { fs.readSync = original; syncBuiltinESMExports(); }
});
