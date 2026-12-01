// Run the real ordinary Goal scheduler. The SDK seam supplies a completed planner
// and a stale result snapshot; no SDK worker, provider or native lane is started.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withMaterializedRawHost } from '../raw-host-fixture.mjs';

export async function staleGoal(unit, cwd, runId, rootInterrupted = false) {
  const { runWorkflowSpec, stopWorkflowWatchersForTests } = await import(unit + 'engine.js');
  const { readRunRecord } = await import(unit + 'store.js');
  const { workflowDefinitionFingerprint } = await import(unit + 'execution-profile.js');
  const { installGoalHostSessionIssuer } = await import(unit + 'goal-host-session.js');
  const { createWorkflowGoalEngineRuntime } = await import(unit + 'goal-workflow-engine-runtime.js');
  const { setSubagentApiForTests } = await import(unit + 'subagent-backend.js');
  const api = await import('@agwab/pi-subagent/api');
  const handlers = new Map();
  const session = installGoalHostSessionIssuer({ on(name, handler) { handlers.set(name, handler); } });
  await handlers.get('session_start')({}, { cwd, sessionManager: {
    getSessionId: () => 'ki-offline', getSessionFile: () => join(cwd, 'session.jsonl'), getCwd: () => cwd,
  } });
  const currentRuntime = { model: 'fixture/model', thinking: 'high' };
  const definition = { schemaVersion: 1, name: 'ki-initial-producer', goal: {
    objective: 'Produce the first result.', criteria: [{ id: 'exact', verifier: { kind: 'deterministic', producerId: 'json-exact-value-v1', target: 'artifact',
      subject: { resultSlot: 'result', artifact: 'control' }, config: { comparison: 'canonical-json-equality', expected: { accepted: true } } } }],
    authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ['read', 'verify'] },
  }, executionProfiles: { captured: Object.fromEntries(['planner', 'worker', 'verifier', 'synthesis', 'judge'].map(r => [`goal.$${r}`, currentRuntime])) },
    defaultExecutionProfile: 'captured' };
  let admitted;
  const host = { runtime: createWorkflowGoalEngineRuntime(session), executionFoundation: 'workflow-engine', currentRuntime,
    availableModels: [{ provider: 'fixture', id: 'model', fullId: 'fixture/model', reasoning: true }], confirm: async preview => { admitted = preview.definition; return true; } };
  await mkdir(join(cwd, '.pi', 'agents'), { recursive: true });
  await writeFile(join(cwd, '.pi', 'agents', 'researcher.md'), '---\ndescription: offline KI fixture\ntools: read\nreadOnly: true\n---\nPlan only.\n');
  const spec = join(cwd, 'ki-goal.json');
  await writeFile(spec, JSON.stringify(definition));
  const snapshots = new Map(), pending = new Map();
  withMaterializedRawHost(setSubagentApiForTests)({
    createDurableLaunchBarrierV2: api.createDurableLaunchBarrierV2,
    durableLaunchBarrierDigest: api.durableLaunchBarrierDigest,
    waitForDurableLaunchBarrierV2Ready: api.waitForDurableLaunchBarrierV2Ready,
    resolveDurableLaunchBarrierV2Release: api.resolveDurableLaunchBarrierV2Release,
    revokeDurableLaunchBarrierV2: api.revokeDurableLaunchBarrierV2,
    readDurableLaunchBarrierV2State: api.readDurableLaunchBarrierV2State,
    async runSubagent(options) {
      const n = pending.size + 1;
      assert.ok(n <= (rootInterrupted ? 1 : 2), 'native/post-producer work must not launch');
      const runId = `ki_worker_${n}`, attemptId = `ki_attempt_${n}`;
      const descriptor = options.durableLaunchBarrier;
      const body = { schema: 'pi-subagent-durable-launch-barrier-ready-v2', barrierIdentitySha256: descriptor.identitySha256,
        challenge: descriptor.challenge, decisionNonce: descriptor.decisionNonce, subjectSha256: descriptor.subjectSha256,
        authorityBindingSha256: descriptor.authorityBindingSha256, runId, attemptId, workerPid: process.pid,
        launchPayloadSha256: 'c'.repeat(64), executionPlanSha256: 'd'.repeat(64) };
      await writeFile(descriptor.readyPath, JSON.stringify({ ...body, readySha256: api.durableLaunchBarrierDigest(body) }), { flag: 'wx', mode: 0o600 });
      pending.set(runId, { options, n });
      return { runId, attemptId, status: 'running' };
    },
    async waitForDurableLaunchBarrierV2Ack(descriptor, release) {
      const { runId, attemptId } = release;
      const { options, n } = pending.get(runId);
      const artifactDir = join(cwd, options.runsDir, runId, 'attempts', attemptId);
      await mkdir(artifactDir, { recursive: true });
      // as the pinned SDK registry: an (empty) per-task `.locks` directory remains beside the backend run after it ends
      await mkdir(join(cwd, options.runsDir, '.locks'), { recursive: true });
      const stale = rootInterrupted || n === 2, status = stale ? 'failed' : 'completed';
      const control = { schema: 'goal-root-plan-v1', digest: workflowDefinitionFingerprint(admitted), proposedTasks: [{ id: 'result', prompt: 'Produce initial result' }] };
      const times = { startedAt: new Date().toISOString(), completedAt: new Date().toISOString() };
      await writeFile(join(artifactDir, 'output.log'), stale ? '' : `<control>\n${JSON.stringify(control)}\n</control>\n<analysis>\nOffline KI fixture\n</analysis>\n<refs>\n[]\n</refs>`);
      await writeFile(join(artifactDir, 'stderr.log'), stale ? 'active attempt is stale/orphaned\n' : '');
      await writeFile(join(artifactDir, 'result.json'), JSON.stringify({ runId, attemptId, status, failureKind: stale ? 'stale' : null,
        exitCode: stale ? 1 : 0, ...times }));
      snapshots.set(runId, { runId, attemptId, backend: 'headless', status, failureKind: stale ? 'stale' : null, ...times,
        logs: ['output', 'stderr', 'result'].map(type => ({ type, path: type === 'result' ? 'result.json' : `${type}.log`, artifactCwd: artifactDir })),
        metadata: { contextLengthExceeded: false }, attempts: [{ attemptId, status }] });
      const body = { schema: 'pi-subagent-durable-launch-barrier-ack-v2', barrierIdentitySha256: descriptor.identitySha256,
        challenge: descriptor.challenge, decisionNonce: descriptor.decisionNonce, runId, attemptId,
        readySha256: release.readySha256, decisionSha256: release.decisionSha256 };
      const ack = { ...body, ackSha256: api.durableLaunchBarrierDigest(body) };
      await writeFile(descriptor.ackPath, JSON.stringify(ack), { flag: 'wx', mode: 0o600 });
      return ack;
    },
    async getSubagentStatus({ runId }) { return snapshots.get(runId) ?? null; },
    async reconcileSubagentRun() { return {}; },
    async interruptSubagent({ runId }) { return { runId, status: 'already-terminal', record: snapshots.get(runId) }; },
  });
  try {
    let run = await runWorkflowSpec(spec, cwd, { runId, goalPolicyHost: host, executionProfile: 'captured' });
    assert.equal(run.runId, runId);
    const deadline = Date.now() + 15_000;
    while (run.status === 'running' && Date.now() < deadline) {
      await delay(25);
      run = await readRunRecord(cwd, runId);
    }
    assert.equal(run.status, 'interrupted', JSON.stringify(run.tasks.map(t => [t.specId, t.status, t.statusDetail, t.lastMessage])));
    assert.equal(pending.size, rootInterrupted ? 1 : 2);
    assert.equal(run.tasks.find(t => t.specId === 'goal.main').statusDetail, 'skipped_after_dependency_failure');
    return run;
  } finally {
    await stopWorkflowWatchersForTests([cwd]);
    await handlers.get('session_shutdown')({}, {});
    setSubagentApiForTests(undefined);
  }
}
