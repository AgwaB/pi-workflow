import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as c from '../../.tmp/unit/goal-campaign.js';
import * as s from '../../.tmp/unit/store.js';
import { resumeRun, scheduleRun } from '../../.tmp/unit/engine.js';
import { planWorkflowGoalRecovery } from '../../.tmp/unit/goal-workflow-recovery.js';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
const oldRoot = new URL('../../.tmp/ks-old/dist/', import.meta.url);
const historical = existsSync(new URL('goal-campaign.js', oldRoot));
const old = historical ? await import(new URL('goal-campaign.js', oldRoot)) : c;
const legacyStore = historical ? await import(new URL('store.js', oldRoot)) : s;
const tmp = new URL('../../.tmp/', import.meta.url).pathname;
globalThis.fetch = async () => { throw new Error('KS test forbids network'); };
const sha = b => createHash('sha256').update(b).digest('hex');
const profile = { id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' };
const timeout = 'Timed out waiting for lock: ';
const pin = 'anthropic/claude-sonnet-5-5';
const cost = { status: 'achieved', settledCostMicros: 100, requests: 1 };
const UNKNOWN = { status: 'unknown', settledCostMicros: null, requests: null };
const slots = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const def = i => ({ schemaVersion: 1, name: `ks-shard-${i}`, defaultExecutionProfile: 'sci', executionProfiles: {
  sci: Object.fromEntries(slots.map(slot => [slot, { model: pin, thinking: 'medium' }])) },
  goal: { objective: `Shard ${i}.`, criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/true'], timeoutMs: 1000 } } }],
  authority: { allowedPaths: ['work/a'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });
function fixture(t, runs) {
  const cwd = realpathSync(mkdtempSync(join(tmp, 'ks-project-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'shards'));
  mkdirSync(join(cwd, 'work')); writeFileSync(join(cwd, 'work', 'a'), 'offline fixture\n');
  const table = compileScienceShardTableV1({ tableId: 'ks-t', profiles: [profile], taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 13, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  const shards = table.shards.map(x => {
    const files = {};
    for (const [key, ext, bytes] of [['goalDefinition', '.json', JSON.stringify(def(x.index))], ['nativePlan', '.PLAN.json', `plan${x.index}`],
      ['oracleTest', '.test.py', `oracle${x.index}`]]) {
      const path = `shards/s${x.index}${ext}`; writeFileSync(join(cwd, path), bytes); files[key] = { path, sha256: sha(bytes) };
    }
    return { index: x.index, repetition: x.repetition, profile, seed: x.seed, approvalId: x.approvalId, paidFrames: x.plannedPaidRequests,
      planSha256: sha(`plan${x.index}`), taskId: x.taskId, structure: x.structure, ...files };
  });
  const path = join(cwd, 'SHARD-PLAN.json');
  writeFileSync(path, JSON.stringify({ schema: 'science-shard-plan-v1', table: { ...table, shards: undefined }, tableSha256: table.tableSha256,
    tableShards: table.shards, parameters: { perRunRequestCeiling: 80 }, shards }));
  const paidFrames = table.shards.reduce((n, x) => n + x.plannedPaidRequests, 0);
  writeFileSync(join(cwd, 'COST-ESTIMATE.json'), JSON.stringify({ schema: 'science-cost-estimate-v1', runs,
    paid: { byModel: { 'claude-sonnet-5-5': { paidFrames, consentBoundUsd: 0.5 * paidFrames } } }, orchestration: { worstUsd: 0.25 * runs },
    total: { expectedUsd: 0.4 * runs, realisticWorstUsd: 0.75 * runs }, time: { expectedSerialHours: 0.2 * runs, worstSerialHours: 0.3 * runs } }));
  return { cwd, path };
}
function envelope(definition, request) {
  const roles = new Map(), mapping = definition.executionProfiles.sci;
  for (const slot of collectWorkflowProfileStageSlots(definition)) roles.set(slot.profileRole, { role: slot.profileRole, ...mapping[slot.id], origin: { model: 'fixed', thinking: 'fixed' } });
  return { executionFoundation: 'workflow-engine', request, definition,
    profile: { schemaVersion: 1, name: 'sci', source: 'builtin', templateFingerprint: workflowDefinitionFingerprint(definition), environmentDigest: 'e'.repeat(64), roles: [...roles.values()] },
    profileProposal: { schemaVersion: 1, captureRevision: 1, previousCaptureHash: null, rootProfileHash: 'f'.repeat(64), initialBase: { model: pin }, exceptions: [] },
    workflows: [], remainingDepth: 3, exclusions: ['deployment'], generationLimit: 3 };
}
async function publishOrphan(w, shard, id) {
  const definition = parseGoalWorkflowSpec(def(shard.index));
  const specPath = join(w.cwd, shard.definitionPath);
  const compiled = { schemaVersion: 1, type: 'chain', cwd: w.cwd, task: old.goalCampaignShardRequest(w.plan.tableId, shard),
    backend: { type: 'local' }, tasks: ['planner', 'goal'].map((kind, i) => ({ id: kind, kind, agent: kind,
      stageId: kind, cwd: w.cwd, agentPath: specPath, roleNames: [], runtime: { approvalMode: 'non-interactive' },
      safety: { permission: { status: 'pending' } }, dependsOn: i ? ['planner'] : [],
      ...(i ? { goal: { definition, definitionFingerprint: workflowDefinitionFingerprint(definition), usesPath: specPath } } : {}) })) };
  const { run, runDir } = await legacyStore.createRunRecord(w.cwd, compiled, specPath, { runId: id });
  run.goalParticipation = { schemaVersion: 1, resumeRequired: false, goalPaths: ['goal'] };
  await legacyStore.writeJsonAtomicDurable(join(runDir, 'compiled.json'), compiled);
  await legacyStore.writeJsonAtomicDurable(join(runDir, 'spec.json'), definition);
  // Match the legacy boundary: run.json and supervisor.json are published, then the index step throws.
  if (historical) legacyStore.setRunLeaseTestHooksForTests({ onBeforeAtomicRename({ file }) {
    if (file.endsWith('/index.json')) throw new Error(timeout + join(w.cwd, '.pi', 'workflows', 'index.lock'));
  } });
  try {
    const publish = () => legacyStore.withRunLease(w.cwd, id, signal => legacyStore.writeRunRecord(w.cwd, run, signal));
    if (historical) await assert.rejects(publish, /Timed out waiting for lock/); else await publish();
  } finally { legacyStore.setRunLeaseTestHooksForTests(); }
  const supervisorPath = join(runDir, 'supervisor.json');
  const supervisor = JSON.parse(readFileSync(supervisorPath));
  // Simulate Pi restart without touching any process (PID is above the OS allocation ceiling).
  writeFileSync(supervisorPath, JSON.stringify({ ...supervisor, pid: 2_147_483_647 }));
  return runDir;
}
function port(w, mod, getStore, getTerms, start) {
  const live = async () => mod.goalCampaignBinding(w.plan, getTerms()).bindingSha256;
  return { currentBindingSha256: live, observe: async id => w.outcomes.get(id) ?? null, wait: async id => w.outcomes.get(id),
    resumeInPlace: async () => false, idle: async ms => { w.now += ms; }, async start(shard, a) {
      const d = parseGoalWorkflowSpec(def(shard.index));
      const req = goalInvocationRequest(d, mod.goalCampaignShardRequest(w.plan.tableId, shard));
      assert.equal(await mod.goalCampaignRunConfirm(getStore(), shard, w.plan.tableId, live, () => w.now, () => 'none')(envelope(d, req)), true);
      return await start(shard, a.attempt ?? 0);
    } };
}
const entries = w => readdirSync(w.entriesDir).sort().map(n => JSON.parse(readFileSync(join(w.entriesDir, n))));
const enospc = () => Object.assign(new Error('injected ENOSPC'), { code: 'ENOSPC' });
async function prepare(t, { partition, priorKP = false, noRun = false } = {}) {
  const w = { ...fixture(t, priorKP ? 50 : 3), now: Date.now(), outcomes: new Map(), orphanId: 'workflow_ks_orphan' };
  w.plan = await old.readGoalCampaignPlan(w.path);
  w.entriesDir = join(w.cwd, '.pi', 'workflow-campaign-journal', `table-${w.plan.tableSha256}`, 'entries');
  w.terms = { stopLineMicros: 1_000_000_000, perRunCeiling: 80, pin, launchFactsSha256: 'c'.repeat(64),
    infraRestart: old.goalCampaignInfraRestartRuleV4(w.plan), ...(priorKP ? { unknownTrials: old.goalCampaignUnknownTrialRule(w.plan) } : {}), ...(partition ? { partition } : {}) };
  w.store = await old.createGoalCampaign(w.cwd, w.plan, w.terms, w.now);
  w.index = priorKP ? 20 : partition ? 2 : 1;
  const oldPort = port(w, old, () => w.store, () => w.terms, async shard => {
    if (shard.index === w.index) {
      if (!noRun) w.orphanDir = await publishOrphan(w, shard, w.orphanId);
      throw new Error(timeout + join(w.cwd, '.pi', 'workflows', 'index.lock'));
    }
    const id = `fake-${shard.index}`;
    w.outcomes.set(id, priorKP && shard.index === 3 ? UNKNOWN : cost);
    return id;
  });
  if (priorKP) {
    assert.deepEqual(await old.runGoalCampaign(w.store, oldPort, () => w.now), { kind: 'stopped', reason: 'unknown' });
    w.outcomes.set('fake-3', { ...UNKNOWN, settledCostMicros: 500 });
    const kp = await old.goalCampaignTableStopReleaseCheck(w.store, oldPort);
    assert.ok(kp.ok && kp.plan.unknownTrial);
    w.terms = { ...w.terms, reclassified: { schema: 'goal-campaign-unknown-trial-reclassification-v1', stopSeq: kp.plan.stopSeq,
      index: 3, goalRunId: 'fake-3', settledCostMicros: 500 } };
    w.store = await old.continueGoalCampaignAfterTableStop(w.cwd, w.plan, w.terms, w.now, w.store, oldPort, 'fixture KP');
  }
  assert.deepEqual(await old.runGoalCampaign(w.store, oldPort, () => w.now), { kind: 'stopped', reason: 'unknown' });
  const stopped = await w.store.readLedger();
  assert.equal(stopped.runs[w.index - 1].status, 'unknown');
  assert.equal(Object.hasOwn(stopped.runs[w.index - 1], 'goalRunId'), false);
  assert.match(stopped.stopDetail, /did not start: Timed out waiting for lock/);
  if (historical) assert.match((await old.goalCampaignTableStopReleaseCheck(w.store, oldPort)).reason, /exactly one/);
  w.reopen = async () => {
    const source = await c.openGoalCampaign(w.cwd, w.store.campaignId);
    assert.equal((await c.verifyGoalCampaignLedger(source, oldPort)).kind, 'verified');
    return source;
  };
  w.check = async source => {
    const checked = await c.goalCampaignTableStopReleaseCheck(source, oldPort);
    assert.equal(checked.ok, true, checked.reason);
    assert.equal(checked.plan.preStart.index, w.index);
    assert.equal(checked.plan.preStart.orphanRunId, noRun ? null : w.orphanId);
    const { reclassified, ...rest } = w.terms;
    return { checked, nextTerms: { ...rest, preStartRelease: checked.plan.preStart } };
  };
  w.continue = (source, terms) => c.continueGoalCampaignAfterTableStop(w.cwd, w.plan, terms, w.now, source, oldPort, 'KS test');
  w.port = oldPort;
  return w;
}
async function finish(w, child, terms, expectedIndex = w.index) {
  const starts = [];
  const p = port(w, c, () => child, () => terms, async (shard, attempt) => {
    starts.push([shard.index, attempt]);
    const id = `next-${shard.index}-${attempt}`; w.outcomes.set(id, cost); return id;
  });
  assert.deepEqual(await c.runGoalCampaign(child, p, () => w.now), { kind: 'complete' });
  assert.deepEqual(starts.filter(([index]) => index === expectedIndex), [[expectedIndex, expectedIndex === w.index ? 1 : 0]]);
  assert.equal((await child.readLedger()).runs[expectedIndex - 1].status, 'achieved');
  assert.equal((await c.verifyGoalCampaignLedger(await c.openGoalCampaign(w.cwd, child.campaignId), p)).kind, 'verified');
}

test('KS: legacy shard 20 loses its ID at index timeout; old R4 path refuses; new continuation voids it and completes attempt 1', async t => {
  const w = await prepare(t, { priorKP: true });
  const source = await w.reopen(), { checked, nextTerms } = await w.check(source);
  if (historical) assert.deepEqual(entries(w).slice(-3).map(e => [e.seq, e.type]), [[61, 'claim'], [62, 'run'], [63, 'table-stop']]);
  const view = await c.readGoalCampaignTableView(w.cwd, w.plan.tableSha256, 0);
  const header = c.formatGoalCampaignContinuation(source, await source.readLedger(), view, checked.plan, w.terms.infraRestart).replace(/\s+/g, ' ');
  for (const text of ['Cost $0', w.orphanId, 'shard 20 restart 1/3', 'table restart 1/10']) assert.ok(header.includes(text), header);
  const child = await w.continue(source, nextTerms);
  assert.notEqual(child.campaignId, source.campaignId);
  for (const attempt of [() => resumeRun(w.cwd, w.orphanId), () => scheduleRun(w.cwd, w.orphanId),
    () => planWorkflowGoalRecovery(w.cwd, w.orphanId, () => false)]) await assert.rejects(attempt, /voided before start/);
  await finish(w, child, nextTerms);
  const all = entries(w);
  assert.equal(c.goalCampaignUnknownTrialCount(all), 1);
  assert.equal(all.filter(e => e.type === 'prestart-void').length, 1);
  assert.deepEqual(all.filter(e => e.type === 'table-stop-release' && e.preStart).map(e => e.settledCostMicros), [0]);
});

test('KS r4: a recorded run consent with no matching workflow is NOT releasable (absence does not prove nothing was sent)', async t => {
  const w = await prepare(t, { noRun: true });
  const source = await w.reopen(), checked = await c.goalCampaignTableStopReleaseCheck(source, w.port);
  assert.equal(checked.ok, false);
  assert.match(checked.reason, /run-consent record exists but no matching workflow run was found/);
  assert.equal(entries(w).some(e => e.type === 'prestart-void' || e.type === 'table-stop-release'), false);
});

test('KS r4: a restart the journal lost (old one-worker ledger ahead) blocks the first pre-start release', async t => {
  if (!historical) return t.skip('needs the 3c343dc build in .tmp/ks-old');
  const ORCH = { status: 'unknown', requests: null, settledCostMicros: null, orchestrationOnly: true };
  const w = { ...fixture(t, 3), now: Date.now(), outcomes: new Map(), orphanId: 'workflow_ks_orphan' };
  w.plan = await old.readGoalCampaignPlan(w.path);
  w.entriesDir = join(w.cwd, '.pi', 'workflow-campaign-journal', `table-${w.plan.tableSha256}`, 'entries');
  w.terms = { stopLineMicros: 1_000_000_000, perRunCeiling: 80, pin, launchFactsSha256: 'c'.repeat(64), infraRestart: old.goalCampaignInfraRestartRuleV4(w.plan) };
  w.store = await old.createGoalCampaign(w.cwd, w.plan, w.terms, w.now);
  const first = 1, target = 2;
  const oldPort = port(w, old, () => w.store, () => w.terms, async (shard, attempt) => {
    if (shard.index === target) { w.orphanDir = await publishOrphan(w, shard, w.orphanId); throw new Error(timeout + join(w.cwd, '.pi', 'workflows', 'index.lock')); }
    const id = `fake-${shard.index}-${attempt}`; w.outcomes.set(id, shard.index === first && attempt === 0 ? ORCH : cost); return id;
  });
  // the infra-failed journal entry of shard 1 attempt 0 (the third entry: claim, running, infra-failed) is lost after the ledger write
  const third = join(w.entriesDir, `${String(2).padStart(8, '0')}.json`);
  let failed = false;
  legacyStore.setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) { if (!failed && file === third) { failed = true; throw enospc(); } } });
  try { await assert.rejects(old.runGoalCampaign(w.store, oldPort, () => w.now)); }
  finally { legacyStore.setRunLeaseTestHooksForTests(); }
  assert.equal(failed, true);
  const ahead = await w.store.readLedger();
  assert.equal(ahead.runs[0].restarts?.length ?? 0, 1, 'the old ledger recorded the restart before the journal');
  assert.equal(entries(w).filter(e => e.type === 'run' && e.status === 'infra-failed').length, 0);
  w.store = await old.openGoalCampaign(w.cwd, w.store.campaignId);
  const verified = await old.verifyGoalCampaignLedger(w.store, oldPort);
  if (verified.kind !== 'verified') return t.skip(`the old build does not accept this ledger-ahead state (${verified.kind}); the guard is not reachable here`);
  assert.deepEqual(await old.runGoalCampaign(w.store, oldPort, () => w.now), { kind: 'stopped', reason: 'unknown' });
  const source = await c.openGoalCampaign(w.cwd, w.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(source, oldPort)).kind, 'verified');
  const checked = await c.goalCampaignTableStopReleaseCheck(source, oldPort);
  assert.equal(checked.ok, false);
  assert.match(checked.reason, /ledger records 1 restart\(s\) but the table journal 0/);
  assert.equal(entries(w).some(e => e.type === 'prestart-void' || e.type === 'table-stop-release'), false);
});

test('KS-INVENTORY-NAMESPACE: ignores the official router container, not unpublished workflows', async t => {
  const w = await prepare(t), source = await w.reopen();
  const root = s.workflowsRoot(w.cwd);
  mkdirSync(join(root, 'auto-router-runs', 'auto-1', 'attempts', 'attempt-1'), { recursive: true });
  await w.check(source);
  mkdirSync(join(root, 'workflow_unpublished'));
  assert.match((await c.goalCampaignTableStopReleaseCheck(source, w.port)).reason, /inventory is incomplete/);
});

for (const hook of ['onBeforeExclusiveLink', 'onAfterExclusiveLink']) test(`KS-VOID-TEMP: process exit at ${hook} permits replay`, async t => {
  const w = await prepare(t), source = await w.reopen();
  const { checked, nextTerms } = await w.check(source);
  const marker = { ...checked.plan.preStart, schema: 'goal-campaign-prestart-void-v1',
    campaignId: source.campaignId, tableSha256: w.plan.tableSha256 };
  const code = `import * as s from ${JSON.stringify(new URL('../../.tmp/unit/store.js', import.meta.url).href)};
    import { voidPrestartWorkflow } from ${JSON.stringify(new URL('../../.tmp/unit/goal-campaign-prestart.js', import.meta.url).href)};
    s.setRunLeaseTestHooksForTests({ ${hook}({ file }) { if (file.endsWith(s.WORKFLOW_PRESTART_VOID_FILE)) process.exit(37); } });
    await voidPrestartWorkflow(${JSON.stringify(w.cwd)}, ${JSON.stringify(w.orphanId)}, ${JSON.stringify(marker)});`;
  const crashed = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: w.cwd, encoding: 'utf8' });
  assert.equal(crashed.status, 37, crashed.stderr);
  assert.equal(existsSync(join(w.orphanDir, s.WORKFLOW_PRESTART_VOID_FILE)), hook === 'onAfterExclusiveLink');
  assert.ok(readdirSync(s.workflowsRoot(w.cwd)).some(x => x.endsWith('.tmp')));
  const stale = new Date(Date.now() - 2 * s.LEASE_STALE_MS);
  for (const name of ['supervisor.lock', 'goal-recovery.lock']) utimesSync(join(w.orphanDir, name), stale, stale);
  const foreign = join(w.orphanDir, '.unrelated.tmp');
  writeFileSync(foreign, 'unknown sidecar');
  assert.match((await c.goalCampaignTableStopReleaseCheck(source, w.port)).reason, /unexpected sidecar/);
  rmSync(foreign);
  await w.continue(source, nextTerms);
  assert.equal(readdirSync(w.orphanDir).filter(x => x === s.WORKFLOW_PRESTART_VOID_FILE).length, 1);
  assert.equal(entries(w).filter(e => e.type === 'prestart-void').length, 1);
  assert.equal(entries(w).filter(e => e.type === 'table-stop-release').length, 1);
});

test('R3-05: KF after KS uses the second backoff and independently reopens', async t => {
  const w = await prepare(t, { partition: c.goalCampaignPartition(2, 2) });
  const source = await w.reopen();
  const { nextTerms } = await w.check(source);
  const ks = await w.continue(source, nextTerms);
  const p = port(w, c, () => ks, () => nextTerms, async () => {
    w.outcomes.set('kf-after-ks', UNKNOWN); return 'kf-after-ks';
  });
  w.now += 60_000;
  assert.deepEqual(await c.stepGoalCampaign(ks, p, () => w.now), { kind: 'stopped', reason: 'unknown' });
  w.outcomes.set('kf-after-ks', { ...UNKNOWN, unsentOnly: true });
  const check = await c.goalCampaignTableStopReleaseCheck(ks, p);
  assert.equal(check.plan?.priorRestarts, 1, check.reason);
  const { preStartRelease, ...base } = nextTerms;
  const child = await c.continueGoalCampaignAfterTableStop(w.cwd, w.plan, { ...base, restartReleaseStopSeq: check.plan.stopSeq }, w.now, ks, p, 'KF test');
  const reopened = await c.openGoalCampaign(w.cwd, child.campaignId);
  assert.equal((await reopened.readLedger()).runs[w.index - 1].restarts[1].notBefore, w.now + 300_000);
  assert.equal((await c.verifyGoalCampaignLedger(reopened, p)).kind, 'verified');
});

test('KS-CONSENT-NEXT-RUN: approval continues immediately and a different shard starts during backoff', async t => {
  const w = await prepare(t), source = await w.reopen(), { checked, nextTerms } = await w.check(source);
  const header = c.formatGoalCampaignContinuation(source, await source.readLedger(), await c.readGoalCampaignTableView(w.cwd, w.plan.tableSha256, 0), checked.plan, w.terms.infraRestart);
  assert.match(header.replace(/\s+/g, ' '), /Choosing Run continues the campaign immediately; another shard may start first/);
  const child = await w.continue(source, nextTerms);
  const starts = [];
  const p = port(w, c, () => child, () => nextTerms, async (shard, attempt) => {
    starts.push([shard.index, attempt]); w.outcomes.set('first-after-run', cost); return 'first-after-run';
  });
  assert.equal((await c.stepGoalCampaign(child, p, () => w.now)).index, w.index + 1);
  assert.deepEqual(starts, [[w.index + 1, 0]]);
});

for (const damage of ['duplicate', 'started-at', 'task-store', 'subagent-mirror', 'live-supervisor', 'unreadable-inventory']) test(`KS: refuses ${damage}`, async t => {
  const w = await prepare(t);
  const dir = w.orphanDir;
  if (damage === 'duplicate') await publishOrphan(w, w.plan.shards[w.index - 1], 'workflow_ks_duplicate');
  if (damage === 'started-at') {
    const path = join(dir, 'run.json'), r = JSON.parse(readFileSync(path));
    r.tasks[0].startedAt = r.createdAt; writeFileSync(path, JSON.stringify(r));
  }
  if (damage === 'task-store') mkdirSync(join(dir, 'tasks', 'task-1', 'goal-paid'), { recursive: true });
  if (damage === 'subagent-mirror') mkdirSync(join(w.cwd, '.pi', 'workflow-subagents', w.orphanId), { recursive: true });
  if (damage === 'live-supervisor') writeFileSync(join(dir, 'supervisor.json'), JSON.stringify({ pid: process.pid, updatedAt: new Date().toISOString() }));
  if (damage === 'unreadable-inventory') mkdirSync(join(w.cwd, '.pi', 'workflows', 'workflow_unknown'));
  const source = await w.reopen(), checked = await c.goalCampaignTableStopReleaseCheck(source, w.port);
  assert.equal(checked.ok, false);
  assert.match(checked.reason, /cannot prove a pre-start failure/);
  assert.equal(entries(w).some(e => e.type === 'prestart-void' || e.type === 'table-stop-release'), false);
});

for (const stage of ['after-marker', 'after-void', 'after-release', 'publishing']) test(`KS: retry ${stage} is idempotent`, async t => {
  const w = await prepare(t);
  let source = await w.reopen();
  const { nextTerms } = await w.check(source);
  const n = entries(w).length;
  const fileAt = i => join(w.entriesDir, `${String(i).padStart(8, '0')}.json`);
  const newId = `campaign-${w.plan.tableId}-${c.goalCampaignBinding(w.plan, nextTerms).bindingSha256.slice(0, 12)}`;
  const childDir = join(w.cwd, '.pi', 'workflow-campaigns', newId);
  s.setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file === (stage === 'after-marker' ? fileAt(n) : stage === 'after-void' ? fileAt(n + 1) :
      stage === 'after-release' ? join(w.entriesDir, '..', 'continuations', `${source.campaignId}.json`) : join(childDir, 'ledger.json')))
      throw enospc();
  } });
  try { await assert.rejects(w.continue(source, nextTerms), { code: 'ENOSPC' }); }
  finally { s.setRunLeaseTestHooksForTests(); }
  assert.equal(existsSync(join(w.orphanDir, s.WORKFLOW_PRESTART_VOID_FILE)), true);
  await assert.rejects(scheduleRun(w.cwd, w.orphanId), /voided before start/);
  let child;
  if (stage === 'publishing') {
    source = await c.openGoalCampaign(w.cwd, source.campaignId);
    child = await c.recoverGoalCampaignContinuation(source);
    assert.ok(child);
    const p = port(w, c, () => child, () => nextTerms, async () => assert.fail('replay must not start'));
    assert.equal(await c.confirmGoalCampaignResume(child, p, async () => true), 'resumed');
  } else {
    source = await w.reopen();
    const retry = await w.check(source);
    assert.equal(retry.checked.plan.alreadyReleased, stage === 'after-release');
    child = await w.continue(source, nextTerms);
  }
  await finish(w, child, nextTerms);
  assert.equal(entries(w).filter(e => e.type === 'prestart-void').length, 1);
  assert.equal(entries(w).filter(e => e.type === 'table-stop-release').length, 1);
});

test('KS-RETRY-TARGET: release A survives a later stop B from an already-admitted sibling', async t => {
  const w = { ...fixture(t, 3), now: Date.now(), outcomes: new Map() };
  w.plan = await c.readGoalCampaignPlan(w.path);
  w.entriesDir = join(w.cwd, '.pi', 'workflow-campaign-journal', `table-${w.plan.tableSha256}`, 'entries');
  const time = () => w.now;
  const base = { stopLineMicros: 1_000_000_000, perRunCeiling: 80, pin, launchFactsSha256: 'c'.repeat(64),
    infraRestart: c.goalCampaignInfraRestartRuleV4(w.plan) };
  const head = await c.createGoalCampaign(w.cwd, w.plan, base, w.now);
  await head.requestControl('pause');
  const dontStart = async () => assert.fail('unexpected new launch');
  const headPort = port(w, c, () => head, () => base, dontStart);
  assert.deepEqual(await c.stepGoalCampaign(head, headPort, time), { kind: 'paused' });
  const [idA, idB] = await c.forkGoalCampaign(head, 2, headPort, time);
  const [a, b] = await Promise.all([c.openGoalCampaign(w.cwd, idA), c.openGoalCampaign(w.cwd, idB)]);
  const pA = port(w, c, () => a, () => a.consent.binding, async shard => {
    await publishOrphan(w, shard, 'workflow_ks_retry_a');
    throw new Error('launch lost ID');
  });
  const pB = port(w, c, () => b, () => b.consent.binding, async () => 'sibling-b');
  let entered, finish;
  const waiting = new Promise(resolve => { entered = resolve; });
  const done = new Promise(resolve => { finish = resolve; });
  pB.wait = async () => { entered(); await done; return UNKNOWN; };
  for (const [s, p] of [[a, pA], [b, pB]]) {
    assert.equal(await c.confirmGoalCampaignResume(s, p, async () => true), 'resumed');
    await s.requestControl('resume');
  }
  const inFlight = c.stepGoalCampaign(b, pB, time);
  try {
    await waiting;
    assert.deepEqual(await c.stepGoalCampaign(a, pA, time), { kind: 'stopped', reason: 'unknown' });
    const check = await c.goalCampaignTableStopReleaseCheck(a, pA);
    assert.equal(check.ok, true, check.reason);
    const terms = { ...a.consent.binding, preStartRelease: check.plan.preStart };
    const publish = () => c.continueGoalCampaignAfterTableStop(w.cwd, w.plan, terms, w.now, a, pA, 'KS test');
    s.setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
      if (file.endsWith(`/continuations/${idA}.json`)) throw enospc();
    } });
    try { await assert.rejects(publish, { code: 'ENOSPC' }); } finally { s.setRunLeaseTestHooksForTests(); }
    finish();
    await inFlight;
    const view = () => c.readGoalCampaignTableView(w.cwd, w.plan.tableSha256, 0);
    assert.equal((await view()).tableStop.campaignId, idB);
    assert.deepEqual((await view()).pendingPublications, [1]);
    const retry = await c.goalCampaignTableStopReleaseCheck(a, pA);
    assert.equal(retry.plan?.stopSeq, check.plan.stopSeq, retry.reason);
    const child = await publish();
    const p = port(w, c, () => child, () => terms, dontStart);
    assert.equal((await c.stepGoalCampaign(child, p, time)).reason, 'table-stopped');
    assert.deepEqual((await view()).pendingPublications, []);
    assert.equal((await view()).tableStop.campaignId, idB);
    assert.deepEqual(entries(w).filter(e => e.type === 'table-stop-release').map(e => [e.campaignId, e.stopSeq]), [[idA, check.plan.stopSeq]]);
  } finally { finish(); await inFlight; }
});

test('KS: partition owner and stopped peer can each continue, with one shared restart', async t => {
  const w = await prepare(t, { partition: old.goalCampaignPartition(2, 2) });
  const termsPeer = { ...w.terms, partition: c.goalCampaignPartition(1, 2) };
  const peer = await c.createGoalCampaign(w.cwd, w.plan, termsPeer, w.now);
  const peerPort = port(w, c, () => peer, () => termsPeer, async () => assert.fail('table stop must fence peer'));
  assert.deepEqual(await c.stepGoalCampaign(peer, peerPort, () => w.now), { kind: 'stopped', reason: 'table-stopped' });
  assert.equal((await c.goalCampaignTableStopReleaseCheck(peer, peerPort)).ok, false);
  let source = await w.reopen();
  const { nextTerms } = await w.check(source);
  s.setRunLeaseTestHooksForTests({ onBeforeExclusiveLink({ file }) {
    if (file === join(w.entriesDir, '..', 'continuations', `${source.campaignId}.json`)) throw enospc();
  } });
  try { await assert.rejects(w.continue(source, nextTerms), { code: 'ENOSPC' }); }
  finally { s.setRunLeaseTestHooksForTests(); }
  assert.deepEqual((await c.readGoalCampaignTableView(w.cwd, w.plan.tableSha256, 0)).pendingPublications, [w.index]);
  assert.match((await c.goalCampaignTableStopReleaseCheck(peer, peerPort)).reason, /not committed/);
  source = await w.reopen();
  const child = await w.continue(source, nextTerms);
  const checkPeer = await c.goalCampaignTableStopReleaseCheck(peer, peerPort);
  assert.equal(checkPeer.ok, true, checkPeer.reason);
  const ntPeer = { ...termsPeer, preStartRelease: checkPeer.plan.preStart };
  const nextPeer = await c.continueGoalCampaignAfterTableStop(w.cwd, w.plan, ntPeer, w.now, peer, peerPort, 'peer');
  await finish(w, child, nextTerms);
  await finish(w, nextPeer, ntPeer, 1);
  const view = await c.readGoalCampaignTableView(w.cwd, w.plan.tableSha256, 0);
  assert.deepEqual([view.done, view.restarts, view.tableStop, view.pendingPublications], [3, 1, null, []]);
});

test('KS: real legacy extension publication is recognized by the new continue consent screen', { skip: !historical }, async t => {
  const { cwd } = fixture(t, 3);
  const agent = mkdtempSync(join(tmp, 'ks-agent-'));
  const previousAgent = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'user.name=KS fixture',
    '-c', 'user.email=ks@example.invalid', ...args], { cwd, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  git('init', '--template='); git('add', '.'); git('commit', '-m', 'offline fixture');
  t.after(() => {
    if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousAgent;
    rmSync(agent, { recursive: true, force: true });
  });
  const legacy = await import(new URL('extension.js', oldRoot));
  const modern = await import('../../.tmp/unit/extension.js');
  const asked = [], notices = [];
  const model = { provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'fixture', reasoning: true };
  const ctx = { cwd, hasUI: true, mode: 'tui', model, modelRegistry: { getAvailable: () => [model] },
    sessionManager: { getSessionId: () => 'ks-offline', getSessionFile: () => join(cwd, 's.jsonl'), getCwd: () => cwd },
    ui: { notify(message) { notices.push(String(message)); }, setStatus() {}, setWidget() {}, async input() { assert.fail('unexpected input'); },
      async select(title) { asked.push(String(title)); return asked.length === 1 && String(title).startsWith('Run this campaign?') ? 'Run' : 'Cancel'; } } };
  async function setup(mod) {
    const commands = new Map(), handlers = new Map();
    mod.default({ on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); }, registerCommand(name, cmd) { commands.set(name, cmd); },
      registerTool() {}, getThinkingLevel() { return 'medium'; }, sendMessage() {} });
    for (const fn of handlers.get('session_start') ?? []) await fn({}, ctx);
    t.after(async () => { for (const fn of handlers.get('session_shutdown') ?? []) await fn({}, ctx); });
    return text => commands.get('workflow').handler(text, ctx);
  }
  const oldCommand = await setup(legacy);
  legacyStore.setRunLeaseTestHooksForTests({ onBeforeAtomicRename({ file }) {
    if (file.endsWith('/index.json')) throw new Error(timeout + join(cwd, '.pi', 'workflows', 'index.lock'));
  } });
  try {
    await oldCommand('goal campaign SHARD-PLAN.json --stop-line 1000');
    await legacy.goalCampaignRunnerForTests(cwd);
  } finally { legacyStore.setRunLeaseTestHooksForTests(); }
  const campRoot = join(cwd, '.pi', 'workflow-campaigns');
  assert.ok(existsSync(campRoot), `no campaign: ${notices.at(-1)}; prompts: ${asked.map(x => x.split('\n')[0])}`);
  const [id] = readdirSync(campRoot);
  const disk = JSON.parse(readFileSync(join(campRoot, id, 'ledger.json')));
  assert.match(disk.stopDetail, /did not start: Timed out waiting for lock/);
  const wfRoot = s.workflowsRoot(cwd), [orphan] = readdirSync(wfRoot).filter(name => name.startsWith('workflow_'));
  const supervisor = join(wfRoot, orphan, 'supervisor.json');
  writeFileSync(supervisor, JSON.stringify({ ...JSON.parse(readFileSync(supervisor)), pid: 2_147_483_647 }));
  const command = await setup(modern);
  await command(`goal campaign continue ${id}`);
  const screen = asked[1]?.replace(/\s+/g, ' ');
  assert.ok(screen, `no continuation consent: ${notices.at(-1)}`);
  for (const text of ['Cost $0', 'restart 1/3', 'table restart 1/10', orphan]) assert.ok(screen.includes(text), screen);
  assert.equal(existsSync(join(wfRoot, orphan, s.WORKFLOW_PRESTART_VOID_FILE)), false, 'Cancel did not mutate the orphan');
});
