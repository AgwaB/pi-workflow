// IZ (parallel-iy-review N1-N7): single active campaign lineage, one start per shard per TABLE, and a chain-hashed per-table
// journal that a reopened ledger must contain (ledger \u2287 journal); a restart + ledger/runs deletion fails closed and any
// new consent on the table shows the cost earlier campaigns already settled. Reviewer repros: R/parallel-iy-review/repro-iy.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'iz-agent-')));

const c = await import(process.env.IZ_CAMPAIGN_MODULE || '../../.tmp/unit/goal-campaign.js');
const sha = b => createHash('sha256').update(b).digest('hex');
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
const definitionFor = index => ({ schemaVersion: 1, name: `iz-shard-${index}`,
  executionProfiles: { sci: Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'sci', goal: { objective: `Shard ${index}.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });
function makePlan(runs = 3) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'iz-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'iz-t', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 5, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `iz-s${s.index}`, files = {};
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
const terms = { stopLineMicros: 10_000_000, perRunCeiling: 80, pin: 'anthropic/claude-sonnet-5-5', launchFactsSha256: 'c'.repeat(64) };
const cwd = () => realpathSync(mkdtempSync(join(tmpdir(), 'iz-cwd-')));
function envelope(definition, request) {
  const mapping = definition.executionProfiles[definition.defaultExecutionProfile], roles = new Map();
  for (const slot of collectWorkflowProfileStageSlots(definition)) roles.set(slot.profileRole, { role: slot.profileRole, ...mapping[slot.id], origin: { model: 'fixed', thinking: 'fixed' } });
  return { executionFoundation: 'workflow-engine', request, definition,
    profile: { schemaVersion: 1, name: 'sci', source: 'builtin', templateFingerprint: workflowDefinitionFingerprint(definition), environmentDigest: 'e'.repeat(64), roles: [...roles.values()] },
    profileProposal: { schemaVersion: 1, captureRevision: 1, previousCaptureHash: null, rootProfileHash: 'f'.repeat(64), initialBase: { model: terms.pin }, exceptions: [] },
    workflows: [], remainingDepth: 3, exclusions: ['deployment'], generationLimit: 3 };
}
async function setup(runs = 3) {
  const made = makePlan(runs), plan = await c.readGoalCampaignPlan(made.path), dir = cwd();
  const store = await c.createGoalCampaign(dir, plan, terms, 1);
  const live = () => c.goalCampaignBindingNow(plan.planPath, terms);
  const preview = i => envelope(parseGoalWorkflowSpec(definitionFor(i)), goalInvocationRequest(parseGoalWorkflowSpec(definitionFor(i)), c.goalCampaignShardRequest(plan.tableId, plan.shards[i - 1])));
  return { made, plan, dir, store, live, preview };
}
const starting = async (store, i = 1) => { const l = await store.readLedger(); l.runs[i - 1].status = 'starting'; await store.writeLedger(l); };
const runtimePort = (store, plan, live, outcome, extra = {}) => ({ currentBindingSha256: live,
  async start(shard) { if (!await c.goalCampaignRunConfirm(store, shard, plan.tableId, live)(envelope(parseGoalWorkflowSpec(definitionFor(shard.index)),
    goalInvocationRequest(parseGoalWorkflowSpec(definitionFor(shard.index)), c.goalCampaignShardRequest(plan.tableId, shard))))) throw new Error('consent not given'); return `wf-${shard.index}`; },
  wait: async id => outcome(Number(id.slice(3))), observe: async () => null, resumeInPlace: async () => false, ...extra });


const termsB = { ...terms, pin: 'anthropic/claude-sonnet-5-6' };
const bindingOf = (plan, t) => c.goalCampaignBinding(plan, t).bindingSha256;
/** Reviewer-style port: start records what it would pay; settles achieved at $5. */
const payPort = (live, starts, extra = {}) => ({ currentBindingSha256: async () => live,
  start: async (s, a) => { starts.push(`${a.campaignId.slice(-12)}#${s.index}`); return `run-${a.campaignId.slice(-6)}-${s.index}`; },
  wait: async () => ({ status: 'achieved', requests: 10, settledCostMicros: 5_000_000 }),
  observe: async () => ({ status: 'achieved', requests: 10, settledCostMicros: 5_000_000 }), resumeInPlace: async () => false, ...extra });
/** What the real campaign confirm writes when it says yes (the reviewer repro's helper). */
const record = (store, i) => { mkdirSync(join(store.dir, 'runs'), { recursive: true });
  writeFileSync(join(store.dir, 'runs', `${i}.consent.json`), JSON.stringify({ schema: 'goal-campaign-run-consent-v1', campaignId: store.campaignId,
    campaignBindingSha256: store.consent.bindingSha256, index: i })); };
const stepRec = async (store, port) => { const step = await c.stepGoalCampaign(store, port); if (step.kind === 'ran') record(store, step.index); return step; };
const journalDir = (dir, plan) => join(dir, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`);
const big = { ...terms, stopLineMicros: 1_000_000_000 };
const bigB = { ...big, pin: 'anthropic/claude-sonnet-5-6' };

test('IZ-N1 (repro N1): resuming the original campaign after a continuation never starts a shard twice; the original is retired', async () => {
  const made = makePlan(3), plan = await c.readGoalCampaignPlan(made.path), dir = cwd(), starts = [];
  const A = bindingOf(plan, big), B = bindingOf(plan, bigB);
  const a = await c.createGoalCampaign(dir, plan, big, Date.now());
  const l = await a.readLedger(); l.state = 'paused'; await a.writeLedger(l);
  const b = await c.createGoalCampaign(dir, plan, bigB, Date.now(), a);
  assert.deepEqual(await stepRec(b, payPort(B, starts)), { kind: 'ran', index: 1, status: 'achieved' });
  // Setup back to A's; `campaign resume <A>` in another process: never asked, never runs.
  const a2 = await c.openGoalCampaign(dir, a.campaignId);
  let asked = false;
  const resumed = await c.confirmGoalCampaignResume(a2, payPort(A, []), async () => (asked = true));
  assert.notEqual(resumed, 'resumed'); assert.equal(asked, false);
  assert.deepEqual(await c.stepGoalCampaign(a2, payPort(A, starts)), { kind: 'stopped', reason: 'superseded' });
  assert.deepEqual(await c.stepGoalCampaign(a, payPort(A, starts)), { kind: 'stopped', reason: 'superseded' }); // the original store too
  assert.equal(starts.length, 1, JSON.stringify(starts));
  assert.equal(JSON.parse(readFileSync(join(a.dir, 'retired.json'), 'utf8')).successor, b.campaignId);
  assert.equal(await c.goalCampaignSuccessor(a2), b.campaignId);
  // A cannot be continued a second time either.
  await assert.rejects(c.createGoalCampaign(dir, plan, { ...big, pin: 'anthropic/x' }, Date.now(), a), /already continued by/);
  // Losing the marker does not revive A: the journal (second record) still names its successor.
  rmSync(join(a.dir, 'retired.json'));
  const a3 = await c.openGoalCampaign(dir, a.campaignId);
  assert.equal(await c.goalCampaignSuccessor(a3), b.campaignId);
  assert.deepEqual(await c.stepGoalCampaign(a3, payPort(A, starts)), { kind: 'stopped', reason: 'superseded' });
  assert.equal(starts.length, 1);
});

test('IZ-N1: a shard any campaign of the same table already started is never started again (fresh campaign, table-wide claim)', async () => {
  const made = makePlan(3), plan = await c.readGoalCampaignPlan(made.path), dir = cwd(), starts = [];
  const a = await c.createGoalCampaign(dir, plan, big, Date.now());
  await stepRec(a, payPort(bindingOf(plan, big), starts));
  // A different, fresh consent on the same table (not a continuation): its shard 1 was already started by A.
  const prior = await c.readGoalCampaignTablePrior(dir, plan.tableSha256);
  assert.deepEqual(prior, { journalOk: true, campaigns: [a.campaignId], started: 1, settledCostMicros: 5_000_000, unknownRuns: 0 });
  const text = c.formatGoalCampaignConsent(plan, bigB, 400, prior);
  assert.match(text, new RegExp(`Earlier campaigns on this table \\(${a.campaignId}\\) already started 1 run; settled cost \\$5\\.00 \\(from the campaign journal\\)`));
  const other = await c.createGoalCampaign(dir, plan, bigB, Date.now());
  assert.deepEqual(await c.stepGoalCampaign(other, payPort(bindingOf(plan, bigB), starts)), { kind: 'stopped', reason: 'already-run' });
  assert.equal(starts.length, 1, JSON.stringify(starts));
  const ledger = await other.readLedger();
  assert.equal(ledger.runs[0].status, 'pending');
  assert.match(c.formatGoalCampaignStatus(ledger), /stopped \(already-run: run 1 was already started by a campaign of this table\)/);
  // Continuations carry the done runs and only start unclaimed shards.
  const l = await a.readLedger(); l.state = 'paused'; await a.writeLedger(l);
  const cont = await c.createGoalCampaign(dir, plan, { ...big, pin: 'anthropic/y' }, Date.now(), a);
  assert.deepEqual(await stepRec(cont, payPort(bindingOf(plan, { ...big, pin: 'anthropic/y' }), starts)), { kind: 'ran', index: 2, status: 'achieved' });
  assert.equal(starts.length, 2);
});

test('IZ-N2 (repro N2): a restart + ledger rollback and runs/ deletion fails closed (tampered); the cost stays visible', async () => {
  const made = makePlan(3), plan = await c.readGoalCampaignPlan(made.path), dir = cwd(), starts = [];
  const A = bindingOf(plan, big);
  const a = await c.createGoalCampaign(dir, plan, big, Date.now());
  for (let i = 1; i <= 3; i++) await stepRec(a, payPort(A, starts));
  const honest = await c.verifyGoalCampaignLedger(await c.openGoalCampaign(dir, a.campaignId), payPort(A, []));
  assert.equal(honest.kind, 'verified'); assert.equal(honest.ledger.settledCostMicros, 15_000_000);
  const raw = JSON.parse(readFileSync(join(a.dir, 'ledger.json'), 'utf8'));
  for (const r of raw.runs) { for (const k of Object.keys(r)) if (k !== 'index') delete r[k]; r.status = 'pending'; }
  raw.settledCostMicros = 0; raw.state = 'running'; delete raw.stopReason;
  writeFileSync(join(a.dir, 'ledger.json'), JSON.stringify(raw)); rmSync(join(a.dir, 'runs'), { recursive: true });
  const a2 = await c.openGoalCampaign(dir, a.campaignId);
  let asked = false;
  assert.equal(await c.confirmGoalCampaignResume(a2, payPort(A, []), async () => (asked = true)), 'tampered');
  assert.equal(asked, false);
  assert.deepEqual(await c.stepGoalCampaign(a2, payPort(A, starts)), { kind: 'stopped', reason: 'tampered' });
  assert.equal(starts.length, 3, JSON.stringify(starts));
  // Any new consent on this table shows what was already settled (journal, not the rolled-back ledger).
  const prior = await c.readGoalCampaignTablePrior(dir, plan.tableSha256);
  assert.equal(prior.settledCostMicros, 15_000_000); assert.equal(prior.started, 3);
  // Deleting the whole campaign folder does not erase the journal either; a fresh campaign cannot re-run shard 1.
  rmSync(a.dir, { recursive: true });
  const fresh = await c.createGoalCampaign(dir, plan, big, Date.now());
  assert.deepEqual(await c.stepGoalCampaign(fresh, payPort(A, starts)), { kind: 'stopped', reason: 'already-run' });
  assert.equal(starts.length, 3);
});

test('IZ-N2: a partial rollback (one run back to pending, an UNKNOWN made pending) or an edited journal entry stops the campaign', async () => {
  for (const damage of ['oneRun', 'unknownToPending', 'journalEdit', 'journalGap']) {
    const made = makePlan(3), plan = await c.readGoalCampaignPlan(made.path), dir = cwd(), starts = [];
    const A = bindingOf(plan, big);
    const a = await c.createGoalCampaign(dir, plan, big, Date.now());
    await stepRec(a, payPort(A, starts));
    if (damage === 'unknownToPending') await c.stepGoalCampaign(a, payPort(A, starts, { wait: async () => ({ status: 'unknown', requests: null, settledCostMicros: null }) }));
    else await stepRec(a, payPort(A, starts));
    const raw = JSON.parse(readFileSync(join(a.dir, 'ledger.json'), 'utf8'));
    const entries = join(journalDir(dir, plan), 'entries');
    if (damage === 'oneRun') { raw.runs[1] = { index: 2, status: 'pending' }; raw.settledCostMicros = 5_000_000; rmSync(join(a.dir, 'runs', '2.consent.json')); }
    if (damage === 'unknownToPending') { raw.runs[1] = { index: 2, status: 'pending' }; raw.state = 'running'; delete raw.stopReason; delete raw.stopDetail; }
    if (damage === 'journalEdit') { const f = join(entries, readdirSync(entries).sort()[1]); const e = JSON.parse(readFileSync(f, 'utf8')); e.at += 1; writeFileSync(f, JSON.stringify(e)); }
    if (damage === 'journalGap') rmSync(join(entries, readdirSync(entries).sort()[0]));
    writeFileSync(join(a.dir, 'ledger.json'), JSON.stringify(raw));
    const v = await c.verifyGoalCampaignLedger(await c.openGoalCampaign(dir, a.campaignId), payPort(A, []));
    assert.deepEqual(v, { kind: 'stopped', reason: 'tampered' }, damage);
  }
});

test('IZ: a tamper found while writing stops the campaign (no command error); the launch refusal reason is kept', async () => {
  const made = makePlan(3), plan = await c.readGoalCampaignPlan(made.path), dir = cwd(), starts = [];
  const A = bindingOf(plan, big);
  const a = await c.createGoalCampaign(dir, plan, big, Date.now());
  await stepRec(a, payPort(A, starts));
  const entries = join(journalDir(dir, plan), 'entries');
  const f = join(entries, readdirSync(entries).sort()[0]); const e = JSON.parse(readFileSync(f, 'utf8')); e.index = 3; writeFileSync(f, JSON.stringify(e));
  assert.deepEqual(await c.stepGoalCampaign(a, payPort(A, starts)), { kind: 'stopped', reason: 'tampered' });
  const b = await c.createGoalCampaign(cwd(), plan, big, Date.now());
  assert.deepEqual(await c.stepGoalCampaign(b, payPort(A, [], { start: async () => { throw new Error('Goal execution confirmation cancelled; no workflow run was created'); } })),
    { kind: 'stopped', reason: 'unknown' });
  assert.match(c.formatGoalCampaignStatus(await b.readLedger()), /stopped \(unknown: run 1 did not start: Goal execution confirmation cancelled; no workflow run was created\)/);
});

test('IZ (L-N5, L-N6): the resume dialog names an unobservable open run first; a stopped or complete campaign is not asked about', async () => {
  const made = makePlan(3), plan = await c.readGoalCampaignPlan(made.path), dir = cwd();
  const A = bindingOf(plan, big);
  const a = await c.createGoalCampaign(dir, plan, big, Date.now());
  await stepRec(a, payPort(A, []));
  const l = await a.readLedger(); l.runs[1].status = 'running'; l.runs[1].goalRunId = 'run-x-2'; await a.writeLedger(l); record(a, 2);
  let shown = '';
  const port = payPort(A, [], { observe: async id => id === 'run-x-2' ? null : ({ status: 'achieved', requests: 10, settledCostMicros: 5_000_000 }) });
  assert.equal(await c.confirmGoalCampaignResume(await c.openGoalCampaign(dir, a.campaignId), port, async t => { shown = t; return true; }), 'resumed');
  assert.match(shown.replace(/\s+/g, ' '), /Run 2 was going when Pi stopped\. Its result is read first; if it cannot be read, the campaign stops as UNKNOWN and that run is never started again\. • Then: run 3\./);
  const s = await c.createGoalCampaign(cwd(), plan, big, Date.now());
  const sl = await s.readLedger(); sl.state = 'stopped'; sl.stopReason = 'cancelled'; await s.writeLedger(sl);
  let asked = false;
  assert.equal(await c.confirmGoalCampaignResume(await c.openGoalCampaign(dirname(dirname(dirname(s.dir))), s.campaignId), port, async () => (asked = true)), 'over');
  assert.equal(asked, false);
  const consent = c.formatGoalCampaignConsent(plan, big, 400);
  assert.match(consent, /If Pi quits while a run is going, resume first reads that run's records[\s\S]*if its records cannot be read at all, the campaign stops as UNKNOWN/);
  assert.match(consent, /A run paused in the middle may also ask its own Goal resume question\./);
});

test('IZ: the confirm expects the request the runtime builds (goalInvocationRequest of the sealed definition and the shard task)', async () => {
  const made = makePlan(2), plan = await c.readGoalCampaignPlan(made.path), dir = cwd();
  const live = () => c.goalCampaignBindingNow(plan.planPath, terms);
  const a = await c.createGoalCampaign(dir, plan, terms, 1);
  const l = await a.readLedger(); l.runs[0].status = 'starting'; await a.writeLedger(l);
  const definition = parseGoalWorkflowSpec(definitionFor(1));
  const task = c.goalCampaignShardRequest(plan.tableId, plan.shards[0]);
  assert.equal(await c.goalCampaignRunConfirm(a, plan.shards[0], plan.tableId, live)(envelope(definition, task)), false, 'bare task is not what the runtime shows');
  assert.equal(await c.goalCampaignRunConfirm(a, plan.shards[0], plan.tableId, live)(envelope(definition, goalInvocationRequest(definition, task))), true);
});
