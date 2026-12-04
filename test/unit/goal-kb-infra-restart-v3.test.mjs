// KB (a5 table stop: shard s016's root planner failed 3x within 34 s before any paid frame, owner extension sticky-routing
// stale quota snapshot; infra-restart v2 restarted at once, perShard 2 -> 3rd failure UNKNOWN -> table stop). Parent decisions:
// (A) infra-restart v3: wait 60 s / 300 s / 900 s before the 1st / 2nd / 3rd restart, 3 per trial, table cap unchanged; the
//     worker starts its other trials meanwhile; the wait is durable (ledger + journal, restart-safe), shown on the consent.
// (B) sanctioned continuation of the SAME table after an orchestration-only table stop: new consent, hash-chained
//     rules-amendment + table-stop-release journal entries, earlier trials kept, the stopping trial retried under v3 (cap).
//     Never for a paid-stage UNKNOWN or a tamper/drift stop.
// (C) the rule report says which runs ran under which rule set.
// Fake models only (no network, no paid calls). KB_UNIT_DIR may point at an older build (failing-first).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const U = process.env.KB_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
process.env.PI_CODING_AGENT_DIR ??= realpathSync(mkdtempSync(join(tmpdir(), 'kb-agent-')));
globalThis.fetch = async () => { throw new Error('KB test: network refused'); };
const c = await import(U + 'goal-campaign.js');
const { compileScienceShardTableV1 } = await import(U + 'goal-execution-science-shard-table.js');
const { parseGoalWorkflowSpec } = await import(U + 'goal-workflow-schema.js');
const { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } = await import(U + 'execution-profile.js');
const { goalInvocationRequest } = await import(U + 'goal-workflow-generated-template.js');
const sha = b => createHash('sha256').update(b).digest('hex');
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
  const infraRestart = rule === 'v3' ? c.goalCampaignInfraRestartRuleV3(plan) : c.goalCampaignInfraRestartRuleV2(plan);
  const ws = [];
  for (let k = 1; k <= n; k++) {
    const terms = { ...baseTerms, infraRestart, partition: c.goalCampaignPartition(k, n) };
    const w = { k, terms, live: () => c.goalCampaignBindingNow(plan.planPath, w.terms) };
    w.store = await c.createGoalCampaign(cwd, plan, terms, 1);
    ws.push(w);
  }
  return { plan, cwd, ws };
}

test('KB-A1: v3 rule sealed (3 per trial, table cap of v2, backoff 60/300/900 s) and shown on the consent', async () => {
  const plan = await c.readGoalCampaignPlan(makePlan(360));
  const v2 = c.goalCampaignInfraRestartRuleV2(plan), v3 = c.goalCampaignInfraRestartRuleV3(plan);
  assert.deepEqual(v3, { ...v2, schema: 'goal-campaign-infra-restart-v3', perShard: 3, backoffMs: [60_000, 300_000, 900_000] });
  assert.equal(v3.perCampaign, 18);
  const text = c.formatGoalCampaignConsent(plan, { ...baseTerms, infraRestart: v3, partition: c.goalCampaignPartition(2, 2) }, 1000);
  assert.match(text, /At most 3 restart per trial and 18 per table/);
  assert.match(text, /a 4th such failure of the same trial, or any other UNKNOWN, stops the campaign/);
  assert.match(text, /Infra-restart v3: before each such restart Pi waits 1 min before the 1st, 5 min before the 2nd, 15 min before the 3rd/);
  assert.match(text, /the other workers go on meanwhile/);
  assert.match(text, /survives a Pi restart/);
  // a binding with a forged v3 (other backoff) is refused
  assert.throws(() => c.goalCampaignBinding(plan, { ...baseTerms, infraRestart: { ...v3, backoffMs: [0, 0, 0] } }), /differs from the sealed rule/);
});

test('KB-A2: v3 waits 60 s / 300 s / 900 s before each restart, the worker starts its other trials meanwhile; a 4th failure stops', async () => {
  const { plan, ws } = await workers(4, 'v3');
  const w = ws[1], clock = { t: 1_000_000 }, started = [];
  const p = port(() => w.store, plan, w.live, (i, attempt) => (i === 2 && attempt < 3 ? ORCH : OK), started, clock);
  const end = await c.runGoalCampaign(w.store, p, () => clock.t, () => {});
  assert.deepEqual(end, { kind: 'complete' });
  assert.deepEqual(started.map(s => s.split('@')[0]), ['2:0', '4:0', '2:1', '2:2', '2:3']);
  const t = started.map(s => Number(s.split('@')[1]));
  assert.ok(t[2] - t[0] >= 60_000 && t[3] - t[2] >= 300_000 && t[4] - t[3] >= 900_000, `gaps ${t}`);
  const ledger = await w.store.readLedger();
  assert.deepEqual(ledger.runs[1].restarts.map(r => r.notBefore - r.endedAt), [60_000, 300_000, 900_000]);
  assert.ok(p.idles.every(ms => ms <= c.GOAL_CAMPAIGN_IDLE_SLICE_MS));
  // 4th orchestration-only failure of the same trial: beyond 3 per trial -> UNKNOWN stops
  const s2 = await workers(4, 'v3'), w2 = s2.ws[1], clock2 = { t: 5_000_000 }, st2 = [];
  const p2 = port(() => w2.store, s2.plan, w2.live, (i) => (i === 2 ? ORCH : OK), st2, clock2);
  assert.deepEqual(await c.runGoalCampaign(w2.store, p2, () => clock2.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(st2.map(s => s.split('@')[0]), ['2:0', '4:0', '2:1', '2:2', '2:3']);
});

test('KB-A3: the backoff is durable: a reopened campaign (Pi restart) still waits; a removed wait is tampering', async () => {
  const { plan, cwd, ws } = await workers(2, 'v3');
  const w = ws[1], clock = { t: 2_000_000 }, started = [];
  const p = port(() => w.store, plan, w.live, (i, attempt) => (attempt === 0 ? ORCH : OK), started, clock);
  assert.deepEqual(await c.stepGoalCampaign(w.store, p, () => clock.t), { kind: 'ran', index: 2, status: 'infra-failed' });
  const failedAt = clock.t;
  // "Pi restart": a fresh store object (no in-process trust), resume dialog Run
  const reopened = await c.openGoalCampaign(cwd, w.store.campaignId);
  const p2 = port(() => reopened, plan, w.live, () => OK, started, clock);
  assert.equal(await c.confirmGoalCampaignResume(reopened, p2, async () => true, () => clock.t), 'resumed');
  clock.t += 30_000;
  assert.deepEqual(await c.stepGoalCampaign(reopened, p2, () => clock.t), { kind: 'waiting', index: 2, until: failedAt + 60_000 });
  assert.match(c.formatGoalCampaignStatus(await reopened.readLedger(), clock.t), /run 2 waits for its infra-restart backoff until/);
  clock.t = failedAt + 60_000;
  assert.deepEqual(await c.stepGoalCampaign(reopened, p2, () => clock.t), { kind: 'ran', index: 2, status: 'achieved' });
  // tamper: a wait removed from the ledger of another reopened campaign is caught (journal keeps it)
  const t2 = await workers(2, 'v3'), w2 = t2.ws[1], clock2 = { t: 3_000_000 };
  const q = port(() => w2.store, t2.plan, w2.live, (i, a) => (a === 0 ? ORCH : OK), [], clock2);
  await c.stepGoalCampaign(w2.store, q, () => clock2.t);
  const path = join(w2.store.dir, 'ledger.json'), raw = JSON.parse(readFileSync(path, 'utf8'));
  delete raw.runs[1].restarts[0].notBefore; writeFileSync(path, JSON.stringify(raw));
  const r2 = await c.openGoalCampaign(t2.cwd, w2.store.campaignId);
  assert.deepEqual(await c.verifyGoalCampaignLedger(r2, q, () => clock2.t), { kind: 'stopped', reason: 'tampered' });
});

/** a5 shape: 2 workers under v2; worker 1 finishes its first trial; worker 2's first trial fails orchestration-only 3x
 * (claim, infra-failed, restart-1, infra-failed, restart-2, UNKNOWN without cost) -> table stop; worker 1 then stops too. */
async function a5Shape(third = ORCH) {
  const s = await workers(6, 'v2'), [w1, w2] = s.ws, clock = { t: 10_000_000 }, started = [];
  const p1 = port(() => w1.store, s.plan, w1.live, () => OK, started, clock);
  const p2 = port(() => w2.store, s.plan, w2.live, (i, a) => (i === 2 ? (a < 2 ? ORCH : third) : OK), started, clock);
  assert.deepEqual(await c.stepGoalCampaign(w1.store, p1, () => clock.t), { kind: 'ran', index: 1, status: 'achieved' });
  assert.deepEqual(await c.runGoalCampaign(w2.store, p2, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.equal((await c.stepGoalCampaign(w1.store, p1, () => clock.t)).reason, 'table-stopped');
  return { ...s, w1, w2, p1, p2, clock, started };
}

test('KB-B1: a5 s016 shape: the orchestration-only table stop is released under a new consent; amendment hash-chained; trials kept', async () => {
  const { plan, cwd, w1, w2, p1, p2, clock, started } = await a5Shape();
  assert.deepEqual(started.map(s => s.split('@')[0]), ['1:0', '2:0', '2:1', '2:2']);
  const before = journalOf(cwd, plan);
  assert.deepEqual(before.filter(e => e.index === 2 || e.type === 'table-stop').map(e => `${e.type}:${e.status ?? e.reason ?? ''}`),
    ['claim:', 'run:running', 'run:infra-failed', 'claim:', 'run:running', 'run:infra-failed', 'claim:', 'run:running', 'run:unknown', 'table-stop:unknown']);
  const check = await c.goalCampaignTableStopReleaseCheck(w2.store, p2);
  assert.equal(check.ok, true, check.reason);
  assert.deepEqual({ ...check.plan, goalRunId: undefined }, { stopSeq: before.at(-1).seq, stopCampaignId: w2.store.campaignId, index: 2,
    goalRunId: undefined, priorRestarts: 2, alreadyReleased: false });
  const v2 = w2.store.consent.binding.infraRestart, v3 = c.goalCampaignInfraRestartRuleV3(plan);
  const view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  const header = c.formatGoalCampaignContinuation(w2.store, await w2.store.readLedger(), view, check.plan, v3, 1000);
  assert.match(header, /Table [0-9a-f]{12}: 1\/6 runs done table-wide/);
  assert.match(header, /Cost so far: \$/);
  assert.match(header, /Rule amendment: infra-restart-v2 \(sha [0-9a-f]{12}\) -> infra-restart-v3 \(sha [0-9a-f]{12}\)/);
  assert.match(header, /Run 2 starts again under the new rule \(restart 3 of 3, counted toward the table's 10; 3 used\), not before 900 s/);
  assert.match(header, /Remaining: 3 runs of this worker, 5 table-wide/);
  // consent (Run) -> continuation of worker 2 under v3
  clock.t += 1000;
  const terms2 = { ...w2.terms, infraRestart: v3 };
  const n2 = await c.continueGoalCampaignAfterTableStop(cwd, plan, terms2, clock.t, w2.store, p2, 'a5 s016 orchestration-only');
  const after = journalOf(cwd, plan);
  assert.deepEqual(after.slice(0, before.length), before, 'every earlier journal entry kept');
  const [amend, rel] = after.slice(before.length);
  assert.equal(amend.type, 'rules-amendment');
  assert.equal(amend.fromRuleSha256, sha(canonical(v2))); assert.equal(amend.toRuleSha256, sha(canonical(v3)));
  assert.deepEqual([amend.fromRule, amend.toRule, amend.note, amend.at], [v2, v3, 'a5 s016 orchestration-only', clock.t]);
  assert.equal(rel.type, 'table-stop-release');
  assert.deepEqual([rel.stopSeq, rel.amendmentSeq, rel.amendmentSha256, rel.index, rel.notBefore], [before.at(-1).seq, amend.seq, sha(canonical(amend)), 2, clock.t + 900_000]);
  assert.equal(rel.prevSha256, sha(canonical(amend)), 'hash-chained');
  const l2 = await n2.readLedger();
  assert.equal(l2.state, 'running');
  assert.equal(l2.runs[1].status, 'pending');
  assert.equal(l2.runs[1].restarts.length, 3);
  assert.equal((await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0)).tableStop, null);
  // the restarted trial waits 900 s; meanwhile worker 2 runs its other trials; worker 1 continues after the same release
  const p2b = port(() => n2, plan, () => c.goalCampaignBindingNow(plan.planPath, terms2), () => OK, started, clock);
  const c1 = await c.goalCampaignTableStopReleaseCheck(w1.store, p1);
  assert.equal(c1.ok, true, c1.reason); assert.equal(c1.plan.alreadyReleased, true);
  const terms1 = { ...w1.terms, infraRestart: v3 };
  const n1 = await c.continueGoalCampaignAfterTableStop(cwd, plan, terms1, clock.t, w1.store, p1, 'a5 s016 orchestration-only');
  assert.equal(journalOf(cwd, plan).filter(e => e.type === 'rules-amendment').length, 1, 'one amendment per table');
  const p1b = port(() => n1, plan, () => c.goalCampaignBindingNow(plan.planPath, terms1), () => OK, started, clock);
  assert.deepEqual(await c.runGoalCampaign(n2, p2b, () => clock.t, () => {}), { kind: 'complete' });
  assert.deepEqual(await c.runGoalCampaign(n1, p1b, () => clock.t, () => {}), { kind: 'complete' });
  assert.deepEqual(started.slice(4).map(s => s.split('@')[0]), ['4:0', '6:0', '2:3', '3:0', '5:0']);
  const view2 = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  assert.equal(view2.done, 6); assert.equal(view2.restarts, 3); assert.equal(view2.unknownCostRuns, 0);
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(cwd, n2.campaignId), p2b)).kind, 'verified');
  // (C) which runs ran under which rule set
  const report = await c.readGoalCampaignTableRuleReport(cwd, plan.tableSha256);
  assert.deepEqual(report.ruleSets.map(r => r.sha256), [sha(canonical(v2)), sha(canonical(v3))]);
  assert.deepEqual(report.runs.map(r => `${r.index}:${r.ruleSha256 === sha(canonical(v2)) ? 'v2' : 'v3'}`), ['1:v2', '2:v2', '2:v2', '2:v2', '4:v3', '6:v3', '2:v3', '3:v3', '5:v3']);
  const text = c.formatGoalCampaignTableRuleReport(report);
  assert.match(text, /goal-campaign-infra-restart-v2/); assert.match(text, /goal-campaign-infra-restart-v3/);
  assert.match(text, /released table stop \d+/);
});

test('KB-B2: release refused for a paid-stage UNKNOWN stop (even provably unbilled) and for a tamper stop', async () => {
  const paid = await a5Shape(PAID_UNKNOWN);
  const r1 = await c.goalCampaignTableStopReleaseCheck(paid.w2.store, paid.p2);
  assert.equal(r1.ok, false); assert.match(r1.reason, /orchestration-only|paid/);
  await assert.rejects(c.continueGoalCampaignAfterTableStop(paid.cwd, paid.plan, { ...paid.w2.terms, infraRestart: c.goalCampaignInfraRestartRuleV3(paid.plan) },
    paid.clock.t, paid.w2.store, paid.p2, 'x'), /cannot be released/);
  assert.equal((await c.goalCampaignTableStopReleaseCheck(paid.w1.store, paid.p1)).ok, false);
  const unbilled = await a5Shape({ status: 'unknown', requests: null, settledCostMicros: null, orchestrationOnly: false, paidUnbilled: true, knownPaidMicros: 0 });
  const r2 = await c.goalCampaignTableStopReleaseCheck(unbilled.w2.store, unbilled.p2);
  assert.equal(r2.ok, false);
  // tamper: worker 2's ledger changed outside Pi -> table stop (tampered) -> never released
  const s = await workers(4, 'v2'), [w1, w2] = s.ws, clock = { t: 1 }, st = [];
  const q2 = port(() => w2.store, s.plan, w2.live, () => OK, st, clock), q1 = port(() => w1.store, s.plan, w1.live, () => OK, st, clock);
  await c.stepGoalCampaign(w2.store, q2, () => clock.t);
  const path = join(w2.store.dir, 'ledger.json'), raw = JSON.parse(readFileSync(path, 'utf8'));
  raw.settledCostMicros += 1; writeFileSync(path, JSON.stringify(raw));
  assert.equal((await c.stepGoalCampaign(w2.store, q2, () => clock.t)).reason, 'tampered');
  assert.equal((await c.stepGoalCampaign(w1.store, q1, () => clock.t)).reason, 'table-stopped');
  const r3 = await c.goalCampaignTableStopReleaseCheck(w1.store, q1);
  assert.equal(r3.ok, false); assert.match(r3.reason, /tampered/);
});
