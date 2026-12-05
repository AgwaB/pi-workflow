import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { goalHash } from '../../.tmp/unit/goal-json.js';
import { captureGoalExecutionInputs } from '../../.tmp/unit/goal-execution-capture.js';
import { CODE_TOOLS_ANTHROPIC_BINDING, CODE_TOOLS_HELPER_SHA256, CODE_TOOLS_IMAGE_ID, CODE_TOOLS_OFFLINE_BINDING, CODE_TOOLS_QUALIFIED_ANTHROPIC,
  CODE_TOOLS_TOOL_SHA256, codeToolsProvenanceQualified, isCodeToolsLiveSpec, parseGoalCodeToolsHostSpec,
  verifyCodeToolsQualificationDocument } from '../../.tmp/unit/goal-execution-code-tools-contract.js';
import { codeToolsInputManifestSha256 } from '../../.tmp/unit/goal-execution-code-tools-docker.js';
import { liveCodeToolsCodec, liveSerialize } from '../../.tmp/unit/goal-execution-code-tools-codec.js';
import { CODE_TOOLS_LIVE_ENVELOPE, assertCodeToolsLaneProfileQualified, assertCodeToolsObservationQualified, bindLiveCodeToolsEvidenceScope,
  codeToolsLiveDisclosure, codeToolsLivePayload, readCodeToolsLiveCustody, runWorkflowGoalCodeToolsLive } from '../../.tmp/unit/goal-execution-code-tools-live.js';
import { readOfflineCodeToolsPointer } from '../../.tmp/unit/goal-execution-code-tools-settlement.js';
import { collectGoalCodeToolsAnswer } from '../../.tmp/unit/goal-code-tools-scoring.js';
import { createGoalRequestBudget } from '../../.tmp/unit/workflow-goal-workspace-tools.js';
import { compileScienceCodeToolsShardPlanV2, compileScienceCodeToolsShardTableV2 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { GoalCampaignDetachedError, requestGoalCampaignCancel, requestGoalCampaignCancelWithReport, assertGoalCampaignCodeToolsApproval, createGoalCampaign, formatGoalCampaignConsent, goalCampaignBindingNow, goalCampaignCodeToolsQualified,
  goalCampaignCodeToolsSettlement, goalCampaignRunConfirm, goalCampaignShardRequest, goalCampaignTableJournal, openGoalCampaign, readGoalCampaignPlan, stepGoalCampaign } from '../../.tmp/unit/goal-campaign.js';
import { observeGoalWorkspaceReferences } from '../../.tmp/unit/goal-workspace-host.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { formatGoalExecutionConsent } from '../../.tmp/unit/goal-consent-summary.js';
import { assertCodeToolsCampaignAuthority, codeToolsApprovalRecord } from '../../.tmp/unit/goal-code-tools-campaign-authority.js';

const sha = b => createHash('sha256').update(b).digest('hex');
const source = (path, text) => ({ path, bytes: Buffer.from(text), sha256: sha(text) });
const QDOC = fileURLToPath(new URL('../../docs/qualification/QUALIFICATION-20261202.json', import.meta.url));
import { CODE_TOOLS_07H_ROOT } from '../../tools/release/code-tools-07h-fixtures.mjs';
const REF = join(CODE_TOOLS_07H_ROOT, 'runtime/inputs/packet-B30.json');
const profile = { id: 'sonnet55-high', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'high' };
const limits = { maxContextBytes: 131_072, maxContextTokens: 131_072, maxInitialContextBytes: 8192, maxHandoffBytesPerEdge: 512,
  maxAssistantToolBytes: 2048, maxToolResultBytes: 1024, framingReserveBytes: 2048, maxOutputTokens: 4096, maxRoleOutputBytes: 4096 };
const liveHost = { binding: CODE_TOOLS_ANTHROPIC_BINDING, qualification: { ...CODE_TOOLS_QUALIFIED_ANTHROPIC }, helperSha256: CODE_TOOLS_HELPER_SHA256,
  toolSha256: CODE_TOOLS_TOOL_SHA256, manifestPath: 'public/manifest.json', candidateRoot: 'public/candidate',
  retention: { scope: 'run-private', retainDays: 7, maxBytes: 8_000_000 }, price: { inputNanoUsd: 4000, outputNanoUsd: 10000, goalWorkWorstMicros: 10_000 } };
const provenance = { name: '@cortexkit/pi-anthropic-auth', version: '2.6.0', identityHash: CODE_TOOLS_QUALIFIED_ANTHROPIC.identityHash,
  providerId: 'anthropic', api: 'cortexkit-anthropic-messages' };

test('qualification document, host spec and provenance gates admit only the one qualified binding', () => {
  assert.deepEqual(verifyCodeToolsQualificationDocument(readFileSync(QDOC)), CODE_TOOLS_QUALIFIED_ANTHROPIC);
  const doc = JSON.parse(readFileSync(QDOC, 'utf8'));
  doc.turns[0].wire.provenance.identityHash = '0'.repeat(64);
  assert.throws(() => verifyCodeToolsQualificationDocument(Buffer.from(JSON.stringify(doc))), /QUALIFICATION_DOCUMENT/);
  assert.equal(parseGoalCodeToolsHostSpec(liveHost).binding, CODE_TOOLS_ANTHROPIC_BINDING);
  assert.equal(isCodeToolsLiveSpec(parseGoalCodeToolsHostSpec(liveHost)), true);
  for (const [key, value] of [['identityHash', '1'.repeat(64)], ['version', '2.6.1'], ['model', 'claude-opus-5-5'], ['sha256', '2'.repeat(64)],
    ['name', '@other/auth'], ['api', 'anthropic-messages'], ['providerId', 'openai']])
    assert.throws(() => parseGoalCodeToolsHostSpec({ ...liveHost, qualification: { ...liveHost.qualification, [key]: value } }), /HOST_SPEC/, key);
  assert.throws(() => parseGoalCodeToolsHostSpec({ ...liveHost, qualification: undefined }), /HOST_SPEC/);
  const { qualification: _q, ...offline } = { ...liveHost, binding: CODE_TOOLS_OFFLINE_BINDING };
  assert.equal(isCodeToolsLiveSpec(parseGoalCodeToolsHostSpec(offline)), false);
  assert.throws(() => parseGoalCodeToolsHostSpec({ ...offline, qualification: liveHost.qualification }), /HOST_SPEC/);
  assert.equal(codeToolsProvenanceQualified(provenance, 'claude-sonnet-5-5'), true);
  assert.equal(codeToolsProvenanceQualified({ ...provenance, identityHash: 'f'.repeat(64) }, 'claude-sonnet-5-5'), false);
  // Opus/Haiku 5.5 became qualified when their reviewed documents were pinned (078b362); a model outside the allowlist never is.
  assert.equal(codeToolsProvenanceQualified(provenance, 'claude-haiku-5-5'), true);
  assert.equal(codeToolsProvenanceQualified(provenance, 'claude-haiku-4-5'), false);
  const decl = { host: liveHost, profile, limits };
  const observation = { provenance, dto: { model: { id: 'claude-sonnet-5-5', provider: 'anthropic' }, options: { reasoning: 'high', maxTokens: 4096 } } };
  assertCodeToolsObservationQualified(observation, decl);
  for (const change of [o => { o.provenance.version = '2.7.0'; }, o => { o.provenance.identityHash = 'e'.repeat(64); },
    o => { o.dto.model.id = 'claude-opus-5-5'; }, o => { o.dto.options.reasoning = 'low'; }, o => { o.dto.options.maxTokens = 256; }]) {
    const copy = structuredClone(observation); change(copy);
    assert.throws(() => assertCodeToolsObservationQualified(copy, decl), /QUALIFICATION_MISMATCH/);
  }
  assert.throws(() => assertCodeToolsObservationQualified(observation, { ...decl, host: offline }), /QUALIFICATION_MISMATCH/);
  const lane = { schema: 'goal-paid-extension-lane-profile-v1', bindings: [{ model: { provider: 'anthropic', id: 'claude-sonnet-5-5' }, options: { reasoning: 'high', maxTokens: 4096 } }] };
  assertCodeToolsLaneProfileQualified(lane, { profile, limits });
  assert.throws(() => assertCodeToolsLaneProfileQualified({ ...lane, bindings: [...lane.bindings, lane.bindings[0]] }, { profile, limits }), /BINDING_MISMATCH/);
  assert.throws(() => assertCodeToolsLaneProfileQualified({ ...lane, schema: 'goal-native-sdk-profile-v3' }, { profile, limits }), /BINDING_MISMATCH/);
});

test('tools-off context: the final notice mirrors the 07h-claude-v1 budget-exhausted message (pilot empty-text regression)', () => {
  const plan = { profile: { model: 'm', effort: 'high' }, limits: { maxOutputTokens: 10 }, frames: [{ toolSlots: 2 }] };
  const result = n => ({ role: 'toolResult', toolCallId: `t${n}`, toolName: 'sandbox_exec', timestamp: 2 * n + 1, isError: false, content: [] });
  const messages = [{ role: 'user', content: 'p', timestamp: 1 }, { role: 'assistant', timestamp: 2 }, result(1), { role: 'assistant', timestamp: 4 }, result(2)];
  assert.deepEqual(JSON.parse(liveSerialize(plan, messages, false)).messages.at(-1), { role: 'user', timestamp: 6,
    content: 'Command budget exhausted (2 commands for this actor). No further commands will run; write your final answer now.' });
  assert.equal(JSON.parse(liveSerialize(plan, messages, true)).messages.length, 5);
  assert.match(JSON.parse(liveSerialize(plan, messages.slice(0, 3), false)).messages.at(-1).content, /^The sandbox is closed after 1 commands\./);
  assert.equal(JSON.parse(liveSerialize(plan, messages.slice(0, 1), false)).messages.length, 1);
});

test('payload hook: exact model/effort/max_tokens, paired tool ids and the single sandbox_exec surface', () => {
  const plan = { profile, limits };
  const body = (extra = {}) => ({ model: 'claude-sonnet-5-5', max_tokens: 4096, stream: true, system: [], thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: 'high' }, messages: [{ role: 'user', content: 'x' }],
    tools: [{ name: 'sandbox_exec', description: 'Run a shell command inside your isolated role sandbox.', input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] }, cache_control: { type: 'ephemeral' } }], ...extra });
  const refined = codeToolsLivePayload(body(), plan, true);
  assert.deepEqual(refined.tool_choice, { type: 'auto', disable_parallel_tool_use: true });
  assert.equal(refined.tools[0].input_schema.additionalProperties, false);
  const { tools: _t, ...noTools } = body();
  assert.equal(codeToolsLivePayload(noTools, plan, false), noTools);
  for (const bad of [body({ max_tokens: 4097 }), body({ output_config: { effort: 'low' } }), body({ model: 'claude-opus-5-5' }), body({ tool_choice: { type: 'any' } }),
    body({ messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'sandbox_exec', input: {} }] }] })])
    assert.throws(() => codeToolsLivePayload(bad, plan, true), /CODE_TOOLS/);
  assert.throws(() => codeToolsLivePayload(body(), plan, false), /TOOL_SURFACE/);
  assert.equal(codeToolsLiveDisclosure('context', Buffer.from('ordinary tornado source')), true);
  assert.equal(codeToolsLiveDisclosure('tool-output', Buffer.from('-----BEGIN RSA PRIVATE KEY-----')), false);
  assert.equal(codeToolsLiveDisclosure('response', Buffer.from('sk-ant-api03-abcdefghijkl')), false);
});

function fakeDocker({ stdout = '5\n', stderr = '' } = {}) {
  const calls = [], containers = new Map();
  let n = 0;
  function spawn(_file, argv) {
    const args = argv.slice(4), [verb] = args;
    calls.push(args);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    let closed = false;
    const done = (code, out = '', err = '') => { if (closed) return; closed = true; child.stdout.write(out); child.stderr.write(err); child.emit('close', code); };
    child.kill = () => { done(null); return true; };
    queueMicrotask(() => {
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
        case 'exec': { const [, start, end] = args.slice(-3); return done(0, stdout, `${start}\n${stderr}${end}:0\n`); }
        case 'ps': { const key = args.at(-1);
          return done(0, [...containers.values()].filter(c => key === `id=${c.id}` || key === `label=io.pi.pwf.nonce=${c.nonce}`).map(c => `${c.id}\n`).join('')); }
        case 'rm': containers.delete(args[2]); return done(0);
        default: return done(1);
      }
    });
    return child;
  }
  return { calls, containers, spawn };
}

// Simplified pinned-converter body for the payload hook (the qualified converter's surface: tools without
// additionalProperties, no tool_choice; thinking adaptive/summarized; effort in output_config).
function anthropicBody(context) {
  const messages = context.messages.map(m => m.role === 'user' ? { role: 'user', content: m.content }
    : m.role === 'assistant' ? { role: 'assistant', content: m.content.map(b => b.type === 'toolCall' ? { type: 'tool_use', id: b.id, name: b.name, input: b.arguments }
      : b.type === 'thinking' ? { type: 'thinking', thinking: b.thinking, signature: b.thinkingSignature } : { type: 'text', text: b.text }) }
    : { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content[0].text, is_error: m.isError }] });
  return { model: 'claude-sonnet-5-5', messages, system: [{ type: 'text', text: context.systemPrompt }],
    ...(context.tools ? { tools: context.tools.map(t => ({ name: t.name, description: t.description,
      input_schema: { type: 'object', properties: t.parameters.properties, required: t.parameters.required }, cache_control: { type: 'ephemeral' } })) } : {}),
    max_tokens: limits.maxOutputTokens, thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'high' }, stream: true };
}
const usage = { input: 100, output: 20, cacheRead: 5, cacheWrite: 7, tokens: 127 };
const assistant = (stopReason, content) => ({ role: 'assistant', api: 'cortexkit-anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-5-5',
  content, usage: { ...usage, totalTokens: 132, cost: { total: 0 } }, stopReason, timestamp: 123 });
function fakeLane(script, { driftBody, bodiesPerCall = 1, model = profile.model, bodyDrift, usageFor } = {}) {
  const calls = [];
  const lane = async ({ id, context, signal, onPayload }) => {
    signal.throwIfAborted();
    const turn = calls.length, body = { ...anthropicBody(context), model };
    if (driftBody) driftBody(body, turn);
    calls.push({ id, context: structuredClone(context) });
    // The real sign-in extension rebuilds the body once per OAuth account it tries within one stream call.
    try {
      for (let i = 0; i < bodiesPerCall; i++) {
        const each = structuredClone(body);
        if (bodyDrift) bodyDrift(each, turn, i);
        calls.at(-1).refined = onPayload(each);
      }
    }
    catch { return { status: 'UNKNOWN', record: { status: 'UNKNOWN', reason: 'STREAM_CALL_THREW' } }; }
    const message = script(turn, context);
    if (message === 'unknown') return { status: 'UNKNOWN', record: { status: 'UNKNOWN', reason: 'PROVIDER_ERROR_EVENT' } };
    return { status: 'completed', message: { ...message, model }, record: { status: 'completed', usage: usageFor?.(turn) ?? usage, stopReason: message.stopReason } };
  };
  return { lane, calls };
}

const localTmp = fileURLToPath(new URL('../../.tmp/', import.meta.url));
async function liveFixture(t, { host = liveHost, used = 3, drift, limits: l = limits, stdout } = {}) {
  await mkdir(localTmp, { recursive: true });
  const root = await realpath(await mkdtemp(join(localTmp, 'code-tools-live-')));
  t.after(async () => {
    const unlock = async dir => { await chmod(dir, 0o700); for (const e of await readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await unlock(join(dir, e.name)); };
    await unlock(root); await rm(root, { recursive: true, force: true });
  });
  const packet = source('public/packet.json', '{"task":"Find the defect in add.py"}\n'), schema = source('public/answer.json', '{"type":"object"}');
  const candidate = source('add.py', 'print(2 + 3)\n');
  const manifest = { schema: 'code-tools-input-v1', fileCount: 1, files: [{ path: candidate.path, bytes: candidate.bytes.length, sha256: candidate.sha256, mode: 0o444 }] };
  const task = { id: 'addition', kind: 'code-packet', packetPath: packet.path, packetSha256: packet.sha256, answerSchemaPath: schema.path,
    answerSchemaSha256: schema.sha256, candidateManifestSha256: codeToolsInputManifestSha256(manifest) };
  const protocol = { kind: 'code-tools-v1', limits: l, resultRule: 'code-tools-trial-terminal-v1', retentionRule: 'goal-paid-tools-v1' };
  const table = compileScienceCodeToolsShardTableV2({ ...protocol, tableId: 'live-review', approvalId: 'live-fixture', profiles: [profile], tasks: [task],
    structures: ['S0'], repetitions: 1, seed: 9, perRunRequestCeiling: 80, orchestrationReserve: 16 });
  assert.ok(table.ok);
  const rest = { goalHeadroomRequests: 16, generationLimit: 1, plannedGenerations: 1 };
  const plan = compileScienceCodeToolsShardPlanV2(table, 1, [packet, schema], { ...rest, requestLimit: 80, requestsUsed: 0, generationsUsed: 0 });
  assert.ok(plan.ok);
  const execution = { profile: 'campaign-python-v1', imageId: CODE_TOOLS_IMAGE_ID, planPath: 'public/PLAN.json', runnerPath: 'public/run.py',
    offlineTestPath: 'public/test.py', paidApproval: 'required', limits: { jobs: 1, jobTimeoutMs: 600_000, memoryMiB: 512, pids: 128, scratchMiB: 64,
      inputBytes: 10_000, outputBytes: 10_000, campaignRequests: 80, outputTokensPerRequest: l.maxOutputTokens, campaignConcurrency: 1, trials: 1 } };
  const paths = [execution.planPath, execution.runnerPath, execution.offlineTestPath, packet.path, schema.path, host.manifestPath, `${host.candidateRoot}/${candidate.path}`];
  const requestPlan = { ...protocol, ...rest, profile, task, structure: 'S0', approvalId: plan.approvalId, shard: plan.shard, host };
  const doc = { schemaVersion: 1, name: 'live', goal: { objective: 'Live fixture', criteria: [{ id: 'done', verifier: { kind: 'deterministic',
    producerId: 'json-exact-value-v1', target: 'artifact', subject: { resultSlot: 'result', artifact: 'control', path: '$.result' },
    config: { comparison: 'canonical-json-equality', expected: { ok: true } } } }], authority: { allowedPaths: paths, protectedPaths: [],
    allowedEffects: ['read', 'candidate-write', 'verify', 'execute-offline', 'request-benchmark'], execution: { ...execution, requestPlan } },
    limits: { requests: 80, generations: 1 }, nesting: { maxDepth: 3 } } };
  const definition = parseGoalWorkflowSpec(doc), definitionHash = goalHash(definition);
  const native = { schema: 'goal-campaign-native-plan-v1', campaign: { schema: 'goal-campaign-plan-v1', inputPaths: paths, profiles: [profile],
    cells: [{ id: 'trial', task: task.id, taskKind: 'code', structure: 'S0', repeats: 1, requestsPerTrial: plan.totals.maxModelTurns,
      tokensPerTrial: plan.totals.maxModelTurns * (l.maxContextTokens + l.maxOutputTokens), toolsPerTrial: 30, secondsPerTrial: 3500,
      agents: plan.frames.map(f => ({ id: f.role, role: f.role, after: f.handoffsFrom, profileId: profile.id, requests: f.maxModelTurns, tools: f.toolSlots,
        tokens: f.maxModelTurns * (l.maxContextTokens + l.maxOutputTokens), seconds: 3500 })) }],
    protocol: { seed: 'fixture', trialOrder: ['trial-r1'], trialsPerJob: 1, concurrency: 1, scorerPath: execution.offlineTestPath, primaryScore: 'none',
      secondaryScore: 'none', formatFailure: 'format-failure', infrastructureFailure: 'infra', dataDisclosure: 'synthetic', tokenAccounting: 'input-output-cache',
      unknown: 'stop-without-retry', replay: 'forbidden' } }, sdkOptions: [{ profileId: profile.id, maxTokens: l.maxOutputTokens, temperature: { kind: 'omitted' } }] };
  const files = [packet, schema, source(execution.planPath, JSON.stringify(native)), source(host.manifestPath, JSON.stringify(manifest)),
    source(execution.offlineTestPath, '# oracle\n'), source(execution.runnerPath, '# not executed\n'), { ...candidate, path: `${host.candidateRoot}/${candidate.path}` }];
  const pin = ({ path, sha256 }) => ({ path, sha256 });
  const approvedInputs = { nativePlan: pin(files[2]), oracle: pin(files[4]), oracleData: [files[5], files[0], files[1], files[3]].map(pin) };
  const capture = await captureGoalExecutionInputs({ root: join(root, 'capture'), owner: {}, ownerId: 'live-run', epoch: 0, operationId: 'live-op',
    expectedCandidateHash: 'b'.repeat(64), profileHash: 'c'.repeat(64), writePaths: paths, readPaths: [], files: files.map(({ path, bytes }) => ({ path, bytes: path === execution[drift] ? Buffer.concat([bytes, Buffer.from('\n')]) : bytes, mode: 0o644 })),
    assertSourceCurrent: () => {}, maxBytes: 10_000, requestPlan: plan, codeToolsHost: { definitionHash, imageId: CODE_TOOLS_IMAGE_ID, spec: parseGoalCodeToolsHostSpec(host) } });
  const runDir = join(root, 'run'); await mkdir(runDir, { mode: 0o700 });
  const rootBudget = createGoalRequestBudget(80);
  for (let i = 0; i < used; i++) rootBudget.reservePaidLaneFrame();
  const docker = fakeDocker(stdout === undefined ? {} : { stdout }), custodyRoot = join(runDir, 'goal-code-tools-live-op');
  const input = (lane, override = {}) => ({ plan, spec: parseGoalCodeToolsHostSpec(host), capture, definition: definition.goal.authority.execution, definitionHash, approvedInputs,
    operationId: 'live-op', runId: 'live-run', generation: 0, custodyRoot, rootBudget, viewedUsed: used, deadline: performance.now() + 120_000,
    signal: new AbortController().signal, mayStart() {}, lane, docker: { dockerPath: '/fake/docker', endpoint: `unix://${root}/docker.sock`, spawn: docker.spawn }, ...override });
  return { plan, docker, rootBudget, custodyRoot, input, run: (lane, override) => runWorkflowGoalCodeToolsLive(input(lane, override)) };
}
const tool = (id, command) => ({ type: 'toolCall', id, name: 'sandbox_exec', arguments: { command } });
const think = n => ({ type: 'thinking', thinking: `PRIVATE-REASONING-${n}`, thinkingSignature: `SIG-SECRET-${n}-${'x'.repeat(5000)}` });

test('live runner: signed thinking is replayed exactly but stored only as digests; evidence collects through the live codec', async t => {
  const f = await liveFixture(t), answer = '{"findings":[]}';
  const { lane, calls } = fakeLane((turn, context) => {
    if (turn === 0) {
      assert.equal(context.systemPrompt, 'Complete the supplied task and return the requested JSON.');
      assert.match(context.messages[0].content, /^PWF-ACTOR: solver\n\nTask packet \(JSON\):\n\{"task":"Find the defect in add.py"\}$/);
      assert.equal(context.tools[0].name, 'sandbox_exec');
      return assistant('toolUse', [think(1), tool('toolu_1', 'cat add.py')]);
    }
    if (turn === 1) {
      // The exact provider thinking block (with signature) precedes the tool call it was emitted with.
      assert.deepEqual(context.messages[1].content[0], think(1));
      assert.equal(context.messages[1].api, 'cortexkit-anthropic-messages');
      assert.equal(context.messages[2].toolCallId, 'toolu_1');
      assert.equal(JSON.parse(context.messages[2].content[0].text).stdout, '5\n');
      return assistant('toolUse', [think(2), { type: 'text', text: 'checking' }, tool('toolu_2', 'python -B add.py')]);
    }
    assert.deepEqual(context.messages[3].content[0], think(2));
    return assistant('stop', [think(3), { type: 'text', text: answer }]);
  });
  const summary = await f.run(lane);
  assert.deepEqual([summary.status, summary.requests, summary.settled, summary.toolSlots, summary.unknown], ['known', 3, 3, 2, 0]);
  assert.equal(summary.final.sha256, sha(answer));
  assert.deepEqual(calls.map(c => c.refined.tool_choice ?? null), [{ type: 'auto', disable_parallel_tool_use: true }, { type: 'auto', disable_parallel_tool_use: true }, { type: 'auto', disable_parallel_tool_use: true }]);
  assert.equal(await f.rootBudget.settledRequestCount(), 6);
  assert.equal(f.docker.containers.size, 0);
  // No hidden reasoning or signature bytes in any custody file.
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
  for (const file of walk(f.custodyRoot).filter(p => !p.includes('/docker/')))
    assert.doesNotMatch(readFileSync(file, 'latin1'), /PRIVATE-REASONING|SIG-SECRET/, file);
  const record = readCodeToolsLiveCustody(f.custodyRoot);
  assert.equal(record.qualificationSha256, CODE_TOOLS_QUALIFIED_ANTHROPIC.sha256);
  const scope = bindLiveCodeToolsEvidenceScope(f.plan, record.custody);
  const pointer = readOfflineCodeToolsPointer(join(f.custodyRoot, 'attempt'), scope);
  assert.ok(pointer);
  const collected = collectGoalCodeToolsAnswer(pointer, liveCodeToolsCodec(f.plan, CODE_TOOLS_LIVE_ENVELOPE));
  assert.deepEqual([collected.status, collected.text, collected.modelTurns, collected.toolSlots], ['collected', answer, 3, 2]);
  await assert.rejects(f.run(lane), /ROOT_DRIFT/);
  await assert.rejects(f.run(lane, { viewedUsed: 6 }), /EEXIST/); // a used custody root is never reopened
  assert.equal(calls.length, 3);
});

test('live runner: account-fallback body rebuilds inside one stream call stay one known turn (pilot turn-0 regression)', async t => {
  const f = await liveFixture(t), answer = '{"findings":[]}';
  const { lane, calls } = fakeLane(turn => turn === 0 ? assistant('toolUse', [think(1), tool('toolu_1', 'cat add.py')]) : assistant('stop', [{ type: 'text', text: answer }]),
    { bodiesPerCall: 3 });
  const summary = await f.run(lane);
  assert.deepEqual([summary.status, summary.requests, summary.settled, summary.unknown, summary.toolSlots], ['known', 2, 2, 0, 1]);
  assert.equal(calls.length, 2);
});

test('live runner: lane UNKNOWN or payload drift holds the Root reservation, stops before any tool and never retries', async t => {
  for (const mode of ['unknown', 'drift']) {
    const f = await liveFixture(t);
    const { lane, calls } = fakeLane(() => mode === 'unknown' ? 'unknown' : assistant('toolUse', [tool('toolu_1', 'id')]),
      mode === 'drift' ? { driftBody: body => { body.output_config.effort = 'xhigh'; } } : {});
    const summary = await f.run(lane);
    assert.deepEqual([summary.status, summary.requests, summary.settled, summary.unknown, summary.toolSlots], ['unknown', 1, 0, 1, 0]);
    assert.equal(calls.length, 1);
    assert.equal(f.docker.calls.filter(([v]) => v === 'create').length, 0);
    assert.equal(await f.rootBudget.settledRequestCount(), null);
  }
});

test('live runner refuses a non-qualified spec or Root drift before any model, Docker or custody effect', async t => {
  const f = await liveFixture(t);
  const { lane, calls } = fakeLane(() => assert.fail('no model turn'));
  await assert.rejects(f.run(lane, { spec: { ...f.input(lane).spec, qualification: { ...CODE_TOOLS_QUALIFIED_ANTHROPIC, version: '9.9.9' } } }), /LIVE_BINDING_NOT_QUALIFIED/);
  await assert.rejects(f.run(lane, { viewedUsed: 2 }), /ROOT_DRIFT/);
  assert.equal(calls.length, 0); assert.equal(f.docker.calls.length, 0); assert.equal(existsSync(f.custodyRoot), false);
});

test('S1: live refuses changed captured native plan or oracle before custody, Docker, or lane', async t => {
  for (const drift of ['planPath', 'offlineTestPath', 'runnerPath']) {
    const f = await liveFixture(t, { drift });
    const { lane, calls } = fakeLane(() => assert.fail('no model turn'));
    await assert.rejects(f.run(lane), /GOAL_CODE_TOOLS_APPROVED_INPUT_DRIFT/);
    assert.deepEqual([calls.length, f.docker.calls.length, existsSync(f.custodyRoot)], [0, 0, false]);
  }
});

// usage-delta-v2 on a small inline B30 plan: 20 KB per command result, a 60k-token cap, so the whole-body figure crosses the cap
// at the 4th request while the fake provider reports only 132 tokens per call (input+cacheRead+cacheWrite+output).
const v2Limits = { maxContextBytes: 6 * 1024 * 1024, maxContextTokens: 60_000, maxInitialContextBytes: 8192, maxHandoffBytesPerEdge: 512,
  maxAssistantToolBytes: 16_384, maxToolResultBytes: 148_480, framingReserveBytes: 2048, maxOutputTokens: 4096, maxRoleOutputBytes: 4096,
  contextEstimate: 'usage-delta-v2' };
const v2Run = async (t, { stop = 6, ...laneOptions } = {}) => {
  const f = await liveFixture(t, { limits: v2Limits, stdout: 'o'.repeat(20_000) });
  const { lane, calls } = fakeLane(turn => turn < stop ? assistant('toolUse', [tool(`toolu_${turn}`, `cat part${turn}`)])
    : assistant('stop', [{ type: 'text', text: '{"findings":[]}' }]), laneOptions);
  return { f, calls, summary: await f.run(lane) };
};
const outcome = s => [s.status, s.requests, s.toolSlots, s.unknown];

test('v2 live: runs past the whole-body cap on provider usage; cache_control moves are free', async t => {
  const plain = await v2Run(t);
  assert.deepEqual(outcome(plain.summary), ['known', 7, 6, 0]);
  assert.ok(JSON.stringify(plain.calls.at(-1).refined).length > 120_000, 'the last body is far over 60k bytes');
  // The converter marks only the newest block for caching; moving the marker must not charge the history again.
  const moved = await v2Run(t, { bodyDrift: body => { const last = body.messages.at(-1); if (Array.isArray(last.content)) last.content.at(-1).cache_control = { type: 'ephemeral' }; } });
  assert.deepEqual(outcome(moved.summary), ['known', 7, 6, 0]);
});

test('v2 live (R1-01): a provider body that grows beyond the frame figure is refused before send and held as UNKNOWN', async t => {
  // A rebuilt body adds 10k of system text the SDK context never had (the frame figure cannot see it).
  const system = await v2Run(t, { bodyDrift: (body, turn) => { if (turn === 4) body.system = [...body.system, { type: 'text', text: 's'.repeat(10_000) }]; } });
  assert.deepEqual(outcome(system.summary), ['unknown', 5, 4, 1]);
  assert.equal(system.calls.length, 5);
  assert.equal(await system.f.rootBudget.settledRequestCount(), null, 'the reservation stays held');
  // Replaced earlier content is charged from the first differing message onward.
  const replaced = await v2Run(t, { bodyDrift: (body, turn) => { if (turn === 4) body.messages[0].content += 'r'.repeat(100); } });
  assert.deepEqual(outcome(replaced.summary), ['unknown', 5, 4, 1]);
  // Two different body shapes in one stream call: the usage is not attributable, so the next request counts the whole body.
  const shapes = await v2Run(t, { bodiesPerCall: 2, bodyDrift: (body, turn, i) => { if (turn === 2 && i === 1) body.metadata = { user_id: 'second-account' }; } });
  assert.deepEqual(outcome(shapes.summary), ['unknown', 4, 3, 1]);
});

test('v2 live: cached input counts; the frame refuses before any reservation when provider usage approaches the cap', async t => {
  // Turn 4 is over the byte cap, so the provider figure decides: 40,022 reported tokens (mostly cache reads) + 20 KB + reserve > 60k.
  const r = await v2Run(t, { usageFor: turn => turn === 3 ? { input: 2, output: 20, cacheRead: 40_000, cacheWrite: 0, tokens: 40_022 } : undefined });
  assert.deepEqual([r.summary.status, r.summary.cause, r.summary.requests, r.summary.toolSlots, r.summary.unknown], ['format-failure', 'context-limit', 4, 4, 0]);
  assert.equal(r.calls.length, 4);
});

test('usage-delta-v1 is retired: the live runner refuses it before custody, Docker or the lane', async t => {
  const f = await liveFixture(t, { limits: v2Limits });
  const { lane, calls } = fakeLane(() => assert.fail('no model turn'));
  await assert.rejects(f.run(lane, { plan: { ...f.plan, limits: { ...f.plan.limits, contextEstimate: 'usage-delta-v1' } } }), /CONTEXT_ESTIMATE_RETIRED/);
  assert.deepEqual([calls.length, f.docker.calls.length, existsSync(f.custodyRoot)], [0, 0, false]);
});

async function campaignFixture(t) {
  const { buildPilot } = await import('../../tools/release/prepare-goal-codetools.mjs');
  await mkdir(localTmp, { recursive: true });
  const root = await realpath(await mkdtemp(join(localTmp, 'code-pilot-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tableId = `code-test-${sha(root).slice(0, 16)}`;
  const { files, cost } = buildPilot({ tableId, structures: ['S0'], repetitions: 2 });
  for (const [rel, bytes] of files) { await mkdir(dirname(join(root, rel)), { recursive: true }); await writeFile(join(root, rel), bytes, { mode: 0o644 }); }
  const plan = await readGoalCampaignPlan(join(root, 'SHARD-PLAN.json'));
  const terms = { stopLineMicros: 30_000_000, perRunCeiling: 80, pin: 'anthropic/claude-sonnet-5-5', launchFactsSha256: 'a'.repeat(64) };
  const approval = fileURLToPath(new URL(`../../docs/approvals/${tableId}.json`, import.meta.url));
  const approve = async () => {
    await writeFile(approval, JSON.stringify(codeToolsApprovalRecord(plan, root, 'owner 2000-01-01 (ephemeral offline fixture)')), { flag: 'wx', mode: 0o600 });
    t.after(() => rm(approval, { force: true }));
    terms.approvalSha256 = assertGoalCampaignCodeToolsApproval(plan, root);
  };
  return { root, plan, terms, approve, cost };
}

test('campaign admission: owner approval, exact shard list and qualified binding required', { skip: !existsSync(REF) }, async t => {
  const { root, plan, terms, approve, cost } = await campaignFixture(t);
  assert.deepEqual([plan.runs, plan.codeTools.maxModelTurns, plan.codeTools.toolSlots, plan.perRunCeiling], [2, 62, 60, 80]);
  assert.equal(goalCampaignCodeToolsQualified(plan.shards), true);
  assert.deepEqual(plan.shards.map(s => [s.profileId, s.model, s.effort, s.taskId, s.structure, s.codeTools.host.binding]),
    [1, 2].map(() => ['sonnet55-high', 'claude-sonnet-5-5', 'high', 'code-python-07h', 'S0', CODE_TOOLS_ANTHROPIC_BINDING]));
  await assert.rejects(createGoalCampaign(root, plan, terms, Date.now()), /APPROVAL_REQUIRED/);
  await approve();
  assertGoalCampaignCodeToolsApproval(plan, root);
  for (const change of [{ efforts: ['low'] }, { repetitions: 3 }, { perRunCeiling: 81 }, { structures: ['M0'] }, { shardListSha256: '0'.repeat(64) }])
    await assert.rejects(createGoalCampaign(root, { ...plan, ...change }, terms, Date.now()), /APPROVAL_REQUIRED|shard-list digest/);
  assert.throws(() => assertCodeToolsCampaignAuthority(() => true, plan.shards[0].codeTools.definitionHash, root, 'standalone'), /CAMPAIGN_AUTHORITY_REQUIRED/);
  const consent = formatGoalCampaignConsent(plan, terms, 120);
  assert.match(consent, /Run this code-tools campaign \(paid, qualified binding\)/);
  assert.match(consent, /qualified by 7f7fefc4f189/);
  assert.doesNotMatch(consent, /paid execution is disabled/);
  assert.equal(plan.codeTools.maxRunWorstMicros, Math.round(cost.worst.perRunUsd * 1e6));
  const definition = JSON.parse(readFileSync(join(root, plan.shards[0].definitionPath), 'utf8'));
  assert.match(formatGoalExecutionConsent({ definition }), /Code tools \(paid, qualified binding\)/);
  const store = await createGoalCampaign(root, plan, terms, Date.now());
  assert.equal(store.shards.length, 2);
  // The per-shard confirm accepts the runtime's reference manifest only when it is exactly the pinned candidate tree.
  {
    const shard = plan.shards[0], doc = JSON.parse(readFileSync(join(root, shard.definitionPath), 'utf8')), sealed = parseGoalWorkflowSpec(doc);
    const authority = sealed.goal.authority;
    const referenceManifest = await observeGoalWorkspaceReferences({ originRoot: root, repository: 'nonGit', scope: [...authority.allowedPaths].sort(),
      referencePaths: [...authority.referencePaths].sort(), protectedPaths: [], controlRoots: [] });
    assert.equal(referenceManifest.files.length, 90);
    const mapping = sealed.executionProfiles[sealed.defaultExecutionProfile], roles = new Map();
    for (const slot of collectWorkflowProfileStageSlots(sealed)) roles.set(slot.profileRole, { role: slot.profileRole, ...mapping[slot.id], origin: { model: 'fixed', thinking: 'fixed' } });
    const preview = refs => ({ executionFoundation: 'workflow-engine', request: goalInvocationRequest(sealed, goalCampaignShardRequest(plan.tableId, shard)), definition: sealed,
      profile: { schemaVersion: 1, name: 'sci', source: 'builtin', templateFingerprint: workflowDefinitionFingerprint(sealed), environmentDigest: 'e'.repeat(64), roles: [...roles.values()] },
      profileProposal: { schemaVersion: 1, captureRevision: 1, previousCaptureHash: null, rootProfileHash: 'f'.repeat(64), initialBase: { model: terms.pin }, exceptions: [] },
      workflows: [], remainingDepth: 3, exclusions: ['deployment'], generationLimit: 3, ...(refs ? { referenceManifest: refs } : {}) });
    const live = () => goalCampaignBindingNow(plan.planPath, terms), none = () => 'none';
    const check = confirm => assertCodeToolsCampaignAuthority(confirm, shard.codeTools.definitionHash, root, 'test-root');
    const tampered = { ...referenceManifest, files: referenceManifest.files.map((f, i) => i === 0 ? { ...f, sha256: '0'.repeat(64) } : f) };
    const short = { ...referenceManifest, files: referenceManifest.files.slice(1) };
    const executable = { ...referenceManifest, files: referenceManifest.files.map((f, i) => i === 0 ? { ...f, mode: f.mode | 0o111 } : f) };
    const result = await stepGoalCampaign(store, { currentBindingSha256: live, async start(s) {
      assert.equal(s.index, 1);
      for (const [name, refs] of Object.entries({ tampered, short, executable, absent: undefined }))
        assert.equal(await goalCampaignRunConfirm(store, s, plan.tableId, live, Date.now, none)(preview(refs)), false, name);
      const confirm = goalCampaignRunConfirm(store, s, plan.tableId, live, Date.now, none);
      assert.throws(() => check(confirm), /run consent is missing/);
      assert.equal(await confirm(preview(referenceManifest)), true);
      check(confirm);
      assert.throws(() => assertCodeToolsCampaignAuthority(confirm, shard.codeTools.definitionHash, root, 'other-root'), /ROOT_ALREADY_BOUND/);
      assert.throws(() => assertCodeToolsCampaignAuthority(confirm, '0'.repeat(64), root, 'test-root'), /CAMPAIGN_AUTHORITY_REQUIRED/);
      return 'test-root';
    }, async wait() { return { status: 'achieved', requests: 1, settledCostMicros: 123 }; }, async observe() { return null; } });
    assert.deepEqual(result, { kind: 'ran', status: 'achieved', index: 1 });
  }
  // Any other binding or qualification stays refused, both at admission and when a definition is parsed.
  const offlineShards = plan.shards.map(s => ({ ...s, codeTools: { ...s.codeTools, host: { ...s.codeTools.host, binding: CODE_TOOLS_OFFLINE_BINDING } } }));
  assert.equal(goalCampaignCodeToolsQualified(offlineShards), false);
  await assert.rejects(createGoalCampaign(root, { ...plan, shards: offlineShards }, terms, Date.now()), /disabled/);
  const foreign = plan.shards.map(s => ({ ...s, codeTools: { ...s.codeTools, host: { ...s.codeTools.host, qualification: { ...CODE_TOOLS_QUALIFIED_ANTHROPIC, identityHash: '0'.repeat(64) } } } }));
  await assert.rejects(createGoalCampaign(root, { ...plan, shards: foreign }, terms, Date.now()), /disabled/);
  definition.goal.authority.execution.requestPlan.host.qualification.identityHash = '0'.repeat(64);
  assert.throws(() => parseGoalWorkflowSpec(definition), /HOST_SPEC|code tools/i);
  void readFile;
});

test('v2 campaign Run and resume ignore optional ordinary approval; dismissal starts nothing', { skip: !existsSync(REF) }, async t => {
  const { workflowGoalCampaignCommand, goalCampaignRunnerForTests } = await import('../../.tmp/unit/extension.js');
  const prior = process.env.PI_WORKFLOW_GOAL_APPROVAL;
  process.env.PI_WORKFLOW_GOAL_APPROVAL = 'optional';
  t.after(() => { if (prior === undefined) delete process.env.PI_WORKFLOW_GOAL_APPROVAL; else process.env.PI_WORKFLOW_GOAL_APPROVAL = prior; });
  const { root, plan, terms, approve } = await campaignFixture(t);
  await approve();
  const asked = [], notices = [];
  const api = { getThinkingLevel: () => 'high' };
  const ctx = { cwd: root, hasUI: true, mode: 'tui', model: { provider: profile.provider, id: profile.model },
    modelRegistry: { getAvailable: () => [] }, ui: { notify: message => notices.push(message),
      select: async (title, actions) => { asked.push({ title, actions }); return undefined; } } };
  const run = args => workflowGoalCampaignCommand(args, ctx, api, { runtime: {} });
  await run('SHARD-PLAN.json --stop-line 30');
  assert.match(asked[0]?.title ?? notices.join('\n'), /^Run this code-tools campaign \(paid, qualified binding\)/);
  assert.deepEqual(asked[0].actions, ['Run', 'Change', 'Cancel']);
  assert.equal(existsSync(join(root, '.pi', 'workflow-campaigns')), false);
  assert.equal(goalCampaignRunnerForTests(root), undefined);

  const store = await createGoalCampaign(root, plan, terms, Date.now()); // synthetic prior Run; no launch
  const before = await store.readLedger();
  await run(`resume ${store.campaignId}`);
  assert.equal(asked.length, 2);
  assert.match(asked[1].title, /^Resume this campaign\?/);
  assert.deepEqual(asked[1].actions, ['Run', 'Cancel']);
  assert.equal(goalCampaignRunnerForTests(root), undefined);
  assert.deepEqual(await store.readLedger(), before);
  const reopened = await openGoalCampaign(root, store.campaignId);
  await assert.rejects(stepGoalCampaign(reopened, { currentBindingSha256: () => goalCampaignBindingNow(plan.planPath, terms),
    start: () => assert.fail('no port start from a reopened v2 campaign without Run'), observe: () => null }), /needs Run consent/);
});

test('S1: matching bytes at a different native/oracle path and verifier argv drift are refused', { skip: !existsSync(REF) }, async t => {
  const { root, plan, approve } = await campaignFixture(t);
  await approve();
  const original = await readFile(plan.planPath);
  const put = (p, v) => writeFile(p, JSON.stringify(v));
  for (const key of ['nativePlan', 'oracleTest']) {
    const raw = JSON.parse(original), old = raw.shards[0][key];
    const path = `${old.path}.alternate`;
    await cp(join(root, old.path), join(root, path));
    raw.shards[0][key] = { ...old, path };
    await put(plan.planPath, raw);
    await assert.rejects(readGoalCampaignPlan(plan.planPath), /differs from shard pins/);
  }
  const raw = JSON.parse(original), def = raw.shards[0].goalDefinition;
  const doc = JSON.parse(await readFile(join(root, def.path)));
  doc.goal.criteria[0].verifier.config.argv[1] = 'work/run.py';
  await put(join(root, def.path), doc);
  def.sha256 = sha(JSON.stringify(doc));
  await put(plan.planPath, raw);
  await assert.rejects(readGoalCampaignPlan(plan.planPath), /verifier argv input path differs/);
});

test('S5: run ID is attached before failed validation, observed and charged once', { skip: !existsSync(REF) }, async t => {
  const { root, plan, terms, approve } = await campaignFixture(t);
  await approve();
  const store = await createGoalCampaign(root, plan, terms, Date.now()), actions = [];
  const total = plan.shards[0].codeTools.price.runWorstMicros + 45;
  const port = { currentBindingSha256: () => goalCampaignBindingNow(plan.planPath, terms), async start() { return 'handed-off'; },
    async validateStarted(_, id) {
      assert.equal((await store.readLedger()).runs[0].goalRunId, id);
      actions.push('validate'); throw new Error('consent unavailable');
    }, async cancel(id) { actions.push(`cancel:${id}`); }, async wait() { assert.fail('no wait after validation failure'); },
    async observe(id) { actions.push(`observe:${id}`); return { status: 'achieved', requests: 20, settledCostMicros: total }; } };
  for (let i = 0; i < 2; i++) assert.deepEqual(await stepGoalCampaign(store, port), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(actions, ['validate', 'cancel:handed-off', 'observe:handed-off']);
  const ledger = await store.readLedger();
  assert.deepEqual([ledger.runs[0].goalRunId, ledger.runs[0].status, ledger.settledCostMicros], ['handed-off', 'unknown', total]);
});

test('CANCEL-DRIFT/S5: durable cancel ignores missing plan and status, then settles a paused open row once', { skip: !existsSync(REF) }, async t => {
  const { root, plan, terms, approve } = await campaignFixture(t);
  await approve();
  const store = await createGoalCampaign(root, plan, terms, Date.now()), observed = [];
  const port = { currentBindingSha256: () => goalCampaignBindingNow(plan.planPath, terms), async start() { return 'detached'; },
    async wait() { throw new GoalCampaignDetachedError(); }, async cancel(id) { observed.push(`cancel:${id}`); },
    async observe(id) { observed.push(`observe:${id}`); return { status: 'interrupted', requests: null, settledCostMicros: 1 }; } };
  assert.deepEqual(await stepGoalCampaign(store, port), { kind: 'paused' });
  await rename(plan.planPath, `${plan.planPath}.away`);
  const ledgerPath = join(store.dir, 'ledger.json');
  await rename(ledgerPath, `${ledgerPath}.away`);
  const controlOnly = await requestGoalCampaignCancel(root, store.campaignId);
  assert.equal((await controlOnly.readControl()).cancel, true);
  await assert.rejects(controlOnly.readLedger());
  await assert.rejects(openGoalCampaign(root, store.campaignId));
  await rename(ledgerPath + '.away', ledgerPath);
  // The already admitted runner can settle even without the plan, without recomputing a live binding.
  assert.deepEqual(await stepGoalCampaign(store, { ...port, currentBindingSha256: () => assert.fail('cancel must not read live setup') }), { kind: 'stopped', reason: 'cancelled' });
  assert.deepEqual(await stepGoalCampaign(store, port), { kind: 'stopped', reason: 'cancelled' });
  assert.deepEqual(observed, ['cancel:detached', 'observe:detached']);
  const ledger = await store.readLedger();
  assert.equal(ledger.runs[0].status, 'unknown');
  assert.equal(ledger.settledCostMicros, plan.shards[0].codeTools.price.runWorstMicros);
});

test('A9R-01: unreadable journal cannot block starting cancel and a late run handoff is still stopped', { skip: !existsSync(REF) }, async t => {
  const { root, plan, terms, approve } = await campaignFixture(t);
  await approve();
  const store = await createGoalCampaign(root, plan, terms, Date.now());
  const control = await openGoalCampaign(root, store.campaignId), actions = [];
  const port = { currentBindingSha256: () => goalCampaignBindingNow(plan.planPath, terms),
    async start(shard, { signal }) {
      assert.equal(shard.index, 1);
      assert.equal(signal.aborted, false);
      const ledger = await control.readLedger();
      assert.equal(ledger.runs[0].status, 'starting');
      assert.equal(ledger.runs[0].goalRunId, undefined);
      const entries = join(root, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`, 'entries');
      const entry = join(entries, (await readdir(entries)).sort()[0]);
      const moved = join(entries, '.held');
      await rename(entry, moved);
      await mkdir(entry); // Listed journal entry, but readFile fails with EISDIR even as root.
      try {
        const { report } = await requestGoalCampaignCancelWithReport(root, store.campaignId);
        assert.equal(report.successionUnreadable, true);
        assert.equal((await control.readControl()).cancel, true);
        assert.equal(signal.aborted, true);
      } finally {
        await rm(entry, { recursive: true });
        await rename(moved, entry);
      }
      return 'late-run';
    },
    async cancel(id) { actions.push(`cancel:${id}`); },
    async wait(id) { actions.push(`wait:${id}`); return { status: 'interrupted', requests: null, settledCostMicros: 1 }; },
    async observe() { return null; } };
  assert.deepEqual(await stepGoalCampaign(store, port), { kind: 'stopped', reason: 'cancelled' });
  assert.deepEqual(actions, ['cancel:late-run', 'wait:late-run']);
  assert.equal((await store.readLedger()).settledCostMicros, plan.shards[0].codeTools.price.runWorstMicros);
});

test('A9R-02: reattached v2 watchdog keeps the exact Goal open until its original host confirms stop', { skip: !existsSync(REF), timeout: 20_000 }, async t => {
  const { workflowGoalCampaignCommand, goalCampaignRunnerForTests } = await import('../../.tmp/unit/extension.js');
  const { clearWorkflowStopIntent, readWorkflowStopIntent, setRunLeaseTestHooksForTests, workflowRunPath, workflowStopIntentPath } = await import('../../.tmp/unit/store.js');
  const { root, plan, terms, approve } = await campaignFixture(t);
  await approve();
  const store = await createGoalCampaign(root, plan, terms, Date.now());
  const runId = 'workflow_reattached', runPath = workflowRunPath(root, runId), stopPath = workflowStopIntentPath(root, runId);
  await mkdir(dirname(runPath), { recursive: true });
  const writeRun = status => writeFile(runPath, JSON.stringify({ cwd: root, runId, goalParticipation: {}, tasks: [
    { taskId: 'goal', specId: 'goal', kind: 'goal', status, pid: process.pid },
  ] }));
  await writeRun('running');
  assert.deepEqual(await stepGoalCampaign(store, {
    currentBindingSha256: () => goalCampaignBindingNow(plan.planPath, terms),
    async start() { return runId; }, async wait() { throw new GoalCampaignDetachedError(); },
  }), { kind: 'paused' });
  const notices = [], hostObservations = [], now = Date.now;
  let elapsed = 0, attempts = 0, failing = true, selections = 0;
  t.mock.method(Date, 'now', () => now() + elapsed);
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file !== stopPath) return;
    ++attempts;
    if (failing) throw new Error('offline stop-intent publication failure');
  } });
  t.after(() => setRunLeaseTestHooksForTests());
  const ctx = { cwd: root, mode: 'tui', hasUI: true, model: { provider: profile.provider, id: profile.model },
    get modelRegistry() { hostObservations.push(existsSync(stopPath)); return { getAvailable: () => [] }; },
    ui: { notify: text => notices.push(text), select: async () => { ++selections; return 'Run'; } } };
  const api = { getThinkingLevel: () => 'high' };
  const within = async predicate => {
    for (let i = 0; i < 250 && !predicate(); ++i) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(predicate(), notices.join('\n'));
  };
  const assertOpen = async () => {
    const ledger = await store.readLedger();
    assert.deepEqual([ledger.runs[0].goalRunId, ledger.runs[0].status, ledger.settledCostMicros], [runId, 'running', 0]);
  };
  await workflowGoalCampaignCommand(`resume ${store.campaignId}`, ctx, api, { runtime: {} });
  const done = goalCampaignRunnerForTests(root);
  assert.ok(done);
  try {
    await within(() => notices.some(text => /still running; waiting/.test(text)));
    hostObservations.length = 0; // Ignore the initial resume dialog's registry lookup.
    elapsed = Math.max(...plan.shards.map(shard => shard.codeTools.jobTimeoutMs)) + 900_001;
    await within(() => attempts >= 2);
    assert.deepEqual(hostObservations, [], 'failed intent never reached host validation');
    assert.equal(await readWorkflowStopIntent(root, runId), undefined);
    await assertOpen();
    failing = false;
    await within(() => hostObservations.length > 0);
    assert.ok(hostObservations.every(Boolean), 'original host checks happen after exact-ID stop intent');
    assert.equal((await readWorkflowStopIntent(root, runId)).runId, runId);
    await assertOpen(); // This observing Pi cannot stop the original host.
    await writeRun('interrupted');
    await new Promise(resolve => setTimeout(resolve, 550));
    await assertOpen(); // A terminal record alone does not confirm pending cleanup.
  } finally {
    await writeRun('interrupted');
    await clearWorkflowStopIntent(root, runId);
    await done;
  }
  assert.equal(selections, 1);
  const ledger = await (await openGoalCampaign(root, store.campaignId)).readLedger();
  const worst = plan.shards[0].codeTools.price.runWorstMicros;
  assert.deepEqual([ledger.stopReason, ledger.runs[0].goalRunId, ledger.runs[0].status, ledger.settledCostMicros], ['unknown', runId, 'unknown', worst]);
  const journal = await goalCampaignTableJournal(store);
  assert.equal(journal.filter(e => e.type === 'run' && e.status === 'unknown' && e.goalRunId === runId).length, 1);
});

test('cleanup uncertainty durably stops even a new campaign, with known usage billed once', { skip: !existsSync(REF) }, async t => {
  const { root, plan, terms, approve } = await campaignFixture(t);
  await approve();
  const store = await createGoalCampaign(root, plan, terms, Date.now());
  let starts = 0;
  const port = { currentBindingSha256: () => goalCampaignBindingNow(plan.planPath, terms),
    async start() { starts++; return 'cleanup-run'; },
    async wait() { return { status: 'not-achieved', requests: null, settledCostMicros: 365, cleanupUnconfirmed: true }; },
    async observe() { return null; } };
  assert.deepEqual(await stepGoalCampaign(store, port), { kind: 'stopped', reason: 'cleanup-unconfirmed' });
  assert.equal((await store.readLedger()).settledCostMicros, 365);
  const next = await createGoalCampaign(root, plan, { ...terms, stopLineMicros: terms.stopLineMicros + 1 }, Date.now() + 1);
  assert.deepEqual(await stepGoalCampaign(next, { ...port, currentBindingSha256: () => goalCampaignBindingNow(plan.planPath, { ...terms, stopLineMicros: terms.stopLineMicros + 1 }) }),
    { kind: 'stopped', reason: 'cleanup-unconfirmed' });
  assert.deepEqual((await next.readLedger()).runs.map(r => r.status), ['pending', 'pending']);
  assert.equal(starts, 1);
});

test('v2 unknown settlement: null/blocked/orphan and lost wait use the shard whole-run fallback exactly once', { skip: !existsSync(REF) }, async t => {
  const { root, plan, terms, approve } = await campaignFixture(t);
  await approve();
  const shard = plan.shards[0], worst = shard.codeTools.price.runWorstMicros;
  const unknown = { status: 'unknown', requests: null, settledCostMicros: 19 };
  for (const outcome of [null, unknown, { ...unknown, orphaned: true }])
    assert.equal(goalCampaignCodeToolsSettlement(shard, outcome, 80).settledCostMicros, worst);
  assert.equal(goalCampaignCodeToolsSettlement(shard, { ...unknown, settledCostMicros: worst + 123 }, 80).settledCostMicros, worst + 123);
  const store = await createGoalCampaign(root, plan, terms, Date.now());
  const port = { currentBindingSha256: () => goalCampaignBindingNow(plan.planPath, terms), async start() { return 'lost-run'; },
    async wait() { throw new Error('simulated lost wait'); }, async observe() { return { ...unknown, settledCostMicros: worst + 123 }; } };
  assert.deepEqual(await stepGoalCampaign(store, port), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(await stepGoalCampaign(store, port), { kind: 'stopped', reason: 'unknown' });
  assert.equal((await store.readLedger()).settledCostMicros, worst + 123);
});

async function run07hFakeLane(t, { main, b100, rerun, prepare, campaign, runner, scorer, config, isolated } = {}) {
  const slots = b100 ? 100 : 30, ceiling = b100 ? 150 : 80;
  const { buildPilot, consentPreview } = prepare ?? await import('../../tools/release/prepare-goal-codetools.mjs');
  const { collectPilotAnswer, scoreRaw07h } = scorer ?? await import('../../tools/release/score-code-tools-07h.mjs');
  await mkdir(localTmp, { recursive: true });
  const ws = main ? join(isolated, rerun ? 'goal-code-main-b100-02' : b100 ? 'goal-code-main-b100-01' : 'goal-code-main-01') : await realpath(await mkdtemp(join(localTmp, 'code-pilot-run-')));
  if (!main) t.after(async () => {
    const unlock = async dir => { await chmod(dir, 0o700); for (const e of await readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await unlock(join(dir, e.name)); };
    await unlock(ws); await rm(ws, { recursive: true, force: true });
  });
  const { files, cost } = buildPilot(config);
  const cli = (mode, ...args) => JSON.parse(execFileSync(process.execPath, [join(isolated, 'tools/release/prepare-goal-codetools.mjs'), mode, ws, ...args], {
    env: { HOME: isolated, PATH: '/usr/bin:/bin', CODE_TOOLS_07H_ROOT, TMPDIR: process.env.TMPDIR ?? '/private/tmp' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
  }));
  if (main) assert.equal(cli('--create').shards, rerun ? 3 : 18);
  else for (const [rel, bytes] of files) { await mkdir(dirname(join(ws, rel)), { recursive: true }); await writeFile(join(ws, rel), bytes, { mode: 0o644 }); }
  const reviewed = await (campaign?.readGoalCampaignPlan ?? readGoalCampaignPlan)(join(ws, 'SHARD-PLAN.json'));
  assert.deepEqual(reviewed.structures, main ? (rerun ? ['S0'] : ['S0', 'M0']) : ['S0', 'M0', 'FR', 'CP']);
  if (main) {
    assert.equal(reviewed.runs, rerun ? 3 : 18);
    const cells = new Map();
    for (const shard of reviewed.shards) {
      const key = `${shard.model}/${shard.structure}`, reps = cells.get(key) ?? [];
      reps.push(shard.repetition); cells.set(key, reps);
      assert.equal(shard.effort, 'high');
      assert.equal(shard.codeTools.toolSlots, slots);
      assert.equal(shard.codeTools.maxModelTurns, slots + (shard.structure === 'S0' ? 1 : 3));
      if (b100) assert.equal(shard.codeTools.jobTimeoutMs, 14_400_000);
    }
    if (rerun) assert.deepEqual([...cells].map(([k, r]) => [k, r.length]), [['claude-opus-5-5/S0', 1], ['claude-sonnet-5-5/S0', 2]]);
    else {
      assert.equal(cells.size, 6);
      for (const reps of cells.values()) assert.equal(new Set(reps).size, 3);
    }
    assert.ok(new Set(reviewed.shards.slice(0, 6).map(s => s.model)).size > 1);
    const preview = await consentPreview(ws);
    const approvalPath = join(isolated, 'docs/approvals', `${reviewed.tableId}.json`);
    let approval = preview.approval;
    if (b100) {
      await writeFile(approvalPath, approval);
      assert.throws(() => campaign.assertGoalCampaignCodeToolsApproval(reviewed, ws), /GOAL_CODE_TOOLS_APPROVAL_REQUIRED/);
      // Approval is installed only in a disposable checkout and only for the offline campaign admission test.
      approval = JSON.stringify(cli('--approval-candidate', 'owner 2000-01-01 (test-only fixture; no paid dispatch)'), null, 1) + '\n';
    }
    await writeFile(approvalPath, approval);
    assert.equal(campaign.assertGoalCampaignCodeToolsApproval(reviewed, ws), sha(approval));
    assert.equal(cli('--verify').approval, 'matched');
    const approved = await consentPreview(ws, true);
    // usage-delta-v1 (the consumed b100-02 kit) is retired: verification and approval still match, a new campaign does not start.
    if (rerun) await assert.rejects(campaign.createGoalCampaign(ws, reviewed, approved.terms, Date.now()), /usage-delta-v1 is retired/);
    else await campaign.createGoalCampaign(ws, reviewed, approved.terms, Date.now());
    assert.equal(approved.text === preview.text, !b100);
    for (const text of [/Owner approval record SHA-256/, /claude-opus-5-5 \(medium\)/, /65536 UTF-8 bytes/, /20480 stdout bytes/, /4096 stderr bytes/,
      /No campaign\/harness retry/, /Transport-internal retries are not counted/, /Costs are scenario estimates/,
      b100 ? /Campaign watchdog: 15300000 ms/ : /Stop line \$60\.00/])
      assert.match(preview.campaignText.replace(/\n/g, ' '), text);
    assert.equal(preview.campaignText, campaign.formatGoalCampaignConsent(preview.plan, preview.terms, 110));
    assert.throws(() => campaign.goalCampaignBinding(reviewed, { ...preview.terms, stopLineMicros: preview.terms.stopLineMicros + 1 }), /cannot exceed/);
    assert.equal(cost.worst.totalUsd, rerun ? 1813.09715 : b100 ? 8966.4048 : 2982.2448);
    if (rerun) assert.ok(cost.expected.lowUsd < cost.expected.totalUsd && cost.expected.totalUsd < 40);
    else if (b100) {
      assert.ok(cost.expected.earlyStopAdjusted.highUsd < cost.expected.fullUse.highUsd);
      assert.equal(cost.expected.fullUse.turns, 1836);
      assert.ok(cost.expected.earlyStopAdjusted.turns < 1836);
    } else assert.ok(cost.expected.lowUsd > 28.58 && cost.expected.totalUsd < 32.01);
  }
  const seen = new Set();
  for (const shard of reviewed.shards) {
  const key = `${shard.model}/${shard.structure}`;
  if (seen.has(key)) continue;
  seen.add(key);
  const doc = JSON.parse(readFileSync(join(ws, shard.definitionPath), 'utf8')), definition = (runner?.parseGoalWorkflowSpec ?? parseGoalWorkflowSpec)(doc);
  const decl = definition.goal.authority.execution.requestPlan, raw = JSON.parse(readFileSync(join(ws, 'SHARD-PLAN.json'), 'utf8'));
  const sealed = raw.shards[shard.index - 1], runId = `pilot-run-${shard.index}`;
  const pinnedSource = p => ({ path: p.path, bytes: readFileSync(join(ws, p.path)), sha256: p.sha256 });
  const plan = compileScienceCodeToolsShardPlanV2(raw.table, shard.index, [pinnedSource(sealed.packet), pinnedSource(sealed.answerSchema)],
    { requestLimit: ceiling, requestsUsed: 0, generationsUsed: 0, generationLimit: 3, goalHeadroomRequests: 16, plannedGenerations: 1 });
  assert.equal(plan.planSha256, shard.planSha256);
  if (b100) assert.deepEqual(plan.frames.map(f => f.toolSlots), shard.structure === 'S0' ? [100] : [34, 33, 33]);
  assert.equal(Buffer.byteLength(plan.frames[0].prompt.text), plan.frames[0].prompt.bytes);
  const writes = definition.goal.authority.allowedPaths, reads = definition.goal.authority.referencePaths ?? [], inputs = [...writes, ...reads];
  assert.deepEqual(writes.map(p => p.split('/')[0]), ['work', 'work', 'work', '07h', '07h', '07h']);
  assert.equal(writes.some(p => p.startsWith('07h/candidate/')), false);
  assert.equal(reads.filter(p => p.startsWith('07h/candidate/')).length, 90);
  const capture = await (runner?.captureGoalExecutionInputs ?? captureGoalExecutionInputs)({ root: join(ws, `capture-${shard.index}`), owner: {}, ownerId: runId, epoch: 0, operationId: 'paid-op',
    expectedCandidateHash: 'b'.repeat(64), profileHash: 'c'.repeat(64), writePaths: writes, readPaths: reads,
    files: inputs.map(path => ({ path, bytes: readFileSync(join(ws, path)), mode: 0o644 })), assertSourceCurrent: () => {}, maxBytes: 8 * 1024 * 1024,
    requestPlan: plan, codeToolsHost: { definitionHash: goalHash(definition), imageId: CODE_TOOLS_IMAGE_ID, spec: decl.host } });
  const runDir = join(ws, '.pi', 'workflows', runId); await mkdir(runDir, { recursive: true, mode: 0o700 }); await chmod(runDir, 0o700);
  const rootBudget = createGoalRequestBudget(ceiling); for (let i = 0; i < 4; i++) rootBudget.reservePaidLaneFrame();
  // NUL exercises wire escaping. The B100 fixture stays within the decoded input cap across 100 commands. (The retired
  // usage-delta-v1 rerun kit never reaches the lane; usage-delta-v2 liveness and refusals are covered by the 'v2 live' tests.)
  const out = '\0'.repeat((b100 ? 3 : 20) * 1024), err = 'e'.repeat(4 * 1024);
  const docker = fakeDocker({ stdout: out + (b100 ? '' : 'O'), stderr: err + 'E' }), final = 'Not JSON at all';
  const { lane, calls } = fakeLane((turn, context) => {
    const prompt = context.messages[0].content, role = /^PWF-ACTOR: ([a-z-]+)/.exec(prompt)?.[1], frame = plan.frames.find(f => f.role === role);
    assert.ok(frame);
    assert.ok(prompt.includes(`at most ${slots} commands in total`));
    for (const from of frame.handoffsFrom) assert.ok(prompt.includes(`Answer from ${from}:\nanswer for ${from}`));
    const results = context.messages.filter(m => m.role === 'toolResult');
    if (results.length) assert.equal(results.at(-1).content[0].text, `exit; exit code: 0\n--- stdout ---\n${out}${b100 ? '' : '\n[truncated at 20480 bytes; read in smaller ranges]'}\n--- stderr ---\n${err}\n[truncated at 4096 bytes; read in smaller ranges]`);
    if (context.tools) return assistant('toolUse', [tool(`toolu_${turn}`, turn === 0 && !b100 ? 'a'.repeat(65_536) : 'printf test')]);
    assert.equal(results.length, frame.toolSlots);
    assert.match(context.messages.at(-1).content, /Command budget exhausted/);
    return assistant('stop', [{ type: 'text', text: role === plan.finalRole ? final : `answer for ${role}` }]);
  }, { model: shard.model, driftBody: body => { body.max_tokens = 64000; } });
  const runLive = () => (runner?.runWorkflowGoalCodeToolsLive ?? runWorkflowGoalCodeToolsLive)({ plan, spec: decl.host, capture, definition: definition.goal.authority.execution,
    definitionHash: goalHash(definition), approvedInputs: shard.codeTools.inputs, operationId: 'paid-op', runId, generation: 0, custodyRoot: join(runDir, 'goal-code-tools-paid-op'),
    rootBudget, viewedUsed: 4, deadline: performance.now() + (b100 ? 240_000 : 120_000), signal: new AbortController().signal, mayStart() {}, lane,
    docker: { dockerPath: '/fake/docker', endpoint: `unix://${ws}/docker.sock`, spawn: docker.spawn } });
  if (rerun) {
    await assert.rejects(runLive(), /CONTEXT_ESTIMATE_RETIRED/);
    assert.deepEqual([calls.length, docker.calls.length, existsSync(join(runDir, 'goal-code-tools-paid-op'))], [0, 0, false]);
    continue;
  }
  const summary = await runLive();
  assert.deepEqual([summary.status, summary.requests, summary.toolSlots], ['known', shard.codeTools.maxModelTurns, slots], JSON.stringify(summary));
  assert.equal(calls.length, shard.codeTools.maxModelTurns);
  assert.equal(docker.containers.size, 0);
  assert.equal(docker.calls.filter(c => c[0] === 'exec' && c.includes('90')).length, slots);
  const collected = await collectPilotAnswer(ws, runId);
  assert.deepEqual([collected.status, collected.text, collected.index], ['collected', final, shard.index]);
  if (!main) {
    const scored = scoreRaw07h(collected.text);
    assert.deepEqual([scored.status, scored.valid, scored.strictRawValid, scored.metrics], ['answer-invalid', false, false, null]);
  }
  }
  assert.equal(seen.size, main ? (rerun ? 2 : 6) : 4);
}

test('all four smoke structures: B30 streams, handoffs, runner custody and scoring bridge (offline)', { skip: !existsSync(REF) },
  t => run07hFakeLane(t));

async function isolatedMainFakeLane(t, b100 = false, rerun = false) {
  const isolated = await realpath(await mkdtemp(join(localTmp, 'code-main-test-only-')));
  t.after(async () => {
    const unlock = async dir => { await chmod(dir, 0o700); for (const e of await readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await unlock(join(dir, e.name)); };
    await unlock(isolated);
    await rm(isolated, { recursive: true, force: true });
  });
  const root = fileURLToPath(new URL('../../', import.meta.url));
  await cp(join(root, '.tmp/unit'), join(isolated, '.tmp/unit'), { recursive: true });
  await mkdir(join(isolated, 'tools/release/fixtures'), { recursive: true });
  for (const name of ['prepare-goal-codetools.mjs', 'code-main-07h-cost.mjs', 'code-main-07h-b100-cost.mjs', 'fixtures/code-main-07h-b30-usage.json',
    'code-main-07h-b100-rerun-cost.mjs', 'fixtures/code-main-07h-b100-rerun-usage.json',
    'score-code-tools-07h.mjs', 'code-tools-07h-fixtures.mjs'])
    await cp(join(root, 'tools/release', name), join(isolated, 'tools/release', name));
  await mkdir(join(isolated, 'docs/approvals'), { recursive: true });
  await mkdir(join(isolated, 'docs/qualification'));
  await cp(QDOC, join(isolated, 'docs/qualification/QUALIFICATION-20261202.json'));
  const original = await import('../../.tmp/unit/goal-code-tools-qualification-pins.js');
  const pins = { ...original.CODE_TOOLS_QUALIFICATION_PINS };
  for (const model of ['claude-opus-5-5', 'claude-haiku-5-5']) {
    const doc = JSON.parse(readFileSync(QDOC));
    doc.model = model;
    const bytes = JSON.stringify(doc).replaceAll('claude-sonnet-5-5', model), path = `docs/qualification/QUALIFICATION-${model}-20000101.json`;
    assert.throws(() => verifyCodeToolsQualificationDocument(Buffer.from(bytes), model), /QUALIFICATION_DOCUMENT/);
    await writeFile(join(isolated, path), bytes);
    pins[model] = { path, sha256: sha(bytes) };
  }
  // Replace only a disposable test checkout's built allowlist, never the production pins or live sign-in.
  await writeFile(join(isolated, '.tmp/unit/goal-code-tools-qualification-pins.js'), `export const CODE_TOOLS_ANTHROPIC_MODELS = ${JSON.stringify(original.CODE_TOOLS_ANTHROPIC_MODELS)};\nexport const CODE_TOOLS_SIGN_IN = ${JSON.stringify(original.CODE_TOOLS_SIGN_IN)};\nexport const CODE_TOOLS_QUALIFICATION_PINS = ${JSON.stringify(pins)};\nexport const isCodeToolsAnthropicModel = m => CODE_TOOLS_ANTHROPIC_MODELS.includes(m);\n`);
  const load = p => import(pathToFileURL(join(isolated, p)).href);
  const prepare = await load('tools/release/prepare-goal-codetools.mjs'), campaign = await load('.tmp/unit/goal-campaign.js');
  const runner = Object.assign({}, await load('.tmp/unit/goal-execution-code-tools-live.js'), await load('.tmp/unit/goal-execution-capture.js'),
    await load('.tmp/unit/goal-workflow-schema.js'));
  const scorer = await load('tools/release/score-code-tools-07h.mjs');
  await run07hFakeLane(t, { main: true, b100: b100 || rerun, rerun, prepare, campaign, runner, scorer,
    config: rerun ? prepare.B100_RERUN_CONFIG : b100 ? prepare.B100_CONFIG : prepare.MAIN_CONFIG, isolated });
}

test('main: 18 seeded shards, admission, shared consent and six fake-lane evidence/bridge collections', { skip: !existsSync(REF) },
  t => isolatedMainFakeLane(t));
test('B100 main: pending gate, 18 seeded shards and six full-budget fake-lane evidence/bridge collections',
  { skip: !existsSync(join(CODE_TOOLS_07H_ROOT, 'runtime/inputs/packet-B100.json')) }, t => isolatedMainFakeLane(t, true));
test('B100 rerun (consumed, usage-delta-v1): kit, pending gate and approval still verify; a new campaign or live run is refused',
  { skip: !existsSync(join(CODE_TOOLS_07H_ROOT, 'runtime/inputs/packet-B100.json')) }, t => isolatedMainFakeLane(t, false, true));

test('campaign paid cost of a v2 run: lane usage is priced; a zero-request stop is a known zero; UNKNOWN stays unknown', async t => {
  const { goalCampaignRunPaidCost, goalCampaignConsentedRunWorstMicros } = await import('../../.tmp/unit/goal-campaign.js');
  await mkdir(localTmp, { recursive: true });
  const cwd = await realpath(await mkdtemp(join(localTmp, 'code-cost-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const catalog = { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 };
  const write = async (runId, control) => {
    const dir = join(cwd, '.pi', 'workflows', runId, 'tasks', 'goal-task', 'goal-paid');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'r.json'), JSON.stringify({ schema: 'goal-paid-sources-receipt-v1', generation: 0,
      sources: [{ control, identity: { operationId: 'op' } }] }));
  };
  const summary = (requests, status = 'known') => ({ schema: 'goal-paid-code-tools-summary-v1', status, requests });
  await write('run-a', { phase: 'settled', outcome: 'known', summary: summary(2), extensionLane: { ledger: { used: 2, records: [
    { usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 } }, { usage: { input: 10, output: 10, cacheRead: 1000, cacheWrite: 1000 } }] } } });
  await write('run-z', { phase: 'settled', outcome: 'known', summary: summary(0, 'stopped'), extensionLane: { ledger: { used: 0, records: [] } } });
  await write('run-u', { phase: 'settled', outcome: 'known', summary: summary(1, 'unknown'), extensionLane: { ledger: { used: 1, records: [{ status: 'UNKNOWN' }] } } });
  assert.deepEqual(await goalCampaignRunPaidCost(cwd, 'run-a', catalog, 31), { known: true, micros: 2000 + 1000 + 20 + 100 + 200 + 4000, frames: 2 });
  assert.deepEqual(await goalCampaignRunPaidCost(cwd, 'run-z', catalog, 31), { known: true, micros: 0, frames: 0 });
  assert.equal((await goalCampaignRunPaidCost(cwd, 'run-u', catalog, 31)).known, false);
  assert.equal(goalCampaignConsentedRunWorstMicros({ costSha256: null, codeTools: { maxRunWorstMicros: 98_838_762 } }, null), 98_838_762);
  assert.equal(goalCampaignConsentedRunWorstMicros({ costSha256: null }, null), null);
});

test('integration r2 (A9R2-01): a v2 reattach re-read failure rides over only when the watchdog already holds the stop-intent', () => {
  const text = readFileSync(fileURLToPath(new URL('../../src/extension.ts', import.meta.url)), 'utf8');
  const start = text.indexOf('async checkObservedLiveRun(runId)');
  assert.ok(start > 0);
  const body = text.slice(start, text.indexOf('async idle(ms)', start));
  // Without watchdog state the read failure must propagate (the runner stops with the row open and the ID cancellable).
  assert.match(body, /if \(store\.consent\.binding\.codeTools && v2DeadlineStops\.has\(runId\)\) return null;/);
  assert.doesNotMatch(body, /if \(store\.consent\.binding\.codeTools\) return null;/);
  assert.match(body, /throw error;/);
});
