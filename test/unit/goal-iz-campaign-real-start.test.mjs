// IZ (parallel-iy-smoke ROOT-CAUSE): the campaign confirm must accept the preview the REAL runtime builds for a campaign-started
// shard run. This drives the real `/workflow goal campaign` command: one campaign consent (Run), then the real port.start ->
// startWorkflowRunFromRequest with the Goal policy host -> F1 boundConfirm -> goalCampaignRunConfirm, with the exact task the
// campaign submits. No model is ever reached: fetch is refused and counted, the agent dir is an empty temp dir (no credentials),
// the model registry has no auth, and the first shard's run is cancelled by the campaign `cancel` control before its planner.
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

process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'iz-rt-agent-')));
const fetches = [];
globalThis.fetch = async (url) => { fetches.push(String(url)); throw new Error('IZ test: network refused'); };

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

test('IZ-RT: the real start path (startWorkflowRunFromRequest + Goal policy host) gets the campaign yes for the exact submitted task', { timeout: 120_000 }, async t => {
  const { default: workflowExtension } = await import('../../.tmp/unit/extension.js');
  const made = makePlan();
  const plan = await readGoalCampaignPlan(made.path);
  const commands = new Map(), handlers = new Map(), asked = [], notices = [];
  workflowExtension({ on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); }, registerCommand(name, value) { commands.set(name, value); },
    registerTool() {}, getThinkingLevel() { return 'medium'; }, sendMessage() {} });
  const ctx = { cwd: made.dir, hasUI: true, mode: 'tui', model: { provider: 'anthropic', id: 'claude-sonnet-5-5' },
    modelRegistry: { getAvailable: () => [{ provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5', reasoning: true }] },
    sessionManager: { getSessionId: () => 'iz-session', getSessionFile: () => join(made.dir, 's.jsonl'), getCwd: () => made.dir },
    ui: { notify(message) { notices.push(String(message)); }, setStatus() {}, setWidget() {},
      input: async () => { throw new Error('no question'); }, confirm: async () => { throw new Error('no plain confirm'); },
      select: async (title, options) => {
        asked.push({ title: String(title).split('\n')[0], options });
        if (!String(title).startsWith('Run this campaign?')) return 'Cancel';
        // The person chose Run; the campaign cancel control then stops the campaign after the first run, before any model call.
        return 'Run';
      } } };
  for (const fn of handlers.get('session_start') ?? []) await fn({}, ctx);
  t.after(async () => { for (const fn of handlers.get('session_shutdown') ?? []) await fn({}, ctx).catch(() => undefined); });
  await commands.get('workflow').handler('goal campaign SHARD-PLAN.json --stop-line 1000', ctx).catch(error => notices.push(`ERROR ${error?.message ?? error}`));
  // JD: the command returns after the consent; the extension-owned runner carries the runs (join it when the module has one).
  const { goalCampaignRunnerForTests } = await import('../../.tmp/unit/extension.js');
  await goalCampaignRunnerForTests?.(made.dir);
  const root = join(made.dir, '.pi', 'workflow-campaigns');
  const [id] = readdirSync(root).filter(name => name.startsWith('campaign-'));
  const dir = join(root, id);
  const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
  const report = { asked, notices, ledger: ledger.runs.map(r => [r.index, r.status, r.goalRunId ?? null]), state: ledger.state, stopReason: ledger.stopReason,
    stopDetail: ledger.stopDetail, fetches };
  assert.deepEqual(asked.map(a => a.title), ['Run this campaign?'], `exactly one prompt (the campaign consent): ${JSON.stringify(report)}`);
  const consentFile = join(dir, 'runs', '1.consent.json');
  assert.deepEqual(fetches, [], 'no network request of any kind');
  if (process.platform !== 'darwin') {
    assert.match(ledger.stopDetail ?? '', /Goal command verifier requires the macOS sandbox/);
    assert.equal(existsSync(consentFile), false, 'command preflight failed before shard consent');
    assert.ok(ledger.runs.every(run => run.goalRunId === undefined), 'no shard run was started');
    return;
  }
  assert.equal(existsSync(consentFile), true, `the campaign confirm said yes to the real preview: ${JSON.stringify(report)}`);
  const record = JSON.parse(readFileSync(consentFile, 'utf8'));
  const sealed = parseGoalWorkflowSpec(definitionFor(1));
  assert.equal(record.requestSha256, sha(goalInvocationRequest(sealed, goalCampaignShardRequest(plan.tableId, plan.shards[0]))));
  assert.equal(typeof ledger.runs[0].goalRunId, 'string', `a Goal run was created for shard 1: ${JSON.stringify(report)}`);
  t.diagnostic(JSON.stringify(report));
});
