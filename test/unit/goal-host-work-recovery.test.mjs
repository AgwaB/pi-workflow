// T11 NONAUTHORITY negative controls. Existing trusted owner fixture only;
// saved JSON is deliberately NOT a live admission, consent, or paid capability.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createGoalHostWorkQueue } from '../../.tmp/unit/goal-host-work.js';
import { workflowGoalHostLifetimeSignal } from '../../.tmp/unit/goal-workflow-runtime.js';
import { compileWorkflow } from '../../.tmp/unit/compiler.js';
import { scheduleRun } from '../../.tmp/unit/engine.js';
import { createRunRecord, writeRunRecord, readRunRecord, writeStaticRunArtifacts,
  flushPendingIndexUpdatesForTests, withRunLease, setRunLeaseTestHooksForTests,
  requestWorkflowStop, readWorkflowStopIntent } from '../../.tmp/unit/store.js';
import { goalHostWorkFixture } from './helpers/goal-host-work-fixture.mjs';
const agentDir = await mkdtemp(join(tmpdir(), 'workflow-unit-agent-'));
process.env.PI_CODING_AGENT_DIR = agentDir;
after(async () => { await flushPendingIndexUpdatesForTests(); await rm(agentDir, { recursive: true, force: true }); });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const identity = n => ({ id: `generation-${n}`, fingerprint: String(n).repeat(64) });
async function until(predicate) { const end = Date.now() + 5000; while (!predicate()) { assert.ok(Date.now() < end, 'bounded fixture wait'); await delay(5); } }

async function savedWaiting(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'goal-cold-waiting-'));
  t.after(async () => { await flushPendingIndexUpdatesForTests(); await rm(cwd, { recursive: true, force: true }); });
  const flow = await compileWorkflow({ schemaVersion: 1, name: 'saved-waiting-negative', goal: {
    objective: 'Saved labels must never restore host ownership', criteria: [{ id: 'exact', verifier: {
      kind: 'deterministic', producerId: 'json-exact-value-v1', target: 'artifact',
      subject: { resultSlot: 'result', artifact: 'control', path: '$.accepted' },
      config: { comparison: 'canonical-json-equality', expected: true } } }],
    authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ['read', 'verify', 'workflow-create'] },
    nesting: { maxDepth: 3 },
  } }, { cwd, specPath: join(cwd, 'goal.json') });
  const { run } = await createRunRecord(cwd, flow, join(cwd, 'goal.json'), { initialize: false });
  await writeFile(run.specPath, '{}');
  run.goalParticipation = { schemaVersion: 1, resumeRequired: false, goalPaths: ['goal'] };
  const policy = run.tasks.find(task => task.kind === 'goal');
  policy.status = 'running'; policy.statusDetail = 'goal_host_work_waiting';
  await writeStaticRunArtifacts(cwd, run, flow, {}); await writeRunRecord(cwd, run);
  return { cwd, run, flow, policy };
}

for (const hostPresent of [false, true]) test(`T11 cold saved waiting blocks before any host admission (host=${hostPresent})`, async t => {
  const f = await savedWaiting(t); let hostReads = 0;
  const options = hostPresent ? { goalPolicyHost: new Proxy({}, { get() { hostReads++; throw Error('cold waiting must refuse before host/consent'); } }) } : {};
  const result = await scheduleRun(f.cwd, f.run.runId, f.flow, options);
  const policy = result.tasks.find(task => task.taskId === f.policy.taskId);
  assert.equal(policy.status, 'blocked', 'saved waiting without the original live queue must not remain running');
  assert.equal(policy.statusDetail, 'goal_host_work_owner_required');
  assert.equal(result.goalParticipation.resumeRequired, true);
  assert.equal(hostReads, 0, 'unsupported recovery refuses before host/consent inspection');
  assert.match(policy.lastMessage, /UNKNOWN outcome; it is not resumed or retried/);
  const again = await scheduleRun(f.cwd, f.run.runId, f.flow);
  assert.equal(again.tasks.find(task => task.taskId === f.policy.taskId).status, 'blocked', 'no automatic retry');
});

test('T11 a fresh process cannot turn durable waiting JSON into a live queue', { timeout: 15000 }, async t => {
  const f = await savedWaiting(t);
  const engine = new URL('../../.tmp/unit/engine.js', import.meta.url).href;
  const script = `import assert from 'node:assert/strict'; import {scheduleRun} from ${JSON.stringify(engine)}; const run=await scheduleRun(${JSON.stringify(f.cwd)},${JSON.stringify(f.run.runId)}); const p=run.tasks.find(t=>t.kind==='goal'); assert.equal(p.status,'blocked'); assert.equal(p.statusDetail,'goal_host_work_owner_required'); console.log('COLD_NO_REPLAY');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  assert.equal(code, 0, output); assert.match(output, /COLD_NO_REPLAY/);
  assert.equal((await readRunRecord(f.cwd, f.run.runId)).tasks.find(task => task.kind === 'goal').status, 'blocked');
});

test('T11 cold published stop retains its disposition without inventing cleanup authority', async t => {
  const f = await savedWaiting(t);
  await requestWorkflowStop(f.cwd, f.run.runId);
  const before = await readWorkflowStopIntent(f.cwd, f.run.runId);
  const result = await scheduleRun(f.cwd, f.run.runId, f.flow);
  assert.equal(result.tasks.find(task => task.kind === 'goal').status, 'running', 'cold stop remains pending, not successful or owner-required blocked');
  assert.deepEqual(await readWorkflowStopIntent(f.cwd, f.run.runId), before);
});

test('T11 pause→deny during source check revokes before work, without joining the source promise', async t => {
  const f = await goalHostWorkFixture(t), source = deferred(), entered = deferred();
  t.after(() => source.resolve()); let starts = 0, cleanupCalls = 0;
  f.setSourceHook(async () => { entered.resolve(); await source.promise; });
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => { cleanupCalls++; } });
  queue.stage(identity(1), async () => { starts++; return 'known'; });
  queue.startAfterLease(); await entered.promise;
  assert.equal(queue.observe('generation-1').phase, 'running');
  const hold = queue.holdStarts(); hold.deny(); await queue.stop();
  assert.equal(queue.observe('generation-1').phase, 'revoked', 'not an UNKNOWN send: no work was invoked');
  assert.equal(starts, 0); assert.equal(cleanupCalls, 1);
  source.resolve(); await new Promise(setImmediate);
  assert.equal(queue.observe('generation-1').phase, 'revoked'); assert.equal(starts, 0);
});

test('T11 physical release failure starts zero queue work and consumes no original wake', async t => {
  const f = await goalHostWorkFixture(t); let starts = 0, observers = 0;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async () => { starts++; return 'known'; });
  const generation = queue.wakeGeneration;
  setRunLeaseTestHooksForTests({ onBeforeReleaseLockRename() { throw Error('T11 physical release failure'); } });
  t.after(() => setRunLeaseTestHooksForTests());
  const result = await withRunLease(f.cwd, 'root', async () => 'published-waiting', () => {
    observers++; queue.consumeWake(generation); return queue.startAfterLease();
  });
  assert.equal(result, 'published-waiting'); await new Promise(setImmediate);
  assert.equal(observers, 0); assert.equal(starts, 0); assert.equal(queue.dirty, true);
  assert.equal(queue.observe('generation-1').phase, 'staged');
  await queue.stop(); assert.equal(queue.observe('generation-1').phase, 'revoked');
});

test('T11 pause holds each new request; release preserves settled and UNKNOWN without retry', async t => {
  const f = await goalHostWorkFixture(t), inFlight = deferred(), entered = deferred();
  t.after(() => inFlight.resolve()); let sends = 0, retries = 0;
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {} });
  queue.stage(identity(1), async signal => {
    assert.equal(queue.assertMayStartRequest(), undefined); sends++; entered.resolve(); await inFlight.promise;
    assert.equal(signal.aborted, false, 'pause is not cancellation or a refund'); return 'known';
  });
  queue.startAfterLease(); await entered.promise;
  const outer = queue.holdStarts(), inner = queue.holdStarts();
  queue.stage(identity(2), async () => { queue.assertMayStartRequest(); sends++; return 'unknown'; });
  assert.throws(() => queue.assertMayStartRequest(), /held/);
  queue.startAfterLease(); assert.equal(queue.observe('generation-2').phase, 'staged');
  inFlight.resolve(); await until(() => queue.observe('generation-1').phase === 'settled');
  outer.release(); assert.throws(() => queue.assertMayStartRequest(), /held/);
  inner.release(); outer.deny(); queue.startAfterLease();
  await until(() => queue.observe('generation-2').phase === 'unknown');
  assert.equal(queue.stage(identity(2), async () => { retries++; return 'known'; }).phase, 'unknown');
  queue.startAfterLease(); assert.equal(sends, 2); assert.equal(retries, 0);
});

for (const cause of ['deny', 'stop']) test(`T11 pause→${cause} revokes before owned cleanup, never joins raw work`, async t => {
  const f = await goalHostWorkFixture(t), raw = deferred(), entered = deferred(), cleanup = deferred();
  t.after(() => { raw.resolve(); cleanup.resolve(); }); let sends = 0, cleanupCalls = 0, rawFinished = false;
  const signal = workflowGoalHostLifetimeSignal(f.lifetime);
  const queue = createGoalHostWorkQueue({ lifetime: f.lifetime, stopOwned: async () => {
    cleanupCalls++; assert.equal(signal.aborted, true); await cleanup.promise;
  } });
  queue.stage(identity(1), async () => { sends++; entered.resolve(); await raw.promise; rawFinished = true; return 'known'; });
  queue.startAfterLease(); await entered.promise;
  const hold = queue.holdStarts(); queue.stage(identity(2), async () => { sends++; return 'known'; });
  queue.startAfterLease(); assert.equal(queue.observe('generation-2').phase, 'staged');
  if (cause === 'deny') hold.deny();
  const stopping = queue.stop(); let drained = false; void stopping.then(() => { drained = true; });
  assert.equal(signal.aborted, true); assert.equal(queue.observe('generation-1').phase, 'unknown');
  assert.equal(queue.observe('generation-2').phase, 'revoked'); assert.equal(cleanupCalls, 1);
  await new Promise(setImmediate); assert.equal(drained, false); assert.equal(rawFinished, false);
  cleanup.resolve(); await stopping; assert.equal(rawFinished, false, 'raw UI/auth/driver stand-in is not an owned drain');
  hold.release(); assert.throws(() => queue.assertMayStartRequest(), /revoked/);
  assert.throws(() => queue.startAfterLease(), /revoked/);
  raw.resolve(); await until(() => rawFinished); await new Promise(setImmediate);
  assert.equal(queue.observe('generation-1').phase, 'unknown', 'late success cannot refund or settle UNKNOWN');
  assert.equal(sends, 1); assert.equal(cleanupCalls, 1);
});
