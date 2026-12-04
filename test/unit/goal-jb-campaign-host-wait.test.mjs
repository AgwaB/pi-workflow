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
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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


async function runCampaign(t, made) {
  const { default: workflowExtension } = await import('../../.tmp/unit/extension.js');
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
  await commands.get('workflow').handler('goal campaign SHARD-PLAN.json --stop-line 1000', ctx).catch(error => notices.push(`ERROR ${error?.message ?? error}`));
  // JD: the command returns after the consent; the extension-owned runner carries the runs (join it when the module has one).
  const { goalCampaignRunnerForTests } = await import('../../.tmp/unit/extension.js');
  await goalCampaignRunnerForTests?.(made.dir);
  const root = join(made.dir, '.pi', 'workflow-campaigns');
  const [id] = readdirSync(root).filter(name => name.startsWith('campaign-'));
  const ledger = JSON.parse(readFileSync(join(root, id, 'ledger.json'), 'utf8'));
  return { asked, notices, ledger, dir: join(root, id) };
}

test('JB-RT: the real campaign start+wait keeps the Goal host bound: run 1 reaches its own terminal state, no goal_host_resume_required', { timeout: 180_000 }, async t => {
  const made = makePlan();
  const { asked, notices, ledger, dir } = await runCampaign(t, made);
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
