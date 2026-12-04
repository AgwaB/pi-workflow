// LD (parent decision after a8 run 240): these cases pin the SUPERSEDED KQ rule (legacyKq: every observed send counted, no
// per-run cap), still used to verify cells recorded under it; the corrected rule: goal-ld-campaign-bound-amendment.test.mjs.
// KP (a8 run 93): every UNKNOWN of a started campaign run gets a bounded cost and is an unknown-trial cell under the sealed K;
// a table stop caused by such a run (before this fix) continues as unknown-trial 1/K. Offline fakes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const U = process.env.KP_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
process.env.PI_CODING_AGENT_DIR ??= realpathSync(mkdtempSync(join(tmpdir(), 'kb-agent-')));
globalThis.fetch = async () => { throw new Error('KB test: network refused'); };
const c = await import(U + 'goal-campaign.js');
const { compileScienceShardTableV1 } = await import(U + 'goal-execution-science-shard-table.js');
const { parseGoalWorkflowSpec } = await import(U + 'goal-workflow-schema.js');
const { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } = await import(U + 'execution-profile.js');
const { goalInvocationRequest } = await import(U + 'goal-workflow-generated-template.js');
const sha = b => createHash('sha256').update(b).digest('hex');
import { rmSync } from 'node:fs';
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
const definitionFor = index => ({ schemaVersion: 1, name: `kb-shard-${index}`,
  executionProfiles: { sci: Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'sci', goal: { objective: `Shard ${index}.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });
function makePlan(runs) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kb-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'kb-t', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 13, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `kb-s${s.index}`, files = {};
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
  writeFileSync(join(dir, 'COST-ESTIMATE.json'), JSON.stringify({ schema: 'science-cost-estimate-v1', runs,
    paid: { byModel: { 'claude-sonnet-5-5': { paidFrames, consentBoundUsd: 0.5 * paidFrames } } }, orchestration: { worstUsd: 0.25 * runs },
    total: { expectedUsd: 0.4 * runs, realisticWorstUsd: 0.75 * runs }, time: { expectedSerialHours: 0.2 * runs, worstSerialHours: 0.3 * runs } }));
  return join(dir, 'SHARD-PLAN.json');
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
// a5 s016 evidence shape (no content): UNKNOWN, cost unknown, the run's own records show an orchestration-only failure.
const ORCH = { status: 'unknown', requests: null, settledCostMicros: null, orchestrationOnly: true };
const PAID_UNKNOWN = { status: 'unknown', requests: null, settledCostMicros: null };
const OK = { status: 'achieved', requests: 5, settledCostMicros: 100 };
const outcomes = new Map();
function port(store, plan, live, outcome, started, clock) {
  return { currentBindingSha256: live, idles: [],
    async start(shard, authority) {
      const d = parseGoalWorkflowSpec(definitionFor(shard.index));
      if (!await c.goalCampaignRunConfirm(store(), shard, plan.tableId, live)(envelope(d, goalInvocationRequest(d, c.goalCampaignShardRequest(plan.tableId, shard)))))
        throw new Error('consent not given');
      if (!await c.goalCampaignRunConsented(store(), shard)) throw new Error('not consented');
      const attempt = authority.attempt ?? 0, id = `wf-${plan.tableSha256.slice(0, 6)}-${shard.index}-${attempt}`;
      started.push(`${shard.index}:${attempt}@${clock.t}`); outcomes.set(id, outcome(shard.index, attempt)); return id;
    },
    wait: async id => outcomes.get(id), observe: async id => outcomes.get(id) ?? null, resumeInPlace: async () => false,
    async idle(ms) { this.idles.push(ms); clock.t += ms; } };
}
const journalOf = (cwd, plan) => {
  const dir = join(cwd, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`);
  return readdirSync(join(dir, 'entries')).sort().map(n => JSON.parse(readFileSync(join(dir, 'entries', n), 'utf8')));
};
const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v);
/** n workers (stores) of one table in one project folder (as a5: 2 Pi processes), each under `rule`. */
async function workers(runs, rule, n = 2) {
  const plan = await c.readGoalCampaignPlan(makePlan(runs));
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kb-cwd-')));
  const infraRestart = rule === 'v4' ? c.goalCampaignInfraRestartRuleV4(plan) : rule === 'v3' ? c.goalCampaignInfraRestartRuleV3(plan) : c.goalCampaignInfraRestartRuleV2(plan);
  const ws = [];
  for (let k = 1; k <= n; k++) {
    const terms = { ...baseTerms, infraRestart, partition: c.goalCampaignPartition(k, n) };
    const w = { k, terms, live: () => c.goalCampaignBindingNow(plan.planPath, w.terms) };
    w.store = await c.createGoalCampaign(cwd, plan, terms, 1);
    ws.push(w);
  }
  return { plan, cwd, ws };
}


// KP (a8 run 93, workflow_mwrzw46i_e6f1c0): a STARTED run ended UNKNOWN in its Goal "result" task (two stream calls,
// provider error "fetch failed", receipt phase unknown, sentCount 2; then the engine's transient retry was refused with
// "Goal candidate changed attempt requires explicit settled live resume"; run failed). Its cost stayed null, so the
// sealed unknown-trial rule (K) never applied and the table stopped. Evidence shape only (no content).
// pi-ai catalogue shape (anthropic.json): price $/MTok, context window, maxTokens.
const OPUS = { cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, contextWindow: 1_000_000, maxTokens: 128_000 };
const SONNET = { cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }, contextWindow: 1_000_000, maxTokens: 128_000 };
const HAIKU = { cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, tiers: [{ inputTokensAbove: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }] },
  contextWindow: 1_000_000, maxTokens: 128_000 };
const W = 1_000_000 * 8 + 128_000 * 20; // opus: whole window at 2x input (1h cache write) + maxTokens output
/** run 93's own records (shape only): failed; root planner settled; goal.result failed with one open receipt (2 sends). */
function writeRun93(cwd, runId) {
  const dir = join(cwd, '.pi', 'workflows', runId);
  const rr = t => { const d = join(dir, 'tasks', t, 'artifacts', 'request-reservations'); mkdirSync(d, { recursive: true }); return d; };
  mkdirSync(join(dir, 'dynamic'), { recursive: true });
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ schemaVersion: 1, runId, status: 'failed',
    usage: { source: 'task-rollup', taskCount: 3, tasksReporting: 1, costUsd: 0.045398 },
    tasks: [{ taskId: 'task-1', specId: 'goal.$rootPlanner.main', stageId: 'goal.$rootPlanner', status: 'completed', usage: { costUsd: 0.045398 } },
      { taskId: 'task-2', specId: 'goal.main', kind: 'goal', status: 'skipped', statusDetail: 'skipped_after_dependency_failure' },
      { taskId: 'task-3', specId: 'goal.result', status: 'failed', statusDetail: 'launch_failed',
        lastMessage: 'Goal candidate changed attempt requires explicit settled live resume' }] }));
  writeFileSync(join(rr('task-1'), 'a'.repeat(64) + '.json'), JSON.stringify({ schema: 'goal-request-reservation-v1', phase: 'settled',
    countingLevel: 'stream-call', usage: { tokens: 4432, cacheRead: 2690 }, sentCount: 2 }));
  writeFileSync(join(rr('task-3'), 'b'.repeat(64) + '.json'), JSON.stringify({ schema: 'goal-request-reservation-v1', phase: 'unknown',
    countingLevel: 'stream-call', usage: { tokens: 0, cacheRead: 0 }, providerError: 'fetch failed', sentCount: 2 }));
  return dir;
}
async function kpWorkers(runs) {
  const plan = await c.readGoalCampaignPlan(makePlan(runs));
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kp-cwd-')));
  const infraRestart = c.goalCampaignInfraRestartRuleV4(plan), unknownTrials = c.goalCampaignUnknownTrialRule(plan);
  const ws = [];
  for (let k = 1; k <= 2; k++) {
    const terms = { ...baseTerms, infraRestart, unknownTrials, partition: c.goalCampaignPartition(k, 2) };
    const w = { k, terms, live: () => c.goalCampaignBindingNow(plan.planPath, w.terms) };
    w.store = await c.createGoalCampaign(cwd, plan, terms, 1);
    ws.push(w);
  }
  return { plan, cwd, ws, unknownTrials };
}
const idOf = (plan, index, attempt = 0) => `wf-${plan.tableSha256.slice(0, 6)}-${index}-${attempt}`;

test('KP-1: highest catalogue price of one request (whole context window + maxTokens), unknown when the catalogue lacks it', () => {
  assert.equal(c.goalCampaignRequestWorstMicros([SONNET, OPUS, HAIKU]), W);
  assert.equal(c.goalCampaignRequestWorstMicros([HAIKU]), 1_000_000 * 1 + 128_000 * 2.5);
  assert.equal(c.goalCampaignRequestWorstMicros([OPUS, { cost: OPUS.cost, maxTokens: 128_000 }]), undefined);
  assert.equal(c.goalCampaignRequestWorstMicros([undefined]), undefined);
});

test('KP-2: run-93 shape: failed in goal.result after sends -> not restartable; old cost stays null; the fix bounds it', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kp-93-')));
  const id = 'workflow_mwrzw46i_e6f1c0';
  writeRun93(cwd, id);
  assert.equal(await c.goalCampaignOrchestrationOnlyFailure(cwd, id), false);
  assert.equal(await c.goalCampaignUnsentOnlyFailure(cwd, id), false);
  // the defect: an UNKNOWN with no orchestration cost is returned unchanged (null) -> UNKNOWN without cost -> table stop
  assert.equal(c.goalCampaignOutcomeWithPaidCost(PAID_UNKNOWN, { known: false, micros: 0 }, 48_980_000).settledCostMicros, null);
  const bound = await c.goalCampaignStartedUnknownBoundMicros(cwd, id, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true });
  // KQ: known Goal work 0.045398 USD + the 2 sends of the open receipt x worst request (never-opened requests not counted)
  assert.equal(bound, 45_398 + 2 * W); // KQ: only the 2 opened-unknown sends
  assert.deepEqual(c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN, bound), { ...PAID_UNKNOWN, settledCostMicros: 45_398 + 2 * W });
  assert.equal(await c.goalCampaignStartedUnknownBoundMicros(cwd, id, { perRunCeiling: 80, requestWorstMicros: undefined, legacyKq: true }), null);
  // a run still going is not bounded here (the stop-line check bounds it while in flight)
  const running = 'wf-running-1';
  writeRun93(cwd, running);
  const record = JSON.parse(readFileSync(join(cwd, '.pi', 'workflows', running, 'run.json'), 'utf8'));
  writeFileSync(join(cwd, '.pi', 'workflows', running, 'run.json'), JSON.stringify({ ...record, status: 'running' }));
  assert.equal(await c.goalCampaignStartedUnknownBoundMicros(cwd, running, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true }), null);
});

test('KP-3: with the bounded cost a started UNKNOWN is an unknown-trial cell under K and the table goes on', async () => {
  const { plan, cwd, ws } = await kpWorkers(50);
  const [w1] = ws, clock = { t: 1_000_000 }, started = [];
  const p1 = port(() => w1.store, plan, w1.live, (i) => {
    if (i !== 3) return OK;
    const id = idOf(plan, 3); writeRun93(cwd, id); return 'pending-93';
  }, started, clock);
  // the outcome the fixed runtime reads for run 3 (the run-93 shape): bounded from its own records
  const wait = p1.wait;
  p1.wait = async id => {
    const o = await wait(id);
    if (o !== 'pending-93') return o;
    const bounded = c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN,
      await c.goalCampaignStartedUnknownBoundMicros(cwd, id, { perRunCeiling: 80, requestWorstMicros: 1_000, legacyKq: true }));
    outcomes.set(id, bounded); return bounded;
  };
  for (let i = 0; i < 3; i++) await c.stepGoalCampaign(w1.store, p1, () => clock.t);
  const ledger = await w1.store.readLedger();
  assert.deepEqual(ledger.runs.slice(0, 5).map(r => r.status), ['achieved', 'pending', 'unknown-trial', 'pending', 'achieved']);
  assert.equal(ledger.runs[2].settledCostMicros, 45_398 + 2 * 1_000);
  assert.equal(ledger.state, 'running');
  const j = journalOf(cwd, plan);
  assert.equal(j.some(e => e.type === 'table-stop'), false);
  assert.equal(c.goalCampaignUnknownTrialCount(j), 1);
});

test('KP-4: a8 shape: a table stop by a started UNKNOWN without cost continues as unknown-trial 1/K (same rules, amendment + new consent)', async () => {
  const { plan, cwd, ws, unknownTrials } = await kpWorkers(50);
  const [w1, w2] = ws, clock = { t: 1_000_000 }, started = [];
  const p1 = port(() => w1.store, plan, w1.live, i => (i === 3 ? PAID_UNKNOWN : OK), started, clock);
  const p2 = port(() => w2.store, plan, w2.live, () => OK, started, clock);
  // before the fix: run 3 (worker 1) ended UNKNOWN with a null cost -> the table stopped; worker 2 then refused to start
  assert.deepEqual(await c.stepGoalCampaign(w2.store, p2, () => clock.t), { kind: 'ran', index: 2, status: 'achieved' });
  assert.deepEqual(await c.runGoalCampaign(w1.store, p1, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.equal((await c.stepGoalCampaign(w2.store, p2, () => clock.t)).reason, 'table-stopped');
  const id = idOf(plan, 3);
  writeRun93(cwd, id);
  // without a bounded cost the stop is not released (old behaviour kept for a truly unbounded UNKNOWN)
  const o1 = await c.openGoalCampaign(cwd, w1.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(o1, p1)).kind, 'verified');
  const refused = await c.goalCampaignTableStopReleaseCheck(o1, p1);
  assert.equal(refused.ok, false);
  // after the fix the runtime reads that run as UNKNOWN with its bounded cost
  const bound = await c.goalCampaignStartedUnknownBoundMicros(cwd, id, { perRunCeiling: 80, requestWorstMicros: 1_000, legacyKq: true });
  outcomes.set(id, c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN, bound));
  const check = await c.goalCampaignTableStopReleaseCheck(o1, p1);
  assert.equal(check.ok, true, check.reason);
  assert.deepEqual(check.plan.unknownTrial, { settledCostMicros: bound, cellNumber: 1, max: unknownTrials.max });
  const view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  const header = c.formatGoalCampaignContinuation(o1, await o1.readLedger(), view, check.plan, w1.terms.infraRestart, 1000);
  assert.match(header, new RegExp(`Unknown-trial 1/${unknownTrials.max}: run 3 is recorded as an empty cell`));
  assert.match(header, /Nothing is restarted and no rule changes/);
  const reclassified = { schema: 'goal-campaign-unknown-trial-reclassification-v1', stopSeq: check.plan.stopSeq, index: 3, goalRunId: id, settledCostMicros: bound };
  await assert.rejects(c.continueGoalCampaignAfterTableStop(cwd, plan, { ...w1.terms, reclassified: { ...reclassified, settledCostMicros: 1 } }, clock.t, o1, p1, 'x'),
    /does not carry this unknown-trial reclassification/);
  await assert.rejects(c.continueGoalCampaignAfterTableStop(cwd, plan, { ...w1.terms, infraRestart: c.goalCampaignInfraRestartRuleV3(plan), reclassified }, clock.t, o1, p1, 'x'),
    /keeps the sealed rules unchanged/);
  const terms1 = { ...w1.terms, reclassified };
  const n1 = await c.continueGoalCampaignAfterTableStop(cwd, plan, terms1, clock.t, o1, p1, 'code fix KP: run 3 unknown-trial');
  const j = journalOf(cwd, plan);
  const amend = j.find(e => e.type === 'rules-amendment'), rel = j.find(e => e.type === 'table-stop-release');
  assert.equal(amend.fromRuleSha256, amend.toRuleSha256);
  assert.match(amend.note, /code fix KP/);
  assert.deepEqual([rel.status, rel.index, rel.settledCostMicros, rel.amendmentSeq], ['unknown-trial', 3, bound, amend.seq]);
  assert.equal(c.goalCampaignUnknownTrialCount(j), 1);
  const l1 = await n1.readLedger();
  assert.deepEqual([l1.runs[2].status, l1.runs[2].settledCostMicros], ['unknown-trial', bound]);
  assert.notEqual(n1.consent.bindingSha256, w1.store.consent.bindingSha256);
  // worker 2 continues the same release (already recorded)
  const o2 = await c.openGoalCampaign(cwd, w2.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(o2, p2)).kind, 'verified');
  const c2 = await c.goalCampaignTableStopReleaseCheck(o2, p2);
  assert.equal(c2.ok, true, c2.reason); assert.equal(c2.plan.alreadyReleased, true); assert.equal(c2.plan.unknownTrial.settledCostMicros, bound);
  const terms2 = { ...w2.terms, reclassified };
  const n2 = await c.continueGoalCampaignAfterTableStop(cwd, plan, terms2, clock.t, o2, p2, 'code fix KP: run 3 unknown-trial');
  const tv = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  assert.equal(tv.tableStop, null); assert.equal(tv.restarts, 0); assert.equal(tv.unknownCostRuns, 0);
  const p1b = port(() => n1, plan, () => c.goalCampaignBindingNow(plan.planPath, terms1), () => OK, [], clock);
  const p2b = port(() => n2, plan, () => c.goalCampaignBindingNow(plan.planPath, terms2), () => OK, [], clock);
  p1b.observe = p2b.observe = async x => outcomes.get(x) ?? null;
  assert.deepEqual(await c.runGoalCampaign(n1, p1b, () => clock.t, () => {}), { kind: 'complete' });
  assert.deepEqual(await c.runGoalCampaign(n2, p2b, () => clock.t, () => {}), { kind: 'complete' });
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(cwd, n1.campaignId), p1b)).kind, 'verified');
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(cwd, n2.campaignId), p2b)).kind, 'verified');
  const end = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  assert.equal(end.done, 50); assert.equal(c.goalCampaignUnknownTrialCount(journalOf(cwd, plan)), 1);
});
