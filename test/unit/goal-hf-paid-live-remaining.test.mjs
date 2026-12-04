// HF: paid smoke he showed "15 requests remain" after 4 orchestration (Opus) requests were already
// reserved in the whole-Goal Root ledger. The paid ceiling must be the LIVE remainder of the SAME ledger
// the http-send/stream-call ceiling counters write, and the paid release binds that count (ID: no paid
// screen; anything consumed after staging is a refusal, never a question).
// Setup is the FX source-derived transpile of the private producers. Offline only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { goalRequestCostBoundMicros, GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE } from '../../.tmp/unit/goal-cost-bound.js';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { goalHash, goalWorkflowHash } from '../../.tmp/unit/goal-json.js';
import { isGoalPaidExtensionLaneProfile, goalPaidExtensionLaneProfileHash } from '../../.tmp/unit/goal-execution-extension-paid-lane.js';
import { requireInitialSdkFixture, initialSdkSkip, initialSdkTest } from './helpers/initial-sdk-lane.mjs';

const root = process.env.FX_ROOT ?? new URL('../../', import.meta.url).pathname;
const text = readFileSync(`${root}/src/goal-execution-native-factory.ts`, 'utf8');
const names = new Set(['fail', 'sealedPlanDigest', 'paidViewQualification', 'PAID_COST_QUALIFICATION',
  'runWorkflowGoalPaidFrames', 'paidRequestPlan', 'paidSourceControl', 'PAID_ROOT_REQUEST_LEDGER', 'paidLiveRequestCeiling', 'paidRequestsUnchangedSinceView']);
const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nameOf = n => n.name?.text ?? n.declarationList?.declarations?.[0]?.name?.text;
const nodes = ast.statements.filter(n => names.has(nameOf(n)));
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const sealed = new Map();
const lookup = h => { const v = sealed.get(h); if (!v) throw Error('Goal capture unknown handle'); return v; };
let mod;
try {
  mod = new Function('createHash', 'goalExecutionDockerInputs', 'goalExecutionCapturedSnapshot', 'goalNativeSdkProfileV3Hash', 'goalHash', 'goalWorkflowHash',
    'isGoalPaidExtensionLaneProfile', 'goalPaidExtensionLaneProfileHash', 'goalRequestCostBoundMicros', 'GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE', `${js}\nreturn { qualify: paidViewQualification, run: runWorkflowGoalPaidFrames, planSource: paidRequestPlan, sourceControl: paidSourceControl, digest: sealedPlanDigest, ceiling: typeof paidLiveRequestCeiling === 'function' ? paidLiveRequestCeiling : undefined, unchanged: typeof paidRequestsUnchangedSinceView === 'function' ? paidRequestsUnchangedSinceView : undefined };`)(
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
const build = (s, { fresh = context, prof = s.prof, max = 80, remaining = max } = {}) => mod.qualify(context, fresh, s.handle, nativePlan, prof, max, remaining);

import { createGoalRequestBudget } from '../../.tmp/unit/workflow-goal-workspace-tools.js';

const LIMITS = { requestCap: 15, campaignRequests: 15 };
// Real Root-ledger object (createGoalRequestBudget): ceilingSnapshot().used = records.size, the same count
// settledRequestCount() returns once settled (what workflowGoalHostExecutionBudgetSnapshot reports as used).
function realLedger() { const budget = createGoalRequestBudget(15); assert.equal(budget.ceilingSnapshot().used, 0); return { budget }; }

initialSdkTest('HF-1 orchestration requests consumed before the paid frames are subtracted (live remaining = 11, not 15)', () => {
  need(); assert.ok(mod.ceiling, 'paidLiveRequestCeiling missing (static seal-time cap still used)');
  const live = mod.ceiling(LIMITS, { cap: 15, used: 4, remaining: 11 });
  assert.deepEqual({ ...live }, { used: 4, remaining: 11, maximumRequests: 11 });
  const s = seal(), q = build(s, { max: live.maximumRequests, remaining: live.remaining });
  assert.equal(q.caps.remainingGoalRequests, 11);
});

initialSdkTest('HF-2 qualification refuses a sealed ceiling larger than the live remainder (old static-cap behaviour)', () => {
  need(); const s = seal();
  assert.throws(() => build(s, { max: 15, remaining: 11 }), /PAID_VIEW_CEILING_EXCEEDS_REMAINING/);
  assert.throws(() => build(s, { max: 15, remaining: null }), /PAID_VIEW_CEILING_EXCEEDS_REMAINING/);
});

test('HF-3 exhausted / inconsistent ledger refuses; ceiling never exceeds cap/campaign/80', () => {
  need(); assert.ok(mod.ceiling);
  assert.throws(() => mod.ceiling(LIMITS, { cap: 15, used: 15, remaining: 0 }), /PAID_GOAL_REQUESTS_EXHAUSTED/);
  assert.throws(() => mod.ceiling(LIMITS, { cap: 15, used: 4, remaining: 15 }), /ACCOUNTING_UNKNOWN/);
  assert.throws(() => mod.ceiling(LIMITS, { cap: 20, used: 4, remaining: 16 }), /ACCOUNTING_UNKNOWN/);
  assert.throws(() => mod.ceiling(LIMITS, { cap: 15, used: null, remaining: 15 }), /ACCOUNTING_UNKNOWN/);
  assert.equal(mod.ceiling({ requestCap: 15, campaignRequests: 6 }, { cap: 15, used: 4, remaining: 11 }).maximumRequests, 6);
  assert.equal(mod.ceiling({ requestCap: 15, campaignRequests: 15 }, { cap: 15, used: 0, remaining: 15 }).maximumRequests, 15);
});

test('B100 native phase A/B uses the sealed code-tools Root ceiling without extending the legacy ceiling', () => {
  need();
  const budget = { cap: 150, used: 4, remaining: 146 }, limits = { requestCap: 150, campaignRequests: 150 };
  assert.equal(mod.ceiling(limits, budget).maximumRequests, 80);
  assert.equal(mod.ceiling({ ...limits, rootLedgerCeiling: 150 }, budget).maximumRequests, 146);
  const body = text.slice(text.indexOf('function reserveWorkflowGoalPaidNativeFactory'));
  assert.match(body, /codeToolsDecl\?\.limits\?\.toolBudget === 100 \? scienceCodeToolsRequestCeiling\(codeToolsDecl\.limits\) : PAID_ROOT_REQUEST_LEDGER/);
  assert.equal(body.match(/paidLiveRequestCeiling\(requestLimits,/g)?.length, 2);
});

test('HF-4 release binds the staged count: any request consumed after staging refuses before reservation', async () => {
  need(); assert.ok(mod.unchanged);
  const { budget } = realLedger();
  // Live ledger from the real budget object (ceilingSnapshot = records.size, same as settledRequestCount).
  const atStage = { used: budget.ceilingSnapshot().used };
  assert.doesNotThrow(() => mod.unchanged(atStage, budget.ceilingSnapshot().used));
  assert.throws(() => mod.unchanged(atStage, atStage.used + 1), /PAID_GOAL_REQUESTS_CONSUMED_AFTER_VIEW/);
  assert.throws(() => mod.unchanged(undefined, 0), /PAID_GOAL_REQUESTS_CONSUMED_AFTER_VIEW/);
  assert.throws(() => mod.unchanged(atStage, null), /PAID_GOAL_REQUESTS_CONSUMED_AFTER_VIEW/);
});

test('HF-5 factory wiring: stage, release and driver all read the live Root ledger (no static paid cap)', () => {
  const body = text.slice(text.indexOf('function reserveWorkflowGoalPaidNativeFactory'));
  assert.doesNotMatch(body, /const maximumRequests = Math\.min\(context\.requestCap/, 'static seal-time cap removed');
  const stage = body.slice(body.indexOf('stageGeneration('));
  assert.ok(stage.indexOf('paidLiveRequestCeiling(') > 0 && stage.indexOf('paidLiveRequestCeiling(') < stage.indexOf('paidExtensionPhaseA('),
    'staged lane ceiling derives from the live ledger');
  const release = body.slice(body.indexOf('assertPaidAuthority('), body.indexOf('async driver('));
  assert.match(release, /paidRequestsUnchangedSinceView\(entry\.requestLedger, workflowGoalHostRequestBudget\(lifetime\)\.ceilingSnapshot\(\)\.used\)/);
  const driver = body.slice(body.indexOf('async driver('));
  const phaseB = driver.indexOf('paidRequestsUnchangedSinceView(entry.requestLedger, ledger.used)');
  assert.ok(phaseB > 0 && driver.indexOf('workflowGoalHostExecutionBudgetSnapshot(lifetime)') < phaseB, 'phase B reads the live ledger');
  assert.match(driver, /maximumRequests, ledger\.remaining\)/);
  const recheck = driver.indexOf('paidRequestsUnchangedSinceView(entry.requestLedger, budget.used)');
  assert.ok(recheck > 0 && recheck < driver.indexOf('paidExtensionLanePort(bindingId)') && recheck < driver.indexOf('runWorkflowGoalPaidFrames({'),
    're-check precedes lane open and every frame reservation');
});
