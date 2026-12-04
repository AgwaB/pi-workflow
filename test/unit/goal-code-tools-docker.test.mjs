import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { chmod, link, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CODE_TOOLS_IMAGE_ID as image, codeToolsInputManifestSha256, createCodeToolsDockerBroker, materializeCodeToolsInput,
  runSealedCodeTool } from '../../.tmp/unit/goal-execution-code-tools-docker.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const trialId = 'offline/public-code/M0#r1';
const safeEnv = ['HOME=/tmp', 'TMPDIR=/tmp', 'PATH=/usr/local/bin:/usr/bin:/bin', 'LANG=C.UTF-8', 'TZ=UTC', 'PYTHONHASHSEED=0', 'PYTHONPATH=/src'];
const files = [{ path: 'pkg/hello.py', bytes: Buffer.from('print(2 + 3)\n') }, { path: 'README', bytes: Buffer.from('Public sample.\n') }];
const manifest = { schema: 'code-tools-input-v1', fileCount: files.length, files: files.map((f, i) => ({ path: f.path, bytes: f.bytes.length,
  mode: i ? 0o555 : 0o444, sha256: sha(f.bytes) })) };
const seal = codeToolsInputManifestSha256(manifest);
const nonceKey = 'io.pi.pwf.nonce', trialKey = 'io.pi.pwf.trial', actorKey = 'io.pi.pwf.actor';
const verb = call => call.argv[4];
const idOf = n => n.toString(16).padStart(64, '0');

function fakeDocker(config = {}) {
  const calls = [], containers = new Map(), kills = [];
  let seq = 0;
  const spawn = (file, argv, options) => {
    const args = argv.slice(4), call = { file, argv, options };
    calls.push(call);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    let finished = false;
    const done = (code, stdout = '', stderr = '') => {
      if (finished) return;
      finished = true;
      if (stdout.length) child.stdout.write(stdout);
      if (stderr.length) child.stderr.write(stderr);
      child.emit('close', code);
    };
    child.kill = signal => { kills.push({ args, signal }); done(null); return true; };
    queueMicrotask(() => {
      if (config.intercept?.(args, { done, child, containers })) return;
      switch (args[0]) {
        case 'image': return done(0, JSON.stringify(config.image ?? { id: image, os: 'linux', arch: 'arm64', volumes: null }));
        case 'create': {
          const labels = Object.fromEntries(args.flatMap((a, i) => a === '--label' ? [args[i + 1].split('=')] : []));
          const id = idOf(++seq), name = `/${args[2]}`;
          if (!config.lostCreateNoContainer) containers.set(id, { id, name, image, labels, running: false });
          if (config.lostCreate || config.lostCreateNoContainer) return done(1, '', 'lost create acknowledge');
          return done(0, `${config.createReply ?? id}\n`);
        }
        case 'container': {
          const c = containers.get(args.at(-1));
          if (!c) return done(1);
          const reply = { id: c.id, name: c.name, image: c.image, trial: c.labels[trialKey], actor: c.labels[actorKey], nonce: c.labels[nonceKey], running: c.running };
          return done(0, JSON.stringify(config.inspect?.(reply) ?? reply));
        }
        case 'start': containers.get(args[1]).running = true; return done(config.startFailure ? 1 : 0);
        case 'exec': {
          const [command, start, end] = args.slice(-3);
          child.emit('fake-exec');
          child.stderr.write(`${start}\n`);
          if (config.exec?.({ command, end, done, child, containers })) return;
          return done(0, 'ok\n', `${end}:0\n`);
        }
        case 'ps': {
          const filter = args.at(-1);
          const found = [...containers.values()].filter(c => filter.startsWith('id=') ? filter === `id=${c.id}` : filter === `label=${nonceKey}=${c.labels[nonceKey]}`);
          return done(0, found.map(c => `${c.id}\n`).join(''));
        }
        case 'rm':
          if (!config.sticky) containers.delete(args[2]);
          return done(config.lostRm ? 1 : 0);
        default: return done(99);
      }
    });
    return child;
  };
  return { spawn, calls, containers, kills };
}
const rootDir = fileURLToPath(new URL('../../.tmp/', import.meta.url));
async function setup(t, config = {}, opts = {}) {
  await mkdir(rootDir, { recursive: true });
  const root = await realpath(await mkdtemp(join(rootDir, 'ct-')));
  t.after(async () => {
    // Only this test's own synthetic materialization is touched.
    async function unlock(path) {
      const { lstat, readdir } = await import('node:fs/promises');
      const stat = await lstat(path);
      if (!stat.isDirectory()) return;
      await chmod(path, 0o700);
      for (const e of await readdir(path)) await unlock(join(path, e));
    }
    await unlock(root); await rm(root, { recursive: true, force: true });
  });
  const input = await materializeCodeToolsInput(root, manifest, seal, files);
  const fake = fakeDocker(config);
  const options = { dockerPath: '/fake/docker', endpoint: 'unix:///fake/docker.sock', stateRoot: root, spawn: fake.spawn, ...opts };
  const broker = await createCodeToolsDockerBroker(options);
  const open = (actor = 'solver-a', extra = {}) => broker.openRole({ trialId, actor, input, manifestSha256: seal, toolSlots: 10, ...extra });
  return { root, input, broker, open, ...fake, options };
}

test('07h exact create/exec argv, isolated Docker CLI environment and scoped removal confirmation', async t => {
  const { broker, open, input, calls, containers } = await setup(t);
  assert.deepEqual(await broker.supportCheckCodeTools(), { ok: true, platform: 'linux/arm64' });
  const role = open();
  const command = `printf '%s\\n' "shell only in container"; (exit 0)\n`;
  const result = await runSealedCodeTool(role, command);
  assert.match(role.nonce, /^[a-f0-9]{32}$/);
  assert.equal(result.outcome, 'exit');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.text, 'ok\n');
  assert.equal(result.stderr.text, '');
  assert.equal(result.stdout.sha256, sha('ok\n'));
  const create = calls.find(c => verb(c) === 'create');
  assert.deepEqual(create.argv.slice(0, 4), ['--host', 'unix:///fake/docker.sock', '--config', create.options.cwd]);
  assert.equal(create.file, '/fake/docker');
  assert.deepEqual(create.options, { shell: false, cwd: create.argv[3], env: { HOME: create.argv[3], PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  assert.deepEqual(create.argv.slice(4), ['create', '--name', `pwf-offline-public-code-M0-r1-solver-a-${role.nonce}`,
    '--label', `${trialKey}=${trialId}`, '--label', `${actorKey}=solver-a`, '--label', `${nonceKey}=${role.nonce}`,
    '--platform', 'linux/arm64', '--pull', 'never', '--network', 'none', '--ipc', 'none', '--cgroupns', 'private', '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--user', '65534:65534', '--cpus', '1',
    '--memory', '536870912', '--memory-swap', '536870912', '--pids-limit', '128', '--ulimit', 'nofile=1024:1024',
    '--ulimit', 'fsize=33554432:33554432', '--ulimit', 'core=0:0', '--tmpfs', '/tmp:rw,nosuid,nodev,size=67108864,mode=1777',
    '--mount', `type=bind,src=${input.path},dst=/src,readonly,bind-recursive=disabled`, '--log-driver', 'none', '--restart', 'no',
    '--no-healthcheck', '--stop-signal', 'SIGKILL', '--stop-timeout', '1', '--workdir', '/src', ...safeEnv.flatMap(e => ['--env', e]),
    '--entrypoint', '/usr/bin/timeout', image, '--signal=KILL', '7800', '/usr/bin/env', '-i', ...safeEnv, '/bin/sh', '-c', 'exec /bin/sleep 2147483647\n']);
  const exec = calls.find(c => verb(c) === 'exec').argv.slice(4);
  assert.deepEqual(exec.slice(0, -5), ['exec', '--user', '65534:65534', '--workdir', '/src', idOf(1), '/usr/bin/env', '-i', ...safeEnv,
    '/usr/bin/timeout', '-s', 'KILL', '90', '/bin/sh', '-c']);
  assert.match(exec.at(-5), /\/bin\/sh -c "\$1"/);
  assert.equal(exec.at(-4), 'pwf-command');
  assert.equal(exec.at(-3), command);
  assert.match(exec.at(-2), /^pwf-start-[a-f0-9]{32}$/);
  assert.equal(exec.at(-1), exec.at(-2).replace('start', 'end'));
  const foreign = idOf(17); containers.set(foreign, { id: foreign, labels: { [nonceKey]: 'external' } });
  assert.deepEqual(await role.close(), { kind: 'confirmed', trialId, actor: 'solver-a', nonce: role.nonce, containerId: idOf(1) });
  assert.deepEqual(calls.filter(c => verb(c) === 'rm').map(c => c.argv.slice(4)), [['rm', '-f', idOf(1)]]);
  assert.deepEqual([...containers.keys()], [foreign]);
});

test('one container is reused inside a role, never across roles, with hard non-transferable B30 slots', async t => {
  const f = await setup(t);
  const a = f.open('solver-a', { toolSlots: 3 });
  assert.throws(() => f.open('solver-a'), /already bound/);
  assert.equal((await a.sandboxExec('hello\0')).reason, 'invalid-command');
  assert.equal((await a.sandboxExec('\uD800')).reason, 'invalid-command');
  assert.equal((await a.sandboxExec('echo ok')).kind, 'ran');
  assert.equal((await a.sandboxExec('echo past quota')).reason, 'slot-limit');
  const b = f.open('solver-b', { toolSlots: 2 });
  assert.equal((await b.sandboxExec('one')).kind, 'ran');
  assert.equal((await b.sandboxExec('two')).kind, 'ran');
  assert.throws(() => f.open('merger', { toolSlots: 26 }), /B30/);
  assert.notEqual(a.nonce, b.nonce);
  assert.deepEqual(f.calls.filter(c => verb(c) === 'exec').map(c => c.argv[9]), [idOf(1), idOf(2), idOf(2)]);
  assert.equal((await a.close()).kind, 'confirmed');
  assert.equal((await a.sandboxExec('closed')).reason, 'closed');
  assert.equal((await b.close()).kind, 'confirmed');
});

test('nonzero exit survives independent stream caps and launch/terminal markers are not retained', async t => {
  const out = Buffer.alloc(32 * 1024, 0x61), err = Buffer.alloc(5 * 1024, 0x62);
  const { open } = await setup(t, { exec({ child, done, end }) {
    child.stdout.write(out.subarray(0, 20 * 1024)); child.stdout.write(out.subarray(20 * 1024));
    child.stderr.write(err); child.stderr.write(end.slice(0, 7)); done(9, '', `${end.slice(7)}:9\n`); return true;
  } });
  const role = open(), result = await role.sandboxExec('exit 9');
  assert.equal(result.exitCode, 9);
  for (const [stream, buf, cap] of [[result.stdout, out, 20 * 1024], [result.stderr, err, 4 * 1024]]) {
    assert.deepEqual(stream.prefix, buf.subarray(0, cap));
    assert.equal(stream.observedBytesAtLeast, buf.length);
    assert.equal(stream.truncated, true);
    assert.match(stream.text, /\[truncated at /);
    assert.doesNotMatch(stream.text, /pwf-(start|end)-/);
    assert.equal(stream.prefixSha256, sha(buf.subarray(0, cap)));
    assert.equal(stream.sha256, undefined);
  }
  assert.equal((await role.close()).kind, 'confirmed');
});

test('KILL timeout closes the role; a deliberate exit 137 with terminal proof is not a timeout', async t => {
  const { open, calls } = await setup(t, { exec({ done, end, command }) {
    done(137, '', command === 'exit 137' ? `${end}:137\n` : ''); return true;
  } }, { commandSeconds: 1 });
  const role = open();
  assert.equal((await role.sandboxExec('exit 137')).outcome, 'exit');
  const result = await role.sandboxExec('sleep 10');
  assert.equal(result.outcome, 'timeout-or-kill');
  assert.equal(result.exitCode, null);
  assert.equal(result.cleanup.kind, 'confirmed');
  assert.equal((await role.sandboxExec('no retry')).reason, 'closed');
  assert.equal(calls.filter(c => verb(c) === 'create').length, 1);
  assert.deepEqual(calls.find(c => verb(c) === 'exec').argv.slice(-9, -7), ['KILL', '1']);
});

test('host watchdog kills an unresponsive CLI and proves removal before returning timeout', async t => {
  const wait = new EventEmitter();
  const f = await setup(t, { exec() { wait.emit('ready'); return true; } }, { commandSeconds: 1 });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = once(wait, 'ready');
  const r = f.open().sandboxExec('sleep forever');
  await started;
  t.mock.timers.tick(6_001);
  const timeout = await r;
  assert.equal(timeout.outcome, 'timeout');
  assert.equal(timeout.cleanup.kind, 'confirmed');
  assert.equal(f.kills[0]?.signal, 'SIGKILL');
  assert.equal(f.containers.size, 0);
});

test('raw stream backstop kills CLI and only the owned role is removed', async t => {
  const f = await setup(t, { exec({ child }) { child.stdout.write(Buffer.alloc(16 * 1024 * 1024 + 1)); return true; } });
  const role = f.open();
  const r = await role.sandboxExec('public output flood');
  assert.equal(r.outcome, 'output-limit');
  assert.equal(r.cleanup.kind, 'confirmed');
  assert.equal(r.stdout.prefix.length, 20 * 1024);
  assert.equal(r.stdout.sha256, undefined);
  assert.deepEqual(f.kills.map(k => [k.args[0], k.signal]), [['exec', 'SIGKILL']]);
  assert.equal(f.containers.size, 0);
});

test('close during an exec cancels then reconciles labels; overlapping exec is rejected', async t => {
  const wait = new EventEmitter();
  const { open, kills } = await setup(t, { exec() { wait.emit('ready'); return true; } });
  const role = open(), started = once(wait, 'ready');
  const running = role.sandboxExec('sleep forever');
  await started;
  assert.equal((await role.sandboxExec('parallel')).reason, 'role-busy');
  const close = role.close();
  const r = await running;
  assert.equal(r.reason, 'cancelled');
  assert.equal(kills[0]?.signal, 'SIGKILL');
  assert.equal(r.cleanup.kind, 'confirmed');
  assert.deepEqual(await close, r.cleanup);
});

test('lost create is reconciled only by matching nonce/actor/trial/name/image; empty lost create is uncertain', async t => {
  const a = await setup(t, { lostCreate: true, lostRm: true });
  const clean = await a.open().sandboxExec('not dispatched');
  assert.equal(clean.kind, 'failed');
  assert.equal(clean.reason, 'setup');
  assert.equal(clean.cleanup.kind, 'confirmed');
  assert.equal(a.containers.size, 0);
  assert.equal(a.calls.filter(c => verb(c) === 'exec').length, 0);
  const b = await setup(t, { lostCreateNoContainer: true });
  const unknown = await b.open().sandboxExec('not dispatched');
  assert.equal(unknown.kind, 'uncertain');
  assert.equal(unknown.cleanup.kind, 'uncertain');
  assert.equal(b.calls.filter(c => verb(c) === 'rm').length, 0);
  assert.throws(() => b.open('solver-b'), /uncertain/);
});

test('malformed or contradictory ownership and false remove ACK are uncertain and never mutate a foreign ID', async t => {
  for (const mismatch of [{ trial: 'foreign' }, { actor: 'foreign' }, { nonce: 'foreign' }, { id: idOf(33) }, { image: `sha256:${'0'.repeat(64)}` }, { name: '/foreign' }]) {
    const f = await setup(t, { inspect: r => ({ ...r, ...mismatch }) });
    const unknown = await f.open().sandboxExec('not dispatched');
    assert.equal(unknown.kind, 'uncertain');
    assert.equal(f.calls.some(c => ['start', 'exec', 'rm'].includes(verb(c))), false);
  }
  const foreignId = await setup(t, { createReply: idOf(33) });
  assert.equal((await foreignId.open().sandboxExec('no')).kind, 'uncertain');
  assert.equal(foreignId.calls.some(c => verb(c) === 'rm'), false);
  const stuck = await setup(t, { sticky: true });
  const role = stuck.open(), other = stuck.open('solver-b');
  assert.equal((await role.sandboxExec('ok')).kind, 'ran');
  assert.equal((await role.close()).kind, 'uncertain');
  assert.equal((await other.sandboxExec('no')).kind, 'uncertain');
  assert.equal(stuck.calls.filter(c => verb(c) === 'exec').length, 1);
});

test('image preflight rejects implicit volumes/nonlocal endpoints; missing dispatch proof is never normal nonzero', async t => {
  const a = await setup(t, { image: { id: image, os: 'linux', arch: 'arm64', volumes: { '/var/lib/fake': {} } } });
  await assert.rejects(createCodeToolsDockerBroker({ ...a.options, endpoint: 'tcp://remote:2375' }), /local/);
  assert.deepEqual(await a.broker.supportCheckCodeTools(), { ok: false });
  assert.equal((await a.open().sandboxExec('no')).kind, 'failed');
  assert.equal(a.calls.some(c => verb(c) === 'create'), false);
  const b = await setup(t, { intercept(args, { done }) { if (args[0] !== 'exec') return false; done(1, '', 'daemon error'); return true; } });
  const r = await b.open().sandboxExec('look like nonzero');
  assert.equal(r.kind, 'failed');
  assert.equal(r.reason, 'exec-unconfirmed');
  assert.equal(r.cleanup.kind, 'confirmed');
});

test('materializer pins exact manifest inputs and refuses path, mode, and spelling aliases before mounting', async t => {
  const { root, input, open } = await setup(t);
  assert.equal(codeToolsInputManifestSha256({ ...manifest, files: [...manifest.files].reverse() }), seal);
  await assert.rejects(materializeCodeToolsInput(root, manifest, '0'.repeat(64), files), /commitment/);
  await assert.rejects(materializeCodeToolsInput(root, manifest, seal, files.slice(1)), /commitment/);
  await assert.rejects(materializeCodeToolsInput(root, manifest, seal, [{ ...files[0], bytes: Buffer.alloc(files[0].bytes.length) }, files[1]]), /hash/);
  for (const p of ['../outside', '/absolute', 'pkg//hello.py', 'pkg\\hello.py', 'pkg', 'PKG/other.py', files[0].path]) {
    assert.throws(() => codeToolsInputManifestSha256({ ...manifest, files: [manifest.files[0], { ...manifest.files[1], path: p }] }));
  }
  assert.throws(() => codeToolsInputManifestSha256({ ...manifest, fileCount: 2 ** 53 }));
  assert.throws(() => codeToolsInputManifestSha256({ ...manifest, files: [{ ...manifest.files[0], mode: 0o644 }, manifest.files[1]] }));
  assert.throws(() => open('solver-a', { input: { ...input } }), /binding/);
});

test('verifies mode/hash/count and rejects symlinks, hardlinks and a FIFO before Docker exec', async t => {
  const cases = [
    async (_root, target) => chmod(target, 0o644),
    async (_root, target) => { await chmod(target, 0o644); await writeFile(target, Buffer.alloc(files[0].bytes.length)); await chmod(target, 0o444); },
    async (_root, target) => unlink(target),
    async (_root, target) => { await unlink(target); await symlink('../README', target); },
    async (root, target) => link(target, join(root, 'synthetic-extra-link')),
    async (_root, target) => { await unlink(target); assert.equal(spawnSync('/usr/bin/mkfifo', [target], { shell: false }).status, 0); },
  ];
  for (const change of cases) {
    const f = await setup(t);
    const role = f.open(), pkg = join(f.input.path, 'pkg');
    assert.equal((await role.sandboxExec('first')).kind, 'ran');
    await chmod(pkg, 0o755);
    await change(f.root, join(pkg, 'hello.py'));
    await chmod(pkg, 0o555);
    const r = await role.sandboxExec('not run after drift');
    assert.equal(r.reason, 'input-drift');
    assert.equal(r.cleanup.kind, 'confirmed');
    assert.equal(f.calls.filter(c => verb(c) === 'exec').length, 1);
  }
});
