// JK (a2 s003 ROOT-CAUSE): the root planner's first request was refused by the sign-in extension's routing ("Sticky-balanced
// routing is waiting for current OAuth quota snapshots", thrown before any send) and the run ended UNKNOWN before its paid lane
// started; the campaign then stopped a 360-run table. The sealed, pre-registered rule: such an orchestration-only failure is
// journaled "infra-failed", charged at one run's worst orchestration cost, and the SAME shard starts once more in a fresh Goal run (1 per shard,
// 10 per campaign); any other UNKNOWN still stops. JK_CAMPAIGN_MODULE may point at an older build (failing-first; offline).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'jk-agent-')));
globalThis.fetch = async () => { throw new Error('JK test: network refused'); };

const c = await import(process.env.JK_CAMPAIGN_MODULE || '../../.tmp/unit/goal-campaign.js');
const sha = b => createHash('sha256').update(b).digest('hex');
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
const definitionFor = index => ({ schemaVersion: 1, name: `jk-shard-${index}`,
  executionProfiles: { sci: Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'sci', goal: { objective: `Shard ${index}.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });
function makePlan(runs, withCost = true) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jk-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'jk-t', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 7, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `jk-s${s.index}`, files = {};
    for (const [k, ext, bytes] of [['goalDefinition', '.json', JSON.stringify(definitionFor(s.index))], ['nativePlan', '.PLAN.json', `plan${s.index}`],
      ['oracleTest', '.test.py', `oracle${s.index}`]]) {
      const path = `shards/${name}${ext}`; writeFileSync(join(dir, path), bytes); files[k] = { path, sha256: sha(bytes) };
    }
    return { index: s.index, repetition: s.repetition, profile: profiles[0], seed: s.seed, approvalId: s.approvalId,
      paidFrames: s.plannedPaidRequests, planSha256: sha(`plan${s.index}`), taskId: s.taskId, structure: s.structure, ...files };
  });
  writeFileSync(join(dir, 'SHARD-PLAN.json'), JSON.stringify({ schema: 'science-shard-plan-v1', table: { ...table, shards: undefined },
    tableSha256: table.tableSha256, tableShards: table.shards, parameters: { perRunRequestCeiling: 80 }, shards }));
  const paidFrames = table.shards.reduce((n, s) => n + s.plannedPaidRequests, 0);
  if (withCost) writeFileSync(join(dir, 'COST-ESTIMATE.json'), JSON.stringify({ schema: 'science-cost-estimate-v1', runs,
    paid: { byModel: { 'claude-sonnet-5-5': { paidFrames, consentBoundUsd: 0.5 * paidFrames } } }, orchestration: { worstUsd: 0.25 * runs },
    total: { expectedUsd: 0.4 * runs, realisticWorstUsd: 0.75 * runs }, time: { expectedSerialHours: 0.2 * runs, worstSerialHours: 0.3 * runs } }));
  return { dir, path: join(dir, 'SHARD-PLAN.json') };
}
const baseTerms = { stopLineMicros: 1_000_000_000, perRunCeiling: 80, pin: 'anthropic/claude-sonnet-5-5', launchFactsSha256: 'c'.repeat(64) };
function envelope(definition, request) {
  const mapping = definition.executionProfiles[definition.defaultExecutionProfile], roles = new Map();
  for (const slot of collectWorkflowProfileStageSlots(definition)) roles.set(slot.profileRole, { role: slot.profileRole, ...mapping[slot.id], origin: { model: 'fixed', thinking: 'fixed' } });
  return { executionFoundation: 'workflow-engine', request, definition,
    profile: { schemaVersion: 1, name: 'sci', source: 'builtin', templateFingerprint: workflowDefinitionFingerprint(definition), environmentDigest: 'e'.repeat(64), roles: [...roles.values()] },
    profileProposal: { schemaVersion: 1, captureRevision: 1, previousCaptureHash: null, rootProfileHash: 'f'.repeat(64), initialBase: { model: baseTerms.pin }, exceptions: [] },
    workflows: [], remainingDepth: 3, exclusions: ['deployment'], generationLimit: 3 };
}
async function setup(runs, { rule = true, withCost = true } = {}) {
  const made = makePlan(runs, withCost), plan = await c.readGoalCampaignPlan(made.path);
  const infraRestart = rule && c.goalCampaignInfraRestartRule ? c.goalCampaignInfraRestartRule(plan) : null;
  const terms = { ...baseTerms, ...(infraRestart ? { infraRestart } : {}) };
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'jk-cwd-')));
  const store = await c.createGoalCampaign(cwd, plan, terms, 1);
  const live = () => c.goalCampaignBindingNow(plan.planPath, terms);
  return { made, plan, cwd, store, live, terms, infraRestart };
}
const ORCH = { status: 'unknown', requests: null, settledCostMicros: null, orchestrationOnly: true };
const PAID_UNKNOWN = { status: 'unknown', requests: null, settledCostMicros: null };
const OK = { status: 'achieved', requests: 5, settledCostMicros: 100 };
/** Fake runtime port: every start goes through the real one-use campaign confirm; outcome(index, attempt) decides the result. */
function port(store, plan, live, outcome, started) {
  const outcomes = new Map();
  return { currentBindingSha256: live,
    async start(shard, authority) {
      const d = parseGoalWorkflowSpec(definitionFor(shard.index));
      if (!await c.goalCampaignRunConfirm(store, shard, plan.tableId, live)(envelope(d, goalInvocationRequest(d, c.goalCampaignShardRequest(plan.tableId, shard)))))
        throw new Error('consent not given');
      if (!await c.goalCampaignRunConsented(store, shard)) throw new Error('not consented');
      const attempt = authority.attempt ?? 0, id = `wf-${shard.index}-${attempt}`;
      started.push(`${shard.index}:${attempt}`); outcomes.set(id, outcome(shard.index, attempt)); return id;
    },
    wait: async id => outcomes.get(id), observe: async id => outcomes.get(id) ?? null, resumeInPlace: async () => false, outcomes };
}
const journal = (cwd, plan) => {
  const dir = join(cwd, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`);
  return { entries: readdirSync(join(dir, 'entries')).sort().map(n => JSON.parse(readFileSync(join(dir, 'entries', n), 'utf8'))),
    claims: readdirSync(join(dir, 'shards')).sort() };
};

test('JK-1: the sealed infra-restart rule is part of the binding and shown on the consent (caps 1 per trial / 10 per campaign)', async () => {
  const { plan } = await setup(2);
  assert.equal(typeof c.goalCampaignInfraRestartRule, 'function', 'no sealed infra-restart rule');
  const rule = c.goalCampaignInfraRestartRule(plan);
  assert.deepEqual(rule, { schema: 'goal-campaign-infra-restart-v1', perShard: 1, perCampaign: 10,
    chargeMicros: Math.ceil(plan.cost.orchestrationWorstRunMicros / 10_000) * 10_000 });
  // The charge is the estimate's worst orchestration cost of one run (no paid frame was sent), not the paid worst.
  assert.equal(plan.cost.orchestrationWorstRunMicros, 250_000);
  assert.ok(rule.chargeMicros < plan.cost.maxRunWorstMicros);
  const withRule = c.formatGoalCampaignConsent(plan, { ...baseTerms, infraRestart: rule }, 400);
  assert.match(withRule, /infra-failed, no paid data/);
  assert.match(withRule, /before any paid request of its trial was sent/);
  assert.match(withRule, /At most 1 restart per trial and 10 per campaign/);
  assert.doesNotMatch(c.formatGoalCampaignConsent(plan, baseTerms, 400), /infra-failed/);
  assert.notEqual(c.goalCampaignBinding(plan, { ...baseTerms, infraRestart: rule }).bindingSha256, c.goalCampaignBinding(plan, baseTerms).bindingSha256);
  assert.throws(() => c.goalCampaignBinding(plan, { ...baseTerms, infraRestart: { ...rule, perCampaign: 1000 } }), /infra-restart rule differs/);
  assert.throws(() => c.goalCampaignBinding(plan, { ...baseTerms, infraRestart: { ...rule, chargeMicros: 0 } }), /infra-restart rule differs/);
  // No cost estimate: no charge can be fixed, so no rule.
  const bare = await c.readGoalCampaignPlan(makePlan(2, false).path);
  assert.equal(c.goalCampaignInfraRestartRule(bare), null);
});

test('JK-2: an orchestration-only UNKNOWN is journaled infra-failed, charged, and the SAME shard restarts once in a fresh Goal run', async () => {
  const { plan, cwd, store, live, infraRestart } = await setup(2);
  const started = [];
  const p = port(store, plan, live, (i, attempt) => (i === 1 && attempt === 0 ? ORCH : OK), started);
  const steps = [];
  const end = await c.runGoalCampaign(store, p, Date.now, s => steps.push(s));
  assert.deepEqual(end, { kind: 'complete' });
  assert.deepEqual(started, ['1:0', '1:1', '2:0']);
  assert.deepEqual(steps.map(s => s.status ?? s.kind), ['infra-failed', 'achieved', 'achieved', 'complete']);
  const ledger = await store.readLedger();
  assert.equal(ledger.runs[0].status, 'achieved');
  assert.equal(ledger.runs[0].goalRunId, 'wf-1-1');
  assert.equal(ledger.runs[0].restarts.length, 1);
  assert.equal(ledger.runs[0].restarts[0].goalRunId, 'wf-1-0');
  assert.equal(ledger.runs[0].restarts[0].chargedMicros, infraRestart.chargeMicros);
  assert.equal(ledger.settledCostMicros, infraRestart.chargeMicros + 200);
  const j = journal(cwd, plan);
  const failed = j.entries.filter(e => e.status === 'infra-failed');
  assert.deepEqual(failed.map(e => [e.index, e.goalRunId, e.settledCostMicros]), [[1, 'wf-1-0', infraRestart.chargeMicros]]);
  assert.deepEqual(j.claims, ['1.claim.json', '1.restart-1.claim.json', '2.claim.json']);
  assert.deepEqual(readdirSync(join(store.dir, 'runs')).sort(), ['1.consent.json', '1.r1.consent.json', '2.consent.json']);
  assert.match(c.formatGoalCampaignStatus(ledger), /1 failed run restarted/);
  // The table prior counts the charge (not an unknown run).
  const prior = await c.readGoalCampaignTablePrior(cwd, plan.tableSha256);
  assert.equal(prior.settledCostMicros, infraRestart.chargeMicros + 200);
  assert.equal(prior.unknownRuns, 0);
  // Reopened: the ledger re-derives from the runs' own records (the restarted run still shows the orchestration-only failure).
  const reopened = await c.openGoalCampaign(cwd, store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(reopened, p)).kind, 'verified');
  const again = await c.openGoalCampaign(cwd, store.campaignId);
  const lying = { observe: async id => (id === 'wf-1-0' ? PAID_UNKNOWN : p.outcomes.get(id)) };
  assert.deepEqual(await c.verifyGoalCampaignLedger(again, lying), { kind: 'stopped', reason: 'tampered' });
});

test('JK-3: a second orchestration-only failure of the same shard stops the campaign UNKNOWN (1 restart per shard)', async () => {
  const { plan, store, live } = await setup(2);
  const started = [];
  const end = await c.runGoalCampaign(store, port(store, plan, live, () => ORCH, started));
  assert.deepEqual(end, { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(started, ['1:0', '1:1']);
  const ledger = await store.readLedger();
  assert.equal(ledger.runs[0].status, 'unknown');
  assert.equal(ledger.runs[0].restarts.length, 1);
  assert.equal(ledger.runs[1].status, 'pending');
});

test('JK-4: an UNKNOWN that may include paid frames still stops at once (no restart)', async () => {
  const { plan, store, live } = await setup(2);
  const started = [];
  assert.deepEqual(await c.runGoalCampaign(store, port(store, plan, live, () => PAID_UNKNOWN, started)), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(started, ['1:0']);
  assert.equal((await store.readLedger()).runs[0].restarts, undefined);
});

test('JK-5: a consent without the rule (every earlier campaign, e.g. a2) never restarts', async () => {
  const { plan, store, live } = await setup(2, { rule: false });
  const started = [];
  assert.deepEqual(await c.runGoalCampaign(store, port(store, plan, live, (i, a) => (a === 0 ? ORCH : OK), started)), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(started, ['1:0']);
});

test('JK-6: at most 10 restarts per campaign; the 11th orchestration-only failure stops it', async () => {
  const { plan, store, live, infraRestart } = await setup(11);
  const started = [];
  const end = await c.runGoalCampaign(store, port(store, plan, live, (i, a) => (a === 0 ? ORCH : OK), started));
  assert.deepEqual(end, { kind: 'stopped', reason: 'unknown' });
  assert.equal(started.length, 21);
  const ledger = await store.readLedger();
  assert.equal(ledger.runs.reduce((n, r) => n + (r.restarts?.length ?? 0), 0), 10);
  assert.equal(ledger.runs[10].status, 'unknown');
  assert.equal(ledger.settledCostMicros, 10 * infraRestart.chargeMicros + 10 * 100);
});

test('JK-7: a cancel during the failed run is not restarted; the stop line counts the charge before the restart', async () => {
  {
    const { plan, store, live } = await setup(2);
    const started = [];
    const p = port(store, plan, live, () => ORCH, started);
    const wait = p.wait; p.wait = async id => { await store.requestControl('cancel'); return wait(id); };
    assert.deepEqual(await c.runGoalCampaign(store, p), { kind: 'stopped', reason: 'cancelled' });
    assert.deepEqual(started, ['1:0']);
  }
  {
    const made = makePlan(2), plan = await c.readGoalCampaignPlan(made.path), rule = c.goalCampaignInfraRestartRule(plan);
    const terms = { ...baseTerms, stopLineMicros: rule.chargeMicros, infraRestart: rule };
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'jk-cwd-')));
    const store = await c.createGoalCampaign(cwd, plan, terms, 1), started = [];
    const live = () => c.goalCampaignBindingNow(plan.planPath, terms);
    assert.deepEqual(await c.runGoalCampaign(store, port(store, plan, live, () => ORCH, started)), { kind: 'stopped', reason: 'stop-line' });
    assert.deepEqual(started, ['1:0']);
  }
});

test('JK-9: a crash between the ledger write of a restart and its journal entry reopens verified (ledger is ahead of the journal)', async () => {
  const { plan, cwd, store, live } = await setup(2);
  const started = [];
  const p = port(store, plan, live, (i, a) => (a === 0 ? ORCH : OK), started);
  // Run shard 1 once, then simulate the crash: the infra-failed journal entry is removed from the tail (it is the last entry).
  const wait = p.wait; let first = true;
  p.wait = async id => { const o = await wait(id); if (first) { first = false; } return o; };
  const step = await c.stepGoalCampaign(store, p);
  assert.deepEqual(step, { kind: 'ran', index: 1, status: 'infra-failed' });
  const dir = join(cwd, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`, 'entries');
  const names = readdirSync(dir).sort(), lastName = names.at(-1);
  assert.equal(JSON.parse(readFileSync(join(dir, lastName), 'utf8')).status, 'infra-failed');
  const { rmSync } = await import('node:fs'); rmSync(join(dir, lastName));
  const reopened = await c.openGoalCampaign(cwd, store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(reopened, p)).kind, 'verified');
});

function runDir(cwd, runId, run, extra = []) {
  const dir = join(cwd, '.pi', 'workflows', runId);
  mkdirSync(join(dir, 'tasks', 'task-1'), { recursive: true });
  writeFileSync(join(dir, 'run.json'), JSON.stringify(run));
  for (const name of extra) mkdirSync(join(dir, name), { recursive: true });
  return dir;
}
const s003 = runId => ({ schemaVersion: 1, runId, status: 'failed', tasks: [
  { taskId: 'task-1', specId: 'goal.$rootPlanner.main', stageId: 'goal.$rootPlanner', kind: 'single', status: 'failed', statusDetail: 'launch_failed',
    lastMessage: 'Goal request attempt cannot replay without live resume' },
  { taskId: 'task-2', specId: 'goal.main', stageId: 'goal', kind: 'goal', status: 'skipped', statusDetail: 'skipped_after_dependency_failure', dependsOn: ['goal.$rootPlanner.main'] }] });

test('JK-8: the orchestration-only judgement reads only the run\'s own records and fails closed', async () => {
  assert.equal(typeof c.goalCampaignOrchestrationOnlyFailure, 'function', 'no orchestration-only judgement');
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'jk-run-')));
  runDir(cwd, 'workflow_aaaaaaaa_000001', s003('workflow_aaaaaaaa_000001'));
  assert.equal(await c.goalCampaignOrchestrationOnlyFailure(cwd, 'workflow_aaaaaaaa_000001'), true);
  runDir(cwd, 'workflow_aaaaaaaa_000002', s003('workflow_aaaaaaaa_000002'), ['goal-native-control']);
  assert.equal(await c.goalCampaignOrchestrationOnlyFailure(cwd, 'workflow_aaaaaaaa_000002'), false, 'paid lane state present');
  runDir(cwd, 'workflow_aaaaaaaa_000003', s003('workflow_aaaaaaaa_000003'), ['tasks/task-2/goal-paid']);
  assert.equal(await c.goalCampaignOrchestrationOnlyFailure(cwd, 'workflow_aaaaaaaa_000003'), false, 'paid receipt present');
  const ranGoal = s003('workflow_aaaaaaaa_000004'); ranGoal.tasks[1].status = 'failed';
  runDir(cwd, 'workflow_aaaaaaaa_000004', ranGoal);
  assert.equal(await c.goalCampaignOrchestrationOnlyFailure(cwd, 'workflow_aaaaaaaa_000004'), false, 'Goal task ran');
  const other = s003('workflow_aaaaaaaa_000005'); other.tasks[0].stageId = 'goal.$worker';
  runDir(cwd, 'workflow_aaaaaaaa_000005', other);
  assert.equal(await c.goalCampaignOrchestrationOnlyFailure(cwd, 'workflow_aaaaaaaa_000005'), false, 'not the root planner');
  const running = s003('workflow_aaaaaaaa_000006'); running.status = 'running';
  runDir(cwd, 'workflow_aaaaaaaa_000006', running);
  assert.equal(await c.goalCampaignOrchestrationOnlyFailure(cwd, 'workflow_aaaaaaaa_000006'), false, 'not finished');
  assert.equal(await c.goalCampaignOrchestrationOnlyFailure(cwd, 'workflow_aaaaaaaa_000007'), false, 'missing');
  // The real a2 s003 run record (copied evidence), when available: judged orchestration-only.
  const evidence = process.env.JK_S003_EVIDENCE;
  if (evidence && existsSync(join(evidence, 'run.json'))) {
    const target = join(cwd, '.pi', 'workflows', 'workflow_mwq8b4rj_e43059');
    cpSync(evidence, target, { recursive: true });
    assert.equal(await c.goalCampaignOrchestrationOnlyFailure(cwd, 'workflow_mwq8b4rj_e43059'), true);
  }
});
