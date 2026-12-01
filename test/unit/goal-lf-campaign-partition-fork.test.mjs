// LF: offline sealed-plan fixture. Every fake start must pass the real per-run campaign confirmation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
  const advance = ms => { clock += ms; };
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
  return { head, cwd, plan, terms, port, outcomes, started, time, advance, open, fork, resume, journal, journalDir, view };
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
    assert.ok(result.every(step => step.kind === 'ran' || step.kind === 'complete' || (step.kind === 'waiting' && step.settlement)));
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
  const boundaries = ['partition-fork-intent.json', 'retired.json', 'consent:1', 'ledger:1', 'consent:2', 'ledger:2', 'consent:3', 'ledger:3', 'source-ledger', 'journal'];
  for (const boundary of boundaries) await t.test(boundary, async () => {
    const f = await fixture({ runs: 9, kp: false });
    const workersRoot = join(f.cwd, '.pi', 'workflow-campaigns');
    let worker = 0;
    setRunLeaseTestHooksForTests({
      onBeforeExclusiveLink({ file }) {
        const name = basename(file);
        if ((name === 'consent.json' && `consent:${++worker}` === boundary)
          || (name === 'ledger.json' && `ledger:${worker}` === boundary)
          || (['partition-fork-intent.json', 'retired.json'].includes(name) && boundary === name)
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
    if (boundary !== 'partition-fork-intent.json') {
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

test('A9R-6/LF: an independently opened store waits for the same campaign mutation and sees the retirement', { timeout: 10_000 }, async () => {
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
  let step, settled = false;
  try {
    await Promise.race([intentWrite, fork]);
    step = c.stepGoalCampaign(reopened, f.port(reopened), f.time).finally(() => { settled = true; });
    await Promise.race([step, new Promise(resolve => setTimeout(resolve, 30))]);
    assert.equal(settled, false, 'the second mutation waits, rather than returning or rejecting');
  } finally { release(); setRunLeaseTestHooksForTests(); }
  assert.equal((await fork).length, 3);
  assert.deepEqual(await step, { kind: 'stopped', reason: 'superseded' });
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

function gate() {
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const open = new Promise(resolve => { release = resolve; });
  return { entered, release, hold: async () => { enter(); await open; } };
}
const entriesPath = f => join(f.journalDir, 'entries');
const kpTerms = (store, release) => ({ ...store.consent.binding, reclassified: {
  schema: 'goal-campaign-unknown-trial-reclassification-v1', stopSeq: release.stopSeq,
  index: release.index, goalRunId: release.goalRunId, settledCostMicros: release.unknownTrial.settledCostMicros,
} });

for (const boundary of ['before ledger', 'before terminal', 'before stop annotation']) {
  test(`STOP-01: fourth bounded UNKNOWN (K=3) fences siblings ${boundary}`, async () => {
    const f = await fixture({ runs: 180 });
    assert.equal(f.terms.unknownTrials.max, 3);
    const ids = await f.fork(), w = await f.resume(ids[0], () => BOUNDED);
    for (let i = 0; i < 2; i++) assert.equal((await w.step()).status, 'unknown-trial');
    const g = gate();
    const last = c.stepGoalCampaign(w.store, f.port(w.store, () => BOUNDED, g.hold), f.time);
    await Promise.race([g.entered, last]);
    let links = 0;
    setRunLeaseTestHooksForTests({
      onBeforeAtomicRename({ file }) {
        if (boundary === 'before ledger' && file === join(w.store.dir, 'ledger.json')) throw new Error('injected STOP-01');
      },
      onBeforeExclusiveLink({ file }) {
        if (!file.startsWith(entriesPath(f))) return;
        if (++links === (boundary === 'before terminal' ? 2 : boundary === 'before stop annotation' ? 3 : -1)) throw new Error('injected STOP-01');
      },
    });
    try {
      g.release();
      if (boundary === 'before stop annotation') assert.deepEqual(await last, { kind: 'stopped', reason: 'unknown' });
      else await assert.rejects(last, /injected STOP-01/);
    } finally { setRunLeaseTestHooksForTests(); }
    const journalBefore = await f.journal(), startedBefore = f.started.length;
    assert.equal(journalBefore.some(e => e.type === 'table-stop' && e.campaignId === w.store.campaignId), false);
    for (const id of ids.slice(1)) {
      const sibling = await f.resume(id), blocked = await sibling.step();
      if (boundary === 'before ledger') assert.ok(blocked.kind === 'waiting' && blocked.settlement);
      else assert.deepEqual(blocked, { kind: 'stopped', reason: 'table-stopped' });
    }
    assert.equal(f.started.length, startedBefore);
    assert.equal((await f.journal()).filter(e => e.type === 'claim').length, journalBefore.filter(e => e.type === 'claim').length);
    assert.equal(c.goalCampaignUnknownTrialCount(await f.journal()), 3);
    if (boundary !== 'before ledger') assert.equal((await f.view()).tableStop.reason, 'unknown');
  });
}

test('STOP-01: retry before a missing UNKNOWN terminal is recovered does not create a second stop', async () => {
  const f = await fixture({ kp: false }), ids = await f.fork(), g = gate();
  const w = await f.resume(ids[0], () => UNKNOWN, g.hold), operation = w.step();
  await Promise.race([g.entered, operation]);
  let links = 0;
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file.startsWith(entriesPath(f)) && ++links === 2) throw new Error('injected terminal failure');
  } });
  try { g.release(); await assert.rejects(operation, /terminal failure/); }
  finally { setRunLeaseTestHooksForTests(); }
  assert.equal((await w.step()).reason, 'unknown');
  const sibling = await f.resume(ids[1]);
  assert.equal((await sibling.step()).reason, 'table-stopped');
  f.outcomes.set('fake-1-0', BOUNDED);
  const check = await c.goalCampaignTableStopReleaseCheck(w.store, w.adapter);
  assert.ok(check.ok, check.reason);
  await c.continueGoalCampaignAfterTableStop(f.cwd, f.plan, kpTerms(w.store, check.plan), f.time(), w.store, w.adapter, 'KP after terminal repair');
  assert.equal((await f.view()).tableStop, null);
});

// Gate the actual journal CAS, after the first predicate check. Its retry sees the stopping terminal fact.
test('STOP-02: stop wins claim CAS; local shard and claim are released and KP remains possible', { timeout: 15_000 }, async () => {
  const f = await fixture({ kp: false }), ids = await f.fork();
  const w1 = await f.resume(ids[0], () => UNKNOWN), w2 = await f.resume(ids[1]);
  const shutdown = gate(), w1step = c.stepGoalCampaign(w1.store, f.port(w1.store, () => UNKNOWN, shutdown.hold), f.time);
  await Promise.race([shutdown.entered, w1step]);
  const blocked = gate();
  let hooked = false;
  setRunLeaseTestHooksForTests({ async onBeforeExclusiveLink({ file }) {
    if (!hooked && file.startsWith(entriesPath(f))) { hooked = true; await blocked.hold(); }
  } });
  const w2step = w2.step();
  try {
    await Promise.race([blocked.entered, w2step]);
    shutdown.release();
    assert.deepEqual(await w1step, { kind: 'stopped', reason: 'unknown' });
  } finally { shutdown.release(); blocked.release(); setRunLeaseTestHooksForTests(); }
  assert.deepEqual(await w2step, { kind: 'stopped', reason: 'table-stopped' });
  assert.equal((await w2.store.readLedger()).runs[1].status, 'pending');
  assert.equal(existsSync(join(f.journalDir, 'shards', '2.claim.json')), false);
  assert.deepEqual((await f.journal()).filter(e => e.type === 'claim').map(e => e.index), [1]);
  f.outcomes.set('fake-1-0', BOUNDED);
  const check = await c.goalCampaignTableStopReleaseCheck(w1.store, w1.adapter);
  assert.ok(check.ok, check.reason);
  await c.continueGoalCampaignAfterTableStop(f.cwd, f.plan, kpTerms(w1.store, check.plan), f.time(), w1.store, w1.adapter, 'KP');
  assert.equal((await f.view()).tableStop, null);
});

for (const kind of ['unknown-trial', 'restart']) for (const boundary of ['slot', 'ledger', 'journal']) {
  test(`C3-01: ${kind} interrupted after ${boundary}; no omission or double accounting`, async () => {
    const restart = kind === 'restart', outcome = (_index, attempt) => attempt ? OK : restart ? ORCH : BOUNDED;
    const f = await fixture({ runs: 50, kp: false }), ids = await f.fork();
    const g = gate(), w = await f.resume(ids[0], outcome, g.hold);
    const operation = w.step();
    await Promise.race([g.entered, operation]);
    let links = 0;
    setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
      if (boundary === 'slot' && file.startsWith(join(f.journalDir, 'settlements'))) throw new Error('injected C3-01');
      if (boundary === 'ledger' && file.startsWith(entriesPath(f)) && ++links === 2) throw new Error('injected C3-01');
    } });
    try {
      g.release();
      if (boundary === 'journal') assert.equal((await operation).status, restart ? 'infra-failed' : 'unknown-trial');
      else await assert.rejects(operation, /injected C3-01/);
    } finally { setRunLeaseTestHooksForTests(); }
    const sibling = await f.resume(ids[1]);
    assert.ok(existsSync(join(f.journalDir, 'slots', `${kind}-1.json`)));
    if (boundary === 'slot') {
      assert.deepEqual((await f.view()).pendingSettlements, [1]);
      const paused = await sibling.step();
      assert.ok(paused.kind === 'waiting' && paused.settlement);
      assert.equal(f.started.length, 1);
      const reopened = await f.resume(ids[0], outcome);
      assert.equal((await reopened.step()).status, restart ? 'infra-failed' : 'unknown-trial');
    }
    if (boundary === 'ledger') assert.deepEqual((await f.view()).pendingSettlements, [1]);
    const other = await f.resume(ids[2]);
    for (const worker of [sibling, other]) {
      let step;
      do { step = await worker.step(); } while (step.kind === 'waiting');
      assert.equal(step.status, 'achieved');
    }
    const [view, journal] = [await f.view(), await f.journal()];
    assert.deepEqual(view.pendingSettlements, []);
    assert.equal(view.done, restart ? 2 : 3);
    assert.equal(view.restarts, restart ? 1 : 0);
    const charge = restart ? f.terms.infraRestart.chargeMicros : BOUNDED.settledCostMicros;
    assert.equal(view.settledCostMicros, 2 * OK.settledCostMicros + charge);
    assert.equal(c.goalCampaignUnknownTrialCount(journal), restart ? 0 : 1);
    assert.equal(journal.filter(e => e.type === 'run' && e.index === 1 && e.status === (restart ? 'infra-failed' : 'unknown-trial')).length, 1);
    if (restart) {
      f.advance(f.terms.infraRestart.backoffMs[0]);
      const reopened = await f.resume(ids[0], outcome);
      assert.equal((await reopened.step()).status, 'achieved');
      assert.equal(f.started.at(-1).attempt, 1);
      assert.equal((await f.view()).settledCostMicros, 3 * OK.settledCostMicros + charge);
      assert.equal((await f.view()).restarts, 1);
    }
  });
}

test('LF-01/LF-02: incomplete fork survives failed observation and excludes a competing JP worker ID', async () => {
  const f = await fixture();
  const sourceLedger = join(f.head.dir, 'ledger.json'), snapshot = readFileSync(sourceLedger, 'utf8');
  const part = c.goalCampaignPartition(2, 3), { reclassified: _r, ...base } = f.head.consent.binding;
  const g = gate();
  setRunLeaseTestHooksForTests({ async onBeforeExclusiveLink({ file }) {
    if (basename(file) === 'consent.json') { await g.hold(); throw new Error('interrupted fork'); }
  } });
  const operation = f.fork();
  let jp;
  try {
    await Promise.race([g.entered, operation]);
    jp = assert.rejects(c.createGoalCampaign(f.cwd, f.plan, { ...base, partition: part }, f.time()), /reserved by a partition fork/);
  } finally { g.release(); }
  try { await assert.rejects(operation, /interrupted fork/); await jp; }
  finally { setRunLeaseTestHooksForTests(); }
  const marker = JSON.parse(readFileSync(join(f.head.dir, 'retired.json'), 'utf8'));
  assert.ok(!existsSync(join(f.cwd, '.pi', 'workflow-campaigns', marker.successors[1], 'consent.json')));
  const reopen = await f.open(f.head.campaignId), flaky = f.port(reopen);
  const observe = flaky.observe;
  flaky.observe = async id => { if (id === 'fake-1-0') throw new Error('transient observe'); return await observe(id); };
  await assert.rejects(c.formatGoalCampaignPartitionFork(reopen, 3, flaky), /source ledger cannot fork/);
  await assert.rejects(c.forkGoalCampaign(reopen, 3, flaky, f.time), /source ledger cannot fork/);
  assert.equal(readFileSync(sourceLedger, 'utf8'), snapshot);
  assert.deepEqual(await c.forkGoalCampaign(reopen, 3, f.port(reopen), f.time), marker.successors);
  assert.equal((await f.journal()).filter(e => e.type === 'fork').length, 1);
});

test('CONT-01: sibling with a wrong fallback cannot price the first KP release, and then adopts the owner price', async () => {
  const f = await fixture({ runs: 100, kp: false }), ids = await f.fork();
  const w1 = await f.resume(ids[0], () => UNKNOWN);
  assert.equal((await w1.step()).reason, 'unknown');
  const siblings = await Promise.all(ids.slice(1).map(id => f.resume(id)));
  f.outcomes.set('fake-1-0', { ...BOUNDED, settledCostMicros: 450_000 });
  let foreignReads = 0;
  for (const w of siblings) {
    assert.equal((await w.step()).reason, 'table-stopped');
    w.adapter.observe = async id => {
      const index = c.goalCampaignLedgerIndexOfRun((await w.store.readLedger()).runs, id);
      if (index === undefined) { foreignReads++; return BOUNDED; }
      return f.outcomes.get(id);
    };
    const check = await c.goalCampaignTableStopReleaseCheck(w.store, w.adapter);
    assert.match(check.reason, /only the stopping worker/);
  }
  assert.equal((await f.journal()).filter(e => e.type === 'table-stop-release').length, 0);
  for (const w of [w1, ...siblings]) {
    const check = await c.goalCampaignTableStopReleaseCheck(w.store, w.adapter);
    assert.ok(check.ok, check.reason);
    assert.equal(check.plan.unknownTrial.settledCostMicros, 450_000);
    const next = await c.continueGoalCampaignAfterTableStop(f.cwd, f.plan, kpTerms(w.store, check.plan), f.time(), w.store, w.adapter, 'owner-priced KP');
    assert.equal(next.consent.binding.reclassified.settledCostMicros, 450_000);
  }
  assert.equal(foreignReads, 0);
  assert.deepEqual((await f.journal()).filter(e => e.type === 'table-stop-release').map(e => e.settledCostMicros), [450_000]);
});

test('CONT-02: restart to same v4 binding refuses before reserving a slot or journaling release', async () => {
  const f = await fixture({ kp: false }), ids = await f.fork(), w = await f.resume(ids[0], () => UNKNOWN);
  assert.equal((await w.step()).reason, 'unknown');
  f.outcomes.set('fake-1-0', ORCH);
  const check = await c.goalCampaignTableStopReleaseCheck(w.store, w.adapter);
  assert.ok(check.ok, check.reason);
  const before = await f.journal();
  await assert.rejects(c.continueGoalCampaignAfterTableStop(f.cwd, f.plan, w.store.consent.binding, f.time(), w.store, w.adapter, 'KF same binding'), /same campaign ID/);
  assert.deepEqual(await f.journal(), before);
  assert.equal(existsSync(join(f.journalDir, 'slots')), false);
  assert.equal((await f.view()).tableStop.campaignId, w.store.campaignId);
});

test('LA-01: simultaneous K=3→9 on separate workers seals only one stop line', { timeout: 15_000 }, async () => {
  const f = await fixture({ runs: 180, kp: false }), ids = await f.fork();
  const workers = await Promise.all(ids.map(f.open)), adapters = workers.map(w => f.port(w));
  for (let i = 0; i < workers.length; i++) assert.equal((await c.verifyGoalCampaignLedger(workers[i], adapters[i])).kind, 'verified');
  const to = c.goalCampaignUnknownTrialRuleV2(f.plan);
  assert.deepEqual([f.terms.unknownTrials.max, to.max], [3, 9]);
  const amend = (i, stopLineMicros) => c.continueGoalCampaignWithUnknownTrialAmendment(f.cwd, f.plan,
    { ...workers[i].consent.binding, unknownTrials: to, stopLineMicros }, f.time(), workers[i], adapters[i], 'LA');
  const race = rendezvous(2), seq = (await f.journal()).length, target = join(entriesPath(f), `${String(seq).padStart(8, '0')}.json`);
  setRunLeaseTestHooksForTests({ async onBeforeExclusiveLink({ file }) { if (file === target) await race(); } });
  let decisions;
  try { decisions = await Promise.allSettled([amend(0, 1_100_000_000), amend(1, 1_200_000_000)]); }
  finally { setRunLeaseTestHooksForTests(); }
  const winner = decisions.find(d => d.status === 'fulfilled').value;
  assert.equal(decisions.filter(d => d.status === 'fulfilled').length, 1);
  const loser = decisions.findIndex(d => d.status === 'rejected');
  assert.match(decisions[loser].reason.message, /shared stop line differs/);
  const line = winner.consent.binding.stopLineMicros;
  const all = [winner, await amend(loser, line), await amend(2, line)];
  assert.ok(all.every(s => s.consent.binding.stopLineMicros === line && s.consent.binding.unknownTrials.max === 9));
  assert.equal((await f.journal()).filter(e => e.type === 'rules-amendment').length, 1);
});

test('UI-01: fork distinguishes caps, and sequential LD uses live table cell cost and per-partition resume', async () => {
  const f = await fixture({ runs: 50 });
  const forkText = await c.formatGoalCampaignPartitionFork(f.head, 3, f.port(f.head), 1000);
  assert.match(forkText, /estimates, not hard cost caps.*enforced.*80-request ceiling/);
  const ids = await f.fork();
  // Make the display delta visible at the formatter's precision. The same ID appears in all three inherited ledgers.
  const corrected = { ...BOUNDED, settledCostMicros: 64_000, legacyBoundMicros: BOUNDED.settledCostMicros };
  f.outcomes.set('fake-3-0', corrected);
  const to = c.goalCampaignUnknownTrialRuleV2(f.plan);
  for (let i = 0; i < ids.length; i++) {
    const worker = await f.open(ids[i]), adapter = f.port(worker);
    assert.equal((await c.verifyGoalCampaignLedger(worker, adapter)).kind, 'verified');
    const la = await c.continueGoalCampaignWithUnknownTrialAmendment(f.cwd, f.plan, { ...worker.consent.binding, unknownTrials: to }, f.time(), worker, adapter, 'LA');
    await la.requestControl('pause');
    assert.equal((await c.stepGoalCampaign(la, f.port(la), f.time)).kind, 'paused');
    const ld = await c.goalCampaignBoundAmendmentCheck(la, adapter);
    assert.ok(ld.ok, ld.reason);
    const text = c.formatGoalCampaignBoundAmendment(la, await la.readLedger(), await f.view(), ld.rebounds, 1000);
    assert.match(text, i === 0 ? /table-wide \$0\.0006 -> \$0\.0643/ : /table-wide \$0\.0643 -> \$0\.0643/);
    const next = await c.continueGoalCampaignWithBoundAmendment(f.cwd, f.plan, { ...la.consent.binding, unknownBound: c.GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD }, f.time(), la, adapter, 'LD');
    const reopened = await f.open(next.campaignId), p = f.port(reopened);
    assert.equal(await c.confirmGoalCampaignResume(reopened, p, resume => {
      assert.match(resume, new RegExp(`1/${i === 2 ? 16 : 17} runs done \\(worker ${i + 1}/3\\)`));
      assert.match(resume, new RegExp(`Next: run ${i + 4}\\.`));
      assert.match(resume, /includes inherited cost/);
      return true;
    }, f.time), 'resumed');
  }
  assert.equal((await f.view()).settledCostMicros, 64_300);
});
