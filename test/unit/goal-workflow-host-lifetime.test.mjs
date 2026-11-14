// Synthetic offline lifecycle fixtures. NOT genuine consent or native execution proof.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileWorkflow } from '../../.tmp/unit/compiler.js';
import { installGoalHostSessionIssuer } from '../../.tmp/unit/goal-host-session.js';
import { createWorkflowGoalEngineRuntime } from '../../.tmp/unit/goal-workflow-engine-runtime.js';
import {
  prepareWorkflowGoalPolicy, publishWorkflowGoalProfileConfiguration, markWorkflowGoalProfilePublicationUnknown,
  captureWorkflowGoalHostLifetime, assertWorkflowGoalHostLifetimeCurrent, assertWorkflowGoalHostLifetimeSourcesCurrent,
  bindWorkflowGoalHostLifetimeFence, workflowGoalHostLifetimeSignal, revokeWorkflowGoalHostLifetime,
} from '../../.tmp/unit/goal-workflow-runtime.js';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function fixture(t, options = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'goal-host-life-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.pi', 'agents'), { recursive: true });
  await writeFile(join(cwd, '.pi', 'agents', 'researcher.md'), '---\ntools: read\nreadOnly: true\n---\nFrozen fixture agent.\n');
  const handlers = new Map();
  const issuer = installGoalHostSessionIssuer({ on(name, callback) { handlers.set(name, callback); } });
  const manager = { id: 'session', getSessionId() { return this.id; }, getSessionFile: () => join(cwd, 'session.jsonl'), getCwd: () => cwd };
  const ctx = { cwd, sessionManager: manager };
  await handlers.get('session_start')({}, ctx);
  const runtime = createWorkflowGoalEngineRuntime(issuer);
  const definition = { schemaVersion: 1, name: 'host-lifetime', goal: {
    objective: 'Observe original native ownership, never execute',
    criteria: [{ id: 'exact', verifier: { kind: 'deterministic', producerId: 'json-exact-value-v1', target: 'artifact',
      subject: { resultSlot: 'result', artifact: 'control', path: '$.accepted' },
      config: { comparison: 'canonical-json-equality', expected: true } } }],
    authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ['read', 'verify', 'workflow-create'] }, nesting: { maxDepth: 3 },
  } };
  const compiled = await compileWorkflow(definition, { cwd, specPath: join(cwd, 'goal.json') });
  let rootCurrent = true, rootChecks = 0, phaseChecks = 0;
  const host = { executionFoundation: 'workflow-engine', runtime, currentRuntime: { model: 'fixture/model', thinking: 'high' },
    availableModels: [{ provider: 'fixture', id: 'model', fullId: 'fixture/model', reasoning: true }], confirm: async () => true };
  const input = { cwd, host, policy: compiled.tasks.find(task => task.kind === 'goal'), request: 'Ownership only',
    ancestryRootRunId: options.foreignRoot ? 'other-root' : 'root', parentRunId: 'root',
    assertCurrent: async () => { rootChecks++; if (!rootCurrent) throw new Error('original root observer stopped'); } };
  const prepared = await prepareWorkflowGoalPolicy(input);
  assert.ok(prepared);
  if (options.publish !== false) publishWorkflowGoalProfileConfiguration(prepared);
  // The scheduler pass can expire. It must not become the long-lived observer.
  const phaseInput = { ...input, assertCurrent: async () => { phaseChecks++; throw new Error('scheduler pass expired'); } };
  return { input, phaseInput, prepared, runtime, manager, ctx, handlers,
    stopRoot() { rootCurrent = false; }, rootChecks: () => rootChecks, phaseChecks: () => phaseChecks };
}

test('original published root lifetime uses initial source observer, never an expired scheduler pass', async t => {
  const f = await fixture(t), before = f.rootChecks();
  const handle = captureWorkflowGoalHostLifetime(f.phaseInput, f.prepared);
  assert.equal(captureWorkflowGoalHostLifetime(f.phaseInput, f.prepared), handle);
  assertWorkflowGoalHostLifetimeCurrent(handle);
  await assertWorkflowGoalHostLifetimeSourcesCurrent(handle);
  assert(f.rootChecks() > before);
  assert.equal(f.phaseChecks(), 0);
  assert.equal(workflowGoalHostLifetimeSignal(handle).aborted, false);
  assert(Object.isFrozen(handle));
  await revokeWorkflowGoalHostLifetime(handle);
});

test('copied handles, unconfirmed publication and foreign root bindings cannot mint or reuse owner lifetime', async t => {
  const f = await fixture(t, { publish: false });
  assert.throws(() => captureWorkflowGoalHostLifetime(f.input, f.prepared), /configuration is not current/);
  publishWorkflowGoalProfileConfiguration(f.prepared);
  const handle = captureWorkflowGoalHostLifetime(f.input, f.prepared);
  for (const copy of [{}, { ...handle }, JSON.parse(JSON.stringify(handle))]) {
    assert.throws(() => assertWorkflowGoalHostLifetimeCurrent(copy), /original host lifetime required/);
    assert.throws(() => workflowGoalHostLifetimeSignal(copy), /original host lifetime required/);
  }
  assert.throws(() => f.runtime.bindWorkflowEngineSessionFence({}, () => {}), /session admission unavailable/);
  const nested = await fixture(t, { foreignRoot: true });
  assert.throws(() => captureWorkflowGoalHostLifetime(nested.input, nested.prepared), /original root confirmation owner/);
  assert.throws(() => captureWorkflowGoalHostLifetime(f.input, nested.prepared), /unavailable or mismatched/);
  await revokeWorkflowGoalHostLifetime(handle);
});

test('session transition revokes before awaiting original owned cleanup', async t => {
  const f = await fixture(t), handle = captureWorkflowGoalHostLifetime(f.input, f.prepared), gate = deferred();
  let entered = false, completed = false;
  bindWorkflowGoalHostLifetimeFence(handle, () => { entered = true; return gate.promise; });
  const switching = f.handlers.get('session_before_switch')({ reason: 'new' }, f.ctx);
  void switching.then(() => { completed = true; });
  assert.equal(workflowGoalHostLifetimeSignal(handle).aborted, true);
  assert.equal(entered, true);
  await Promise.resolve(); assert.equal(completed, false);
  assert.throws(() => assertWorkflowGoalHostLifetimeCurrent(handle), /revoked/);
  gate.resolve(); await switching;
  assert.throws(() => captureWorkflowGoalHostLifetime(f.input, f.prepared), /stale or untrusted/);
});

test('profile UNKNOWN and original-root observer rejection each revoke once', async t => {
  for (const cause of ['profile', 'source']) {
    const f = await fixture(t), handle = captureWorkflowGoalHostLifetime(f.input, f.prepared);
    let stopped = 0;
    bindWorkflowGoalHostLifetimeFence(handle, () => { stopped++; });
    if (cause === 'profile') {
      markWorkflowGoalProfilePublicationUnknown(f.prepared);
      assert.throws(() => assertWorkflowGoalHostLifetimeCurrent(handle), /configuration is not current/);
    } else {
      f.stopRoot(); await assert.rejects(assertWorkflowGoalHostLifetimeSourcesCurrent(handle), /original root observer stopped/);
    }
    await revokeWorkflowGoalHostLifetime(handle);
    assert.equal(workflowGoalHostLifetimeSignal(handle).aborted, true);
    assert.equal(stopped, 1);
    assert.throws(() => captureWorkflowGoalHostLifetime(f.input, f.prepared));
  }
});

test('observed foreground identity drift invokes original fences and cannot be undone by restoring text', async t => {
  const f = await fixture(t), handle = captureWorkflowGoalHostLifetime(f.input, f.prepared);
  let stopped = 0;
  bindWorkflowGoalHostLifetimeFence(handle, () => { stopped++; });
  f.manager.id = 'other';
  assert.throws(() => assertWorkflowGoalHostLifetimeCurrent(handle), /stale or untrusted/);
  assert.equal(stopped, 1);
  f.manager.id = 'session';
  assert.throws(() => captureWorkflowGoalHostLifetime(f.input, f.prepared), /stale or untrusted/);
  await revokeWorkflowGoalHostLifetime(handle);
});

test('abort-listener reentry shares one drain and never executes cleanup twice', async t => {
  const f = await fixture(t), handle = captureWorkflowGoalHostLifetime(f.input, f.prepared);
  let reentered, stopped = 0;
  workflowGoalHostLifetimeSignal(handle).addEventListener('abort', () => { reentered = revokeWorkflowGoalHostLifetime(handle); }, { once: true });
  bindWorkflowGoalHostLifetimeFence(handle, () => { stopped++; });
  const drain = revokeWorkflowGoalHostLifetime(handle);
  assert.equal(reentered, drain); assert.equal(revokeWorkflowGoalHostLifetime(handle), drain);
  await drain; assert.equal(stopped, 1);
  assert.throws(() => bindWorkflowGoalHostLifetimeFence(handle, () => {}), /revoked/);
});

test('one cleanup failure cannot detach another original cleanup or re-open the lifetime', async t => {
  const f = await fixture(t), handle = captureWorkflowGoalHostLifetime(f.input, f.prepared), gate = deferred();
  let completed = false;
  bindWorkflowGoalHostLifetimeFence(handle, () => { throw new Error('owned flush uncertain'); });
  bindWorkflowGoalHostLifetimeFence(handle, () => gate.promise);
  const drain = revokeWorkflowGoalHostLifetime(handle), rejected = assert.rejects(drain, /owned flush uncertain/);
  void drain.then(() => { completed = true; }, () => { completed = true; });
  await new Promise(setImmediate); assert.equal(completed, false);
  gate.resolve(); await rejected;
  assert.throws(() => captureWorkflowGoalHostLifetime(f.input, f.prepared), /revoked/);
});

test('async cleanup cannot await or return its own lifetime drain', async t => {
  for (const form of ['await', 'return']) {
    const f = await fixture(t), handle = captureWorkflowGoalHostLifetime(f.input, f.prepared);
    bindWorkflowGoalHostLifetimeFence(handle, form === 'await'
      ? async () => { await Promise.resolve(); await revokeWorkflowGoalHostLifetime(handle); }
      : async () => { await Promise.resolve(); return revokeWorkflowGoalHostLifetime(handle); });
    const outcome = await Promise.race([
      revokeWorkflowGoalHostLifetime(handle).then(() => 'unexpected-success', error => error.message),
      new Promise(resolve => setImmediate(() => resolve('still-pending'))),
    ]);
    assert.match(outcome, /cannot join its own/, form);
  }
});

test('cleanup cannot join its own lifetime drain', async t => {
  const f = await fixture(t), handle = captureWorkflowGoalHostLifetime(f.input, f.prepared);
  bindWorkflowGoalHostLifetimeFence(handle, () => revokeWorkflowGoalHostLifetime(handle));
  await assert.rejects(revokeWorkflowGoalHostLifetime(handle), /cannot join its own/);
});
