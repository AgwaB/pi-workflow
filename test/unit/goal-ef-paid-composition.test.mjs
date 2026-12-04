// EF: private paid composition. SOURCE-DERIVED transpile of the module-private
// nodes with NONSECRET stand-ins for imported constructors (test-local, not a
// production hook). No network/model/credential; the observation stand-in models
// an offline credential-less runtime that refuses at the auth port (UNKNOWN).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { goalHostGenerationWorkId } from '../../.tmp/unit/goal-host-work.js'; // GS canonical id (real helper)

const text = await readFile(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
const names = new Set(['paidReservations', 'fail', 'paidFixedPorts', 'paidPortUses', 'exactPaidInput', 'produceWorkflowGoalPaidFixedPorts',
  'paidPhaseA', 'PAID_ROOT_REQUEST_LEDGER', 'PAID_PROFILE_ID',
  'reserveWorkflowGoalPaidNativeFactory', 'stageCheck', 'goalExecutionCapturedSnapshotHash', 'runWorkflowGoalPaidFrames', 'paidRequestPlan', 'sealedPlanDigest', 'paidPlanBinding', 'paidPlanBudgetCurrent',
  'paidLiveRequestCeiling', 'paidRequestsUnchangedSinceView']); // HF: live Root-ledger ceiling + staging binding
const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nodes = ast.statements.filter(n => names.has(n.name?.text) || (ts.isVariableStatement(n) && n.declarationList.declarations.some(d => names.has(d.name.getText(ast)))));
assert.equal(nodes.length, names.size);
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const deps = ['assertWorkflowGoalHostLifetimeCurrent', 'workflowGoalHostExecutionContext', 'id', 'nat', 'obj', 'digest', 'parse', 'goalHash',
  'workflowGoalNativeRunPaths', 'createGoalNativeSocketDirectory', 'openWorkflowGoalNativeRequests', 'openWorkflowGoalNativeEvidenceCatalog',
  'observeWorkflowGoalNativeSdk', 'openWorkflowGoalNativeDriverV3', 'createGoalHostWorkQueue',
  'createWorkflowGoalExecutionController', 'settleWorkflowGoalHostPostProducerGeneration', 'readWorkflowGoalExecutionPlan',
  'parseGoalCampaignNativePlanText', 'prepareWorkflowGoalNativeSdkProfileV3', 'goalExecutionRequestFingerprint', 'goalPaidExecutionProgress',
  'loadGoalExecutionRunnerProtocol', 'GOAL_SDK_DEFAULT_LIMITS', 'captureWorkflowGoalExecutionInputs', 'assertGoalExecutionCaptureBinding', 'createHash',
  'goalExecutionDockerInputs', 'goalExecutionCapturedSnapshot', 'goalHostGenerationWorkId',
  'paidExtensionPhaseA', // HB: lane-aware phase A seam (stock => undefined)
  'workflowGoalHostExecutionBudgetSnapshot', 'workflowGoalHostRequestBudget', // HF: authoritative Root ledger stand-ins
  'assertGoalExecutionDriverGrantCurrent', 'goalJson', 'paidViewQualification']; // ID: phase-B release gate stand-ins

// ID: there is no paid screen. The controller stand-in mirrors the session: it calls the
// factory's synchronous release check twice (before "approved" and before launch), and a
// throw there is a refusal (UNKNOWN), never a question. release: 'session' | 'skip' | 'foreign'.
function fixture({ auth = 'refuse', requestCap = 2, phaseA = () => undefined, capture = 'standin', release = 'session',
  grant = 'running', envelope = 'ok' } = {}) {
  const life = Object.freeze({}), calls = [], closed = [];
  const context = Object.freeze({ rootRunId: 'FAKE-NONSECRET', definitionHash: 'd'.repeat(64), requestCap: requestCap === 'absent' ? undefined : requestCap,
    execution: Object.freeze({ paidApproval: 'required', runnerPath: 'work/runner.py',
      limits: Object.freeze({ jobs: 1, campaignRequests: 2, outputTokensPerRequest: 64, outputBytes: 1 << 20, inputBytes: 1 << 20 }) }),
    allowedEffects: Object.freeze(['request-benchmark']) });
  const declared = Object.freeze({ id: 'm1', provider: 'openai-codex', model: 'gpt-6.1-luna', maxTokens: 64, reasoning: 'low' });
  const profileV3 = Object.freeze({ maximumRequests: 2, models: [declared], bindings: Object.freeze([Object.freeze({ id: 'm1' })]) });
  const rf = 'r'.repeat(64), snap = 's'.repeat(64);
  let queueStop, job;
  const s = new Function(...deps, `${js}\nreturn { paid: reserveWorkflowGoalPaidNativeFactory, ports: paidFixedPorts };`)(
    h => { if (h !== life) throw Error('original host lifetime'); }, () => context, () => {}, () => {}, () => () => {}, () => {}, v => v, () => 'h'.repeat(64),
    () => ({ controllerJournalRoot: '/j', captureRoot: '/c', requestEvidenceRoot: '/r', catalogRoot: '/k' }),
    async () => { calls.push('socket-dir'); return { socketPath: '/s', assertCurrent: async () => {}, close: async () => { closed.push('dir'); } }; },
    async i => { calls.push(['ledger', i.operationId]); return { close: async () => { closed.push('ledger'); } }; },
    async i => { calls.push(['catalog', i.operationId]); return { close: async () => { closed.push('catalog'); } }; },
    async () => { calls.push('observe'); if (auth === 'refuse') throw Error('credential unavailable: offline credential-less runtime'); return { obs: true }; },
    async o => { calls.push(['wire', o]); return { execute: async () => { calls.push('execute'); throw Error('EF: no frame expected'); }, close: async () => { closed.push('wire'); } }; },
    ({ stopOwned }) => { queueStop = stopOwned; return { stage: (_id, work) => { job = work(new AbortController().signal); return { phase: 'staged' }; },
      observe: () => ({ phase: 'staged' }), assertMayStartRequest() {} }; },
    async opts => { calls.push(['controller', opts.profiles, opts.maximumOperations]); opts.bindOwnedCleanup(async () => { closed.push('controller'); });
      return { async execute(sub) {
        const request = { operationId: release === 'foreign' ? 'op-other' : sub.operationId, profileId: sub.profileId, requestFingerprint: rf };
        if (release !== 'skip') {
          try { for (let i = 0; i < 2; i++) opts.assertPaidAuthority({ request, profile: opts.profiles[0], capture: {} }); calls.push('released'); }
          catch (error) { calls.push(['refused', error.message]); return { phase: 'unknown' }; }
        }
        const out = await opts.driver({ request: { operationId: sub.operationId, requestFingerprint: rf }, capture: {}, grant: {}, signal: new AbortController().signal });
        calls.push(['outcome', out.kind, out.output?.status, out.output?.requests]); return { phase: out.kind === 'known' ? 'settled' : 'unknown' }; }, result: () => ({}) }; },
    async () => ({ generation: 1, fingerprint: 'f'.repeat(64), sources: Object.freeze({}) }),
    async () => ({ bytes: new TextEncoder().encode('{}'), candidateHash: 'c'.repeat(64) }),
    () => ({ declaration: { campaign: { inputPaths: [] } }, modelInputs: [declared] }),
    async (_l, obs, data) => { calls.push(['profile', obs, data.maximumRequests]); return { profile: profileV3, profileHash: 'p'.repeat(64) }; },
    () => rf, st => ({ phase: st.phase }), async () => { calls.push('runner'); return { protocolHash: 'q'.repeat(64) }; },
    Object.freeze({ evidenceBytes: 1024 }), async () => ({}), () => {}, () => { throw Error('EF: no hashing expected before plan admission'); },
    () => { if (capture === 'sealed') return { commitment: { requestPlan: undefined } }; throw Error('EF: stand-in capture is not an original sealed capture'); },
    () => { if (capture === 'sealed') return { snapshotHash: snap }; throw Error('EF: no original capture'); }, goalHostGenerationWorkId,
    (...a) => { calls.push(['phaseA', a[1].length, a[2].maximumRequests]); return phaseA(...a); },
    async () => ({ cap: requestCap, used: 0, remaining: requestCap }), () => ({ ceilingSnapshot: () => ({ limit: requestCap, used: 0 }) }),
    () => { calls.push('grant'); if (grant !== 'running') throw Error('Goal original execution driver grant unavailable or mismatched'); return 'paid'; },
    v => JSON.stringify(v),
    () => { calls.push('envelope'); if (envelope !== 'ok') throw Error('GOAL_NATIVE_FACTORY_PAID_VIEW_PLAN_DRIFT'); });
  return { life, calls, closed, profileV3, declared, ...s, job: () => job, queueStop: () => queueStop };
}

test('EF-1 construction starts nothing; missing or foreign release refuses before fixed ports and any reservation', async () => {
  // FW two-phase: phase A (this call) is admission-only; it produces no ports and starts
  // nothing. The release gate runs at phase B (driver entry) BEFORE fixed ports/ledger/auth/wire.
  const f = fixture();
  const factory = f.paid(f.life);
  assert.deepEqual(Object.keys(factory).sort(), ['assertPublicationStart', 'executionEvidence', 'pageEvidence', 'queue', 'readEvidence',
    'records', 'sources', 'stageGeneration', 'stopOwned', 'summary'], 'same WorkflowGoalNativeFactory shape');
  assert.ok(Object.isFrozen(factory)); assert.equal(f.ports.has(f.life), false, 'phase A owns no fixed ports');
  assert.deepEqual(f.calls, [], 'construction itself starts nothing');
  assert.throws(() => f.paid(f.life), /PAID_ORIGINAL_RESERVATION_UNAVAILABLE_NO_REOPEN/, 'replayed reservation');
  for (const [release, expected] of [['skip', /PAID_RELEASE_REQUIRED/], ['foreign', /PAID_RELEASE_BINDING/]]) {
    const g = fixture({ auth: 'observed', capture: 'sealed', release });
    const fac = g.paid(g.life); fac.stageGeneration({ generation: 1, fingerprint: 'f'.repeat(64) });
    if (release === 'skip') await assert.rejects(g.job(), expected);
    else { await g.job().catch(() => undefined); assert.match(g.calls.find(c => c[0] === 'refused')[1], expected); }
    assert.equal(g.ports.has(g.life), false, 'no fixed ports without the release');
    const order = g.calls.map(c => Array.isArray(c) ? c[0] : c);
    assert.deepEqual(order.filter(c => ['ledger', 'catalog', 'runner', 'wire', 'execute', 'grant', 'envelope'].includes(c)), []);
  }
});

test('EF-2 Root ceiling: undeclared or >80 Root request cap refuses and retires ports', () => {
  for (const cap of ['absent', 81]) { const f = fixture({ requestCap: cap });
    assert.throws(() => f.paid(f.life), /PAID_ROOT_LEDGER_CEILING/); assert.equal(f.ports.has(f.life), false); assert.deepEqual(f.calls, []); }
});

test('EF-3 offline credential-less runtime: refuses at the auth/observation port, before profile/ledger/wire', async () => {
  const f = fixture({ auth: 'refuse' });
  const factory = f.paid(f.life); factory.stageGeneration({ generation: 1, fingerprint: 'f'.repeat(64) });
  await assert.rejects(f.job(), /credential unavailable/);
  assert.deepEqual(f.calls, [['phaseA', 1, 2], 'observe'], 'HB: describe-only lane resolver (stock => undefined), then observe; no profile, controller, ledger, catalog or wire');
  await f.queueStop()(); assert.equal(f.ports.has(f.life), false, 'ports retired, no reopen');
});

test('EF-4 a capture that is not the original sealed capture is refused at release (no question, no ports)', async () => {
  const f = fixture({ auth: 'observed' });
  const factory = f.paid(f.life); factory.stageGeneration({ generation: 1, fingerprint: 'f'.repeat(64) });
  await f.job().catch(() => undefined);
  assert.match(f.calls.find(c => c[0] === 'refused')[1], /no original capture/);
  assert.deepEqual(f.calls.find(c => c[0] === 'controller').slice(1), [[{ id: 'paid-native-v3', kind: 'paid', profileHash: 'p'.repeat(64) }], 1]);
  const order = f.calls.map(c => Array.isArray(c) ? c[0] : c);
  assert.deepEqual(order.filter(c => ['ledger', 'catalog', 'runner', 'wire', 'execute'].includes(c)), [], 'nothing reserved or sent');
  await factory.stopOwned();
  assert.deepEqual(f.closed, ['controller', 'dir'], 'owned cleanup: controller -> dir (no wire was opened)');
  assert.equal(f.ports.has(f.life), false, 'ports retired, no reopen');
  assert.throws(() => factory.stageGeneration({ generation: 2, fingerprint: 'f'.repeat(64) }), /PAID_RETIRED_NO_REOPEN/);
});

test('EF-5 phase B refuses a stale grant or an envelope outside the consent before fixed ports', async () => {
  for (const [over, expected] of [[{ grant: 'stale' }, /PAID_RELEASE_REQUIRED/], [{ envelope: 'drift' }, /PAID_FRAME_OUTSIDE_CONSENT:PAID_VIEW_PLAN_DRIFT/]]) {
    const f = fixture({ auth: 'observed', capture: 'sealed', ...over });
    f.paid(f.life).stageGeneration({ generation: 1, fingerprint: 'f'.repeat(64) });
    await assert.rejects(f.job(), expected);
    assert.ok(f.calls.includes('released'), 'release itself passed; phase B refused');
    assert.equal(f.ports.has(f.life), false, 'no fixed ports');
    const order = f.calls.map(c => Array.isArray(c) ? c[0] : c);
    assert.deepEqual(order.filter(c => ['ledger', 'catalog', 'runner', 'wire', 'execute'].includes(c)), []);
  }
});

test('EF-6 release + phase B pass: fixed ports produced once, then the sealed-plan refusal is recorded before any wire', async () => {
  const f = fixture({ auth: 'observed', capture: 'sealed' });
  const factory = f.paid(f.life); factory.stageGeneration({ generation: 1, fingerprint: 'f'.repeat(64) });
  await f.job().catch(() => undefined);
  const order = f.calls.map(c => Array.isArray(c) ? c[0] : c);
  assert.ok(order.indexOf('released') < order.indexOf('grant') && order.indexOf('grant') < order.indexOf('envelope') && order.indexOf('envelope') < order.indexOf('runner'));
  assert.deepEqual(f.calls.find(c => c[0] === 'outcome'), ['outcome', 'known', 'paid-plan-refused', 0], 'no plan sealed -> refused, zero requests');
  assert.deepEqual(order.filter(c => ['ledger', 'catalog', 'wire', 'execute'].includes(c)), [], 'no wire/ledger/catalog on plan refusal');
  await factory.stopOwned(); assert.equal(f.ports.has(f.life), false);
});

test('EG-1 paid driver never pre-opens the grant-scoped ledger/catalog outside the original V3 driver', () => {
  const body = js.slice(js.indexOf('function reserveWorkflowGoalPaidNativeFactory'));
  assert.ok(body.length > 0);
  assert.doesNotMatch(body, /ports\.reservation\(|ports\.evidence\(/);
  assert.match(body, /ports\.wire\(/);
});

test('HB-EF phase A lane-aware: pinned-extension lane profile replaces stock observation/profile V3; controller + release check get the lane profile hash', async () => {
  const laneProfile = Object.freeze({ schema: 'goal-paid-extension-lane-profile-v1', bindings: Object.freeze([Object.freeze({ id: 'm1' })]),
    lane: Object.freeze({ text: 'Paid lane', viewHash: 'v'.repeat(64) }) });
  const f = fixture({ phaseA: () => ({ profile: laneProfile, profileHash: 'l'.repeat(64) }), capture: 'sealed' });
  const factory = f.paid(f.life);
  factory.stageGeneration({ generation: 1, fingerprint: 'f'.repeat(64) });
  await f.job().catch(() => undefined);
  assert.ok(f.calls.some(c => Array.isArray(c) && c[0] === 'phaseA' && c[1] === 1 && c[2] === 2), 'phase A resolver ran over the plan model inputs');
  assert.ok(!f.calls.includes('observe') && !f.calls.some(c => Array.isArray(c) && c[0] === 'profile'), 'no stock observation/profile V3 for the lane');
  const ctl = f.calls.find(c => Array.isArray(c) && c[0] === 'controller');
  assert.deepEqual(ctl[1], [{ id: 'paid-native-v3', kind: 'paid', profileHash: 'l'.repeat(64) }], 'controller profile = lane profile hash');
  assert.ok(f.calls.includes('released'), 'release check accepted the lane profile hash (PAID_RELEASE_BINDING otherwise)');
  await f.queueStop()(); assert.equal(f.ports.has(f.life), false);
});
test('HB-EF stock unchanged: phase A undefined -> original observation + profile V3', async () => {
  const f = fixture({ auth: 'ok' }); f.paid(f.life).stageGeneration({ generation: 1, fingerprint: 'f'.repeat(64) });
  await f.job().catch(() => undefined);
  const i = f.calls.findIndex(c => Array.isArray(c) && c[0] === 'phaseA');
  assert.ok(i >= 0 && f.calls.indexOf('observe') > i && f.calls.some(c => Array.isArray(c) && c[0] === 'profile'));
});
