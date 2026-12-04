// Synthetic offline lifecycle fixtures. NOT genuine consent or native execution proof.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, realpath, lstat, chmod, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileWorkflow } from '../../.tmp/unit/compiler.js';
import { createWorkflowGoalExecutionController } from '../../.tmp/unit/goal-execution-controller.js';
import { captureGoalExecutionInputs } from '../../.tmp/unit/goal-execution-capture.js';
import { goalExecutionRequestFingerprint } from '../../.tmp/unit/goal-execution-session.js';
import { goalHash } from '../../.tmp/unit/goal-json.js';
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
  let rootCurrent = true, rootChecks = 0, phaseChecks = 0, sourceHook;
  const host = { executionFoundation: 'workflow-engine', runtime, currentRuntime: { model: 'fixture/model', thinking: 'high' },
    availableModels: [{ provider: 'fixture', id: 'model', fullId: 'fixture/model', reasoning: true }], confirm: async () => true };
  const input = { cwd, host, policy: compiled.tasks.find(task => task.kind === 'goal'), request: 'Ownership only',
    ancestryRootRunId: options.foreignRoot ? 'other-root' : 'root', parentRunId: 'root',
    assertCurrent: async () => {
      rootChecks++; if (!rootCurrent) throw new Error('original root observer stopped');
      if (sourceHook) await sourceHook();
    } };
  const prepared = await prepareWorkflowGoalPolicy(input);
  assert.ok(prepared);
  if (options.publish !== false) publishWorkflowGoalProfileConfiguration(prepared);
  // The scheduler pass can expire. It must not become the long-lived observer.
  const phaseInput = { ...input, assertCurrent: async () => { phaseChecks++; throw new Error('scheduler pass expired'); } };
  return { input, phaseInput, prepared, runtime, manager, ctx, handlers,
    stopRoot() { rootCurrent = false; }, setSourceHook(hook) { sourceHook = hook; },
    rootChecks: () => rootChecks, phaseChecks: () => phaseChecks };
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

test('T03 original owner drift retires one controller while paid-release/source continuations remain pending', async t => {
  for (const cause of ['session', 'profile']) await t.test(cause, async t => {
    // Existing trusted fixture producer above; its affirmative policy fixture is
    // NONAUTHORITY, not genuine human consent, SDK auth, or paid qualification.
    const f = await fixture(t), lifetime = captureWorkflowGoalHostLifetime(f.phaseInput, f.prepared);
    assert.equal(captureWorkflowGoalHostLifetime(f.phaseInput, f.prepared), lifetime);
    const rootChecksBefore = f.rootChecks();
    const parent = await realpath(await mkdtemp('/private/tmp/g-life-controller-'));
    const releaseEntered = deferred(), releaseGate = deferred();
    const sourceEntered = deferred(), releaseSource = deferred();
    const releaseOwned = deferred();
    let controller, work, sourceWork, ownedDrain;
    let releaseDone = false, sourceDone = false, drainDone = false;
    let captures = 0, drivers = 0, cleanupCalls = 0, paidChecks = 0;
    // The pending continuation is the post-release source re-check (phase
    // "approved", before launch). There is no paid screen to keep pending.
    t.after(async () => {
      releaseGate.resolve(); releaseSource.resolve(); releaseOwned.resolve();
      await Promise.allSettled([work, sourceWork, controller?.stop()]);
      async function writable(path) {
        const info = await lstat(path);
        if (!info.isDirectory() || info.isSymbolicLink()) return;
        await chmod(path, 0o700);
        for (const name of await readdir(path)) await writable(join(path, name));
      }
      await writable(parent); await rm(parent, { recursive: true, force: true });
    });
    const value = { operationId: 'pending-deny', profileId: 'paid', expectedCandidateHash: goalHash({ fixture: 'T03' }) };
    const identity = { operationId: value.operationId, requestFingerprint: goalExecutionRequestFingerprint(value) };
    const options = { lifetime, ownerId: 'original-lifetime-fixture', storeRoot: join(parent, 'journal'),
      socketPath: join(parent, 'submit.sock'), attemptKey: 'original-submit', maximumOperations: 2,
      profiles: [{ id: 'paid', kind: 'paid', profileHash: goalHash({ profile: 'T03' }) }],
      bindOwnedCleanup(drain) { ownedDrain = drain; },
      async captureInputs(input) {
        captures++; assert.equal(input.owner, lifetime); assert.equal(input.epoch, 0);
        assert.equal(input.signal.aborted, false);
        assert.equal(controller.status(identity).acknowledged, true, 'real submission ACK precedes capture');
        return captureGoalExecutionInputs({ root: join(parent, 'capture'), owner: input.owner,
          ownerId: 'original-lifetime-fixture', epoch: input.epoch, operationId: input.request.operationId,
          expectedCandidateHash: input.request.expectedCandidateHash, profileHash: input.profile.profileHash,
          writePaths: ['runner.py'], readPaths: [], maxBytes: 4096,
          files: [{ path: 'runner.py', bytes: Buffer.from('print("NONAUTHORITY")\n'), mode: 0o644 }],
          async assertSourceCurrent(owner, epoch) {
            assert.equal(owner, lifetime); assert.equal(epoch, 0);
            if (controller.status(identity).phase === 'approved') {
              releaseEntered.resolve(); await releaseGate.promise; releaseDone = true;
            }
          } });
      },
      assertPaidAuthority({ request }) { paidChecks++; assert.equal(request.operationId, value.operationId); },
      async driver() { drivers++; throw Error('retired fixture must never launch'); },
    };
    controller = await createWorkflowGoalExecutionController(options);
    await assert.rejects(createWorkflowGoalExecutionController(options), /already allocated/);
    work = controller.execute(value); void work.catch(() => undefined);
    await Promise.race([releaseEntered.promise, work.then(() => { throw Error('pending release never entered'); })]);
    assert.equal(controller.status(identity).phase, 'approved', 'released but not launched');
    assert.equal(paidChecks, 1);
    f.setSourceHook(async () => { sourceEntered.resolve(); await releaseSource.promise; });
    sourceWork = assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime);
    void sourceWork.then(() => { sourceDone = true; }, () => { sourceDone = true; });
    await sourceEntered.promise;
    bindWorkflowGoalHostLifetimeFence(lifetime, () => {
      cleanupCalls++;
      assert.equal(workflowGoalHostLifetimeSignal(lifetime).aborted, true, 'revoke BEFORE owned cleanup');
      return releaseOwned.promise;
    });
    if (cause === 'session') f.manager.id = 'foreign-session';
    else markWorkflowGoalProfilePublicationUnknown(f.prepared);
    assert.throws(() => assertWorkflowGoalHostLifetimeCurrent(lifetime), /stale|untrusted|configuration is not current/);
    assert.equal(workflowGoalHostLifetimeSignal(lifetime).aborted, true);
    const drain = revokeWorkflowGoalHostLifetime(lifetime);
    assert.equal(controller.stop(), drain, 'stop joins the original lifetime drain, never itself from cleanup');
    void drain.then(() => { drainDone = true; }, () => { drainDone = true; });
    await new Promise(setImmediate);
    assert.equal(cleanupCalls, 1); assert.equal(drainDone, false, 'owned cleanup must still be joined');
    assert.equal(releaseDone, false); assert.equal(sourceDone, false);
    releaseOwned.resolve(); await drain; await ownedDrain();
    assert.equal(releaseDone, false); assert.equal(sourceDone, false,
      'retirement must not join the original source observer');
    assert.equal(await lstat(options.socketPath).then(() => true, error => {
      assert.equal(error.code, 'ENOENT'); return false;
    }), false, 'owned submission socket is removed before stop returns');
    f.manager.id = 'session';
    if (cause === 'profile') assert.throws(() => publishWorkflowGoalProfileConfiguration(f.prepared),
      { message: 'Goal profile initial publication unavailable' }, 'original publisher refuses to restore UNKNOWN');
    f.setSourceHook(undefined);
    assert.throws(() => assertWorkflowGoalHostLifetimeCurrent(lifetime), /revoked/);
    assert.throws(() => captureWorkflowGoalHostLifetime(f.phaseInput, f.prepared), cause === 'session'
      ? { message: 'Goal host foreground session lease is stale or untrusted' }
      : { message: 'Goal profile configuration is not current' });
    await assert.rejects(controller.execute({ ...value, operationId: 'new-after-restore' }), /retired|revoked/);
    releaseGate.resolve(); releaseSource.resolve();
    assert.equal((await work).phase, 'revoked', 'retired before launch: definite revocation, nothing sent');
    await assert.rejects(sourceWork, cause === 'session'
      ? { message: 'Goal host foreground session lease is stale or untrusted' }
      : { message: 'Goal original host lifetime revoked' });
    assert.equal(captures, 1); assert.equal(drivers, 0); assert.equal(paidChecks, 1); assert.equal(cleanupCalls, 1);
    assert(f.rootChecks() > rootChecksBefore, 'long work uses the initial root observer');
    assert.equal(f.phaseChecks(), 0, 'expired scheduler assertCurrent is never retained');
    assert.throws(() => controller.result(identity), /not settled/);
  });
});

test('cleanup cannot join its own lifetime drain', async t => {
  const f = await fixture(t), handle = captureWorkflowGoalHostLifetime(f.input, f.prepared);
  bindWorkflowGoalHostLifetimeFence(handle, () => revokeWorkflowGoalHostLifetime(handle));
  await assert.rejects(revokeWorkflowGoalHostLifetime(handle), /cannot join its own/);
});
