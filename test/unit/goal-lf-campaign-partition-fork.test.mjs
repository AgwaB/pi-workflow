// LF: offline sealed-plan fixture. Every fake start must pass the real per-run campaign confirmation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../.tmp/', import.meta.url));
mkdirSync(root, { recursive: true });
const scratch = mkdtempSync(join(root, 'lf-'));
process.env.PI_CODING_AGENT_DIR = join(scratch, 'agent');
globalThis.fetch = async () => { throw new Error('LF test: networking refused'); };
const c = await import('../../.tmp/unit/goal-campaign.js');
const { compileScienceShardTableV1 } = await import('../../.tmp/unit/goal-execution-science-shard-table.js');
const { parseGoalWorkflowSpec } = await import('../../.tmp/unit/goal-workflow-schema.js');
const { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } = await import('../../.tmp/unit/execution-profile.js');
const { setRunLeaseTestHooksForTests } = await import('../../.tmp/unit/store.js');
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const hash = text => createHash('sha256').update(text).digest('hex');
const profile = { id: 'fixture', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' };
const pin = `${profile.provider}/${profile.model}`;
const OK = { status: 'achieved', requests: 5, settledCostMicros: 100 };
const FORMAT = { status: 'format-failure', requests: 5, settledCostMicros: 200 };
const UNKNOWN = { status: 'unknown', requests: null, settledCostMicros: null };
const BOUNDED = { ...UNKNOWN, settledCostMicros: 300 };
const ORCH = { ...UNKNOWN, unsentOnly: true };
const slots = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const definitionFor = index => ({ schemaVersion: 1, name: `lf-shard-${index}`,
  executionProfiles: { sci: Object.fromEntries(slots.map(slot => [slot, { model: pin, thinking: 'medium' }])) },
  defaultExecutionProfile: 'sci', goal: { objective: `Shard ${index}.`,
    criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
      subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['python3', 'work/test.py'], timeoutMs: 60_000 } } }],
    authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
    limits: { requests: 80, generations: 3 } } });
const json = (path, body) => writeFileSync(path, JSON.stringify(body));
function writePlan(cwd, runs) {
  const table = compileScienceShardTableV1({ tableId: 'lf-table', profiles: [profile], taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 13, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { fixture: 128_000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(cwd, 'shards'));
  const shards = table.shards.map(s => {
    const files = {};
    for (const [key, ext, bytes] of [['goalDefinition', '.json', JSON.stringify(definitionFor(s.index))],
      ['nativePlan', '.PLAN.json', `plan${s.index}`], ['oracleTest', '.test.py', `oracle${s.index}`]]) {
      const path = `shards/s${s.index}${ext}`;
      writeFileSync(join(cwd, path), bytes); files[key] = { path, sha256: hash(bytes) };
    }
    return { index: s.index, repetition: s.repetition, profile, seed: s.seed, approvalId: s.approvalId,
      paidFrames: s.plannedPaidRequests, planSha256: hash(`plan${s.index}`), taskId: s.taskId, structure: s.structure, ...files };
  });
  const path = join(cwd, 'SHARD-PLAN.json');
  json(path, { schema: 'science-shard-plan-v1', table: { ...table, shards: undefined }, tableSha256: table.tableSha256,
    tableShards: table.shards, parameters: { perRunRequestCeiling: 80 }, shards });
  const paidFrames = table.shards.reduce((n, s) => n + s.plannedPaidRequests, 0);
  json(join(cwd, 'COST-ESTIMATE.json'), { schema: 'science-cost-estimate-v1', runs,
    paid: { byModel: { [profile.model]: { paidFrames, consentBoundUsd: 0.503 * paidFrames } } }, orchestration: { worstUsd: 0.251 * runs },
    total: { expectedUsd: 0.4 * runs, realisticWorstUsd: 0.754 * runs }, time: { expectedSerialHours: 0.2 * runs, worstSerialHours: 0.3 * runs } });
  return path;
}
function preview(d, request) {
  const mapping = d.executionProfiles[d.defaultExecutionProfile], roles = new Map();
  for (const slot of collectWorkflowProfileStageSlots(d)) roles.set(slot.profileRole,
    { role: slot.profileRole, ...mapping[slot.id], origin: { model: 'fixed', thinking: 'fixed' } });
  return { executionFoundation: 'workflow-engine', request, definition: d,
    profile: { schemaVersion: 1, name: 'sci', source: 'builtin', templateFingerprint: workflowDefinitionFingerprint(d), environmentDigest: 'e'.repeat(64), roles: [...roles.values()] },
    profileProposal: { schemaVersion: 1, captureRevision: 1, previousCaptureHash: null, rootProfileHash: 'f'.repeat(64), initialBase: { model: pin }, exceptions: [] },
    workflows: [], remainingDepth: 3, exclusions: ['deployment'], generationLimit: 3 };
}

async function fixture({ runs = 50, kp = true, restarts = 0 } = {}) {
  const cwd = mkdtempSync(join(scratch, 'table-')), plan = await c.readGoalCampaignPlan(writePlan(cwd, runs));
  const unknownTrials = c.goalCampaignUnknownTrialRule(plan);
  const terms = { stopLineMicros: 1_000_000_000, perRunCeiling: 80, pin, launchFactsSha256: 'c'.repeat(64),
    infraRestart: c.goalCampaignInfraRestartRuleV4(plan), ...(unknownTrials ? { unknownTrials } : {}) };
  const outcomes = new Map(), started = [];
  let clock = 1_000_000;
  const time = () => clock;
  const open = id => c.openGoalCampaign(cwd, id);
  const port = (store, outcome = () => OK, waitGate = () => {}) => {
    const live = async () => c.goalCampaignBinding(plan, store.consent.binding).bindingSha256;
    return { currentBindingSha256: live,
      async start(shard, authority) {
        assert.ok(c.goalCampaignOwns(store.consent.binding.partition, shard.index));
        const d = parseGoalWorkflowSpec(definitionFor(shard.index)), request = c.goalCampaignInvocationRequest(d, plan.tableId, shard);
        assert.ok(await c.goalCampaignRunConfirm(store, shard, plan.tableId, live)(preview(d, request)));
        assert.ok(await c.goalCampaignRunConsented(store, shard));
        const attempt = authority.attempt ?? 0, id = `fake-${shard.index}-${attempt}`;
        assert.ok(!outcomes.has(id), 'no duplicate paid start');
        started.push({ index: shard.index, attempt, campaignId: authority.campaignId });
        outcomes.set(id, outcome(shard.index, attempt));
        return id;
      },
      async wait(id) { await waitGate(); return outcomes.get(id); },
      observe: async id => outcomes.get(id) ?? null, resumeInPlace: async () => false,
      idle: async ms => { clock += ms; } };
  };
  const pause = async store => {
    await store.requestControl('pause');
    assert.deepEqual(await c.stepGoalCampaign(store, port(store), time), { kind: 'paused' });
  };
  let head = await c.createGoalCampaign(cwd, plan, terms, time());
  if (kp) {
    const p = port(head, i => i === 1 ? OK : i === 2 ? FORMAT : UNKNOWN);
    assert.deepEqual(await c.runGoalCampaign(head, p, time), { kind: 'stopped', reason: 'unknown' });
    outcomes.set('fake-3-0', BOUNDED);
    const check = await c.goalCampaignTableStopReleaseCheck(head, p);
    assert.equal(check.ok, true, check.reason);
    const { stopSeq, index, goalRunId } = check.plan;
    head = await c.continueGoalCampaignAfterTableStop(cwd, plan, { ...terms, reclassified: {
      schema: 'goal-campaign-unknown-trial-reclassification-v1', stopSeq, index, goalRunId, settledCostMicros: BOUNDED.settledCostMicros,
    } }, ++clock, head, p, 'LF fixture: KP release');
  }
  for (let i = 0; i < restarts; i++) {
    const p = port(head, (_index, attempt) => attempt === 0 ? ORCH : OK);
    assert.equal((await c.stepGoalCampaign(head, p, time)).status, 'infra-failed');
    clock += terms.infraRestart.backoffMs[0];
    assert.equal((await c.stepGoalCampaign(head, p, time)).status, 'achieved');
  }
  await pause(head);
  const journalDir = join(cwd, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`);
  const journal = () => c.goalCampaignTableJournal(head);
  const view = () => c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  const fork = (n = 3) => c.forkGoalCampaign(head, n, port(head), () => ++clock);
  const resume = async (id, outcome, gate) => {
    const store = await open(id), adapter = port(store, outcome, gate);
    assert.equal(await c.confirmGoalCampaignResume(store, adapter, async () => true, time), 'resumed');
    await store.requestControl('resume');
    return { store, adapter, step: () => c.stepGoalCampaign(store, adapter, time) };
  };
  return { head, cwd, plan, terms, port, outcomes, started, time, open, fork, resume, journal, journalDir, view };
}

test('LF: KP head forks into three workers; inherited outcomes and cost count once after cross-worker completion', async () => {
  const f = await fixture();
  const text = await c.formatGoalCampaignPartitionFork(f.head, 3, f.port(f.head), 1000);
  for (const re of [/Worker 1\/3/, /Worker 2\/3/, /Worker 3\/3/, /Shared stop line/, /per worker.*total/, /K = 1 per table/, /unchanged/, /Timing metrics are not comparable/]) assert.match(text, re);
  const ids = await f.fork(), headLedger = await f.head.readLedger();
  assert.equal(headLedger.stopReason, 'superseded');
  const { reclassified, ...headBinding } = f.head.consent.binding;
  assert.ok(reclassified);
  const workers = [];
  for (let k = 1; k <= ids.length; k++) {
    const id = ids[k - 1], worker = await f.open(id), p = f.port(worker);
    const partition = c.goalCampaignPartition(k, 3);
    const expected = c.goalCampaignBinding(f.plan, { ...headBinding, partition }).binding;
    assert.deepEqual(worker.consent.binding, expected);
    assert.equal(worker.consent.continues, f.head.campaignId);
    assert.deepEqual((await worker.readLedger()).runs, headLedger.runs);
    assert.equal((await worker.readLedger()).settledCostMicros, headLedger.settledCostMicros);
    await assert.rejects(c.stepGoalCampaign(worker, p), /needs Run consent/);
    assert.equal(await c.confirmGoalCampaignResume(worker, p, async () => false), 'declined');
    assert.equal(await c.goalCampaignRunCostBinding(worker, 'fake-3-0').then(b => b.inFlightBoundMicros), undefined);
    workers.push(await f.resume(id));
  }
  for (let active = workers; active.length;) {
    const result = await Promise.all(active.map(w => w.step()));
    assert.ok(result.every(step => step.kind === 'ran' || step.kind === 'complete'));
    active = active.filter((_w, i) => result[i].kind !== 'complete');
  }
  for (const id of ids) {
    const store = await f.open(id);
    assert.equal((await c.verifyGoalCampaignLedger(store, f.port(store))).kind, 'verified');
  }
  const view = await f.view();
  assert.equal(view.done, f.plan.runs);
  assert.equal(view.settledCostMicros, 100 * (f.plan.runs - 2) + FORMAT.settledCostMicros + BOUNDED.settledCostMicros);
  assert.equal(view.tableStop, null);
  assert.equal(view.restarts, 0);
  assert.equal(c.goalCampaignUnknownTrialCount(await f.journal()), 1);
  assert.equal(f.started.length, f.plan.runs);
  assert.deepEqual(await f.fork(), ids, 'committed retry does not reset advanced ledgers');
  assert.equal((await f.journal()).filter(e => e.type === 'fork').length, 1);
});

test('LF: every durable fork publication boundary can be interrupted and retried; unfinished workers are inert', async t => {
  const boundaries = ['retired.json', 'consent:1', 'ledger:1', 'consent:2', 'ledger:2', 'consent:3', 'ledger:3', 'source-ledger', 'journal'];
  for (const boundary of boundaries) await t.test(boundary, async () => {
    const f = await fixture({ runs: 9, kp: false });
    const workersRoot = join(f.cwd, '.pi', 'workflow-campaigns');
    let worker = 0;
    setRunLeaseTestHooksForTests({
      onBeforeExclusiveLink({ file }) {
        const name = basename(file);
        if ((name === 'consent.json' && `consent:${++worker}` === boundary)
          || (name === 'ledger.json' && `ledger:${worker}` === boundary)
          || (name === 'retired.json' && boundary === name)
          || (file.startsWith(join(f.journalDir, 'entries')) && boundary === 'journal')) throw new Error('injected fork write failure');
      },
      onBeforeAtomicRename({ file }) {
        if (file === join(f.head.dir, 'ledger.json') && boundary === 'source-ledger') throw new Error('injected fork write failure');
      },
    });
    try { await assert.rejects(f.fork(), /injected fork write failure/); }
    finally { setRunLeaseTestHooksForTests(); }
    assert.equal((await f.journal()).some(e => e.type === 'fork'), false);
    const partial = readdirSync(workersRoot).filter(id => id !== f.head.campaignId && existsSync(join(workersRoot, id, 'consent.json')));
    for (const id of partial) {
      const w = await f.open(id), port = f.port(w);
      await assert.rejects(c.confirmGoalCampaignResume(w, port, () => assert.fail('asked before commit')), /has not committed/);
      await assert.rejects(c.stepGoalCampaign(w, port), /has not committed/);
    }
    assert.equal(f.started.length, 0);
    const reopened = await f.open(f.head.campaignId);
    if (boundary !== 'retired.json') {
      assert.equal(await c.confirmGoalCampaignResume(reopened, f.port(reopened), () => assert.fail('source asked after intent')), 'superseded');
      await assert.rejects(c.forkGoalCampaign(reopened, 2, f.port(reopened), f.time), /already recorded for 3 workers/);
    }
    const ids = await c.forkGoalCampaign(reopened, 3, f.port(reopened), f.time);
    assert.ok(partial.every(id => ids.includes(id)));
    assert.equal(ids.length, 3);
    assert.deepEqual(await f.fork(), ids);
    assert.equal((await f.journal()).filter(e => e.type === 'fork').length, 1);
    assert.equal(f.started.length, 0);
    for (const id of ids) {
      const w = await f.open(id);
      assert.equal((await c.verifyGoalCampaignLedger(w, f.port(w))).kind, 'verified');
    }
  });
});

test('LF: a detached paused source with a running shard cannot be forked', async () => {
  const f = await fixture({ runs: 9, kp: false });
  await f.head.requestControl('resume');
  const detached = f.port(f.head, () => OK, () => { throw new c.GoalCampaignDetachedError(); });
  assert.deepEqual(await c.stepGoalCampaign(f.head, detached, f.time), { kind: 'paused' });
  assert.equal((await f.head.readLedger()).runs[0].status, 'running');
  await assert.rejects(f.fork(), /no unresolved run/);
  assert.equal(await c.goalCampaignSuccessor(f.head), null);
});

test('LF: a source resume cannot race fork publication from an independently opened store', { timeout: 10_000 }, async () => {
  const f = await fixture({ runs: 9, kp: false });
  const reopened = await f.open(f.head.campaignId);
  await reopened.requestControl('resume');
  let entered, release;
  const intentWrite = new Promise(resolve => { entered = resolve; });
  const continueWrite = new Promise(resolve => { release = resolve; });
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink: async ({ file }) => {
    if (file === join(f.head.dir, 'retired.json')) { entered(); await continueWrite; }
  } });
  const fork = f.fork();
  try {
    await Promise.race([intentWrite, fork]);
    await assert.rejects(c.stepGoalCampaign(reopened, f.port(reopened), f.time), /being changed by another Pi/);
  } finally { release(); setRunLeaseTestHooksForTests(); }
  assert.equal((await fork).length, 3);
  assert.equal(f.started.length, 0);
});

function rendezvous(n) {
  let count = 0, release;
  const ready = new Promise(resolve => { release = resolve; });
  return async () => { if (++count === n) release(); await ready; };
}
for (const kind of ['unknown-trial', 'restart']) test(`LF-C3: concurrent workers race for the last ${kind} slot`, { timeout: 30_000 }, async () => {
  const restart = kind === 'restart';
  const f = await fixture({ runs: 100, restarts: restart ? 9 : 0 }); // one KP cell already occupies ordinal 1
  const ids = await f.fork(), atWait = rendezvous(2), atLink = rendezvous(2);
  const ordinal = restart ? 10 : 2;
  const pair = await Promise.all(ids.slice(0, 2).map(id => f.resume(id, () => restart ? ORCH : BOUNDED, atWait)));
  const winnerStatus = restart ? 'infra-failed' : 'unknown-trial';
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink: async ({ file }) => {
    if (basename(file) === `${kind}-${ordinal}.json`) await atLink(); // both checked room before either reserved it
  } });
  let results;
  try { results = await Promise.all(pair.map(w => w.step())); }
  finally { setRunLeaseTestHooksForTests(); }
  assert.equal(results.filter(r => r.status === winnerStatus).length, 1);
  assert.equal(results.filter(r => r.kind === 'stopped' && r.reason === 'unknown').length, 1);
  const untouched = await f.resume(ids[2]);
  assert.deepEqual(await untouched.step(), { kind: 'stopped', reason: 'table-stopped' });
  const view = await f.view();
  assert.equal(view.tableStop.reason, 'unknown');
  assert.equal(view.restarts, restart ? 10 : 0);
  assert.equal(c.goalCampaignUnknownTrialCount(await f.journal()), restart ? 1 : 2);
  assert.deepEqual(readdirSync(join(f.journalDir, 'slots')), [`${kind}-${ordinal}.json`]);
});

test('LF: a forked head cannot resume or continue, and neither the head nor a worker can refork differently', async () => {
  const f = await fixture();
  const ids = await f.fork();
  const h = await f.open(f.head.campaignId);
  assert.equal(await c.goalCampaignSuccessor(h), ids.join(', '));
  assert.equal(await c.confirmGoalCampaignResume(h, f.port(h), () => assert.fail('retired source asked for authorization')), 'superseded');
  assert.deepEqual(await c.stepGoalCampaign(h, f.port(h)), { kind: 'stopped', reason: 'superseded' });
  assert.equal((await c.verifyGoalCampaignLedger(h, f.port(h))).reason, 'superseded');
  await assert.rejects(c.createGoalCampaign(f.cwd, f.plan, f.terms, f.time(), h), /already continued/);
  await assert.rejects(f.fork(2), /already recorded for 3 workers/);
  const w = await f.open(ids[0]);
  await assert.rejects(c.forkGoalCampaign(w, 2, f.port(w)), /requires an unpartitioned/);
  assert.equal(f.started.length, 3);
});
