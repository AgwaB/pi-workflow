// a9r (2026-11-30, campaign-hard-cmp-a9r-1a49cfa3aea5 run 3): a ONE-worker campaign (no partition) whose started run ended UNKNOWN
// without a cost stopped the table, but wrote no table stop, so the sanctioned KP release (UNKNOWN -> unknown-trial cell under the sealed
// K) refused with "this table has no table stop"; and the stuck run, cancelled by the runner deadline, reads "interrupted", not UNKNOWN.
// Fix: an unpartitioned UNKNOWN stop records its table stop (also backfilled for a campaign stopped before the fix), and a run the
// campaign already finalized as UNKNOWN reads UNKNOWN. Offline fakes only (same shapes as goal-kp-campaign-unknown-trial-bound.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const U = process.env.KP_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
process.env.PI_CODING_AGENT_DIR ??= realpathSync(mkdtempSync(join(tmpdir(), 'a9r-agent-')));
globalThis.fetch = async () => { throw new Error('a9r test: network refused'); };
const c = await import(U + 'goal-campaign.js');
const { compileScienceShardTableV1 } = await import(U + 'goal-execution-science-shard-table.js');
const { parseGoalWorkflowSpec } = await import(U + 'goal-workflow-schema.js');
const { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } = await import(U + 'execution-profile.js');
const { goalInvocationRequest } = await import(U + 'goal-workflow-generated-template.js');
// The campaign module as it was when the a9r campaign stopped (no table stop for one worker), when a copy is provided.
const OLD = process.env.A9R_OLD_UNIT_DIR;
const old = OLD && existsSync(join(OLD, 'goal-campaign.js')) ? await import(join(OLD, 'goal-campaign.js')) : null;
const sha = b => createHash('sha256').update(b).digest('hex');
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
const definitionFor = index => ({ schemaVersion: 1, name: `a9r-shard-${index}`,
  executionProfiles: { sci: Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'sci', goal: { objective: `Shard ${index}.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });
function makePlan(runs) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'a9r-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'a9r-t', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 13, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `a9r-s${s.index}`, files = {};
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
const PAID_UNKNOWN = { status: 'unknown', requests: null, settledCostMicros: null };
const OK = { status: 'achieved', requests: 5, settledCostMicros: 100 };
const outcomes = new Map();
function port(mod, store, plan, live, outcome, clock) {
  return { currentBindingSha256: live,
    async start(shard, authority) {
      const d = parseGoalWorkflowSpec(definitionFor(shard.index));
      if (!await mod.goalCampaignRunConfirm(store(), shard, plan.tableId, live)(envelope(d, goalInvocationRequest(d, mod.goalCampaignShardRequest(plan.tableId, shard)))))
        throw new Error('consent not given');
      const id = `wf-${plan.tableSha256.slice(0, 6)}-${shard.index}-${authority.attempt ?? 0}`;
      outcomes.set(id, outcome(shard.index)); return id;
    },
    wait: async id => outcomes.get(id), observe: async id => outcomes.get(id) ?? null, resumeInPlace: async () => false,
    async idle(ms) { clock.t += ms; } };
}
const journalOf = (cwd, plan) => {
  const dir = join(cwd, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`, 'entries');
  return readdirSync(dir).sort().map(n => JSON.parse(readFileSync(join(dir, n), 'utf8')));
};
async function oneWorker(mod, runs) {
  const plan = await mod.readGoalCampaignPlan(makePlan(runs));
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'a9r-cwd-')));
  const terms = { ...baseTerms, infraRestart: mod.goalCampaignInfraRestartRuleV4(plan), unknownTrials: mod.goalCampaignUnknownTrialRule(plan) };
  const live = () => mod.goalCampaignBindingNow(plan.planPath, terms);
  return { plan, cwd, terms, live, store: await mod.createGoalCampaign(cwd, plan, terms, 1) };
}
/** Release the stop of run 3 as unknown-trial 1/K with the NEW module and run the rest of the table. */
async function releaseAndFinish({ plan, cwd, terms, store }, clock, bound) {
  const id = `wf-${plan.tableSha256.slice(0, 6)}-3-0`;
  const reopened = await c.openGoalCampaign(cwd, store.campaignId);
  const p = port(c, () => reopened, plan, () => c.goalCampaignBindingNow(plan.planPath, terms), () => OK, clock);
  assert.equal((await c.verifyGoalCampaignLedger(reopened, p)).kind, 'verified');
  outcomes.set(id, c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN, bound));
  await c.goalCampaignRecordUnpartitionedUnknownStop(reopened, () => clock.t);
  await c.goalCampaignRecordUnpartitionedUnknownStop(reopened, () => clock.t); // idempotent
  assert.equal(journalOf(cwd, plan).filter(e => e.type === 'table-stop').length, 1);
  const check = await c.goalCampaignTableStopReleaseCheck(reopened, p);
  assert.equal(check.ok, true, check.reason);
  assert.deepEqual(check.plan.unknownTrial, { settledCostMicros: bound, cellNumber: 1, max: terms.unknownTrials.max });
  const reclassified = { schema: 'goal-campaign-unknown-trial-reclassification-v1', stopSeq: check.plan.stopSeq, index: 3, goalRunId: id, settledCostMicros: bound };
  const nextTerms = { ...terms, reclassified };
  const next = await c.continueGoalCampaignAfterTableStop(cwd, plan, nextTerms, clock.t, reopened, p, 'code fix a9r: one-worker UNKNOWN stop released as unknown-trial');
  const ledger = await next.readLedger();
  assert.deepEqual([ledger.runs[2].status, ledger.runs[2].settledCostMicros, ledger.state], ['unknown-trial', bound, 'running']);
  const pn = port(c, () => next, plan, () => c.goalCampaignBindingNow(plan.planPath, nextTerms), () => OK, clock);
  pn.observe = async x => outcomes.get(x) ?? null;
  assert.deepEqual(await c.runGoalCampaign(next, pn, () => clock.t, () => {}), { kind: 'complete' });
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(cwd, next.campaignId), pn)).kind, 'verified');
  const view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  assert.deepEqual([view.done, view.tableStop, c.goalCampaignUnknownTrialCount(journalOf(cwd, plan))], [50, null, 1]);
}

test('A9R-1: a one-worker UNKNOWN stop now records its table stop and continues as unknown-trial 1/K', async () => {
  const w = await oneWorker(c, 50), clock = { t: 1_000_000 };
  const p = port(c, () => w.store, w.plan, w.live, i => (i === 3 ? PAID_UNKNOWN : OK), clock);
  assert.deepEqual(await c.runGoalCampaign(w.store, p, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(journalOf(w.cwd, w.plan).filter(e => e.type === 'table-stop').map(e => [e.campaignId, e.reason]), [[w.store.campaignId, 'unknown']]);
  await releaseAndFinish(w, clock, 50_050_000);
});
test('A9R-2: a one-worker campaign stopped BEFORE the fix (no table stop) is backfilled once, then released', { skip: old ? false : 'A9R_OLD_UNIT_DIR (approved pre-fix build) not provided' }, async () => {
  const w = await oneWorker(old, 50), clock = { t: 1_000_000 };
  const p = port(old, () => w.store, w.plan, w.live, i => (i === 3 ? PAID_UNKNOWN : OK), clock);
  assert.deepEqual(await old.runGoalCampaign(w.store, p, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.equal(journalOf(w.cwd, w.plan).some(e => e.type === 'table-stop'), false, 'the pre-fix stop wrote no table stop');
  const reopened = await c.openGoalCampaign(w.cwd, w.store.campaignId);
  const pc = port(c, () => reopened, w.plan, w.live, () => OK, clock);
  assert.equal((await c.verifyGoalCampaignLedger(reopened, pc)).kind, 'verified');
  assert.match((await c.goalCampaignTableStopReleaseCheck(reopened, pc)).reason, /no table stop/, 'the defect without the backfill');
  await releaseAndFinish(w, clock, 50_050_000);
});
test('A9R-3: other one-worker stops still write no table stop; a partitioned worker is unchanged', async () => {
  const w = await oneWorker(c, 50), clock = { t: 1_000_000 };
  await w.store.requestControl('cancel');
  const p = port(c, () => w.store, w.plan, w.live, () => OK, clock);
  assert.equal((await c.runGoalCampaign(w.store, p, () => clock.t, () => {})).kind, 'stopped');
  assert.equal(existsSync(join(w.cwd, '.pi', 'workflow-campaign-journal', `table-${w.plan.tableSha256}`, 'entries'))
    ? journalOf(w.cwd, w.plan).some(e => e.type === 'table-stop') : false, false);
  await c.goalCampaignRecordUnpartitionedUnknownStop(w.store); // not an UNKNOWN stop: nothing recorded
  assert.equal(existsSync(join(w.cwd, '.pi', 'workflow-campaign-journal', `table-${w.plan.tableSha256}`, 'entries'))
    ? journalOf(w.cwd, w.plan).some(e => e.type === 'table-stop') : false, false);
});
test('A9R-4 (engine review R1): only a run the VERIFIED JOURNAL finalized as UNKNOWN reads UNKNOWN when its record is interrupted', () => {
  const interrupted = { status: 'interrupted', requests: null, settledCostMicros: 212_941 };
  const e = (seq, body) => ({ schema: 'goal-campaign-journal-v1', seq, campaignId: 'k', ...body });
  const entries = [e(0, { type: 'claim', index: 2 }), e(1, { type: 'run', index: 2, status: 'running', goalRunId: 'b' }), e(2, { type: 'run', index: 2, status: 'unknown', goalRunId: 'b' }),
    e(3, { type: 'run', index: 3, status: 'unknown', goalRunId: 'c' }), e(4, { type: 'table-stop', reason: 'unknown' }),
    e(5, { type: 'table-stop-release', index: 3, status: 'unknown-trial', goalRunId: 'c', settledCostMicros: 9, stopSeq: 4 }),
    e(6, { type: 'run', index: 4, status: 'running', goalRunId: 'd' }), e(7, { type: 'run', index: 5, status: 'interrupted', goalRunId: 'x' })];
  assert.deepEqual(c.goalCampaignFinalizedUnknownOutcome(interrupted, entries, 'b'), { ...interrupted, status: 'unknown' });
  assert.deepEqual(c.goalCampaignFinalizedUnknownOutcome(interrupted, entries, 'c'), { ...interrupted, status: 'unknown' });
  // a ledger may say unknown-trial for 'd', but the journal's last word is running: not reclassified
  for (const id of ['d', 'x', 'zz']) assert.equal(c.goalCampaignFinalizedUnknownOutcome(interrupted, entries, id), interrupted, id);
  assert.equal(c.goalCampaignFinalizedUnknownOutcome(OK, entries, 'b'), OK);
});
test('A9R-5 (engine review R2): no run-consent record of the stopping run -> no release written, no successor', async () => {
  const w = await oneWorker(c, 50), clock = { t: 1_000_000 };
  const p = port(c, () => w.store, w.plan, w.live, i => (i === 3 ? PAID_UNKNOWN : OK), clock);
  assert.deepEqual(await c.runGoalCampaign(w.store, p, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  const { rmSync } = await import('node:fs');
  rmSync(join(w.store.dir, 'runs', '3.consent.json'));
  const reopened = await c.openGoalCampaign(w.cwd, w.store.campaignId);
  const pc = port(c, () => reopened, w.plan, w.live, () => OK, clock);
  outcomes.set(`wf-${w.plan.tableSha256.slice(0, 6)}-3-0`, c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN, 50_050_000));
  assert.equal((await c.verifyGoalCampaignLedger(reopened, pc)).kind, 'verified');
  const check = await c.goalCampaignTableStopReleaseCheck(reopened, pc);
  assert.equal(check.ok, false); assert.match(check.reason, /no campaign run-consent record/);
  assert.equal(journalOf(w.cwd, w.plan).some(e => e.type === 'table-stop-release' || e.type === 'rules-amendment'), false);
});
test('A9R-6 (engine review R3): two stores backfilling the same stop at once write exactly one table stop', { skip: old ? false : 'A9R_OLD_UNIT_DIR not provided' }, async () => {
  const w = await oneWorker(old, 50), clock = { t: 1_000_000 };
  const p = port(old, () => w.store, w.plan, w.live, i => (i === 3 ? PAID_UNKNOWN : OK), clock);
  assert.deepEqual(await old.runGoalCampaign(w.store, p, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  const [a, b] = [await c.openGoalCampaign(w.cwd, w.store.campaignId), await c.openGoalCampaign(w.cwd, w.store.campaignId)];
  await Promise.all([c.goalCampaignRecordUnpartitionedUnknownStop(a), c.goalCampaignRecordUnpartitionedUnknownStop(b), c.goalCampaignRecordUnpartitionedUnknownStop(a)]);
  assert.equal(journalOf(w.cwd, w.plan).filter(e => e.type === 'table-stop').length, 1);
});
test('A9R-7 (engine review R4): a release journaled before its successor failed is completed by the next continue (one cell)', async () => {
  const w = await oneWorker(c, 50), clock = { t: 1_000_000 };
  const p = port(c, () => w.store, w.plan, w.live, i => (i === 3 ? PAID_UNKNOWN : OK), clock);
  assert.deepEqual(await c.runGoalCampaign(w.store, p, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  const id = `wf-${w.plan.tableSha256.slice(0, 6)}-3-0`, bound = 50_050_000;
  outcomes.set(id, c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN, bound));
  const open = async () => { const s = await c.openGoalCampaign(w.cwd, w.store.campaignId); const ps = port(c, () => s, w.plan, w.live, () => OK, clock);
    assert.equal((await c.verifyGoalCampaignLedger(s, ps)).kind, 'verified'); return { s, ps }; };
  const first = await open();
  const check = await c.goalCampaignTableStopReleaseCheck(first.s, first.ps);
  assert.equal(check.ok, true, check.reason);
  const reclassified = { schema: 'goal-campaign-unknown-trial-reclassification-v1', stopSeq: check.plan.stopSeq, index: 3, goalRunId: id, settledCostMicros: bound };
  const nextTerms = { ...w.terms, reclassified }, nextId = `campaign-${w.plan.tableId}-${c.goalCampaignBinding(w.plan, nextTerms).bindingSha256.slice(0, 12)}`;
  const blocker = join(w.cwd, '.pi', 'workflow-campaigns', nextId);
  writeFileSync(blocker, 'a file where the successor directory goes'); // the successor cannot be written (as with a full disk)
  await assert.rejects(c.continueGoalCampaignAfterTableStop(w.cwd, w.plan, nextTerms, clock.t, first.s, first.ps, 'a9r'));
  assert.equal(journalOf(w.cwd, w.plan).filter(e => e.type === 'table-stop-release').length, 1, 'the release was journaled');
  const { rmSync } = await import('node:fs'); rmSync(blocker);
  const again = await open(); // R4: the stopping ledger still says UNKNOWN; the verify accepts the journaled, pending release
  const check2 = await c.goalCampaignTableStopReleaseCheck(again.s, again.ps);
  assert.equal(check2.ok, true, check2.reason); assert.equal(check2.plan.alreadyReleased, true);
  const next = await c.continueGoalCampaignAfterTableStop(w.cwd, w.plan, nextTerms, clock.t, again.s, again.ps, 'a9r');
  assert.deepEqual([(await next.readLedger()).runs[2].status, c.goalCampaignUnknownTrialCount(journalOf(w.cwd, w.plan))], ['unknown-trial', 1]);
  assert.equal(journalOf(w.cwd, w.plan).filter(e => e.type === 'table-stop-release').length, 1, 'no second release');
});
test('A9R-8 (engine review R4): a one-worker stop is never released as a restart (KB/KF), and nothing is journaled', async () => {
  const w = await oneWorker(c, 50), clock = { t: 1_000_000 };
  const p = port(c, () => w.store, w.plan, w.live, i => (i === 3 ? PAID_UNKNOWN : OK), clock);
  assert.deepEqual(await c.runGoalCampaign(w.store, p, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  outcomes.set(`wf-${w.plan.tableSha256.slice(0, 6)}-3-0`, { status: 'unknown', requests: null, settledCostMicros: null, orchestrationOnly: true });
  const reopened = await c.openGoalCampaign(w.cwd, w.store.campaignId), pc = port(c, () => reopened, w.plan, w.live, () => OK, clock);
  assert.equal((await c.verifyGoalCampaignLedger(reopened, pc)).kind, 'verified');
  const before = journalOf(w.cwd, w.plan).length, check = await c.goalCampaignTableStopReleaseCheck(reopened, pc);
  assert.equal(check.ok, false); assert.match(check.reason, /one-worker campaign is not restarted/);
  assert.equal(journalOf(w.cwd, w.plan).length, before);
});
test('A9R-9 (engine review R5/R7): the worst case comes only from the consented cost estimate; the consent text names the basis', async () => {
  const w = await oneWorker(c, 50);
  const b = w.store.consent.binding, worst = w.plan.cost.maxRunWorstMicros;
  assert.equal(c.goalCampaignConsentedRunWorstMicros(b, w.plan), worst);
  assert.equal(c.goalCampaignConsentedRunWorstMicros(b, { ...w.plan, cost: { ...w.plan.cost, sha256: 'f'.repeat(64), maxRunWorstMicros: 1 } }), null);
  assert.equal(c.goalCampaignConsentedRunWorstMicros(b, null), null);
  assert.equal(c.goalCampaignConsentedRunWorstMicros({ ...b, inFlightBoundMicros: 7 }, null), 7);
  const clock = { t: 1_000_000 }, p = port(c, () => w.store, w.plan, w.live, i => (i === 3 ? PAID_UNKNOWN : OK), clock);
  await c.runGoalCampaign(w.store, p, () => clock.t, () => {});
  outcomes.set(`wf-${w.plan.tableSha256.slice(0, 6)}-3-0`, c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN, 50_050_000));
  const s = await c.openGoalCampaign(w.cwd, w.store.campaignId), ps = port(c, () => s, w.plan, w.live, () => OK, clock);
  await c.verifyGoalCampaignLedger(s, ps);
  const check = await c.goalCampaignTableStopReleaseCheck(s, ps);
  const header = c.formatGoalCampaignContinuation(s, await s.readLedger(), await c.readGoalCampaignTableView(w.cwd, w.plan.tableSha256, 0), check.plan, w.terms.infraRestart, 1000);
  assert.match(header, /consented worst case of one run/); assert.match(header, /It is not what was billed/);
});
/** Stopped one-worker campaign (new module) with run 3's bounded UNKNOWN observation in place. */
async function stoppedAt3(mod = c) {
  const w = await oneWorker(mod, 50), clock = { t: 1_000_000 };
  const p = port(mod, () => w.store, w.plan, w.live, i => (i === 3 ? PAID_UNKNOWN : OK), clock);
  assert.deepEqual(await mod.runGoalCampaign(w.store, p, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  const id = `wf-${w.plan.tableSha256.slice(0, 6)}-3-0`, bound = 50_050_000;
  outcomes.set(id, c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN, bound));
  const open = async () => { const s = await c.openGoalCampaign(w.cwd, w.store.campaignId); const ps = port(c, () => s, w.plan, w.live, () => OK, clock);
    return { s, ps, verified: await c.verifyGoalCampaignLedger(s, ps) }; };
  const termsFor = check => ({ ...w.terms, reclassified: { schema: 'goal-campaign-unknown-trial-reclassification-v1', stopSeq: check.plan.stopSeq, index: 3, goalRunId: id, settledCostMicros: bound } });
  return { w, clock, id, bound, open, termsFor };
}
async function journaledReleaseWithoutSuccessor(t) {
  const first = await t.open(); const check = await c.goalCampaignTableStopReleaseCheck(first.s, first.ps);
  assert.equal(check.ok, true, check.reason);
  const terms = t.termsFor(check), blocker = join(t.w.cwd, '.pi', 'workflow-campaigns', `campaign-${t.w.plan.tableId}-${c.goalCampaignBinding(t.w.plan, terms).bindingSha256.slice(0, 12)}`);
  writeFileSync(blocker, 'x');
  await assert.rejects(c.continueGoalCampaignAfterTableStop(t.w.cwd, t.w.plan, terms, t.clock.t, first.s, first.ps, 'a9r'));
  const { rmSync } = await import('node:fs'); rmSync(blocker);
  return terms;
}
test('A9R-10 (engine review F1): completing a journaled release re-checks the run consent and the same bounded observation', async () => {
  const t = await stoppedAt3(); await journaledReleaseWithoutSuccessor(t);
  const { rmSync } = await import('node:fs');
  const saved = readFileSync(join(t.w.store.dir, 'runs', '3.consent.json'));
  rmSync(join(t.w.store.dir, 'runs', '3.consent.json'));
  let a = await t.open(); assert.equal(a.verified.kind, 'verified');
  assert.match((await c.goalCampaignTableStopReleaseCheck(a.s, a.ps)).reason, /no longer matches/);
  writeFileSync(join(t.w.store.dir, 'runs', '3.consent.json'), saved);
  outcomes.set(t.id, c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN, 1)); // its own records now read another bound
  a = await t.open(); assert.match((await c.goalCampaignTableStopReleaseCheck(a.s, a.ps)).reason, /no longer matches/);
  outcomes.set(t.id, c.goalCampaignBoundedUnknownOutcome(PAID_UNKNOWN, t.bound));
  a = await t.open(); assert.equal((await c.goalCampaignTableStopReleaseCheck(a.s, a.ps)).ok, true);
});
test('A9R-11 (engine review F2): the pending-release tolerance never covers a successor ledger that lost its cell', async () => {
  const t = await stoppedAt3(); const first = await t.open(); const check = await c.goalCampaignTableStopReleaseCheck(first.s, first.ps);
  const next = await c.continueGoalCampaignAfterTableStop(t.w.cwd, t.w.plan, t.termsFor(check), t.clock.t, first.s, first.ps, 'a9r');
  const file = join(next.dir, 'ledger.json'), l = JSON.parse(readFileSync(file, 'utf8'));
  l.settledCostMicros -= l.runs[2].settledCostMicros; l.runs[2] = { ...l.runs[2], status: 'unknown' }; delete l.runs[2].settledCostMicros;
  writeFileSync(file, JSON.stringify(l));
  const reopened = await c.openGoalCampaign(t.w.cwd, next.campaignId);
  const ps = port(c, () => reopened, t.w.plan, t.w.live, () => OK, t.clock);
  assert.equal((await c.verifyGoalCampaignLedger(reopened, ps)).kind, 'stopped');
});
test('A9R-12 (engine review F5): a transient verify failure (tamper mark) does not block the later, fully re-verified release', { skip: old ? false : 'A9R_OLD_UNIT_DIR not provided' }, async () => {
  const t = await stoppedAt3(old);
  const s1 = await c.openGoalCampaign(t.w.cwd, t.w.store.campaignId);
  const flaky = port(c, () => s1, t.w.plan, t.w.live, () => OK, t.clock); flaky.observe = async () => { throw new Error('transient read failure'); };
  assert.equal((await c.verifyGoalCampaignLedger(s1, flaky)).kind, 'stopped');
  assert.equal(JSON.parse(readFileSync(join(t.w.store.dir, 'ledger.json'), 'utf8')).stopReason, 'tampered');
  const a = await t.open(); assert.equal(a.verified.kind, 'verified');
  await c.goalCampaignRecordUnpartitionedUnknownStop(a.s);
  assert.equal(journalOf(t.w.cwd, t.w.plan).filter(e => e.type === 'table-stop').length, 1);
  const check = await c.goalCampaignTableStopReleaseCheck(a.s, a.ps);
  assert.equal(check.ok, true, check.reason); assert.equal(check.plan.clearedTamperVerdict, true);
  const next = await c.continueGoalCampaignAfterTableStop(t.w.cwd, t.w.plan, t.termsFor(check), t.clock.t, a.s, a.ps, 'a9r');
  assert.equal((await next.readLedger()).runs[2].status, 'unknown-trial');
});
test('A9R-13 (engine review F6): two continues of one stop in one process: one amendment, one release, one successor', async () => {
  const t = await stoppedAt3(); const [a, b] = [await t.open(), await t.open()];
  const [ca, cb] = [await c.goalCampaignTableStopReleaseCheck(a.s, a.ps), await c.goalCampaignTableStopReleaseCheck(b.s, b.ps)];
  const results = await Promise.allSettled([c.continueGoalCampaignAfterTableStop(t.w.cwd, t.w.plan, t.termsFor(ca), t.clock.t, a.s, a.ps, 'a9r'),
    c.continueGoalCampaignAfterTableStop(t.w.cwd, t.w.plan, t.termsFor(cb), t.clock.t, b.s, b.ps, 'a9r')]);
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  const j = journalOf(t.w.cwd, t.w.plan);
  assert.deepEqual([j.filter(e => e.type === 'rules-amendment').length, j.filter(e => e.type === 'table-stop-release').length], [1, 1]);
  const rel = j.find(e => e.type === 'table-stop-release'), am = j.find(e => e.type === 'rules-amendment');
  assert.equal(rel.amendmentSeq, am.seq);
});
test('A9R-14 (engine review F4): the sealed per-run cap also comes only from the consented cost estimate', async () => {
  const w = await oneWorker(c, 50), b = w.store.consent.binding;
  assert.equal(c.goalCampaignSealedRunBoundMicros(b, w.plan), w.plan.cost.maxRunWorstMicros);
  assert.equal(c.goalCampaignSealedRunBoundMicros(b, { cost: { ...w.plan.cost, sha256: 'f'.repeat(64), maxRunWorstMicros: 1 } }), undefined);
  assert.equal(c.goalCampaignSealedRunBoundMicros({ inFlightBoundMicros: 5 }, null), 5);
  assert.equal(c.goalCampaignSealedRunBoundMicros({}, { cost: { maxRunWorstMicros: 9 } }), 9, 'older callers without a digest are unchanged');
});
