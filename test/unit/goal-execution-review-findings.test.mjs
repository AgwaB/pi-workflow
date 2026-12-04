// DZ: independent review findings F1–F5 on the T17 conditional gate.
// Failing-first against the dx-t17 runtime. No consent is ever given here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { prepareWorkflowGoalPolicy } from '../../.tmp/unit/goal-workflow-runtime.js';
import { workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { installGoalHostSessionIssuer } from '../../.tmp/unit/goal-host-session.js';
import { createWorkflowGoalEngineRuntime } from '../../.tmp/unit/goal-workflow-engine-runtime.js';

const E2 = 'Goal execution host integration is not available; no execution admission can be issued';
function spec(mode) {
  const execution = { profile: 'campaign-python-v1', imageId: `sha256:${'b'.repeat(64)}`,
    planPath: 'work/PLAN.json', runnerPath: 'work/runner.py', offlineTestPath: 'work/test_campaign.py', paidApproval: 'required',
    limits: { jobs: 1, jobTimeoutMs: 120000, memoryMiB: 512, pids: 64, scratchMiB: 64,
      inputBytes: 1048576, outputBytes: 1048576, campaignRequests: 2, outputTokensPerRequest: 8192, campaignConcurrency: 1, trials: 1 },
    ...(mode ? { mode } : {}) };
  return parseGoalWorkflowSpec({ schemaVersion: 1, name: 'dz-review-negative', goal: {
    objective: 'NONSECRET negative DATA; never admitted',
    criteria: [{ id: 'exact', verifier: { kind: 'deterministic', producerId: 'json-exact-value-v1', target: 'artifact', subject: { resultSlot: 'result', artifact: 'control', path: '$.accepted' }, config: { comparison: 'canonical-json-equality', expected: true } } }],
    authority: { allowedPaths: ['work/PLAN.json', 'work/runner.py', 'work/test_campaign.py'], protectedPaths: [],
      allowedEffects: ['read', 'candidate-write', 'verify', 'workflow-create', 'execute-offline', ...(mode ? [] : ['request-benchmark'])],
      execution } } });
}

for (const [name, mode] of [['offline-only', 'offline-only'], ['paid (no paid release)', undefined]]) {
  test(`F2 ${name}: P1/P2 getters are never invoked; refusal is the original E2 before any effect`, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dz-f2-')); t.after(() => rm(cwd, { recursive: true, force: true }));
    const runtime = createWorkflowGoalEngineRuntime(installGoalHostSessionIssuer({ on() {} }));
    const effects = [];
    const forbidden = n => () => { effects.push(n); throw Error(`FORBIDDEN ${n}`); };
    const definition = spec(mode);
    const input = { cwd, host: { runtime, confirm: forbidden('confirm'), availableModels: [] },
      policy: { kind: 'goal', goal: { definition, definitionFingerprint: workflowDefinitionFingerprint(definition) } },
      request: 'NONSECRET', assertCurrent: forbidden('assertCurrent') };
    const reads = [];
    for (const key of ['recovery', 'parentRunId', 'ancestryRootRunId'])
      Object.defineProperty(input, key, { enumerable: true, get() { reads.push(key); return key === 'recovery' ? undefined : 'root'; } });
    await assert.rejects(prepareWorkflowGoalPolicy(input), e => e.message === E2 &&
      e.cause?.capability === 'initial-sdk-descendant-ancestor-root-release');
    assert.deepEqual(effects, []);
    assert.deepEqual(reads, [], 'qualification must not invoke live getters (TOCTOU)');
  });
}

async function prepareSource() {
  const text = await readFile(new URL('../../src/goal-workflow-runtime.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('runtime.ts', text, ts.ScriptTarget.Latest, true);
  const fns = new Map();
  ast.forEachChild(n => { if (ts.isFunctionDeclaration(n) && n.name) fns.set(n.name.text, n); });
  const body = name => { const f = fns.get(name); assert.ok(f, name);
    assert.ok(!f.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) || name === 'prepareWorkflowGoalPolicy', `${name} private`);
    return f.getText(ast); };
  return { text, body };
}

test('F1 SOURCE: execution consent calls only the pre-bound confirm on the original host, re-checked in the same turn', async () => {
  const { body } = await prepareSource();
  const routed = body('prepareWorkflowGoalPolicyRouted');
  const bind = routed.indexOf('const boundConfirm = initialHost.confirm');
  const gate = routed.indexOf('assertWorkflowGoalExecutionAdmissionQualified(policy.definition');
  assert.ok(bind > 0 && bind < gate, 'confirm identity captured before the pre gate');
  assert.match(routed, /confirm: boundConfirm/);
  assert.match(routed, /initialHost\.confirm === boundConfirm/);
  const call = routed.indexOf('boundConfirm.call(initialHost, preview)');
  const now = routed.lastIndexOf('assertWorkflowGoalExecutionAdmissionQualifiedNow(definition', call);
  assert.ok(call > 0 && now > 0 && !/await/.test(routed.slice(now, routed.indexOf('confirmed = await boundConfirm', now))));
  // The live host.confirm is used only on the non-execution branch.
  const live = routed.indexOf('input.host.confirm(preview)');
  assert.ok(live > call && /else confirmed = await input\.host\.confirm\(preview\)/.test(routed));
});

test('F2 SOURCE: P1/P2 judged from a descriptor snapshot; recovery plan for execution comes from it', async () => {
  const { body } = await prepareSource();
  const q = body('executionRouteQualifies');
  assert.doesNotMatch(q, /input\.(recovery|parentRunId|ancestryRootRunId)/);
  assert.match(q, /policyScopeUnchanged\(input, scope\)/);
  assert.match(body('policyScopeSnapshot'), /getOwnPropertyDescriptor/);
  assert.match(body('prepareWorkflowGoalPolicyRouted'), /execution \? scope\?\.recovery : input\.recovery/);
});

test('F3 SOURCE: E1 re-observes the CT binding; failed or declined admissions retire the route', async () => {
  const { body } = await prepareSource();
  assert.match(body('qualifiedExecutionRouteFor'), /workflowGoalInitialSdkPortAvailable\(bound\.host/);
  const outer = body('prepareWorkflowGoalPolicy');
  assert.match(outer, /catch \(error\) \{\s*if \(routeCell\.route\) qualifiedExecutionRoutes\.delete\(routeCell\.route\);\s*throw error;/);
  assert.match(outer, /prepared === null && routeCell\.route\) qualifiedExecutionRoutes\.delete/);
});

test('F4 SOURCE: brand and E1 compare the same parsed-definition fingerprint', async () => {
  const { body } = await prepareSource();
  assert.match(body('qualifiedExecutionRouteFor'), /bound\.parsedFingerprint !== workflowDefinitionFingerprint\(definition\)/);
  assert.match(body('prepareWorkflowGoalPolicyRouted'), /parsedFingerprint: workflowDefinitionFingerprint\(parsed\)/);
});

test('F5 SOURCE: post-confirm qualification is synchronous up to preparedPolicies.set', async () => {
  const { text, body } = await prepareSource();
  const routed = body('prepareWorkflowGoalPolicyRouted');
  const set = routed.indexOf('preparedPolicies.set(prepared', routed.indexOf('boundConfirm.call(initialHost, preview)'));
  const post = routed.lastIndexOf('assertWorkflowGoalExecutionAdmissionQualifiedNow(definition, () => executionQualifiedNow("post")', set);
  assert.ok(post > 0 && post < set);
  assert.doesNotMatch(routed.slice(post, set), /\bawait\b/);
  assert.equal(text.split(E2).length - 1, 1, 'still exactly one E2 statement');
});
