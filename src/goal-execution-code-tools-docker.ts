// Host-only, local Docker broker for the 07h actor contract. No provider, scorer, agent loop or legacy Docker job authority.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import { SCIENCE_CODE_TOOLS_SLOTS, SCIENCE_CODE_TOOLS_B100_SLOTS } from './goal-execution-science-request-plan.js';

import { CODE_TOOLS_COMMAND_BYTES, CODE_TOOLS_COMMAND_WRAPPER, CODE_TOOLS_IMAGE_ID } from './goal-execution-code-tools-contract.js';
export { CODE_TOOLS_IMAGE_ID } from './goal-execution-code-tools-contract.js';
const HEX = /^[a-f0-9]{64}$/;
const SAFE_ENV = ['HOME=/tmp', 'TMPDIR=/tmp', 'PATH=/usr/local/bin:/usr/bin:/bin', 'LANG=C.UTF-8', 'TZ=UTC', 'PYTHONHASHSEED=0', 'PYTHONPATH=/src'];
const USER = '65534:65534';
const MAX_FILES = 4096, MAX_TREE_BYTES = 64 * 1024 * 1024;
const STDOUT_BYTES = 20 * 1024, STDERR_BYTES = 4 * 1024, STREAM_BACKSTOP = 16 * 1024 * 1024;
const COMMAND_SECONDS = 90;
const LABEL = { trial: 'io.pi.pwf.trial', actor: 'io.pi.pwf.actor', nonce: 'io.pi.pwf.nonce' } as const;
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const fields = (v: object, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const safeAbs = (value: string) => typeof value === 'string' && isAbsolute(value) && normalize(value) === value && !/[,"\x00-\x1f\x7f]/.test(value);
const permission = (s: BigIntStats) => Number(s.mode & 0o7777n);
const unchanged = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode
  && a.size === b.size && a.nlink === b.nlink && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

export interface CodeToolsInputFile { readonly path: string; readonly sha256: string; readonly mode: 0o444 | 0o555; readonly bytes: number }
export interface CodeToolsInputManifest { readonly schema: 'code-tools-input-v1'; readonly fileCount: number; readonly files: readonly CodeToolsInputFile[] }
export interface CodeToolsPublicFile { readonly path: string; readonly bytes: Uint8Array }
export interface StagedCodeToolsInput { readonly path: string; readonly manifestSha256: string }
interface CheckedInput { readonly entries: ReadonlyMap<string, CodeToolsInputFile>; readonly dirs: ReadonlySet<string>; readonly sha256: string }
const staged = new WeakMap<StagedCodeToolsInput, CheckedInput>();

function checkManifest(manifest: CodeToolsInputManifest): CheckedInput {
  if (!manifest || !fields(manifest, ['schema', 'fileCount', 'files']) || manifest.schema !== 'code-tools-input-v1'
    || !Array.isArray(manifest.files) || manifest.fileCount !== manifest.files.length || manifest.fileCount < 1 || manifest.fileCount > MAX_FILES)
    throw new Error('invalid code-tools manifest count or schema');
  const entries = new Map<string, CodeToolsInputFile>(), dirs = new Set(['']), spellings = new Map<string, string>();
  let total = 0;
  for (const file of manifest.files) {
    if (!file || !fields(file, ['path', 'sha256', 'mode', 'bytes']) || typeof file.path !== 'string'
      || file.path.length > 1024 || Buffer.from(file.path).toString() !== file.path || /[\\\x00-\x1f\x7f]/.test(file.path)
      || typeof file.sha256 !== 'string' || !HEX.test(file.sha256) || (file.mode !== 0o444 && file.mode !== 0o555)
      || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > MAX_TREE_BYTES || entries.has(file.path))
      throw new Error('invalid code-tools manifest entry');
    const parts: string[] = file.path.split('/');
    if (parts.length > 64 || parts.some(s => s === '' || s === '.' || s === '..' || Buffer.byteLength(s) > 255))
      throw new Error('invalid code-tools manifest path');
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/'), key = prefix.normalize('NFD').toLowerCase();
      if (spellings.has(key) && spellings.get(key) !== prefix) throw new Error('code-tools manifest path alias');
      spellings.set(key, prefix);
      if (i < parts.length) dirs.add(prefix);
    }
    total += file.bytes;
    if (total > MAX_TREE_BYTES) throw new Error('code-tools manifest byte cap');
    entries.set(file.path, { path: file.path, sha256: file.sha256, mode: file.mode, bytes: file.bytes });
  }
  if ([...entries.keys()].some(path => dirs.has(path))) throw new Error('code-tools manifest file/directory collision');
  const files = [...entries.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { entries, dirs, sha256: hash(JSON.stringify({ schema: 'code-tools-input-v1', fileCount: files.length, files })) };
}

export function codeToolsInputManifestSha256(manifest: CodeToolsInputManifest): string { return checkManifest(manifest).sha256; }

async function privateRoot(path: string): Promise<void> {
  if (!safeAbs(path) || await realpath(path) !== path) throw new Error('physical code-tools state root required');
  const stat = await lstat(path, { bigint: true });
  if (!stat.isDirectory() || stat.uid !== BigInt(process.getuid?.() ?? -1) || permission(stat) !== 0o700)
    throw new Error('owner-private code-tools state root required');
}

async function verifyTree(root: string, checked: CheckedInput): Promise<void> {
  if (!safeAbs(root) || await realpath(root) !== root) throw new Error('code-tools input root drift');
  const statRoot = await lstat(root, { bigint: true });
  const uid = BigInt(process.getuid?.() ?? -1), seen = new Set<string>(), seenDirs = new Set<string>();
  const scratch = Buffer.allocUnsafe(64 * 1024);
  const walk = async (path: string, rel: string, dir: BigIntStats): Promise<void> => {
    if (!checked.dirs.has(rel) || !dir.isDirectory() || permission(dir) !== 0o555 || dir.dev !== statRoot.dev || dir.uid !== uid)
      throw new Error('code-tools input directory drift');
    seenDirs.add(rel);
    // The expected tree bounds every opened path. Unexpected names are rejected before opening their contents.
    for (const entry of await readdir(path)) {
      const child = join(path, entry), name = rel === '' ? entry : `${rel}/${entry}`;
      if (checked.dirs.has(name)) { await walk(child, name, await lstat(child, { bigint: true })); continue; }
      const expected = checked.entries.get(name);
      if (!expected) throw new Error('unexpected code-tools input entry');
      const before = await lstat(child, { bigint: true });
      if (!before.isFile() || before.nlink !== 1n || before.dev !== statRoot.dev || before.uid !== uid
        || before.size !== BigInt(expected.bytes) || permission(before) !== expected.mode) throw new Error('code-tools input file metadata drift');
      const handle = await open(child, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!unchanged(before, await handle.stat({ bigint: true }))) throw new Error('code-tools input file replaced');
        const digest = createHash('sha256');
        let pending = expected.bytes;
        while (pending > 0) {
          const { bytesRead } = await handle.read(scratch, 0, Math.min(pending, scratch.length), null);
          if (bytesRead === 0) throw new Error('short code-tools input');
          digest.update(scratch.subarray(0, bytesRead)); pending -= bytesRead;
        }
        if (digest.digest('hex') !== expected.sha256 || !unchanged(before, await handle.stat({ bigint: true }))
          || !unchanged(before, await lstat(child, { bigint: true }))) throw new Error('code-tools input content drift');
      } finally { await handle.close(); }
      seen.add(name);
    }
    if (!unchanged(dir, await lstat(path, { bigint: true }))) throw new Error('code-tools input directory replaced');
  };
  await walk(root, '', statRoot);
  if (seen.size !== checked.entries.size || seenDirs.size !== checked.dirs.size) throw new Error('code-tools input tree incomplete');
}

/** Stage only caller-attested public captured bytes, never copy a live checkout or follow a source path. */
export async function materializeCodeToolsInput(stateRoot: string, manifest: CodeToolsInputManifest, manifestSha256: string,
  files: readonly CodeToolsPublicFile[]): Promise<StagedCodeToolsInput> {
  const checked = checkManifest(manifest);
  if (checked.sha256 !== manifestSha256 || files.length !== checked.entries.size) throw new Error('code-tools manifest commitment mismatch');
  const bodies = new Map<string, Buffer>();
  for (const file of files) {
    const expected = checked.entries.get(file.path);
    if (!expected || bodies.has(file.path) || !(file.bytes instanceof Uint8Array) || file.bytes.byteLength !== expected.bytes)
      throw new Error('code-tools input does not match manifest');
    const body = Buffer.from(file.bytes);
    if (hash(body) !== expected.sha256) throw new Error('code-tools input hash mismatch');
    bodies.set(file.path, body);
  }
  await privateRoot(stateRoot);
  const parent = await mkdtemp(join(stateRoot, 'candidate-')), root = join(parent, 'src');
  const dirs = [...checked.dirs].sort((a, b) => a.length - b.length);
  try {
    for (const dir of dirs) await mkdir(join(root, dir), { mode: 0o700 });
    for (const [path, body] of bodies) {
      const target = join(root, path);
      await writeFile(target, body, { flag: 'wx', mode: 0o400 });
      await chmod(target, checked.entries.get(path)!.mode);
    }
    for (const dir of [...dirs].reverse()) await chmod(join(root, dir), 0o555);
    await verifyTree(root, checked);
  } catch (err) {
    for (const dir of dirs) await chmod(join(root, dir), 0o700).catch(() => {});
    await rm(parent, { recursive: true, force: true });
    throw err;
  }
  const result = Object.freeze({ path: root, manifestSha256 });
  staged.set(result, checked);
  return result;
}

interface DockerSpawnOptions {
  readonly shell: false; readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly stdio: ['ignore', 'pipe', 'pipe'];
}
export type CodeToolsDockerSpawn = (file: string, args: string[], options: DockerSpawnOptions) => Pick<
  ReturnType<typeof spawn>, 'stdout' | 'stderr' | 'once' | 'kill'>;
interface DockerResult {
  readonly code: number | null; readonly stop?: 'timeout' | 'output-limit' | 'cancelled' | 'spawn-error';
  readonly stdout: Buffer; readonly stderr: Buffer; readonly stderrTail: Buffer;
  readonly stdoutObserved: number; readonly stderrObserved: number;
}
function dockerCall(launch: CodeToolsDockerSpawn, file: string, args: string[], options: DockerSpawnOptions,
  maxOut: number, maxErr: number, ms: number, backstop: number, signal?: AbortSignal): Promise<DockerResult> {
  return new Promise(resolve => {
    const out = Buffer.allocUnsafe(maxOut), err = Buffer.allocUnsafe(maxErr), tail = Buffer.alloc(128);
    let outSeen = 0, errSeen = 0, tailSize = 0;
    let stop: DockerResult['stop'], done = false, timer: NodeJS.Timeout | undefined, grace: NodeJS.Timeout | undefined;
    let child: ReturnType<CodeToolsDockerSpawn>;
    const finish = (code: number | null) => {
      if (done) return;
      done = true; clearTimeout(timer); clearTimeout(grace); signal?.removeEventListener('abort', cancel);
      resolve({ code, stop, stdout: Buffer.from(out.subarray(0, Math.min(outSeen, out.length))),
        stderr: Buffer.from(err.subarray(0, Math.min(errSeen, err.length))), stderrTail: Buffer.from(tail.subarray(0, tailSize)),
        stdoutObserved: outSeen, stderrObserved: errSeen });
    };
    const interrupt = (cause: NonNullable<DockerResult['stop']>) => {
      if (stop || done) return;
      stop = cause;
      // The CLI kill alone is not cleanup proof; the caller finds and removes the owned container.
      grace = setTimeout(() => finish(null), 1_000);
      try { child.kill('SIGKILL'); } catch { /* still finish bounded and require cleanup */ }
    };
    const cancel = () => interrupt('cancelled');
    if (signal?.aborted) { stop = 'cancelled'; finish(null); return; }
    try { child = launch(file, args, options); } catch { stop = 'spawn-error'; finish(null); return; }
    child.once('error', () => { if (!stop) stop = 'spawn-error'; finish(null); });
    child.once('close', (code: number | null) => finish(code));
    child.stdout?.on('data', (chunk: Buffer) => {
      if (done || stop) return;
      if (outSeen < maxOut) chunk.copy(out, outSeen);
      outSeen += chunk.length;
      if (outSeen + errSeen > backstop) interrupt('output-limit');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (done || stop) return;
      if (errSeen < maxErr) chunk.copy(err, errSeen);
      errSeen += chunk.length;
      const keep = Math.min(tailSize, Math.max(0, tail.length - chunk.length));
      if (keep) tail.copyWithin(0, tailSize - keep, tailSize);
      const added = Math.min(tail.length, chunk.length);
      chunk.copy(tail, keep, chunk.length - added); tailSize = keep + added;
      if (outSeen + errSeen > backstop) interrupt('output-limit');
    });
    timer = setTimeout(() => interrupt('timeout'), ms);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
  });
}
const controlOK = (r: DockerResult) => !r.stop && r.code === 0 && r.stdoutObserved === r.stdout.length && r.stderrObserved === r.stderr.length;
const decodeJSON = (r: DockerResult): unknown => { if (controlOK(r)) try { return JSON.parse(r.stdout.toString('utf8')); } catch {} };
const obj = (v: unknown): Record<string, unknown> | undefined => !!v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

export interface CodeToolsDockerOptions {
  readonly toolBudget?: 100;
  readonly dockerPath: string; readonly endpoint: string; readonly stateRoot: string;
  /** Trusted test/host controls: reductions only, never derived from a command or model input. */
  readonly commandSeconds?: number; readonly controlTimeoutMs?: number; readonly spawn?: CodeToolsDockerSpawn;
}
export interface CodeToolsRoleSpec {
  readonly trialId: string; readonly actor: string; readonly toolSlots: number;
  readonly input: StagedCodeToolsInput; readonly manifestSha256: string;
}
export interface CodeToolsCleanup {
  readonly kind: 'confirmed' | 'uncertain'; readonly trialId: string; readonly actor: string; readonly nonce: string; readonly containerId?: string;
}
export interface CodeToolsStream {
  readonly prefix: Buffer; readonly text: string; readonly observedBytesAtLeast: number;
  readonly truncated: boolean; readonly prefixSha256: string; readonly sha256?: string;
}
export type CodeToolsExecResult =
  | { readonly kind: 'ran'; readonly outcome: 'exit' | 'timeout' | 'timeout-or-kill' | 'output-limit'; readonly exitCode: number | null;
      readonly stdout: CodeToolsStream; readonly stderr: CodeToolsStream; readonly cleanup: CodeToolsCleanup | 'role-open' }
  | { readonly kind: 'rejected'; readonly reason: 'invalid-command' | 'slot-limit' | 'role-busy' | 'closed' }
  | { readonly kind: 'failed' | 'uncertain'; readonly reason: 'setup' | 'input-drift' | 'cancelled' | 'exec-unconfirmed' | 'broker-uncertain'; readonly cleanup: CodeToolsCleanup };
export interface CodeToolsDockerRole {
  readonly trialId: string; readonly actor: string; readonly nonce: string;
  sandboxExec(command: unknown, signal?: AbortSignal): Promise<CodeToolsExecResult>;
  close(): Promise<CodeToolsCleanup>;
}
export interface CodeToolsDockerBroker {
  /** Only checks the pinned, already-local image. This is not an isolation qualification or grant. */
  supportCheckCodeTools(): Promise<{ readonly ok: true; readonly platform: string } | { readonly ok: false }>;
  openRole(spec: CodeToolsRoleSpec): CodeToolsDockerRole;
}

// Two host markers distinguish Docker's own CLI error from a command exit, without interpolating a command into the wrapper.
// The command gets no marker arguments. The markers are dispatch/terminal observations, not attestations against a malicious daemon.
function stream(prefix: Buffer, seen: number, limit: number, complete: boolean): CodeToolsStream {
  const kept = Buffer.from(prefix.subarray(0, limit));
  const truncated = seen > kept.length;
  const digest = hash(kept);
  return { prefix: kept, text: kept.toString('utf8') + (truncated ? `\n[truncated at ${kept.length} bytes; read in smaller ranges]` : ''),
    observedBytesAtLeast: seen, truncated, prefixSha256: digest, ...(complete && !truncated ? { sha256: digest } : {}) };
}

export async function createCodeToolsDockerBroker(options: CodeToolsDockerOptions): Promise<CodeToolsDockerBroker> {
  const { dockerPath, endpoint, stateRoot, commandSeconds = COMMAND_SECONDS, controlTimeoutMs = 30_000, spawn: launch = spawn } = options;
  const slots = options.toolBudget ?? SCIENCE_CODE_TOOLS_SLOTS;
  if (!safeAbs(dockerPath) || typeof endpoint !== 'string' || !endpoint.startsWith('unix://') || !safeAbs(endpoint.slice(7))
    || (slots !== SCIENCE_CODE_TOOLS_SLOTS && slots !== SCIENCE_CODE_TOOLS_B100_SLOTS)
    || !Number.isInteger(commandSeconds) || commandSeconds < 1 || commandSeconds > COMMAND_SECONDS
    || !Number.isInteger(controlTimeoutMs) || controlTimeoutMs < 1 || controlTimeoutMs > 60_000) throw new Error('invalid local code-tools Docker configuration');
  await privateRoot(stateRoot);
  const conf = await mkdtemp(join(stateRoot, 'docker-'));
  await writeFile(join(conf, 'config.json'), '{}\n', { flag: 'wx', mode: 0o600 });
  const cli = (args: string[], out: number, err: number, ms: number, cap: number, signal?: AbortSignal) =>
    dockerCall(launch, dockerPath, ['--host', endpoint, '--config', conf, ...args],
      { shell: false, cwd: conf, env: { HOME: conf, PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'] }, out, err, ms, cap, signal);
  const control = (args: string[], signal?: AbortSignal) => cli(args, 8192, 4096, controlTimeoutMs, 12_288, signal);
  // Probe only fields needed for admission; never request the whole image/container config or environment.
  const supportCheck = async (signal?: AbortSignal) => {
    const v = obj(decodeJSON(await control(['image', 'inspect', '--format', '{"id":{{json .Id}},"os":{{json .Os}},"arch":{{json .Architecture}},"volumes":{{json .Config.Volumes}}}', CODE_TOOLS_IMAGE_ID], signal)));
    if (v?.id !== CODE_TOOLS_IMAGE_ID || v.os !== 'linux' || (v.arch !== 'arm64' && v.arch !== 'amd64') || v.volumes !== null)
      return { ok: false as const };
    return { ok: true as const, platform: `${v.os}/${v.arch}` };
  };
  let poisoned = false;
  const allocations = new Map<string, { slots: number; actors: Set<string> }>();
  return Object.freeze({ supportCheckCodeTools: () => supportCheck(), openRole });

  function openRole(spec: CodeToolsRoleSpec): CodeToolsDockerRole {
    const { trialId, actor, toolSlots, input, manifestSha256 } = spec;
    const checked = staged.get(input);
    if (poisoned) throw new Error('code-tools broker stopped: uncertain cleanup');
    if (typeof trialId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_./#-]{0,223}$/.test(trialId)
      || typeof actor !== 'string' || !/^[a-z][a-z-]{0,31}$/.test(actor) || !Number.isInteger(toolSlots) || toolSlots < 1
      || toolSlots > slots || !checked || manifestSha256 !== checked.sha256) throw new Error('invalid code-tools role binding');
    const allocation = allocations.get(trialId) ?? { slots: 0, actors: new Set<string>() };
    if (allocation.slots + toolSlots > slots || allocation.actors.has(actor)) throw new Error(`code-tools role allocation already bound or exceeds B${slots}`);
    allocation.slots += toolSlots; allocation.actors.add(actor); allocations.set(trialId, allocation);
    const nonce = randomBytes(16).toString('hex'), name = `pwf-${trialId.slice(0, 40).replace(/[^A-Za-z0-9_.-]/g, '-')}-${actor}-${nonce}`;
    const label = { [LABEL.trial]: trialId, [LABEL.actor]: actor, [LABEL.nonce]: nonce };
    const marker = new AbortController();
    let containerId: string | undefined, attemptedCreate = false, owned = false, ready = false, closed = false, used = 0;
    let active: Promise<CodeToolsExecResult> | undefined, cleanup: Promise<CodeToolsCleanup> | undefined;

    const list = async (filter: string): Promise<string[] | undefined> => {
      const r = await control(['ps', '-aq', '--no-trunc', '--filter', filter]);
      if (!controlOK(r)) return;
      const text = r.stdout.toString('latin1');
      const ids = text === '' ? [] : text.replace(/\n$/, '').split('\n');
      if (ids.some(id => !HEX.test(id)) || new Set(ids).size !== ids.length) return;
      return ids;
    };
    const inspectOwned = async (id: string, signal?: AbortSignal) => {
      const v = obj(decodeJSON(await control(['container', 'inspect', '--format',
        `{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Image}},"trial":{{json (index .Config.Labels "${LABEL.trial}")}},"actor":{{json (index .Config.Labels "${LABEL.actor}")}},"nonce":{{json (index .Config.Labels "${LABEL.nonce}")}},"running":{{json .State.Running}}}`, id], signal)));
      return v?.id === id && v.name === `/${name}` && v.image === CODE_TOOLS_IMAGE_ID && v.trial === trialId && v.actor === actor
        && v.nonce === nonce && typeof v.running === 'boolean' ? { running: v.running } : undefined;
    };
    const nonceFilter = `label=${LABEL.nonce}=${nonce}`;
    const cleanupResult = (confirmed: boolean): CodeToolsCleanup => {
      if (!confirmed) poisoned = true;
      return Object.freeze({ kind: confirmed ? 'confirmed' : 'uncertain', trialId, actor, nonce, ...(containerId ? { containerId } : {}) });
    };
    const teardown = (): Promise<CodeToolsCleanup> => cleanup ??= (async () => {
      closed = true;
      const result = cleanupResult;
      if (!attemptedCreate) return result(true);
      const ids = await list(nonceFilter);
      if (!ids || ids.length > 1) return result(false);
      if (!ids.length) {
        // A lost create may not yet be visible. Absence alone cannot prove no late daemon-side create.
        return result(owned && (await list(`id=${containerId}`))?.length === 0);
      }
      const id = ids[0]!;
      if ((containerId && containerId !== id) || !await inspectOwned(id)) return result(false);
      containerId = id; owned = true;
      await control(['rm', '-f', id]);
      // The rm ACK is neither necessary nor sufficient; prove absence via both the nonce and the exact ID.
      return result((await list(nonceFilter))?.length === 0 && (await list(`id=${id}`))?.length === 0);
    })().catch(() => cleanupResult(false));
    const close = async (): Promise<CodeToolsCleanup> => { closed = true; marker.abort(); await active; return teardown(); };
    const failed = async (reason: Extract<CodeToolsExecResult, { kind: 'failed' | 'uncertain' }>['reason']): Promise<CodeToolsExecResult> => {
      const receipt = await teardown();
      return { kind: receipt.kind === 'uncertain' || reason === 'broker-uncertain' ? 'uncertain' : 'failed', reason, cleanup: receipt };
    };

    const prepare = async (signal: AbortSignal): Promise<boolean> => {
      const support = await supportCheck(signal);
      if (!support.ok || signal.aborted || poisoned) return false;
      attemptedCreate = true;
      const create = await control(['create', '--name', name,
        ...Object.entries(label).flatMap(([key, value]) => ['--label', `${key}=${value}`]), '--platform', support.platform, '--pull', 'never',
        '--network', 'none', '--ipc', 'none', '--cgroupns', 'private', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
        '--user', USER, '--cpus', '1', '--memory', '536870912', '--memory-swap', '536870912', '--pids-limit', '128',
        '--ulimit', 'nofile=1024:1024', '--ulimit', 'fsize=33554432:33554432', '--ulimit', 'core=0:0',
        '--tmpfs', '/tmp:rw,nosuid,nodev,size=67108864,mode=1777', '--mount', `type=bind,src=${input.path},dst=/src,readonly,bind-recursive=disabled`,
        '--log-driver', 'none', '--restart', 'no', '--no-healthcheck', '--stop-signal', 'SIGKILL', '--stop-timeout', '1', '--workdir', '/src',
        ...SAFE_ENV.flatMap(entry => ['--env', entry]), '--entrypoint', '/usr/bin/timeout', CODE_TOOLS_IMAGE_ID,
        '--signal=KILL', '7800', '/usr/bin/env', '-i', ...SAFE_ENV, '/bin/sh', '-c', 'exec /bin/sleep 2147483647\n'], signal);
      const id = create.stdout.toString('latin1').replace(/\n$/, '');
      if (!controlOK(create) || !HEX.test(id)) return false;
      containerId = id;
      if (!await inspectOwned(id, signal)) return false;
      owned = true;
      if (signal.aborted || poisoned || !controlOK(await control(['start', id], signal))) return false;
      return true;
    };
    const run = async (command: string, signal: AbortSignal): Promise<CodeToolsExecResult> => {
      if (signal.aborted) return failed('cancelled');
      try { await verifyTree(input.path, checked); } catch { return failed('input-drift'); }
      if (!ready) {
        if (!await prepare(signal)) return failed(signal.aborted ? 'cancelled' : poisoned ? 'broker-uncertain' : 'setup');
        ready = true;
      }
      if (!(await inspectOwned(containerId!, signal))?.running) return failed(signal.aborted ? 'cancelled' : 'exec-unconfirmed');
      if (poisoned) return failed('broker-uncertain');
      const proof = randomBytes(16).toString('hex'), start = `pwf-start-${proof}`, end = `pwf-end-${proof}`;
      const startBytes = Buffer.from(`${start}\n`);
      const r = await cli(['exec', '--user', USER, '--workdir', '/src', containerId!, '/usr/bin/env', '-i', ...SAFE_ENV,
        '/usr/bin/timeout', '-s', 'KILL', String(commandSeconds), '/bin/sh', '-c', CODE_TOOLS_COMMAND_WRAPPER, 'pwf-command', command, start, end],
      STDOUT_BYTES, STDERR_BYTES + startBytes.length + 64, (commandSeconds + 5) * 1_000, STREAM_BACKSTOP, signal);
      if (signal.aborted || r.stop === 'cancelled') return failed('cancelled');
      if (!r.stderr.subarray(0, startBytes.length).equals(startBytes)) return failed('exec-unconfirmed');
      const terminal = new RegExp(`${end}:([0-9]{1,3})\\n$`).exec(r.stderrTail.toString('latin1'));
      const isExit = !r.stop && r.code !== null && terminal !== null && r.code === Number(terminal[1]) && r.code >= 0 && r.code <= 255;
      const outcome = isExit ? 'exit' : r.stop === 'timeout' ? 'timeout' : r.stop === 'output-limit' ? 'output-limit' :
        !r.stop && r.code === 137 ? 'timeout-or-kill' : undefined;
      if (!outcome) return failed('exec-unconfirmed');
      let receipt: CodeToolsCleanup | 'role-open' = 'role-open';
      if (outcome !== 'exit') {
        // GNU timeout's 137 isn't exclusive to a deadline (e.g. external SIGKILL). Tear down the whole role either way.
        receipt = await teardown();
        if (receipt.kind === 'uncertain') return { kind: 'uncertain', reason: 'exec-unconfirmed', cleanup: receipt };
      }
      const errSeen = r.stderrObserved - startBytes.length - (isExit ? terminal![0].length : 0);
      return { kind: 'ran', outcome, exitCode: isExit ? r.code : null, cleanup: receipt,
        stdout: stream(r.stdout, r.stdoutObserved, STDOUT_BYTES, isExit),
        stderr: stream(r.stderr.subarray(startBytes.length, startBytes.length + errSeen), errSeen, STDERR_BYTES, isExit) };
    };
    const sandboxExec = (command: unknown, signal?: AbortSignal): Promise<CodeToolsExecResult> => {
      if (active) return Promise.resolve({ kind: 'rejected', reason: 'role-busy' });
      if (poisoned) return failed('broker-uncertain');
      if (closed) return Promise.resolve({ kind: 'rejected', reason: 'closed' });
      if (used >= toolSlots) return Promise.resolve({ kind: 'rejected', reason: 'slot-limit' });
      used++;
      if (typeof command !== 'string' || command.includes('\0') || Buffer.byteLength(command) > CODE_TOOLS_COMMAND_BYTES || Buffer.from(command).toString() !== command)
        return Promise.resolve({ kind: 'rejected', reason: 'invalid-command' });
      const combined = signal ? AbortSignal.any([signal, marker.signal]) : marker.signal;
      active = run(command, combined).catch(() => failed('exec-unconfirmed')).finally(() => { active = undefined; });
      return active;
    };
    return Object.freeze({ trialId, actor, nonce, sandboxExec, close });
  }
}

/** Convenience entry point; role creation and cleanup authority remain host-owned. */
export function runSealedCodeTool(role: CodeToolsDockerRole, command: unknown, signal?: AbortSignal): Promise<CodeToolsExecResult> {
  return role.sandboxExec(command, signal);
}
