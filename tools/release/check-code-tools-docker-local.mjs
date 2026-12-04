// Opt-in, no model, no pulls. Run after npm run test:build. Only synthetic fixed smoke commands.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODE_TOOLS_IMAGE_ID, codeToolsInputManifestSha256, createCodeToolsDockerBroker,
  materializeCodeToolsInput, runSealedCodeTool } from '../../.tmp/unit/goal-execution-code-tools-docker.js';
import { codeToolsSha256 } from '../../.tmp/unit/goal-execution-code-tools-contract.js';

const source = '/Users/toby/pi/pi-workflow-analyze/reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1/runtime/inputs/candidate';
const [dockerPath, endpoint] = process.argv.slice(2);
assert.ok(dockerPath && endpoint && process.argv.length === 4, 'usage: node tools/release/check-code-tools-docker-local.mjs /absolute/docker unix:///local/socket');
const tmp = fileURLToPath(new URL('../../.tmp/', import.meta.url));
await mkdir(tmp, { recursive: true });
const stateRoot = await realpath(await mkdtemp(join(tmp, 'code-tools-local-')));
const roles = [], invocations = [];
try {
  assert.equal(await realpath(source), source);
  const paths = [];
  let excluded = 0;
  const walk = async relative => {
    for (const e of await readdir(join(source, relative), { withFileTypes: true })) {
      assert.match(e.name, /^[A-Za-z0-9_.-]+$/);
      const name = relative ? `${relative}/${e.name}` : e.name;
      if (e.isDirectory()) {
        assert.match(name, /^tornado(?:\/[A-Za-z0-9_]+)*$/);
        await walk(name);
      } else {
        assert.ok(e.isFile());
        // Do not open the upstream TLS key/certificate fixtures or credential-like metadata.
        if (/\.(?:key|crt|pem)$/i.test(name)) { excluded++; continue; }
        assert.match(name, /^(?:LICENSE|tornado\/(?:[A-Za-z0-9_]+\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:py|pyi|html|txt|csv|xml|gz|bz2|cfg|mo|po|typed))$/);
        assert.doesNotMatch(name, /(?:^|\/)(?:auth|credentials?|secrets?|tokens?|keys?|mcp)\.(?:cfg|txt)$/i);
        paths.push(name);
      }
    }
  };
  await walk('');
  assert.equal(paths.length, 90);
  assert.equal(excluded, 2);
  const manifest = { schema: 'code-tools-input-v1', fileCount: paths.length, files: [] }, files = [];
  for (const path of paths.sort()) {
    const s = await lstat(join(source, path));
    assert.ok(s.isFile() && !s.isSymbolicLink() && s.nlink === 1);
    const bytes = await readFile(join(source, path));
    files.push({ path, bytes });
    manifest.files.push({ path, bytes: bytes.length, sha256: codeToolsSha256(bytes), mode: s.mode & 0o111 ? 0o555 : 0o444 });
  }
  const manifestSha256 = codeToolsInputManifestSha256(manifest);
  const input = await materializeCodeToolsInput(stateRoot, manifest, manifestSha256, files);
  const broker = await createCodeToolsDockerBroker({ dockerPath, endpoint, stateRoot, commandSeconds: 2, controlTimeoutMs: 6000,
    spawn(file, args, options) { invocations.push(args.slice(4)); return spawn(file, args, options); } });
  const support = await broker.supportCheckCodeTools();
  assert.ok(support.ok, 'pinned image is not available locally');
  const open = actor => {
    const role = broker.openRole({ trialId: 'code-tools-local-smoke#r1', actor, toolSlots: 4, input, manifestSha256 });
    roles.push(role);
    return role;
  };
  const first = open('producer'), sibling = open('challenger');
  const identity = await runSealedCodeTool(first, `python -c '
import os, pathlib, socket
if (os.getuid(), os.getgid()) != (65534, 65534): raise SystemExit(41)
try:
    import tornado
except Exception:
    raise SystemExit(42)
if not str(tornado.__file__).startswith("/src/"): raise SystemExit(43)
mount = next(line.split() for line in pathlib.Path("/proc/self/mountinfo").read_text().splitlines() if line.split()[4] == "/src")
if "ro" not in mount[5].split(","): raise SystemExit(44)
try:
    pathlib.Path("/src/pwf-smoke").write_text("no")
except OSError as e:
    if e.errno not in (13, 30): raise SystemExit(45)
else:
    raise SystemExit(46)
p = pathlib.Path("/tmp/pwf-smoke")
try:
    p.write_text("own scratch")
    if p.read_text() != "own scratch": raise SystemExit(47)
except OSError:
    raise SystemExit(48)
interfaces = {name for _, name in socket.if_nameindex()}
up = {name for name in interfaces if int(pathlib.Path("/sys/class/net", name, "flags").read_text(), 16) & 1}
if up != {"lo"}: raise SystemExit(49)
if len(pathlib.Path("/proc/net/route").read_text().splitlines()) != 1: raise SystemExit(50)
if any(line.split()[-1] != "lo" for line in pathlib.Path("/proc/net/ipv6_route").read_text().splitlines()): raise SystemExit(51)
print("isolation-ok")'`);
  assert.equal(identity.kind, 'ran'); assert.equal(identity.outcome, 'exit'); assert.equal(identity.exitCode, 0, `isolation probe exit ${identity.exitCode}`);
  assert.equal(identity.stdout.text, 'isolation-ok\n');
  const other = await runSealedCodeTool(sibling, 'test ! -e /tmp/pwf-smoke && printf sibling-ok');
  assert.equal(other.exitCode, 0); assert.equal(other.stdout.text, 'sibling-ok');
  const capped = await runSealedCodeTool(first, `python -c 'import sys; sys.stdout.write("a"*33000); sys.stderr.write("b"*12000)'`);
  assert.equal(capped.outcome, 'exit'); assert.equal(capped.exitCode, 0);
  for (const [stream, cap, seen] of [[capped.stdout, 20480, 33000], [capped.stderr, 4096, 12000]]) {
    assert.equal(stream.prefix.length, cap); assert.equal(stream.observedBytesAtLeast, seen);
    assert.equal(stream.truncated, true); assert.equal(stream.sha256, undefined);
  }
  const start = performance.now();
  const timeout = await runSealedCodeTool(first, 'sleep 18; printf not-killed');
  const elapsedMs = Math.round(performance.now() - start);
  assert.equal(timeout.outcome, 'timeout-or-kill'); assert.equal(timeout.exitCode, null);
  assert.equal(timeout.stdout.prefix.length, 0); assert.ok(elapsedMs >= 1700 && elapsedMs < 15_000);
  assert.equal(timeout.cleanup.kind, 'confirmed');
  const siblingAlive = await runSealedCodeTool(sibling, 'printf still-owned');
  assert.equal(siblingAlive.exitCode, 0); assert.equal(siblingAlive.stdout.text, 'still-owned');
  const clean = await sibling.close();
  assert.equal(clean.kind, 'confirmed'); assert.notEqual(clean.containerId, timeout.cleanup.containerId);
  const created = invocations.filter(args => args[0] === 'create');
  assert.equal(created.length, 2);
  for (const args of created) {
    assert.equal(args[args.indexOf('--pull') + 1], 'never'); assert.ok(args.includes(CODE_TOOLS_IMAGE_ID));
    assert.equal(args[args.indexOf('--network') + 1], 'none'); assert.ok(args.includes('--read-only'));
  }
  assert.deepEqual(invocations.filter(args => args[0] === 'rm').map(args => args[2]), [timeout.cleanup.containerId, clean.containerId]);
  console.log(JSON.stringify({ image: CODE_TOOLS_IMAGE_ID, platform: support.platform, files: files.length, excluded, manifestSha256,
    uid: 65534, gid: 65534, source: 'read-only', tmp: 'writable/role-private', network: 'none/only-loopback-up/no-external-route',
    timeout: timeout.outcome, elapsedMs, stdoutCap: 20480, stderrCap: 4096, cleanup: 'both own nonces only' }));
} finally {
  const closed = await Promise.allSettled(roles.map(role => role.close()));
  if (closed.every(r => r.status === 'fulfilled' && r.value.kind === 'confirmed')) {
    const unlock = async dir => {
      await chmod(dir, 0o700);
      for (const e of await readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await unlock(join(dir, e.name));
    };
    await unlock(stateRoot);
    await rm(stateRoot, { recursive: true, force: true });
  } else throw new Error('Owned container cleanup could not be verified; retain controlled staging for operator review.');
}
