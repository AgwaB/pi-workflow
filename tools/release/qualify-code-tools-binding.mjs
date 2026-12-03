#!/usr/bin/env node
// Default is offline; only the exact --paid-confirm invocation can load the live pin.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, lstatSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { CODE_TOOLS_SIGN_IN } from '../../.tmp/unit/goal-code-tools-qualification-pins.js';
import { computeGoalProviderExtensionPin } from '../../.tmp/unit/goal-provider-extension.js';
import { CODE_TOOLS_QUALIFICATION_COUNTING, qualifyRegisteredCodeToolsProbe } from '../../.tmp/unit/goal-execution-code-tools-qualification.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { anthropicCodeToolsProbe, rehearseAnthropicCodeToolsProbe, refineAnthropicProbePayload } from '../../.tmp/unit/goal-execution-code-tools-anthropic.js';

const self = fileURLToPath(import.meta.url);
const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const digest = v => createHash('sha256').update(v).digest('hex');
const sources = Object.freeze({
  'package.json': 'dd84b60ccf92ac8d9e2f0ea0270de9a28c1f2bdfe8d8d1dc399afacf9a579163',
  'dist/convert.js': '50b8636fe67dfc2420bd393df5069711d9b1abc6f9da0fd1648623e5ea5c38b6',
  'dist/transcript.js': '48372434110e4d0a1f0d72873b4735a79b9c41b7f1af7a5461c269f72c424e91',
  'dist/index.js': 'aebb3c85417f19d7043ef937b71ac184bdb746220faf0b823819a479c781ceb9',
  'dist/stream.js': 'a7f8ed315df2f0dbc8e0d565399878062d757d042f303ac767132407e0da43e3',
});
const pinnedDir = () => join(homedir(), '.pi/agent/npm/node_modules/@cortexkit/pi-anthropic-auth');
const fail = code => { throw new Error(code); };
const sandbox = String.raw`(version 1)(allow default)(deny network*)(deny file-write*)
(deny file-read-data (regex #"/(auth[.]json|anthropic-auth-[^/]*[.]json|[.]env[^/]*|[Mm][Cc][Pp][^/]*[.]json|[^/]+[.](pem|key|p12))$"))`;

function pin(dir) {
  for (const [rel, sha] of Object.entries(sources)) {
    const p = join(dir, rel), s = lstatSync(p);
    if (!s.isFile() || s.size > 512 * 1024 || realpathSync(p) !== p || digest(readFileSync(p)) !== sha) fail('pin-drift');
  }
}

async function convert(dir, model) {
  const P = anthropicCodeToolsProbe(model);
  pin(dir);
  const { buildAnthropicRequest } = await import(pathToFileURL(join(dir, 'dist/convert.js')).href);
  let input = '', size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length; if (size > P.maxBodyBytes) fail('context-cap');
    input += chunk.toString('utf8');
  }
  const { context, toolsEnabled } = JSON.parse(input);
  const out = await buildAnthropicRequest(P.model, context, { maxTokens: P.maxTokens, reasoning: P.effort },
    { enabled: false }, false, undefined, { deferSigning: true, onPayload: b => refineAnthropicProbePayload(b, toolsEnabled, P.model) });
  process.stdout.write(out.bodyText);
}

export function serializePinnedProbe(context, toolsEnabled, model) {
  const P = anthropicCodeToolsProbe(model);
  if (process.platform !== 'darwin') fail('os-egress-denial-required');
  return execFileSync('/usr/bin/sandbox-exec', ['-p', sandbox, process.execPath, self, '--converter-child', pinnedDir(), P.model], {
    env: { HOME: root, PATH: '/usr/bin:/bin', LANG: 'C' }, input: JSON.stringify({ context, toolsEnabled }), encoding: 'utf8',
    timeout: 10000, maxBuffer: P.maxBodyBytes, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

export function probeGolden(turn, model) {
  const P = anthropicCodeToolsProbe(model);
  const v = readFileSync(new URL(`./fixtures/code-tools-anthropic/turn-${turn}.json`, import.meta.url), 'utf8');
  if (!v.endsWith('\n')) fail('golden-format');
  return Buffer.from(v.slice(0, -1).replace('"model":"claude-sonnet-5-5"', `"model":"${P.model}"`));
}
export async function probeFakeSend(bytes, turn, model) {
  if (!probeGolden(turn, model).equals(Buffer.from(bytes))) fail('serialization-drift');
  // Synthetic receipt originates outside the runner and hashes the bytes delivered to this fake transport.
  const content = turn === 2 ? [{ type: 'text', text: 'probe-ok' }] : [{ type: 'toolCall', name: 'sandbox_exec',
    id: `toolu_probe_${turn + 1}`, arguments: { command: turn === 0 ? 'echo probe-one' : "python -c 'print(1)'" } }];
  const usage = { input: 100 + turn, output: 9, cacheRead: turn, cacheWrite: 0 };
  const terminal = JSON.stringify({ stopReason: turn === 2 ? 'stop' : 'toolUse', content, usage });
  return { terminal, receipt: { requestSha256: digest(bytes), responseSha256: digest(terminal), attempts: 1, usage } };
}

async function withBroker(dockerPath, endpoint, f) {
  const P = anthropicCodeToolsProbe();
  const { codeToolsInputManifestSha256, createCodeToolsDockerBroker, materializeCodeToolsInput, runSealedCodeTool } =
    await import('../../.tmp/unit/goal-execution-code-tools-docker.js');
  const tmp = join(root, '.tmp');
  await mkdir(tmp, { recursive: true });
  if (realpathSync(tmp) !== tmp) fail('scratch-drift');
  const stateRoot = await mkdtemp(join(tmp, 'anthropic-probe-'));
  let role;
  try {
    const broker = await createCodeToolsDockerBroker({ dockerPath, endpoint, stateRoot, commandSeconds: 2, controlTimeoutMs: 6000 });
    const support = await broker.supportCheckCodeTools();
    if (!support.ok) fail('docker-image');
    const body = Buffer.from('Synthetic probe. No candidate or credentials.\n');
    const file = { path: 'README.txt', bytes: body.length, sha256: digest(body), mode: 0o444 };
    const manifest = { schema: 'code-tools-input-v1', fileCount: 1, files: [file] }, manifestSha256 = codeToolsInputManifestSha256(manifest);
    const input = await materializeCodeToolsInput(stateRoot, manifest, manifestSha256, [{ path: file.path, bytes: body }]);
    role = broker.openRole({ trialId: 'code-tools-anthropic-probe#r1', actor: 'solver', toolSlots: P.maxTools, input, manifestSha256 });
    return await f(async (command, signal) => {
      const out = await runSealedCodeTool(role, command, signal);
      if (out.kind !== 'ran' || out.outcome !== 'exit' || out.exitCode !== 0 || out.stdout.truncated || out.stderr.observedBytesAtLeast !== 0)
        fail('broker-outcome');
      return out.stdout.text;
    }, support.platform, stateRoot);
  } finally {
    if (role && (await role.close()).kind !== 'confirmed') fail('owned-cleanup-unconfirmed');
    const unlock = async d => {
      await chmod(d, 0o700);
      for (const e of await readdir(d, { withFileTypes: true })) if (e.isDirectory()) await unlock(join(d, e.name));
    };
    await unlock(stateRoot);
    await rm(stateRoot, { recursive: true, force: true });
  }
}

async function paid(P, out) {
  const counting = CODE_TOOLS_QUALIFICATION_COUNTING;
  let report = { qualified: false, streamCalls: 0, turns: [], stage: 'preflight' }, platform, cleanup = 'not-started';
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
  try {
    if (process.platform !== 'darwin') fail('paid-platform');
    const agentDir = join(homedir(), '.pi', 'agent');
    if ((process.env.PI_CODING_AGENT_DIR !== undefined && process.env.PI_CODING_AGENT_DIR !== agentDir)
      || (process.env.PI_AGENT_DIR !== undefined && process.env.PI_AGENT_DIR !== agentDir)) fail('agent-dir');
    // Before evaluating the pin: independently verify the reviewed public source fingerprints.
    pin(pinnedDir());
    const identity = computeGoalProviderExtensionPin(P.api, agentDir);
    if (identity.packageName !== CODE_TOOLS_SIGN_IN.name || identity.version !== CODE_TOOLS_SIGN_IN.version
      || identity.manifestSha256 !== CODE_TOOLS_SIGN_IN.identityHash) fail('pin-identity');
    console.error(`${counting.note} ${counting.extensionInternal} ${counting.sentCount}`);
    await withBroker('/opt/homebrew/bin/docker', `unix://${homedir()}/.docker/run/docker.sock`, async (runFixedCommand, dockerPlatform, scratch) => {
      platform = dockerPlatform;
      cleanup = 'pending';
      controller.signal.throwIfAborted();
      const { loadProbeRegistry } = await import('./code-tools-qualification-pi.mjs');
      report.stage = 'registry';
      const binding = await loadProbeRegistry(scratch, agentDir, { model: P.model });
      try {
        report = await qualifyRegisteredCodeToolsProbe({ ...binding, model: P.model, runFixedCommand, signal: controller.signal });
      } finally { binding.close(); }
    });
    cleanup = 'confirmed';
  } catch {
    // Never print SDK/extension error strings, raw payloads, or model thinking.
    if (report.qualified) report = { ...report, qualified: false, stage: 'cleanup' };
    if (cleanup === 'pending') cleanup = 'not-confirmed';
  } finally {
    process.off('SIGINT', cancel); process.off('SIGTERM', cancel);
  }
  if (!report.qualified) process.exitCode = 1;
  const document = JSON.stringify({ schema: 'code-tools-binding-qualification-v1', status: report.qualified ? 'qualified' : 'qualification-failed',
    model: P.model, effort: P.effort, maxOutputTokens: P.maxTokens, counting, ...report, platform, cleanup,
    campaignAdmission: false }, null, 2) + '\n';
  if (out && report.qualified) writeFileSync(out, document, { flag: 'wx', mode: 0o644 });
  process.stdout.write(document);
}

async function main(args) {
  if (args.length === 3 && args[0] === '--converter-child') return convert(args[1], args[2]);
  const selected = args[0] === '--model';
  if (selected && !args[1]) fail('model-required');
  const P = anthropicCodeToolsProbe(selected ? args[1] : undefined);
  if (selected) args = args.slice(2);
  if (!selected && args.length === 1 && args[0] === '--paid-confirm') return paid(P);
  if (selected && args.length === 3 && args[0] === '--paid-confirm' && args[1] === '--date' && /^20\d{6}$/.test(args[2])) {
    const dir = join(root, 'docs/qualification');
    if (realpathSync(dir) !== dir) fail('qualification-directory');
    const out = join(dir, `QUALIFICATION-${P.model}-${args[2]}.json`);
    if (existsSync(out)) fail('qualification-already-exists');
    return paid(P, out);
  }
  const docker = args.length === 3 && args[0] === '--docker-rehearsal';
  if (!docker && args.length) fail('arguments');
  const requests = [];
  const simulate = runFixedCommand => rehearseAnthropicCodeToolsProbe({
    model: P.model, serialize: async (ctx, enabled) => serializePinnedProbe(ctx, enabled, P.model),
    async fakeSend(bytes, turn) {
      requests.push({ bytes: bytes.byteLength, sha256: digest(bytes), body: Buffer.from(bytes).toString('utf8') });
      return probeFakeSend(bytes, turn, P.model);
    }, runFixedCommand,
  });
  let receipts, platform;
  if (docker) ({ receipts, platform } = await withBroker(args[1], args[2], async (run, platform) => ({ receipts: await simulate(run), platform })));
  else receipts = await simulate(async command => command === 'echo probe-one' ? 'probe-one\n' : '1\n');
  console.log(JSON.stringify({ schema: 'code-tools-binding-probe-v1', status: docker ? 'offline-docker-rehearsal' : 'dry-run',
    qualified: false, paidRequests: 0, maxEstimatedUsd: P.maxEstimatedUsd, limits: P,
    requestBytes: 'unsigned synthetic converter body, not final OAuth wire', requests,
    ...(docker ? { platform, fakeTransportReceipts: receipts } : {}) }, null, 2));
}
if (process.argv[1] && resolve(process.argv[1]) === self) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    // Only pre-dispatch argument/refusal codes can make the stronger no-calls claim.
    const preflight = ['arguments', 'model-required', 'CODE_TOOLS_PROBE_MODEL_NOT_ALLOWLISTED', 'qualification-directory', 'qualification-already-exists'].includes(error?.message);
    console.error(preflight ? 'Code-tools probe refused (no provider calls; check model allowlist, flags and document path).'
      : 'Code-tools probe refused (check pin, sandbox and Docker). Never retry a paid invocation without checking its disposition.');
    process.exitCode = 1;
  }
}
