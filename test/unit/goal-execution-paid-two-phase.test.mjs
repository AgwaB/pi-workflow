// EA: two-phase paid route. Phase 1 (admission) admits a paid declaration on a
// CT-qualified host with NO reservation/auth/import; the Goal consent is the only
// human decision. Phase 2 (private factory, driver entry) refuses before any
// reservation unless the session's own release for THIS operation/capture, the
// consented definition, the running grant and the live ledger all still hold.
// SOURCE-DERIVED fixtures below are NONSECRET fake DATA with no provenance or
// paid authority; their sandbox handles are test-local transpiles, not hooks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { prepareWorkflowGoalPolicy } from '../../.tmp/unit/goal-workflow-runtime.js';
import * as factoryModule from '../../.tmp/unit/goal-execution-native-factory.js';
import { workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { installGoalHostSessionIssuer } from '../../.tmp/unit/goal-host-session.js';
import { createWorkflowGoalEngineRuntime } from '../../.tmp/unit/goal-workflow-engine-runtime.js';

const E2 = 'Goal execution host integration is not available; no execution admission can be issued';
function spec({ mode, benchmark = !mode, paidApproval = 'required' } = {}) {
  const execution = { profile: 'campaign-python-v1', imageId: `sha256:${'b'.repeat(64)}`,
    planPath: 'work/PLAN.json', runnerPath: 'work/runner.py', offlineTestPath: 'work/test_campaign.py', paidApproval,
    limits: { jobs: 1, jobTimeoutMs: 120000, memoryMiB: 512, pids: 64, scratchMiB: 64,
      inputBytes: 1048576, outputBytes: 1048576, campaignRequests: 2, outputTokensPerRequest: 8192, campaignConcurrency: 1, trials: 1 },
    ...(mode ? { mode } : {}) };
  return parseGoalWorkflowSpec({ schemaVersion: 1, name: 'ea-paid-two-phase', goal: {
    objective: 'NONSECRET fake paid DATA; no real request',
    criteria: [{ id: 'exact', verifier: { kind: 'deterministic', producerId: 'json-exact-value-v1', target: 'artifact', subject: { resultSlot: 'result', artifact: 'control', path: '$.accepted' }, config: { comparison: 'canonical-json-equality', expected: true } } }],
    authority: { allowedPaths: ['work/PLAN.json', 'work/runner.py', 'work/test_campaign.py'], protectedPaths: [],
      allowedEffects: ['read', 'candidate-write', 'verify', 'workflow-create', 'execute-offline', ...(benchmark ? ['request-benchmark'] : [])],
      execution } } });
}

test('(a) installed host: paid declaration keeps the original E2 refusal before confirm/assertCurrent', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'ea-a-')); t.after(() => rm(cwd, { recursive: true, force: true }));
  const runtime = createWorkflowGoalEngineRuntime(installGoalHostSessionIssuer({ on() {} }));
  const effects = [], forbidden = n => () => { effects.push(n); throw Error(`FORBIDDEN ${n}`); };
  const definition = spec();
  await assert.rejects(prepareWorkflowGoalPolicy({ cwd, host: { runtime, confirm: forbidden('confirm'), availableModels: [] },
    policy: { kind: 'goal', goal: { definition, definitionFingerprint: workflowDefinitionFingerprint(definition) } },
    request: 'NONSECRET', assertCurrent: forbidden('assertCurrent'), parentRunId: 'root', ancestryRootRunId: 'root' }),
  e => e.message === E2 && e.cause?.capability === 'initial-sdk-descendant-ancestor-root-release');
  assert.deepEqual(effects, []);
});

function transpile(text, names) {
  const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const nodes = ast.statements.filter(n => names.has(n.name?.text) ||
    (ts.isVariableStatement(n) && n.declarationList.declarations.some(d => names.has(d.name.getText(ast)))));
  assert.equal(nodes.length, names.size, 'all selected original nodes present');
  return ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace(/\bexport /g, '');
}

const runtimeText = await readFile(new URL('../../src/goal-workflow-runtime.ts', import.meta.url), 'utf8');
const qualifies = new Function('derivedGoalInputs', `${transpile(runtimeText,
  new Set(['policyScopeSnapshot', 'policyScopeUnchanged', 'executionRouteQualifies']))}
return { snapshot: policyScopeSnapshot, qualifies: executionRouteQualifies };`)(new WeakMap());

function ctHost() {
  const effects = [], supplier = Object.freeze({});
  const broker = Object.freeze({
    workflowGoalInitialSdkPortAvailable() { effects.push('port-available'); return true; },
    describeWorkflowGoalInitialSdkSupplier() { effects.push('describe');
      return { status: 'dormant', supplier, sdkEntry: 'refused', importAdmitted: false }; },
  });
  return { effects, supplier, broker };
}

test('(b) phase 1: CT-qualified fixture admits paid-pending-approval with zero reservation/auth/import', () => {
  const input = { parentRunId: 'root', ancestryRootRunId: 'root' };
  const run = definition => { const h = ctHost();
    return { ok: qualifies.qualifies(input, qualifies.snapshot(input), definition, h.broker, h.supplier, {}), effects: h.effects }; };
  const paid = run(spec());
  assert.equal(paid.ok, true, 'paid declaration reaches consent as paid-pending');
  assert.deepEqual(paid.effects, ['port-available', 'describe'], 'only read-only CT observations; no import/auth/reservation');
  assert.equal(run(spec({ mode: 'offline-only' })).ok, true, 'offline-only route unchanged');
  // paid without request-benchmark / required approval is already a schema error (parseGoalWorkflowSpec).
  const latched = { ...ctHost() }; const b = { ...latched.broker,
    describeWorkflowGoalInitialSdkSupplier: () => ({ status: 'dormant', supplier: latched.supplier, sdkEntry: 'refused', importAdmitted: true }) };
  assert.equal(qualifies.qualifies(input, qualifies.snapshot(input), spec(), b, latched.supplier, {}), false, 'open import latch refused');
  const noCt = { ...ctHost().broker, workflowGoalInitialSdkPortAvailable: () => false };
  assert.equal(qualifies.qualifies(input, qualifies.snapshot(input), spec(), noCt, {}, {}), false, 'non-CT host refused');
});

const factoryText = await readFile(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
const factoryJs = transpile(factoryText, new Set(['paidReservations', 'fail', 'paidFixedPorts', 'paidPortUses', 'exactPaidInput',
  'produceWorkflowGoalPaidFixedPorts', 'reserveWorkflowGoalPaidNativeFactory', 'paidPhaseA', 'PAID_ROOT_REQUEST_LEDGER']));
function phase2() {
  const life = Object.freeze({}), calls = [];
  const context = Object.freeze({ rootRunId: 'FAKE-NONSECRET', definitionHash: 'd'.repeat(64),
    execution: Object.freeze({ paidApproval: 'required', limits: Object.freeze({ jobs: 1 }) }),
    allowedEffects: Object.freeze(['request-benchmark']) });
  const no = name => () => { calls.push(name); throw Error(`FORBIDDEN ${name}`); };
  const sandbox = new Function('assertWorkflowGoalHostLifetimeCurrent', 'workflowGoalHostExecutionContext', 'id', 'goalHash',
    'workflowGoalNativeRunPaths', 'createGoalNativeSocketDirectory', 'openWorkflowGoalNativeRequests',
    'openWorkflowGoalNativeEvidenceCatalog', 'observeWorkflowGoalNativeSdk', 'openWorkflowGoalNativeDriverV3',
    `${factoryJs}\nreturn { paid: reserveWorkflowGoalPaidNativeFactory, reservations: paidReservations };`)(
    h => { calls.push('current'); if (h !== life) throw Error('original host lifetime'); },
    h => { calls.push('context'); assert.equal(h, life); return context; },
    () => {}, () => 'h', no('paths'), no('socket-dir'), no('reservation'), no('evidence'), no('observation'), no('driver'));
  return { life, calls, ...sandbox };
}
// FW two-phase contract: phase A (reservation) is admission-only and never produces ports;
// the release gate runs at phase B (driver entry) BEFORE produce/ledger/auth/wire.
const CEILING = /PAID_ROOT_LEDGER_CEILING/; // phase-A admission refusal (fixture declares no Root requestCap)
const noEffects = f => { for (const n of ['paths', 'socket-dir', 'reservation', 'evidence', 'observation', 'driver']) assert.ok(!f.calls.includes(n), n);
  assert.equal(f.reservations.has(f.life), false, 'no paid reservation'); };

test('(c) phase A reads admission metadata only and refuses before any reservation; one reservation per lifetime', () => {
  const f = phase2();
  assert.throws(() => f.paid(f.life), CEILING); noEffects(f);
  assert.deepEqual(f.calls, ['current', 'context'], 'phase A: admission metadata only, no port/ledger/SDK');
  assert.throws(() => f.paid(f.life), /PAID_ORIGINAL_RESERVATION_UNAVAILABLE_NO_REOPEN/, 'one reservation per lifetime'); noEffects(f);
});

test('(c)/(e) SOURCE: phase B refuses (never asks) on missing/foreign release, definition drift, stale grant, ledger drift or envelope drift, before ports', () => {
  const driver = factoryText.slice(factoryText.indexOf('async driver({ request, capture, grant, signal })'));
  const produce = driver.indexOf('ports = produceWorkflowGoalPaidFixedPorts(lifetime);');
  let last = -1;
  for (const step of ['fail("PAID_SINGLE_OPERATION")', 'phaseBUsed = true', 'fail("PAID_RELEASE_REQUIRED")', 'fail("PAID_CONSENT_DEFINITION_DRIFT")',
    'fail("PAID_RELEASE_REQUEST_MISMATCH")', 'assertGoalExecutionDriverGrantCurrent(', 'paidLiveRequestCeiling(',
    'paidRequestsUnchangedSinceView(entry.requestLedger, ledger.used)', 'paidViewQualification(', 'signal.throwIfAborted()']) {
    const at = driver.indexOf(step, last + 1);
    assert.ok(at > last && at < produce, `${step} in order before fixed ports`); last = at;
  }
  // phaseBUsed is set before any check: a refused phase B is final, never retried.
  const release = factoryText.slice(factoryText.indexOf('assertPaidAuthority({ request, profile: paidProfile, capture })'), factoryText.indexOf('async driver({ request, capture, grant, signal })'));
  assert.match(release, /if \(phaseBUsed \|\| \(release !== undefined && goalJson\(release\) !== goalJson\(next\)\)\) fail\("PAID_RELEASE_REPLACED"\)/);
});

test('EA/EB SOURCE: no exported issuer/hook from the factory; no approval channel or paid screen exists', () => {
  assert.deepEqual(Object.keys(factoryModule).sort(), ['assertWorkflowGoalNativePublicationStart',
    'prepareWorkflowGoalNativeExecutionEvidence', 'reserveWorkflowGoalNativeFactory']);
  assert.doesNotMatch(factoryText, /ExactApproval|presentApproval|decideApproval|PaidExecutionUi/);
});
