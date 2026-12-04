// EJ: module-private paid runner frame loop. SOURCE-DERIVED transpile of the
// private nodes (no export/test hook). The real smoke plan comes from the
// compiler over frozen original inputs. The kernel stand-in models the ORIGINAL
// V3 order reserve -> auth -> preparePhysical/assertPhysical -> wire -> ACK ->
// settle with an offline credential-less auth. No network/model/credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { requireInitialSdkFixture, initialSdkSkip, initialSdkTest } from './helpers/initial-sdk-lane.mjs';

const text = await readFile(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
const names = new Set(['fail', 'runWorkflowGoalPaidFrames', 'paidRequestPlan', 'sealedPlanDigest']);
const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nodes = ast.statements.filter(n => names.has(n.name?.text));
assert.equal(nodes.length, names.size);
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { run, planSource } = new Function('createHash', 'goalExecutionDockerInputs', 'goalExecutionCapturedSnapshot', `${js}\nreturn { run: runWorkflowGoalPaidFrames, planSource: paidRequestPlan };`)(createHash,
  () => { throw Error('Goal capture unknown handle'); }, () => { throw Error('Goal capture unknown handle'); });

const REPO = initialSdkSkip ? undefined : requireInitialSdkFixture('analyzeRepo');
const CODE = `${REPO}/reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1/runtime`;
const bundle = initialSdkSkip ? undefined : JSON.parse(readFileSync(`${CODE}/BUNDLE.json`, 'utf8'));
const source = initialSdkSkip ? undefined : { path: 'code-07h/inputs/packet-B30.json', sha256: bundle.files['inputs/packet-B30.json'], bytes: readFileSync(`${CODE}/inputs/packet-B30.json`) };
const BUDGET = { requestLimit: 80, generationLimit: 10, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 };
const smokeInput = { approvalId: 'smoke:owner-separate', mode: 'smoke', seed: 1, maxPromptBytes: 1 << 20, budget: BUDGET,
  profiles: [{ id: 'luna-low', provider: 'openai-codex', model: 'gpt-6-luna', effort: 'low' }], sources: [source],
  tasks: [{ id: 'code-07h', kind: 'code-packet', packetPath: source?.path }], structures: ['CP'], repetitions: 1 };
const smoke = initialSdkSkip ? undefined : compileScienceRequestPlanV1(smokeInput);
if (!initialSdkSkip) assert.equal(smoke.ok, true);

// Kernel stand-in with an offline credential-less runtime (auth refuses -> UNKNOWN before wire).
function kernel({ auth = 'refuse', mode = 'resolve' } = {}) {
  const ledger = [], calls = [];
  return { ledger, calls, async execute(req) {
    calls.push(['execute', req.id, req.bindingId]);
    ledger.push({ id: req.id, state: 'reserved' }); calls.push('reserve');
    if (auth === 'refuse') {
      calls.push('auth-refused'); ledger.at(-1).state = 'reserved/unknown'; // held, never refunded
      if (mode === 'reject') throw Error('Goal original SDK credential unavailable');
      return { result: { disposition: 'unknown', sdk: null }, receipt: { id: req.id, disposition: 'unknown' } };
    }
    calls.push('preparePhysical', 'assertPhysical', 'wire', 'ack', 'settle'); ledger.at(-1).state = 'settled';
    const prompt = req.context.messages[0].content;
    return { result: { disposition: 'known', sdk: { message: { content: [{ type: 'text', text: `OUT(${prompt.length})` }] } } },
      receipt: { id: req.id, disposition: 'known' } };
  } };
}
const base = k => ({ plan: smoke, maximumRequests: 2, bindingId: 'luna-low', deadline: 1e12, execute: r => k.execute(r), mayStart() {}, progress() {} });

initialSdkTest('EJ-1 plan -> frames in plan order; byte-exact prompt; handoff filled from prior known output; smoke stays non-scientific', async () => {
  const k = kernel({ auth: 'ok' }), seen = [];
  const out = await run({ ...base(k), execute: r => { seen.push(r); return k.execute(r); } });
  assert.deepEqual(seen.map(r => r.id), [`${smoke.planSha256.slice(0, 16)}-f0`, `${smoke.planSha256.slice(0, 16)}-f1`]);
  assert.equal(seen[0].context.messages[0].content, smoke.frames[0].prompt.text, 'frame 0 prompt is the compiled byte-exact text');
  assert.equal(createHash('sha256').update(seen[0].context.messages[0].content).digest('hex'), smoke.frames[0].prompt.sha256);
  assert.doesNotMatch(seen[1].context.messages[0].content, /\{\{HANDOFF:/); assert.match(seen[1].context.messages[0].content, /OUT\(\d+\)/);
  assert.deepEqual(out.records.map(r => [r.index, r.role, r.disposition]), [[0, 'producer', 'known'], [1, 'challenger', 'known']]);
  assert.equal(out.kind, 'known'); assert.equal(out.label, 'smoke-non-scientific'); assert.equal(out.includedInResultTable, false);
  assert.deepEqual(out.progress, { planned: 2, attempted: 2, known: 2, unknown: 0, stopped: null });
});

for (const mode of ['resolve', 'reject']) initialSdkTest(`EJ-2 credential-less offline runtime (${mode}): frame 0 reaches auth -> UNKNOWN before wire; loop stops; ledger 1 reserved/unknown`, async () => {
  const k = kernel({ auth: 'refuse', mode }), progress = [];
  const out = await run({ ...base(k), progress: p => progress.push(p) });
  assert.deepEqual(k.calls.filter(c => typeof c === 'string'), ['reserve', 'auth-refused'], 'no preparePhysical/wire/ACK');
  assert.equal(k.calls.filter(c => c[0] === 'execute').length, 1, 'no second frame');
  assert.deepEqual(k.ledger.map(l => l.state), ['reserved/unknown']);
  assert.equal(out.kind, 'unknown'); assert.deepEqual(out.progress, { planned: 2, attempted: 1, known: 0, unknown: 1, stopped: 'frame-0-unknown' });
  assert.deepEqual(progress.at(-1), out.progress, 'T10-side progress published');
});

initialSdkTest('EJ-3 whole-plan refusal before any frame: budget UNKNOWN/exceeded, cap, unbound source, tamper, scientific, continuation', async () => {
  const cases = [
    [compileScienceRequestPlanV1({ ...smokeInput, budget: { ...BUDGET, requestsUsed: 'UNKNOWN' } }), 2, /PAID_PLAN_REFUSED:budget-unknown/],
    [compileScienceRequestPlanV1({ ...smokeInput, budget: { ...BUDGET, requestsUsed: 79 } }), 2, /PAID_PLAN_REFUSED:requests-exceed/],
    [smoke, 1, /PAID_PLAN_EXCEEDS_CAP/],
    [planSource({}, { snapshotHash: 'x', planHash: null }), 2, /PAID_PLAN_REFUSED:plan-source-unbound/],
    [{ ...smoke, frames: [{ ...smoke.frames[0], prompt: { ...smoke.frames[0].prompt, text: smoke.frames[0].prompt.text + ' ' } }, smoke.frames[1]] }, 2, /PAID_PLAN_PROMPT_NOT_EXACT/],
    [{ ...smoke, label: 'scientific', scientific: true, includedInResultTable: true }, 2, /PAID_PLAN_SCIENTIFIC_SHARD_REQUIRED/], // IO: unsharded scientific still refused
    [{ ...smoke, scientific: true }, 2, /PAID_PLAN_LABEL/],
    [{ ...smoke, frames: [smoke.frames[0], { ...smoke.frames[1], prompt: { kind: 'continuation', sources: [], framingId: 'x' } }] }, 2, /CONTINUATION_UNSUPPORTED/],
    [{ ...smoke, frames: [smoke.frames[1], smoke.frames[0]] }, 2, /PAID_PLAN_ORDER/],
  ];
  for (const [plan, cap, re] of cases) {
    const k = kernel({ auth: 'ok' }), progress = [];
    await assert.rejects(run({ ...base(k), plan, maximumRequests: cap, progress: p => progress.push(p) }), re);
    assert.deepEqual(k.calls, [], 'no reservation/auth/wire'); assert.deepEqual(progress, []);
  }
});

initialSdkTest('EJ-4 pause/stop/retire before the next frame stops the loop; no further reservation', async () => {
  const k = kernel({ auth: 'ok' }); let n = 0;
  const out = await run({ ...base(k), mayStart() { if (n++ >= 1) throw Error('GOAL_HOST_WORK_PAUSED'); } });
  assert.equal(k.ledger.length, 1); assert.equal(out.kind, 'partial'); // EN-F4: known frame then pause = partial, not UNKNOWN.
  assert.deepEqual(out.progress, { planned: 2, attempted: 1, known: 1, unknown: 0, stopped: 'pause-stop-retire' });
  const k2 = kernel({ auth: 'ok' });
  const stopped = await run({ ...base(k2), mayStart() { throw Error('PAID_RETIRED_NO_REOPEN'); } });
  assert.deepEqual(k2.calls, []); assert.equal(stopped.progress.attempted, 0); assert.equal(stopped.progress.stopped, 'pause-stop-retire'); assert.equal(stopped.kind, 'stopped');
});

test('EJ-5 private: loop/plan source are not exported', () => {
  assert.doesNotMatch(text, /export\s+(async\s+)?function\s+(runWorkflowGoalPaidFrames|paidRequestPlan)/);
  assert.doesNotMatch(text, /export\s*\{[^}]*(runWorkflowGoalPaidFrames|paidRequestPlan)/);
});
