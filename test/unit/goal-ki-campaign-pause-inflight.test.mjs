// KI (a6 2026-11-22 ROOT-CAUSE): a campaign pause must not suspend the Goal run in flight. Before KI, with one run at a time,
// `/workflow goal campaign pause` paused the current Goal run (controlWorkflowGoal "pause" -> pauseWorkflowGoalGracefully +
// stopRun). That stop revokes the run's original host work lifetime and left the stop fence flag set, so the later campaign
// resume (resumeInPlace -> resumeRun) reset goal.main to pending and no scheduling pass ever ran it (live a6: s001 / s008
// 'running · Why: pending' for 36+ min). This drives the REAL extension, the real campaign start (port.start with the Goal
// policy host), the real wait and the real pause command, with NO model (fetch refused and counted, empty agent dir).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realCommandVerifierOnly } from './helpers/goal-command-verifier-platform.mjs';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
import { goalCampaignShardRequest, readGoalCampaignPlan } from '../../.tmp/unit/goal-campaign.js';

process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'ki-rt-agent-')));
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



// The real extension, the real `/workflow goal campaign` command and the real Goal launch (no model: run 1 ends by itself
// a few seconds after it starts, as in the JB test). Commands are called the way Pi's interactive mode does: one at a time,
// each awaited before the next one is taken (interactive-mode.js:946-951 / 2835-2840; parallel-jc-review tui-queue-probe).
async function session(t, made) {
  const { default: workflowExtension, goalCampaignRunnerForTests } = await import('../../.tmp/unit/extension.js');
  const commands = new Map(), handlers = new Map(), asked = [], notices = [], sent = [];
  workflowExtension({ on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); }, registerCommand(name, value) { commands.set(name, value); },
    registerTool() {}, getThinkingLevel() { return 'medium'; }, sendMessage(message, options) { sent.push({ type: message?.customType, options }); } });
  const ctx = { cwd: made.dir, hasUI: true, mode: 'tui', model: { provider: 'anthropic', id: 'claude-sonnet-5-5' },
    modelRegistry: { getAvailable: () => [{ provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5', reasoning: true }] },
    sessionManager: { getSessionId: () => 'ki-session', getSessionFile: () => join(made.dir, 's.jsonl'), getCwd: () => made.dir },
    ui: { notify(message) { notices.push(String(message)); }, setStatus() {}, setWidget() {},
      input: async () => { throw new Error('no question'); }, confirm: async () => { throw new Error('no plain confirm'); },
      select: async (title, options) => { asked.push(String(title).split('\n')[0]); return String(title).startsWith('Run this campaign?') ? 'Run' : 'Cancel'; } } };
  for (const fn of handlers.get('session_start') ?? []) await fn({}, ctx);
  let shut = false;
  const shutdown = async () => { if (shut) return; shut = true; for (const fn of handlers.get('session_shutdown') ?? []) await fn({}, ctx); };
  t.after(async () => { await shutdown().catch(() => undefined); await goalCampaignRunnerForTests?.(made.dir); });
  const root = join(made.dir, '.pi', 'workflow-campaigns');
  const ledger = () => { const [id] = readdirSync(root).filter(n => n.startsWith('campaign-')); return { id, ...JSON.parse(readFileSync(join(root, id, 'ledger.json'), 'utf8')) }; };
  const command = (text) => commands.get('workflow').handler(text, ctx);
  // Fails (times out) when the campaign command keeps the input queue until all runs end.
  const within = async (promise, ms, what) => {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} still pending after ${ms} ms`)), ms);
      })]);
    } finally { clearTimeout(timer); }
  };
  const untilRunning = async () => { for (let i = 0; i < 400; i++) { const l = ledger(); if (l.runs[0].status === 'running' && l.runs[0].goalRunId) return l; await new Promise(r => setTimeout(r, 10)); } throw new Error('run 1 never running'); };
  return { asked, notices, sent, ledger, command, within, untilRunning, shutdown, runner: () => goalCampaignRunnerForTests?.(made.dir) };
}


test('KI-1: campaign pause (one run at a time) lets the Goal run in flight finish by itself; it is never stopped/paused', { ...realCommandVerifierOnly, timeout: 120_000 }, async t => {
  const made = makePlan();
  const s = await session(t, made);
  await s.within(s.command('goal campaign SHARD-PLAN.json --stop-line 1000'), 15_000, 'campaign command');
  const running = await s.untilRunning();
  const goalRunId = running.runs[0].goalRunId;
  const from = s.notices.length;
  await s.within(s.command(`goal campaign pause ${running.id}`), 30_000, 'pause');
  const pauseNotices = s.notices.slice(from).join('\n');
  await s.within(s.runner() ?? Promise.resolve(), 90_000, 'runner');
  const after = s.ledger();
  const run = JSON.parse(readFileSync(join(made.dir, '.pi', 'workflows', goalRunId, 'run.json'), 'utf8'));
  const tasks = run.tasks.map(x => [x.specId, x.status, x.statusDetail ?? null]);
  const report = JSON.stringify({ after, tasks, runStatus: run.status, notices: s.notices, fetches });
  assert.doesNotMatch(pauseNotices, /is pausing/, `the Goal run itself was not paused: ${report}`);
  assert.match(pauseNotices, /no next run starts; 1 run going finishes first/, report);
  assert.equal(tasks.some(task => task[2] === 'workflow_stopped'), false, `no Goal task was stopped by the campaign pause: ${report}`);
  assert.notEqual(run.status, 'interrupted', report);
  assert.notEqual(after.runs[0].status, 'paused', `run 1 ended by itself, not held paused mid-run: ${report}`);
  assert.equal(typeof after.runs[0].endedAt, 'number', report);
  assert.equal(after.runs[1].goalRunId, undefined, `no next run started after the pause: ${report}`);
  assert.equal(JSON.parse(readFileSync(join(made.dir, '.pi', 'workflow-campaigns', after.id, 'control.json'), 'utf8')).pause, true, report);
  assert.notEqual(after.state, 'running', report);
  assert.deepEqual(fetches, [], 'no network request of any kind');
});

test('KI-2: one-at-a-time consent text says pause lets the run going finish (no mid-run Goal pause)', async () => {
  const text = readFileSync(new URL('../../.tmp/unit/goal-campaign.js', import.meta.url), 'utf8');
  assert.match(text, /pause: no next run starts; the run going finishes \(limited by its own request ceiling\), then it is paused\. /);
  assert.doesNotMatch(text, /pause: the current request finishes, then it stops\. /);
});

test('KI-3: a finalized stop settles the host stop fence, and an in-place resume after revoked host work is refused before any change', async () => {
  const text = readFileSync(new URL('../../.tmp/unit/engine.js', import.meta.url), 'utf8');
  const settle = text.indexOf('function settleWorkflowGoalHostStopFence');
  assert.ok(settle > 0, 'settle helper exists');
  assert.match(text.slice(settle, settle + 400), /hostStopRequested = false/);
  const finalizeLease = text.slice(text.indexOf('async function finalizeStopRunWithLease'), text.indexOf('async function finalizeStopRunWithLease') + 6000);
  assert.match(finalizeLease, /markRunStopped\(run\);\s*await writeRunRecord\(cwd, run\);\s*if \(!cleanupError\)\s*settleWorkflowGoalHostStopFence\(cwd, run\);/);
  const finalizeIntent = text.slice(text.indexOf('async function finalizeStopIntentIfRequested'), settle);
  assert.match(finalizeIntent, /clearWorkflowStopIntent\(cwd, run\.runId\);\s*settleWorkflowGoalHostStopFence\(cwd, run\);/);
  const resume = text.slice(text.indexOf('async function resumeRun('), text.indexOf('async function resumeSupervisors('));
  const refusal = resume.indexOf('that work is never replayed');
  assert.ok(refusal > 0, 'resume refuses after revoked host work');
  assert.ok(refusal < resume.indexOf('withRunLease('), 'refused before the run record is changed');
});
