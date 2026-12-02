// LF: offline sealed-plan fixture. Every fake start must pass the real per-run campaign confirmation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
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

for (const [cut, damage] of [['retire link', null], ['retire link', 'competing claim'], ['retire link', 'wrong successor'],
  ['parent rename', null], ['parent rename', 'changed parent'], ['parent rename', 'changed child'], ['legacy parent rename', null],
  ['legacy parent rename', 'competing claim'], ['legacy parent rename', 'invalid prior state']])
  test(`${cut === 'retire link' ? 'R7-01' : 'REV-02'}: ${cut} (${damage ?? 'recoverable'})`, async () => {
  const f = await fixture({ runs: 3, kp: false });
  const [id] = await f.fork();
  const owner = await f.resume(id, () => ({ status: 'interrupted', requests: null, settledCostMicros: null }));
  assert.deepEqual(await owner.step(), { kind: 'paused' });
  const source = owner.store, terms = { ...source.consent.binding, launchFactsSha256: 'd'.repeat(64) };
  const seq = (await f.journal()).length;
  const original = await source.readLedger();
  const intentPath = join(f.journalDir, 'continuations', `${id}.json`);
  const marker = join(source.dir, 'retired.json'), sourceLedger = join(source.dir, 'ledger.json');
  const fail = () => { throw new Error('publication cut'); };
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (cut === 'retire link' && file === join(f.journalDir, 'entries', `${String(seq).padStart(8, '0')}.json`)) fail();
  }, onBeforeAtomicRename({ file }) {
    if (cut !== 'retire link' && file === sourceLedger) fail();
  } });
  try { await assert.rejects(c.createGoalCampaign(f.cwd, f.plan, terms, f.time(), source), /publication cut/); }
  finally { setRunLeaseTestHooksForTests(); }
  const childId = await c.goalCampaignSuccessor(source);
  if (cut !== 'retire link') assert.deepEqual(await source.readLedger(), original);
  const intent = JSON.parse(readFileSync(intentPath));
  assert.match(intent.beforeSha256, /^[0-9a-f]{64}$/);
  assert.equal(intent.consent.campaignId, childId);
  const childDir = join(source.dir, '..', childId);
  if (cut === 'legacy parent rename') {
    // Recreate the old on-disk format at its parent-rename crash point.
    rmSync(intentPath);
    const { continuationPublication, ...legacy } = intent.consent;
    json(join(childDir, 'consent.json'), legacy);
    json(marker, { schema: 'goal-campaign-retired-v1', campaignId: id, successor: childId, retiredAt: legacy.consentedAt });
  }
  const child = await f.open(childId);
  const p = f.port(child);
  assert.equal((await f.journal()).length, seq);
  if (damage) {
    const change = (file, next) => json(file, { ...JSON.parse(readFileSync(file)), ...next });
    if (damage === 'wrong successor') change(marker, { successor: 'wrong' });
    if (damage === 'competing claim') change(join(f.journalDir, 'shards', readdirSync(join(f.journalDir, 'shards'))[0]), { campaignId: f.head.campaignId });
    if (damage === 'changed parent') change(sourceLedger, { updatedAt: original.updatedAt + 1 });
    if (damage === 'invalid prior state') change(sourceLedger, { state: 'stopped', stopReason: 'cancelled' });
    if (damage === 'changed child') change(join(childDir, 'ledger.json'), { updatedAt: intent.ledger.updatedAt + 1 });
    const unchanged = readFileSync(sourceLedger);
    await assert.rejects(c.confirmGoalCampaignResume(child, p, () => assert.fail('inconsistent evidence must not prompt')),
      /retirement evidence differs|source ledger changed|continuation ledger file differs/);
    assert.deepEqual(readFileSync(sourceLedger), unchanged);
    assert.equal((await f.journal()).length, seq);
    return;
  }
  p.start = () => assert.fail('must resume the same Goal run');
  let resumed = 0;
  p.resumeInPlace = async (runId, commitReset) => {
    assert.equal(runId, 'fake-1-0');
    assert.equal((await f.journal())[seq].successor, childId);
    await commitReset(async () => { f.outcomes.set(runId, OK); resumed++; });
    return true;
  };
  const another = await f.open(childId);
  if (cut === 'parent rename') {
    await assert.rejects(c.createGoalCampaign(f.cwd, f.plan, { ...terms, pin: 'alternate' }, f.time(), await f.open(id)), /already consented binding/);
    const replay = await c.recoverGoalCampaignContinuation(await f.open(id));
    assert.equal(replay.campaignId, childId);
    await assert.rejects(c.stepGoalCampaign(replay, p, f.time), /needs Run consent/);
  }
  assert.deepEqual(await Promise.all([c.confirmGoalCampaignResume(child, p, async () => true),
    c.confirmGoalCampaignResume(another, p, async () => true)]), ['resumed', 'resumed']);
  assert.equal((await c.stepGoalCampaign(child, p, f.time)).status, 'achieved');
  const entries = await f.journal();
  assert.deepEqual(entries.filter(e => e.type === 'retire' && e.campaignId === id).map(e => e.seq), [seq]);
  assert.equal(entries.filter(e => e.goalRunId === 'fake-1-0' && e.status === 'achieved').length, 1);
  assert.deepEqual([resumed, f.started.length, (await f.view()).settledCostMicros], [1, 1, OK.settledCostMicros]);
});

for (const damage of [null, 'competing claim', 'authoritative run still running'])
  test(`R2-02: serial pause settlement cut (${damage ?? 'recoverable'})`, async () => {
    const f = await fixture({ runs: 3, kp: false });
    const { store: source, step } = await f.resume(f.head.campaignId, () => ({ status: 'interrupted', requests: null, settledCostMicros: null }));
    const id = source.campaignId, ledgerPath = join(source.dir, 'ledger.json');
    setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
      if (file.startsWith(join(f.journalDir, 'entries') + '/') && JSON.parse(readFileSync(ledgerPath)).runs[0].status === 'paused')
        throw new Error('cut after paused ledger rename');
    } });
    try { await assert.rejects(step(), /cut after paused ledger rename/); }
    finally { setRunLeaseTestHooksForTests(); }
    assert.equal((await f.journal()).at(-1).status, 'running');
    const reopened = await f.open(id), p = f.port(reopened);
    if (damage === 'competing claim') {
      const claimFile = join(f.journalDir, 'shards', readdirSync(join(f.journalDir, 'shards'))[0]);
      json(claimFile, { ...JSON.parse(readFileSync(claimFile)), campaignId: 'another-campaign' });
    }
    if (damage === 'authoritative run still running') f.outcomes.set('fake-1-0', { status: 'running' });
    assert.equal((await c.verifyGoalCampaignLedger(reopened, p, f.time)).kind, 'verified');
    const terms = { ...reopened.consent.binding, launchFactsSha256: 'd'.repeat(64) };
    const create = source => c.createGoalCampaign(f.cwd, f.plan, terms, f.time(), source);
    if (damage) {
      await assert.rejects(create(reopened), /retirement evidence differs/);
      assert.equal(await c.goalCampaignSuccessor(reopened), null, 'invalid intent did not retire the source');
      assert.equal((await f.journal()).at(-1).status, 'running');
      return;
    }
    const intent = join(f.journalDir, 'continuations', `${id}.json`);
    setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) { if (file === intent) throw new Error('cut before intent'); } });
    try { await assert.rejects(create(reopened), /cut before intent/); }
    finally { setRunLeaseTestHooksForTests(); }
    assert.equal(await c.goalCampaignSuccessor(reopened), null);
    const child = await create(reopened), cp = f.port(child);
    await assert.rejects(c.assertNotGoalCampaignShard(f.cwd, 'fake-1-0'),
      new RegExp(`/workflow goal campaign resume ${child.campaignId}`));
    let resumed = 0;
    cp.start = () => assert.fail('must not dispatch a new shard');
    cp.resumeInPlace = async (runId, commitReset) => {
      assert.equal(runId, 'fake-1-0');
      await commitReset(async () => { f.outcomes.set(runId, OK); resumed++; }); return true;
    };
    assert.equal((await c.stepGoalCampaign(child, cp, f.time)).status, 'achieved');
    const entries = await f.journal();
    assert.equal(entries.filter(e => e.status === 'paused' && e.goalRunId === 'fake-1-0').length, 1);
    assert.equal(entries.filter(e => e.type === 'retire' && e.campaignId === id).length, 1);
    assert.equal(entries.filter(e => e.status === 'achieved' && e.goalRunId === 'fake-1-0').length, 1);
    assert.deepEqual([resumed, f.started.length, (await f.view()).settledCostMicros], [1, 1, OK.settledCostMicros]);
  });

test('LF: KP head forks into three workers; inherited outcomes and cost count once after cross-worker completion', async () => {
  const f = await fixture();
  const text = await c.formatGoalCampaignPartitionFork(f.head, 3, f.port(f.head), 1000);
  for (const re of [/Worker 1\/3/, /Worker 2\/3/, /Worker 3\/3/, /Shared stop line/, /per worker.*total/, /K = 1 per table/, /unchanged/, /Timing metrics are not comparable/]) assert.match(text, re);
  const ids = await f.fork(), headLedger = await f.head.readLedger();
  assert.equal(headLedger.stopReason, 'superseded');
  const blocked = headLedger.runs[0];
  const owningWorker = ids.find((_, i) => c.goalCampaignOwns(c.goalCampaignPartition(i + 1, ids.length), blocked.index));
  assert.equal(blocked.goalRunId, 'fake-1-0');
  assert.ok(owningWorker);
  await assert.rejects(c.assertNotGoalCampaignShard(f.cwd, blocked.goalRunId),
    new RegExp(`/workflow goal campaign resume ${owningWorker}`));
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
    if (boundary === 'ledger') assert.deepEqual((await f.view()).pendingSettlements, [1]);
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
    if (boundary === 'ledger') assert.deepEqual((await f.view()).pendingSettlements, [], 'resume recovers before asking');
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

const disk = (dir, name = 'ledger.json') => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const noStart = (store, adapter, now) => c.stepGoalCampaign(store, { ...adapter, start: () => assert.fail('unexpected paid start') }, now);

for (const point of ['stop link fails', 'ledger rename fails', 'after stopped ledger']) {
  test(`R2-STOP: drift ${point}`, async () => {
    const f = await fixture({ runs: 9, kp: false }), ids = await f.fork(), w = await f.resume(ids[0]);
    assert.equal((await w.step()).status, 'achieved');
    w.adapter.currentBindingSha256 = async () => null;
    const before = await f.journal();
    setRunLeaseTestHooksForTests({
      onBeforeAtomicRename({ file }) { if (point === 'ledger rename fails' && file === join(w.store.dir, 'ledger.json')) throw Error('drift crash'); },
      onBeforeExclusiveLink({ file }) { if (point === 'stop link fails' && file.startsWith(entriesPath(f))) throw Error('drift crash'); },
    });
    try {
      if (point === 'after stopped ledger') assert.equal((await w.step()).reason, 'drift');
      else await assert.rejects(w.step(), /drift crash/);
    } finally { setRunLeaseTestHooksForTests(); }
    assert.equal(disk(w.store.dir).state, point === 'after stopped ledger' ? 'stopped' : 'running');
    if (point === 'stop link fails') {
      assert.deepEqual(await f.journal(), before, 'failed veto cannot leave a committed local stop');
      assert.equal((await w.step()).reason, 'drift');
    }
    for (const id of ids.slice(1)) {
      const sibling = await f.resume(id);
      assert.equal((await noStart(sibling.store, sibling.adapter, f.time)).reason, 'table-stopped');
    }
    assert.equal(f.started.length, 1);
    assert.equal((await f.journal()).filter(e => e.type === 'claim').length, 1);
    assert.equal((await f.journal()).filter(e => e.type === 'table-stop').length, 1);
    const owner = await f.open(ids[0]);
    assert.equal((await noStart(owner, f.port(owner), f.time)).reason, 'drift', 'sealed veto still applies if the live binding recovered');
    assert.equal(disk(owner.dir).runs[3].status, 'refused-drift');
  });
}

async function failSettlement(f, w, g, operation, point) {
  await Promise.race([g.entered, operation]);
  let links = 0;
  setRunLeaseTestHooksForTests({
    onBeforeAtomicRename({ file }) { if (point === 'ledger' && file === join(w.store.dir, 'ledger.json')) throw Error('settlement crash'); },
    onBeforeExclusiveLink({ file }) { if (point === 'terminal' && file.startsWith(entriesPath(f)) && ++links === 2) throw Error('settlement crash'); },
  });
  try { g.release(); await assert.rejects(operation, /settlement crash/); }
  finally { setRunLeaseTestHooksForTests(); }
}

for (const later of [OK, { ...UNKNOWN, status: 'interrupted' }]) {
  test(`R2-FENCE: sealed UNKNOWN beats later ${later.status} after ledger failure`, async () => {
    const f = await fixture({ runs: 50, kp: false }), ids = await f.fork(), g = gate();
    const w = await f.resume(ids[0], () => UNKNOWN, g.hold);
    await failSettlement(f, w, g, w.step(), 'ledger');
    assert.equal(disk(w.store.dir).runs[0].status, 'running');
    f.outcomes.set('fake-1-0', later);
    const sibling = await f.resume(ids[1]);
    assert.equal((await noStart(sibling.store, sibling.adapter, f.time)).settlement, true);
    const owner = await f.open(ids[0]), adapter = f.port(owner);
    adapter.observe = () => assert.fail('sealed settlement must not be repriced');
    assert.equal(await c.confirmGoalCampaignResume(owner, adapter, () => assert.fail('asked before repairing'), f.time), 'over');
    assert.equal((await f.view()).settledCostMicros, 0);
    assert.deepEqual((await f.view()).pendingSettlements, []);
    assert.equal(disk(owner.dir).runs[0].status, 'unknown');
    f.outcomes.set('fake-1-0', BOUNDED);
    const check = await c.goalCampaignTableStopReleaseCheck(owner, f.port(owner));
    assert.ok(check.ok, check.reason);
    await c.continueGoalCampaignAfterTableStop(f.cwd, f.plan, kpTerms(owner, check.plan), f.time(), owner, f.port(owner), 'separate KP');
    assert.equal((await f.view()).settledCostMicros, BOUNDED.settledCostMicros);
    const entries = await f.journal();
    assert.equal(entries.filter(e => e.settlementSeq !== undefined).length, 1);
    assert.equal(entries.filter(e => e.type === 'table-stop-release').length, 1);
  });
}

test('R2-RECOVER: replay does not waive normal verification of older settled runs', async () => {
  const f = await fixture({ kp: false }), ids = await f.fork(), w = await f.resume(ids[0]);
  assert.equal((await w.step()).status, 'achieved');
  const g = gate(), p = f.port(w.store, () => UNKNOWN, g.hold);
  await failSettlement(f, w, g, c.stepGoalCampaign(w.store, p, f.time), 'ledger');
  const reopened = await f.open(ids[0]), observed = [];
  assert.equal(await c.confirmGoalCampaignResume(reopened, { observe: async id => {
    observed.push(id);
    return f.outcomes.get(id);
  } }, () => assert.fail('stopped worker cannot resume'), f.time), 'over');
  assert.deepEqual(observed, ['fake-1-0']);
  assert.equal(disk(reopened.dir).runs[3].status, 'unknown');
  assert.deepEqual((await f.view()).pendingSettlements, []);
});

for (const repair of ['complete sibling step', 'verified KP continue']) {
  test(`R2-RECOVER: ${repair} acknowledges durable ledger without an admission`, async () => {
    const f = await fixture({ runs: 50, kp: false }), ids = await f.fork();
    const siblings = await Promise.all(ids.slice(1).map(id => f.resume(id)));
    for (const sibling of siblings) assert.equal((await c.runGoalCampaign(sibling.store, sibling.adapter, f.time)).kind, 'complete');
    const g = gate(), w = await f.resume(ids[0], () => UNKNOWN, g.hold);
    await failSettlement(f, w, g, w.step(), 'terminal');
    assert.deepEqual((await f.view()).pendingSettlements, [1]);
    const starts = f.started.length;
    if (repair === 'complete sibling step') assert.equal((await noStart(siblings[0].store, siblings[0].adapter, f.time)).kind, 'complete');
    const owner = await f.open(ids[0]), p = f.port(owner);
    assert.equal((await c.verifyGoalCampaignLedger(owner, p, f.time)).ledger.stopReason, 'unknown');
    assert.deepEqual((await f.view()).pendingSettlements, []);
    f.outcomes.set('fake-1-0', BOUNDED);
    const check = await c.goalCampaignTableStopReleaseCheck(owner, p);
    assert.ok(check.ok, check.reason);
    const child = await c.continueGoalCampaignAfterTableStop(f.cwd, f.plan, kpTerms(owner, check.plan), f.time(), owner, p, 'verified recovery');
    assert.equal((await child.readLedger()).runs[0].status, 'unknown-trial');
    const entries = await f.journal();
    assert.equal(entries.filter(e => e.index === 1 && e.settlementSeq !== undefined).length, 1);
    assert.equal(entries.filter(e => e.type === 'table-stop-release').length, 1);
    assert.equal(f.started.length, starts);
  });
}

for (const point of ['before denial', 'after denial', 'after unlink']) {
  test(`R2-DENY: settlement wins claim CAS; restart ${point}`, async () => {
    const f = await fixture({ runs: 9, kp: false }), ids = await f.fork(), g1 = gate(), g2 = gate();
    const owner = await f.resume(ids[0], () => OK, g1.hold), denied = await f.resume(ids[1]);
    const original = owner.step();
    await Promise.race([g1.entered, original]);
    const seq = (await f.journal()).length;
    const entry = n => join(entriesPath(f), `${String(n).padStart(8, '0')}.json`);
    const claim = join(f.journalDir, 'shards', '2.claim.json');
    const ledger = join(denied.store.dir, 'ledger.json');
    let heldClaim = false, fence = false;
    const terminal = gate();
    setRunLeaseTestHooksForTests({
      async onBeforeExclusiveLink({ file }) {
        if (file === entry(seq) && !heldClaim) { heldClaim = true; await g2.hold(); }
        if (file === entry(seq + 1) && fence) {
          // Hold the terminal at its first CAS; the denial advances that same sequence instead.
          if (existsSync(join(f.journalDir, 'settlements', `${seq}.json`))) { fence = false; await terminal.hold(); return; }
        }
        if (file === entry(seq + 1) && !fence && point === 'before denial') throw Error('denial crash');
      },
      onAfterExclusiveLink({ file }) {
        if (file === entry(seq)) fence = true;
        if (file === entry(seq + 1) && point === 'after denial') throw Error('denial crash');
      },
      onBeforeAtomicRename({ file }) {
        if (file === ledger && heldClaim && point === 'after unlink') {
          assert.equal(existsSync(claim), false);
          throw Error('denial crash');
        }
      },
    });
    const rejected = assert.rejects(denied.step(), /denial crash/);
    try {
      await Promise.race([g2.entered, rejected]);
      g1.release();
      await Promise.race([terminal.entered, original]);
      g2.release();
      await rejected;
      assert.equal(f.started.length, 1);
      assert.equal(disk(denied.store.dir).runs[1].status, 'starting');
      assert.equal(existsSync(claim), point !== 'after unlink');
    } finally { setRunLeaseTestHooksForTests(); g1.release(); g2.release(); terminal.release(); }
    assert.equal((await original).status, 'achieved');
    const recovered = await f.resume(ids[1]);
    assert.equal(disk(denied.store.dir).runs[1].status, 'pending');
    assert.equal(existsSync(claim), false);
    assert.equal((await recovered.step()).status, 'achieved');
    const entries = await f.journal();
    const denials = entries.filter(e => e.type === 'claim-denied');
    assert.deepEqual(denials.map(e => [e.deniedIndex, e.attempt]), [[2, 0]]);
    assert.equal(entries.filter(e => e.type === 'claim' && e.index === 2).length, 1);
    assert.equal(entries.filter(e => e.status === 'unknown' || e.type === 'table-stop').length, 0);
    assert.equal(f.started.filter(s => s.index === 2).length, 1);
  });
}

test('R2-DENY: crash after an admitted start stays UNKNOWN, not a denied generation', async () => {
  const f = await fixture({ runs: 9, kp: false }), ids = await f.fork(), w = await f.resume(ids[0]);
  setRunLeaseTestHooksForTests({ onBeforeAtomicRename({ file }) {
    if (file === join(w.store.dir, 'ledger.json') && f.started.length) throw Error('admitted crash');
  } });
  try { await assert.rejects(w.step(), /admitted crash/); }
  finally { setRunLeaseTestHooksForTests(); }
  const reopened = await f.resume(ids[0]);
  assert.equal((await noStart(reopened.store, reopened.adapter, f.time)).reason, 'unknown');
  assert.equal((await f.journal()).some(e => e.type === 'claim-denied'), false);
  assert.equal(f.started.length, 1);
});

for (const point of ['amendment', 'intent', 'child consent', 'child ledger', 'source marker', 'source ledger', 'commit', 'after commit']) {
  test(`R2-LA-PUBLISH: retry at ${point} preserves the three-worker lineage and costs`, async () => {
    const f = await fixture({ runs: 180 }), ids = await f.fork(), w = await f.resume(ids[0], () => BOUNDED);
    assert.equal((await w.step()).status, 'unknown-trial');
    await w.store.requestControl('pause');
    assert.equal((await w.step()).kind, 'paused');
    const terms = store => ({ ...store.consent.binding, unknownTrials: c.goalCampaignUnknownTrialRuleV2(f.plan) });
    const amend = (store, t = terms(store)) => c.continueGoalCampaignWithUnknownTrialAmendment(f.cwd, f.plan, t, f.time(), store, f.port(store), 'R2 LA');
    const id = `campaign-${f.plan.tableId}-${c.goalCampaignBinding(f.plan, terms(w.store)).bindingSha256.slice(0, 12)}`;
    const dir = join(w.store.dir, '..', id);
    let entries = 0;
    setRunLeaseTestHooksForTests({
      onBeforeExclusiveLink({ file }) {
        const link = file.startsWith(entriesPath(f));
        if (link) entries++;
        if ((point === 'amendment' && link && entries === 1) || (point === 'commit' && link && entries === 2)
          || (point === 'intent' && file.startsWith(join(f.journalDir, 'continuations')))
          || (point === 'child consent' && file === join(dir, 'consent.json'))
          || (point === 'child ledger' && file === join(dir, 'ledger.json'))
          || (point === 'source marker' && file === join(w.store.dir, 'retired.json'))) throw Error('publication crash');
      },
      onBeforeAtomicRename({ file }) {
        if (point === 'source ledger' && file === join(w.store.dir, 'ledger.json')) throw Error('publication crash');
      },
      onAfterExclusiveLink({ file }) {
        if (point === 'after commit' && file.startsWith(entriesPath(f)) && entries === 2) throw Error('publication crash');
      },
    });
    try { await assert.rejects(amend(w.store), /publication crash/); }
    finally { setRunLeaseTestHooksForTests(); }
    if (existsSync(join(dir, 'consent.json')) && point !== 'after commit') {
      const partial = await f.open(id);
      await assert.rejects(c.confirmGoalCampaignResume(partial, f.port(partial), () => assert.fail('partial child asked')), /has not committed/);
    }
    if (point === 'child consent') await assert.rejects(c.createGoalCampaign(f.cwd, f.plan, terms(w.store), f.time()), /reserved by a continuation/);
    const owner = await f.open(ids[0]);
    if (point === 'amendment' || point === 'intent') assert.equal((await c.verifyGoalCampaignLedger(owner, f.port(owner))).kind, 'verified');
    else await assert.rejects(amend(owner, { ...terms(owner), stopLineMicros: terms(owner).stopLineMicros + 1 }), /already consented binding/);
    assert.equal((await amend(owner)).campaignId, id);
    for (const otherId of ids.slice(1)) {
      const other = await f.open(otherId);
      assert.equal((await c.verifyGoalCampaignLedger(other, f.port(other))).kind, 'verified');
      const next = await amend(other), resumed = await f.resume(next.campaignId);
      assert.equal((await resumed.step()).status, 'achieved');
    }
    const successor = await f.resume(id);
    assert.equal((await successor.step()).status, 'achieved');
    const advanced = disk(dir);
    assert.equal((await c.recoverGoalCampaignContinuation(owner)).campaignId, id);
    assert.deepEqual(disk(dir), advanced);
    assert.equal(disk(owner.dir).stopReason, 'superseded');
    assert.equal(c.goalCampaignUnknownTrialCount(await f.journal()), 2);
    assert.equal((await f.view()).settledCostMicros, 1200);
    assert.equal((await f.journal()).filter(e => e.type === 'rules-amendment' && e.toRule?.max === 9).length, 1);
  });
}

for (const [kind, point] of [['KP', 'release'], ['KB', 'intent'], ['KP', 'ledger'], ['KB', 'ledger']]) {
  test(`R2-LA-PUBLISH: ${kind} retry before ${point}`, async () => {
    const f = await fixture({ kp: false }), ids = await f.fork(), w = await f.resume(ids[0], () => UNKNOWN);
    assert.equal((await w.step()).reason, 'unknown');
    f.outcomes.set('fake-1-0', kind === 'KP' ? BOUNDED : ORCH);
    const check = await c.goalCampaignTableStopReleaseCheck(w.store, w.adapter);
    assert.ok(check.ok, check.reason);
    const terms = kind === 'KP' ? kpTerms(w.store, check.plan) : { ...w.store.consent.binding, restartReleaseStopSeq: check.plan.stopSeq };
    const nextId = `campaign-${f.plan.tableId}-${c.goalCampaignBinding(f.plan, terms).bindingSha256.slice(0, 12)}`;
    const continueOwner = s => c.continueGoalCampaignAfterTableStop(f.cwd, f.plan, terms, f.time(), s, f.port(s), 'publication retry');
    let seq = 0;
    setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
      if ((point === 'release' && file.startsWith(entriesPath(f)) && ++seq === 2)
        || (point === 'intent' && file.startsWith(join(f.journalDir, 'continuations')))
        || (point === 'ledger' && file === join(w.store.dir, '..', nextId, 'ledger.json'))) throw Error('release crash');
    } });
    try { await assert.rejects(continueOwner(w.store), /release crash/); }
    finally { setRunLeaseTestHooksForTests(); }
    const reopened = await f.open(ids[0]);
    if (point !== 'ledger') assert.equal((await c.verifyGoalCampaignLedger(reopened, f.port(reopened), f.time)).kind, 'verified');
    const child = await continueOwner(reopened);
    assert.equal(child.campaignId, nextId);
    assert.equal((await c.verifyGoalCampaignLedger(child, f.port(child), f.time)).kind, 'verified');
    const journal = await f.journal();
    assert.equal(journal.filter(e => e.type === 'rules-amendment').length, 1);
    assert.equal(journal.filter(e => e.type === 'table-stop-release').length, 1);
    const ledger = await child.readLedger();
    assert.equal(ledger.settledCostMicros, kind === 'KP' ? BOUNDED.settledCostMicros : f.terms.infraRestart.chargeMicros);
    assert.equal(ledger.runs[0].status, kind === 'KP' ? 'unknown-trial' : 'pending');
    if (kind === 'KB') assert.equal(ledger.runs[0].restarts[0].notBefore, journal.find(e => e.type === 'table-stop-release').notBefore);
  });
}

test('R2-LA-PUBLISH: LD re-bound before commit fences sibling admission and replays once', async () => {
  const f = await fixture(), ids = await f.fork(), w = await f.open(ids[0]);
  const p = f.port(w);
  assert.equal((await c.verifyGoalCampaignLedger(w, p)).kind, 'verified');
  const la = await c.continueGoalCampaignWithUnknownTrialAmendment(f.cwd, f.plan,
    { ...w.consent.binding, unknownTrials: c.goalCampaignUnknownTrialRuleV2(f.plan) }, f.time(), w, p, 'LA before LD');
  await la.requestControl('pause');
  assert.equal((await c.stepGoalCampaign(la, f.port(la), f.time)).kind, 'paused');
  f.outcomes.set('fake-3-0', { ...BOUNDED, settledCostMicros: 800, legacyBoundMicros: BOUNDED.settledCostMicros });
  const terms = { ...la.consent.binding, unknownBound: c.GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD };
  const amend = s => c.continueGoalCampaignWithBoundAmendment(f.cwd, f.plan, terms, f.time(), s, f.port(s), 'LD retry');
  let links = 0;
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file.startsWith(entriesPath(f)) && ++links === 4) throw Error('LD before commit');
  } });
  try { await assert.rejects(amend(la), /LD before commit/); }
  finally { setRunLeaseTestHooksForTests(); }
  const sibling = await f.resume(ids[1]);
  const messages = [];
  const idle = new Error('end publication wait');
  await assert.rejects(c.runGoalCampaign(sibling.store, { ...sibling.adapter,
    start: () => assert.fail('started before LD commit'), idle: async () => { throw idle; },
  }, f.time, step => messages.push(c.formatGoalCampaignWait(sibling.store.campaignId, step))), error => error === idle);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /table continuation publication is incomplete; retry/);
  assert.ok(messages[0].includes(`/workflow goal campaign continue ${la.campaignId} on the source worker`));
  assert.doesNotMatch(messages[0], /backoff|until/);
  const owner = await f.open(la.campaignId);
  const child = await amend(owner);
  assert.deepEqual((await f.view()).pendingPublications, []);
  assert.equal((await f.view()).settledCostMicros, 1100);
  assert.equal((await f.journal()).filter(e => e.type === 'run' && e.campaignId === child.campaignId).length, 1);
  assert.equal((await c.verifyGoalCampaignLedger(child, f.port(child))).kind, 'verified');
  assert.equal((await sibling.step()).status, 'achieved');
});

for (const point of ['admission', 'claim CAS', 'table veto']) {
  test(`R3-STOP-IO: entry EIO at ${point} cannot leave a local-only table verdict`, async t => {
    const f = await fixture({ runs: 9, kp: false }), ids = await f.fork(), w = await f.resume(ids[0]), sibling = await f.resume(ids[1]);
    const entryPath = join(entriesPath(f), '00000000.json');
    const before = await f.journal();
    const io = Object.assign(new Error('journal read EIO'), { code: 'EIO' });
    let fail = false, hits = 0;
    const original = fs.readFile;
    const mock = t.mock.method(fs, 'readFile', async (file, ...args) => {
      if (fail && file === entryPath) { hits++; throw io; }
      return original(file, ...args);
    });
    syncBuiltinESMExports();
    const ledger = disk(w.store.dir);
    if (point === 'admission') {
      const live = w.adapter.currentBindingSha256;
      w.adapter.currentBindingSha256 = () => { fail = true; return live(); };
    } else if (point === 'claim CAS') {
      setRunLeaseTestHooksForTests({ onAfterExclusiveLink({ file }) {
        if (file === join(f.journalDir, 'shards', '1.claim.json')) fail = true;
      } });
    } else {
      // Force a real trusted-ledger mismatch, but keep journal reads healthy until stopWith must publish its veto.
      json(join(w.store.dir, 'ledger.json'), { ...ledger, updatedAt: ledger.updatedAt + 1 });
      const read = w.store.readLedger;
      w.store.readLedger = () => { fail = true; return read(); };
    }
    try { await assert.rejects(w.step(), error => error === io); }
    finally { mock.mock.restore(); syncBuiltinESMExports(); setRunLeaseTestHooksForTests(); }
    assert.ok(hits > 0);
    assert.equal(f.started.length, 0);
    assert.equal(disk(w.store.dir).runs[0].status, point === 'claim CAS' ? 'starting' : 'pending');
    assert.equal(disk(w.store.dir).stopReason, undefined);
    assert.deepEqual(await f.journal(), before);
    // Without reopening W1, admission after recovery must agree with what the table actually knows.
    assert.equal((await sibling.step()).status, 'achieved');
    if (point === 'table veto') {
      setRunLeaseTestHooksForTests({ onBeforeAtomicRename({ file }) {
        if (file === join(w.store.dir, 'ledger.json')) throw new Error('after tamper veto');
      } });
      try { await assert.rejects(w.step(), /after tamper veto/); }
      finally { setRunLeaseTestHooksForTests(); }
      assert.equal(disk(w.store.dir).state, ledger.state);
      assert.equal((await f.view()).tableStop.reason, 'tampered');
      assert.equal((await noStart(sibling.store, sibling.adapter, f.time)).reason, 'table-stopped');
      assert.equal((await w.step()).reason, 'tampered');
      assert.equal(disk(w.store.dir).stopReason, 'tampered');
    }
    assert.equal(f.started.length, 1);
    if (point === 'claim CAS') {
      const owner = await f.resume(ids[0]);
      assert.equal(disk(owner.store.dir).runs[0].status, 'pending');
      assert.equal((await owner.step()).status, 'achieved');
      assert.equal((await f.journal()).filter(e => e.type === 'claim' && e.index === 1).length, 1);
    }
  });
}

test('R3-STOP-IO: verified hash corruption refuses both workers without a local-only stop', async () => {
  const f = await fixture({ runs: 9, kp: false }), ids = await f.fork();
  const a = await f.resume(ids[0]), b = await f.resume(ids[1]);
  const path = join(entriesPath(f), '00000000.json'), original = disk(entriesPath(f), '00000000.json');
  json(path, { ...original, prevSha256: '0'.repeat(64) });
  assert.equal((await f.view()).journalOk, false);
  for (const w of [a, b]) {
    const before = disk(w.store.dir);
    assert.equal((await noStart(w.store, w.adapter, f.time)).reason, 'tampered');
    assert.deepEqual(disk(w.store.dir), before);
  }
  assert.equal(f.started.length, 0);
  json(path, original);
  assert.equal((await b.step()).status, 'achieved');
});

test('R3-LIVE-OBSERVE: failed running append, real resume observes live and later settles the same attempt once', async t => {
  const f = await fixture({ runs: 9, kp: false }), ids = await f.fork(), w = await f.resume(ids[0]);
  const { default: extension, goalCampaignRunnerForTests } = await import('../../.tmp/unit/extension.js');
  const commands = new Map(), handlers = new Map(), notices = [];
  let notifyLive, timer;
  const checkedLive = new Promise(resolve => { notifyLive = resolve; });
  extension({ on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); }, registerCommand(name, value) { commands.set(name, value); },
    registerTool() {}, getThinkingLevel() { return 'medium'; }, sendMessage() {} });
  const ctx = { cwd: f.cwd, hasUI: true, mode: 'tui', model: profile,
    modelRegistry: { getAvailable: () => [{ provider: profile.provider, id: profile.model, name: profile.model, reasoning: true }] },
    sessionManager: { getSessionId: () => 'lf-r3', getSessionFile: () => join(f.cwd, 'session.jsonl'), getCwd: () => f.cwd },
    ui: { notify(msg) { notices.push(String(msg)); if (String(msg).includes('waiting for that same run')) notifyLive(); },
      setStatus() {}, setWidget() {}, input: async () => assert.fail('unexpected input'),
      select: async title => String(title).startsWith('Resume this campaign?') ? 'Run' : 'Cancel' } };
  for (const fn of handlers.get('session_start') ?? []) await fn({}, ctx);
  const shutdown = async () => { for (const fn of handlers.get('session_shutdown') ?? []) await fn({}, ctx); };
  t.after(() => clearTimeout(timer));
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file.startsWith(entriesPath(f)) && disk(w.store.dir).runs[0].status === 'running') throw new Error('running append failed');
  } });
  try { await assert.rejects(w.step(), /running append failed/); }
  finally { setRunLeaseTestHooksForTests(); }
  const id = disk(w.store.dir).runs[0].goalRunId;
  assert.equal(id, 'fake-1-0');
  const runDir = join(f.cwd, '.pi', 'workflows', id);
  mkdirSync(runDir, { recursive: true });
  json(join(runDir, 'run.json'), { schemaVersion: 1, runId: id, cwd: f.cwd, status: 'running', goalParticipation: {},
    tasks: [{ taskId: 'task-1', kind: 'goal', status: 'running', pid: process.pid }] });
  try {
    await commands.get('workflow').handler(`goal campaign resume ${w.store.campaignId}`, ctx);
    await Promise.race([checkedLive, goalCampaignRunnerForTests(f.cwd), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('live observation timed out')), 15_000);
    })]);
    assert.ok(notices.some(msg => msg.includes('waiting for that same run')), notices.join('\n'));
    assert.deepEqual((await f.view()).inFlight.map(e => [e.index, e.boundMicros]), [[1, w.store.consent.binding.inFlightBoundMicros]]);
    assert.ok(!(await f.journal()).some(e => e.type === 'settling' || e.status === 'unknown' || e.type === 'table-stop'));
    assert.equal(disk(w.store.dir).runs[0].goalRunId, id);
  } finally { clearTimeout(timer); await shutdown(); }
  // Offline fixture supplies the achieved outcome of this same attempt (no model and no second launch).
  const owner = await f.resume(ids[0]);
  f.outcomes.set(id, { status: 'running' });
  const steps = [];
  assert.deepEqual(await c.runGoalCampaign(owner.store, { ...owner.adapter,
    start: () => assert.fail('must not start a second run while resolving the live attempt'),
    idle: async () => { f.outcomes.set(id, OK); await owner.store.requestControl('pause'); },
  }, f.time, step => steps.push(step)), { kind: 'paused' });
  assert.equal(steps[0].liveRun, true);
  const entries = await f.journal();
  assert.deepEqual(entries.filter(e => e.settlementSeq !== undefined).map(e => [e.goalRunId, e.status, e.settledCostMicros]), [[id, 'achieved', 100]]);
  assert.ok(!entries.some(e => e.status === 'unknown' || e.type === 'table-stop'));
  assert.equal((await f.view()).settledCostMicros, 100);
  assert.equal(f.started.length, 1);
});

for (const outcome of [OK, UNKNOWN]) {
  test(`R3-CANCEL-FENCE: staging ENOSPC during cancel replays ${outcome.status} before stopping`, async () => {
    const f = await fixture({ runs: 9, kp: false }), ids = await f.fork(), g = gate(), w = await f.resume(ids[0], () => outcome, g.hold);
    const operation = w.step();
    await Promise.race([g.entered, operation]);
    await w.store.requestControl('cancel');
    const enospc = Object.assign(new Error('staging disk full'), { code: 'ENOSPC' });
    setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
      if (file.startsWith(join(f.journalDir, 'settlements'))) throw enospc;
    } });
    try { g.release(); await assert.rejects(operation, error => error === enospc); }
    finally { setRunLeaseTestHooksForTests(); }
    const before = await f.view();
    assert.deepEqual(before.pendingSettlements, [1]);
    assert.equal(disk(w.store.dir).runs[0].status, 'running');
    const fence = (await f.journal()).find(e => e.type === 'settling');
    assert.equal(existsSync(join(f.journalDir, 'settlements', `${fence.seq}.json`)), false);
    const sibling = await f.resume(ids[1]);
    assert.equal((await noStart(sibling.store, sibling.adapter, f.time)).settlement, true);
    const owner = await f.resume(ids[0]);
    assert.equal((await owner.store.readControl()).cancel, true);
    assert.equal((await noStart(owner.store, owner.adapter, f.time)).reason, outcome === OK ? 'cancelled' : 'unknown');
    assert.deepEqual((await f.view()).pendingSettlements, []);
    assert.deepEqual((await f.journal()).filter(e => e.settlementSeq === fence.seq).map(e => e.status), [outcome.status]);
    assert.equal((await f.view()).settledCostMicros, outcome.settledCostMicros ?? 0);
    if (outcome === OK) assert.equal((await sibling.step()).status, 'achieved');
    else assert.equal((await noStart(sibling.store, sibling.adapter, f.time)).reason, 'table-stopped');
    assert.equal(f.started.filter(e => e.campaignId === ids[0]).length, 1);
  });
}

test('R3-CANCEL-FENCE: cancelled held run acknowledges a missing staging file without resuming in place', async () => {
  const f = await fixture({ runs: 9, kp: false }), ids = await f.fork();
  const w = await f.resume(ids[0], () => ({ ...UNKNOWN, status: 'interrupted' }));
  assert.equal((await w.step()).kind, 'paused');
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file.startsWith(join(f.journalDir, 'settlements'))) throw Object.assign(new Error('held staging disk full'), { code: 'ENOSPC' });
  } });
  try { await assert.rejects(w.step(), { code: 'ENOSPC' }); }
  finally { setRunLeaseTestHooksForTests(); }
  assert.deepEqual((await f.view()).pendingSettlements, [1]);
  await w.store.requestControl('cancel');
  const owner = await f.resume(ids[0]);
  owner.adapter.resumeInPlace = () => assert.fail('cancelled run resumed in place');
  assert.equal((await noStart(owner.store, owner.adapter, f.time)).reason, 'cancelled');
  assert.deepEqual((await f.view()).pendingSettlements, []);
  assert.equal(disk(owner.store.dir).runs[0].status, 'paused', 'the Goal record is still held, not falsely billed as finished');
  assert.equal((await f.view()).settledCostMicros, 0);
  assert.equal(f.started.length, 1);
});

test('R3-KP-RETRY-TARGET: retry after own release and a later released sibling stop inherits only the source run', async () => {
  const f = await fixture({ runs: 100, kp: false }), ids = await f.fork();
  const finishKP = (store, plan) => c.continueGoalCampaignAfterTableStop(f.cwd, f.plan, kpTerms(store, plan), f.time(), store, f.port(store), 'R3 KP');
  const stopWorker = async (worker, cost) => {
    const w = await f.resume(ids[worker], () => UNKNOWN);
    assert.equal((await w.step()).reason, 'unknown');
    f.outcomes.set(`fake-${worker + 1}-0`, { ...BOUNDED, settledCostMicros: cost });
    const check = await c.goalCampaignTableStopReleaseCheck(w.store, w.adapter);
    assert.ok(check.ok, check.reason);
    return [w.store, check.plan];
  };
  const [a, releaseA] = await stopWorker(0, 300);
  setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file.startsWith(join(f.journalDir, 'continuations'))) throw new Error('after KP release, before intent');
  } });
  try { await assert.rejects(finishKP(a, releaseA), /after KP release/); }
  finally { setRunLeaseTestHooksForTests(); }
  assert.equal(await c.recoverGoalCampaignContinuation(a), null);
  const [b, releaseB] = await stopWorker(1, 750);
  const childB = await finishKP(b, releaseB);
  assert.equal((await childB.readLedger()).settledCostMicros, 750);
  const owner = await f.open(ids[0]), p = f.port(owner);
  assert.equal((await c.verifyGoalCampaignLedger(owner, p, f.time)).kind, 'verified');
  const retry = await c.goalCampaignTableStopReleaseCheck(owner, p);
  assert.ok(retry.ok, retry.reason);
  assert.equal(retry.plan.alreadyReleased, true);
  assert.deepEqual([retry.plan.stopSeq, retry.plan.index, retry.plan.goalRunId, retry.plan.unknownTrial.settledCostMicros],
    [releaseA.stopSeq, 1, 'fake-1-0', 300]);
  const child = await finishKP(owner, retry.plan);
  assert.equal((await child.readLedger()).settledCostMicros, 300);
  assert.equal((await finishKP(owner, retry.plan)).campaignId, child.campaignId);
  const entries = await f.journal();
  assert.deepEqual(entries.filter(e => e.type === 'table-stop-release').map(e => [e.stopSeq, e.settledCostMicros]), [[releaseA.stopSeq, 300], [releaseB.stopSeq, 750]]);
  assert.equal(entries.filter(e => e.type === 'retire' && e.campaignId === ids[0]).length, 1);
  assert.equal((await f.view()).settledCostMicros, 1050);
  assert.equal(f.started.length, 2);
});

const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value)
  : Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
    : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;

test('R2 legacy: released single-worker KP history in the 3c343dc layout forks without settlement or publication records', async () => {
  const f = await fixture();
  // Construct the old on-disk format (no new publication field, staged settlement, or keyed amendment).
  const consent = disk(f.head.dir, 'consent.json');
  delete consent.continuationPublication;
  json(join(f.head.dir, 'consent.json'), consent);
  rmSync(join(f.journalDir, 'continuations'), { recursive: true, force: true });
  const entries = structuredClone(await f.journal());
  assert.ok(!entries.some(e => e.type === 'settling'));
  let prev = entries[0].prevSha256;
  for (const entry of entries) {
    entry.prevSha256 = prev;
    delete entry.publicationSha256;
    delete entry.releaseForStopSeq;
    if (entry.type === 'table-stop-release') entry.amendmentSha256 = hash(canonical(entries[entry.amendmentSeq]));
    json(join(entriesPath(f), `${String(entry.seq).padStart(8, '0')}.json`), entry);
    prev = hash(canonical(entry));
  }
  const old = await f.open(f.head.campaignId);
  assert.equal((await f.view()).tableStop, null);
  const ids = await c.forkGoalCampaign(old, 3, f.port(old), f.time);
  assert.equal(ids.length, 3);
  assert.equal((await f.view()).settledCostMicros, 600);
  assert.equal(c.goalCampaignUnknownTrialCount(await f.journal()), 1);
  assert.equal((await (await f.resume(ids[0])).step()).status, 'achieved');
});
