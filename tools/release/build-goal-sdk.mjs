#!/usr/bin/env node
// Fixed local TypeScript build. No SDK import, credentials, network or package mutation.
import { createHash } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readBuildInput } from './read-build-input.mjs';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const selected = process.argv.slice(2);
if (selected.length !== 1 || !['dist', '.tmp/unit'].includes(selected[0])) throw new Error('Unsupported fixed build output');
const output = join(root, selected[0]);
const names = ['goal-execution-sdk-assets', 'goal-execution-sdk-realm', 'goal-execution-sdk-source', 'goal-execution-sdk-worker'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const inputs = ['tsconfig.json', ...names.map(name => `src/${name}.ts`)];
function observe(path) {
  const bytes = readBuildInput(path);
  return { bytes: bytes.length, sha256: sha(bytes) };
}
const before = new Map(inputs.map(path => [path, observe(join(root, path))]));
const compilerPath = join(root, 'node_modules/typescript/bin/tsc');
const compiler = JSON.parse(readBuildInput(realpathSync(join(root, 'node_modules/typescript/package.json'))).toString('utf8')).version;
if (typeof compiler !== 'string' || !/^\d+\.\d+\.\d+$/.test(compiler)) throw new Error('Unsupported TypeScript build identity');
mkdirSync(dirname(output), { recursive: true });
if (realpathSync(dirname(output)) !== dirname(output)) throw new Error('Build parent must be physical');
try {
  if (lstatSync(output).isSymbolicLink()) throw new Error('Build output must not be a symlink');
} catch (error) { if (error.code !== 'ENOENT') throw error; }
// Same fixed disposable outputs as the former npm scripts. Exactly one removal, no retries.
rmSync(output, { recursive: true, force: true });
const child = spawnSync(process.execPath, [compilerPath, '-p', join(root, 'tsconfig.json'), '--outDir', output, '--noEmit', 'false'],
  { cwd: root, stdio: 'inherit' });
if (child.error || child.status !== 0) process.exit(child.status ?? 1);
for (const path of inputs) {
  if (JSON.stringify(observe(join(root, path))) !== JSON.stringify(before.get(path)))
    throw new Error('Own source changed during compilation; no worker manifest issued');
}
const files = names.map(name => {
  const source = `src/${name}.ts`, target = `${name}.js`, sourceInfo = before.get(source), emitted = observe(join(output, target));
  return { source, output: target, sourceBytes: sourceInfo.bytes, outputBytes: emitted.bytes,
    sourceSha256: sourceInfo.sha256, outputSha256: emitted.sha256 };
});
const text = JSON.stringify({ schema: 'goal-sdk-worker-assets-v1', compiler: `typescript@${compiler}`,
  tsconfigSha256: before.get('tsconfig.json').sha256, files });
const temporary = join(output, `.goal-sdk-worker-assets-${process.pid}.tmp`), final = join(output, 'goal-sdk-worker-assets.json');
const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
renameSync(temporary, final);
console.log(`Goal SDK worker assets: ${files.length} own source/output pairs, ${sha(Buffer.from(text))}`);
