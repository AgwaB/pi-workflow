import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { goalHash } from '../../.tmp/unit/goal-json.js';
import { captureGoalExecutionInputs, goalExecutionCapturedSnapshot, goalExecutionDockerInputs } from '../../.tmp/unit/goal-execution-capture.js';
import { CODE_TOOLS_IMAGE_ID, CODE_TOOLS_OFFLINE_BINDING, CODE_TOOLS_HELPER_SHA256, CODE_TOOLS_TOOL_SHA256 } from '../../.tmp/unit/goal-execution-code-tools-contract.js';
import { codeToolsInputManifestSha256 } from '../../.tmp/unit/goal-execution-code-tools-docker.js';
import { createOfflineCodeToolsBinding, runReleasedWorkflowGoalCodeTools } from '../../.tmp/unit/goal-execution-code-tools-frames.js';
import { offlineCodeToolsProfileHash, sealWorkflowGoalCodeToolsPlan } from '../../.tmp/unit/goal-execution-code-tools-host.js';
import { bindOfflineCodeToolsEvidenceScope, runWorkflowGoalCodeToolsOffline } from '../../.tmp/unit/goal-execution-code-tools-offline.js';
import { offlineCodeToolsCodec } from '../../.tmp/unit/goal-execution-code-tools-codec.js';
import { readOfflineCodeToolsPointer } from '../../.tmp/unit/goal-execution-code-tools-settlement.js';
import { verifyGoalPaidToolEvidence } from '../../.tmp/unit/goal-paid-tool-evidence.js';
import { collectGoalCodeToolsAnswer } from '../../.tmp/unit/goal-code-tools-scoring.js';
import { createGoalRequestBudget } from '../../.tmp/unit/workflow-goal-workspace-tools.js';
import { compileScienceCodeToolsShardPlanV2, compileScienceCodeToolsShardTableV2, compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { formatGoalExecutionConsent } from '../../.tmp/unit/goal-consent-summary.js';
import { createGoalCampaign, formatGoalCampaignConsent, goalCampaignBinding, readGoalCampaignPlan } from '../../.tmp/unit/goal-campaign.js';

const sha = b => createHash('sha256').update(b).digest('hex');
const digest = x => sha(JSON.stringify(x));
const source = (path, text) => ({ path, bytes: Buffer.from(text), sha256: sha(text) });
const packet = source('public/packet.json', '{"task":"Add 2 + 3","data":"{{HANDOFF:producer}}"}\n');
const schema = source('public/answer.json', '{"type":"object"}');
const candidate = source('add.py', 'print(2 + 3)\n');
const manifest = { schema: 'code-tools-input-v1', fileCount: 1, files: [{ path: candidate.path, bytes: candidate.bytes.length, sha256: candidate.sha256, mode: 0o444 }] };
const task = { id: 'addition', kind: 'code-packet', packetPath: packet.path, packetSha256: packet.sha256, answerSchemaPath: schema.path,
  answerSchemaSha256: schema.sha256, candidateManifestSha256: codeToolsInputManifestSha256(manifest) };
const profile = { id: 'fixture', provider: 'synthetic', model: 'sample', effort: 'off' };
const limits = { maxContextBytes: 131_072, maxContextTokens: 131_072, maxInitialContextBytes: 8192, maxHandoffBytesPerEdge: 512,
  maxAssistantToolBytes: 1024, maxToolResultBytes: 512, framingReserveBytes: 512, maxOutputTokens: 128, maxRoleOutputBytes: 2048 };
const protocol = { kind: 'code-tools-v1', limits, resultRule: 'code-tools-trial-terminal-v1', retentionRule: 'goal-paid-tools-v1' };
const host = { binding: CODE_TOOLS_OFFLINE_BINDING, helperSha256: CODE_TOOLS_HELPER_SHA256, toolSha256: CODE_TOOLS_TOOL_SHA256,
  manifestPath: 'public/manifest.json', candidateRoot: 'public/candidate', retention: { scope: 'run-private', retainDays: 7, maxBytes: 4_000_000 },
  price: { inputNanoUsd: 1000, outputNanoUsd: 3000, goalWorkWorstMicros: 10_000 } };
const limitsAuthority = { jobs: 1, jobTimeoutMs: 600_000, memoryMiB: 512, pids: 128, scratchMiB: 64,
  inputBytes: 10_000, outputBytes: 10_000, campaignRequests: 80, outputTokensPerRequest: 128, campaignConcurrency: 1, trials: 1 };
const execution = { profile: 'campaign-python-v1', imageId: CODE_TOOLS_IMAGE_ID, planPath: 'public/PLAN.json', runnerPath: 'public/run.py',
  offlineTestPath: 'public/test.py', paidApproval: 'required', limits: limitsAuthority };
const terms = { stopLineMicros: 10_000_000, perRunCeiling: 80, pin: 'synthetic/sample', launchFactsSha256: 'a'.repeat(64) };
const rest = { goalHeadroomRequests: 16, generationLimit: 1, plannedGenerations: 1 };
const budget = { ...rest, requestLimit: 80, requestsUsed: 0, generationsUsed: 0 };
const usage = { input: 12, output: 5, cacheRead: 4, cacheWrite: 2 };
const answer = text => ({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] });
const tool = (id, command) => ({ type: 'toolCall', id, name: 'sandbox_exec', arguments: { command } });
const use = (...content) => ({ role: 'assistant', stopReason: 'toolUse', content });
const sealReply = ({ id, contextSha256, frame, turn }, message, u = usage) => ({ id, contextSha256, frame, turn, status: 'known', usage: u, message });

function fakeDocker(mode = 'ok', beforeExec = () => {}, beforeRm = () => {}) {
  const calls = [], containers = new Map();
  let n = 0;
  function spawn(_file, argv) {
    const args = argv.slice(4), [verb] = args;
    calls.push(args);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    let closed = false;
    const done = (code, out = '', err = '') => {
      if (closed) return;
      closed = true; child.stdout.write(out); child.stderr.write(err); child.emit('close', code);
    };
    child.kill = () => { done(null); return true; };
    queueMicrotask(() => {
      if (closed) return;
      switch (verb) {
        case 'image': return done(0, JSON.stringify({ id: CODE_TOOLS_IMAGE_ID, os: 'linux', arch: 'arm64', volumes: null }));
        case 'create': {
          const id = String(++n).padStart(64, '0');
          const label = name => args.find(a => a.startsWith(`io.pi.pwf.${name}=`)).split('=')[1];
          containers.set(id, { id, name: `/${args[2]}`, trial: label('trial'), actor: label('actor'), nonce: label('nonce'), image: CODE_TOOLS_IMAGE_ID, running: false });
          return done(0, `${id}\n`);
        }
        case 'container': return done(0, JSON.stringify(containers.get(args.at(-1))));
        case 'start': containers.get(args[1]).running = true; return done(0);
        case 'exec': {
          beforeExec();
          const [command, start, end] = args.slice(-3);
          if (mode === 'failed') return done(125);
          if (mode === 'timeout') return done(137, '', `${start}\n`);
          if (mode === 'overflow') return done(0, '\\"\n💡'.repeat(8000), `${start}\n${end}:0\n`);
          if (command === 'exit 7') return done(7, '', `${start}\n${end}:7\n`);
          return done(0, '5\n', `${start}\n${end}:0\n`);
        }
        case 'ps': { // mock-only: never invokes a process query
          const key = args.at(-1);
          return done(0, [...containers.values()].filter(c => key === `id=${c.id}` || key === `label=io.pi.pwf.nonce=${c.nonce}`).map(c => `${c.id}\n`).join(''));
        }
        case 'rm': beforeRm(); if (mode !== 'sticky') containers.delete(args[2]); return done(0);
        default: return done(1);
      }
    });
    return child;
  }
  return { calls, containers, spawn };
}

const localTmp = fileURLToPath(new URL('../../.tmp/', import.meta.url));
async function localRoot(t) {
  await mkdir(localTmp, { recursive: true });
  const root = await realpath(await mkdtemp(join(localTmp, 'code-tools-e2e-')));
  t.after(async () => {
    async function unlock(dir) {
      await chmod(dir, 0o700);
      for (const e of await readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await unlock(join(dir, e.name));
    }
    await unlock(root); await rm(root, { recursive: true, force: true });
  });
  return root;
}
function goal(authority, paths) {
  return { schemaVersion: 1, name: 'addition', goal: { objective: 'Check addition', criteria: [{ id: 'done', verifier: { kind: 'deterministic',
    producerId: 'json-exact-value-v1', target: 'artifact', subject: { resultSlot: 'result', artifact: 'control', path: '$.result' },
    config: { comparison: 'canonical-json-equality', expected: { ok: true } } } }], authority: { allowedPaths: paths, protectedPaths: [],
    allowedEffects: ['read', 'candidate-write', 'verify', 'execute-offline', 'request-benchmark'], execution: authority }, limits: { requests: 80, generations: 1 }, nesting: { maxDepth: 3 } } };
}
async function fixture(t, { structure = 'S0', model, dockerMode, faults = {}, used = 3 } = {}) {
  const root = await localRoot(t), owner = {}, operationId = 'fixture-op';
  const table = compileScienceCodeToolsShardTableV2({ ...protocol, tableId: 'code-review', approvalId: 'fixture', profiles: [profile], tasks: [task],
    structures: [structure], repetitions: 1, seed: 9, perRunRequestCeiling: 80, orchestrationReserve: 16 });
  assert.ok(table.ok);
  const plan = compileScienceCodeToolsShardPlanV2(table, 1, [packet, schema], budget);
  assert.ok(plan.ok);
  const requestPlan = { ...protocol, ...rest, profile, task, structure, approvalId: plan.approvalId, shard: plan.shard, host };
  const paths = [execution.planPath, execution.runnerPath, execution.offlineTestPath, packet.path, schema.path, host.manifestPath, `${host.candidateRoot}/${candidate.path}`];
  const doc = goal({ ...execution, requestPlan }, paths), definition = parseGoalWorkflowSpec(doc), definitionHash = goalHash(definition);
  const declared = definition.goal.authority.execution.requestPlan;
  assert.deepEqual(sealWorkflowGoalCodeToolsPlan(declared, [packet, schema], { cap: 80, used: 3, generationsUsed: 0 }), plan);
  assert.equal(sealWorkflowGoalCodeToolsPlan(declared, [packet, schema]).code, 'budget-unknown');
  const native = { schema: 'goal-campaign-native-plan-v1', campaign: { schema: 'goal-campaign-plan-v1', inputPaths: paths, profiles: [profile],
    cells: [{ id: 'trial', task: task.id, taskKind: 'code', structure, repeats: 1, requestsPerTrial: plan.totals.maxModelTurns,
      tokensPerTrial: plan.totals.maxModelTurns * (limits.maxContextTokens + limits.maxOutputTokens), toolsPerTrial: 30, secondsPerTrial: 3500,
      agents: plan.frames.map(f => ({ id: f.role, role: f.role, after: f.handoffsFrom, profileId: profile.id,
        requests: f.maxModelTurns, tools: f.toolSlots, tokens: f.maxModelTurns * (limits.maxContextTokens + limits.maxOutputTokens), seconds: 3500 })) }],
    protocol: { seed: 'fixture', trialOrder: ['trial-r1'], trialsPerJob: 1, concurrency: 1, scorerPath: execution.offlineTestPath,
      primaryScore: 'none', secondaryScore: 'none', formatFailure: 'format-failure', infrastructureFailure: 'infra', dataDisclosure: 'synthetic',
      tokenAccounting: 'input-output-cache', unknown: 'stop-without-retry', replay: 'forbidden' } },
    sdkOptions: [{ profileId: profile.id, maxTokens: limits.maxOutputTokens, temperature: { kind: 'omitted' } }] };
  const nativeSource = source(execution.planPath, JSON.stringify(native)), manifestSource = source(host.manifestPath, JSON.stringify(manifest));
  const oracle = source(execution.offlineTestPath, '# synthetic oracle\n');
  const files = [packet, schema, nativeSource, manifestSource, oracle, source(execution.runnerPath, '# not executed\n'),
    { ...candidate, path: `${host.candidateRoot}/${candidate.path}` }];
  const def = source('definition.json', JSON.stringify(doc));
  for (const f of [...files, def]) {
    const path = join(root, f.path); await mkdir(dirname(path), { recursive: true }); await writeFile(path, f.bytes);
  }
  const pin = ({ path, sha256 }) => ({ path, sha256 });
  const raw = { schema: 'science-shard-plan-v2', table, tableSha256: table.tableSha256, shards: [{ ...table.shards[0], planSha256: plan.planSha256,
    goalDefinition: pin(def), nativePlan: pin(nativeSource), oracleTest: pin(oracle), nativeRunner: pin(files.find(f => f.path === execution.runnerPath)), packet: pin(packet), answerSchema: pin(schema), candidateManifest: pin(manifestSource) }] };
  const planPath = join(root, 'plan.json'); await writeFile(planPath, JSON.stringify(raw));
  const reviewed = await readGoalCampaignPlan(planPath), { bindingSha256 } = goalCampaignBinding(reviewed, terms);
  const profileHash = offlineCodeToolsProfileHash(plan, host), candidateHash = 'b'.repeat(64);
  const capture = await captureGoalExecutionInputs({ root: join(root, 'capture'), owner, ownerId: 'fixture', epoch: 0, operationId,
    expectedCandidateHash: candidateHash, profileHash, writePaths: paths, readPaths: [], files: files.map(({ path, bytes }) => ({ path, bytes, mode: 0o644 })),
    assertSourceCurrent: () => {}, maxBytes: 10000, requestPlan: plan, codeToolsHost: { definitionHash, imageId: CODE_TOOLS_IMAGE_ID, spec: host } });
  const { snapshotHash } = goalExecutionCapturedSnapshot(capture), planHash = goalExecutionDockerInputs(capture).commitment.codeToolsPlan.hash;
  const release = { operationId, snapshotHash, planHash };
  const custody = { attemptPath: join(root, 'attempt'), attemptId: 'fixture-attempt', generation: 0, policySha256: sha('fixture retention'),
    expiresAtMs: Date.now() + 600_000 };
  const scope = bindOfflineCodeToolsEvidenceScope(plan, { runId: 'fixture', attemptId: custody.attemptId, generation: custody.generation,
    operationId, captureSha256: snapshotHash, consentSha256: bindingSha256, profileSha256: profileHash, imageSha256: CODE_TOOLS_IMAGE_ID.slice(7),
    toolSchemaSha256: host.toolSha256, retention: { schema: 'goal-paid-tools-v1', maxStoreBytes: host.retention.maxBytes,
      policySha256: custody.policySha256, expiresAtMs: custody.expiresAtMs } });
  const evidencePath = join(custody.attemptPath, 'evidence'), rootPath = join(custody.attemptPath, 'root');
  const turns = [], rootBudget = createGoalRequestBudget(80);
  for (let i = 0; i < used; i++) rootBudget.reservePaidLaneFrame();
  const entries = (dir, match) => existsSync(dir) ? readdirSync(dir).filter(n => match.test(n)).sort()
    .map(n => JSON.parse(readFileSync(join(dir, n), 'utf8'))) : [];
  const events = () => entries(evidencePath, /^event-/).map(e => e.event);
  const holds = () => entries(rootPath, /^hold-/);
  const block = (name = '.pending') => writeFileSync(join(evidencePath, name), '{}', { flag: 'wx', mode: 0o600 });
  const docker = fakeDocker(dockerMode, () => {
    assert.equal(events().at(-1).kind, 'tool-intent');
    if (faults.disk === 'tool-end') block();
  }, () => {
    if (faults.disk === 'role-cleanup') block();
    if (faults.disk === 'seal') block('foreign');
  });
  const binding = createOfflineCodeToolsBinding({ planSha256: plan.planSha256, profile, spec: host }, async request => {
    const context = JSON.parse(request.wire);
    assert.equal(request.contextSha256, sha(request.wire));
    const last = events().at(-1);
    assert.equal(last.kind, 'model-intent'); assert.equal(last.requestId, request.id);
    assert.equal(last.context.sha256, request.contextSha256);
    assert.ok(holds().some(hold => hold.requestId === request.id));
    if (faults.disk === 'model-end') block();
    assert.equal(context.reasoning, 'off');
    turns.push(context);
    return model ? model(request, context) : sealReply(request, answer('{"ok":true}'));
  });
  const stateRoot = join(root, 'docker'); await mkdir(stateRoot, { mode: 0o700 });
  const input = { capture, release, owner, binding, rootBudget, custody, definition: definition.goal.authority.execution, profileHash, viewedUsed: used,
    signal: new AbortController().signal, deadline: performance.now() + 120_000, mayStart() {
      if (!existsSync(join(evidencePath, 'header.json'))) return;
      const last = events().at(-1);
      if (faults.disk === 'model-intent' && !last || faults.disk === 'tool-intent' && last?.kind === 'model-end') block();
    }, consent: { planPath, terms, bindingSha256 }, disclose: () => true,
    docker: { dockerPath: '/fake/docker', endpoint: 'unix:///fake/docker.sock', stateRoot, spawn: docker.spawn } };
  return { root, raw, planPath, reviewed, definition, plan, input, events, rootBudget, holds, turns, docker, scope, rootPath, evidencePath,
    pointer: () => readOfflineCodeToolsPointer(custody.attemptPath, scope),
    verified: () => verifyGoalPaidToolEvidence(evidencePath, scope),
    run: (override = {}) => runWorkflowGoalCodeToolsOffline({ ...input, ...override }) };
}

test('v2 table/consent/capture/release dispatch; two tools, isolated handoff, settlement and durable event order', async t => {
  const f = await fixture(t, { structure: 'CP', model: (r, context) => {
    if (r.frame === 0 && r.turn < 2) {
      if (r.turn) {
        assert.equal(context.messages.at(-2).stopReason, 'toolUse'); assert.equal(context.messages.at(-1).toolCallId, 'ct0');
        assert.equal(JSON.parse(context.messages.at(-1).content[0].text).stdout, '5\n');
      }
      return sealReply(r, use(tool(`ct${r.turn}`, 'printf 5')));
    }
    if (r.frame === 0) return sealReply(r, answer('producer notes {{HANDOFF:producer}}'));
    assert.equal(context.messages.length, 1);
    assert.match(context.messages[0].content, /Answer from producer:\nproducer notes \{\{HANDOFF:producer\}\}/);
    assert.match(context.messages[0].content, /"data":"\{\{HANDOFF:producer\}\}"/);
    return sealReply(r, answer('{"ok":true}'));
  } });
  const summary = formatGoalCampaignConsent(f.reviewed, terms, 120);
  assert.match(summary, /2 role frames, at most 32 model turns and 30 tool slots/);
  assert.match(summary, /run-private evidence, 7 days/);
  assert.match(summary, /paid execution is disabled/);
  assert.match(formatGoalExecutionConsent({ definition: f.definition }), /producer 15\/16, challenger 15\/16/);
  assert.equal(f.reviewed.shards[0].paidFrames, undefined);
  assert.equal(f.reviewed.codeTools.kind, 'code-tools-v1');
  await assert.rejects(createGoalCampaign(f.root, f.reviewed, terms, 0), /disabled/);
  await assert.rejects(runReleasedWorkflowGoalCodeTools(f.plan), /NO_QUALIFIED_INSTALLED_BINDING/);
  const captured = goalExecutionDockerInputs(f.input.capture).commitment;
  assert.equal(captured.requestPlan, undefined);
  assert.equal(captured.codeToolsPlan.roleFrames, 2); assert.equal(captured.codeToolsPlan.maxModelTurns, 32);
  const result = await f.run();
  assert.deepEqual([result.status, result.requests, result.settled, result.toolSlots, result.knownMicros, result.heldMicros], ['known', 4, 4, 2, 132, 0]);
  assert.equal(result.final.sha256, sha('{"ok":true}'));
  assert.equal(f.docker.calls.filter(([v]) => v === 'create').length, 1);
  assert.equal(f.docker.containers.size, 0);
  assert.equal(await f.rootBudget.settledRequestCount(), 7);
  const pointer = f.pointer(), codec = offlineCodeToolsCodec(f.plan);
  assert.equal(pointer.receipts.length, 4);
  assert.deepEqual(f.events().filter(e => e.kind === 'model-end').map(e => e.receipt), pointer.receipts.map(r => r.receipt));
  assert.ok(f.events().find(e => e.kind === 'role-cleanup' && e.disposition === 'confirmed'));
  const collected = collectGoalCodeToolsAnswer(pointer, codec);
  assert.deepEqual([collected.status, collected.text, collected.modelTurns, collected.toolSlots], ['collected', '{"ok":true}', 4, 2]);
  const first = join(f.rootPath, 'receipt-1.json');
  const forged = JSON.parse(readFileSync(first, 'utf8')); forged.usage.input++;
  const { goalJson } = await import('../../.tmp/unit/goal-json.js');
  writeFileSync(first, goalJson(forged));
  assert.equal(collectGoalCodeToolsAnswer(f.pointer(), codec).status, 'evidence-mismatch');
  await assert.rejects(f.run(), /NO_REPLAY/);
});

test('B30 refuses the 31st tool, removes tools for the final request and never opens a replacement role', async t => {
  const f = await fixture(t, { model: (r, c) => {
    if (r.turn === 30) { assert.equal(c.toolChoice, 'none'); assert.ok(!Object.hasOwn(c, 'tools')); }
    else { assert.equal(c.tools[0].name, 'sandbox_exec'); assert.equal(c.toolChoice, 'auto'); }
    return sealReply(r, use(tool(`ct${r.turn}`, 'printf 5')));
  } });
  const out = await f.run();
  assert.deepEqual([out.status, out.cause, out.requests, out.settled, out.toolSlots, out.final], ['format-failure', 'tools-disabled', 31, 31, 30, null]);
  assert.equal(f.docker.calls.filter(([v]) => v === 'exec').length, 30);
  assert.equal(f.docker.containers.size, 0);
});

for (const [mode, status, resultName] of [['ok', 'known', 'exit'], ['timeout', 'known', 'timeout-or-kill'], ['overflow', 'known', 'exit'],
  ['failed', 'infrastructure-failure', null], ['sticky', 'local-uncertain', 'exit']]) {
  test(`broker ${mode}: settled usage remains known, command result is bounded and cleanup required`, async t => {
    const f = await fixture(t, { dockerMode: mode, model: (r, context) => {
      if (!r.turn) return sealReply(r, use(tool('tool-1', mode === 'ok' ? 'exit 7' : 'printf 5')));
      const reply = context.messages.at(-1);
      assert.ok(Buffer.byteLength(JSON.stringify(reply)) + 1 <= limits.maxToolResultBytes);
      const payload = JSON.parse(reply.content[0].text);
      assert.equal(payload.outcome, resultName);
      if (mode === 'timeout') assert.equal(context.toolChoice, 'none');
      if (mode === 'overflow') assert.equal(payload.truncated, true);
      if (mode === 'ok') assert.equal(payload.exitCode, 7);
      return sealReply(r, answer('done'));
    } });
    const out = await f.run();
    assert.equal(out.status, status); assert.equal(out.toolSlots, 1);
    assert.equal(out.unknown, 0); assert.equal(out.heldMicros, 0); assert.equal(out.knownMicros, 33 * out.settled);
    assert.equal(out.settled, mode === 'failed' ? 1 : 2);
    const journal = f.verified(); assert.equal(journal.kind, 'sealed');
    if (mode === 'timeout') assert.deepEqual(journal.events.map(e => e.kind), ['model-intent', 'model-end', 'tool-intent', 'tool-end', 'role-cleanup', 'model-intent', 'model-end']);
    if (mode === 'overflow') assert.deepEqual([journal.events[3].stdout.prefix.bytes, journal.events[3].stdout.truncated, journal.events[3].stdout.complete], [20_480, true, false]);
    if (status === 'known') assert.equal(collectGoalCodeToolsAnswer(f.pointer(), offlineCodeToolsCodec(f.plan)).status, 'collected');
    assert.equal(out.cleanupUnconfirmed, mode === 'sticky');
    if (mode !== 'sticky') assert.equal(f.docker.containers.size, 0);
    else {
      const next = await fixture(t);
      await assert.rejects(next.run({ docker: { ...next.input.docker, spawn: f.docker.spawn } }), /DOCKER_FENCED/);
      assert.equal(next.turns.length, 0);
    }
  });
}

test('UNKNOWN is held in Root and never retried; transport, ACK and usage failures stop before any tool', async t => {
  for (const fault of ['throw', 'usage', 'ack']) {
    const f = await fixture(t, { model: r => {
      if (fault === 'throw') throw new Error('synthetic lost reply');
      return sealReply(fault === 'ack' ? { ...r, id: 'invalid' } : r, use(tool('ct', 'printf 5')), fault === 'usage' ? { input: 2 } : usage);
    } });
    const out = await f.run();
    assert.deepEqual([out.status, out.requests, out.settled, out.unknown, out.toolSlots], ['unknown', 1, 0, 1, 0]);
    assert.equal(out.heldMicros, f.holds()[0].boundMicros);
    assert.equal(f.events().at(-1).disposition, 'unknown');
    assert.equal(f.verified().seal.outcome.kind, 'unknown');
    assert.equal(await f.rootBudget.settledRequestCount(), null);
    assert.equal(f.docker.calls.filter(([v]) => v === 'create').length, 0);
  }
});

test('known format/refusal outcomes, capped output and batch denial', async t => {
  for (const [message, want, cause] of [[answer('😃'.repeat(520)), 'format-failure', 'role-output-limit'],
    [answer(' '), 'format-failure', 'known-no-text'], [{ ...answer('none'), stopReason: 'length' }, 'format-failure', 'length'],
    [{ role: 'assistant', stopReason: 'refusal', content: [] }, 'provider-refusal', 'provider-refusal'],
    [use(tool('one', 'printf 5'), tool('two', 'printf 5')), 'format-failure', 'tool-batch']]) {
    const f = await fixture(t, { model: r => sealReply(r, message) });
    const out = await f.run();
    assert.deepEqual([out.status, out.cause, out.settled, out.knownMicros, out.unknown, out.toolSlots], [want, cause, 1, 33, 0, 0]);
    assert.equal(f.docker.calls.some(([v]) => v === 'create'), false);
  }
});

test('output-cap preserves exact settled usage and a bounded response prefix', async t => {
  const f = await fixture(t, { model: r => sealReply(r, answer('a'.repeat(3000)), { ...usage, output: 129 }) });
  const out = await f.run(), checked = f.verified(), end = checked.events[1];
  assert.deepEqual([out.status, out.settled, out.unknown, checked.seal.outcome.cause], ['format-failure', 1, 0, 'output-cap']);
  assert.equal(end.usage.output, 129);
  assert.equal(JSON.parse(readFileSync(join(f.rootPath, 'receipt-1.json'), 'utf8')).usage.output, 129);
  assert.deepEqual([end.output.response.prefix.bytes, end.output.response.truncated, end.output.response.complete], [2048, true, false]);
});

test('post-reservation stop records not-dispatched; quarantined bytes do not enter evidence', async t => {
  const first = await fixture(t), controller = new AbortController();
  const stopped = await first.run({ signal: controller.signal, mayStart() { if (first.holds().length) controller.abort(); } });
  assert.deepEqual([stopped.requests, stopped.unknown, stopped.heldMicros, first.turns.length], [1, 0, 0, 0]);
  assert.equal(await first.rootBudget.settledRequestCount(), 4);
  assert.equal(first.verified().seal.outcome.kind, 'not-dispatched');
  const second = await fixture(t);
  const isolated = await second.run({ disclose: kind => kind !== 'response' });
  assert.deepEqual([isolated.status, isolated.settled, isolated.unknown], ['local-uncertain', 1, 0]);
  const checked = second.verified();
  assert.equal(checked.seal.outcome.cause, 'quarantined');
  assert.equal(checked.events[1].output.response, null);
});

for (const [disk, eventCount, pendingEffect, turns, execs] of [
  ['model-intent', 0, null, 0, 0], ['model-end', 1, 'model-terminal', 1, 0], ['tool-intent', 2, null, 1, 0],
  ['tool-end', 3, 'tool-terminal', 1, 1], ['role-cleanup', 6, 'role-cleanup', 2, 1], ['seal', 7, null, 2, 1],
]) test(`durable runner: interrupted ${disk} cannot authorize another effect or score`, async t => {
  const f = await fixture(t, { faults: { disk }, model: r => sealReply(r, r.turn ? answer('done') : use(tool('one', 'printf 5'))) });
  const out = await f.run();
  assert.deepEqual([out.status, out.settled, out.unknown, f.turns.length], ['local-uncertain', turns, 0, turns]);
  assert.equal(f.docker.calls.filter(([v]) => v === 'exec').length, execs);
  assert.equal(f.docker.containers.size, 0);
  if (disk === 'seal') await rm(join(f.evidencePath, 'foreign'));
  const checked = f.verified();
  assert.deepEqual([checked.kind, checked.eventCount, checked.pendingEffect], ['pending', eventCount, pendingEffect]);
  assert.equal(f.pointer(), null);
  assert.equal(await f.rootBudget.settledRequestCount(), 3 + turns);
  await assert.rejects(f.run(), /NO_REPLAY/);
});

test('drifted release/consent, unsupported binding and insufficient Root headroom cause no model/Docker effects', async t => {
  for (const change of ['release', 'consent', 'port', 'budget', 'table']) {
    const f = await fixture(t, { used: change === 'budget' ? 34 : 3 });
    const overrides = change === 'release' ? { release: { ...f.input.release, planHash: '0'.repeat(64) } }
      : change === 'consent' ? { consent: { ...f.input.consent, bindingSha256: '0'.repeat(64) } }
      : change === 'port' ? { binding: { ...f.input.binding } } : {};
    if (change === 'table') {
      f.raw.shards[0].paidFrames = 1;
      await writeFile(f.planPath, JSON.stringify(f.raw));
    }
    await assert.rejects(f.run(overrides), /(?:GOAL_CODE_TOOLS_|code-tools shard fields)/);
    assert.equal(f.docker.calls.length, 0); assert.equal(f.turns.length, 0); assert.equal(f.holds().length, 0);
  }
});

test('denied args consume a slot with a fixed result; pre-send cancel leaves no Root reservation', async t => {
  const f = await fixture(t, { model: (r, ctx) => {
    if (!r.turn) return sealReply(r, use({ ...tool('invalid', 'unused'), arguments: { command: 'ignored', extra: 'not echoed' } }));
    assert.deepEqual(ctx.messages.at(-2).content[0].arguments, {});
    assert.deepEqual(JSON.parse(ctx.messages.at(-1).content[0].text), { outcome: 'tool-denied' });
    return sealReply(r, answer('done'));
  } });
  const denied = await f.run();
  assert.deepEqual([denied.status, denied.toolSlots, denied.settled], ['known', 1, 2]);
  assert.equal(f.docker.calls.some(([v]) => v === 'create'), false);
  const stopped = await fixture(t), controller = new AbortController();
  const out = await stopped.run({ signal: controller.signal, mayStart() {
    if (stopped.events().at(-1)?.kind === 'model-intent') controller.abort();
  } });
  assert.deepEqual([out.status, out.requests, out.settled, out.unknown], ['stopped', 0, 0, 0]);
  assert.equal(stopped.events().at(-1).disposition, 'not-dispatched');
  assert.equal(stopped.verified().seal.outcome.kind, 'not-dispatched');
  assert.equal(stopped.holds().length, 0); assert.equal(stopped.turns.length, 0);
});

test('v1 research capture bytes, snapshot and Goal/campaign consent golden', async t => {
  const root = await localRoot(t), v1 = { mode: 'scientific', approvalId: 'legacy-test', seed: 1, maxPromptBytes: 4096,
    repetitions: 1, structures: ['S0'], profiles: [profile], tasks: [{ id: task.id, kind: 'code-packet', packetPath: packet.path }],
    sources: [{ path: packet.path, sha256: packet.sha256 }], ...rest };
  const plan = compileScienceRequestPlanV1({ ...v1, sources: [packet], budget });
  assert.ok(plan.ok);
  const cap = await captureGoalExecutionInputs({ root: join(root, 'legacy'), owner: {}, ownerId: 'legacy', epoch: 0, operationId: 'legacy-op',
    expectedCandidateHash: 'b'.repeat(64), profileHash: 'c'.repeat(64), writePaths: [packet.path], readPaths: [], files: [{ path: packet.path, bytes: packet.bytes, mode: 0o644 }],
    maxBytes: 1024, assertSourceCurrent() {}, requestPlan: plan });
  const table = compileScienceShardTableV1({ tableId: 'legacy', profiles: [profile], taskIds: [task.id], structures: ['S0'], repetitions: 1,
    seed: 7, perRunRequestCeiling: 80, orchestrationReserve: 16, runUnit: 'trial' });
  assert.ok(table.ok);
  const ref = source('legacy-def.json', '{}'); await writeFile(join(root, ref.path), ref.bytes);
  const p = { path: ref.path, sha256: ref.sha256 }, [s] = table.shards, shard = { ...s, profile, paidFrames: 1, planSha256: plan.planSha256,
    goalDefinition: p, nativePlan: p, oracleTest: p };
  const path = join(root, 'legacy-campaign.json');
  await writeFile(path, JSON.stringify({ schema: 'science-shard-plan-v1', table, tableSha256: table.tableSha256, shards: [shard] }));
  const legacy = await readGoalCampaignPlan(path);
  const doc = goal({ ...execution, requestPlan: v1 }, [execution.planPath, execution.runnerPath, execution.offlineTestPath, packet.path]);
  assert.deepEqual([digest(goalExecutionDockerInputs(cap).commitment), goalExecutionCapturedSnapshot(cap).snapshotHash,
    sha(formatGoalExecutionConsent({ definition: doc })), goalCampaignBinding(legacy, terms).bindingSha256,
    sha(formatGoalCampaignConsent(legacy, terms))], [
    '8c89deabfa18b9592aff27acdf700ac73a1bdb8b3b95c5f6f9154e5a8921551c',
    '1d03c49399a9cd462336711ea2096d5c7142b529b29bd1d9404269707bbdc7d2',
    'ca1101440e5290eac82cca476e1a74bf5a909ff2284ced89768b29cf1e400c97',
    '6b784ce847bedd37d027bc9fd3d432b1f0161861df2ebd7ef3cb9e90305f4b92',
    // The parallel branch adds the single-run pause/resume and cancel terms to this v1 screen.
    '4d5f9a95444a3478a6cebdb56a419350e577e0fa1de359c265ac98211856d64c',
  ]);
});
