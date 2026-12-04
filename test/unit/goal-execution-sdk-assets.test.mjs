import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { captureGoalSdkWorkerAssets } from '../../.tmp/unit/goal-execution-sdk-assets.js';

// Synthetic own-build METADATA only. No worker/SDK/code, credentials, Goal,
// approval or HTTPS is executed. These fixtures do not authenticate a compiler.
const names = ['goal-execution-sdk-assets', 'goal-execution-sdk-realm', 'goal-execution-sdk-source', 'goal-execution-sdk-worker'];
const hash = value => createHash('sha256').update(value).digest('hex');
function fixture(t, outputName = 'dist') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gx-sdk-assets-'))), output = join(root, outputName);
  t.after(() => rmSync(root, { recursive: true, force: true })); // One removal of this newly owned fixture only.
  mkdirSync(join(root, 'src')); mkdirSync(output, { recursive: true });
  const tsconfig = '{"compilerOptions":{}}'; writeFileSync(join(root, 'tsconfig.json'), tsconfig);
  const files = names.map(name => {
    const sourceText = `// synthetic source ${name}\n`, outputText = `// synthetic output ${name}\n`;
    writeFileSync(join(root, 'src', `${name}.ts`), sourceText);
    writeFileSync(join(output, `${name}.js`), outputText);
    return { source: `src/${name}.ts`, output: `${name}.js`, sourceBytes: Buffer.byteLength(sourceText),
      outputBytes: Buffer.byteLength(outputText), sourceSha256: hash(sourceText), outputSha256: hash(outputText) };
  });
  const manifestPath = join(output, 'goal-sdk-worker-assets.json');
  const manifest = { schema: 'goal-sdk-worker-assets-v1', compiler: 'typescript@5.9.3', tsconfigSha256: hash(tsconfig), files };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return { root, output, manifestPath, manifest, sourceURL: pathToFileURL(join(root, 'src/goal-execution-sdk-realm.ts')).href,
    compiledURL: pathToFileURL(join(output, 'goal-execution-sdk-realm.js')).href };
}
for (const [label, output, source] of [['source uses fixed dist', 'dist', true], ['dist uses adjacent compiled assets', 'dist', false],
  ['unit uses adjacent compiled assets', '.tmp/unit', false]]) {
  test(`SDK own assets: ${label}`, t => {
    const f = fixture(t, output), assets = captureGoalSdkWorkerAssets(source ? f.sourceURL : f.compiledURL);
    assert.equal(assets.workerURL, pathToFileURL(join(f.output, 'goal-execution-sdk-worker.js')).href);
    assert.equal(assets.digest, hash(readFileSync(f.manifestPath))); assets.assertCurrent();
    assert.ok(Object.isFrozen(assets));
  });
}
test('SDK own assets: absent manifest does not search a source worker or another output', t => {
  const f = fixture(t); unlinkSync(f.manifestPath);
  writeFileSync(join(f.root, 'src/goal-execution-sdk-worker.js'), '// not an authorized fallback');
  assert.throws(() => captureGoalSdkWorkerAssets(f.sourceURL), /assets unavailable/);
});
for (const path of ['src/goal-execution-sdk-worker.ts', 'dist/goal-execution-sdk-worker.js', 'tsconfig.json']) {
  test(`SDK own assets: stale ${path} refuses before execution`, t => {
    const f = fixture(t); writeFileSync(join(f.root, path), '// changed');
    assert.throws(() => captureGoalSdkWorkerAssets(f.sourceURL), /assets unavailable/);
  });
}
test('SDK own assets: a later source/output/manifest replacement fences the original observation', t => {
  const f = fixture(t), assets = captureGoalSdkWorkerAssets(f.sourceURL);
  const bytes = readFileSync(f.manifestPath); unlinkSync(f.manifestPath); writeFileSync(f.manifestPath, bytes);
  assert.throws(() => assets.assertCurrent(), /assets unavailable/);
});
test('SDK own assets: failed observation remains fenced after directory permissions are restored', t => {
  const f = fixture(t), assets = captureGoalSdkWorkerAssets(f.sourceURL), mode = lstatSync(f.output).mode & 0o777;
  chmodSync(f.output, mode | 0o020);
  assert.throws(() => assets.assertCurrent(), /assets unavailable/);
  chmodSync(f.output, mode);
  assert.throws(() => assets.assertCurrent(), /assets unavailable/);
});
test('SDK own assets: later output-byte drift is detected', t => {
  const f = fixture(t), assets = captureGoalSdkWorkerAssets(f.sourceURL);
  writeFileSync(join(f.output, 'goal-execution-sdk-realm.js'), '// changed after capture');
  assert.throws(() => assets.assertCurrent(), /assets unavailable/);
});
test('SDK own assets: symlinked output is rejected', t => {
  const f = fixture(t), target = join(f.output, 'goal-execution-sdk-worker.js');
  unlinkSync(target); symlinkSync(join(f.output, 'goal-execution-sdk-realm.js'), target);
  assert.throws(() => captureGoalSdkWorkerAssets(f.sourceURL), /assets unavailable/);
});
test('SDK own assets: hard-linked output is rejected', t => {
  const f = fixture(t); linkSync(join(f.output, 'goal-execution-sdk-worker.js'), join(f.root, 'second-link'));
  assert.throws(() => captureGoalSdkWorkerAssets(f.sourceURL), /assets unavailable/);
});
test('SDK own assets: group-writable source is rejected', t => {
  const f = fixture(t); chmodSync(join(f.root, 'src/goal-execution-sdk-worker.ts'), 0o664);
  assert.throws(() => captureGoalSdkWorkerAssets(f.sourceURL), /assets unavailable/);
});
test('SDK own assets: duplicate JSON, unknown entries and path substitution are rejected', t => {
  const f = fixture(t), text = JSON.stringify(f.manifest);
  writeFileSync(f.manifestPath, text.replace('{', '{"schema":"other",'));
  assert.throws(() => captureGoalSdkWorkerAssets(f.sourceURL), /assets unavailable/);
  f.manifest.files[0].source = '../outside.ts'; writeFileSync(f.manifestPath, JSON.stringify(f.manifest));
  assert.throws(() => captureGoalSdkWorkerAssets(f.sourceURL), /assets unavailable/);
});
test('SDK own assets: declared package includes the mandatory runtime config input', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.includes('tsconfig.json'), 'runtime asset config must ship, not merely exist in a checkout');
});
test('SDK own assets: unsupported importer layout and URL metadata are rejected', t => {
  const f = fixture(t);
  for (const url of [f.sourceURL + '?fallback=1', f.sourceURL + '#fragment', f.sourceURL.replace('realm.ts', 'realm.js'),
    f.compiledURL.replace('/dist/', '/arbitrary/')]) assert.throws(() => captureGoalSdkWorkerAssets(url), /assets unavailable/);
});
