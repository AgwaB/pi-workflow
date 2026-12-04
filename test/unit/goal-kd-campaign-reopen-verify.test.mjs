// KD (a5, 2026-11-22): `/workflow goal campaign continue campaign-hard-cmp-a5-0a914153ba72` in a fresh Pi was refused
// "cannot continue: tampered." and the product rewrote that ledger's stopReason unknown -> tampered (journal unchanged).
// Root cause: the continue / resume paths re-derive the reopened ledger (verifyGoalCampaignLedger -> extension outcomeOf ->
// goalCampaignRunPaidCost(goalHostModelCost(...))) BEFORE the host model registry was recorded (that happened only later, at
// Goal preparation), so every paid run read "unknown paid cost" = one run's worst case ($48.98) and differed from its ledger
// entry. Fix: (1) record the host registry first; (2) a "tampered" ledger mark (a verdict this module writes itself, with no
// journal entry) is set aside only after a full re-verification in this process and only for the journal's orchestration-only
// UNKNOWN table stop. Real modifications (edited cost, deleted run record, reordered journal, a tamper stop) stay refused.
// Fake models only (no network, no paid calls). KD_UNIT_DIR may point at an older build (failing-first).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const U = process.env.KD_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
process.env.PI_CODING_AGENT_DIR ??= realpathSync(mkdtempSync(join(tmpdir(), 'kd-agent-')));
globalThis.fetch = async () => { throw new Error('KD test: network refused'); };
const c = await import(U + 'goal-campaign.js');
const { compileScienceShardTableV1 } = await import(U + 'goal-execution-science-shard-table.js');
const { parseGoalWorkflowSpec } = await import(U + 'goal-workflow-schema.js');
const { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } = await import(U + 'execution-profile.js');
const { goalInvocationRequest } = await import(U + 'goal-workflow-generated-template.js');
const sha = b => createHash('sha256').update(b).digest('hex');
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
  const infraRestart = rule === 'v3' ? c.goalCampaignInfraRestartRuleV3(plan) : c.goalCampaignInfraRestartRuleV2(plan);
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
async function a5Shape(third = ORCH) {
  const s = await workers(6, 'v2'), [w1, w2] = s.ws, clock = { t: 10_000_000 }, started = [];
  const p1 = port(() => w1.store, s.plan, w1.live, () => OK, started, clock);
  const p2 = port(() => w2.store, s.plan, w2.live, (i, a) => (i === 2 ? (a < 2 ? ORCH : third) : OK), started, clock);
  assert.deepEqual(await c.stepGoalCampaign(w1.store, p1, () => clock.t), { kind: 'ran', index: 1, status: 'achieved' });
  assert.deepEqual(await c.runGoalCampaign(w2.store, p2, () => clock.t, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.equal((await c.stepGoalCampaign(w1.store, p1, () => clock.t)).reason, 'table-stopped');
  return { ...s, w1, w2, p1, p2, clock, started };
}


// The a5 overwrite: a reopen check that cannot price paid runs (no host registry) sees every achieved run at its worst case.
const WORST = 48_980_000;
const unpriced = (p) => ({ ...p, observe: async id => { const o = await p.observe(id); return o?.status === 'achieved' ? { ...o, settledCostMicros: o.settledCostMicros + WORST } : o; } });
const ledgerPath = store => join(store.dir, 'ledger.json');
/** refused = a not-ok check, or a check that throws because the ledger on disk is not the trusted one */
const refused = async (promise) => { try { return (await promise).ok === false; } catch (error) { return /changed outside|tamper/u.test(String(error?.message)); } };
const readLedgerRaw = store => JSON.parse(readFileSync(ledgerPath(store), 'utf8'));
/** a5Shape, then the buggy reopen checks of both workers (fresh store objects, as in a new Pi process) overwrite their marks:
 * worker 1 (achieved run 1, priced at the worst case) table-stopped -> tampered; worker 2 (restarts only) unknown -> tampered. */
async function overwritten() {
  const s = await a5Shape();
  // the buggy reopen of worker 2 (new process: fresh store object) and of worker 1
  const r2 = await c.openGoalCampaign(s.cwd, s.w2.store.campaignId);
  const before = journalOf(s.cwd, s.plan).length;
  // worker 2's own runs have no achieved run in this small shape; the paid-run mismatch is shown on worker 1 (run 1 achieved)
  const r1 = await c.openGoalCampaign(s.cwd, s.w1.store.campaignId);
  assert.deepEqual(await c.verifyGoalCampaignLedger(r1, unpriced(s.p1), () => s.clock.t), { kind: 'stopped', reason: 'tampered' });
  assert.equal(readLedgerRaw(r1).stopReason, 'tampered', 'the buggy check rewrote worker 1 table-stopped -> tampered');
  // worker 2: the same overwrite (a5: unknown -> tampered), here forced by a check that also cannot observe its restarts
  const blind = { observe: async () => null };
  assert.deepEqual(await c.verifyGoalCampaignLedger(r2, blind, () => s.clock.t), { kind: 'stopped', reason: 'tampered' });
  assert.equal(readLedgerRaw(r2).stopReason, 'tampered', 'the buggy check rewrote worker 2 unknown -> tampered');
  assert.equal(journalOf(s.cwd, s.plan).length, before, 'journal unchanged by the overwrite');
  return s;
}

test('KD-1: the continue / resume commands record the host model registry before re-deriving the reopened ledger', { timeout: 60_000 }, async t => {
  const prov = await import(U + 'goal-provider-extension.js');
  const { default: workflowExtension, goalCampaignRunnerForTests } = await import(U + 'extension.js');
  const COST = { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 };
  for (const sub of ['continue', 'resume']) {
    prov.recordGoalHostProviderRegistry(undefined);
    assert.equal(prov.goalHostModelCost('anthropic', 'claude-sonnet-5-5'), undefined);
    const { cwd, ws } = await workers(4, 'v2');
    // a genuinely changed ledger: the command stops right after the re-derivation (the registry must be recorded by then)
    const raw = readLedgerRaw(ws[1].store); raw.settledCostMicros += 1; writeFileSync(ledgerPath(ws[1].store), JSON.stringify(raw));
    const commands = new Map(), handlers = new Map(), notices = [], finds = [];
    workflowExtension({ on(n, fn) { handlers.set(n, [...(handlers.get(n) ?? []), fn]); }, registerCommand(n, v) { commands.set(n, v); },
      registerTool() {}, getThinkingLevel() { return 'medium'; }, sendMessage() {} });
    const ctx = { cwd, hasUI: true, mode: 'tui', model: { provider: 'anthropic', id: 'claude-sonnet-5-5' },
      modelRegistry: { getAvailable: () => [{ provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5', reasoning: true, cost: COST }],
        getAll: () => [], find: (p, id) => { finds.push(`${p}/${id}`); return p === 'anthropic' && id === 'claude-sonnet-5-5' ? { provider: p, id, cost: COST } : undefined; } },
      sessionManager: { getSessionId: () => 'kd-session', getSessionFile: () => join(cwd, 's.jsonl'), getCwd: () => cwd },
      ui: { notify(m) { notices.push(String(m)); }, setStatus() {}, setWidget() {}, input: async () => undefined, confirm: async () => false,
        select: async () => 'Cancel' } };
    for (const fn of handlers.get('session_start') ?? []) await fn({}, ctx);
    t.after(async () => { for (const fn of handlers.get('session_shutdown') ?? []) await fn({}, ctx).catch(() => undefined); await goalCampaignRunnerForTests?.(cwd); });
    await commands.get('workflow').handler(`goal campaign ${sub} ${ws[1].store.campaignId}`, ctx);
    assert.match(notices.join('\n'), /tampered|records were changed outside Pi/, `${sub}: ${notices.join(' | ')}`);
    assert.deepEqual(prov.goalHostModelCost('anthropic', 'claude-sonnet-5-5'), COST, `${sub}: the host registry is recorded before the ledger is re-derived`);
  }
});

test('KD-2: a "tampered" mark the product wrote itself is set aside after full re-verification; the a5 continuation proceeds', async () => {
  const { plan, cwd, w1, w2, p1, p2, clock } = await overwritten();
  // fresh process (new store objects): re-derive with the run records priced as they were when the runs settled
  const r2 = await c.openGoalCampaign(cwd, w2.store.campaignId);
  const q2 = { ...p2, observe: p2.observe };
  // before re-verification the mark is not set aside
  const early = await c.goalCampaignTableStopReleaseCheck(r2, q2);
  assert.equal(early.ok, false);
  assert.equal((await c.verifyGoalCampaignLedger(r2, q2, () => clock.t)).kind, 'verified');
  const check = await c.goalCampaignTableStopReleaseCheck(r2, q2);
  assert.equal(check.ok, true, check.reason);
  assert.equal(check.plan.clearedTamperVerdict, true);
  assert.equal(check.plan.stopCampaignId, w2.store.campaignId);
  const v3 = c.goalCampaignInfraRestartRuleV3(plan);
  const header = c.formatGoalCampaignContinuation(r2, await r2.readLedger(), await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0), check.plan, v3, 1000);
  assert.match(header, /marked "tampered" by an earlier Pi check that could not price its paid runs/);
  const before = journalOf(cwd, plan);
  clock.t += 1000;
  const n2 = await c.continueGoalCampaignAfterTableStop(cwd, plan, { ...w2.terms, infraRestart: v3 }, clock.t, r2, q2, 'a5 s016 (KD: tampered mark set aside)');
  assert.deepEqual(journalOf(cwd, plan).slice(0, before.length), before, 'earlier journal entries kept');
  assert.equal((await n2.readLedger()).state, 'running');
  assert.equal((await n2.readLedger()).runs[1].restarts.length, 3);
  // worker 1 (its table-stopped mark was also overwritten): same rule, after the release by worker 2
  const r1 = await c.openGoalCampaign(cwd, w1.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(r1, p1, () => clock.t)).kind, 'verified');
  const c1 = await c.goalCampaignTableStopReleaseCheck(r1, p1);
  assert.equal(c1.ok, true, c1.reason); assert.equal(c1.plan.alreadyReleased, true); assert.equal(c1.plan.clearedTamperVerdict, true);
});

test('KD-3: genuine modifications stay tampered: edited cost, deleted run record, reordered journal; a ledger changed after verify', async () => {
  // edited cost
  { const s = await overwritten(); const r1 = await c.openGoalCampaign(s.cwd, s.w1.store.campaignId);
    const raw = readLedgerRaw(r1); raw.runs[0].settledCostMicros += 1; raw.settledCostMicros += 1; writeFileSync(ledgerPath(r1), JSON.stringify(raw));
    assert.deepEqual(await c.verifyGoalCampaignLedger(r1, s.p1, () => s.clock.t), { kind: 'stopped', reason: 'tampered' });
    assert.equal((await c.goalCampaignTableStopReleaseCheck(r1, s.p1)).ok, false); }
  // deleted run record (worker 1's run-consent record of its achieved run 1; worker 2's restart record)
  { const s = await overwritten(); const r1 = await c.openGoalCampaign(s.cwd, s.w1.store.campaignId);
    unlinkSync(join(r1.dir, 'runs', '1.consent.json'));
    assert.deepEqual(await c.verifyGoalCampaignLedger(r1, s.p1, () => s.clock.t), { kind: 'stopped', reason: 'tampered' });
    assert.equal((await c.goalCampaignTableStopReleaseCheck(r1, s.p1)).ok, false);
    const r2 = await c.openGoalCampaign(s.cwd, s.w2.store.campaignId);
    unlinkSync(join(r2.dir, 'runs', '2.r1.consent.json'));
    assert.deepEqual(await c.verifyGoalCampaignLedger(r2, s.p2, () => s.clock.t), { kind: 'stopped', reason: 'tampered' });
    assert.equal((await c.goalCampaignTableStopReleaseCheck(r2, s.p2)).ok, false); }
  // reordered journal (two entries swapped)
  { const s = await overwritten(); const dir = join(s.cwd, '.pi', 'workflow-campaign-journal', `table-${s.plan.tableSha256}`, 'entries');
    const names = readdirSync(dir).sort(); const [a, b] = [join(dir, names[1]), join(dir, names[2])];
    renameSync(a, a + '.x'); renameSync(b, a); renameSync(a + '.x', b);
    const r2 = await c.openGoalCampaign(s.cwd, s.w2.store.campaignId);
    assert.deepEqual(await c.verifyGoalCampaignLedger(r2, s.p2, () => s.clock.t), { kind: 'stopped', reason: 'tampered' });
    assert.equal((await c.goalCampaignTableStopReleaseCheck(r2, s.p2)).ok, false); }
  // verified, then the ledger is changed on disk before the check: refused (only the exact re-derived ledger is trusted)
  { const s = await overwritten(); const r2 = await c.openGoalCampaign(s.cwd, s.w2.store.campaignId);
    assert.equal((await c.verifyGoalCampaignLedger(r2, s.p2, () => s.clock.t)).kind, 'verified');
    const raw = readLedgerRaw(r2); raw.updatedAt += 1; writeFileSync(ledgerPath(r2), JSON.stringify(raw));
    assert.equal(await refused(c.goalCampaignTableStopReleaseCheck(r2, s.p2)), true); }
});

test('KD-4: a tamper detected while running (journal table stop "tampered") is never set aside, even when the ledger re-verifies', async () => {
  const s = await workers(4, 'v2'), [w1, w2] = s.ws, clock = { t: 1 }, st = [];
  const q2 = port(() => w2.store, s.plan, w2.live, () => OK, st, clock), q1 = port(() => w1.store, s.plan, w1.live, () => OK, st, clock);
  await c.stepGoalCampaign(w2.store, q2, () => clock.t);
  const raw = readLedgerRaw(w2.store); raw.settledCostMicros += 1; writeFileSync(ledgerPath(w2.store), JSON.stringify(raw));
  assert.equal((await c.stepGoalCampaign(w2.store, q2, () => clock.t)).reason, 'tampered');
  assert.equal(readLedgerRaw(w2.store).stopReason, 'tampered');
  const r2 = await c.openGoalCampaign(s.cwd, w2.store.campaignId);
  assert.equal((await c.verifyGoalCampaignLedger(r2, q2, () => clock.t)).kind, 'verified', 'the stop wrote the last trusted ledger');
  const r = await c.goalCampaignTableStopReleaseCheck(r2, q2);
  assert.equal(r.ok, false); assert.match(r.reason, /tamper|UNKNOWN/);
  assert.equal((await c.stepGoalCampaign(w1.store, q1, () => clock.t)).reason, 'table-stopped');
});
