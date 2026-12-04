// FX/ID: module-private paid envelope qualification (phase B, R4). There is no paid
// screen any more; the same qualification refuses drift at driver entry. SOURCE-DERIVED transpile
// of the private nodes (no export/test hook). Sealed capture/profile are offline
// stand-ins keyed by an opaque handle; no network/model/credential/Docker.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { goalHash, goalWorkflowHash } from '../../.tmp/unit/goal-json.js';
import { goalRequestCostBoundMicros, GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE } from '../../.tmp/unit/goal-cost-bound.js';
import { isGoalPaidExtensionLaneProfile, goalPaidExtensionLaneProfileHash } from '../../.tmp/unit/goal-execution-extension-paid-lane.js';
import { requireInitialSdkFixture, initialSdkSkip, initialSdkTest as test } from './helpers/initial-sdk-lane.mjs';

const root = process.env.FX_ROOT ?? new URL('../../', import.meta.url).pathname;
const text = readFileSync(`${root}/src/goal-execution-native-factory.ts`, 'utf8');
const names = new Set(['fail', 'sealedPlanDigest', 'paidViewQualification', 'PAID_COST_QUALIFICATION',
  'runWorkflowGoalPaidFrames', 'paidRequestPlan', 'paidSourceControl']);
const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nameOf = n => n.name?.text ?? n.declarationList?.declarations?.[0]?.name?.text;
const nodes = ast.statements.filter(n => names.has(nameOf(n)));
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const sealed = new Map();
const lookup = h => { const v = sealed.get(h); if (!v) throw Error('Goal capture unknown handle'); return v; };
let mod;
try {
  mod = new Function('createHash', 'goalExecutionDockerInputs', 'goalExecutionCapturedSnapshot', 'goalNativeSdkProfileV3Hash', 'goalHash', 'goalWorkflowHash',
    'isGoalPaidExtensionLaneProfile', 'goalPaidExtensionLaneProfileHash', 'goalRequestCostBoundMicros', 'GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE', `${js}\nreturn { qualify: paidViewQualification, run: runWorkflowGoalPaidFrames, planSource: paidRequestPlan, sourceControl: paidSourceControl, digest: sealedPlanDigest };`)(
    createHash, h => lookup(h).docker, h => lookup(h).snapshot, p => goalWorkflowHash(p), goalHash, goalWorkflowHash,
    isGoalPaidExtensionLaneProfile, goalPaidExtensionLaneProfileHash, goalRequestCostBoundMicros, GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE);
} catch (error) { mod = { missing: String(error) }; }
const need = () => assert.ok(mod.qualify, `private producer missing: ${mod.missing ?? ''} (found ${[...nodes.map(nameOf)]})`);

const packet = 'code-07h/inputs/packet-B30.json';
const src = initialSdkSkip ? undefined : (() => {
  const REPO = requireInitialSdkFixture('analyzeRepo');
  const CODE = `${REPO}/reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1/runtime`;
  const bundle = JSON.parse(readFileSync(`${CODE}/BUNDLE.json`, 'utf8'));
  return { path: packet, sha256: bundle.files['inputs/packet-B30.json'], bytes: readFileSync(`${CODE}/inputs/packet-B30.json`) };
})();
const MAX_PROMPT = 1 << 20;
const plan = initialSdkSkip ? undefined : compileScienceRequestPlanV1({ approvalId: 'smoke:owner-separate', mode: 'smoke', seed: 1, maxPromptBytes: MAX_PROMPT,
  budget: { requestLimit: 80, generationLimit: 10, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 },
  profiles: [{ id: 'luna-low', provider: 'openai-codex', model: 'gpt-6-luna', effort: 'low' }], sources: [src],
  tasks: [{ id: 'code-07h', kind: 'code-packet', packetPath: packet }], structures: ['CP'], repetitions: 1 });
if (!initialSdkSkip) { assert.equal(plan.ok, true); assert.equal(plan.frames.length, 2); }

const H = c => c.repeat(64);
const profile = () => ({ schema: 'goal-native-sdk-profile-v3', bindings: [{ id: 'luna-low',
  model: { api: 'openai-codex-responses', provider: 'openai-codex', id: 'gpt-6-luna', baseUrl: 'https://chatgpt.com/backend-api',
    thinkingLevelMap: { low: 'low' }, cost: { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0, tiers: [{ input: 2.5, output: 15, cacheRead: 0, cacheWrite: 0, inputTokensAbove: 272000 }] } },
  options: { maxTokens: 4096, reasoning: 'low', transport: 'sse' } }] });
const campaign = { schema: 'goal-campaign-plan-v1', inputPaths: [packet, 'score.mjs'],
  profiles: [{ id: 'luna-low', provider: 'openai-codex', model: 'gpt-6-luna', effort: 'low' }],
  cells: [{ id: 'c1', task: 'code-07h', taskKind: 'code', structure: 'CP', repeats: 1,
    agents: [{ id: 'producer', role: 'producer', profileId: 'luna-low', after: [], requests: 1, tokens: 4096, tools: 0, seconds: 60 },
      { id: 'challenger', role: 'challenger', profileId: 'luna-low', after: ['producer'], requests: 1, tokens: 4096, tools: 0, seconds: 60 }],
    requestsPerTrial: 2, tokensPerTrial: 8192, toolsPerTrial: 0, secondsPerTrial: 120 }],
  protocol: { seed: '1', trialOrder: ['c1-r1'], trialsPerJob: 1, concurrency: 1, scorerPath: 'score.mjs', primaryScore: 'p',
    secondaryScore: 's', formatFailure: 'f', infrastructureFailure: 'i', dataDisclosure: 'd', tokenAccounting: 'input-output-cache',
    unknown: 'stop-without-retry', replay: 'forbidden' } };
const nativePlan = { declaration: { campaign } };
const context = { goalName: 'G', objective: 'O', definitionHash: H('d'),
  execution: { imageId: `sha256:${H('e')}`, planPath: 'plan.json', limits: { outputBytes: 1 << 20 } } };
function seal({ prof = profile(), sealedPlan = plan, manifest = H('b') } = {}) {
  const handle = Object.freeze({});
  const planHash = mod.digest ? mod.digest(sealedPlan) : '';
  const commitment = { profileHash: goalWorkflowHash(prof), manifestSha256: manifest,
    files: [{ path: packet, bytes: src.bytes.length, sha256: src.sha256, mode: 0o644 }, { path: 'score.mjs', bytes: 1, sha256: H('a'), mode: 0o644 }],
    requestPlan: { hash: planHash, planSha256: sealedPlan.planSha256, label: sealedPlan.label, requests: sealedPlan.frames.length, refusal: null } };
  const snapshot = { candidateHash: H('c'), profileHash: commitment.profileHash, snapshotHash: goalHash(commitment) };
  sealed.set(handle, { snapshot, docker: { commitment, expectedManifestSha256: manifest, requestPlan: sealedPlan } });
  return { handle, prof, commitment, snapshot };
}
const build = (s, { fresh = context, prof = s.prof, max = 80 } = {}) => mod.qualify(context, fresh, s.handle, nativePlan, prof, max, max);

test('FX-1 envelope qualification fields equal sealed/original values', () => {
  need(); const s = seal(), parsed = build(s);
  assert.ok(Object.isFrozen(parsed));
  assert.equal(parsed.imageId, context.execution.imageId, 'image = consented definition image (Docker runner pin)');
  assert.equal(parsed.bundleHash, s.commitment.manifestSha256, 'bundle = sealed manifest digest');
  const [p] = parsed.profiles;
  assert.equal(p.endpoint, 'https://chatgpt.com/backend-api', 'endpoint = binding baseUrl (registry-pinned)');
  assert.equal(p.wireEffort, 'low');
  const b = s.prof.bindings[0];
  const shape = goalWorkflowHash({ schema: 'goal-paid-request-shape-v1', planSha256: plan.planSha256, api: b.model.api, provider: 'openai-codex',
    model: 'gpt-6-luna', endpoint: p.endpoint, options: b.options, maxPromptBytes: MAX_PROMPT,
    frames: plan.frames.map(f => ({ index: f.index, role: f.role, roleRequest: f.roleRequest, kind: f.prompt.kind, sha256: f.prompt.sha256 ?? null,
      bytes: f.prompt.bytes ?? null, framingId: f.prompt.framingId, placeholders: f.prompt.placeholders ?? [] })) });
  assert.equal(p.requestShapeHash, shape, 'request shape = digest of the sealed frames + binding');
  assert.deepEqual(parsed.caps, { trials: 1, requests: 2, tokens: 8192, tools: 0, concurrency: 1, remainingGoalRequests: 80, outputBytes: 1 << 20 });
  assert.equal(parsed.cost.estimatedMaximumMicros, Math.ceil(2 * ((MAX_PROMPT + 8192) * 5 + 4096 * 15)), 'IH true bound: (prompt + framing) x max(2x top input) + maxTokens x top output, per sealed frame');
});
test('FX-2 cost is labelled as an estimate', () => {
  need(); const q = build(seal());
  assert.match(q.cost.qualification, /^estimate/); assert.match(q.cost.basis, /^estimate:/);
});
test('FX-3 any drift throws (phase B then refuses before fixed ports: zero reservations, nothing asked)', () => {
  need();
  const drift = [
    ['profile', () => { const s = seal(); const p = profile(); p.bindings[0].options.maxTokens = 8192; return build(s, { prof: p }); }, /PROFILE_DRIFT/],
    ['definition', () => build(seal(), { fresh: { ...context, definitionHash: H('9') } }), /DEFINITION_DRIFT/],
    ['image', () => build(seal(), { fresh: { ...context, execution: { ...context.execution, imageId: 'alpine:latest' } } }), /DEFINITION_DRIFT/],
    ['plan bytes', () => { const s = seal(); lookup(s.handle).docker.requestPlan = { ...plan, frames: plan.frames.slice(0, 1) }; return build(s); }, /PLAN_DRIFT/],
    ['manifest', () => { const s = seal(); lookup(s.handle).docker.expectedManifestSha256 = H('7'); return build(s); }, /BUNDLE_DRIFT/],
    ['no plan', () => { const s = seal(); delete lookup(s.handle).docker.commitment.requestPlan; return build(s); }, /PLAN_DRIFT/],
    ['endpoint', () => { const p = profile(); p.bindings[0].model.baseUrl = 'http://127.0.0.1:8080'; return build(seal({ prof: p })); }, /ENDPOINT_UNQUALIFIED/],
    ['binding', () => { const p = profile(); p.bindings[0].options.reasoning = 'high'; return build(seal({ prof: p })); }, /BINDING_UNQUALIFIED/],
    ['cost', () => { const p = profile(); delete p.bindings[0].model.cost; return build(seal({ prof: p })); }, /COST_UNQUALIFIED/],
    ['caps', () => build(seal(), { max: 1 }), /EXCEEDS_CAPS/],
  ];
  for (const [label, fn, code] of drift) assert.throws(fn, code, label);
  const driver = text.slice(text.indexOf('async driver({ request, capture, grant, signal })'));
  assert.match(driver, /try \{ paidViewQualification\([^]*?catch \(error\) \{ fail\(`PAID_FRAME_OUTSIDE_CONSENT:/, 'qualification failure => refusal');
  assert.ok(driver.indexOf('paidViewQualification(') < driver.indexOf('ports = produceWorkflowGoalPaidFixedPorts(lifetime)'), 'before any port/reservation');
  assert.ok(!/paidViewQualification\?:|q\.caps as object\)/.test(text), 'no caller-DTO qualification');
});
test('FX-4 consent -> release -> runner executes the 2 sealed frames with a fake provider and publishes sources', async () => {
  need(); const s = seal(), q = build(s);
  const release = { snapshotHash: s.snapshot.snapshotHash, planHash: s.commitment.requestPlan.hash };
  const sourcePlan = mod.planSource(s.handle, release);
  assert.equal(sourcePlan.planSha256, plan.planSha256, 'runner uses the SAME sealed plan the qualification hashed');
  const sent = [];
  const out = await mod.run({ plan: sourcePlan, maximumRequests: q.caps.remainingGoalRequests, bindingId: 'luna-low', deadline: 1e15,
    async execute(req) { sent.push(req); const prompt = req.context.messages[0].content;
      return { result: { disposition: 'known', sdk: { message: { content: [{ type: 'text', text: `FAKE(${prompt.length})` }] } } }, receipt: { id: req.id } }; },
    mayStart() {}, progress() {} });
  assert.equal(sent.length, 2); assert.equal(out.kind, 'known');
  assert.equal(createHash('sha256').update(sent[0].context.messages[0].content).digest('hex'), plan.frames[0].prompt.sha256, 'frame 0 = shape-hashed sha');
  const records = out.records.map(r => ({ index: r.index, role: r.role, requestId: r.requestId, disposition: r.disposition, finalSha256: r.finalSha256, finalBytes: r.finalBytes }));
  const control = mod.sourceControl({ operationId: 'paid-op', status: { phase: 'settled' },
    summary: { result: { kind: 'known', output: { schema: 'goal-paid-summary-v1', status: 'paid-frames-known', records, planSha256: out.planSha256 } } } });
  assert.equal(control.schema, 'goal-paid-sources-v1'); assert.equal(control.outcome, 'known');
  assert.equal(control.summary.records.length, 2); assert.equal(control.summary.planSha256, plan.planSha256);
  assert.equal(mod.planSource(s.handle, { ...release, planHash: H('0') }).code, 'plan-release-mismatch', 'foreign release refuses whole plan');
});
