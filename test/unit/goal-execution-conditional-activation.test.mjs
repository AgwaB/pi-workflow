// T17 conditional E2/E1 activation. Installed/plain hosts and every predicate
// failure must refuse with the ORIGINAL message/cause BEFORE assertCurrent,
// host.confirm, prepared policy, lifetime/ledger, reservation, auth or SDK import.
// No synthetic consent is given here; a forbidden confirm proves it is never reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { assertGoalScopeObservableBeforeConsent, prepareWorkflowGoalPolicy } from '../../.tmp/unit/goal-workflow-runtime.js';
import { workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { installGoalHostSessionIssuer } from '../../.tmp/unit/goal-host-session.js';
import { createWorkflowGoalEngineRuntime } from '../../.tmp/unit/goal-workflow-engine-runtime.js';

const E1 = 'Goal execution host integration is not available; no execution consent or run can be issued';
const E2 = 'Goal execution host integration is not available; no execution admission can be issued';
function spec(mode, extra = {}) {
  const execution = { profile: 'campaign-python-v1', imageId: `sha256:${'b'.repeat(64)}`,
    planPath: 'work/PLAN.json', runnerPath: 'work/runner.py', offlineTestPath: 'work/test_campaign.py', paidApproval: 'required',
    limits: { jobs: 1, jobTimeoutMs: 120000, memoryMiB: 512, pids: 64, scratchMiB: 64,
      inputBytes: 1048576, outputBytes: 1048576, campaignRequests: 2, outputTokensPerRequest: 8192, campaignConcurrency: 1, trials: 1 },
    ...(mode ? { mode } : {}) };
  return parseGoalWorkflowSpec({ schemaVersion: 1, name: 't17-conditional-negative', goal: {
    objective: 'NONSECRET negative DATA; never admitted',
    criteria: [{ id: 'exact', verifier: { kind: 'deterministic', producerId: 'json-exact-value-v1', target: 'artifact', subject: { resultSlot: 'result', artifact: 'control', path: '$.accepted' }, config: { comparison: 'canonical-json-equality', expected: true } } }],
    authority: { allowedPaths: ['work/PLAN.json', 'work/runner.py', 'work/test_campaign.py'], protectedPaths: [],
      allowedEffects: ['read', 'candidate-write', 'verify', 'workflow-create', 'execute-offline', ...(mode ? [] : ['request-benchmark'])],
      execution, ...extra } } });
}
const causes = new Set();
function original(error, message) {
  assert.equal(error.message, message);
  assert.equal(error.cause?.capability, 'initial-sdk-descendant-ancestor-root-release');
  assert.equal(Object.isFrozen(error.cause), true);
  causes.add(error.cause);
  return true;
}
async function refuse(t, definition, overrides = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'dx-t17-')); t.after(() => rm(cwd, { recursive: true, force: true }));
  const runtime = createWorkflowGoalEngineRuntime(installGoalHostSessionIssuer({ on() {} }));
  const effects = [];
  const forbidden = name => () => { effects.push(name); throw Error(`FORBIDDEN ${name}`); };
  const policy = { kind: 'goal', goal: { definition, definitionFingerprint: workflowDefinitionFingerprint(definition) } };
  await assert.rejects(prepareWorkflowGoalPolicy({ cwd, host: { runtime, confirm: forbidden('confirm'), availableModels: [] }, policy,
    request: 'NONSECRET', parentRunId: 'root', ancestryRootRunId: 'root', assertCurrent: forbidden('assertCurrent'), ...overrides }),
  error => original(error, E2));
  assert.deepEqual(effects, []);
}

for (const [name, mode] of [['paid', undefined], ['offline-only', 'offline-only']]) {
  test(`(a) installed/plain host keeps the original E2 refusal for ${name} before assertCurrent/confirm`, t => refuse(t, spec(mode)));
  test(`(a) exported E1 is unchanged for ${name}`, async () => {
    await assert.rejects(assertGoalScopeObservableBeforeConsent('/nonexistent-dx-t17', spec(mode)), error => original(error, E1));
  });
}
test('(c) P1 descendant input refuses before effects', t => refuse(t, spec('offline-only'), { parentRunId: 'child', ancestryRootRunId: 'ancestor' }));
test('(c) P2 recovery input refuses before effects', t => refuse(t, spec('offline-only'), { recovery: { fromRunId: 'prior' } }));
test('(c) P2 reference scope refuses before effects', t => refuse(t, spec('offline-only', { referencePaths: ['ref/a.txt'] })));
test('(c) P3 host without the original CT SDK binding refuses offline and paid alike', async t => {
  await refuse(t, spec('offline-only'));
  await refuse(t, spec(undefined));
});
test('(a) every refusal carries the same original frozen cause object', () => {
  assert.ok(causes.size === 1, `causes=${causes.size}`);
});

test('SOURCE T17 private qualification gates E2/E1 with one original throw each and no new export', async () => {
  const text = await readFile(new URL('../../src/goal-workflow-runtime.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('runtime.ts', text, ts.ScriptTarget.Latest, true);
  const fns = new Map();
  ast.forEachChild(n => { if (ts.isFunctionDeclaration(n) && n.name) fns.set(n.name.text, n); });
  for (const name of ['executionRouteQualifies', 'assertWorkflowGoalExecutionAdmissionQualified', 'observeGoalScopeBeforeConsent', 'qualifiedExecutionRouteFor']) {
    const fn = fns.get(name); assert.ok(fn, name);
    assert.ok(!fn.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword), `${name} must stay module-private`);
  }
  const qualifies = fns.get('executionRouteQualifies').getText(ast);
  // Predicate order: root → no recovery/references → CT realm → T14 dormant → offline composition.
  const order = ['derivedGoalInputs.get(input)', 'scope.recovery', 'workflowGoalInitialSdkPortAvailable(host)',
    'describeWorkflowGoalInitialSdkSupplier(host)', '"offline-only"'].map(s => qualifies.indexOf(s));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), JSON.stringify(order));
  assert.doesNotMatch(qualifies, /getAvailable\(|startWorkflowGoalInitialSdkAuth|runInitialSdkNativeSupplier|reserveWorkflowGoal/);
  const prepare = fns.get('prepareWorkflowGoalPolicyRouted').getText(ast); // DZ F3 wrapper
  const at = s => { const i = prepare.indexOf(s); assert.ok(i >= 0, s); return i; };
  const gate = at('assertWorkflowGoalExecutionAdmissionQualified(policy.definition');
  assert.ok(gate < at('await input.assertCurrent()'));
  const preView = at('formatGoalExecutionConsent(preview)'), confirm = at('boundConfirm.call(initialHost, preview)'); // DZ F1
  const post = prepare.indexOf('executionQualifiedNow("post"), retireExecutionRoute)', confirm); // DZ F5
  assert.ok(preView < confirm && post > confirm && post < prepare.indexOf('preparedPolicies.set(prepared', confirm));
  assert.equal(text.split(E2).length - 1, 1); assert.equal(text.split(E1).length - 1, 1);
  // Independent SDK import latches stay closed in this slice.
  const supplier = await readFile(new URL('../../src/goal-initial-sdk-native-supplier.ts', import.meta.url), 'utf8');
  assert.match(supplier, /ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED: boolean = false;/);
});
