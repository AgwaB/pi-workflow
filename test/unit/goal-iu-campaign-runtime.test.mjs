// IU (runtime wiring): after ONE campaign consent each shard starts as a normal Goal run whose per-run consent is the
// shard's one-use campaign confirm at the F1 place (goal-workflow-runtime.ts:9296 boundConfirm). The fake runtime below
// calls that confirm with the preview exactly as the runtime would; no UI prompt exists in this lane (offline, no model).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
import {
  createGoalCampaign, goalCampaignBinding, goalCampaignRunConsented, goalCampaignBindingNow, goalCampaignOutcomeFromStatus, goalCampaignRunConfirm,
  goalCampaignShardRequest, openGoalCampaign, readGoalCampaignPlan, runGoalCampaign,
} from '../../.tmp/unit/goal-campaign.js';

const sha = b => createHash('sha256').update(b).digest('hex');
// IZ (review L-N3): hermetic sign-in identity: never the provider extensions installed in the real ~/.pi/agent.
process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'iu-rt-agent-')));
/** IZ: the request the runtime shows at F1 = goalInvocationRequest(definition, task) (goal-workflow-runtime.ts goalPolicyRequest),
 * with the shard request the campaign submits as the task. The old fake showed the bare task, which hid the live mismatch. */
const runtimeRequest = (definition, tableId, shard) => goalInvocationRequest(definition, goalCampaignShardRequest(tableId, shard));
const here = new URL('.', import.meta.url).pathname;
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const definitionFor = index => ({ schemaVersion: 1, name: `iu-shard-${index}`,
  executionProfiles: { 'science-orchestration': Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'science-orchestration', goal: { objective: `Shard ${index}: write the answer.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });

function makePlan() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'iu-rt-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'iu-rt', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: 2,
    seed: 11, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `iu-rt-s${s.index}`, files = {};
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
const cwd = () => realpathSync(mkdtempSync(join(tmpdir(), 'iu-rt-cwd-')));
/** IX-M1: the complete preview the runtime shows at F1 (goal-workflow-runtime.ts preview): profile roles from the sealed
 * default execution profile, the first profile capture on the session model, no child workflows / reference manifest. */
function envelope(definition, request) {
  const fingerprint = workflowDefinitionFingerprint(definition);
  const mapping = definition.executionProfiles?.[definition.defaultExecutionProfile] ?? {};
  const roles = new Map();
  for (const slot of collectWorkflowProfileStageSlots(definition)) roles.set(slot.profileRole, { role: slot.profileRole, ...mapping[slot.id], origin: { model: 'fixed', thinking: 'fixed' } });
  return { executionFoundation: 'workflow-engine', request, definition,
    profile: { schemaVersion: 1, name: definition.defaultExecutionProfile, source: 'builtin', templateFingerprint: fingerprint, environmentDigest: 'e'.repeat(64), roles: [...roles.values()] },
    profileProposal: { schemaVersion: 1, captureRevision: 1, previousCaptureHash: null, rootProfileHash: 'f'.repeat(64), initialBase: { model: terms.pin, thinking: 'medium' }, exceptions: [] },
    workflows: [], remainingDepth: 3, exclusions: ['deployment', 'credentials'], generationLimit: 3 };
}

/** Fake normal-Goal runtime: start builds the preview and asks the bound confirm exactly once (as goal-workflow-runtime.ts:9296);
 * a declined confirm means no run starts (launch refused). `prompts` counts any fallback to a human consent screen. */
function fakeRuntime(store, plan, outcome, opts = {}) {
  const calls = { start: [], prompts: 0, confirmed: [] };
  const live = opts.live ?? (() => goalCampaignBindingNow(plan.planPath, terms));
  const port = {
    currentBindingSha256: live,
    async start(shard) {
      calls.start.push(shard.index);
      const confirm = goalCampaignRunConfirm(store, shard, plan.tableId, live);
      const definition = parseGoalWorkflowSpec(JSON.parse(readFileSync(join(plan.planPath, '..', shard.definitionPath), 'utf8')));
      const preview = envelope(definition, opts.request?.(shard) ?? runtimeRequest(definition, plan.tableId, shard));
      const yes = await confirm(preview);
      calls.confirmed.push(yes);
      if (!yes) throw new Error('Goal launch refused: consent not given');
      opts.afterStart?.(shard);
      return `wf-${shard.index}`;
    },
    wait: async id => outcome(Number(id.slice(3))),
    observe: async () => null,
    resumeInPlace: async () => false,
  };
  return { port, calls };
}
const ok = cost => ({ status: 'achieved', requests: 7, settledCostMicros: cost });

test('IU-RT: one campaign consent runs both shards as normal Goal runs with no per-run prompt; run consent records are campaign-bound', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const store = await createGoalCampaign(cwd(), plan, terms, 1);
  const { port, calls } = fakeRuntime(store, plan, () => ok(1_000_000));
  assert.deepEqual(await runGoalCampaign(store, port), { kind: 'complete' });
  assert.deepEqual(calls.start, [1, 2]); assert.deepEqual(calls.confirmed, [true, true]); assert.equal(calls.prompts, 0);
  const ledger = await store.readLedger();
  assert.deepEqual(ledger.runs.map(r => [r.status, r.requests]), [['achieved', 7], ['achieved', 7]]);
  assert.equal(ledger.settledCostMicros, 2_000_000);
  for (const index of [1, 2]) {
    const record = JSON.parse(readFileSync(join(store.dir, 'runs', `${index}.consent.json`), 'utf8'));
    assert.equal(record.provenance, 'campaign-consent'); assert.equal(record.campaignBindingSha256, store.consent.bindingSha256);
    assert.equal(record.definitionSha256, plan.shards[index - 1].definitionSha256);
  }
});

test('IU-RT: the stop line (settled cost incl. orchestration) prevents the next run', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const store = await createGoalCampaign(cwd(), plan, terms, 1);
  const { port, calls } = fakeRuntime(store, plan, () => ok(10_000_000));
  assert.deepEqual(await runGoalCampaign(store, port), { kind: 'stopped', reason: 'stop-line' });
  assert.deepEqual(calls.start, [1]);
  assert.deepEqual((await store.readLedger()).runs.map(r => r.status), ['achieved', 'pending']);
});

test('IU-RT: drift in shard 2 (definition bytes) stops the campaign before run 2 starts; no question asked', async () => {
  const made = makePlan(); const plan = await readGoalCampaignPlan(made.path);
  const store = await createGoalCampaign(cwd(), plan, terms, 1);
  const { port, calls } = fakeRuntime(store, plan, () => ok(1_000_000), {
    afterStart: shard => { if (shard.index === 1) writeFileSync(join(made.dir, plan.shards[1].definitionPath), JSON.stringify(definitionFor(9))); } });
  assert.deepEqual(await runGoalCampaign(store, port), { kind: 'stopped', reason: 'drift' });
  assert.deepEqual(calls.start, [1]); assert.equal(calls.prompts, 0);
  assert.deepEqual((await store.readLedger()).runs.map(r => r.status), ['achieved', 'refused-drift']);
  assert.equal(existsSync(join(store.dir, 'runs', '2.consent.json')), false);
});

test('IU-RT: UNKNOWN in run 1 stops the campaign; nothing retried', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const store = await createGoalCampaign(cwd(), plan, terms, 1);
  const { port, calls } = fakeRuntime(store, plan, () => ({ status: 'unknown', requests: null, settledCostMicros: null }));
  assert.deepEqual(await runGoalCampaign(store, port), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(calls.start, [1]);
  assert.deepEqual(await runGoalCampaign(store, port), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(calls.start, [1]);
});

test('IU-RT: pause holds before the next run, resume continues under the same consent, cancel stops', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const store = await createGoalCampaign(cwd(), plan, terms, 1);
  const { port, calls } = fakeRuntime(store, plan, () => ok(1_000_000), { afterStart: shard => { if (shard.index === 1) void store.requestControl('pause'); } });
  assert.deepEqual(await runGoalCampaign(store, port), { kind: 'paused' });
  assert.deepEqual(calls.start, [1]);
  await store.requestControl('resume');
  assert.deepEqual(await runGoalCampaign(store, port), { kind: 'complete' });
  assert.deepEqual(calls.start, [1, 2]);
  const other = await createGoalCampaign(cwd(), plan, terms, 2);
  await other.requestControl('cancel');
  const second = fakeRuntime(other, plan, () => ok(1));
  assert.deepEqual(await runGoalCampaign(other, second.port), { kind: 'stopped', reason: 'cancelled' });
  assert.deepEqual(second.calls.start, []);
});

test('IU-RT: restart mid-campaign recovers from the ledger: an unobservable in-flight run is UNKNOWN, never started again', async () => {
  const made = makePlan(); const plan = await readGoalCampaignPlan(made.path); const dir = cwd();
  const store = await createGoalCampaign(dir, plan, terms, 1);
  const ledger = await store.readLedger();
  ledger.runs[0].status = 'running'; ledger.runs[0].goalRunId = 'wf-1'; await store.writeLedger(ledger);
  const reopened = await openGoalCampaign(dir, store.campaignId);
  const { port, calls } = fakeRuntime(reopened, plan, () => ok(1));
  assert.deepEqual(await runGoalCampaign(reopened, port), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(calls.start, []);
  // A finished run observed after restart settles and the campaign goes on.
  const store2 = await createGoalCampaign(cwd(), plan, terms, 3);
  const l2 = await store2.readLedger(); l2.runs[0].status = 'running'; l2.runs[0].goalRunId = 'wf-1'; await store2.writeLedger(l2);
  const r2 = fakeRuntime(store2, plan, () => ok(1)); r2.port.observe = async () => ok(500_000);
  assert.deepEqual(await runGoalCampaign(store2, r2.port), { kind: 'complete' });
  assert.deepEqual(r2.calls.start, [2]);
});

test('IU-RT: the campaign confirm says yes only once, only for the sealed shard, the consented binding and a starting ledger entry', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path);
  const store = await createGoalCampaign(cwd(), plan, terms, 1);
  const shard = plan.shards[0], live = () => goalCampaignBindingNow(plan.planPath, terms);
  const definition = parseGoalWorkflowSpec(definitionFor(1));
  const preview = envelope(definition, runtimeRequest(definition, plan.tableId, shard));
  // IZ: the bare shard request (what the campaign submits as the task) is NOT what the runtime shows; it is refused.
  assert.notEqual(preview.request, goalCampaignShardRequest(plan.tableId, shard));
  // Not starting in the ledger: no.
  assert.equal(await goalCampaignRunConfirm(store, shard, plan.tableId, live)(preview), false);
  const ledger = await store.readLedger(); ledger.runs[0].status = 'starting'; await store.writeLedger(ledger);
  for (const bad of [{ ...preview, request: 'something else' }, { ...preview, request: goalCampaignShardRequest(plan.tableId, shard) }, { ...preview, definition: parseGoalWorkflowSpec(definitionFor(2)) },
    { ...preview, definition: parseGoalWorkflowSpec({ ...definitionFor(1), goal: { ...definitionFor(1).goal, limits: { requests: 81 } } }) }])
    assert.equal(await goalCampaignRunConfirm(store, shard, plan.tableId, live)(bad), false);
  assert.equal(await goalCampaignRunConfirm(store, shard, plan.tableId, async () => 'd'.repeat(64))(preview), false); // live drift
  assert.equal(await goalCampaignRunConfirm(store, plan.shards[1], plan.tableId, live)({ ...preview, request: runtimeRequest(parseGoalWorkflowSpec(definitionFor(2)), plan.tableId, plan.shards[1]),
    definition: parseGoalWorkflowSpec(definitionFor(2)) }), false); // shard 2 is not the starting entry
  const once = goalCampaignRunConfirm(store, shard, plan.tableId, live);
  assert.equal(await once(preview), true);
  assert.equal(await once(preview), false); // single use
  assert.equal(await goalCampaignRunConfirm(store, shard, plan.tableId, live)(preview), false); // record exists: exclusive
  assert.equal(await goalCampaignRunConsented(store, shard), true);
  assert.equal(await goalCampaignRunConsented(store, plan.shards[1]), false);
  assert.equal(goalCampaignBinding(plan, terms).bindingSha256, store.consent.bindingSha256);
});

test('IU-RT: settled outcome from the ordinary Goal status read; waiting/running/unverifiable is UNKNOWN', () => {
  const p = (state, verdicts, usage = { requests: 5, costMicros: 9 }) => ({ state, statusDetail: null, usage, criteria: verdicts.map(verdict => ({ verdict })) });
  assert.deepEqual(goalCampaignOutcomeFromStatus({ runStatus: 'completed', policies: [p('engine:achieved', ['met'])] }), { status: 'achieved', requests: 5, settledCostMicros: 9 });
  assert.equal(goalCampaignOutcomeFromStatus({ runStatus: 'completed', policies: [p('engine:achieved', ['UNKNOWN'])] }).status, 'unknown');
  assert.equal(goalCampaignOutcomeFromStatus({ runStatus: 'failed', policies: [p('engine:failed', ['not-met'])] }).status, 'not-achieved');
  assert.equal(goalCampaignOutcomeFromStatus({ runStatus: 'blocked', policies: [p('x', ['pending'])] }).status, 'unknown');
  assert.equal(goalCampaignOutcomeFromStatus({ runStatus: 'interrupted', policies: [p('x', ['pending'])] }).status, 'interrupted');
  assert.equal(goalCampaignOutcomeFromStatus({ runStatus: 'completed', policies: [] }).status, 'unknown');
});

test('IU-RT: a normal single Goal keeps its own consent screen; only the campaign command sets the campaign confirm', () => {
  const source = readFileSync(join(here, '../../src/extension.ts'), 'utf8');
  assert.match(source, /confirm: consentOptions\.campaignConfirm \?\? \(\(preview\) => confirmGoalPreview\(ctx, preview, consentOptions\)\)/);
  assert.equal(source.match(/campaignConfirm:/g).length, 1);
  assert.match(source, /campaignConfirm: campaign\.goalCampaignRunConfirm\(store, shard, tableId, live\)/);
  assert.match(source, /if \(!await campaign\.goalCampaignRunConsented\(store, shard\) \|\|/); // a launch without the campaign yes stops
  const campaignSource = readFileSync(join(here, '../../src/goal-campaign.ts'), 'utf8');
  assert.match(campaignSource, /^async function recordCampaignRunConsent/m); // module-private producer, not exported
  assert.doesNotMatch(campaignSource, /export[^\n]*recordCampaignRunConsent/);
});

test('IU-RT: conversation-first entry finds a named shard plan (inside the project) and its stop line; other requests stay ordinary', async () => {
  const { goalCampaignPlanReference } = await import('../../.tmp/unit/goal-campaign.js');
  const made = makePlan();
  const rel = 'SHARD-PLAN.json';
  assert.deepEqual(await goalCampaignPlanReference(made.dir, `run the science table in ${rel} with a stop line of $1,000`),
    { planPath: made.path, stopLineUsd: 1000 });
  assert.deepEqual(await goalCampaignPlanReference(made.dir, `run "${rel}"`), { planPath: made.path, stopLineUsd: null });
  assert.equal(await goalCampaignPlanReference(made.dir, 'make csv tests pass'), null);
  assert.equal(await goalCampaignPlanReference(made.dir, 'use shards/iu-rt-s1.json'), null); // a Goal definition, not a plan
  assert.equal(await goalCampaignPlanReference(join(made.dir, 'shards'), `../${rel}`), null); // outside the project
});

test('IU-RT: /workflow goal campaign and a conversation request naming the plan show ONE campaign consent; Cancel starts nothing', async () => {
  const { default: workflowExtension } = await import('../../.tmp/unit/extension.js');
  const made = makePlan();
  for (const args of ['goal campaign SHARD-PLAN.json --stop-line 1000', 'goal 과학 표 SHARD-PLAN.json 을 stop line $1,000 으로 돌려줘']) {
    const commands = new Map(), sent = [], asked = [], notices = [];
    workflowExtension({ on() {}, registerCommand(name, value) { commands.set(name, value); }, registerTool() {},
      getThinkingLevel() { return 'high'; }, sendMessage(message) { sent.push(message); } });
    await commands.get('workflow').handler(args, { cwd: made.dir, hasUI: true, mode: 'tui', model: { provider: 'anthropic', id: 'claude-sonnet-5-5' },
      modelRegistry: { getAvailable: () => [] },
      sessionManager: { getSessionId: () => 's', getSessionFile: () => join(made.dir, 's.jsonl'), getCwd: () => made.dir },
      ui: { notify(message) { notices.push(message); }, setStatus() {}, setWidget() {},
        input: async () => { throw new Error('no question'); }, confirm: async () => { throw new Error('no plain confirm'); },
        select: async (title, options) => { asked.push({ title, options }); return 'Cancel'; } } });
    assert.equal(sent.length, 0, 'not handed to Goal drafting');
    assert.equal(asked.length, 1, `exactly one consent: ${args} ${notices.join(' | ')}`);
    assert.match(asked[0].title, /^Run this campaign\?\n  2 Goal runs/);
    assert.match(asked[0].title, /Stop line: \$1000\.00\n/);
    assert.doesNotMatch(asked[0].title, /Run \/ Change \/ Cancel/);
    assert.deepEqual(asked[0].options, ['Run', 'Change', 'Cancel']);
    assert.equal(existsSync(join(made.dir, '.pi', 'workflow-campaigns')), false, 'nothing created on Cancel');
    assert.match(notices.join('\n'), /Campaign not started/);
  }
});
