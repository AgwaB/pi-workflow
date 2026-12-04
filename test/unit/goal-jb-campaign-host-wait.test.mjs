// JB (parallel-iz-smoke ROOT-CAUSE): the campaign wait must not run a scheduling pass without the Goal host. Before JB,
// port.wait called waitForRun(cwd, runId) with no options -> scheduleRun(..., {}) -> every pending Goal task was blocked as
// goal_host_resume_required while the host-bound supervisor (installed by the real start) was still driving the run.
// This drives the REAL `/workflow goal campaign` command: one campaign consent (Run), the real port.start
// (startWorkflowRunFromRequest + Goal policy host) and the real port.wait, with NO model: fetch is refused and counted, the
// agent dir is an empty temp dir (no credentials). Run 1 therefore ends by itself (its planner cannot launch) and the test
// checks that it reached that terminal state through the host-bound path and that the campaign wait returned it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realCommandVerifierOnly } from './helpers/goal-command-verifier-platform.mjs';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
import { goalCampaignShardRequest, readGoalCampaignPlan } from '../../.tmp/unit/goal-campaign.js';

process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'jb-rt-agent-')));
const fetches = [];
globalThis.fetch = async (url) => { fetches.push(String(url)); throw new Error('JB test: network refused'); };

const sha = b => createHash('sha256').update(b).digest('hex');
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const definitionFor = index => ({ schemaVersion: 1, name: `iz-shard-${index}`,
  executionProfiles: { 'science-orchestration': Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'science-orchestration', goal: { objective: `Shard ${index}: write the answer.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });

function makePlan() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'iz-rt-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'iz-rt', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: 2,
    seed: 11, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards')); mkdirSync(join(dir, 'work'));
  writeFileSync(join(dir, 'work', 'run.py'), 'print(1)\n'); writeFileSync(join(dir, 'work', 'test.py'), 'raise SystemExit(1)\n');
  const shards = table.shards.map(s => {
    const name = `iz-rt-s${s.index}`, files = {};
    for (const [k, ext, bytes] of [['goalDefinition', '.json', JSON.stringify(definitionFor(s.index))], ['nativePlan', '.PLAN.json', `plan${s.index}`],
      ['oracleTest', '.test.py', `oracle${s.index}`]]) {
      const path = `shards/${name}${ext}`; writeFileSync(join(dir, path), bytes); files[k] = { path, sha256: sha(bytes) };
    }
    return { index: s.index, repetition: s.repetition, profile: profiles[0], seed: s.seed, approvalId: s.approvalId,
      paidFrames: s.plannedPaidRequests, planSha256: sha(`plan${s.index}`), taskId: s.taskId, structure: s.structure, ...files };
  });
  writeFileSync(join(dir, 'SHARD-PLAN.json'), JSON.stringify({ schema: 'science-shard-plan-v1', table: { ...table, shards: undefined },
    tableSha256: table.tableSha256, tableShards: table.shards, parameters: { perRunRequestCeiling: 80 }, shards }));
  return { dir, path: join(dir, 'SHARD-PLAN.json') };
}


async function startCampaign(t, made) {
  const { default: workflowExtension, goalCampaignRunnerForTests } = await import('../../.tmp/unit/extension.js');
  const commands = new Map(), handlers = new Map(), asked = [], notices = [];
  workflowExtension({ on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); }, registerCommand(name, value) { commands.set(name, value); },
    registerTool() {}, getThinkingLevel() { return 'medium'; }, sendMessage() {} });
  const ctx = { cwd: made.dir, hasUI: true, mode: 'tui', model: { provider: 'anthropic', id: 'claude-sonnet-5-5' },
    modelRegistry: { getAvailable: () => [{ provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5', reasoning: true }] },
    sessionManager: { getSessionId: () => 'jb-session', getSessionFile: () => join(made.dir, 's.jsonl'), getCwd: () => made.dir },
    ui: { notify(message) { notices.push(String(message)); }, setStatus() {}, setWidget() {},
      input: async () => { throw new Error('no question'); }, confirm: async () => { throw new Error('no plain confirm'); },
      select: async (title, options) => { asked.push({ title: String(title).split('\n')[0], options });
        return String(title).startsWith('Run this campaign?') ? 'Run' : 'Cancel'; } } };
  for (const fn of handlers.get('session_start') ?? []) await fn({}, ctx);
  t.after(async () => { for (const fn of handlers.get('session_shutdown') ?? []) await fn({}, ctx).catch(() => undefined); });
  const command = args => commands.get('workflow').handler(args, ctx);
  await command('goal campaign SHARD-PLAN.json --stop-line 1000').catch(error => notices.push(`ERROR ${error?.message ?? error}`));
  // JD: the command returns after consent; the extension-owned runner carries the runs.
  const done = goalCampaignRunnerForTests(made.dir);
  const root = join(made.dir, '.pi', 'workflow-campaigns');
  const [id] = readdirSync(root).filter(name => name.startsWith('campaign-'));
  const dir = join(root, id);
  return { asked, notices, done, dir, ledger: () => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')),
    cancel: () => command(`goal campaign cancel ${id}`) };
}

test('JB-RT: the real campaign start+wait keeps the Goal host bound: run 1 reaches its own terminal state, no goal_host_resume_required', { ...realCommandVerifierOnly, timeout: 180_000 }, async t => {
  const made = makePlan();
  const f = await startCampaign(t, made);
  await f.done;
  const { asked, notices, dir } = f, ledger = f.ledger();
  const runs = ledger.runs.map(r => {
    if (!r.goalRunId) return { ...r, run: null };
    const run = JSON.parse(readFileSync(join(made.dir, '.pi', 'workflows', r.goalRunId, 'run.json'), 'utf8'));
    return { ...r, run: { status: run.status, resumeRequired: run.goalParticipation?.resumeRequired ?? null,
      tasks: run.tasks.map(x => [x.specId, x.kind, x.status, x.statusDetail ?? null, String(x.lastMessage ?? "").slice(0, 300)]) } };
  });
  const report = JSON.stringify({ asked, notices, runs, state: ledger.state, stopReason: ledger.stopReason, stopDetail: ledger.stopDetail, fetches });
  assert.deepEqual(asked.map(a => a.title), ['Run this campaign?'], `exactly one prompt: ${report}`);
  assert.equal(existsSync(join(dir, 'runs', '1.consent.json')), true, `run 1 started with its campaign consent: ${report}`);
  const [first, second] = runs;
  assert.equal(typeof first.goalRunId, 'string', `run 1 was started by the real port.start: ${report}`);
  assert.equal(typeof first.endedAt, 'number', `the real port.wait returned: ${report}`);
  assert.notEqual(first.run.status, 'running', report);
  assert.notEqual(first.run.status, 'blocked', `run 1 must not be blocked by a host-less scheduling pass: ${report}`);
  assert.equal(first.run.tasks.some(task => task[3] === 'goal_host_resume_required'), false, `no Goal task blocked for a host rebind: ${report}`);
  assert.notEqual(first.run.resumeRequired, true, report);
  // The host-bound supervisor itself carried the run to its end: the root planner was attempted and the Goal task followed it.
  const planner = first.run.tasks.find(task => task[0].includes('rootPlanner'));
  const goal = first.run.tasks.find(task => task[1] === 'goal');
  assert.notEqual(planner?.[2], 'pending', report);
  assert.notEqual(goal?.[2], 'pending', report);
  assert.notEqual(goal?.[2], 'blocked', report);
  // Without any model run 1 has no evidence: the campaign reads it as UNKNOWN and starts nothing more (unchanged rule).
  assert.equal(first.status, 'unknown', report);
  assert.equal(ledger.state, 'stopped', report);
  assert.equal(second.goalRunId, undefined, report);
  assert.deepEqual(fetches, [], 'no network request of any kind');
  t.diagnostic(report);
});

async function liveCampaign(t) {
  const made = makePlan();
  assert.equal((await readGoalCampaignPlan(made.path)).cost, null);
  const engine = await import('../../.tmp/unit/engine.js');
  const store = await import('../../.tmp/unit/store.js');
  const { setWorkflowFeedbackPollMsForTests } = await import('../../.tmp/unit/extension.js');
  const workflowRoot = join(made.dir, '.pi', 'workflows');
  let id, lease, dispatches = 0;
  setWorkflowFeedbackPollMsForTests(10);
  engine.setDynamicControllerHooksForTests({ async onSchedulerObservation({ cwd, runId, phase }) {
    if (cwd !== made.dir) return;
    if (phase === 'pre-schedule') {
      id = runId;
      // Hold the scheduler at its real lease boundary: launch returns with a watcher and pending work.
      lease = await store.acquireRunFileLease(cwd, runId, 'supervisor');
      assert.ok(lease);
    }
    if (phase === 'dag-eligibility') { ++dispatches; throw new Error('offline fixture stops before dispatch'); }
  } });
  const release = async () => { const held = lease; lease = undefined; await held?.release(); };
  t.after(async () => {
    t.mock.restoreAll(); syncBuiltinESMExports();
    await engine.stopWorkflowWatchersForTests([made.dir]);
    await release();
    store.setRunLeaseTestHooksForTests(); engine.setDynamicControllerHooksForTests(); setWorkflowFeedbackPollMsForTests();
  });
  const f = await startCampaign(t, made);
  const until = async predicate => {
    for (let i = 0; i < 300 && !predicate(); i++) {
      if (f.ledger().state === 'stopped' || f.ledger().state === 'paused') break;
      await sleep(10);
    }
    assert.ok(predicate(), JSON.stringify({ ledger: f.ledger(), notices: f.notices }));
  };
  await until(() => f.ledger().runs[0].status === 'running');
  assert.equal(f.ledger().runs[0].goalRunId, id);
  assert.ok(engine.hasWorkflowRunWatcher(made.dir, id));
  return { ...f, id, cwd: made.dir, engine, store, workflowRoot, release, until, dispatches: () => dispatches };
}

function activePolls(t, f, onPoll = () => {}) {
  const readFile = fs.readFile;
  let polls = 0;
  t.mock.method(fs, 'readFile', (file, ...args) => {
    if (file === join(f.dir, 'control.json')) onPoll(++polls);
    return readFile(file, ...args);
  });
  syncBuiltinESMExports();
  return () => polls;
}

// The one-shot lstat fault is aimed at the ordinary Goal inventory scan, not refreshRun's exact record.
test('R5-01: the real serial port bypasses extra running reads, retries outcome reads, and cancels the same ID', { ...realCommandVerifierOnly, timeout: 20_000 }, async t => {
  const f = await liveCampaign(t);
  const probe = join(f.workflowRoot, 'r5-probe');
  mkdirSync(probe);
  const lstat = fs.lstat;
  let armed = true, failures = 0, outcomeReads = 0, stopIntent;
  t.mock.method(fs, 'lstat', (file, ...args) => {
    if (file === probe) {
      ++outcomeReads;
      if (armed) { armed = false; ++failures; throw new Error('offline one-shot inventory read failure'); }
    }
    return lstat(file, ...args);
  });
  const polls = activePolls(t, f);
  await f.until(() => polls() >= 2);
  assert.equal(failures, 0, 'a live run uses its refreshed record, not the inventory');
  assert.equal(f.ledger().runs[0].goalRunId, f.id);
  armed = false; // Let the actual cancel command identify the Goal; inject again when it publishes stop.
  f.store.setRunLeaseTestHooksForTests({ async onAfterStopIntentWrite({ file }) {
    stopIntent = JSON.parse(readFileSync(file, 'utf8'));
    outcomeReads = 0;
    armed = true;
    await f.release();
  } });
  await f.cancel();
  await f.done;
  assert.equal(stopIntent?.runId, f.id);
  assert.equal(failures, 1, 'the first outcome scan after stop failed');
  assert.ok(outcomeReads >= 2, 'the released run was observed again after the read fault');
  assert.equal(f.ledger().stopReason, 'cancelled');
  assert.equal((await f.store.readRunRecord(f.cwd, f.id)).status, 'interrupted');
  assert.equal(f.ledger().runs[0].status, 'paused');
  assert.equal(f.dispatches(), 0);
  assert.deepEqual(fetches, []);
});

test('R5-01: exhausted observations hold the unreadable Goal as an exact cancellation target', { ...realCommandVerifierOnly, timeout: 20_000 }, async t => {
  const f = await liveCampaign(t);
  const runPath = join(f.workflowRoot, f.id, 'run.json'), readFile = fs.readFile;
  let unreadable = true, failures = 0, stopIntent;
  t.mock.method(fs, 'readFile', (file, ...args) => {
    if (unreadable && file === runPath) { ++failures; throw new Error('offline repeated run read failure'); }
    return readFile(file, ...args);
  });
  syncBuiltinESMExports();
  await f.done;
  assert.ok(failures >= 30);
  assert.equal(f.ledger().state, 'paused');
  assert.equal(f.ledger().runs[0].status, 'running');
  assert.equal(f.ledger().runs[0].goalRunId, f.id);
  unreadable = false;
  f.store.setRunLeaseTestHooksForTests({ async onAfterStopIntentWrite({ file }) {
    stopIntent = JSON.parse(readFileSync(file, 'utf8'));
    await f.release();
  } });
  await f.cancel();
  assert.equal(stopIntent?.runId, f.id);
  assert.equal((await f.store.readRunRecord(f.cwd, f.id)).status, 'interrupted');
  assert.equal(f.dispatches(), 0);
  assert.deepEqual(fetches, []);
});

test('R5-03: a no-estimate campaign keeps a live watcher past one hour', { ...realCommandVerifierOnly, timeout: 20_000 }, async t => {
  const f = await liveCampaign(t);
  const now = Date.now;
  let elapsed = 0, stops = 0;
  t.mock.method(Date, 'now', () => now() + elapsed);
  const polls = activePolls(t, f, n => { if (n === 2) elapsed = 3_600_001; });
  f.store.setRunLeaseTestHooksForTests({ async onAfterStopIntentWrite() { ++stops; await f.release(); } });
  await f.until(() => polls() >= 3);
  assert.equal(elapsed, 3_600_001);
  assert.equal(stops, 0);
  assert.ok(f.engine.hasWorkflowRunWatcher(f.cwd, f.id));
  assert.equal(f.ledger().runs[0].status, 'running');
  await f.engine.stopWorkflowWatchersForTests([f.cwd]);
  await f.release();
  await f.done;
  assert.equal(f.ledger().stopReason, 'unknown');
  assert.equal(f.ledger().runs[0].status, 'unknown');
  assert.equal(stops, 0);
  assert.equal(f.dispatches(), 0);
  assert.deepEqual(fetches, []);
});

test('R6-01: real-time observer refresh does not keep a no-estimate orphan alive', { ...realCommandVerifierOnly, timeout: 20_000 }, async t => {
  const f = await liveCampaign(t);
  assert.equal(await f.store.isWorkflowRunLeaseLive(f.cwd, f.id), true, 'live lease before watcher removal');
  await f.engine.stopWorkflowWatchersForTests([f.cwd]);
  // The original launch and this fixture share a PID. Remove its prior genuine
  // heartbeat before releasing the fixture lease to represent a vanished host.
  rmSync(join(f.workflowRoot, f.id, 'supervisor.json'), { force: true });
  await f.release();
  await f.until(() => f.ledger().state === 'stopped');
  await f.done;
  const heartbeat = JSON.parse(readFileSync(join(f.workflowRoot, f.id, 'supervisor.json'), 'utf8'));
  assert.equal(heartbeat.pid, process.pid);
  assert.equal(heartbeat.observationOnly, true);
  // The observer's short-lived refresh lease is released asynchronously after the runner settles; under full-suite load
  // that release can land a little after `done`. Wait (bounded) for it instead of sampling once.
  let leaseLive = true;
  for (let i = 0; i < 500 && (leaseLive = await f.store.isWorkflowRunLeaseLive(f.cwd, f.id)); i++) await sleep(10);
  assert.equal(leaseLive, false, 'observer refresh lease released');
  assert.equal((await f.store.readRunRecord(f.cwd, f.id)).status, 'running', 'observation did not stop the workflow');
  assert.equal(f.ledger().stopReason, 'unknown');
  assert.equal(f.ledger().runs[0].status, 'unknown');
  assert.equal(f.dispatches(), 0);
  assert.deepEqual(fetches, []);
});
