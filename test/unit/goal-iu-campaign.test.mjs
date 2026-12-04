// IU: batch (campaign) consent for a sealed science shard plan. ONE human consent (Run / Change / Cancel) binds the
// table sha, every shard definition hash (ordered list digest incl. seeds), the stop line, the per-run ceiling, the pin
// identity and the launch facts. The runtime then runs the shards one by one as normal Goal runs without asking again.
// Drift refuses that run and stops the campaign; UNKNOWN stops it; the stop line is checked before every next run;
// the ledger survives restart (an unobservable in-flight run is UNKNOWN, never retried). No model, network or credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import {
  GOAL_CAMPAIGN_STOP_LINE_TITLE, createGoalCampaign, decideGoalCampaignStep, formatGoalCampaignConsent, formatGoalCampaignStatus,
  goalCampaignBinding, openGoalCampaign, readGoalCampaignPlan, readGoalCampaignStatusLines, stepGoalCampaign,
} from '../../.tmp/unit/goal-campaign.js';

const sha = b => createHash('sha256').update(b).digest('hex');
const profiles = [
  { id: 'opus-high', provider: 'anthropic', model: 'claude-opus-5-5', effort: 'high' },
  { id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' },
];

function makePlan() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'iu-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'iu-t', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: 2,
    seed: 7, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'opus-high': 128000, 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `iu-t-s${String(s.index).padStart(3, '0')}`;
    const files = {};
    for (const [k, ext] of [['goalDefinition', '.json'], ['nativePlan', '.PLAN.json'], ['oracleTest', '.test.py']]) {
      const path = `shards/${name}${ext}`, bytes = `${k}:${s.index}`;
      writeFileSync(join(dir, path), bytes); files[k] = { path, sha256: sha(bytes) };
    }
    return { index: s.index, repetition: s.repetition, profile: profiles.find(p => p.id === s.profileId), seed: s.seed, approvalId: s.approvalId,
      paidFrames: s.plannedPaidRequests, planSha256: sha(`plan${s.index}`), taskId: s.taskId, structure: s.structure,
      runBudget: { ceiling: 80, paid: s.plannedPaidRequests, orchestrationReserve: 16 }, ...files };
  });
  const plan = { schema: 'science-shard-plan-v1', table: { ...table, shards: undefined }, tableSha256: table.tableSha256, tableShards: table.shards,
    parameters: { perRunRequestCeiling: 80 }, shards };
  writeFileSync(join(dir, 'SHARD-PLAN.json'), JSON.stringify(plan));
  writeFileSync(join(dir, 'COST-ESTIMATE.json'), JSON.stringify({ schema: 'science-cost-estimate-v1', runs: 4,
    paid: { byModel: { 'claude-opus-5-5': { paidFrames: 2, consentBoundUsd: 10 }, 'claude-sonnet-5-5': { paidFrames: 2, consentBoundUsd: 2 } } },
    orchestration: { worstUsd: 8 }, total: { expectedUsd: 3.5, realisticWorstUsd: 20 }, time: { expectedSerialHours: 1, worstSerialHours: 4 } }));
  return { dir, path: join(dir, 'SHARD-PLAN.json') };
}
const terms = { stopLineMicros: 1_000_000_000, perRunCeiling: 80, pin: 'anthropic-auth@1.2.3 (id-abc)', launchFactsSha256: 'a'.repeat(64) };
const cwd = () => realpathSync(mkdtempSync(join(tmpdir(), 'iu-cwd-')));

/** Runtime adapter double: every run is a normal Goal run that settles with the given outcome. */
function port(outcomes, live) {
  const calls = { start: [], observe: [], resume: [] };
  return { calls, currentBindingSha256: async () => live(),
    start: async (shard, authority) => { calls.start.push({ index: shard.index, authority }); return `wf-${shard.index}`; },
    wait: async id => outcomes(Number(id.slice(3))),
    observe: async id => { calls.observe.push(id); return null; },
    resumeInPlace: async id => { calls.resume.push(id); return false; } };
}
const ok = (cost = 1_000_000) => ({ status: 'achieved', requests: 6, settledCostMicros: cost });

test('IU: plan read seals table sha + ordered shard list digest; binding covers stop line, ceiling, pin and launch facts', async () => {
  const { path } = makePlan();
  const plan = await readGoalCampaignPlan(path);
  assert.equal(plan.runs, 4); assert.equal(plan.paidRequests, 4); assert.match(plan.shardListSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(plan.shards.map(s => s.index), [1, 2, 3, 4]);
  const a = goalCampaignBinding(plan, terms);
  assert.equal(a.binding.tableSha256, plan.tableSha256);
  assert.equal(a.binding.shardListSha256, plan.shardListSha256);
  assert.throws(() => goalCampaignBinding(plan, { ...terms, perRunCeiling: 79 }), /ceiling/); // never differs from the sealed plan
  for (const change of [{ stopLineMicros: 999_000_000 }, { pin: 'x@1 (y)' }, { launchFactsSha256: 'b'.repeat(64) }])
    assert.notEqual(goalCampaignBinding(plan, { ...terms, ...change }).bindingSha256, a.bindingSha256, JSON.stringify(change));
  // Max overshoot = most expensive single run worst case: opus 1 frame x $10/2 + orchestration $8/4 = $7.
  assert.equal(plan.cost.maxRunWorstMicros, 7_000_000);
});

test('IU: consent screen is plain and shows runs, ceiling, stop line with max overshoot, stop rules and no partial claims', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const text = formatGoalCampaignConsent(plan, terms, 100);
  for (const want of ['Run this campaign?', '4 Goal runs', '2 models', 'up to 80 requests', '4 paid requests', GOAL_CAMPAIGN_STOP_LINE_TITLE,
    '$1000.00', '$7.00', '$1007.00', 'UNKNOWN', 'no retry', 'No conclusion', 'pause', 'cancel', 'anthropic-auth@1.2.3', 'Run / Change / Cancel'])
    assert.ok(text.includes(want), `missing ${want}\n${text}`);
  assert.ok(text.split('\n').every(line => line.length <= 100), text);
});

test('IU: any drift (definition bytes, table sha, order) refuses the plan read', async () => {
  const p = makePlan();
  writeFileSync(join(p.dir, 'shards/iu-t-s002.json'), 'changed');
  await assert.rejects(readGoalCampaignPlan(p.path), /shard 2 .*sha256/);
  const q = makePlan(); const raw = JSON.parse(readFileSync(q.path, 'utf8'));
  [raw.shards[0], raw.shards[1]] = [raw.shards[1], raw.shards[0]];
  writeFileSync(q.path, JSON.stringify(raw)); await assert.rejects(readGoalCampaignPlan(q.path), /order|index/);
  const r = makePlan(); const raw2 = JSON.parse(readFileSync(r.path, 'utf8')); raw2.table.seed = 8;
  writeFileSync(r.path, JSON.stringify(raw2)); await assert.rejects(readGoalCampaignPlan(r.path), /table/);
});

test('IU: runs sequentially without asking again; drift before a run refuses it and stops the campaign', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const { bindingSha256 } = goalCampaignBinding(plan, terms);
  const store = await createGoalCampaign(cwd(), plan, terms, 1000);
  let live = bindingSha256;
  const p = port(() => ok(), () => live);
  assert.equal((await stepGoalCampaign(store, p, () => 2000)).kind, 'ran');
  assert.equal((await stepGoalCampaign(store, p, () => 3000)).kind, 'ran');
  assert.deepEqual(p.calls.start.map(c => c.index), [1, 2]);
  assert.equal(p.calls.start[0].authority.bindingSha256, bindingSha256);
  live = 'f'.repeat(64);
  const d = await stepGoalCampaign(store, p, () => 4000);
  assert.deepEqual([d.kind, d.reason], ['stopped', 'drift']);
  const ledger = await store.readLedger();
  assert.equal(ledger.runs[2].status, 'refused-drift'); assert.equal(ledger.state, 'stopped');
  assert.equal(p.calls.start.length, 2, 'no run started after drift');
  live = bindingSha256; assert.equal((await stepGoalCampaign(store, p, () => 5000)).kind, 'stopped');
  assert.equal(p.calls.start.length, 2);
});

test('IU: stop line is checked before the next run (in-flight run finishes)', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const t = { ...terms, stopLineMicros: 2_500_000 };
  const store = await createGoalCampaign(cwd(), plan, t, 1);
  const { bindingSha256 } = goalCampaignBinding(plan, t);
  const p = port(() => ok(1_500_000), () => bindingSha256);
  assert.equal((await stepGoalCampaign(store, p)).kind, 'ran');
  assert.equal((await stepGoalCampaign(store, p)).kind, 'ran'); // 1.5 < 2.5: starts; finishes at 3.0
  const d = await stepGoalCampaign(store, p);
  assert.deepEqual([d.kind, d.reason], ['stopped', 'stop-line']);
  assert.equal(p.calls.start.length, 2);
  assert.match(formatGoalCampaignStatus(await store.readLedger(), 10), /2\/4 runs.*\$3\.00 of stop line \$2\.50/s);
});

test('IU: UNKNOWN or unknown cost stops the campaign, no retry; format failure continues', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const store = await createGoalCampaign(cwd(), plan, terms, 1);
  const { bindingSha256 } = goalCampaignBinding(plan, terms);
  const p = port(i => i === 1 ? { status: 'format-failure', requests: 3, settledCostMicros: 10 }
    : i === 2 ? { status: 'achieved', requests: 3, settledCostMicros: null } : ok(), () => bindingSha256);
  assert.equal((await stepGoalCampaign(store, p)).kind, 'ran');
  const d = await stepGoalCampaign(store, p);
  assert.deepEqual([d.kind, d.reason], ['stopped', 'unknown']);
  assert.equal((await store.readLedger()).runs[1].status, 'unknown');
  assert.equal((await stepGoalCampaign(store, p)).kind, 'stopped');
  assert.deepEqual(p.calls.start.map(c => c.index), [1, 2]);
});

test('IU: ledger survives restart; an unobservable in-flight run becomes UNKNOWN and is not retried', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const dir = cwd();
  const store = await createGoalCampaign(dir, plan, terms, 1);
  const { bindingSha256 } = goalCampaignBinding(plan, terms);
  const hang = port(() => new Promise(() => {}), () => bindingSha256);
  void stepGoalCampaign(store, hang); // Pi "dies" while run 1 is in flight.
  // IZ: a start now also writes the table claim and journal entries (fsync); wait for the in-flight state, not a fixed 50 ms.
  for (let i = 0; i < 200 && JSON.parse(readFileSync(join(store.dir, 'ledger.json'), 'utf8')).runs[0].status !== 'running'; i++)
    await new Promise(r => setTimeout(r, 25));
  const reopened = await openGoalCampaign(dir, store.campaignId);
  assert.equal((await reopened.readLedger()).runs[0].status, 'running');
  assert.equal(reopened.consent.bindingSha256, bindingSha256);
  const p = port(() => ok(), () => bindingSha256);
  const d = await stepGoalCampaign(reopened, p);
  assert.deepEqual([d.kind, d.reason], ['stopped', 'unknown']);
  assert.deepEqual(p.calls.observe, ['wf-1']); assert.equal(p.calls.start.length, 0);
  await assert.rejects(createGoalCampaign(dir, plan, terms, 2), /already/);
});

test('IU: pause stops before the next run; resume continues under the same consent only if nothing drifted; cancel stops', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const store = await createGoalCampaign(cwd(), plan, terms, 1);
  const { bindingSha256 } = goalCampaignBinding(plan, terms);
  let live = bindingSha256;
  const p = port(() => ok(), () => live);
  assert.equal((await stepGoalCampaign(store, p)).kind, 'ran');
  await store.requestControl('pause');
  assert.equal((await stepGoalCampaign(store, p)).kind, 'paused');
  assert.equal(p.calls.start.length, 1);
  assert.match(formatGoalCampaignStatus(await store.readLedger(), 5), /paused/);
  live = 'e'.repeat(64);
  await store.requestControl('resume');
  const blocked = await stepGoalCampaign(store, p);
  assert.deepEqual([blocked.kind, blocked.reason], ['needs-consent', 'drift']);
  assert.equal(p.calls.start.length, 1);
  live = bindingSha256;
  assert.equal((await stepGoalCampaign(store, p)).kind, 'ran');
  assert.deepEqual(p.calls.start.map(c => c.index), [1, 2]);
  await store.requestControl('cancel');
  const c = await stepGoalCampaign(store, p);
  assert.deepEqual([c.kind, c.reason], ['stopped', 'cancelled']);
  assert.equal(p.calls.start.length, 2);
});

test('IU: a run paused mid-way resumes in place or stays interrupted (never re-run); decide is pure', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const store = await createGoalCampaign(cwd(), plan, terms, 1);
  const { bindingSha256 } = goalCampaignBinding(plan, terms);
  const p = port(() => ({ status: 'interrupted', requests: 2, settledCostMicros: 5 }), () => bindingSha256);
  assert.equal((await stepGoalCampaign(store, p)).kind, 'paused');
  await store.requestControl('resume');
  const d = await stepGoalCampaign(store, p);
  assert.deepEqual(p.calls.resume, ['wf-1']);
  assert.deepEqual([d.kind, d.reason], ['stopped', 'interrupted']);
  assert.equal(p.calls.start.length, 1);
  const ledger = await store.readLedger();
  assert.deepEqual(decideGoalCampaignStep(ledger, bindingSha256, { pause: false, cancel: false }).kind, 'stopped');
});

test('IU: /workflow goal status lines show campaign progress; a damaged ledger is reported, not repaired', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const dir = cwd();
  assert.deepEqual(await readGoalCampaignStatusLines(dir), []);
  const store = await createGoalCampaign(dir, plan, terms, 1);
  const { bindingSha256 } = goalCampaignBinding(plan, terms);
  await stepGoalCampaign(store, port(() => ok(2_000_000), () => bindingSha256), () => 3_600_001);
  const [line] = await readGoalCampaignStatusLines(dir);
  assert.match(line, /running\. 1\/4 runs · \$2\.00 of stop line \$1000\.00 · no run going · about \d+ h left/);
  writeFileSync(join(store.dir, 'ledger.json'), '{"schema":"x"}');
  assert.match((await readGoalCampaignStatusLines(dir))[0], /could not be verified/);
});

test('IU: after drift a NEW consent continues the same ledger from the next unstarted run (same table only)', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const dir = cwd();
  const store = await createGoalCampaign(dir, plan, terms, 1);
  const { bindingSha256 } = goalCampaignBinding(plan, terms);
  let live = bindingSha256;
  const p = port(() => ok(1_000_000), () => live);
  await stepGoalCampaign(store, p);
  live = 'd'.repeat(64);
  assert.equal((await stepGoalCampaign(store, p)).reason, 'drift');
  const t2 = { ...terms, pin: 'anthropic-auth@1.2.4 (id-def)' };
  const next = await createGoalCampaign(dir, plan, t2, 2, store);
  assert.equal(next.consent.continues, store.campaignId);
  const l = await next.readLedger();
  assert.deepEqual(l.runs.map(r => r.status), ['achieved', 'pending', 'pending', 'pending']);
  assert.equal(l.settledCostMicros, 1_000_000);
  const q = port(() => ok(), () => goalCampaignBinding(plan, t2).bindingSha256);
  assert.equal((await stepGoalCampaign(next, q)).kind, 'ran');
  assert.deepEqual(q.calls.start.map(c => c.index), [2]);
  // A campaign stopped by UNKNOWN never continues.
  const d2 = cwd(); const s2 = await createGoalCampaign(d2, plan, terms, 1);
  await stepGoalCampaign(s2, port(() => ({ status: 'unknown', requests: null, settledCostMicros: null }), () => bindingSha256));
  await assert.rejects(createGoalCampaign(d2, plan, t2, 2, s2), /only a campaign held/);
});
