// T06 negative boundary only. Real local leases/SSH, controlled channel inputs.
// NOT genuine human consent, original Root private-seal authority, or family support.
import test from 'node:test';
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, access } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { assertGoalScopeObservableBeforeConsent, prepareWorkflowGoalPolicy, assertWorkflowGoalInitialSdkRequest } from '../../.tmp/unit/goal-workflow-runtime.js';
import { workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { installGoalHostSessionIssuer } from '../../.tmp/unit/goal-host-session.js';
import { createWorkflowGoalEngineRuntime } from '../../.tmp/unit/goal-workflow-engine-runtime.js';
import { createGoalRequestBudget, openGoalRequestBudgetChannel } from '../../.tmp/unit/workflow-goal-workspace-tools.js';
import { openGoalAuthenticatedLocalSession } from '../../.tmp/unit/goal-authenticated-local-channel.js';
import { withRunLease, queueRunLeaseAfterRelease, workflowRunDir, setRunLeaseTestHooksForTests } from '../../.tmp/unit/store.js';
import { runInitialSdkNativeSupplier } from '../../.tmp/unit/goal-initial-sdk-native-supplier.js';
import { INITIAL_SDK_PACKAGE } from '../../.tmp/unit/goal-initial-sdk-source.js';
const capability = 'initial-sdk-descendant-ancestor-root-release';
const required = ['original-ancestor-root-owner', 'successful-physical-release-observer', 'currentness-and-epoch', 'same-peer-release-ack', 'original-child-attempt'];
const sha = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function definition(depth) {
  return parseGoalWorkflowSpec({ schemaVersion: 1, name: 'ancestor-release-negative-data', goal: {
    objective: 'Negative DATA, never an admitted execution',
    criteria: [{ id: 'exact', verifier: { kind: 'deterministic', producerId: 'json-exact-value-v1', target: 'artifact', subject: { resultSlot: 'result', artifact: 'control', path: '$.accepted' }, config: { comparison: 'canonical-json-equality', expected: true } } }],
    // Schema-valid declaration DATA is still neither installation qualification
    // nor lineage custody. Both existing closed gates refuse before effects.
    authority: { allowedPaths: ['work/PLAN.json', 'work/runner.py', 'work/test_campaign.py'], protectedPaths: [],
      allowedEffects: ['read', 'candidate-write', 'verify', 'workflow-create', 'execute-offline', 'request-benchmark'],
      execution: { profile: 'campaign-python-v1', imageId: `sha256:${'a'.repeat(64)}`,
        planPath: 'work/PLAN.json', runnerPath: 'work/runner.py', offlineTestPath: 'work/test_campaign.py', paidApproval: 'required',
        limits: { jobs: 10, jobTimeoutMs: 120000, memoryMiB: 512, pids: 64, scratchMiB: 64,
          inputBytes: 1048576, outputBytes: 1048576, campaignRequests: 80, outputTokensPerRequest: 8192, campaignConcurrency: 2, trials: 32 } } }, 
    ...(depth === undefined ? {} : { nesting: { maxDepth: depth } }),
  } });
}
function unsupported(error, message) {
  assert.equal(error.message, message); // Preserve the original gate verbatim.
  assert.equal(error.cause?.capability, capability);
  assert.equal(error.cause?.supported, false);
  assert.deepEqual(error.cause?.requiredCustody, required);
  assert.match(error.cause?.reason ?? '', /child lease release.*lineage JSON.*cannot substitute/);
  assert.equal(Object.isFrozen(error.cause), true);
  assert.equal(Object.isFrozen(error.cause.requiredCustody), true);
  return true;
}
for (const depth of [undefined, 1, 2, 3]) test(`T06 pre-consent and admission refuse unsupported descendant scope, depth=${depth}`, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'ga-pre-')); t.after(() => rm(cwd, { recursive: true, force: true }));
  const missing = join(cwd, 'not-created'), spec = definition(depth);
  const before = JSON.stringify(spec);
  await assert.rejects(assertGoalScopeObservableBeforeConsent(missing, spec), error => unsupported(error,
    'Goal execution host integration is not available; no execution consent or run can be issued'));
  const issuer = installGoalHostSessionIssuer({ on() {} });
  const runtime = createWorkflowGoalEngineRuntime(issuer);
  let effects = 0;
  const forbidden = () => { effects++; throw Error('FORBIDDEN consent/source/auth effect'); };
  const policy = { kind: 'goal', goal: { definition: spec, definitionFingerprint: workflowDefinitionFingerprint(spec) } };
  await assert.rejects(prepareWorkflowGoalPolicy({ cwd: missing, host: { runtime, confirm: forbidden }, policy,
    request: 'Negative DATA', parentRunId: 'child', ancestryRootRunId: 'ancestor', assertCurrent: forbidden }), error => unsupported(error,
    'Goal execution host integration is not available; no execution admission can be issued'));
  assert.equal(effects, 0); assert.equal(JSON.stringify(spec), before);
  await assert.rejects(access(missing), { code: 'ENOENT' });
});

test('T06 production root-only release producer and all derived pre-consent refusals stay closed', async () => {
  const source = await readFile(new URL('../../src/goal-workflow-runtime.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('runtime.ts', source, ts.ScriptTarget.Latest, true);
  const calls = []; const errors = [];
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'queueRunLeaseAfterRelease') calls.push(node);
    if (ts.isNewExpression(node) && node.expression.getText(ast) === 'Error' && node.arguments?.[0] &&
      /(?:derived execution is unsupported|execution-bearing derived Goals are unsupported)/.test(node.arguments[0].getText(ast))) errors.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.equal(calls.length, 1);
  const call = calls[0]; let guard = call.parent;
  while (guard && !ts.isIfStatement(guard)) guard = guard.parent;
  assert.ok(guard);
  assert.equal(guard.expression.getText(ast).replace(/\s+/g, ' '), '!binding.child && !run.parentRunId && input.parentRunId === run.runId && input.ancestryRootRunId === run.runId && (run.rootRunId ?? run.runId) === run.runId');
  assert.deepEqual(call.arguments.map(a => a.getText(ast)), ['cwd', 'run.runId']);
  assert.equal(errors.length, 3);
  for (const error of errors) assert.match(error.arguments[1]?.getText(ast) ?? '', /cause: initialSdkAncestorReleaseUnsupported/);
  assert.match(source, /const initialSdkRequest: WorkflowGoalInitialSdkRequest \| undefined = initialLifetime/);
  assert.match(source, /initialLifetime = initialRelease && initialBroker\?\.workflowGoalInitialSdkPortAvailable/);
});

async function leaseFixture(t) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'ga-')));
  t.after(async () => { setRunLeaseTestHooksForTests(); await rm(cwd, { recursive: true, force: true }); });
  let child, childObserved = 0;
  await withRunLease(cwd, 'child', async () => { child = queueRunLeaseAfterRelease(cwd, 'child'); }, () => { childObserved++; });
  await child.wait(new AbortController().signal);
  assert.equal(childObserved, 1); assert.equal(existsSync(join(workflowRunDir(cwd, 'child'), 'supervisor.lock')), false);
  return { cwd, child };
}
async function controlledChannel(t, f, suffix) {
  const budget = createGoalRequestBudget(80), stop = new AbortController();
  let auth = 0, current = 0;
  // Stronger negative: deliberately pass the child's genuine wait to exported
  // channel MECHANICS. Production never supplies it (root-only AST above).
  // Its root-lease-only label is explicitly NOT proof of the ancestor Root.
  const channel = await openGoalRequestBudgetChannel({ directory: join(f.cwd, suffix), evidenceRoot: join(f.cwd, 'evidence-' + suffix),
    identity: { fixture: 'CONTROLLED_NOT_ORIGINAL', runId: 'child', rootRunId: 'ancestor' }, attemptKey: 'child-attempt', model: 'fixture/model', budget,
    initialRelease: f.child, initialAuth: async () => { auth++; throw Error('FORBIDDEN auth'); },
    current: async () => { current++; return 'CONTROLLED_NOT_ORIGINAL'; }, live() {}, stopped: stop.signal });
  t.after(() => channel.drain());
  const text = await readFile(channel.extensionPath, 'utf8');
  const marker = 'registerGoalRequestBudget(pi, ';
  const binding = JSON.parse(text.slice(text.indexOf(marker) + marker.length, text.lastIndexOf(', "fixture/model");')));
  assert.equal(channel.initialSdkPort.sdkEntry, 'refused');
  return { channel, binding, budget, counts: () => ({ auth, current }) };
}
for (const mode of ['ancestor-held', 'ancestor-release-failed', 'foreign-root', 'both-released']) initialSdkTest(`T06 child release/lineage JSON grants no initial auth: ${mode}`, async t => {
  const f = await leaseFixture(t); let ancestorObserved = 0, ancestorWait;
  const exercise = async () => {
    const c = await controlledChannel(t, f, 'rpc');
    const session = await openGoalAuthenticatedLocalSession(c.binding);
    try {
      const send = payload => session.exchange(payload, { operationId: 'negative-' + sha(payload).slice(0, 16), fingerprint: sha(payload) });
      const lineage = { rootRunId: 'ancestor', parentRunId: 'ancestor', runId: 'child', attemptKey: 'child-attempt', epoch: 0,
        released: true, physicalRelease: true, sdkEntry: 'admitted', lineageHash: 'a'.repeat(64) };
      for (const forged of [{ action: 'initial-release', ...lineage }, { action: 'initial-release', lineage },
        { action: 'initial-release', receipt: { status: 'observed', scope: 'root-lease-only', sdkEntry: 'admitted' } }])
        assert.deepEqual(await send(forged), { status: 'denied', sdkEntry: 'refused' });
      const release = await send({ action: 'initial-release' });
      assert.deepEqual(release, { status: 'observed', scope: 'root-lease-only', sdkEntry: 'refused' });
      assert.equal(ancestorObserved, mode === 'both-released' ? 1 : 0);
      for (const action of ['initial-reserve', 'initial-auth', 'initial-wire', 'initial-unsent']) {
        const payload = { action, id: 'request', commitment: 'b'.repeat(64), ...(action === 'initial-reserve' ? { model: 'fixture/model' } : {}) };
        assert.deepEqual(await send(payload), { status: 'denied', sdkEntry: 'refused' });
        assert.deepEqual(await send({ ...payload, lineage }), { status: 'denied', sdkEntry: 'refused' });
      }
      for (const dto of [lineage, { ...lineage, release }, JSON.parse(JSON.stringify(lineage))])
        assert.throws(() => assertWorkflowGoalInitialSdkRequest(dto, {}, new AbortController().signal), /original initial SDK request custody unavailable/);
      assert.equal(c.counts().auth, 0); assert.equal(await c.budget.settledRequestCount(), 0); c.budget.assertSettled();
      console.log(JSON.stringify({ scope: 'CONTROLLED_CHILD_RELEASE_REFUSAL_NOT_ROOT_QUALIFICATION', mode, childReleased: true, ancestorObserved, auth: c.counts().auth, requests: 0 }));
    } finally { await session.close(); await c.channel.drain(); }
  };
  if (mode === 'ancestor-held') {
    await withRunLease(f.cwd, 'ancestor', async () => {
      assert.equal(existsSync(join(workflowRunDir(f.cwd, 'ancestor'), 'supervisor.lock')), true);
      await exercise(); assert.equal(ancestorObserved, 0);
    }, () => { ancestorObserved++; });
    assert.equal(ancestorObserved, 1); // Later physical release cannot upgrade old DATA.
  } else if (mode === 'ancestor-release-failed') {
    setRunLeaseTestHooksForTests({ onBeforeReleaseLockRename({ lockFile }) {
      if (lockFile === join(workflowRunDir(f.cwd, 'ancestor'), 'supervisor.lock')) throw Error('CONTROLLED physical release failure');
    } });
    await withRunLease(f.cwd, 'ancestor', async () => {
      ancestorWait = queueRunLeaseAfterRelease(f.cwd, 'ancestor').wait(new AbortController().signal); void ancestorWait.catch(() => {});
    }, () => { ancestorObserved++; });
    await assert.rejects(ancestorWait, /wait refused/); assert.equal(ancestorObserved, 0); setRunLeaseTestHooksForTests(); await exercise();
  } else if (mode === 'foreign-root') {
    await withRunLease(f.cwd, 'foreign-root', async () => {
      assert.throws(() => queueRunLeaseAfterRelease(f.cwd, 'ancestor'), /original live/);
      assert.throws(() => queueRunLeaseAfterRelease(join(f.cwd, 'foreign-cwd'), 'foreign-root'), /original live/);
    }, () => undefined);
    await exercise();
  } else {
    await withRunLease(f.cwd, 'ancestor', async () => {}, () => { ancestorObserved++; }); await exercise();
  }
});

initialSdkTest('T06 actual supplier after controlled child release refuses before SDK import/auth', async t => {
  const f = await leaseFixture(t), c = await controlledChannel(t, f, 'supplier-rpc');
  let sdkImportRequests = 0;
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (specifier.includes(INITIAL_SDK_PACKAGE)) { sdkImportRequests++; throw Error('FORBIDDEN SDK import'); }
    return next(specifier, context);
  } });
  try {
    await assert.rejects(runInitialSdkNativeSupplier({ channel: c.binding, signal: new AbortController().signal, args: [], cwd: f.cwd,
      agentDir: join(f.cwd, 'agent'), discovery: join(f.cwd, 'discovery') }), /original import\/auth qualification incomplete/);
    assert.equal(sdkImportRequests, 0); assert.equal(c.counts().auth, 0); assert.equal(await c.budget.settledRequestCount(), 0);
  } finally { hook.deregister(); await c.channel.drain(); }
});
