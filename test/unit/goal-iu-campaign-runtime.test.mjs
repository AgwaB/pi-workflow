// IU (runtime wiring): after ONE campaign consent each shard starts as a normal Goal run whose per-run consent is the
// shard's one-use campaign confirm at the F1 place (goal-workflow-runtime.ts:9296 boundConfirm). The fake runtime below
// calls that confirm with the preview exactly as the runtime would; no UI prompt exists in this lane (offline, no model).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realCommandVerifierOnly } from './helpers/goal-command-verifier-platform.mjs';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
import { bindGoalAdmissionPreviewRunId } from '../../.tmp/unit/goal-admission-preview-identity.js';
import {
  assertNotGoalCampaignShard, createGoalCampaign, goalCampaignBinding, GoalCampaignDetachedError, goalCampaignRunConsented, goalCampaignBindingNow, goalCampaignOutcomeFromStatus, goalCampaignRunConfirm,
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

function makePlan(makeDefinition = definitionFor) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'iu-rt-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'iu-rt', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: 2,
    seed: 11, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `iu-rt-s${s.index}`, files = {};
    for (const [k, ext, bytes] of [['goalDefinition', '.json', JSON.stringify(makeDefinition(s.index))], ['nativePlan', '.PLAN.json', `plan${s.index}`],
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

test('IU-RT: even with optional Goal approval, slash and conversational campaigns show ONE consent; Cancel starts nothing', async t => {
  const previous = process.env.PI_WORKFLOW_GOAL_APPROVAL;
  process.env.PI_WORKFLOW_GOAL_APPROVAL = 'optional';
  t.after(() => { if (previous === undefined) delete process.env.PI_WORKFLOW_GOAL_APPROVAL; else process.env.PI_WORKFLOW_GOAL_APPROVAL = previous; });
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

async function realStoppedCampaign(t) {
  const [{ runWorkflowSpec, stopRun, stopWorkflowWatchersForTests, setDynamicControllerHooksForTests },
    { installGoalHostSessionIssuer }, { createWorkflowGoalEngineRuntime }] = await Promise.all([
    import('../../.tmp/unit/engine.js'), import('../../.tmp/unit/goal-host-session.js'),
    import('../../.tmp/unit/goal-workflow-engine-runtime.js')]);
  const made = makePlan(), plan = await readGoalCampaignPlan(made.path), dir = cwd();
  const store = await createGoalCampaign(dir, plan, terms, 1);
  const handlers = new Map(), issuer = installGoalHostSessionIssuer({ on(name, fn) { handlers.set(name, fn); } });
  const sessionManager = { getSessionId: () => 'offline-r4', getSessionFile: () => join(dir, 's.jsonl'), getCwd: () => dir };
  await handlers.get('session_start')({}, { cwd: dir, sessionManager });
  t.after(async () => {
    await stopWorkflowWatchersForTests([dir]);
    setDynamicControllerHooksForTests();
    await handlers.get('session_shutdown')?.({}, { cwd: dir, sessionManager });
  });
  const live = () => goalCampaignBindingNow(plan.planPath, terms);
  const host = { executionFoundation: 'workflow-engine', runtime: createWorkflowGoalEngineRuntime(issuer),
    currentRuntime: { model: terms.pin, thinking: 'medium' },
    availableModels: [{ provider: 'anthropic', id: 'claude-sonnet-5-5', fullId: terms.pin, reasoning: true }],
    confirm: async () => assert.fail('no ordinary consent') };
  let id, startError, starts = 0, confirmations = 0;
  const request = goalCampaignShardRequest(plan.tableId, plan.shards[0]);
  const spec = join(made.dir, plan.shards[0].definitionPath);
  const launch = { schema: 'pi-workflow-run-launch-v1', source: { kind: 'slash-command', action: 'run' },
    requestKind: 'named-workflow', routingMode: 'off', profile: { kind: 'base' },
    task: { characters: Array.from(request).length, lines: 1 },
    command: { state: 'captured', text: `/workflow goal campaign ${store.campaignId} run 1` } };
  const interrupted = () => ({ status: 'interrupted', requests: 0, settledCostMicros: 0 });
  const port = {
    currentBindingSha256: live,
    async start(shard) {
      ++starts;
      assert.equal(shard.index, 1);
      const confirm = goalCampaignRunConfirm(store, shard, plan.tableId, live);
      host.confirm = async preview => { ++confirmations; return await confirm(preview); };
      setDynamicControllerHooksForTests({ async onSchedulerObservation({ phase, runId }) {
        if (phase === 'pre-schedule') await stopRun(dir, runId, host);
        if (phase === 'dag-eligibility') assert.fail('initial run must be stopped before dispatch');
      } });
      const run = await runWorkflowSpec(spec, dir, { task: request, launch, goalPolicyHost: host })
        .catch(error => { startError = error; throw error; });
      assert.equal(run.status, 'interrupted');
      return id = run.runId;
    },
    wait: async () => interrupted(), observe: async () => interrupted(), resumeInPlace: async () => false,
  };
  const result = await runGoalCampaign(store, port);
  if (startError) throw startError;
  assert.deepEqual(result, { kind: 'paused' });
  setDynamicControllerHooksForTests();
  return { cwd: dir, id, spec, store, port, host, sessionManager, stopRun, setDynamicControllerHooksForTests,
    counts: () => [starts, confirmations], record: join(dir, '.pi', 'workflows', id, 'run.json') };
}

test('R4-01/03/04: cancelled real campaign Goal rejects both resume commands, continue, recover and judge without changes', { ...realCommandVerifierOnly, timeout: 20_000 }, async t => {
  const f = await realStoppedCampaign(t);
  const [{ default: extension, workflowGoalCampaignCommand }, { resumeRun }, { claimWorkflowGoalRecovery, planWorkflowGoalRecovery }] = await Promise.all([
    import('../../.tmp/unit/extension.js'), import('../../.tmp/unit/engine.js'), import('../../.tmp/unit/goal-workflow-recovery.js')]);
  const commands = new Map(), tools = new Map(), notices = [];
  const api = { on() {}, registerCommand: (name, command) => commands.set(name, command),
    registerTool: tool => tools.set(tool.name, tool), getThinkingLevel: () => 'medium' };
  extension(api);
  const ctx = { cwd: f.cwd, hasUI: true, mode: 'tui', model: { provider: 'anthropic', id: 'claude-sonnet-5-5' },
    modelRegistry: { getAvailable: () => [] }, sessionManager: f.sessionManager,
    ui: { notify: text => notices.push(text), setStatus() {}, setWidget() {}, select: () => assert.fail('no consent or judgment dialog') } };
  await workflowGoalCampaignCommand(`cancel ${f.store.campaignId}`, ctx, api, { runtime: f.host.runtime });
  assert.equal((await f.store.readControl()).cancel, true);
  const before = readFileSync(f.record), expected = new RegExp(`/workflow goal campaign resume ${f.store.campaignId}`);
  let schedules = 0;
  f.setDynamicControllerHooksForTests({ onSchedulerObservation() { ++schedules; throw new Error('unexpected scheduler dispatch'); } });
  const { readdirSync } = await import('node:fs');
  const root = join(f.cwd, '.pi', 'workflows');
  const ids = readdirSync(root);
  for (const action of [`resume ${f.id}`, `goal resume ${f.id}`, `goal recover ${f.id}`, `goal judge ${f.id}`]) {
    notices.length = 0;
    await commands.get('workflow').handler(action, ctx);
    assert.match(notices.join('\n'), expected, action);
  }
  const continued = await tools.get('workflow_goal_control').execute('offline', { action: 'continue', goal: f.id }, new AbortController().signal, null, ctx);
  assert.match(continued.content[0].text, expected);
  await assert.rejects(resumeRun(f.cwd, f.id.slice(0, -1), { goalPolicyHost: f.host }, reset => reset()), expected);
  await assert.rejects(claimWorkflowGoalRecovery(f.cwd, f.id), expected);
  await assert.rejects(planWorkflowGoalRecovery(f.cwd, f.id, () => false), expected);
  assert.equal(schedules, 0);
  assert.deepEqual(readFileSync(f.record), before);
  assert.deepEqual(readdirSync(root), ids);
  assert.deepEqual(f.counts(), [1, 1]);
});

test('R4-02: committed reset hands a thrown first schedule to the same admitted watcher', { ...realCommandVerifierOnly, timeout: 20_000 }, async t => {
  const f = await realStoppedCampaign(t);
  const { resumeRun, hasWorkflowRunWatcher } = await import('../../.tmp/unit/engine.js');
  const { readRunRecord } = await import('../../.tmp/unit/store.js');
  await f.store.requestControl('resume');
  let failed = 0, eligible = 0, checks = 0;
  const retry = Promise.withResolvers();
  f.setDynamicControllerHooksForTests({ onSchedulerObservation({ phase, runId }) {
    if (runId !== f.id) return;
    if (phase === 'schedule-lease' && failed === 0) { ++failed; throw new Error('offline one-shot schedule failure'); }
    if (phase === 'dag-eligibility') {
      ++eligible; retry.resolve(); throw new Error('offline fixture stops before model dispatch');
    }
  } });
  f.port.resumeInPlace = async (id, gate) => {
    const { run, resetTaskIds } = await resumeRun(f.cwd, id, { goalPolicyHost: f.host }, gate);
    assert.equal(run.runId, f.id); assert.ok(resetTaskIds.includes('task-1')); assert.equal(failed, 1);
    assert.equal(hasWorkflowRunWatcher(f.cwd, id), true);
    return true;
  };
  f.port.wait = async () => { throw new GoalCampaignDetachedError(); };
  assert.deepEqual(await runGoalCampaign(f.store, f.port), { kind: 'paused' });
  assert.equal((await f.store.readLedger()).runs[0].goalRunId, f.id);
  f.port.observe = async id => (await readRunRecord(f.cwd, id)).status === 'running' ? { status: 'running' }
    : { status: 'unknown', requests: 0, settledCostMicros: 0 };
  f.port.checkObservedLiveRun = async id => {
    assert.equal(id, f.id); ++checks;
    // The production watcher is unref'ed. Keep the event loop alive only
    // while expecting its retry, and fail explicitly if it never arrives.
    let timer;
    try {
      await Promise.race([retry.promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('watcher did not retry the first schedule')), 10_000);
      })]);
    } finally { clearTimeout(timer); }
    await f.stopRun(f.cwd, id, f.host);
    return { status: 'unknown', requests: 0, settledCostMicros: 0 };
  };
  assert.deepEqual(await runGoalCampaign(f.store, f.port), { kind: 'stopped', reason: 'unknown' });
  assert.equal(checks, 1); assert.equal(eligible, 1);
  assert.equal((await readRunRecord(f.cwd, f.id)).status, 'interrupted');
  assert.deepEqual(f.counts(), [1, 1]);
});

test('R4-04: campaign per-shard consent refuses a human criterion before publication', async () => {
  const human = index => { const spec = definitionFor(index);
    spec.goal.criteria = [{ id: 'person', verifier: { kind: 'human', producerId: 'human-acceptance-v1', target: 'artifact',
      subject: { resultSlot: 'result', artifact: 'control' }, config: { condition: { statement: 'Check the fixture result.' } } } }];
    return spec;
  };
  const plan = await readGoalCampaignPlan(makePlan(human).path), store = await createGoalCampaign(cwd(), plan, terms, 1);
  const { port, calls } = fakeRuntime(store, plan, () => assert.fail('human shard cannot dispatch'));
  await runGoalCampaign(store, port);
  assert.deepEqual(calls.confirmed, [false]);
  assert.equal(existsSync(join(store.dir, 'runs', '1.consent.json')), false);
});

test('R4-01: exact new run-consent ID is a veto even before the runner can publish its Goal ID', async () => {
  const plan = await readGoalCampaignPlan(makePlan().path), store = await createGoalCampaign(cwd(), plan, terms, 1);
  const ledger = await store.readLedger(); ledger.runs[0].status = 'starting'; await store.writeLedger(ledger);
  const shard = plan.shards[0], def = parseGoalWorkflowSpec(definitionFor(1));
  const confirm = goalCampaignRunConfirm(store, shard, plan.tableId, () => goalCampaignBindingNow(plan.planPath, terms));
  const id = 'workflow_r4_not_yet_linked';
  // Stand in for the ordinary engine record; nothing in the ledger/journal names this ID yet.
  const runDir = join(store.dir, '../../workflows', id); mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'run.json'), JSON.stringify({ schemaVersion: 1, runId: id, tasks: [] }));
  const preview = envelope(def, runtimeRequest(def, plan.tableId, shard));
  bindGoalAdmissionPreviewRunId(preview, id);
  assert.equal(await confirm(preview), true);
  assert.equal((await store.readLedger()).runs[0].goalRunId, undefined);
  await assert.rejects(assertNotGoalCampaignShard(join(store.dir, '../../..'), id), new RegExp(`shard of campaign ${store.campaignId}`));
});

test('R4-01: legacy consent without run ID is found through journal and then through pre-publication claim', realCommandVerifierOnly, async t => {
  const f = await realStoppedCampaign(t);
  const engine = await import('../../.tmp/unit/engine.js');
  const { readdirSync, unlinkSync } = await import('node:fs');
  const consentFile = join(f.store.dir, 'runs', '1.consent.json');
  const consent = JSON.parse(readFileSync(consentFile, 'utf8'));
  assert.equal(consent.goalRunId, f.id);
  delete consent.goalRunId;
  writeFileSync(consentFile, JSON.stringify(consent));
  const expected = new RegExp(`shard of campaign ${f.store.campaignId}`);
  await assert.rejects(assertNotGoalCampaignShard(f.cwd, f.id), expected);
  const entries = join(f.cwd, '.pi', 'workflow-campaign-journal', `table-${f.store.consent.binding.tableSha256}`, 'entries');
  // Keep the contiguous claim prefix only; simulate loss of the ID publication before the runner could record it.
  const files = readdirSync(entries).sort();
  const firstId = files.findIndex(file => JSON.parse(readFileSync(join(entries, file), 'utf8')).goalRunId === f.id);
  assert.ok(firstId > 0);
  for (const file of files.slice(firstId)) unlinkSync(join(entries, file));
  await assert.rejects(assertNotGoalCampaignShard(f.cwd, f.id), expected);

  // Same sealed definition and raw task are not identity. A separately admitted run is not a shard.
  const { readCompiledWorkflow } = await import('../../.tmp/unit/store.js');
  const compiled = await readCompiledWorkflow(f.cwd, f.id);
  const standalone = { ...f.host, confirm: async () => true };
  f.setDynamicControllerHooksForTests({ async onSchedulerObservation({ phase, runId }) {
    if (phase === 'pre-schedule') await f.stopRun(f.cwd, runId, standalone);
  } });
  const ordinary = await engine.runWorkflowSpec(f.spec, f.cwd, { task: compiled.task, goalPolicyHost: standalone });
  assert.equal(ordinary.status, 'interrupted');
  await assertNotGoalCampaignShard(f.cwd, ordinary.runId);
  let dispatched = 0;
  f.setDynamicControllerHooksForTests({ onSchedulerObservation({ phase, runId }) {
    if (phase === 'dag-eligibility' && runId === ordinary.runId) {
      ++dispatched; throw new Error('offline independent resume reached dispatch boundary');
    }
  } });
  // Errors past entry to the scheduler may be reconciled into status. Admission to that boundary is what matters.
  await engine.resumeRun(f.cwd, ordinary.runId, { goalPolicyHost: standalone }).catch(error => {
    assert.match(String(error), /offline independent resume/);
  });
  assert.equal(dispatched, 1);
});

test('R5-02: damaged unrelated campaigns do not veto a known ordinary launch or hide an exact shard ID', { ...realCommandVerifierOnly, timeout: 20_000 }, async t => {
  const f = await realStoppedCampaign(t);
  const { resumeRun, runWorkflowSpec } = await import('../../.tmp/unit/engine.js');
  const { readdirSync } = await import('node:fs');
  const standalone = { ...f.host, confirm: async () => true };
  f.setDynamicControllerHooksForTests({ async onSchedulerObservation({ phase, runId }) {
    if (phase === 'pre-schedule') await f.stopRun(f.cwd, runId, standalone);
    if (phase === 'dag-eligibility') assert.fail('fixture launch must stop before dispatch');
  } });
  const task = 'Independent Goal, same definition';
  const launch = { schema: 'pi-workflow-run-launch-v1', source: { kind: 'slash-command', action: 'run' },
    requestKind: 'named-workflow', routingMode: 'off', profile: { kind: 'base' },
    task: { characters: task.length, lines: 1 }, command: { state: 'captured', text: '/workflow goal' } };
  const ordinary = await runWorkflowSpec(f.spec, f.cwd, { task, launch, goalPolicyHost: standalone });
  const savedLaunch = { ...launch, command: { state: 'captured', text: `/workflow run ./saved.json "${task}"` } };
  const saved = await runWorkflowSpec(f.spec, f.cwd, { task, launch: savedLaunch, goalPolicyHost: standalone });
  const altered = await runWorkflowSpec(f.spec, f.cwd, { task, launch: savedLaunch, goalPolicyHost: standalone });
  const ambiguous = await runWorkflowSpec(f.spec, f.cwd, { task, goalPolicyHost: standalone });
  for (const run of [ordinary, saved, altered, ambiguous]) assert.equal(run.status, 'interrupted');
  const { workflowRunDir } = await import('../../.tmp/unit/store.js');
  writeFileSync(join(workflowRunDir(f.cwd, altered.runId), 'launch-command.txt'), savedLaunch.command.text.replace('saved', 'other'));

  const badRuns = join(f.store.dir, '..', 'campaign-aaa-000000000000', 'runs');
  mkdirSync(badRuns, { recursive: true });
  writeFileSync(join(badRuns, '1.consent.json'), '{}');
  await assertNotGoalCampaignShard(f.cwd, saved.runId);
  await assert.rejects(assertNotGoalCampaignShard(f.cwd, altered.runId), /cannot rule out campaign ownership/);
  const journal = join(f.cwd, '.pi', 'workflow-campaign-journal', `table-${f.store.consent.binding.tableSha256}`, 'entries');
  // Remove journal ID evidence so the exact run consent must beat the earlier damaged consent.
  writeFileSync(join(journal, readdirSync(journal).sort()[0]), '{');
  const scheduled = [];
  f.setDynamicControllerHooksForTests({ onSchedulerObservation({ phase, runId }) {
    if (phase === 'dag-eligibility') { scheduled.push(runId); throw new Error('offline fixture stops before model dispatch'); }
  } });
  await assert.rejects(resumeRun(f.cwd, f.id, { goalPolicyHost: f.host }), /shard of campaign/);
  const shardConsent = join(f.store.dir, 'runs', '1.consent.json');
  const { goalRunId, ...legacy } = JSON.parse(readFileSync(shardConsent, 'utf8'));
  assert.equal(goalRunId, f.id);
  writeFileSync(shardConsent, JSON.stringify(legacy));
  await assert.rejects(resumeRun(f.cwd, f.id, { goalPolicyHost: f.host }), /shard of campaign/);
  writeFileSync(shardConsent, '{');
  await assert.rejects(resumeRun(f.cwd, f.id, { goalPolicyHost: f.host }), /cannot rule out campaign ownership/);
  await assert.rejects(resumeRun(f.cwd, ambiguous.runId, { goalPolicyHost: standalone }), /cannot rule out campaign ownership/);
  await assert.rejects(resumeRun(f.cwd, ordinary.runId, { goalPolicyHost: standalone }), /offline fixture stops before model dispatch/);
  await assert.rejects(resumeRun(f.cwd, saved.runId, { goalPolicyHost: standalone }), /offline fixture stops before model dispatch/);
  assert.deepEqual(scheduled, [ordinary.runId, saved.runId]);
});
