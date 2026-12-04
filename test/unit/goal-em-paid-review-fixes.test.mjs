// EM: regression tests for the independent review findings F1/F2/F3/F8/F9 of the EK paid chain.
// EK: the paid request plan is compiled at SEALING from the consented Goal
// definition's declaration over captured bytes, stored in the private sealed
// capture, covered by snapshotHash, and committed to by the paid release record.
// SOURCE-DERIVED transpile of private nodes (no export/test hook). Real capture
// module and real compiler; the kernel stand-in models the ORIGINAL V3 order with
// an offline credential-less auth. No network/model/credential/paid call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, chmodSync, lstatSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { captureGoalExecutionInputs, goalExecutionDockerInputs, goalExecutionCapturedSnapshot } from '../../.tmp/unit/goal-execution-capture.js';
import { parseGoalExecutionAuthority } from '../../.tmp/unit/goal-execution-policy.js';
import { goalHash } from '../../.tmp/unit/goal-json.js';
import { requireInitialSdkFixture, initialSdkSkip, initialSdkTest } from './helpers/initial-sdk-lane.mjs';

function extract(file, names) {
  const text = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');
  const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const nodes = ast.statements.filter(n => names.includes(n.name?.text));
  assert.equal(nodes.length, names.length, file);
  return { text, js: ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText };
}
const factory = extract('goal-execution-native-factory.ts', ['fail', 'runWorkflowGoalPaidFrames', 'paidRequestPlan', 'sealedPlanDigest', 'paidPlanBinding', 'paidPlanBudgetCurrent']);
const bind = (docker, snapshot) => new Function('createHash', 'goalExecutionDockerInputs', 'goalExecutionCapturedSnapshot',
  `${factory.js}\nreturn { run: runWorkflowGoalPaidFrames, planSource: paidRequestPlan, digest: sealedPlanDigest, planBinding: paidPlanBinding, budgetCurrent: paidPlanBudgetCurrent };`)(createHash, docker, snapshot);
const { run, planSource, digest, planBinding, budgetCurrent } = bind(goalExecutionDockerInputs, goalExecutionCapturedSnapshot);
const runtime = extract('goal-workflow-runtime.ts', ['sealWorkflowGoalRequestPlan']);
const seal = new Function('compileScienceRequestPlanV1', `${runtime.js}\nreturn sealWorkflowGoalRequestPlan;`)(compileScienceRequestPlanV1);

const PACKET = 'code-07h/inputs/packet-B30.json';
const { packetBytes, SHA } = initialSdkSkip ? {} : (() => {
  const CODE = requireInitialSdkFixture('codePythonRuntime');
  const bundle = JSON.parse(readFileSync(`${CODE}/BUNDLE.json`, 'utf8'));
  return { packetBytes: readFileSync(`${CODE}/inputs/packet-B30.json`), SHA: bundle.files['inputs/packet-B30.json'] };
})();
// The consented Goal definition's declaration (same shape the /workflow goal author writes).
const declaration = { mode: 'smoke', approvalId: 'smoke:owner-separate', seed: 1, maxPromptBytes: 1 << 20, repetitions: 1, structures: ['CP'],
  profiles: [{ id: 'luna-low', provider: 'openai-codex', model: 'gpt-6-luna', effort: 'low' }],
  tasks: [{ id: 'code-07h', kind: 'code-packet', packetPath: PACKET }], sources: [{ path: PACKET, sha256: SHA }],
  goalHeadroomRequests: 0, generationLimit: 10, plannedGenerations: 1 };
const execution = { profile: 'campaign-python-v1', imageId: `sha256:${'1'.repeat(64)}`, planPath: 'work/PLAN.json', runnerPath: 'work/run.py',
  offlineTestPath: 'work/test.py', paidApproval: 'required', limits: { jobs: 1, jobTimeoutMs: 60000, memoryMiB: 256, pids: 32, scratchMiB: 16,
    inputBytes: 1 << 20, outputBytes: 1 << 20, campaignRequests: 2, outputTokensPerRequest: 256, campaignConcurrency: 1, trials: 1 } };
const ALLOWED = ['work/PLAN.json', 'work/run.py', 'work/test.py', PACKET];
const files = [{ path: PACKET, bytes: packetBytes, mode: 0o644 }];

function cleanup(path) {
  if (!existsSync(path)) return;
  const writable = d => { const i = lstatSync(d); if (!i.isDirectory() || i.isSymbolicLink()) return; chmodSync(d, 0o700); for (const n of readdirSync(d)) writable(join(d, n)); };
  writable(path); rmSync(path, { recursive: true, force: true });
}
async function sealed(t, requestPlan, operationId = 'op-ek') {
  mkdirSync('.tmp', { recursive: true });
  const parent = realpathSync(mkdtempSync(join(resolve('.tmp'), 'ek-capture-'))); t.after(() => cleanup(parent));
  const owner = {};
  return captureGoalExecutionInputs({ root: join(parent, 'inputs'), owner, ownerId: 'ek-host', epoch: 0, operationId,
    expectedCandidateHash: 'a'.repeat(64), profileHash: 'b'.repeat(64), writePaths: [PACKET], readPaths: [], maxBytes: 1 << 20, files,
    assertSourceCurrent() {}, ...(requestPlan === undefined ? {} : { requestPlan }) });
}
function kernel(auth = 'refuse') {
  const ledger = [], calls = [];
  return { ledger, calls, async execute(req) {
    calls.push(['execute', req.id]); ledger.push({ id: req.id, state: 'reserved' }); calls.push('reserve');
    if (auth === 'refuse') { calls.push('auth-refused'); ledger.at(-1).state = 'reserved/unknown'; throw Error('Goal original SDK credential unavailable'); }
    calls.push('wire'); ledger.at(-1).state = 'settled';
    return { result: { disposition: 'known', sdk: { message: { content: [{ type: 'text', text: 'OUT' }] } } }, receipt: {} };
  } };
}
const releaseOf = capture => ({ snapshotHash: goalExecutionCapturedSnapshot(capture).snapshotHash,
  planHash: goalExecutionDockerInputs(capture).commitment.requestPlan?.hash ?? null });


const factorySource = readFileSync(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
const driverText = factorySource.slice(factorySource.indexOf('async driver({ request, capture, grant, signal })'), factorySource.indexOf('void controllerOpening.catch'));
const binding = (over = {}) => ({ id: 'luna-low', model: { provider: 'openai-codex', id: 'gpt-6-luna' }, options: { reasoning: 'low', maxTokens: 256 }, ...over });

initialSdkTest('EM-F1 plan-declared provider/model/effort must equal the actual binding; maxTokens bounded by the consented per-request cap', () => {
  const plan = seal(declaration, files, { cap: 2, used: 0, generationsUsed: 0 });
  assert.equal(planBinding(plan, [binding()], 256), 'luna-low');
  assert.throws(() => planBinding(plan, [binding({ model: { provider: 'openai-codex', id: 'gpt-6-expensive' } })], 256), /PAID_PLAN_BINDING_MISMATCH/);
  assert.throws(() => planBinding(plan, [binding({ model: { provider: 'other', id: 'gpt-6-luna' } })], 256), /PAID_PLAN_BINDING_MISMATCH/);
  assert.throws(() => planBinding(plan, [binding({ options: { reasoning: 'high', maxTokens: 256 } })], 256), /PAID_PLAN_BINDING_MISMATCH/);
  assert.throws(() => planBinding(plan, [binding({ options: { maxTokens: 256 } })], 256), /PAID_PLAN_BINDING_MISMATCH/, 'absent reasoning is off, not low');
  assert.throws(() => planBinding(plan, [binding({ options: { reasoning: 'low', maxTokens: 257 } })], 256), /PAID_BINDING_MAX_TOKENS/);
  assert.throws(() => planBinding(plan, [binding({ options: { reasoning: 'low' } })], 256), /PAID_BINDING_MAX_TOKENS/, 'SDK default maxTokens is not bounded');
  assert.throws(() => planBinding(plan, [binding(), binding()], 256), /PAID_SINGLE_BINDING_REQUIRED/);
  assert.throws(() => planBinding(seal(declaration, files, undefined), [binding()], 256), /PAID_PLAN_REFUSED:budget-unknown/);
});

initialSdkTest('EM-F2 sealed plan/commitment carry no volatile used count; frame-0 recheck of used+planned+headroom against the limit', async t => {
  const a = seal(declaration, files, { cap: 4, used: 0, generationsUsed: 0 }), b = seal(declaration, files, { cap: 4, used: 1, generationsUsed: 0 });
  assert.equal(a.ok, true); assert.equal(b.ok, true);
  assert.deepEqual(a, b, 'a settled ordinary request between captures must not change the sealed plan');
  const ca = await sealed(t, a), cb = await sealed(t, b);
  assert.equal(goalExecutionCapturedSnapshot(ca).snapshotHash, goalExecutionCapturedSnapshot(cb).snapshotHash, 'release snapshot stable');
  assert.equal(budgetCurrent(a, 2, 4), undefined);
  assert.throws(() => budgetCurrent(a, 3, 4), /PAID_PLAN_BUDGET_EXCEEDED/);
  assert.throws(() => budgetCurrent(a, 0, 1), /PAID_PLAN_BUDGET_EXCEEDED/, 'current limit below sealed planned');
  assert.throws(() => budgetCurrent(a, 0, 5), /PAID_PLAN_BUDGET_EXCEEDED/, 'current limit may not exceed the sealed limit');
  assert.throws(() => budgetCurrent(a, -1, 4), /PAID_PLAN_BUDGET_UNKNOWN/);
});

test('EM-F3/F8 driver fixes the deadline at entry and refuses plan/binding/budget BEFORE opening the wire', () => {
  const at = s => { const i = driverText.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at('const entered = performance.now()') < at('loadGoalExecutionRunnerProtocol('), 'deadline anchor precedes preparation');
  assert.match(driverText, /deadline: entered \+ context\.execution\.limits\.jobTimeoutMs - 1_000/);
  assert.ok(at('paidRequestPlan(capture, released)') < at('ports.wire('));
  assert.ok(at('paidPlanBinding(') < at('ports.wire('));
  assert.ok(at('paidPlanBudgetCurrent(') < at('ports.wire('));
});

initialSdkTest('EM-F9 plan provider/model/effort/approvalId text admits only [A-Za-z0-9:._/-] (no consent-line forgery)', () => {
  for (const bad of ['luna\nApproved: yes', 'a b', 'x\u001b[2J', 'm\u2028n'])
    assert.throws(() => parseGoalExecutionAuthority({ ...execution, requestPlan: { ...declaration, profiles: [{ ...declaration.profiles[0], model: bad }] } }, ALLOWED), /model invalid/);
  assert.throws(() => parseGoalExecutionAuthority({ ...execution, requestPlan: { ...declaration, approvalId: 'smoke:x\nOK' } }, ALLOWED), /approvalId invalid/);
  assert.equal(parseGoalExecutionAuthority({ ...execution, requestPlan: declaration }, ALLOWED).requestPlan.profiles[0].model, 'gpt-6-luna');
});
