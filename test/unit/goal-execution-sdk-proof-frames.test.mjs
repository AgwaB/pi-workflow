import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { captureGoalSdkSourceCatalog } from '../../.tmp/unit/goal-execution-sdk-source.js';
import { createGoalSdkSourceProofReceiver, GOAL_SDK_SOURCE_PROOF_CHUNK } from '../../.tmp/unit/goal-execution-sdk-realm.js';

// Authored inert metadata only: no source evaluation, peer, worker, Goal, consent,
// SDK key or network. This exercises the SAME receiver used by the private port.
const rehash = ({ digest: _old, ...body }) => ({ ...body,
  digest: createHash('sha256').update(JSON.stringify(body)).digest('hex') });
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gx-sdk-proof-frames-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sdk = join(root, 'sdk'); mkdirSync(sdk);
  writeFileSync(join(sdk, 'package.json'), '{"name":"metadata-only","version":"1.0.0","type":"module"}');
  writeFileSync(join(sdk, 'index.mjs'), 'export default "never evaluated";\n');
  writeFileSync(join(root, 'bootstrap.mjs'), '// never evaluated\n');
  const catalog = captureGoalSdkSourceCatalog({ packageRoots: [sdk] });
  const file = catalog.files.find(file => file.path.endsWith('/index.mjs'));
  const entryParentURL = pathToFileURL(join(root, 'bootstrap.mjs')).href, url = pathToFileURL(file.path).href;
  const proof = rehash({ schema: 'goal-sdk-source-proof-v1', catalogDigest: catalog.digest, node: catalog.node, entryParentURL,
    resolutions: [{ specifier: url, parentURL: entryParentURL, conditions: ['import', 'node'], attributes: {}, url }],
    loads: [{ url, format: 'module', sha256: file.sha256, bytes: file.bytes }] });
  const source = { catalog, entryParentURL, mode: 'record' };
  const bytes = Buffer.from(JSON.stringify(proof)), split = Math.floor(bytes.length / 2);
  const frame = (payload, sequence = 0, totalBytes = payload.length) =>
    ({ type: 'source-proof', sequence, totalBytes, bodyBase64: payload.toString('base64') });
  return { source, proof, bytes, frame,
    frames: [frame(bytes.subarray(0, split), 0, bytes.length), frame(bytes.subarray(split), 1, bytes.length)] };
}
for (const mode of ['record', 'enforce']) test(`source-proof frames: complete ${mode} requires exact original metadata`, t => {
  const f = fixture(t), receiver = createGoalSdkSourceProofReceiver({ ...f.source, mode, ...(mode === 'enforce' ? { proof: f.proof } : {}) });
  assert.equal(receiver.receive(f.frames[0]), null);
  assert.equal(receiver.receive(f.frames[1]).digest, f.proof.digest);
  assert.equal(receiver.requireComplete().digest, f.proof.digest);
  assert.ok(Object.isFrozen(receiver.source));
});
for (const [name, attack] of [
  ['reordered first frame', f => [f.frames[1]]],
  ['duplicated sequence', f => [f.frames[0], f.frames[0]]],
  ['changing total', f => [f.frames[0], { ...f.frames[1], totalBytes: f.bytes.length + 1 }]],
  ['empty body', f => [{ ...f.frames[0], bodyBase64: '' }]],
  ['invalid base64', f => [{ ...f.frames[0], bodyBase64: '!!!' }]],
  ['oversized chunk', f => [f.frame(Buffer.alloc(GOAL_SDK_SOURCE_PROOF_CHUNK + 1))]],
  ['overflow of declared total', f => [f.frame(Buffer.from('ab'), 0, 3), f.frame(Buffer.from('cd'), 1, 3)]],
]) test(`source-proof frames: ${name} poisons the receiver`, t => {
  const f = fixture(t), receiver = createGoalSdkSourceProofReceiver(f.source);
  assert.throws(() => { for (const frame of attack(f)) receiver.receive(frame); }, /proof frame invalid/);
  assert.throws(() => receiver.receive(f.frames[0]), /proof frame invalid/);
  assert.throws(() => receiver.requireComplete(), /proof frame invalid/);
});
for (const [name, payload] of [
  ['invalid UTF-8', () => Buffer.from([0xff])],
  ['noncanonical JSON', f => Buffer.from(JSON.stringify(f.proof) + '\n')],
  ['duplicate JSON field', f => Buffer.from(JSON.stringify(f.proof).replace('{', '{"schema":"other",'))],
  ['different digest', f => Buffer.from(JSON.stringify({ ...f.proof, digest: '0'.repeat(64) }))],
]) test(`source-proof frames: ${name} is refused at completion`, t => {
  const f = fixture(t), receiver = createGoalSdkSourceProofReceiver(f.source);
  assert.throws(() => receiver.receive(f.frame(payload(f))), /proof frame invalid/);
});
test('source-proof frames: enforce rejects another internally valid proof', t => {
  const f = fixture(t), receiver = createGoalSdkSourceProofReceiver({ ...f.source, mode: 'enforce', proof: f.proof });
  const changed = rehash({ ...f.proof, resolutions: f.proof.resolutions.map(r => ({ ...r, conditions: ['import'] })) });
  assert.throws(() => receiver.receive(f.frame(Buffer.from(JSON.stringify(changed)))), /proof frame invalid/);
});
test('source-proof frames: incomplete completion and revocation cannot accept late frames', t => {
  const f = fixture(t), receiver = createGoalSdkSourceProofReceiver(f.source);
  receiver.receive(f.frames[0]); assert.throws(() => receiver.requireComplete(), /proof frame invalid/);
  assert.throws(() => receiver.receive(f.frames[1]), /proof frame invalid/);
  const stopped = createGoalSdkSourceProofReceiver(f.source);
  stopped.receive(f.frames[0]); stopped.revoke();
  assert.throws(() => stopped.receive(f.frames[1]), /proof frame invalid/);
});
test('source-proof frames: caller proxies are rejected without reflection effects', t => {
  const f = fixture(t), receiver = createGoalSdkSourceProofReceiver(f.source); let effects = 0;
  assert.throws(() => receiver.receive(new Proxy({}, { ownKeys() { effects++; return []; }, get() { effects++; return 'x'; } })), /proof frame invalid/);
  assert.equal(effects, 0);
});
