// JD (parallel-jc-review F1): `/workflow goal campaign` must not hold Pi's input queue while its runs go.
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
    sessionManager: { getSessionId: () => 'jd-session', getSessionFile: () => join(made.dir, 's.jsonl'), getCwd: () => made.dir },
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

test('JD-F1: the campaign command returns right after the consent while run 1 is in progress; status and pause act during the run', { ...realCommandVerifierOnly, timeout: 120_000 }, async t => {
  const made = makePlan();
  const s = await session(t, made);
  await s.within(s.command('goal campaign SHARD-PLAN.json --stop-line 1000'), 15_000, 'campaign command');
  assert.deepEqual(s.asked, ['Run this campaign?']);
  const atReturn = s.ledger();
  assert.equal(atReturn.state, 'running', JSON.stringify(atReturn));
  assert.equal(atReturn.runs[0].endedAt, undefined, `run 1 has not ended when the command returned: ${JSON.stringify(atReturn)}`);
  const running = await s.untilRunning();
  const from = s.notices.length;
  await s.within(s.command('goal status'), 5_000, 'status');
  assert.match(s.notices.slice(from).join('\n'), new RegExp(`Campaign ${running.id}: running`), 'status answers during run 1');
  assert.equal(s.ledger().runs[0].endedAt, undefined, 'status answered while run 1 was still going');
  await s.within(s.command(`goal campaign pause ${running.id}`), 30_000, 'pause');
  await s.within(s.runner() ?? Promise.resolve(), 60_000, 'runner');
  const after = s.ledger();
  const report = JSON.stringify({ after, notices: s.notices });
  // KI: the pause acts on the campaign (no next run starts); the run in progress is never paused mid-run, it finishes by
  // itself (here, without a model, as UNKNOWN), bounded by its own request ceiling.
  assert.notEqual(after.state, 'running', `pause took effect on the campaign: ${report}`);
  assert.notEqual(after.runs[0].status, 'paused', `run 1 was not paused mid-run: ${report}`);
  assert.equal(typeof after.runs[0].endedAt, 'number', report);
  assert.equal(after.runs[1].goalRunId, undefined, `no next run started: ${report}`);
  assert.equal(s.runner(), undefined, 'the runner ended');
});

test('JD-F1: Pi session shutdown while a run is in progress holds the campaign as paused (run kept for resume), never UNKNOWN', { ...realCommandVerifierOnly, timeout: 120_000 }, async t => {
  const made = makePlan();
  const s = await session(t, made);
  await s.within(s.command('goal campaign SHARD-PLAN.json --stop-line 1000'), 15_000, 'campaign command');
  await s.untilRunning();
  await s.within(s.shutdown(), 15_000, 'shutdown');
  const after = s.ledger();
  const report = JSON.stringify({ after, notices: s.notices });
  assert.equal(after.state, 'paused', report);
  assert.equal(after.runs[0].status, 'running', `run 1 is left to its own record (observed on resume): ${report}`);
  assert.equal(after.runs[1].goalRunId, undefined, report);
  assert.equal(JSON.parse(readFileSync(join(made.dir, '.pi', 'workflow-campaigns', after.id, 'control.json'), 'utf8')).pause, true, report);
  assert.equal(s.runner(), undefined);
});

test('JD-TUI: a campaign run\'s completion notice never starts a session-model turn', { ...realCommandVerifierOnly, timeout: 120_000 }, async t => {
  const made = makePlan();
  const s = await session(t, made);
  await s.within(s.command('goal campaign SHARD-PLAN.json --stop-line 1000'), 15_000, 'campaign command');
  await s.within(s.runner() ?? Promise.resolve(), 60_000, 'runner');
  for (let i = 0; i < 100 && !s.sent.some(m => m.type === 'workflow-completion'); i++) await new Promise(r => setTimeout(r, 100));
  const completions = s.sent.filter(m => m.type === 'workflow-completion');
  assert.ok(completions.length >= 1, `the completion notice was delivered: ${JSON.stringify(s.sent)}`);
  assert.deepEqual(completions.map(m => m.options?.triggerTurn), completions.map(() => false), JSON.stringify(completions));
});

test('JD-F1: a second campaign in the same session is refused while one runs', { timeout: 120_000 }, async t => {
  const made = makePlan();
  const s = await session(t, made);
  await s.within(s.command('goal campaign SHARD-PLAN.json --stop-line 1000'), 15_000, 'campaign command');
  const id = s.ledger().id;
  const from = s.notices.length;
  if (s.runner()) {
    await s.within(s.command(`goal campaign resume ${id}`), 5_000, 'resume while running');
    assert.match(s.notices.slice(from).join('\n'), /already running in this session/);
  }
  await s.within(s.runner() ?? Promise.resolve(), 60_000, 'runner');
});
