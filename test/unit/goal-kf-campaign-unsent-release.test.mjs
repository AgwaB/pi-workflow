// KF (a5 s018): continuation release and v4 restart for a run whose only failure is provably unsent Goal requests
// (every receipt sentCount 0); refused for any observed send and for receipts without sentCount. Offline fakes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const U = process.env.KF_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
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

/** a5 shape: 2 workers under v2; worker 1 finishes its first trial; worker 2's first trial fails orchestration-only 3x
 * (claim, infra-failed, restart-1, infra-failed, restart-2, UNKNOWN without cost) -> table stop; worker 1 then stops too. */
async function a5Shape(third = ORCH, rule = 'v2') {
  const s = await workers(6, rule), [w1, w2] = s.ws, clock = { t: 10_000_000 }, started = [];
  const p1 = port(() => w1.store, s.plan, w1.live, () => OK, started, clock);
  const p2 = port(() => w2.store, s.plan, w2.live, (i, a) => (i === 2 ? (a < 2 ? ORCH : third) : OK), started, clock);
  assert.deepEqual(await c.stepGoalCampaign(w1.store, p1, () => clock.t), { kind: 'ran', index: 1, status: 'achieved' });
  assert.deepEqual(await c.runGoalCampaign(w2.store, p2, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.equal((await c.stepGoalCampaign(w1.store, p1, () => clock.t)).reason, 'table-stopped');
  return { ...s, w1, w2, p1, p2, clock, started };
}


// a5 s018 shape (outcome of the new observation): UNKNOWN without cost, the run's only failed Goal requests never left Pi.
const UNSENT = { status: 'unknown', requests: null, settledCostMicros: null, unsentOnly: true };

test('KF-C1: v4 rule = v3 + sealed unsent re-issue rule; consent shows it; a forged v4 is refused', async () => {
  const plan = await c.readGoalCampaignPlan(makePlan(360));
  const v3 = c.goalCampaignInfraRestartRuleV3(plan), v4 = c.goalCampaignInfraRestartRuleV4(plan);
  assert.deepEqual(v4, { ...v3, schema: 'goal-campaign-infra-restart-v4', unsentPreSendRetry: { backoffMs: [30_000, 120_000, 300_000, 600_000] } });
  assert.notEqual(c.goalCampaignRuleSha256(v4), c.goalCampaignRuleSha256(v3));
  const text = c.formatGoalCampaignConsent(plan, { ...baseTerms, infraRestart: v4, partition: c.goalCampaignPartition(2, 2) }, 1000);
  assert.match(text, /Infra-restart v4: before each such restart Pi waits 1 min before the 1st/);
  assert.match(text, /Unsent re-issue \(v4\): a Goal work request \(not a paid trial request\) that is rejected before it leaves the process \(0 observed sends/);
  assert.match(text, /re-issued up to 4 more times, after 30 s \/ 120 s \/ 300 s \/ 600 s \(5 tries in all\); if the last is still refused it is UNKNOWN as before/);
  assert.throws(() => c.goalCampaignBinding(plan, { ...baseTerms, infraRestart: { ...v4, unsentPreSendRetry: { backoffMs: [1] } } }), /differs from the sealed rule/);
});

test('KF-C2: v4 restarts a run whose only failure is unsent requests (with the v3 backoff); v3 does not', async () => {
  const { plan, ws } = await workers(4, 'v4');
  const w = ws[1], clock = { t: 1_000_000 }, started = [];
  const p = port(() => w.store, plan, w.live, (i, attempt) => (i === 2 && attempt === 0 ? UNSENT : OK), started, clock);
  assert.deepEqual(await c.runGoalCampaign(w.store, p, () => clock.t, () => {}), { kind: 'complete' });
  assert.deepEqual(started.map(s => s.split('@')[0]), ['2:0', '4:0', '2:1']);
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(w.store.cwd ?? w.store.dir.split('/.pi/')[0], w.store.campaignId), p)).kind, 'verified');
  const s3 = await workers(4, 'v3'), w3 = s3.ws[1], clock3 = { t: 1_000_000 };
  const p3 = port(() => w3.store, s3.plan, w3.live, (i, attempt) => (i === 2 && attempt === 0 ? UNSENT : OK), [], clock3);
  assert.deepEqual(await c.runGoalCampaign(w3.store, p3, () => clock3.t, () => {}), { kind: 'stopped', reason: 'unknown' });
});

test('KF-C3: a5 s018 shape: the unsent-only table stop is released only into v4; consent says nothing was sent; both workers continue', async () => {
  const { plan, cwd, w1, w2, p1, p2, clock } = await a5Shape(UNSENT, 'v3');
  const check = await c.goalCampaignTableStopReleaseCheck(w2.store, p2);
  assert.equal(check.ok, true, check.reason);
  assert.equal(check.plan.unsentOnly, true);
  const v3 = w2.store.consent.binding.infraRestart, v4 = c.goalCampaignInfraRestartRuleV4(plan);
  await assert.rejects(c.continueGoalCampaignAfterTableStop(cwd, plan, { ...w2.terms, infraRestart: v3 }, clock.t, w2.store, p2, 'x'),
    /only into infra-restart v4/);
  const view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  const header = c.formatGoalCampaignContinuation(w2.store, await w2.store.readLedger(), view, check.plan, v4, 1000);
  assert.match(header, /rejected inside Pi before it left the process \(every Goal request receipt of the run records 0 observed sends/);
  assert.match(header, /Rule amendment: infra-restart-v3 \(sha [0-9a-f]{12}\) -> infra-restart-v4 \(sha [0-9a-f]{12}\)/);
  assert.match(header, /Unsent re-issue \(v4\)/);
  clock.t += 1000;
  const terms2 = { ...w2.terms, infraRestart: v4 };
  const n2 = await c.continueGoalCampaignAfterTableStop(cwd, plan, terms2, clock.t, w2.store, p2, 'a5 s018 unsent pre-send rejection');
  const amend = journalOf(cwd, plan).find(e => e.type === 'rules-amendment');
  assert.deepEqual([amend.fromRuleSha256, amend.toRuleSha256], [sha(canonical(v3)), sha(canonical(v4))]);
  const c1 = await c.goalCampaignTableStopReleaseCheck(w1.store, p1);
  assert.equal(c1.ok, true, c1.reason); assert.equal(c1.plan.alreadyReleased, true);
  const terms1 = { ...w1.terms, infraRestart: v4 };
  const n1 = await c.continueGoalCampaignAfterTableStop(cwd, plan, terms1, clock.t, w1.store, p1, 'a5 s018 unsent pre-send rejection');
  const p2b = port(() => n2, plan, () => c.goalCampaignBindingNow(plan.planPath, terms2), () => OK, [], clock);
  const p1b = port(() => n1, plan, () => c.goalCampaignBindingNow(plan.planPath, terms1), () => OK, [], clock);
  assert.deepEqual(await c.runGoalCampaign(n2, p2b, () => clock.t, () => {}), { kind: 'complete' });
  assert.deepEqual(await c.runGoalCampaign(n1, p1b, () => clock.t, () => {}), { kind: 'complete' });
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(cwd, n2.campaignId), p2b)).kind, 'verified');
});

test('KF-C4: refused when a request of the stopping run was sent (sent >= 1 -> no unsentOnly) or the outcome is mixed', async () => {
  const sent = await a5Shape({ status: 'unknown', requests: null, settledCostMicros: null }, 'v3');
  const r1 = await c.goalCampaignTableStopReleaseCheck(sent.w2.store, sent.p2);
  assert.equal(r1.ok, false); assert.match(r1.reason, /a paid frame may have been sent/);
  const mixed = await a5Shape({ ...UNSENT, paidUnbilled: true, knownPaidMicros: 5 }, 'v3');
  assert.equal((await c.goalCampaignTableStopReleaseCheck(mixed.w2.store, mixed.p2)).ok, false);
});

// --- the observation itself, on run folders shaped like a5 s018 (copied receipt fields; no content) ---
const S018_ROOT_RECEIPT = { schema: 'goal-request-reservation-v1', id: 'x:1', commitment: 'e'.repeat(64), authority: 'c'.repeat(64), phase: 'settled',
  countingLevel: 'stream-call', countingNote: 'Counted once per SDK stream call; provider-internal retries are not visible at this level.', usage: { tokens: 7152, cacheRead: 0 } };
const S018_PAID_RECEIPT_OLD = { schema: 'goal-request-reservation-v1', id: 'y:1', commitment: 'f'.repeat(64), authority: '8'.repeat(64), phase: 'unknown',
  countingLevel: 'stream-call', countingNote: S018_ROOT_RECEIPT.countingNote, usage: { tokens: 0, cacheRead: 0 },
  providerError: 'Sticky-balanced routing is waiting for current OAuth quota snapshots' };
function runFolder(paidReceipts, { rootReceipt = S018_ROOT_RECEIPT, extra } = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kf-run-'))), runId = 'workflow_kf_s018';
  const dir = join(cwd, '.pi', 'workflows', runId);
  const task = (id, receipts) => {
    mkdirSync(join(dir, 'tasks', id, 'artifacts', 'request-reservations'), { recursive: true });
    receipts.forEach((r, i) => writeFileSync(join(dir, 'tasks', id, 'artifacts', 'request-reservations', `${sha(id + i)}.json`), JSON.stringify(r)));
  };
  task('task-1', [rootReceipt]); mkdirSync(join(dir, 'tasks', 'task-2', 'artifacts', 'goal-live'), { recursive: true }); task('task-3', paidReceipts);
  mkdirSync(join(dir, 'dynamic'), { recursive: true });
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ runId, status: 'failed', tasks: [
    { taskId: 'task-1', kind: 'single', stageId: 'goal.$rootPlanner', status: 'completed' },
    { taskId: 'task-2', kind: 'goal', stageId: 'goal', status: 'skipped', statusDetail: 'skipped_after_dependency_failure' },
    { taskId: 'task-3', kind: 'dynamic-agent', stageId: 'goal', status: 'failed', statusDetail: 'launch_failed' }] }));
  extra?.(dir);
  return { cwd, runId };
}
test('KF-C5: unsent-only observation: new s018-shaped receipts (sentCount 0) yes; old receipt (no sentCount), any send, root UNKNOWN, goal-paid no', async () => {
  const unsentSettled = { ...S018_PAID_RECEIPT_OLD, phase: 'settled', unsent: 'pre-send-rejection', sentCount: 0 };
  const lastUnknown = { ...S018_PAID_RECEIPT_OLD, sentCount: 0, reissue: 4 };
  const yes = async (...a) => { const r = runFolder(...a); return c.goalCampaignUnsentOnlyFailure(r.cwd, r.runId); };
  assert.equal(await yes([unsentSettled, unsentSettled, unsentSettled, unsentSettled, lastUnknown]), true, 'all re-issues unsent');
  assert.equal(await yes([lastUnknown]), true);
  assert.equal(await yes([S018_PAID_RECEIPT_OLD]), false, 'the real s018 receipt has no observed sent count');
  assert.equal(await yes([unsentSettled, { ...lastUnknown, sentCount: 1 }]), false, 'one send observed');
  assert.equal(await yes([unsentSettled, { ...S018_ROOT_RECEIPT, sentCount: 0 }]), false, 'a completed paid frame is not unsent-only');
  assert.equal(await yes([lastUnknown], { rootReceipt: { ...S018_ROOT_RECEIPT, phase: 'unknown' } }), false);
  assert.equal(await yes([lastUnknown], { extra: dir => mkdirSync(join(dir, 'tasks', 'task-3', 'goal-paid')) }), false);
  assert.equal(await yes([lastUnknown], { extra: dir => mkdirSync(join(dir, 'goal-native-x')) }), false);
  assert.equal(await yes([]), false, 'no receipt at all');
});
