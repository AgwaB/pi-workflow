// IX: campaign hardening (parallel-iw-review M1-M4, L1-L5). Each test is a reviewer repro (repro.mjs R1-R8) turned into a
// failing-first regression. IX_CAMPAIGN_MODULE may point at an older build to show the failures (offline, no model).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
// IZ (review L-N3): hermetic sign-in identity: never the provider extensions installed in the real ~/.pi/agent.
process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'ix-agent-')));

const c = await import(process.env.IX_CAMPAIGN_MODULE || '../../.tmp/unit/goal-campaign.js');
const sha = b => createHash('sha256').update(b).digest('hex');
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
const definitionFor = index => ({ schemaVersion: 1, name: `ix-shard-${index}`,
  executionProfiles: { sci: Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'sci', goal: { objective: `Shard ${index}.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });
function makePlan(runs = 3) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ix-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'ix-t', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 5, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `ix-s${s.index}`, files = {};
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
const cwd = () => realpathSync(mkdtempSync(join(tmpdir(), 'ix-cwd-')));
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

test('IX-M1 (R1): the per-run confirm refuses any preview that differs from the sealed shard envelope', async () => {
  const { plan, store, live, preview } = await setup();
  await starting(store);
  const shard = plan.shards[0], base = preview(1);
  const role0 = base.profile.roles[0];
  const bad = {
    foreignProfile: { ...base, profile: { ...base.profile, roles: [{ ...role0, model: 'openai/some-other-expensive-model', thinking: 'xhigh' }, ...base.profile.roles.slice(1)] } },
    otherThinking: { ...base, profile: { ...base.profile, roles: [{ ...role0, thinking: 'xhigh' }, ...base.profile.roles.slice(1)] } },
    missingProfile: (({ profile, ...rest }) => rest)(base),
    childWorkflow: { ...base, workflows: [{ id: 'unsealed-child', definition: { evil: 1 } }] },
    referenceManifest: { ...base, referenceManifest: { files: ['/etc/passwd'] } },
    recovery: { ...base, recovery: { runId: 'old' } },
    unknownField: { ...base, extra: 1 },
    proposalException: { ...base, profileProposal: { ...base.profileProposal, exceptions: [{ scope: 'x', runtime: {}, reason: 'r' }] } },
    proposalOtherBase: { ...base, profileProposal: { ...base.profileProposal, initialBase: { model: 'openai/x' } } },
  };
  for (const [name, p] of Object.entries(bad)) assert.equal(await c.goalCampaignRunConfirm(store, shard, plan.tableId, live)(p), false, name);
  // Sign-in identity changed (provider extension version/identity): refused even with an otherwise exact preview.
  assert.equal(await c.goalCampaignRunConfirm(store, shard, plan.tableId, live, Date.now, () => 'anthropic-auth@9.9.9 (identity 000000000000)')(base), false);
  assert.equal(await c.goalCampaignRunConfirm(store, shard, plan.tableId, live, Date.now, () => 'refused: two extensions')(base), false);
  assert.equal(await c.goalCampaignRunConfirm(store, shard, plan.tableId, live)(base), true);
  // The consent screen shows the sign-in identity, not the model string as "Sign-in".
  const text = c.formatGoalCampaignConsent(plan, { ...terms, signIn: 'anthropic-auth@1.2.3 (identity abcdefabcdef; entry e)' }, 200);
  assert.match(text, /Sign-in: anthropic-auth@1\.2\.3 \(identity abcdefabcdef/);
  assert.doesNotMatch(text, /Sign-in: anthropic\/claude/);
  assert.notEqual(c.goalCampaignBinding(plan, { ...terms, signIn: 'a@1' }).bindingSha256, c.goalCampaignBinding(plan, { ...terms, signIn: 'a@2' }).bindingSha256);
});

test('IX-M2 (R8): a forged consent never opens, a reopened campaign never auto-consents without the resume dialog, forged run records never count', async () => {
  const { plan, dir, store, live, preview } = await setup();
  // R8: forged consent.json + ledger with a campaign id that is not the binding digest.
  const { binding, bindingSha256 } = c.goalCampaignBinding(plan, { ...terms, stopLineMicros: 9_000_000_000_000 });
  const canonical = v => v === null || typeof v !== 'object' ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
    : `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  const id = `campaign-${plan.tableId}-000000000000`, fdir = join(dir, '.pi', 'workflow-campaigns', id);
  mkdirSync(fdir, { recursive: true });
  writeFileSync(join(fdir, 'consent.json'), JSON.stringify({ schema: 'goal-campaign-consent-v1', campaignId: id, binding, bindingSha256: sha(canonical(binding)), consentedAt: 0, planPath: plan.planPath }));
  await assert.rejects(c.openGoalCampaign(dir, id), /consent record damaged/);
  // A legitimately reopened campaign: confirm says no until a person chose Run on the resume dialog.
  await starting(store);
  const reopened = await c.openGoalCampaign(dir, store.campaignId);
  assert.equal(await c.goalCampaignRunConfirm(reopened, plan.shards[0], plan.tableId, live)(preview(1)), false);
  const port = { observe: async () => null };
  let shown = '';
  assert.equal(await c.confirmGoalCampaignResume(reopened, port, async text => { shown = text; return false; }), 'declined');
  assert.match(shown, /0\/3 runs done\. Settled cost \$0\.00 of stop line \$10\.00/);
  assert.equal(await c.goalCampaignRunConfirm(reopened, plan.shards[0], plan.tableId, live)(preview(1)), false);
  assert.equal(await c.confirmGoalCampaignResume(reopened, port, async () => true), 'resumed');
  assert.equal(await c.goalCampaignRunConfirm(reopened, plan.shards[0], plan.tableId, live)(preview(1)), true);
  assert.equal(await c.goalCampaignRunConsented(reopened, plan.shards[0]), true);
  // A planted run record with all the right fields (no valid MAC, no yes in this process) never counts.
  const rec = JSON.parse(readFileSync(join(store.dir, 'runs', '1.consent.json'), 'utf8'));
  mkdirSync(join(store.dir, 'runs'), { recursive: true });
  writeFileSync(join(store.dir, 'runs', '2.consent.json'), JSON.stringify({ ...rec, index: 2, approvalId: plan.shards[1].approvalId, definitionSha256: plan.shards[1].definitionSha256 }));
  assert.equal(await c.goalCampaignRunConsented(reopened, plan.shards[1]), false);
  assert.equal(await c.goalCampaignRunConsented(store, plan.shards[1]), false);
});

test('IX-M3 (R2): an outside ledger change (stop line, cost, UNKNOWN status) stops the campaign as tampered; nothing starts', async () => {
  const { plan, store, live } = await setup();
  const l = await store.readLedger(); l.runs[0].status = 'unknown'; l.settledCostMicros = 12_000_000; l.state = 'stopped'; l.stopReason = 'unknown';
  await store.writeLedger(l);
  const raw = JSON.parse(readFileSync(join(store.dir, 'ledger.json'), 'utf8'));
  raw.runs[0].status = 'achieved'; raw.settledCostMicros = 0; raw.stopLineMicros = Number.MAX_SAFE_INTEGER; raw.state = 'running'; delete raw.stopReason;
  writeFileSync(join(store.dir, 'ledger.json'), JSON.stringify(raw));
  await assert.rejects(store.readLedger(), /changed outside this campaign/);
  let started = 0;
  const port = runtimePort(store, plan, live, () => ({ status: 'achieved', requests: 1, settledCostMicros: 1 }), { start: async () => { started++; return 'x'; } });
  assert.deepEqual(await c.stepGoalCampaign(store, port), { kind: 'stopped', reason: 'tampered' });
  assert.equal(started, 0);
  const after = JSON.parse(readFileSync(join(store.dir, 'ledger.json'), 'utf8'));
  assert.deepEqual([after.state, after.stopReason, after.stopLineMicros, after.runs[0].status], ['stopped', 'tampered', 10_000_000, 'unknown']);
});

test('IX-M3: a reopened ledger is re-derived from the run records (stop line, done runs, cost); a mismatch stops it', async () => {
  for (const change of [
    l => { l.stopLineMicros = 9e15; },
    l => { l.runs[0].status = 'achieved'; l.runs[0].goalRunId = 'wf-x'; l.runs[0].settledCostMicros = 0; },
    l => { l.settledCostMicros = 5; },
  ]) {
    const { plan, dir, store, live } = await setup();
    const raw = JSON.parse(readFileSync(join(store.dir, 'ledger.json'), 'utf8')); change(raw);
    writeFileSync(join(store.dir, 'ledger.json'), JSON.stringify(raw));
    const reopened = await c.openGoalCampaign(dir, store.campaignId);
    assert.equal(await c.confirmGoalCampaignResume(reopened, { observe: async () => null }, async () => true), 'tampered');
    assert.deepEqual(await c.stepGoalCampaign(reopened, runtimePort(reopened, plan, live, () => null)), { kind: 'stopped', reason: 'tampered' });
  }
  // An honest finished campaign run re-derives: the Goal run record must agree with status and cost.
  const { plan, dir, store, live } = await setup();
  const port = runtimePort(store, plan, live, () => ({ status: 'achieved', requests: 4, settledCostMicros: 2_000_000 }));
  assert.equal((await c.stepGoalCampaign(store, port)).kind, 'ran');
  const ok = await c.openGoalCampaign(dir, store.campaignId);
  assert.equal(await c.confirmGoalCampaignResume(ok, { observe: async () => ({ status: 'achieved', requests: 4, settledCostMicros: 2_000_000 }) }, async () => true), 'resumed');
  const lied = await c.openGoalCampaign(dir, store.campaignId);
  assert.equal(await c.confirmGoalCampaignResume(lied, { observe: async () => ({ status: 'achieved', requests: 4, settledCostMicros: 9_000_000 }) }, async () => true), 'tampered');
});

test('IX-M4 (R3): a not-achieved / format-failure run with known cost continues; a paused (interrupted) run is held, then resumed in place', async () => {
  const { plan, store, live } = await setup();
  const outcome = c.goalCampaignOutcomeFromStatus({ runStatus: 'completed', policies: [{ state: 'engine:not-achieved', usage: { requests: null, costMicros: 3_000_000 }, criteria: [{ verdict: 'not-met' }] }] });
  assert.deepEqual(outcome, { status: 'not-achieved', requests: null, settledCostMicros: 3_000_000 });
  const port = runtimePort(store, plan, live, i => i === 1 ? outcome : { status: 'format-failure', requests: null, settledCostMicros: 1_000_000 });
  assert.deepEqual(await c.stepGoalCampaign(store, port), { kind: 'ran', index: 1, status: 'not-achieved' });
  assert.deepEqual(await c.stepGoalCampaign(store, port), { kind: 'ran', index: 2, status: 'format-failure' });
  assert.equal((await store.readLedger()).settledCostMicros, 4_000_000);
  // Unknown cost still stops.
  assert.deepEqual(await c.stepGoalCampaign(store, { ...port, wait: async () => ({ status: 'not-achieved', requests: null, settledCostMicros: null }) }), { kind: 'stopped', reason: 'unknown' });
  // Pause -> resume continues in place; its cost is counted once, when it ends.
  const s2 = await setup();
  let waits = 0;
  const p2 = runtimePort(s2.store, s2.plan, s2.live, () => (++waits === 1 ? { status: 'interrupted', requests: null, settledCostMicros: 400_000 }
    : { status: 'achieved', requests: 9, settledCostMicros: 1_000_000 }), { resumeInPlace: async (_id, commitReset) => { await commitReset(async () => {}); return true; } });
  assert.deepEqual(await c.stepGoalCampaign(s2.store, p2), { kind: 'paused' });
  assert.equal((await s2.store.readLedger()).state, 'paused');
  await s2.store.requestControl('resume');
  assert.deepEqual(await c.stepGoalCampaign(s2.store, p2), { kind: 'ran', index: 1, status: 'achieved' });
  assert.equal((await s2.store.readLedger()).settledCostMicros, 1_000_000);
  // A reported count above the ceiling is UNKNOWN.
  const s3 = await setup();
  assert.deepEqual(await c.stepGoalCampaign(s3.store, runtimePort(s3.store, s3.plan, s3.live, () => ({ status: 'not-achieved', requests: 81, settledCostMicros: 1 }))), { kind: 'stopped', reason: 'unknown' });
});

test('IX-L1 (R4): resume after a setup change asks for a new consent (never silently stopped), the text says so', async () => {
  const { plan, store } = await setup();
  const l = await store.readLedger();
  assert.equal(c.goalCampaignResumeKind({ ...l, state: 'paused' }, 'b'.repeat(64)), 'new-consent');
  assert.equal(c.goalCampaignResumeKind({ ...l, state: 'stopped', stopReason: 'drift' }, 'b'.repeat(64)), 'new-consent');
  assert.equal(c.goalCampaignResumeKind({ ...l, state: 'paused' }, l.bindingSha256), 'continue');
  assert.equal(c.goalCampaignResumeKind({ ...l, state: 'stopped', stopReason: 'unknown' }, 'b'.repeat(64)), 'stopped');
  assert.match(c.formatGoalCampaignConsent(plan, terms, 200), /otherwise you are asked for a new consent/);
  const ext = readFileSync(new URL('../../src/extension.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(ext, /if \(ledger\.state === "paused"\) \{ ledger\.state = "running"; await store\.writeLedger\(ledger\); \}/);
  assert.match(ext, /goalCampaignResumeKind\(ledger, liveNow\)/);
  assert.match(ext, /createGoalCampaign\(ctx\.cwd, plan, terms, Date\.now\(\), store\)/);
  assert.match(ext, /confirmGoalCampaignResume\(store, port,/);
});

test('IX-L2: the overshoot is stated as an estimate, not a guarantee', async () => {
  const made = makePlan();
  writeFileSync(join(made.dir, 'COST-ESTIMATE.json'), JSON.stringify({ schema: 'science-cost-estimate-v1', runs: 3,
    paid: { byModel: { 'claude-sonnet-5-5': { paidFrames: 2, consentBoundUsd: 2 } } }, orchestration: { worstUsd: 3 },
    total: { expectedUsd: 1, realisticWorstUsd: 5 }, time: { expectedSerialHours: 1, worstSerialHours: 2 } }));
  const text = c.formatGoalCampaignConsent(await c.readGoalCampaignPlan(made.path), terms, 200);
  assert.match(text, /Max overshoot \(estimated[^)]*not enforced in dollars[^)]*\): one run, about \$/);
  assert.doesNotMatch(text, /at most \$[0-9.]+\. Total at most/);
});

test('IX-L3 (R7): two steppers on one campaign never lose an update; a second writer is refused (tampered), not overwritten', async () => {
  const { plan, store, live } = await setup();
  const port = runtimePort(store, plan, live, () => ({ status: 'achieved', requests: 5, settledCostMicros: 1 }));
  const [a, b] = await Promise.all([c.stepGoalCampaign(store, port), c.stepGoalCampaign(store, port)]);
  assert.deepEqual([a, b], [{ kind: 'ran', index: 1, status: 'achieved' }, { kind: 'ran', index: 2, status: 'achieved' }]);
  // A second store object (another session) writes behind this one's back: this one stops as tampered.
  const other = await c.openGoalCampaign(store.dir.split('/.pi/')[0], store.campaignId);
  await c.verifyGoalCampaignLedger(other, { observe: async id => ({ status: 'achieved', requests: 5, settledCostMicros: 1 }) });
  const ol = await other.readLedger(); ol.state = 'running'; ol.runs[2].status = 'pending'; ol.updatedAt = 99; await other.writeLedger(ol);
  assert.deepEqual(await c.stepGoalCampaign(store, port), { kind: 'stopped', reason: 'tampered' });
});

test('IX-L4 (R5): pause or cancel in the starting window pauses / cancels the campaign; the shard stays unstarted', async () => {
  for (const action of ['pause', 'cancel']) {
    const { plan, store, live, preview } = await setup();
    const port = { currentBindingSha256: live,
      async start(s) { await store.requestControl(action); if (!await c.goalCampaignRunConfirm(store, s, plan.tableId, live)(preview(s.index))) throw new Error('Goal execution confirmation cancelled'); return 'r'; },
      wait: async () => null, observe: async () => null, resumeInPlace: async () => false };
    const step = await c.stepGoalCampaign(store, port);
    assert.deepEqual(step, action === 'pause' ? { kind: 'paused' } : { kind: 'stopped', reason: 'cancelled' });
    const l = await store.readLedger();
    assert.deepEqual([l.state, l.runs[0].status], [action === 'pause' ? 'paused' : 'stopped', 'pending']);
  }
  // A cancel while a run is going reports "cancelled".
  const { plan, store, live } = await setup();
  const port = runtimePort(store, plan, live, () => ({ status: 'unknown', requests: null, settledCostMicros: null }));
  const wait = port.wait; port.wait = async id => { await store.requestControl('cancel'); return wait(id); };
  assert.deepEqual(await c.stepGoalCampaign(store, port), { kind: 'stopped', reason: 'cancelled' });
});

test('IX-L5: a symlinked shard file pointing out of the plan directory is refused', async () => {
  const made = makePlan(1);
  const plan = JSON.parse(readFileSync(made.path, 'utf8'));
  const outside = join(realpathSync(mkdtempSync(join(tmpdir(), 'ix-out-'))), 'def.json');
  const bytes = readFileSync(join(made.dir, plan.shards[0].goalDefinition.path));
  writeFileSync(outside, bytes);
  rmSync(join(made.dir, plan.shards[0].goalDefinition.path));
  symlinkSync(outside, join(made.dir, plan.shards[0].goalDefinition.path));
  await assert.rejects(c.readGoalCampaignPlan(made.path), /escapes the plan directory/);
});
