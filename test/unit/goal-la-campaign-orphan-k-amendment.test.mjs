// LA (a8 runs 238/249 after the 10:55 reboot; owner decision 2026-11-25 K 7 -> 18): an orphaned running run (no supervisor,
// no live task process, not admitted in this process) is UNKNOWN at its KQ bound -> unknown-trial; a paused worker continues
// under the amended unknown-trial rule (journaled rules-amendment; only K changes). Offline fakes only, no content.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const U = process.env.LA_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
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



const OPUS = { cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, contextWindow: 1_000_000, maxTokens: 128_000 };
const W = 1_000_000 * 8 + 128_000 * 20; // opus: whole window at 2x input (1h cache write) + maxTokens output
const idOf = (plan, index, attempt = 0) => `wf-${plan.tableSha256.slice(0, 6)}-${index}-${attempt}`;
const deadPid = () => { const r = spawnSync(process.execPath, ['-e', '0']); return r.pid; };
/** run 238's own records (shape only, no content): run.json running; task-1/3 completed with known usage and settled
 * receipts; task-2 (paid, in-process) running with no pid and no paid receipt/evidence; supervisor pid dead, lock stale. */
function writeRun238(cwd, runId, { supervisorPid = deadPid(), lockAgeMs = 3_600_000, taskPid } = {}) {
  const dir = join(cwd, '.pi', 'workflows', runId);
  const rr = t => { const d = join(dir, 'tasks', t, 'artifacts', 'request-reservations'); mkdirSync(d, { recursive: true }); return d; };
  mkdirSync(join(dir, 'goal-native-control'), { recursive: true }); mkdirSync(join(dir, 'goal-native-input-paid-x'), { recursive: true });
  mkdirSync(join(dir, 'tasks', 'task-2', 'artifacts'), { recursive: true });
  const old = new Date(Date.now() - lockAgeMs).toISOString();
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ schemaVersion: 1, runId, status: 'running',
    tasks: [{ taskId: 'task-1', status: 'completed', kind: 'single', pid: deadPid(), usage: { costUsd: 0.059826 } },
      { taskId: 'task-2', status: 'running', kind: 'goal', ...(taskPid ? { pid: taskPid } : {}) },
      { taskId: 'task-3', status: 'completed', kind: 'dynamic-agent', pid: deadPid(), usage: { costUsd: 0.1108064 } }] }));
  for (const [t, n] of [['task-1', 'a'], ['task-3', 'b'], ['task-3', 'c']])
    writeFileSync(join(rr(t), n.repeat(64) + '.json'), JSON.stringify({ schema: 'goal-request-reservation-v1', phase: 'settled',
      countingLevel: 'stream-call', usage: { tokens: 10, cacheRead: 0 }, sentCount: 9 }));
  writeFileSync(join(dir, 'supervisor.json'), JSON.stringify({ schemaVersion: 1, ownerId: `${supervisorPid}-4b99c8`, pid: supervisorPid, updatedAt: old }));
  const lock = join(dir, 'supervisor.lock');
  writeFileSync(lock, `${supervisorPid}-4b99c8\n${supervisorPid}\n${old}\n`);
  const t = (Date.now() - lockAgeMs) / 1000; utimesSync(lock, t, t);
  return dir;
}

test('LA-A1: run-238 shape: a running run with a dead supervisor, a stale lock and no live task process is orphaned (conservative otherwise)', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'la-238-')));
  const id = 'workflow_mwvgnhoq_f0528c';
  writeRun238(cwd, id);
  const run = JSON.parse(readFileSync(join(cwd, '.pi', 'workflows', id, 'run.json'), 'utf8'));
  assert.equal(await c.goalCampaignRunOrphaned(cwd, id, run, false), true);
  assert.equal(await c.goalCampaignRunOrphaned(cwd, id, run, true), false, 'admitted in this process');
  assert.equal(await c.goalCampaignRunOrphaned(cwd, id, { ...run, status: 'completed' }, false), false, 'not running');
  // a task of it still has a live process
  const live = 'workflow_live_task';
  writeRun238(cwd, live, { taskPid: process.pid });
  assert.equal(await c.goalCampaignRunOrphaned(cwd, live, JSON.parse(readFileSync(join(cwd, '.pi', 'workflows', live, 'run.json'), 'utf8')), false), false);
  // a supervisor that holds a fresh lock (live pid) is not orphaned
  const held = 'workflow_held_lock';
  writeRun238(cwd, held, { supervisorPid: process.pid, lockAgeMs: 0 });
  assert.equal(await c.goalCampaignRunOrphaned(cwd, held, JSON.parse(readFileSync(join(cwd, '.pi', 'workflows', held, 'run.json'), 'utf8')), false), false);
  // KQ bound: before LA a running run is never bounded (null -> UNKNOWN without cost -> table stop); orphaned it is bounded:
  // known Goal work (finished tasks) + the paid lane's sealed 3 frames at the worst request price (goal requests all settled).
  assert.equal(await c.goalCampaignStartedUnknownBoundMicros(cwd, id, { perRunCeiling: 80, requestWorstMicros: W }), null);
  const bound = await c.goalCampaignStartedUnknownBound(cwd, id, { perRunCeiling: 80, requestWorstMicros: W, paidCost: OPUS.cost, orphanPaidFrames: 3 });
  assert.deepEqual(bound, { micros: Math.ceil((0.059826 + 0.1108064) * 1e6) + 3 * W, basis: 'ledger', unknownRequests: 3, knownMicros: Math.ceil((0.059826 + 0.1108064) * 1e6) });
  // not orphaned (no orphanPaidFrames): still null
  assert.equal(await c.goalCampaignStartedUnknownBoundMicros(cwd, live, { perRunCeiling: 80, requestWorstMicros: W }), null);
});

const ORPHAN = micros => ({ status: 'unknown', requests: null, settledCostMicros: micros, orphaned: true });
const BOUNDED = micros => ({ status: 'unknown', requests: null, settledCostMicros: micros });
/** a8 shape: 2 workers under v4 + unknown-trials v1; runs 1, 2 unknown-trial (K full); runs 3 (w1), 4 (w2) going at reboot. */
async function a8Shape(runs) {
  const plan = await c.readGoalCampaignPlan(makePlan(runs));
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'la-cwd-')));
  const infraRestart = c.goalCampaignInfraRestartRuleV4(plan), unknownTrials = c.goalCampaignUnknownTrialRule(plan);
  const ws = [], clock = { t: 1_000_000 }, started = [];
  for (let k = 1; k <= 2; k++) {
    const terms = { ...baseTerms, infraRestart, unknownTrials, partition: c.goalCampaignPartition(k, 2) };
    const w = { k, terms, live: () => c.goalCampaignBindingNow(plan.planPath, w.terms) };
    w.store = await c.createGoalCampaign(cwd, plan, terms, 1);
    w.port = port(() => w.store, plan, w.live, i => (i <= 2 ? BOUNDED(1_000 * i) : 'detach'), started, clock);
    const wait = w.port.wait;
    w.port.wait = async id => { const o = await wait(id); if (o === 'detach') throw new c.GoalCampaignDetachedError(); return o; };
    ws.push(w);
  }
  for (const w of ws) assert.equal((await c.stepGoalCampaign(w.store, w.port, () => clock.t)).status, 'unknown-trial');
  for (const w of ws) assert.deepEqual(await c.stepGoalCampaign(w.store, w.port, () => clock.t), { kind: 'paused' });
  // after the reboot the runtime reads runs 3 and 4 as orphaned UNKNOWN at their KQ bound
  for (const i of [3, 4]) outcomes.set(idOf(plan, i), ORPHAN(7_000 + i));
  return { plan, cwd, ws, clock, unknownTrials };
}

test('LA-A2: before the amendment an orphaned run under a full K still stops the table (UNKNOWN beyond K)', async () => {
  const { plan, cwd, ws, clock } = await a8Shape(100);
  const [w1] = ws;
  assert.equal(c.goalCampaignUnknownTrialCount(journalOf(cwd, plan)), 2);
  const o1 = await c.openGoalCampaign(cwd, w1.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(o1, w1.port)).kind, 'verified');
  // the reboot left run 3 running in the ledger; a resume settles it from its own records (orphaned, bounded) -> no room
  w1.store = o1;
  assert.deepEqual(await c.stepGoalCampaign(o1, w1.port, () => clock.t), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual([(await o1.readLedger()).runs[2].status, (await o1.readLedger()).runs[2].settledCostMicros], ['unknown', 7_003]);
});

test('LA-C: owner decision 2026-11-25: a paused worker continues under K v1 -> v2 (journaled amendment, consent shows used/K), orphans settle as unknown-trial', async () => {
  const { plan, cwd, ws, clock, unknownTrials } = await a8Shape(100);
  const [w1, w2] = ws;
  const v2 = c.goalCampaignUnknownTrialRuleV2(plan);
  assert.deepEqual([unknownTrials.max, v2.schema, v2.max], [2, 'goal-campaign-unknown-trials-v2', 5]);
  assert.equal(c.goalCampaignUnknownTrialMaxV2(360), 18); assert.equal(c.goalCampaignUnknownTrialMax(360), 7);
  // a new campaign never seals v2 by itself only through the amendment; the binding accepts exactly the plan's v2
  assert.throws(() => c.goalCampaignBinding(plan, { ...w1.terms, unknownTrials: { ...v2, max: 6 } }), /unknown-trial rule differs/);
  const o1 = await c.openGoalCampaign(cwd, w1.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(o1, w1.port)).kind, 'verified');
  // a run that is NOT orphaned (still going) refuses the amendment
  outcomes.set(idOf(plan, 3), null);
  const refused = await c.goalCampaignUnknownTrialAmendmentCheck(o1, plan, w1.port);
  assert.equal(refused.ok, false); assert.match(refused.reason, /run 3 is still going/);
  outcomes.set(idOf(plan, 3), ORPHAN(7_003));
  const check = await c.goalCampaignUnknownTrialAmendmentCheck(o1, plan, w1.port);
  assert.equal(check.ok, true, check.reason);
  assert.deepEqual([check.plan.recorded, check.plan.recordedIndexes, check.plan.orphans.map(o => [o.index, o.own, o.settledCostMicros]), check.plan.alreadyAmended],
    [2, [1, 2], [[3, true, 7_003], [4, false, 7_004]], false]);
  const view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  const header = c.formatGoalCampaignUnknownTrialAmendment(o1, await o1.readLedger(), view, check.plan, 1000);
  assert.match(header, /owner decision 2026-11-25\): unknown-trial allowance K 2 -> K 5/);
  assert.match(header, /Unknown-trial used: 2 recorded \(runs 1, 2\) \+ 2 run\(s\) that were going when Pi stopped .*run 3 .*run 4 .* = 4\/5\./);
  assert.match(header, /No other rule changes/);
  const { unknownTrials: _k, reclassified: _r, ...kept } = w1.terms;
  const terms1 = { ...kept, unknownTrials: v2 };
  assert.match(c.formatGoalCampaignConsent(plan, terms1, 1000), /Up to 5 trials that end UNKNOWN without a restart/);
  await assert.rejects(c.continueGoalCampaignWithUnknownTrialAmendment(cwd, plan, { ...terms1, infraRestart: c.goalCampaignInfraRestartRuleV3(plan) }, clock.t, o1, w1.port, 'x'),
    /changes no other rule/);
  await assert.rejects(c.continueGoalCampaignWithUnknownTrialAmendment(cwd, plan, w1.terms, clock.t, o1, w1.port, 'x'), /does not carry the amended/);
  const n1 = await c.continueGoalCampaignWithUnknownTrialAmendment(cwd, plan, terms1, clock.t, o1, w1.port, 'owner decision 2026-11-25: K 2 -> 5');
  let j = journalOf(cwd, plan);
  const amend = j.filter(e => e.type === 'rules-amendment');
  assert.equal(amend.length, 1);
  assert.deepEqual([amend[0].fromRule, amend[0].toRule], [unknownTrials, v2]); assert.match(amend[0].note, /owner decision 2026-11-25/);
  assert.equal(c.goalCampaignUnknownTrialCount(j), 2);
  assert.equal((await n1.readLedger()).runs[2].status, 'running', 'carried as running (orphan), settled by the first step');
  // the continuation's first step settles run 3 from its own records: UNKNOWN at its bound -> unknown-trial 3/5
  const p1 = port(() => n1, plan, () => c.goalCampaignBindingNow(plan.planPath, terms1), () => OK, [], clock);
  assert.deepEqual(await c.stepGoalCampaign(n1, p1, () => clock.t), { kind: 'ran', index: 3, status: 'unknown-trial' });
  assert.equal(c.goalCampaignUnknownTrialCount(journalOf(cwd, plan)), 3);
  // worker 2: amendment already recorded; 3 recorded + its own orphan run 4 = 4/5
  const o2 = await c.openGoalCampaign(cwd, w2.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(o2, w2.port)).kind, 'verified');
  const c2 = await c.goalCampaignUnknownTrialAmendmentCheck(o2, plan, w2.port);
  assert.equal(c2.ok, true, c2.reason);
  assert.deepEqual([c2.plan.alreadyAmended, c2.plan.recorded, c2.plan.orphans.map(o => o.index)], [true, 3, [4]]);
  assert.match(c.formatGoalCampaignUnknownTrialAmendment(o2, await o2.readLedger(), await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0), c2.plan, 1000),
    /already recorded, journal entry \d+.*= 4\/5\./s);
  const { unknownTrials: _k2, reclassified: _r2, ...kept2 } = w2.terms;
  const terms2 = { ...kept2, unknownTrials: v2 };
  const n2 = await c.continueGoalCampaignWithUnknownTrialAmendment(cwd, plan, terms2, clock.t, o2, w2.port, 'owner decision 2026-11-25: K 2 -> 5');
  j = journalOf(cwd, plan);
  assert.equal(j.filter(e => e.type === 'rules-amendment').length, 1, 'one amendment per table');
  const p2 = port(() => n2, plan, () => c.goalCampaignBindingNow(plan.planPath, terms2), () => OK, [], clock);
  assert.deepEqual(await c.stepGoalCampaign(n2, p2, () => clock.t), { kind: 'ran', index: 4, status: 'unknown-trial' });
  assert.equal(c.goalCampaignUnknownTrialCount(journalOf(cwd, plan)), 4);
  // both continuations re-verify from the runs' own records; the table goes on (no table stop) and completes
  p1.observe = p2.observe = async x => outcomes.get(x) ?? null;
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(cwd, n1.campaignId), p1)).kind, 'verified');
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(cwd, n2.campaignId), p2)).kind, 'verified');
  assert.equal((await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0)).tableStop, null);
  assert.deepEqual(await c.stepGoalCampaign(n1, p1, () => clock.t), { kind: 'ran', index: 5, status: 'achieved' });
  assert.deepEqual(await c.stepGoalCampaign(n2, p2, () => clock.t), { kind: 'ran', index: 6, status: 'achieved' });
  assert.equal((await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0)).done, 6);
  assert.match(c.formatGoalCampaignTableRuleReport(await c.readGoalCampaignTableRuleReport(cwd, plan.tableSha256)), /owner decision 2026-11-25/);
});

test("LA-S: owner decision 2026-11-25: the same continuation amendment raises the shared stop line ($1,000 -> $1,500); journaled once, both workers must match, never lowered", async () => {
  const { plan, cwd, ws, clock, unknownTrials } = await a8Shape(100);
  const [w1, w2] = ws;
  const v2 = c.goalCampaignUnknownTrialRuleV2(plan), NEW = 1_500_000_000;
  const o1 = await c.openGoalCampaign(cwd, w1.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(o1, w1.port)).kind, "verified");
  const check = await c.goalCampaignUnknownTrialAmendmentCheck(o1, plan, w1.port);
  assert.equal(check.ok, true, check.reason);
  const view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  const header = c.formatGoalCampaignUnknownTrialAmendment(o1, await o1.readLedger(), view, check.plan, 1000, NEW);
  assert.match(header, /stop line \$1,?000(\.00)? -> \$1,?500(\.00)? \(owner decision 2026-11-25; shared by every worker of this table\)/);
  assert.match(header, /K 2 -> K 5/);
  assert.doesNotMatch(c.formatGoalCampaignUnknownTrialAmendment(o1, await o1.readLedger(), view, check.plan, 1000), /->\s*\$1,?500/);
  const { unknownTrials: _k, reclassified: _r, ...kept } = w1.terms;
  const terms1 = { ...kept, unknownTrials: v2, stopLineMicros: NEW };
  assert.match(c.formatGoalCampaignConsent(plan, terms1, 1000), /\$1,?500/);
  await assert.rejects(c.continueGoalCampaignWithUnknownTrialAmendment(cwd, plan, { ...terms1, stopLineMicros: 900_000_000 }, clock.t, o1, w1.port, "x"),
    /stop line may only be raised/);
  const n1 = await c.continueGoalCampaignWithUnknownTrialAmendment(cwd, plan, terms1, clock.t, o1, w1.port, "owner decision 2026-11-25: K 2 -> 5, stop line $1,000 -> $1,500");
  let amend = journalOf(cwd, plan).filter(e => e.type === "rules-amendment");
  assert.equal(amend.length, 1);
  assert.deepEqual([amend[0].fromRule, amend[0].toRule, amend[0].fromStopLineMicros, amend[0].toStopLineMicros], [unknownTrials, v2, 1_000_000_000, NEW]);
  assert.equal((await n1.readLedger()).stopLineMicros, NEW);
  assert.equal(n1.consent.binding.stopLineMicros, NEW);
  const p1 = port(() => n1, plan, () => c.goalCampaignBindingNow(plan.planPath, terms1), () => OK, [], clock);
  assert.deepEqual(await c.stepGoalCampaign(n1, p1, () => clock.t), { kind: "ran", index: 3, status: "unknown-trial" });
  // worker 2: the amendment is recorded with the new shared stop line; the old one (or any other) is refused
  const o2 = await c.openGoalCampaign(cwd, w2.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(o2, w2.port)).kind, "verified");
  const c2 = await c.goalCampaignUnknownTrialAmendmentCheck(o2, plan, w2.port);
  assert.equal(c2.ok, true, c2.reason);
  assert.deepEqual([c2.plan.alreadyAmended, c2.plan.amendedStopLineMicros], [true, NEW]);
  assert.match(c.formatGoalCampaignUnknownTrialAmendment(o2, await o2.readLedger(), await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0), c2.plan, 1000, NEW),
    /stop line \$1,?000(\.00)? -> \$1,?500(\.00)?.*already recorded, journal entry \d+/s);
  const { unknownTrials: _k2, reclassified: _r2, ...kept2 } = w2.terms;
  await assert.rejects(c.continueGoalCampaignWithUnknownTrialAmendment(cwd, plan, { ...kept2, unknownTrials: v2 }, clock.t, o2, w2.port, "x"),
    /shared stop line differs from the table amendment/);
  const terms2 = { ...kept2, unknownTrials: v2, stopLineMicros: NEW };
  const n2 = await c.continueGoalCampaignWithUnknownTrialAmendment(cwd, plan, terms2, clock.t, o2, w2.port, "owner decision 2026-11-25");
  assert.equal(journalOf(cwd, plan).filter(e => e.type === "rules-amendment").length, 1, "one amendment per table");
  const p2 = port(() => n2, plan, () => c.goalCampaignBindingNow(plan.planPath, terms2), () => OK, [], clock);
  assert.deepEqual(await c.stepGoalCampaign(n2, p2, () => clock.t), { kind: "ran", index: 4, status: "unknown-trial" });
  p1.observe = p2.observe = async x => outcomes.get(x) ?? null;
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(cwd, n1.campaignId), p1)).kind, "verified");
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(cwd, n2.campaignId), p2)).kind, "verified");
  assert.match(c.formatGoalCampaignTableRuleReport(await c.readGoalCampaignTableRuleReport(cwd, plan.tableSha256)), /stop line \$1,?000(\.00)? -> \$1,?500/);
});
