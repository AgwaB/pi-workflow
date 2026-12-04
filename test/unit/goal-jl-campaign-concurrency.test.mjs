// JL (owner decision: run the science campaign in PARALLEL, concurrency 3 sealed in the plan and the consent). The runner keeps
// at most N Goal runs in flight in the sealed order (next unstarted shard when a slot frees); the stop line is checked before
// EVERY start against settled cost + one run's worst-case bound per run in flight; an UNKNOWN in any run starts nothing new and
// lets the runs in flight finish; pause = no new start, runs in flight finish; cancel = stop; restart recovery observes every
// run that was in flight. Fake models only (no network). JL_CAMPAIGN_MODULE may point at an older build (failing-first).
import baseTest from 'node:test';
// JP (parent decision): in-process campaign concurrency above 1 is disabled (readGoalCampaignPlan refuses it; process-level
// workers with --worker k/n replace it, goal-jp-campaign-workers.test.mjs). These JL tests stay as a record, skipped.
const test = (name, fn) => baseTest(name, { skip: 'JP: in-process campaign concurrency > 1 disabled' }, fn);
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'jl-agent-')));
globalThis.fetch = async () => { throw new Error('JL test: network refused'); };

const c = await import(process.env.JL_CAMPAIGN_MODULE || '../../.tmp/unit/goal-campaign.js');
const sha = b => createHash('sha256').update(b).digest('hex');
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
const definitionFor = index => ({ schemaVersion: 1, name: `jl-shard-${index}`,
  executionProfiles: { sci: Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'sci', goal: { objective: `Shard ${index}.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });
function makePlan(runs, withCost = true, concurrency = 3) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jl-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'jl-t', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 7, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `jl-s${s.index}`, files = {};
    for (const [k, ext, bytes] of [['goalDefinition', '.json', JSON.stringify(definitionFor(s.index))], ['nativePlan', '.PLAN.json', `plan${s.index}`],
      ['oracleTest', '.test.py', `oracle${s.index}`]]) {
      const path = `shards/${name}${ext}`; writeFileSync(join(dir, path), bytes); files[k] = { path, sha256: sha(bytes) };
    }
    return { index: s.index, repetition: s.repetition, profile: profiles[0], seed: s.seed, approvalId: s.approvalId,
      paidFrames: s.plannedPaidRequests, planSha256: sha(`plan${s.index}`), taskId: s.taskId, structure: s.structure, ...files };
  });
  writeFileSync(join(dir, 'SHARD-PLAN.json'), JSON.stringify({ schema: 'science-shard-plan-v1', table: { ...table, shards: undefined },
    tableSha256: table.tableSha256, tableShards: table.shards, parameters: { perRunRequestCeiling: 80, ...(concurrency !== undefined && concurrency !== null ? { campaignConcurrency: concurrency } : {}) }, shards }));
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
async function setup(runs, { rule = true, withCost = true, concurrency = 3, stopLineMicros } = {}) {
  const made = makePlan(runs, withCost, concurrency), plan = await c.readGoalCampaignPlan(made.path);
  const infraRestart = rule && c.goalCampaignInfraRestartRule ? c.goalCampaignInfraRestartRule(plan) : null;
  const terms = { ...baseTerms, ...(stopLineMicros ? { stopLineMicros } : {}), ...(infraRestart ? { infraRestart } : {}) };
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'jl-cwd-')));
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


const { GoalCampaignDetachedError } = c;
const tick = () => new Promise(r => setImmediate(r));
async function until(cond, what, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await tick(); }
}
/** Fake runtime port with held waits: every start goes through the real one-use campaign confirm; finish(id, outcome) ends a run. */
function heldPort(store, plan, live, observed = new Map()) {
  const waits = new Map(), started = [], live_ = { now: 0, max: 0 };
  const p = { started, waits, observed, live: live_,
    currentBindingSha256: live,
    async start(shard, authority) {
      if (p.startHook) await p.startHook(shard);
      const d = parseGoalWorkflowSpec(definitionFor(shard.index));
      if (!await c.goalCampaignRunConfirm(store, shard, plan.tableId, live)(envelope(d, goalInvocationRequest(d, c.goalCampaignShardRequest(plan.tableId, shard)))))
        throw new Error('consent not given');
      if (!await c.goalCampaignRunConsented(store, shard)) throw new Error('not consented');
      const id = `wf-${shard.index}-${authority.attempt ?? 0}`;
      let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; });
      promise.catch(() => undefined); // a detach before the runner waits is not an unhandled rejection
      waits.set(id, { resolve, reject, promise }); started.push(shard.index);
      live_.now++; live_.max = Math.max(live_.max, live_.now);
      return id;
    },
    async wait(id) { try { return await waits.get(id).promise; } finally { live_.now--; } },
    observe: async id => observed.get(id) ?? null,
    resumeInPlace: async () => false,
    finish(id, outcome = OK) { waits.get(id).resolve(outcome); },
    detach(id) { waits.get(id).reject(new GoalCampaignDetachedError()); },
  };
  return p;
}
const runningCount = store => ledgerOf(store).runs.filter(r => r.status === 'running').length;
const ledgerOf = store => JSON.parse(readFileSync(join(store.dir, 'ledger.json'), 'utf8'));
const statuses = store => ledgerOf(store).runs.map(r => r.status).join(',');

test('JL-1: concurrency 3 is sealed in the plan and the binding, shown on the consent with the N-run overshoot; drift and limits refused', async () => {
  const { plan, terms } = await setup(4);
  assert.equal(plan.concurrency, 3, 'plan concurrency not read');
  const { binding } = c.goalCampaignBinding(plan, terms);
  assert.equal(binding.concurrency, 3);
  const bound = Math.ceil(plan.cost.maxRunWorstMicros / 10_000) * 10_000;
  assert.equal(binding.inFlightBoundMicros, bound);
  const text = c.formatGoalCampaignConsent(plan, terms, 400);
  assert.match(text, /up to 3 runs at once; timings are measured under concurrency 3/);
  assert.match(text, /3 runs going at once, 3 × about/);
  assert.match(text, /for each run still going is checked/);
  assert.match(text, /pause: no next run starts; runs already going finish/);
  assert.doesNotMatch(text, /one after another/);
  assert.match(text, /the concurrency \(up to 3 runs at once\)/);
  assert.doesNotMatch(text, /about about/);
  // One at a time (no parameter): the binding and the consent are exactly the older ones.
  const one = await c.readGoalCampaignPlan(makePlan(4, true, null).path);
  assert.equal(c.goalCampaignBinding(one, terms).binding.concurrency, undefined);
  assert.match(c.formatGoalCampaignConsent(one, terms, 400), /one after another/);
  // A concurrency that cannot be bounded (no cost estimate) or is out of range is refused.
  const bare = await c.readGoalCampaignPlan(makePlan(4, false, 3).path);
  assert.throws(() => c.goalCampaignBinding(bare, baseTerms), /needs a cost estimate/);
  await assert.rejects(c.readGoalCampaignPlan(makePlan(2, true, 9).path), /concurrency must be 1\.\.8/);
  await assert.rejects(c.readGoalCampaignPlan(makePlan(2, true, 0).path), /concurrency must be 1\.\.8/);
  // Changing the sealed concurrency in the plan file changes the live binding (drift).
  const made = makePlan(2, true, 3), p3 = await c.readGoalCampaignPlan(made.path);
  const before = c.goalCampaignBinding(p3, baseTerms).bindingSha256;
  const raw = JSON.parse(readFileSync(made.path, 'utf8')); raw.parameters.campaignConcurrency = 2; writeFileSync(made.path, JSON.stringify(raw));
  assert.notEqual(await c.goalCampaignBindingNow(made.path, baseTerms), before);
});

test('JL-2: three runs in flight at once, slots refilled in sealed order (next unstarted shard when a slot frees), all complete', async () => {
  const { plan, store, live } = await setup(6);
  const p = heldPort(store, plan, live), steps = [];
  const done = c.runGoalCampaign(store, p, Date.now, s => steps.push(s));
  await until(() => p.started.length === 3 && runningCount(store) === 3, '3 runs started together');
  assert.deepEqual(p.started, [1, 2, 3]);
  assert.equal(statuses(store), 'running,running,running,pending,pending,pending');
  assert.match(c.formatGoalCampaignStatus(ledgerOf(store)), /run 1 running \(wf-1-0\), run 2 running \(wf-2-0\), run 3 running \(wf-3-0\) \(3 going at once\)/);
  p.finish('wf-2-0');
  await until(() => p.started.length === 4, 'slot refilled'); assert.equal(p.started[3], 4);
  p.finish('wf-1-0');
  await until(() => p.started.length === 5, 'slot refilled 2'); assert.equal(p.started[4], 5);
  p.finish('wf-4-0'); await until(() => p.started.length === 6, 'slot refilled 3'); assert.equal(p.started[5], 6);
  for (const id of ['wf-3-0', 'wf-5-0', 'wf-6-0']) p.finish(id);
  const last = await done;
  assert.deepEqual(last, { kind: 'complete' });
  assert.equal(p.live.max, 3, 'never more than 3 in flight');
  const ledger = ledgerOf(store);
  assert.equal(ledger.state, 'complete'); assert.equal(ledger.settledCostMicros, 600); assert.equal(ledger.concurrency, 3);
  assert.deepEqual(steps.filter(s => s.kind === 'ran').map(s => s.index), [2, 1, 4, 3, 5, 6]);
});

test('JL-3: the stop line is checked before EVERY start with settled cost + worst-case bound of every run in flight', async () => {
  const made = await setup(4, { stopLineMicros: 1 });
  const bound = Math.ceil(made.plan.cost.maxRunWorstMicros / 10_000) * 10_000;
  // Stop line = 2 bounds: run 1 (0 >= 2b? no), run 2 (b >= 2b? no), run 3 (2b >= 2b) waits although a slot is free.
  const { plan, store, live } = await setup(4, { stopLineMicros: 2 * bound });
  const p = heldPort(store, plan, live);
  const done = c.runGoalCampaign(store, p);
  await until(() => p.started.length === 2, '2 started');
  for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual(p.started, [1, 2], 'a third run started although settled + 2 in-flight bounds reached the stop line');
  p.finish('wf-1-0', { status: 'achieved', requests: 5, settledCostMicros: 100 });
  await until(() => p.started.length === 3, 'run 3 after run 1 settled (100 + 1 bound < 2 bounds)');
  // Run 2 settles expensive: 100 + 2b + 1 in flight bound >= stop line: no run 4; once nothing is in flight: stop-line.
  p.finish('wf-2-0', { status: 'achieved', requests: 5, settledCostMicros: 2 * bound });
  for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual(p.started, [1, 2, 3]);
  p.finish('wf-3-0');
  assert.deepEqual(await done, { kind: 'stopped', reason: 'stop-line' });
  assert.equal(statuses(store), 'achieved,achieved,achieved,pending');
  assert.equal(p.live.max, 2);
  void made;
});

test('JL-4: an UNKNOWN in any run starts nothing new; the runs in flight finish and settle; then the campaign stops UNKNOWN', async () => {
  const { plan, store, live } = await setup(6);
  const p = heldPort(store, plan, live);
  const done = c.runGoalCampaign(store, p);
  await until(() => p.started.length === 3, '3 started');
  p.finish('wf-1-0', PAID_UNKNOWN);
  for (let i = 0; i < 30; i++) await tick();
  assert.deepEqual(p.started, [1, 2, 3], 'a new run started after an UNKNOWN');
  assert.equal(ledgerOf(store).state, 'running');
  p.finish('wf-2-0'); p.finish('wf-3-0', { status: 'not-achieved', requests: 9, settledCostMicros: 50 });
  assert.deepEqual(await done, { kind: 'stopped', reason: 'unknown' });
  assert.equal(statuses(store), 'unknown,achieved,not-achieved,pending,pending,pending');
  assert.equal(ledgerOf(store).settledCostMicros, 150);
  // Drift while runs are in flight: no new start either, the drained campaign stops as drift (the next run refused).
  const d = await setup(5); let drift = false;
  const q = heldPort(d.store, d.plan, async () => (drift ? 'f'.repeat(64) : await d.live()));
  q.currentBindingSha256 = async () => (drift ? 'f'.repeat(64) : await d.live());
  const run2 = c.runGoalCampaign(d.store, q);
  await until(() => q.started.length === 3, '3 started (drift case)');
  drift = true; q.finish('wf-1-0');
  for (let i = 0; i < 30; i++) await tick();
  assert.deepEqual(q.started, [1, 2, 3]);
  q.finish('wf-2-0'); q.finish('wf-3-0');
  assert.deepEqual(await run2, { kind: 'stopped', reason: 'drift' });
  assert.equal(statuses(d.store), 'achieved,achieved,achieved,refused-drift,pending');
});

test('JL-5: pause = no new start, runs in flight finish, then paused (resume completes); cancel = stopped cancelled, nothing new', async () => {
  const { plan, store, live } = await setup(5);
  const p = heldPort(store, plan, live);
  const done = c.runGoalCampaign(store, p);
  await until(() => p.started.length === 3, '3 started');
  await store.requestControl('pause');
  p.finish('wf-1-0');
  for (let i = 0; i < 30; i++) await tick();
  assert.deepEqual(p.started, [1, 2, 3], 'pause did not hold new starts');
  p.finish('wf-2-0'); p.finish('wf-3-0');
  assert.deepEqual(await done, { kind: 'paused' });
  assert.equal(ledgerOf(store).state, 'paused'); assert.equal(statuses(store), 'achieved,achieved,achieved,pending,pending');
  await store.requestControl('resume');
  const again = c.runGoalCampaign(store, p);
  await until(() => p.started.length === 5, 'resumed runs 4 and 5 together');
  p.finish('wf-4-0'); p.finish('wf-5-0');
  assert.deepEqual(await again, { kind: 'complete' });
  // cancel
  const k = await setup(5);
  const q = heldPort(k.store, k.plan, k.live);
  const run2 = c.runGoalCampaign(k.store, q);
  await until(() => q.started.length === 3, '3 started (cancel case)');
  await k.store.requestControl('cancel');
  // The extension cancels every run in flight; each ends with its own honest status.
  q.finish('wf-1-0', PAID_UNKNOWN); q.finish('wf-2-0', { status: 'not-achieved', requests: 3, settledCostMicros: 30 }); q.finish('wf-3-0', PAID_UNKNOWN);
  assert.deepEqual(await run2, { kind: 'stopped', reason: 'cancelled' });
  assert.deepEqual(q.started, [1, 2, 3]);
  assert.equal(statuses(k.store), 'unknown,not-achieved,unknown,pending,pending');
});

test('JL-6: restart recovery with 2 runs in flight: detach holds the campaign paused; the reopened campaign observes both, then goes on', async () => {
  const { plan, cwd, store, live, terms } = await setup(5);
  const p = heldPort(store, plan, live);
  let aborted = false;
  p.startHook = async shard => { if (shard.index === 3) { aborted = true; throw new GoalCampaignDetachedError(); } };
  const done = c.runGoalCampaign(store, p);
  await until(() => aborted, 'run 3 start hit the ended session');
  p.detach('wf-1-0'); p.detach('wf-2-0');
  assert.deepEqual(await done, { kind: 'paused' });
  assert.deepEqual(p.started, [1, 2]);
  const held = ledgerOf(store);
  assert.equal(held.state, 'paused'); assert.equal(statuses(store), 'running,running,pending,pending,pending');
  const j = journal(cwd, plan);
  assert.deepEqual(j.claims, ['1.claim.json', '2.claim.json'], 'the released run 3 keeps no claim');
  assert.deepEqual(j.entries.filter(e => e.index === 3).map(e => e.type), ['claim', 'release']);
  // Pi restarts: a NEW store object (records on disk only). Run 1 finished while Pi was away; run 2 was interrupted and resumes in place.
  const reopened = await c.openGoalCampaign(cwd, store.campaignId);
  const observed = new Map([['wf-1-0', OK], ['wf-2-0', { status: 'interrupted', requests: 2, settledCostMicros: 20 }]]);
  const q = heldPort(reopened, plan, live, observed);
  const resumedIds = [];
  q.resumeInPlace = async id => { resumedIds.push(id); let resolve; const promise = new Promise(a => { resolve = a; }); q.waits.set(id, { resolve, promise }); q.live.now++; return true; };
  const text = []; 
  assert.equal(await c.confirmGoalCampaignResume(reopened, q, async t => { text.push(t); return true; }), 'resumed');
  assert.match(text[0], /Runs 1, 2 were going when Pi stopped/);
  assert.match(text[0], /Up to 3 runs at once/);
  await reopened.requestControl('resume');
  const again = c.runGoalCampaign(reopened, q);
  await until(() => q.started.length === 2 && runningCount(reopened) === 3, 'runs 3 and 4 start next to the resumed run 2');
  assert.deepEqual(resumedIds, ['wf-2-0']);
  assert.deepEqual(q.started, [3, 4]);
  assert.equal(statuses(reopened), 'achieved,running,running,running,pending');
  q.finish('wf-2-0'); await until(() => q.started.length === 3, 'run 5');
  q.finish('wf-3-0'); q.finish('wf-4-0'); q.finish('wf-5-0');
  assert.deepEqual(await again, { kind: 'complete' });
  // An unreadable run in flight after restart is UNKNOWN: nothing new starts, the campaign stops (never re-run).
  const u = await setup(4);
  const pu = heldPort(u.store, u.plan, u.live);
  pu.startHook = async shard => { if (shard.index === 3) throw new GoalCampaignDetachedError(); };
  const du = c.runGoalCampaign(u.store, pu);
  await until(() => pu.started.length === 2 && ledgerOf(u.store).runs[2].status === 'pending' && pu.waits.size === 2, 'two in flight');
  for (let i = 0; i < 10; i++) await tick();
  pu.detach('wf-1-0'); pu.detach('wf-2-0'); await du;
  const ru = await c.openGoalCampaign(u.cwd, u.store.campaignId);
  const qu = heldPort(ru, u.plan, u.live, new Map([['wf-1-0', OK]]));
  assert.equal(await c.confirmGoalCampaignResume(ru, qu, async () => true), 'resumed');
  await ru.requestControl('resume');
  assert.deepEqual(await c.runGoalCampaign(ru, qu), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(qu.started, []);
  assert.equal(statuses(ru), 'achieved,unknown,pending,pending');
  void terms;
});

test('JL-7: ledger consistency under concurrency: one claim per run, journal ⊆ ledger, re-derived ledger verifies; the confirm caps N', async () => {
  const { plan, cwd, store, live } = await setup(6);
  const p = heldPort(store, plan, live);
  const done = c.runGoalCampaign(store, p);
  await until(() => p.started.length === 3, '3 started');
  p.finish('wf-1-0', ORCH); // orchestration-only failure: sealed infra restart of shard 1 (claimed again as its own attempt)
  await until(() => p.waits.has('wf-1-1'), 'shard 1 restarted first (sealed order)');
  assert.deepEqual(p.started, [1, 2, 3, 1]);
  for (const id of ['wf-2-0', 'wf-3-0']) p.finish(id);
  await until(() => p.started.length === 6, 'runs 4 and 5 started');
  for (const id of ['wf-1-1', 'wf-4-0', 'wf-5-0']) p.finish(id);
  await until(() => p.started.length === 7, 'run 6'); p.finish('wf-6-0');
  assert.deepEqual(await done, { kind: 'complete' });
  const j = journal(cwd, plan);
  assert.deepEqual(j.claims, ['1.claim.json', '1.restart-1.claim.json', '2.claim.json', '3.claim.json', '4.claim.json', '5.claim.json', '6.claim.json']);
  assert.deepEqual(j.entries.map(e => e.seq), j.entries.map((_e, i) => i), 'journal sequence contiguous');
  const ledger = ledgerOf(store);
  assert.equal(ledger.settledCostMicros, 600 + ledger.runs[0].restarts[0].chargedMicros);
  const reopened = await c.openGoalCampaign(cwd, store.campaignId);
  const observed = new Map([...['wf-1-1', 'wf-2-0', 'wf-3-0', 'wf-4-0', 'wf-5-0', 'wf-6-0'].map(id => [id, OK]), ['wf-1-0', ORCH]]);
  const v = await c.verifyGoalCampaignLedger(reopened, { observe: async id => observed.get(id) ?? null });
  assert.equal(v.kind, 'verified');
  // The one-use confirm refuses a run beyond the consented N (three others already going).
  const k = await setup(5);
  const raw = ledgerOf(k.store);
  for (const i of [0, 1, 2]) { raw.runs[i].status = 'running'; raw.runs[i].goalRunId = `x${i}`; }
  raw.runs[3].status = 'starting';
  await k.store.writeLedger(raw);
  const d = parseGoalWorkflowSpec(definitionFor(4)), shard = k.store.shards[3];
  assert.equal(await c.goalCampaignRunConfirm(k.store, shard, k.plan.tableId, k.live)(envelope(d, goalInvocationRequest(d, c.goalCampaignShardRequest(k.plan.tableId, shard)))), false);
  raw.runs[2].status = 'achieved'; await k.store.writeLedger(raw);
  assert.equal(await c.goalCampaignRunConfirm(k.store, shard, k.plan.tableId, k.live)(envelope(d, goalInvocationRequest(d, c.goalCampaignShardRequest(k.plan.tableId, shard)))), true);
});
