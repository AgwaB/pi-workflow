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
import { GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH } from '../../.tmp/unit/goal-request-ceiling.js';
import { requireInitialSdkFixture, initialSdkSkip, initialSdkTest } from './helpers/initial-sdk-lane.mjs';

function extract(file, names) {
  const text = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');
  const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const nodes = ast.statements.filter(n => names.includes(n.name?.text));
  assert.equal(nodes.length, names.length, file);
  return { text, js: ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText };
}
const factory = extract('goal-execution-native-factory.ts', ['fail', 'runWorkflowGoalPaidFrames', 'paidRequestPlan', 'sealedPlanDigest']);
const bind = (docker, snapshot) => new Function('createHash', 'goalExecutionDockerInputs', 'goalExecutionCapturedSnapshot',
  `${factory.js}\nreturn { run: runWorkflowGoalPaidFrames, planSource: paidRequestPlan, digest: sealedPlanDigest };`)(createHash, docker, snapshot);
const { run, planSource, digest } = bind(goalExecutionDockerInputs, goalExecutionCapturedSnapshot);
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

initialSdkTest('EK-1 declaration is part of the consented definition; paid-only; sources must be admitted and sha-pinned', () => {
  const parsed = parseGoalExecutionAuthority({ ...execution, requestPlan: declaration }, ALLOWED);
  assert.equal(parsed.requestPlan.mode, 'smoke'); assert.ok(Object.isFrozen(parsed.requestPlan));
  assert.equal(parseGoalExecutionAuthority(execution, ALLOWED).requestPlan, undefined, 'definitions without a plan stay plan-less');
  assert.notEqual(goalHash({ execution: parsed }), goalHash({ execution: parseGoalExecutionAuthority(execution, ALLOWED) }), 'definitionHash covers the plan');
  assert.throws(() => parseGoalExecutionAuthority({ ...execution, mode: 'offline-only', requestPlan: declaration }, ALLOWED), /paid-only/);
  assert.throws(() => parseGoalExecutionAuthority({ ...execution, requestPlan: declaration }, ALLOWED.slice(0, 3)), /admitted candidate path/);
  assert.throws(() => parseGoalExecutionAuthority({ ...execution, requestPlan: { ...declaration, approvalId: 'owner' } }, ALLOWED), /smoke: approval/);
  assert.throws(() => parseGoalExecutionAuthority({ ...execution, requestPlan: { ...declaration, sources: [{ path: PACKET }] } }, ALLOWED), /exactly/);
});

initialSdkTest('EK-2 sealing compiles ONLY from declaration + captured bytes; UNKNOWN/missing/mismatch become sealed refusals', () => {
  const plan = seal(declaration, files, { cap: 2, used: 0, generationsUsed: 0 });
  assert.equal(plan.ok, true); assert.equal(plan.label, 'smoke-non-scientific'); assert.equal(plan.frames.length, 2);
  const direct = compileScienceRequestPlanV1({ ...declaration, sources: [{ path: PACKET, sha256: SHA, bytes: packetBytes }],
    budget: { requestLimit: 2, generationLimit: 10, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 } });
  assert.deepEqual(plan, direct, 'no other plan source'); assert.equal(plan.planSha256, '6dca23f962d6eff3ad744beea25dcb9f6d5340c5b966ce1a7f070af1e73d35a0'); // EM-F2: no volatile used count; EN-F5: sealed prompt limits in the body.
  assert.equal(plan.frames[0].prompt.sha256.slice(0, 8), 'e80c4117'); assert.equal(plan.frames[1].prompt.sha256.slice(0, 8), 'c7543d9f');
  assert.equal(seal(declaration, files, undefined).code, 'budget-unknown');
  assert.equal(seal(declaration, files, { cap: 2, used: 1, generationsUsed: 0 }).code, 'requests-exceed');
  assert.equal(seal(declaration, [], { cap: 2, used: 0, generationsUsed: 0 }).code, 'source-not-captured');
  assert.equal(seal(declaration, [{ ...files[0], bytes: Buffer.concat([packetBytes, Buffer.from(' ')]) }], { cap: 2, used: 0, generationsUsed: 0 }).code, 'source-hash-mismatch');
});

initialSdkTest('EK-3 plan stored in the private sealed capture; digest joins the commitment and snapshotHash; no plan = unchanged commitment', async t => {
  const plan = seal(declaration, files, { cap: 2, used: 0, generationsUsed: 0 });
  const withPlan = await sealed(t, plan), without = await sealed(t);
  const a = goalExecutionDockerInputs(withPlan), b = goalExecutionDockerInputs(without);
  assert.deepEqual(a.requestPlan, plan); assert.ok(Object.isFrozen(a.requestPlan.frames[0].prompt));
  assert.deepEqual(a.commitment.requestPlan, { hash: digest(plan), planSha256: plan.planSha256, label: 'smoke-non-scientific', requests: 2, refusal: null,
    budgetNoteTemplateHash: GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH }, 'FC: the model-facing budget note template is committed (consent/approval cover snapshotHash)');
  assert.equal(goalExecutionCapturedSnapshot(withPlan).snapshotHash, goalHash(a.commitment), 'snapshotHash covers the plan digest');
  assert.equal('requestPlan' in b.commitment, false); assert.equal('requestPlan' in b, false);
  assert.equal(goalExecutionCapturedSnapshot(without).snapshotHash, goalHash(b.commitment));
  assert.notEqual(goalExecutionCapturedSnapshot(withPlan).snapshotHash, goalExecutionCapturedSnapshot(without).snapshotHash);
});

initialSdkTest('EK-4 paidRequestPlan reads only the sealed record; the paid release must commit to the plan hash; tampered/foreign/absent refused', async t => {
  const plan = seal(declaration, files, { cap: 2, used: 0, generationsUsed: 0 });
  const cap = await sealed(t, plan), other = await sealed(t, seal({ ...declaration, approvalId: 'smoke:other' }, files, { cap: 2, used: 0, generationsUsed: 0 }), 'op-other');
  const plain = await sealed(t), refused = await sealed(t, seal(declaration, files, undefined), 'op-refused');
  assert.deepEqual(planSource(cap, releaseOf(cap)), plan);
  assert.equal(planSource(cap, { ...releaseOf(cap), planHash: null }).code, 'plan-release-mismatch');
  assert.equal(planSource(cap, { ...releaseOf(cap), planHash: releaseOf(other).planHash }).code, 'plan-release-mismatch', 'foreign plan hash');
  assert.equal(planSource(cap, releaseOf(other)).code, 'plan-snapshot-mismatch', 'foreign released capture');
  assert.equal(planSource(plain, releaseOf(plain)).code, 'plan-source-unbound', 'definition without a plan stays refused');
  assert.equal(planSource({}, releaseOf(cap)).code, 'plan-source-unbound');
  assert.equal(planSource(refused, releaseOf(refused)).code, 'budget-unknown', 'sealed refusal stays a refusal');
  const tampered = JSON.parse(JSON.stringify(plan)); tampered.frames[0].prompt.text += ' ';
  const forged = bind(c => ({ ...goalExecutionDockerInputs(c), requestPlan: tampered }), goalExecutionCapturedSnapshot);
  assert.equal(forged.planSource(cap, releaseOf(cap)).code, 'plan-sealed-digest-mismatch');
  for (const [capture, approval] of [[plain, releaseOf(plain)], [cap, { ...releaseOf(cap), planHash: null }], [refused, releaseOf(refused)]]) {
    const k = kernel('ok');
    await assert.rejects(run({ plan: planSource(capture, approval), maximumRequests: 2, bindingId: 'luna-low', deadline: 1e12,
      execute: r => k.execute(r), mayStart() {}, progress() {} }), /PAID_PLAN_REFUSED/);
    assert.deepEqual(k.calls, [], 'no reservation before a whole-plan refusal');
  }
});

initialSdkTest('EK-5 sealed smoke definition reaches the first frame: reserve 1 -> auth -> UNKNOWN before wire; loop stops; no second frame', async t => {
  const cap = await sealed(t, seal(declaration, files, { cap: 2, used: 0, generationsUsed: 0 })), k = kernel('refuse');
  const out = await run({ plan: planSource(cap, releaseOf(cap)), maximumRequests: 2, bindingId: 'luna-low', deadline: 1e12,
    execute: r => k.execute(r), mayStart() {}, progress() {} });
  assert.deepEqual(k.calls.filter(c => typeof c === 'string'), ['reserve', 'auth-refused'], 'no wire/ACK');
  assert.equal(k.calls.filter(c => c[0] === 'execute').length, 1);
  assert.deepEqual(k.ledger.map(l => l.state), ['reserved/unknown']);
  assert.equal(out.kind, 'unknown'); assert.deepEqual(out.progress, { planned: 2, attempted: 1, known: 0, unknown: 1, stopped: 'frame-0-unknown' });
});

test('EK-6 wiring: the paid release binds the capture plan hash; driver passes the release record; no new exports', async () => {
  const controller = await readFile(new URL('../../src/goal-execution-controller.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(controller, /armGoalExecutionPaidExactApproval|presentApproval/);
  assert.match(factory.text, /planHash: goalExecutionDockerInputs\(capture\)\.commitment\.requestPlan\?\.hash \?\? null/);
  assert.match(factory.text, /const plan = paidRequestPlan\(capture, released\);/); // EM-F8: checked before the wire.
  for (const [text, name] of [[factory.text, 'paidRequestPlan'], [factory.text, 'sealedPlanDigest'], [runtime.text, 'sealWorkflowGoalRequestPlan']])
    assert.doesNotMatch(text, new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`));
});
