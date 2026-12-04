// KF (a5 s018): continuation release and v4 restart for a run whose only failure is provably unsent Goal requests
// (every receipt sentCount 0); refused for any observed send and for receipts without sentCount. Offline fakes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { staleGoal } from './helpers/ki-stale-goal.mjs';
const U = process.env.KF_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
process.env.PI_CODING_AGENT_DIR ??= realpathSync(mkdtempSync(join(tmpdir(), 'kb-agent-')));
globalThis.fetch = async () => { throw new Error('KB test: network refused'); };
const c = await import(U + 'goal-campaign.js');
const { compileScienceShardTableV1 } = await import(U + 'goal-execution-science-shard-table.js');
const { parseGoalWorkflowSpec } = await import(U + 'goal-workflow-schema.js');
const { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } = await import(U + 'execution-profile.js');
const { goalInvocationRequest } = await import(U + 'goal-workflow-generated-template.js');
const { goalResumeBlocker } = await import(U + 'goal-workflow-commands.js');
const { acquireRunFileLease, setRunLeaseTestHooksForTests } = await import(U + 'store.js');

// Simulate an old Pi whose ordinary recovery predates the campaign-shard veto.
// Keep exercising the shared on-disk lease and winner CAS, not a production bypass.
const legacyClaimSource = `async (unit, cwd, id) => {
  const { acquireRunFileLease } = await import(unit + 'store.js');
  const { commitGoalRecoveryWinner } = await import(unit + 'goal-recovery-winner.js');
  const { assertGoalCampaignInterruptionNotReleased } = await import(unit + 'goal-campaign.js');
  const lease = await acquireRunFileLease(cwd, id, 'goal-recovery', 0);
  if (!lease) throw new Error('legacy fixture: recovery lease busy');
  return { ...lease, assertCanPublish: async successorRunId => {
    await lease.assertOwner();
    await assertGoalCampaignInterruptionNotReleased(cwd, id);
    if (successorRunId) await commitGoalRecoveryWinner(cwd, id, { kind: 'ordinary', successorRunId }, lease.assertOwner);
  } };
}`;
const legacyClaim = new Function(`return (${legacyClaimSource});`)();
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
function port(store, plan, live, outcome, started, clock, writer = c) {
  return { currentBindingSha256: live, idles: [],
    async start(shard, authority) {
      const d = parseGoalWorkflowSpec(definitionFor(shard.index));
      if (!await writer.goalCampaignRunConfirm(store(), shard, plan.tableId, live)(envelope(d, goalInvocationRequest(d, c.goalCampaignShardRequest(plan.tableId, shard)))))
        throw new Error('consent not given');
      if (!await writer.goalCampaignRunConsented(store(), shard)) throw new Error('not consented');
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
async function workers(runs, rule, n = 2, writer = c, kV2 = []) {
  const plan = await c.readGoalCampaignPlan(makePlan(runs));
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kb-cwd-')));
  const infraRestart = rule === 'v4' ? c.goalCampaignInfraRestartRuleV4(plan) : rule === 'v3' ? c.goalCampaignInfraRestartRuleV3(plan) : c.goalCampaignInfraRestartRuleV2(plan);
  const ws = [];
  for (let k = 1; k <= n; k++) {
    const terms = { ...baseTerms, infraRestart, unknownTrials: (kV2.includes(k) ? c.goalCampaignUnknownTrialRuleV2(plan) : c.goalCampaignUnknownTrialRule(plan)) ?? undefined,
      ...(n > 1 ? { partition: c.goalCampaignPartition(k, n) } : {}) };
    const w = { k, terms, live: () => writer.goalCampaignBindingNow(plan.planPath, w.terms) };
    w.store = await writer.createGoalCampaign(cwd, plan, terms, 1);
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

const interrupted = { status: 'interrupted', requests: null, settledCostMicros: null };
async function staleResult(t, { n = 3, rule = 'v4', runs = n, previous = 0, beforeStop, rootInterrupted = false,
  writer = c, engine = U, index = 1, kV2 = [], deferStop = false, fixedId } = {}) {
  const f = await workers(runs, rule, n, writer, kV2), { plan, cwd, ws: [w] } = f;
  t.after(() => { rmSync(cwd, { recursive: true, force: true }); rmSync(join(plan.planPath, '..'), { recursive: true, force: true }); });
  const clock = { t: 10_000_000 }, started = [], now = () => clock.t;
  const p = port(() => w.store, plan, () => w.live(), (i, a) => i === index && a < previous ? ORCH : i === index && a === previous ? interrupted : OK, started, clock, writer);
  if (fixedId) {
    const start = p.start;
    p.start = async (shard, authority) => {
      const id = await start(shard, authority);
      if (shard.index !== index || (authority.attempt ?? 0) !== previous) return id;
      outcomes.set(fixedId, outcomes.get(id)); return fixedId;
    };
  }
  for (let i = 1; i < index; i += n) assert.equal((await writer.stepGoalCampaign(w.store, p, now)).index, i);
  for (let a = 0; a < previous; a++) {
    assert.equal((await writer.stepGoalCampaign(w.store, p, now)).status, 'infra-failed');
    clock.t += w.terms.infraRestart.backoffMs[a];
  }
  assert.deepEqual(await writer.stepGoalCampaign(w.store, p, now), { kind: 'paused' });
  const id = (await w.store.readLedger()).runs[index - 1].goalRunId;
  const dir = join(cwd, '.pi', 'workflows', id);
  const run = await staleGoal(engine, cwd, id, rootInterrupted);
  const save = () => writeFileSync(join(dir, 'run.json'), JSON.stringify(run));
  // A worker PID observed by the SDK may remain after terminal materialization (as in live run 64).
  for (const task of run.tasks) if (task.kind !== 'goal' && task.pid === undefined) task.pid = 4242;
  save();
  const fallback = p.observe;
  p.observe = async runId => {
    if (runId !== id) return fallback(runId);
    const proof = await c.goalCampaignOrchestrationFailureProof(cwd, runId);
    return proof === 'retry' ? { ...interrupted, interruptedProofRetry: true } : { ...interrupted, orchestrationOnly: proof };
  };
  let blocked;
  p.resumeInPlace = async runId => { blocked = runId === id && await goalResumeBlocker(cwd, run); return false; };
  await beforeStop?.({ ...f, now, clock, started });
  const journal = () => journalOf(cwd, plan);
  const stop = async () => {
    assert.equal(await writer.confirmGoalCampaignResume(w.store, p, async () => true), 'resumed');
    assert.deepEqual(await writer.stepGoalCampaign(w.store, p, now), { kind: 'stopped', reason: 'interrupted' });
    assert.equal(blocked, 'a worker ended on its own while the Goal was stopping');
    const ledger = await w.store.readLedger();
    assert.deepEqual([ledger.state, ledger.stopReason, ledger.runs[index - 1].status], ['stopped', 'interrupted', 'interrupted']);
    assert.ok(journal().some(e => e.type === 'run' && e.status === 'interrupted' && e.goalRunId === id));
    if (n !== 1) assert.ok(journal().some(e => e.type === 'settling' && e.goalRunId === id));
  };
  if (!deferStop) await stop();
  const check = (worker = w, port = p) => c.goalCampaignTableStopReleaseCheck(worker.store, port);
  const nextTerms = (check, worker = w) => ({ ...worker.terms, interruptedReleaseStopSeq: check.plan.stopSeq });
  const release = (terms, worker = w, port = p) => c.continueGoalCampaignAfterTableStop(cwd, plan, terms, now(), worker.store, port, 'offline fixture');
  const reopen = async () => {
    w.store = await c.openGoalCampaign(cwd, w.store.campaignId);
    assert.equal((await c.verifyGoalCampaignLedger(w.store, p)).kind, 'verified');
  };
  const peerPort = peer => port(() => peer.store, plan, () => peer.live(), () => OK, started, clock);
  const view = () => c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  return { ...f, w, p, now, id, clock, started, check, nextTerms, release, reopen, dir, run, save, journal, peerPort, view, stop };
}

test('interrupted release: stale result, pause, resume refusal and stop; v3 refuses and v4 needs pre-paid proof', async t => {
  const old = await staleResult(t, { rule: 'v3' });
  assert.match((await old.check()).reason, /campaign is stopped \(interrupted\)/);
  const f = await staleResult(t);
  assert.deepEqual((await f.check()).plan.interruptedBeforePaid, { tableRestart: 1 });
  for (const mark of ['goal-native-control', 'goal-native-session-test', 'paid-frames', 'tasks/task-2/goal-paid', 'tasks/task-3/goal-paid-unknown']) {
    const path = join(f.dir, mark); mkdirSync(path, { recursive: true });
    assert.match((await f.check()).reason, /a paid frame may have been sent/, mark);
    rmSync(path, { recursive: true });
  }
  const policy = f.run.tasks.find(task => task.specId === 'goal.main');
  assert.ok(policy.startedAt);
  assert.deepEqual(policy.dependsOn, ['goal.result']);
  const result = f.run.tasks.find(task => task.specId === 'goal.result');
  const { readDynamicEvents } = await import(U + 'dynamic-events.js');
  const events = await readDynamicEvents(f.cwd, f.id);
  assert.deepEqual(events.map(e => [e.type, e.controllerSpecId, e.payload.taskId]), [['task.generated', 'goal.main', result.specId]]);
  assert.equal(JSON.parse(readFileSync(join(f.dir, 'tasks', result.taskId, 'result.json'))).failureKind, 'stale');
  const generation = policy.goalRoot.generations[0];
  policy.goalRoot.generations.push({ ...generation, generation: 1 }); f.save();
  assert.equal((await f.check()).ok, false);
  policy.goalRoot.generations.pop(); f.save();
  const observe = f.p.observe;
  f.p.observe = async () => ({ ...interrupted, unsentOnly: true });
  assert.equal((await f.check()).ok, false, 'zero sends are not proof the lane never began');
  assert.equal(f.journal().some(e => e.type === 'table-stop-release'), false);
  f.p.observe = async () => ({ ...interrupted, orchestrationOnly: true, knownPaidMicros: 1 });
  assert.equal((await f.check()).ok, false);
  f.p.observe = observe;
  await assert.rejects(f.release(f.w.terms), /bind this stop/);
  await assert.rejects(f.release({ ...f.nextTerms(await f.check()), stopLineMicros: f.w.terms.stopLineMicros + 1 }), /keep the sealed/);
  assert.equal(f.journal().some(e => e.type === 'table-stop-release'), false);
});

test('KI-R3-01: a sibling between directory creation and run.json is retryable, not tampering', async t => {
  const f = await staleResult(t);
  const terms = f.nextTerms(await f.check());
  const child = await f.release(terms);
  const reopened = await c.openGoalCampaign(f.cwd, child.campaignId);
  const sibling = join(f.cwd, '.pi', 'workflows', 'workflow_sibling_publishing');
  mkdirSync(sibling);
  const file = join(reopened.dir, 'ledger.json'), before = readFileSync(file), journal = f.journal(), starts = [...f.started];
  assert.equal((await c.verifyGoalCampaignLedger(reopened, f.p)).kind, 'retry');
  assert.equal(await c.confirmGoalCampaignResume(reopened, f.p, () => assert.fail('no prompt while unreadable')), 'retry');
  await assert.rejects(c.stepGoalCampaign(reopened, f.p, f.now), /inventory.*try again/);
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(f.journal(), journal);
  assert.deepEqual(f.started, starts);
  writeFileSync(join(sibling, 'run.json'), JSON.stringify({ schemaVersion: 1, runId: 'workflow_sibling_publishing' }));
  assert.equal((await c.verifyGoalCampaignLedger(reopened, f.p)).kind, 'verified');
});

test('KI-R3-02: ordinary recovery and KI share the original lease; published KI redirects recovery', async t => {
  const f = await staleResult(t);
  const { claimWorkflowGoalRecovery, planWorkflowGoalRecovery } = await import(U + 'goal-workflow-recovery.js');
  const terms = f.nextTerms(await f.check());
  await assert.rejects(claimWorkflowGoalRecovery(f.cwd, f.id), /is a shard of campaign/);
  const ordinary = await acquireRunFileLease(f.cwd, f.id, 'goal-recovery', 0);
  assert.ok(ordinary, 'model an older Pi holding the original recovery lease');
  try { await assert.rejects(f.release(terms), /ordinary Goal recovery is in progress/); }
  finally { await ordinary.release(); }
  assert.equal(f.journal().some(e => e.type === 'table-stop-release'), false);
  const child = await f.release(terms);
  const expected = new RegExp(`resume campaign successor ${child.campaignId}`);
  await assert.rejects(claimWorkflowGoalRecovery(f.cwd, f.id), expected);
  await assert.rejects(planWorkflowGoalRecovery(f.cwd, f.id, () => false), expected);
  assert.equal(f.started.length, 1);
});

for (const cancelFirst of [true, false]) test(`REV-01: ${cancelFirst ? 'cancel during final KI observation' : 'KI commits before cancel'}`, async t => {
  const f = await staleResult(t, { runs: 6 });
  const source = f.w.store, reopened = await c.openGoalCampaign(f.cwd, source.campaignId);
  const { workflowGoalCampaignCommand } = await import(U + 'extension.js');
  const notices = [], ctx = { cwd: f.cwd, hasUI: true, ui: { notify: text => notices.push(text) } };
  const cancel = () => workflowGoalCampaignCommand(`cancel ${source.campaignId}`, ctx, {}, { runtime: {} });
  const terms = f.nextTerms(await f.check());
  const before = f.journal(), sourceLedger = readFileSync(join(source.dir, 'ledger.json'));
  const lock = join(f.dir, 'goal-recovery.lock');
  const observed = Promise.withResolvers(), proceed = Promise.withResolvers();
  const start = [...f.started];
  const p = { ...f.p, async observe(id) {
    const result = await f.p.observe(id);
    if (id === f.id && existsSync(lock)) { observed.resolve(); await proceed.promise; }
    return result;
  } };
  const publication = f.release(terms, f.w, p);
  try {
    await Promise.race([observed.promise, publication.then(() => assert.fail('did not hold at final KI observation'))]);
    if (cancelFirst) await cancel();
  } finally { proceed.resolve(); }
  if (cancelFirst) {
    await assert.rejects(publication, /was cancelled/);
    assert.equal((await reopened.readControl()).cancel, true);
    assert.match(notices[0], /Cancellation recorded/);
    assert.equal(await c.goalCampaignSuccessor(reopened), null);
    assert.deepEqual(f.journal(), before);
    assert.deepEqual(readFileSync(join(source.dir, 'ledger.json')), sourceLedger);
  } else {
    const child = await publication;
    await assert.rejects(cancel(), new RegExp(`cancel was not applied:.*${child.campaignId}`));
    assert.deepEqual(notices, []);
    assert.equal((await reopened.readControl()).cancel, false);
    await (await c.openGoalCampaign(f.cwd, child.campaignId)).requestControl('cancel');
    assert.deepEqual(await c.stepGoalCampaign(child, f.p, f.now), { kind: 'stopped', reason: 'cancelled' });
  }
  assert.deepEqual(f.started, start);
});

for (const cancelFirst of [true, false]) test(`R2-01: KI child ${cancelFirst ? 'cancel wins' : 'approval wins before Goal ID'}`, { timeout: 10000 }, async t => {
  const f = await staleResult(t, { n: 1, runs: 3 });
  const terms = f.nextTerms(await f.check());
  const child = await f.release(terms);
  const live = () => c.goalCampaignBindingNow(f.plan.planPath, terms);
  const { workflowGoalCampaignCommand } = await import(U + 'extension.js');
  const notices = [], ctx = { cwd: f.cwd, hasUI: true, ui: { notify: text => notices.push(text) } };
  const cancel = () => workflowGoalCampaignCommand(`cancel ${child.campaignId}`, ctx, {}, { runtime: {} });
  const pending = Promise.withResolvers(), proceed = Promise.withResolvers();
  const workflows = join(f.cwd, '.pi', 'workflows');
  const fakeRun = join(workflows, 'workflow_fake_shard_2');
  const p = { ...f.p, currentBindingSha256: live,
    async start(shard) {
      assert.equal(shard.index, 2, 'another shard does not inherit the backoff');
      const d = parseGoalWorkflowSpec(definitionFor(shard.index));
      const confirm = c.goalCampaignRunConfirm(child, shard, f.plan.tableId, async () => {
        if (cancelFirst) { pending.resolve(); await proceed.promise; }
        return live();
      });
      if (!await confirm(envelope(d, c.goalCampaignInvocationRequest(d, f.plan.tableId, shard)))) throw new Error('no consent');
      if (!cancelFirst) { pending.resolve(); await proceed.promise; }
      mkdirSync(fakeRun); writeFileSync(join(fakeRun, 'run.json'), '{}');
      f.started.push('fake dispatch');
      return 'workflow_fake_shard_2';
    }, async wait() { return OK; },
  };
  const running = c.stepGoalCampaign(child, p, f.now);
  try {
    await Promise.race([pending.promise, running.then(() => assert.fail('did not reach the approval boundary'))]);
    assert.equal((await child.readLedger()).runs[1].status, 'starting');
    assert.equal(existsSync(join(fakeRun, 'run.json')), false);
    await cancel();
    assert.match(notices[0], /Cancellation recorded.*no further run approvals/);
    if (cancelFirst) assert.doesNotMatch(notices[0], /Already approved/);
    else assert.match(notices[0], /Already approved shard\(s\) 2 had no Goal run ID.*may still start or dispatch/);
  } finally { proceed.resolve(); }
  assert.deepEqual(await running, { kind: 'stopped', reason: 'cancelled' });
  assert.equal(existsSync(join(child.dir, 'runs', '2.consent.json')), !cancelFirst);
  assert.equal(existsSync(join(fakeRun, 'run.json')), !cancelFirst);
  assert.equal(f.started.length, cancelFirst ? 1 : 2);
});

for (const concurrency of [1, 2]) for (const cancelFirst of [true, false])
  test(`R3-01: ${concurrency === 1 ? 'serial' : 'parallel'} in-place resume, ${cancelFirst ? 'cancel first' : 'reset first'}`, { timeout: 10000 }, async t => {
    const path = makePlan(1), original = await c.readGoalCampaignPlan(path);
    // Exercise the retained in-process parallel runner without changing the live plan loader's JP restriction.
    const plan = { ...original, concurrency };
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'campaign-resume-order-')));
    t.after(() => { rmSync(cwd, { recursive: true, force: true }); rmSync(join(path, '..'), { recursive: true, force: true }); });
    const store = await c.createGoalCampaign(cwd, plan, baseTerms, 1);
    const live = async () => store.consent.bindingSha256;
    const held = { status: 'interrupted', requests: null, settledCostMicros: null };
    const p = port(() => store, plan, live, () => held, [], { t: 10 });
    assert.equal((await c.runGoalCampaign(store, p)).kind, 'paused');
    const id = (await store.readLedger()).runs[0].goalRunId;
    const dir = join(cwd, '.pi', 'workflows', id), record = join(dir, 'run.json');
    const stop = join(dir, 'stop-intent.json');
    mkdirSync(dir, { recursive: true });
    const save = status => writeFileSync(record, JSON.stringify({ schemaVersion: 1, cwd, runId: id,
      goalParticipation: { schemaVersion: 1, goalPaths: ['goal'], resumeRequired: false },
      tasks: [{ taskId: 't', specId: 'goal.main', kind: 'goal', status }] }));
    save('interrupted');
    const { workflowGoalCampaignCommand } = await import(U + 'extension.js');
    const notices = [], ctx = { cwd, hasUI: true, ui: { notify: text => notices.push(text) } };
    const ready = Promise.withResolvers(), proceed = Promise.withResolvers();
    let resets = 0, dispatches = 0;
    const resumed = c.runGoalCampaign(store, { ...p,
      start() { assert.fail('must not start a new Goal'); },
      async resumeInPlace(runId, commitReset) {
        assert.equal(runId, id);
        if (cancelFirst) { ready.resolve(); await proceed.promise; }
        await commitReset(async () => { resets++; save('pending'); });
        if (!cancelFirst) { ready.resolve(); await proceed.promise; }
        if (!existsSync(stop)) dispatches++;
        return true;
      },
    });
    try {
      await Promise.race([ready.promise, resumed.then(() => assert.fail('did not reach the reset boundary'))]);
      await workflowGoalCampaignCommand(`cancel ${store.campaignId}`, ctx, {}, { runtime: {} });
      assert.match(notices.at(-1), /no further run approvals/);
      assert.doesNotMatch(notices.at(-1), /had no Goal run ID/);
      if (cancelFirst) assert.doesNotMatch(notices.at(-1), /Stop requested/);
      else {
        assert.match(notices.at(-1), new RegExp(`Stop requested for Goal\\(s\\) ${id}.*resuming in place`));
        assert.equal(JSON.parse(readFileSync(stop)).runId, id);
      }
    } finally { proceed.resolve(); }
    assert.deepEqual(await resumed, { kind: 'stopped', reason: 'cancelled' });
    assert.equal(resets, cancelFirst ? 0 : 1);
    assert.equal(dispatches, 0);
    assert.equal((await store.readLedger()).runs[0].goalRunId, id);
  });

test('R3-03: serial and parallel Run consent show the same cancel boundary', async t => {
  const path = makePlan(2), plan = await c.readGoalCampaignPlan(path);
  t.after(() => rmSync(join(path, '..'), { recursive: true, force: true }));
  for (const concurrency of [1, 2]) {
    const text = c.formatGoalCampaignConsent({ ...plan, concurrency }, baseTerms, 1000);
    assert.match(text, /cancel: blocks further run approvals, including in-place resumes/);
    assert.match(text, /already approved run without a Goal run ID may still start or dispatch requests within its existing request ceiling/);
    assert.match(text, /Once the Goal run ID is known, Pi requests a stop/);
  }
});

test('R2-03: actual CLI cancels a release with no intent and does not prompt for Run', async t => {
  const f = await staleResult(t, { n: 1, runs: 3 });
  const source = f.w.store, terms = f.nextTerms(await f.check());
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file.endsWith(`/continuations/${source.campaignId}.json`)) throw new Error('cut before intent');
  } });
  try { await assert.rejects(f.release(terms), /cut before intent/); }
  finally { setRunLeaseTestHooksForTests(); }
  const { workflowGoalCampaignCommand } = await import(U + 'extension.js');
  const notices = [], unexpected = () => assert.fail('cancelling must not ask for Run');
  const ctx = { cwd: f.cwd, hasUI: true, mode: 'tui', ui: { notify: text => notices.push(text), select: unexpected, custom: unexpected } };
  await workflowGoalCampaignCommand(`cancel ${source.campaignId}`, ctx, {}, { runtime: {} });
  assert.match(notices[0], /Cancellation recorded.*restart release stays on hold; no successor can start/);
  // Recovering publication directly or retrying the Run route cannot bypass the durable cancel.
  await f.reopen();
  assert.equal((await f.w.store.readControl()).cancel, true);
  assert.equal(await c.recoverGoalCampaignContinuation(f.w.store), null);
  await assert.rejects(f.release(terms), /campaign was cancelled/);
  assert.deepEqual((await f.view()).pendingPublications, [1]);
  assert.equal(await c.goalCampaignSuccessor(f.w.store), null);
  assert.equal(f.started.length, 1);
});

for (const kiStale of [true, false]) test(`R2-04: ${kiStale ? 'KI' : 'ordinary'} loses after its final winner-link check`, { timeout: 15000 }, async t => {
  const f = await staleResult(t, { n: 1 });
  const { runWorkflowSpec, setDynamicControllerHooksForTests } = await import(U + 'engine.js');
  const terms = f.nextTerms(await f.check());
  const spec = join(f.cwd, 'offline.json');
  writeFileSync(spec, JSON.stringify({ schemaVersion: 1, name: 'offline', artifactGraph: { stages: [{ id: 'main', type: 'single', prompt: 'Never call a model' }] } }));
  const ordinary = async () => {
    const claim = await legacyClaim(U, f.cwd, f.id);
    try {
      return await runWorkflowSpec(spec, f.cwd, { task: 'offline', launchSignal: claim.signal,
        beforeGoalRecoveryPublication: claim.assertCanPublish });
    } finally { await claim.release(); }
  };
  const paused = Promise.withResolvers(), proceed = Promise.withResolvers();
  const winnerFile = join(f.cwd, '.pi', 'workflow-goal-recovery-winners', `${f.id}.json`);
  const workflows = join(f.cwd, '.pi', 'workflows');
  let dispatches = 0, first = true;
  setDynamicControllerHooksForTests({ onSchedulerObservation({ phase }) {
    if (phase === 'pre-schedule') { dispatches++; throw new Error('offline fake dispatch'); }
  } });
  setRunLeaseTestHooksForTests({ async onExclusiveLinkReady({ file }) {
    if (first && file === winnerFile) { first = false; paused.resolve(); await proceed.promise; }
  } });
  const stale = kiStale ? f.release(terms) : ordinary();
  let held, pending;
  try {
    await Promise.race([paused.promise, stale.then(() => assert.fail('never reached final winner-link check'))]);
    assert.equal(existsSync(winnerFile), false);
    // Deterministically replace the stale lease after its last check, without inspecting other processes.
    rmSync(join(f.dir, 'goal-recovery.lock'));
    if (kiStale) await assert.rejects(ordinary(), /offline fake dispatch/);
    else {
      pending = readdirSync(workflows).find(name => name !== f.id && name.startsWith('workflow_'));
      assert.ok(pending);
      // The real KI proof correctly refuses unresolved directories. Model the
      // ordinary launch being invisible until its staged publication resumes.
      held = join(f.cwd, 'staged-run');
      renameSync(join(workflows, pending), held);
      await f.release(terms);
    }
    const winner = JSON.parse(readFileSync(winnerFile));
    assert.equal(winner.kind, kiStale ? 'ordinary' : 'campaign');
  } finally {
    if (held) renameSync(held, join(workflows, pending));
    proceed.resolve();
    try { await assert.rejects(stale, /already reserved ordinary recovery|pending campaign restart/); }
    finally { setRunLeaseTestHooksForTests(); setDynamicControllerHooksForTests(); }
  }
  assert.equal(f.journal().filter(e => e.type === 'table-stop-release').length, kiStale ? 0 : 1);
  assert.equal(f.journal().filter(e => e.type === 'retire').length, kiStale ? 0 : 1);
  assert.equal(readdirSync(workflows).filter(id => id !== f.id && existsSync(join(workflows, id, 'run.json'))).length, kiStale ? 1 : 0);
  assert.equal(dispatches, kiStale ? 1 : 0);
  assert.equal(f.started.length, 1);
});

test('REV-03: lost KI recovery lease at the release link vetoes the release', async t => {
  const f = await staleResult(t, { n: 1 });
  const terms = f.nextTerms(await f.check());
  const boundary = `${String(f.journal().length + 1).padStart(8, '0')}.json`;
  const lock = join(f.dir, 'goal-recovery.lock');
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file.endsWith(`/entries/${boundary}`)) rmSync(lock);
  } });
  try { await assert.rejects(f.release(terms), /lease|lock|owner/i); }
  finally { setRunLeaseTestHooksForTests(); }
  assert.equal(f.journal().some(e => e.type === 'table-stop-release'), false);
  assert.equal(await c.goalCampaignSuccessor(f.w.store), null);
  assert.equal(f.started.length, 1);
});

test('REV-03: reclaimed ordinary recovery cannot publish run.json after KI wins', { timeout: 20_000 }, async t => {
  const f = await staleResult(t, { n: 1 });
  // Block the original launcher at the real first-rename boundary. Keep its own
  // heartbeat stopped at the test hook without interrupting any other process.
  const script = `
    const [unit, cwd, id, spec] = process.argv.slice(1);
    const legacyClaim = (${legacyClaimSource});
    const { runWorkflowSpec, setDynamicControllerHooksForTests } = await import(unit + 'engine.js');
    const { setRunLeaseTestHooksForTests } = await import(unit + 'store.js');
    globalThis.fetch = () => { throw new Error('network forbidden'); };
    const continueLaunch = new Promise(r => process.once('message', r));
    const claim = await legacyClaim(unit, cwd, id);
    let held = false;
    setDynamicControllerHooksForTests({ onSchedulerObservation() { throw new Error('unexpected scheduler dispatch'); } });
    setRunLeaseTestHooksForTests({ onBeforeHeartbeat({ name, initial }) {
      if (name === 'goal-recovery' && !initial) return continueLaunch;
    }, async onBeforeAtomicRename({ file }) {
      if (!held && file.endsWith('/run.json')) { held = true; process.send({ stage: 'at first rename', file }); await continueLaunch; }
    } });
    try {
      await runWorkflowSpec(spec, cwd, { task: 'offline', launchSignal: claim.signal,
        beforeGoalRecoveryPublication: claim.assertCanPublish });
      process.send('published');
    } catch (e) { process.send(String(e)); }
    finally { await claim.release(); process.disconnect(); }
  `;
  const spec = join(f.cwd, 'offline.json');
  writeFileSync(spec, JSON.stringify({ schemaVersion: 1, name: 'offline', artifactGraph: { stages: [{ id: 'main', type: 'single', prompt: 'Never dispatch' }] } }));
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, U, f.cwd, f.id, spec], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const closed = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null) child.kill(); await closed; });
  const [at] = await once(child, 'message');
  assert.equal(at.stage, 'at first rename', String(at));
  // A not-yet-published workflow directory is normally visible to KI's proof,
  // so stage its name away to model a stalled launcher without a published run.
  const workflows = join(f.cwd, '.pi', 'workflows');
  const pending = readdirSync(workflows).find(name => name !== f.id && name.startsWith('workflow_'));
  assert(pending);
  assert.equal(at.file, join(workflows, pending, 'run.json'));
  const held = join(f.cwd, 'held-run');
  renameSync(join(workflows, pending), held);
  const lock = join(f.dir, 'goal-recovery.lock');
  const old = new Date(Date.now() - 120_000); utimesSync(lock, old, old);
  const check = await f.check(), realNow = Date.now;
  try {
    Date.now = () => realNow() + 8 * 24 * 60 * 60_000;
    await f.release(f.nextTerms(check));
    assert.equal(existsSync(lock), false, 'KI reclaimed and released the original lock');
  } finally {
    Date.now = realNow;
    renameSync(held, join(workflows, pending));
  }
  const result = once(child, 'message'); child.send('continue');
  assert.match((await result)[0], /lock|lease|owner/i);
  await closed;
  assert.equal(existsSync(join(workflows, pending)), false);
  assert.equal(f.journal().filter(e => e.type === 'table-stop-release').length, 1);
  assert.equal(f.started.length, 1);
});

test('KI-R4-01: terminal setup proof also accepts a worker with no observed PID', async t => {
  const f = await staleResult(t);
  for (const task of f.run.tasks) delete task.pid;
  f.save();
  assert.equal((await f.check()).ok, true);
});

test('interrupted release: two peers (paused and table-stopped) adopt one published restart; consent shows cost, caps and no K', async t => {
  const f = await staleResult(t, { runs: 51 }), [, paused, stopped] = f.ws;
  const pp = f.peerPort(paused), sp = f.peerPort(stopped);
  await paused.store.requestControl('pause');
  assert.deepEqual(await c.stepGoalCampaign(paused.store, pp, f.now), { kind: 'paused' });
  assert.deepEqual(await c.stepGoalCampaign(stopped.store, sp, f.now), { kind: 'stopped', reason: 'table-stopped' });
  assert.match((await f.check(stopped, sp)).reason, /only the stopping worker/);
  const check = await f.check();
  const header = c.formatGoalCampaignContinuation(f.w.store, await f.w.store.readLedger(), await f.view(), check.plan, f.w.terms.infraRestart, 1000);
  assert.match(header, /interrupted before the paid lane/);
  assert.match(header, /Goal-work worst charge: \$0\.25.*\(K\) used/);
  assert.match(header, /shard restart 1\/3; table restart 1\/10/);
  assert.match(header, /another shard may start immediately, without this backoff/);
  const terms = f.nextTerms(check), ownerId = f.w.store.campaignId;
  f.w.store = await f.release(terms); f.w.terms = terms;
  assert.notEqual(ownerId, f.w.store.campaignId);
  for (const [peer, p] of [[paused, pp], [stopped, sp]]) {
    const adoption = await f.check(peer, p);
    assert.equal(adoption.plan.alreadyReleased, true);
    const nt = f.nextTerms(adoption, peer);
    peer.store = await f.release(nt, peer, p); peer.terms = nt;
    assert.deepEqual((await peer.store.readLedger()).runs[0], { index: 1, status: 'pending' });
    assert.equal((await c.stepGoalCampaign(peer.store, p, f.now)).status, 'achieved');
  }
  const ledger = await f.w.store.readLedger();
  assert.equal(ledger.settledCostMicros, terms.infraRestart.chargeMicros);
  assert.deepEqual(ledger.runs[0].restarts.map(r => [r.goalRunId, r.notBefore]), [[f.id, f.now() + 60_000]]);
  assert.equal(f.journal().filter(e => e.type === 'table-stop-release').length, 1);
  assert.equal(c.goalCampaignUnknownTrialCount(f.journal()), 0);
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(f.cwd, f.w.store.campaignId), f.p)).kind, 'verified');
  f.clock.t += 60_000;
  assert.deepEqual(await c.stepGoalCampaign(f.w.store, f.p, f.now), { kind: 'ran', index: 1, status: 'achieved' });
  assert.ok(f.started.some(s => s.startsWith('1:1@')));
});

for (const stage of ['before release', 'before intent', 'publishing']) test(`interrupted release: serial retry ${stage}`, async t => {
  const f = await staleResult(t, { n: 1, previous: 1 });
  const check = await f.check(), terms = f.nextTerms(check);
  const journal = join(f.cwd, '.pi', 'workflow-campaign-journal', `table-${f.plan.tableSha256}`);
  const id = `campaign-${f.plan.tableId}-${c.goalCampaignBinding(f.plan, terms).bindingSha256.slice(0, 12)}`;
  const file = stage === 'before release' ? join(journal, 'entries', `${String(f.journal().length + 1).padStart(8, '0')}.json`)
    : stage === 'before intent' ? join(journal, 'continuations', `${f.w.store.campaignId}.json`) : join(f.w.store.dir, '..', id, 'ledger.json');
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink(args) { if (args.file === file) throw Object.assign(new Error('fixture ENOSPC'), { code: 'ENOSPC' }); } });
  try { await assert.rejects(f.release(terms), { code: 'ENOSPC' }); } finally { setRunLeaseTestHooksForTests(); }
  assert.deepEqual((await f.view()).pendingPublications, stage === 'before release' ? [] : [1]);
  if (stage === 'publishing') {
    f.w.store = await c.recoverGoalCampaignContinuation(await c.openGoalCampaign(f.cwd, f.w.store.campaignId)); f.w.terms = terms;
    await assert.rejects(c.stepGoalCampaign(f.w.store, f.p, () => f.now() + 300_000), /needs Run consent/);
    assert.equal(await c.confirmGoalCampaignResume(f.w.store, f.p, async () => true), 'resumed');
  } else {
    await f.reopen();
    assert.equal((await f.check()).plan.alreadyReleased, stage !== 'before release');
    f.w.store = await f.release(terms); f.w.terms = terms;
  }
  const end = (await f.w.store.readLedger()).runs[0].restarts.at(-1).notBefore;
  assert.equal(end, f.now() + 300_000);
  assert.equal((await c.stepGoalCampaign(f.w.store, f.p, () => end - 1)).kind, 'waiting');
  f.clock.t = end;
  assert.deepEqual(await c.stepGoalCampaign(f.w.store, f.p, f.now), { kind: 'ran', index: 1, status: 'achieved' });
  const view = await f.view();
  assert.deepEqual([view.restarts, view.tableStop, view.pendingPublications], [2, null, []]);
});

test('interrupted release: does not exceed three restarts of a shard', async t => {
  const f = await staleResult(t, { n: 1, previous: 3 });
  assert.match((await f.check()).reason, /shard restart cap/);
  assert.equal(f.journal().some(e => e.type === 'table-stop-release'), false);
});

test('interrupted release: uses the shared ten-restart cap, including other workers’ restarts', async t => {
  const f = await staleResult(t, { n: 2, runs: 21, async beforeStop({ ws: [, peer], now, clock, started, plan }) {
    const p = port(() => peer.store, plan, () => peer.live(), () => ORCH, started, clock);
    for (let i = 0; i < 10; i++) assert.equal((await c.stepGoalCampaign(peer.store, p, now)).status, 'infra-failed');
  } });
  assert.equal((await f.view()).restarts, 10);
  assert.match((await f.check()).reason, /table restart cap/);
});

test('interrupted release: unfinished sibling settlement vetoes release; published release fences fresh starts until owner commit', async t => {
  let settlePeer;
  const f = await staleResult(t, { async beforeStop({ cwd, plan, ws: [, peer], now, clock, started }) {
    settlePeer = port(() => peer.store, plan, () => peer.live(), () => OK, started, clock);
    const table = join(cwd, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`);
    // Claim and running precede the settlement fence. Fail before the settlement can be staged or replayed.
    const target = join(table, 'settlements', `${journalOf(cwd, plan).length + 2}.json`);
    setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) { if (file === target) throw Object.assign(new Error('fixture ENOSPC'), { code: 'ENOSPC' }); } });
    try { await assert.rejects(c.stepGoalCampaign(peer.store, settlePeer, now), { code: 'ENOSPC' }); }
    finally { setRunLeaseTestHooksForTests(); }
  } });
  assert.deepEqual((await f.view()).pendingSettlements, [2]);
  assert.match((await f.check()).reason, /unfinished run settlement/);
  const [, peer, idle] = f.ws;
  await c.stepGoalCampaign(peer.store, settlePeer, f.now);
  assert.deepEqual((await f.view()).pendingSettlements, []);
  const check = await f.check(), terms = f.nextTerms(check), idlePort = f.peerPort(idle);
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file.endsWith(`/continuations/${f.w.store.campaignId}.json`)) throw Object.assign(new Error('fixture ENOSPC'), { code: 'ENOSPC' });
  } });
  try { await assert.rejects(f.release(terms), { code: 'ENOSPC' }); }
  finally { setRunLeaseTestHooksForTests(); }
  assert.deepEqual((await f.view()).pendingPublications, [1]);
  const before = f.started.length;
  assert.equal((await c.stepGoalCampaign(idle.store, idlePort, f.now)).kind, 'waiting');
  assert.equal(f.started.length, before);
  await idle.store.requestControl('pause');
  assert.equal((await c.stepGoalCampaign(idle.store, idlePort, f.now)).kind, 'paused');
  assert.match((await f.check(idle, idlePort)).reason, /not committed/);
  await f.reopen();
  f.w.store = await f.release(terms);
  assert.deepEqual((await f.view()).pendingPublications, []);
  assert.equal((await f.check(idle, idlePort)).plan.alreadyReleased, true);
});

test('KI-01: a stale root planner uses the separate never-entered policy proof', async t => {
  const f = await staleResult(t, { rootInterrupted: true });
  const policy = f.run.tasks.find(task => task.kind === 'goal');
  assert.equal(policy.startedAt, undefined);
  assert.deepEqual(policy.dependsOn, ['goal.$rootPlanner.main']);
  const check = await f.check();
  assert.ok(check.ok, check.reason);
  assert.ok(await f.release(f.nextTerms(check)));
});

test('KI-02: missing, mismatched and extra setup evidence never substitutes for paid receipts', async t => {
  const f = await staleResult(t);
  const proof = () => c.goalCampaignOrchestrationOnlyFailure(f.cwd, f.id);
  const priced = async () => c.goalCampaignRunPaidCost(f.cwd, f.id, null, 1, await proof());
  const policy = f.run.tasks.find(task => task.kind === 'goal');
  const result = f.run.tasks.find(task => task.specId === 'goal.result');
  const gen = policy.goalRoot.generations[0];
  const add = (name, action) => async () => {
    const dir = join(f.dir, name);
    mkdirSync(dir, { recursive: true }); action?.(dir);
    return () => rmSync(join(f.dir, name.startsWith('goal-native-control/') ? 'goal-native-control' : name), { recursive: true });
  };
  const move = name => async () => {
    const file = join(f.dir, name), saved = `${file}.saved`;
    renameSync(file, saved); return () => renameSync(saved, file);
  };
  const alter = (obj, key, value) => async () => {
    const original = obj[key]; obj[key] = value; f.save();
    return () => { if (original === undefined) delete obj[key]; else obj[key] = original; f.save(); };
  };
  const request = await add('tasks/task-3/artifacts/request-reservations', dir => writeFileSync(join(dir, `${'a'.repeat(64)}.json`),
    JSON.stringify({ ...S018_ROOT_RECEIPT, sentCount: 1 })))();
  assert.deepEqual(await priced(), { known: true, frames: 0, micros: 0 }, 'orchestration receipt and both SDK mirrors do not count as paid');
  request();
  const mirror = join(f.cwd, '.pi/workflow-subagents', f.id, 'task-3');
  assert.deepEqual(readdirSync(mirror).filter(name => name === '.locks'), ['.locks'], 'the SDK registry lock directory is present as in production');
  const backendDir = join(mirror, readdirSync(mirror).filter(name => name !== '.locks')[0]);
  const mirrorAttempts = join(backendDir, 'attempts');
  const editJson = (file, edit) => async () => { const saved = readFileSync(file, 'utf8'); const v = JSON.parse(saved); edit(v); writeFileSync(file, JSON.stringify(v));
    return () => writeFileSync(file, saved); };
  const attemptResult = join(mirrorAttempts, readdirSync(mirrorAttempts)[0], 'result.json');
  const successorDir = join(f.cwd, '.pi', 'workflows', 'workflow_ki_successor');
  for (const [label, mutate] of [
    ['missing compile', move('compiled.json')], ['missing dynamic history', move('dynamic/events.jsonl')],
    ['missing terminal result', move('tasks/task-3/result.json')], ['missing producer directory', move('tasks/task-3')],
    ['incorrect dependency', alter(policy, 'dependsOn', ['goal.$rootPlanner.main'])],
    ['foreign slot', alter(gen, 'slots', { result: 'goal.other' })], ['child reservation', alter(gen, 'children', { child: {} })],
    ['second launch', alter(result.durableLaunchBarrier, 'records', [...result.durableLaunchBarrier.records, {}])],
    ['damaged launch bootstrap', alter(result.launchBootstrap, 'records', [{}])],
    ['unrecorded barrier', add('tasks/task-3/.launch-barrier-foreign')],
    ['unexpected task', add('tasks/task-4')], ['paid session', add('goal-native-control/sessions')],
    ['paid text', add('tasks/task-3/goal-paid-text')], ['paid receipt', add('tasks/task-3/goal-paid', dir => writeFileSync(join(dir, '0.json'), '{}'))],
    ['foreign mirror attempt', async () => { const dir = join(mirrorAttempts, 'extra'); mkdirSync(dir); return () => rmSync(dir, { recursive: true }); }],
    // KI r2: an active/left-over SDK lock or a symlinked lock directory is not the normal empty registry directory
    // KI r3: a numeric worker pid is normal; a non-numeric one or a live handle is not
    ['non-numeric worker pid', alter(f.run.tasks.find(task => task.specId === 'goal.$rootPlanner.main'), 'pid', 'x')],
    ['live backend handle', alter(f.run.tasks.find(task => task.specId === 'goal.$rootPlanner.main'), 'backendHandle', { pid: 1 })],
    ['non-empty SDK lock directory', async () => { const file = join(mirror, '.locks', 'x.lock'); writeFileSync(file, '1'); return () => rmSync(file); }],
    ['symlinked SDK lock directory', async () => { const d = join(mirror, '.locks'); renameSync(d, `${d}.saved`); symlinkSync(f.cwd, d);
      return () => { rmSync(d); renameSync(`${d}.saved`, d); }; }],
    // KI r2: an SDK-recorded session that is not this task's session, or a registry failure reason that disagrees
    ['foreign SDK session', editJson(attemptResult, v => { v.metadata = { ...(v.metadata ?? {}), sessionId: 'pi-workflow.other-run.task-3' }; })],
    ['registry failure reason disagrees', editJson(join(backendDir, 'run.json'), v => { v.failureKind = 'aborted'; })],
    // KI r2: a recovery successor of this run, or an unreadable run record that could be one
    ['recovery successor', async () => { mkdirSync(successorDir, { recursive: true });
      writeFileSync(join(successorDir, 'run.json'), JSON.stringify({ schemaVersion: 1, runId: 'workflow_ki_successor', goalRecovery: { fromRunId: f.id } }));
      return () => rmSync(successorDir, { recursive: true }); }],
    ['unreadable sibling run record', async () => { mkdirSync(successorDir, { recursive: true }); return () => rmSync(successorDir, { recursive: true }); }],
  ]) {
    const restore = await mutate();
    assert.equal(await proof(), false, label);
    assert.equal((await priced()).known, false, label);
    assert.equal((await f.check()).ok, false, label);
    restore();
  }
  assert.equal(f.journal().some(e => e.type === 'table-stop-release'), false);
  assert.equal(await proof(), true);
});

for (const mode of ['LA', 'LD']) test(`KI-03: ${mode} CAS and actual CLI refuse a paused peer while owner publication is pending`, async t => {
  const f = await staleResult(t, { runs: 180, kV2: mode === 'LD' ? [2] : [], deferStop: true });
  const [, peer] = f.ws, pp = f.peerPort(peer);
  await peer.store.requestControl('pause');
  assert.deepEqual(await c.stepGoalCampaign(peer.store, pp, f.now), { kind: 'paused' });
  const checkAmend = () => mode === 'LA' ? c.goalCampaignUnknownTrialAmendmentCheck(peer.store, f.plan, pp) : c.goalCampaignBoundAmendmentCheck(peer.store, pp);
  assert.equal((await checkAmend()).ok, true);
  const amendTerms = mode === 'LA' ? { ...peer.terms, unknownTrials: c.goalCampaignUnknownTrialRuleV2(f.plan) }
    : { ...peer.terms, unknownBound: c.GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD };
  const amend = () => mode === 'LA'
    ? c.continueGoalCampaignWithUnknownTrialAmendment(f.cwd, f.plan, amendTerms, f.now(), peer.store, pp, 'fixture LA')
    : c.continueGoalCampaignWithBoundAmendment(f.cwd, f.plan, amendTerms, f.now(), peer.store, pp, 'fixture LD');
  const owner = f.w.store.campaignId;
  let caughtRace = false, terms;
  setRunLeaseTestHooksForTests({ async onBeforeExclusiveLink({ file }) {
    if (file.endsWith(`/continuations/${owner}.json`)) throw Object.assign(new Error('fixture ENOSPC'), { code: 'ENOSPC' });
    if (caughtRace || !/\/entries\/\d+\.json$/u.test(file)) return;
    caughtRace = true;
    await f.stop();
    const check = await f.check();
    assert.ok(check.ok, check.reason);
    terms = f.nextTerms(check);
    await assert.rejects(f.release(terms), { code: 'ENOSPC' });
  } });
  try { await assert.rejects(amend(), /has not committed/); }
  finally { setRunLeaseTestHooksForTests(); }
  assert.ok(caughtRace);
  assert.match((await checkAmend()).reason, /has not committed/);
  const before = f.journal(), notices = [];
  const { workflowGoalCampaignCommand } = await import(U + 'extension.js');
  await workflowGoalCampaignCommand(`continue ${peer.store.campaignId}`, { cwd: f.cwd, hasUI: true,
    ui: { notify: text => notices.push(text), custom: () => assert.fail('must not show amendment consent'), select: () => assert.fail('must not show amendment consent') } }, {}, {});
  assert.ok(notices.some(text => text.includes(`continue ${owner} first`)));
  assert.deepEqual(f.journal(), before);
  f.w.store = await f.release(terms);
  const adopt = await f.check(peer, pp), successor = await f.release(f.nextTerms(adopt, peer), peer, pp);
  assert.deepEqual(successor.consent.binding.unknownTrials, peer.terms.unknownTrials);
  assert.equal(f.journal().filter(e => e.type === 'rules-amendment').length, 1, 'only the KI release was recorded');
});

test('KI-04: KI then KB/KF share per-shard counters, backoffs and stop-bound identities', async t => {
  const f = await staleResult(t, { n: 2 });
  let check = await f.check(), terms = f.nextTerms(check);
  const ki = await f.release(terms);
  f.w.store = ki; f.w.terms = terms;
  const p = port(() => f.w.store, f.plan, () => f.w.live(), () => PAID_UNKNOWN, f.started, f.clock);
  p.observe = f.p.observe;
  for (const [attempt, delay, observed] of [[1, 60_000, ORCH], [2, 300_000, UNSENT], [3, 900_000, ORCH]]) {
    f.clock.t += delay;
    assert.deepEqual(await c.stepGoalCampaign(f.w.store, p, f.now), { kind: 'stopped', reason: 'unknown' });
    const run = (await f.w.store.readLedger()).runs[0];
    outcomes.set(run.goalRunId, observed);
    check = await f.check(f.w, p);
    assert.equal(check.plan.priorRestarts, attempt);
    const { interruptedReleaseStopSeq, ...rest } = terms;
    const nextTerms = { ...rest, restartReleaseStopSeq: check.plan.stopSeq };
    const before = f.journal();
    if (attempt === 3) {
      await assert.rejects(f.release(nextTerms, f.w, p), /already had 3 restarts/);
      assert.deepEqual(f.journal(), before);
      break;
    }
    await assert.rejects(f.release(terms, f.w, p), /bind this table stop/);
    const next = await f.release(nextTerms, f.w, p);
    assert.equal((await next.readLedger()).runs[0].restarts.at(-1).notBefore, f.now() + (attempt === 1 ? 300_000 : 900_000));
    assert.notEqual(next.campaignId, f.w.store.campaignId);
    assert.equal((await f.release(nextTerms, f.w, p)).campaignId, next.campaignId, 'same release retries idempotently');
    assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(f.cwd, next.campaignId), p)).kind, 'verified');
    f.w.store = next; f.w.terms = terms = nextTerms;
  }
});

test('KI-04: two interrupted releases on one shard bind different stop sequences', async t => {
  const f = await staleResult(t, { n: 1 });
  const first = f.nextTerms(await f.check()), original = f.w.store;
  const successor = await f.release(first);
  assert.equal((await c.recoverGoalCampaignContinuation(original)).campaignId, successor.campaignId);
  f.w.store = successor; f.w.terms = first;
  f.clock.t += 60_000;
  const p = port(() => f.w.store, f.plan, () => f.w.live(), () => interrupted, f.started, f.clock);
  assert.deepEqual(await c.stepGoalCampaign(successor, p, f.now), { kind: 'paused' });
  const id = (await successor.readLedger()).runs[0].goalRunId;
  await staleGoal(U, f.cwd, id);
  p.observe = async id => ({ ...interrupted, orchestrationOnly: await c.goalCampaignOrchestrationOnlyFailure(f.cwd, id) });
  assert.equal(await c.confirmGoalCampaignResume(successor, p, async () => true), 'resumed');
  assert.deepEqual(await c.stepGoalCampaign(successor, p, f.now), { kind: 'stopped', reason: 'interrupted' });
  const check = await f.check(f.w, p), second = f.nextTerms(check);
  assert.notEqual(first.interruptedReleaseStopSeq, second.interruptedReleaseStopSeq);
  await assert.rejects(f.release(first, f.w, p), /bind this stop/);
  const next = await f.release(second, f.w, p);
  assert.equal(new Set([original.campaignId, successor.campaignId, next.campaignId]).size, 3);
  assert.equal((await c.recoverGoalCampaignContinuation(successor)).campaignId, next.campaignId);
});

const oldUnit = process.env.KI_6482F8F_UNIT_DIR;
test('KI compatibility: 6482f8f scheduler, journal and ledger for the documented run-64 shape',
  { skip: oldUnit ? false : 'Set KI_6482F8F_UNIT_DIR to the compiled 6482f8f checkout' }, async t => {
    const unit = `${realpathSync(oldUnit)}/`, writer = await import(unit + 'goal-campaign.js');
    const f = await staleResult(t, { writer, engine: unit, runs: 180, index: 64, fixedId: 'workflow_mx4jfjf8_7cc5b6' });
    const source = f.w.store.campaignId;
    f.w.live = () => c.goalCampaignBindingNow(f.plan.planPath, f.w.terms);
    f.w.store = await c.openGoalCampaign(f.cwd, source);
    assert.equal((await c.verifyGoalCampaignLedger(f.w.store, f.p)).kind, 'verified');
    const check = await f.check();
    assert.ok(check.ok, check.reason);
    assert.deepEqual([check.plan.index, check.plan.goalRunId, check.plan.interruptedBeforePaid.tableRestart], [64, f.id, 1]);
    const child = await f.release(f.nextTerms(check));
    const ledger = await child.readLedger();
    assert.equal(ledger.runs[63].restarts[0].goalRunId, f.id);
    assert.deepEqual([ledger.settledCostMicros, c.goalCampaignUnknownTrialCount(f.journal())], [21 * 100 + 250_000, 0]);
  });
