// JV (a4 run5/run14 ROOT-CAUSE follow-up, parallel-ju PROPOSAL C1-C5; owner decision 2026-11-22 for C4).
// C1: an UNKNOWN paid frame keeps secret-free transport facts (wire reason, stop, usage, response events/bytes, failed frame)
//     and they reach disk (goal-paid-unknown/) before the task settles; the driver's own {kind:"unknown"} is not hidden.
// C2: "provider billed nothing" is decided structurally from transport facts (no response event/byte, zero usage), never text.
// C3: infra-restart v2: orchestration-only OR every failed frame provably unbilled; 2 per shard, table max(10, 5%) (360 -> 18).
// C4: up to K = 2% of the runs (360 -> 7) UNKNOWN trials are empty "unknown-trial" cells costed at their bound; K+1 stops.
// C5: an UNKNOWN run costs known orchestration + known frames + worst case of unknown frames; the stop line counts it.
// JV_UNIT_DIR may point at an older build (failing-first; offline, no model calls).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const U = process.env.JV_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'jv-agent-')));
globalThis.fetch = async () => { throw new Error('JV test: network refused'); };
const c = await import(U + 'goal-campaign.js');
const host = await import(U + 'goal-execution-sdk-host.js');
const wire = await import(U + 'goal-execution-extension-wire.js');
const native = await import(U + 'goal-paid-unknown-evidence.js').catch(() => ({}));
const engine = await import(U + 'engine.js');
const { resetGoalProviderRegistrationAttributionForTests: hnReset } = await import(U + 'goal-provider-extension.js');
const { hqBoundRegistration } = await import('./goal-hq-bound-registration.mjs');
let hnEntry;
function pinnedRegistration(provider, extensionPath = hnEntry) {
  const rt = { pendingNativeProviderRegistrations: [], pendingProviderRegistrations: [], registerNativeProvider() {}, registerProvider() {} };
  void rt; return hqBoundRegistration(provider, extensionPath, hnEntry).provider; // HQ: production bindCore hook path
}

// GY: fake pinned extension package (temp agent dir), fake registry, fake provider with custom api + custom stream.
// No credentials, no network, no model calls.
function withDir(t) {
  hnReset();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gy-wire-"))), prior = process.env.PI_CODING_AGENT_DIR;
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  hnEntry = join(pkg, "dist", "index.js");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", pi: { extensions: ["dist/index.js"] } }));
  writeFileSync(join(pkg, "dist", "index.js"), "export default function () {}\n");
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { hnReset();  if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(dir, { recursive: true, force: true }); });
  return { entry: join(pkg, "dist", "index.js") };
}
class Runtime { constructor(map) { this.map = map; } getRegisteredNativeProvider(id) { return this.map.get(id); } }
class Registry { constructor(map) { this.runtime = new Runtime(map); } getRegisteredProviderIds() { return [...this.runtime.map.keys()]; } getProvider(id) { return this.runtime.map.get(id); } }
const API = "cortexkit-anthropic-messages";
const model = (over = {}) => ({ id: "claude-haiku-5-5", name: "Haiku", api: API, provider: "anthropic", baseUrl: "https://api.anthropic.com",
  reasoning: true, input: ["text"], cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }, contextWindow: 200000, maxTokens: 64000, ...over });
const usage = (input, output) => ({ input, output, cacheRead: 3, cacheWrite: 2, totalTokens: input + output + 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
function eventStream(events, final) {
  return { async *[Symbol.asyncIterator]() { for (const e of events) yield e; }, result: async () => final };
}
function fakeProvider(behaviour = "ok") {
  const calls = [];
  const provider = {
    id: "anthropic", name: "Fake CortexKit", auth: { apiKey: { name: "x" } },
    getModels: () => [model()],
    streamSimple(m, context, options) {
      calls.push({ m, context, options });
      const n = calls.length;
      const message = { role: "assistant", content: [{ type: "text", text: `frame ${n}` }], api: API, provider: "anthropic", model: m.id,
        usage: usage(10 * n, 4 * n), stopReason: "stop", timestamp: 1 };
      if (behaviour === "throw") throw new Error("boom");
      const zero = { ...message, usage: usage(0, 0), stopReason: "error" };
      zero.usage.cacheRead = 0; zero.usage.cacheWrite = 0;
      if (behaviour === "pre-byte-error") return eventStream([{ type: "start", partial: message }, { type: "error", reason: "error", error: zero }], message);
      if (behaviour === "after-delta-error") return eventStream([{ type: "start", partial: message }, { type: "text_delta", contentIndex: 0, delta: "héllo", partial: message },
        { type: "error", reason: "error", error: { ...message, stopReason: "error" } }], message);
      if (behaviour === "error") return eventStream([{ type: "start", partial: message }, { type: "error", reason: "error", error: { ...message, stopReason: "error" } }], message);
      // LA (a8 runs 54..198 shape): Anthropic mid-stream SSE error (cortexkit throws JSON.stringify(event)) after deltas.
      if (behaviour === "overloaded") return eventStream([{ type: "start", partial: message }, { type: "text_delta", contentIndex: 0, delta: "héllo", partial: message },
        { type: "error", reason: "error", error: { ...message, stopReason: "error", errorMessage: JSON.stringify({ type: "error",
          error: { type: "overloaded_error", message: "Overloaded sk-ant-api03-SECRETSECRETSECRET Bearer abcdefghijklmnop " + "x".repeat(400) } }) } }], message);
      if (behaviour === "iter-throw") return { async *[Symbol.asyncIterator]() { yield { type: "start", partial: message };
        throw Object.assign(new TypeError("terminated"), { cause: { code: "UND_ERR_SOCKET" } }); }, result: async () => message };
      if (behaviour === "no-terminal") return eventStream([{ type: "start", partial: message }], message);
      if (behaviour === "two-done") return eventStream([{ type: "done", reason: "stop", message }, { type: "done", reason: "stop", message }], message);
      return eventStream([{ type: "start", partial: message }, { type: "done", reason: "stop", message }], message);
    },
  };
  provider.stream = provider.streamSimple;
  return { provider, calls };
}
const selection = (over = {}) => ({ id: "b", provider: "anthropic", model: "claude-haiku-5-5", effort: "low", maxTokens: 1000, ...over });
function wsetup(t, behaviour, ceiling = 5) {
  const fake = withDir(t);
  const { provider, calls } = fakeProvider(behaviour);
  const map = new Map([["anthropic", pinnedRegistration(provider)]]), registry = new Registry(map);
  const raw = model();
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw, "anthropic", raw.id);
  const dto = wire.validateGoalExtensionModelDto(raw, selection(), provider);
  const w = wire.openGoalExtensionPaidWire({ registry, raw, captured, dto, ceiling });
  return { fake, provider, calls, map, registry, raw, captured, dto, w };
}
const ctx = (text) => ({ systemPrompt: "s", messages: [{ role: "user", content: text, timestamp: 1 }] });


const { compileScienceShardTableV1 } = await import(U + 'goal-execution-science-shard-table.js');
const { parseGoalWorkflowSpec } = await import(U + 'goal-workflow-schema.js');
const { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } = await import(U + 'execution-profile.js');
const { goalInvocationRequest } = await import(U + 'goal-workflow-generated-template.js');

const sha = b => createHash('sha256').update(b).digest('hex');
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
const definitionFor = index => ({ schemaVersion: 1, name: `jk-shard-${index}`,
  executionProfiles: { sci: Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'sci', goal: { objective: `Shard ${index}.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });
function makePlan(runs, withCost = true) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jk-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'jk-t', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 7, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `jk-s${s.index}`, files = {};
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
  if (withCost) writeFileSync(join(dir, 'COST-ESTIMATE.json'), JSON.stringify({ schema: 'science-cost-estimate-v1', runs,
    paid: { byModel: { 'claude-sonnet-5-5': { paidFrames, consentBoundUsd: 0.5 * paidFrames } } }, orchestration: { worstUsd: 0.25 * runs },
    total: { expectedUsd: 0.4 * runs, realisticWorstUsd: 0.75 * runs }, time: { expectedSerialHours: 0.2 * runs, worstSerialHours: 0.3 * runs } }));
  return { dir, path: join(dir, 'SHARD-PLAN.json') };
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
async function setup(runs, { v2 = true, trials = true, withCost = true } = {}) {
  const made = makePlan(runs, withCost), plan = await c.readGoalCampaignPlan(made.path);
  const infraRestart = v2 ? c.goalCampaignInfraRestartRuleV2(plan) : c.goalCampaignInfraRestartRule(plan);
  const unknownTrials = trials ? c.goalCampaignUnknownTrialRule(plan) : null;
  const terms = { ...baseTerms, ...(infraRestart ? { infraRestart } : {}), ...(unknownTrials ? { unknownTrials } : {}) };
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'jk-cwd-')));
  const store = await c.createGoalCampaign(cwd, plan, terms, 1);
  const live = () => c.goalCampaignBindingNow(plan.planPath, terms);
  return { made, plan, cwd, store, live, terms, infraRestart, unknownTrials };
}
const ORCH = { status: 'unknown', requests: null, settledCostMicros: null, orchestrationOnly: true };
const PAID_UNKNOWN = { status: 'unknown', requests: null, settledCostMicros: null };
const OK = { status: 'achieved', requests: 5, settledCostMicros: 100 };
/** Fake runtime port: every start goes through the real one-use campaign confirm; outcome(index, attempt) decides the result. */
function port(store, plan, live, outcome, started) {
  const outcomes = new Map();
  return { currentBindingSha256: live,
    async start(shard, authority) {
      const d = parseGoalWorkflowSpec(definitionFor(shard.index));
      if (!await c.goalCampaignRunConfirm(store, shard, plan.tableId, live)(envelope(d, goalInvocationRequest(d, c.goalCampaignShardRequest(plan.tableId, shard)))))
        throw new Error('consent not given');
      if (!await c.goalCampaignRunConsented(store, shard)) throw new Error('not consented');
      const attempt = authority.attempt ?? 0, id = `wf-${shard.index}-${attempt}`;
      started.push(`${shard.index}:${attempt}`); outcomes.set(id, outcome(shard.index, attempt)); return id;
    },
    wait: async id => outcomes.get(id), observe: async id => outcomes.get(id) ?? null, resumeInPlace: async () => false, outcomes };
}
const journal = (cwd, plan) => {
  const dir = join(cwd, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`);
  return { entries: readdirSync(join(dir, 'entries')).sort().map(n => JSON.parse(readFileSync(join(dir, 'entries', n), 'utf8'))),
    claims: readdirSync(join(dir, 'shards')).sort() };
};


// ---------- C1 / C2: wire transport facts and the structural unbilled classification ----------
test('JV-C1: an UNKNOWN wire record keeps secret-free transport facts (events, response events/bytes, terminal, usage)', async (t) => {
  const s = wsetup(t, 'after-delta-error');
  const out = await s.w.frame(ctx('x'));
  assert.equal(out.status, 'UNKNOWN');
  assert.equal(out.record.reason, 'PROVIDER_ERROR_EVENT');
  assert.deepEqual({ ...out.record.transport, terminalUsage: undefined, terminalError: undefined, elapsedMs: undefined }, { streamCalled: true, events: 3, responseEvents: 1, responseBytes: 6,
    firstEvent: 'start', terminal: 'error', terminalStopReason: 'error', terminalUsage: undefined, terminalError: undefined, elapsedMs: undefined });
  // LA: the error detail (no errorMessage on this terminal -> class other, no text) and the elapsed wall time are kept
  assert.deepEqual(out.record.transport.terminalError, { errorClass: 'other', name: null, status: null, message: null });
  assert.equal(Number.isSafeInteger(out.record.transport.elapsedMs) && out.record.transport.elapsedMs >= 0, true);
  assert.equal(out.record.transport.terminalUsage.input, 10);
  assert.doesNotMatch(JSON.stringify(out.record), /héllo|frame 1/, 'no content in the record');
  assert.equal(wire.goalExtensionWireFrameUnbilled(out.record), false, 'a response byte arrived: billed or unknown');
  // the ledger (what the lane publishes) holds the same record
  assert.equal(s.w.ledger().records[0].transport.responseBytes, 6);
});

test('JV-C2: unbilled only from transport facts: sync throw, or no response event/byte with zero reported usage', async (t) => {
  const pre = wsetup(t, 'pre-byte-error'); const a = await pre.w.frame(ctx('x'));
  assert.equal(a.status, 'UNKNOWN');
  assert.deepEqual(a.record.transport.terminalUsage, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 });
  assert.equal(wire.goalExtensionWireFrameUnbilled(a.record), true);
  const thr = wsetup(t, 'throw'); const b = await thr.w.frame(ctx('x'));
  assert.equal(b.record.reason, 'STREAM_CALL_THREW'); assert.equal(b.record.transport.streamCalled, false);
  assert.equal(wire.goalExtensionWireFrameUnbilled(b.record), true);
  const err = wsetup(t, 'error'); const d = await err.w.frame(ctx('x'));
  assert.equal(wire.goalExtensionWireFrameUnbilled(d.record), false, 'the error message reports non-zero usage');
  const ok = wsetup(t, 'ok'); const e = await ok.w.frame(ctx('x'));
  assert.equal(e.status, 'completed'); assert.equal(e.record.transport, undefined, 'completed records keep their shape');
  assert.equal(wire.goalExtensionWireFrameUnbilled(e.record), false);
  // the same reason text without the facts is never enough (no string matching)
  assert.equal(wire.goalExtensionWireFrameUnbilled({ status: 'UNKNOWN', reason: 'STREAM_CALL_THREW' }), false);
  assert.equal(wire.goalExtensionWireFrameUnbilled({ ...a.record, transport: { ...a.record.transport, responseBytes: 1 } }), false);
  assert.equal(wire.goalExtensionWireFrameUnbilled({ ...a.record, transport: { ...a.record.transport, terminalUsage: undefined } }), false);
});

test('JV-C1: paid UNKNOWN evidence names the failed frame, keeps per-frame usage/reason, and is persisted (no content)', async (t) => {
  const pre = wsetup(t, 'pre-byte-error'); const failed = await pre.w.frame(ctx('x'));
  const frames = { kind: 'unknown', stop: { code: 'frame-2-unknown', frame: 2, cause: 'WIRE_PROVIDER_ERROR_EVENT' }, progress: { attempted: 2, known: 1, unknown: 1 },
    records: [
      { index: 1, role: 'a', requestId: 'r-f1', disposition: 'known', finalBytes: 10, receipt: { frame: 1, status: 'completed', usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, tokens: 3 } },
        outcome: { kind: 'text', stopReason: 'stop', usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, textBytes: 4, textSha256: 'a'.repeat(64) } },
      { index: 2, role: 'b', requestId: 'r-f2', disposition: 'unknown', finalBytes: 11, receipt: failed.record, outcome: { kind: 'none', stopReason: null, usage: {} } }] };
  const ev = native.goalPaidUnknownEvidenceOf('paid-op', 1, frames, 'WIRE_PROVIDER_ERROR_EVENT');
  assert.equal(ev.schema, 'goal-paid-unknown-evidence-v1');
  assert.equal(ev.failedFrame, 2); assert.equal(ev.cause, 'WIRE_PROVIDER_ERROR_EVENT'); assert.equal(ev.failedFramesUnbilled, true);
  assert.deepEqual(ev.frames.map(f => [f.index, f.disposition, f.unbilled]), [[1, 'known', false], [2, 'unknown', true]]);
  assert.deepEqual(ev.frames[0].usage, { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 });
  assert.equal(ev.frames[1].wire.reason, 'PROVIDER_ERROR_EVENT');
  // engine persistence: goal-paid-unknown/<digest>.json next to the task result, idempotent
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'jv-eng-')));
  const task = { files: { result: '.pi/workflows/wf-x/tasks/task-2/result.json' } };
  const path = await engine.persistWorkflowGoalPaidUnknownEvidence({ cwd, task, evidence: ev, stopSignal: new AbortController().signal });
  assert.match(path, /tasks\/task-2\/goal-paid-unknown\/[0-9a-f]{64}\.json$/);
  assert.equal(await engine.persistWorkflowGoalPaidUnknownEvidence({ cwd, task, evidence: ev, stopSignal: new AbortController().signal }), path);
  const stored = JSON.parse(readFileSync(join(cwd, path), 'utf8'));
  assert.equal(stored.failedFrame, 2); assert.equal(stored.frames[1].wire.transport.responseBytes, 0);
  // the campaign reads it back (C5): one known frame priced, one failed frame, all failed unbilled
  const e2 = await c.goalCampaignRunPaidUnknownEvidence(cwd, 'wf-x', { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 });
  assert.deepEqual(e2, { found: true, readable: true, knownFrames: 1, knownFrameMicros: 3, unpricedFrames: 0, failedFrames: 1, failedFramesUnbilled: true });
});

// ---------- C5: UNKNOWN run cost ----------
test('JV-C5: an UNKNOWN run costs known orchestration + known frames + worst case of unknown frames (unbilled: none)', () => {
  const none = { found: false, readable: true, knownFrames: 0, knownFrameMicros: 0, unpricedFrames: 0, failedFrames: 0, failedFramesUnbilled: false };
  // a4 run5: orchestration known $0.214033, no evidence on disk -> + one run's worst ($48.98)
  assert.deepEqual(c.goalCampaignUnknownRunOutcome({ orchestrationMicros: 214_033, orchestrationWorstMicros: 500_000, evidence: none, runWorstMicros: 48_980_000 }),
    { status: 'unknown', requests: null, settledCostMicros: 214_033 + 48_980_000 });
  // orchestration not known -> its worst
  assert.equal(c.goalCampaignUnknownRunOutcome({ orchestrationMicros: null, orchestrationWorstMicros: 500_000, evidence: none, runWorstMicros: 1_000 }).settledCostMicros, 501_000);
  const billed = { ...none, found: true, knownFrames: 2, knownFrameMicros: 7_000, failedFrames: 1 };
  assert.equal(c.goalCampaignUnknownRunOutcome({ orchestrationMicros: 100, orchestrationWorstMicros: 500, evidence: billed, runWorstMicros: 9_000 }).settledCostMicros, 100 + 7_000 + 9_000);
  const unbilled = { ...billed, failedFramesUnbilled: true };
  assert.deepEqual(c.goalCampaignUnknownRunOutcome({ orchestrationMicros: 100, orchestrationWorstMicros: 500, evidence: unbilled, runWorstMicros: 9_000 }),
    { status: 'unknown', requests: null, settledCostMicros: 7_100, paidUnbilled: true, knownPaidMicros: 7_000 });
  // damaged evidence -> cost unknown (the campaign stops as before)
  assert.equal(c.goalCampaignUnknownRunOutcome({ orchestrationMicros: 100, orchestrationWorstMicros: 500, evidence: { ...none, readable: false }, runWorstMicros: 9 }).settledCostMicros, null);
});

// ---------- C3: infra-restart v2 ----------
test('JV-C3: v2 rule (2 per shard, table max(10, 5%)) restarts a run whose failed frames are provably unbilled; v1 does not', async () => {
  assert.equal(c.goalCampaignInfraRestartsV2PerCampaign(360), 18);
  assert.equal(c.goalCampaignInfraRestartsV2PerCampaign(2), 10);
  const { plan, cwd, store, live, infraRestart } = await setup(2, { trials: false });
  assert.deepEqual(infraRestart, { schema: 'goal-campaign-infra-restart-v2', perShard: 2, perCampaign: 10,
    chargeMicros: Math.ceil(plan.cost.orchestrationWorstRunMicros / 10_000) * 10_000 });
  assert.match(c.formatGoalCampaignConsent(plan, { ...baseTerms, infraRestart }, 400), /every paid request that failed either threw before any event, or got no response event or byte[\s\S]*local judgement from Pi's records[\s\S]*WHOLE trial then starts again/);
  const UNBILLED = { status: 'unknown', requests: null, settledCostMicros: 300, paidUnbilled: true, knownPaidMicros: 4_000 };
  const started = [];
  const p = port(store, plan, live, (i, attempt) => (i === 1 && attempt < 2 ? UNBILLED : OK), started);
  const end = await c.runGoalCampaign(store, p, Date.now, () => {});
  assert.deepEqual(end, { kind: 'complete' });
  assert.deepEqual(started, ['1:0', '1:1', '1:2', '2:0']);
  const ledger = await store.readLedger();
  assert.deepEqual(ledger.runs[0].restarts.map(r => r.chargedMicros), [infraRestart.chargeMicros + 4_000, infraRestart.chargeMicros + 4_000]);
  assert.equal(ledger.settledCostMicros, 2 * (infraRestart.chargeMicros + 4_000) + 200);
  assert.equal((await c.verifyGoalCampaignLedger(store, p)).kind, 'verified');
  // a third unbilled failure of the same shard is beyond 2 per shard: UNKNOWN stops
  const s3 = await setup(2, { trials: false }); const st3 = [];
  const p3 = port(s3.store, s3.plan, s3.live, (i) => (i === 1 ? UNBILLED : OK), st3);
  assert.deepEqual(await c.runGoalCampaign(s3.store, p3, Date.now, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(st3, ['1:0', '1:1', '1:2']);
  // the v1 rule ignores paidUnbilled (unchanged older consents)
  const s1 = await setup(2, { v2: false, trials: false }); const st1 = [];
  const p1 = port(s1.store, s1.plan, s1.live, (i) => (i === 1 ? UNBILLED : OK), st1);
  assert.deepEqual(await c.runGoalCampaign(s1.store, p1, Date.now, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(st1, ['1:0']);
});

// ---------- C4: unknown-trial allowance ----------
test('JV-C4: up to K = 2% of the runs UNKNOWN trials are empty cells costed at their bound; the K+1-th stops the table', async () => {
  assert.equal(c.goalCampaignUnknownTrialMax(360), 7);
  const { plan, cwd, store, live, unknownTrials } = await setup(50, { v2: false });
  assert.deepEqual(unknownTrials, { schema: 'goal-campaign-unknown-trials-v1', max: 1 });
  const big = await c.readGoalCampaignPlan(makePlan(360).path);
  assert.deepEqual(c.goalCampaignUnknownTrialRule(big), { schema: 'goal-campaign-unknown-trials-v1', max: 7 });
  assert.equal(c.goalCampaignInfraRestartRuleV2(big).perCampaign, 18);
  const text = c.formatGoalCampaignConsent(big, { ...baseTerms, unknownTrials: c.goalCampaignUnknownTrialRule(big) }, 400);
  assert.match(text, /Up to 7 trials that end UNKNOWN without a restart, at a cost Pi can bound, are recorded as empty cells; the next such trial after 7 stops the table/);
  assert.match(text, /per model/); assert.match(text, /MNAR/);
  assert.throws(() => c.goalCampaignBinding(plan, { ...baseTerms, unknownTrials: { schema: 'goal-campaign-unknown-trials-v1', max: 2 } }), /unknown-trial rule differs/);
  const BOUNDED = { status: 'unknown', requests: null, settledCostMicros: 49_000_000 };
  const started = [];
  const p = port(store, plan, live, (i) => (i === 1 || i === 3 ? BOUNDED : OK), started);
  const end = await c.runGoalCampaign(store, p, Date.now, () => {});
  assert.deepEqual(end, { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(started, ['1:0', '2:0', '3:0']);
  const ledger = await store.readLedger();
  assert.deepEqual(ledger.runs.slice(0, 3).map(r => r.status), ['unknown-trial', 'achieved', 'unknown']);
  assert.equal(ledger.settledCostMicros, 49_000_000 + 100 + 49_000_000, 'unknown cells count toward the stop line at their bound');
  const j = journal(cwd, plan);
  assert.deepEqual(j.entries.filter(e => e.status === 'unknown-trial').map(e => [e.index, e.settledCostMicros]), [[1, 49_000_000]]);
  // an UNKNOWN whose cost is not bounded never becomes a cell
  const s2 = await setup(50, { v2: false }); const st2 = [];
  const p2 = port(s2.store, s2.plan, s2.live, (i) => (i === 1 ? { status: 'unknown', requests: null, settledCostMicros: null } : OK), st2);
  assert.deepEqual(await c.runGoalCampaign(s2.store, p2, Date.now, () => {}), { kind: 'stopped', reason: 'unknown' });
  assert.deepEqual(st2, ['1:0']);
  // no allowance (older consent): the first UNKNOWN stops as before
  const s0 = await setup(50, { v2: false, trials: false }); const st0 = [];
  const p0 = port(s0.store, s0.plan, s0.live, (i) => (i === 1 ? BOUNDED : OK), st0);
  assert.deepEqual(await c.runGoalCampaign(s0.store, p0, Date.now, () => {}), { kind: 'stopped', reason: 'unknown' });
});

test('JV-C1: a driver\'s own {kind:"unknown"} is reported as such (not the secondary "Goal unknown/missing key")', async () => {
  const { createGoalExecutionSession, goalExecutionRequestFingerprint } = await import(U + 'goal-execution-session.js');
  const hash = ch => ch.repeat(64), records = new Map();
  const session = createGoalExecutionSession({ ownerId: 'host', owner: {}, epoch: 1, stopped: new AbortController().signal,
    profiles: [{ id: 'offline', kind: 'offline', profileHash: hash('b') }], assertLive() {}, assertOfflineAuthority() {},
    captureSnapshot: async () => ({ candidateHash: hash('a'), profileHash: hash('b'), snapshotHash: hash('c') }),
    assertSnapshotCurrent: async () => {}, driver: async () => ({ kind: 'unknown' }),
    createExclusive: async record => { records.set(record.request.operationId, record); return 'created'; },
    update: async record => { records.set(record.request.operationId, record); } });
  const submission = { operationId: 'offline-generation-0', profileId: 'offline', expectedCandidateHash: hash('a') };
  const request = { ...submission, requestFingerprint: goalExecutionRequestFingerprint(submission) };
  const key = { operationId: request.operationId, requestFingerprint: request.requestFingerprint };
  const origin = {};
  await session.request(request, origin); session.acknowledgeSubmission(origin, key);
  const status = await session.advance(key);
  assert.equal(status.phase, 'unknown'); assert.equal(status.reason, 'advance-unknown', 'classification unchanged');
  assert.match(status.error, /driver reported UNKNOWN/);
  assert.doesNotMatch(status.error, /missing key/);
  await session.stop();
});

test('LA-B: a paid stream that ends with an error event keeps the error class/name/status/message (<=300, redacted) + elapsed ms in C1 evidence', async (t) => {
  const s = wsetup(t, 'overloaded');
  const out = await s.w.frame(ctx('x'));
  assert.equal(out.status, 'UNKNOWN'); assert.equal(out.record.reason, 'PROVIDER_ERROR_EVENT');
  const e = out.record.transport.terminalError;
  assert.equal(e.errorClass, 'overloaded_error'); assert.equal(e.status, null);
  assert.equal(typeof e.message, 'string'); assert.ok(e.message.length <= 300);
  assert.match(e.message, /overloaded_error/); assert.doesNotMatch(e.message, /SECRETSECRET|abcdefghijklmnop/);
  assert.doesNotMatch(JSON.stringify(out.record), /héllo|frame 1|SECRETSECRET/, 'no content, no secret');
  assert.ok(Number.isSafeInteger(out.record.transport.elapsedMs));
  // the C1 evidence carries the receipt (wire) with the error detail; persisted as is
  const frames = { kind: 'unknown', stop: { code: 'frame-1-unknown', frame: 1, cause: 'WIRE_PROVIDER_ERROR_EVENT' }, progress: { attempted: 1, known: 0, unknown: 1 },
    records: [{ index: 1, role: 'a', requestId: 'r-f1', disposition: 'unknown', finalBytes: 11, receipt: out.record, outcome: { kind: 'none', stopReason: null, usage: {} } }] };
  const ev = native.goalPaidUnknownEvidenceOf('paid-op', 1, frames, 'WIRE_PROVIDER_ERROR_EVENT');
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'la-b-')));
  const path = await engine.persistWorkflowGoalPaidUnknownEvidence({ cwd, task: { files: { result: '.pi/workflows/wf-la/tasks/task-2/result.json' } }, evidence: ev, stopSignal: new AbortController().signal });
  const stored = JSON.parse(readFileSync(join(cwd, path), 'utf8'));
  assert.equal(stored.frames[0].wire.transport.terminalError.errorClass, 'overloaded_error');
  assert.ok(Number.isSafeInteger(stored.frames[0].wire.transport.elapsedMs));
  // a throw of the stream iteration (socket terminated) keeps its name and class
  const s2 = wsetup(t, 'iter-throw');
  const out2 = await s2.w.frame(ctx('x'));
  assert.equal(out2.record.reason, 'STREAM_ITERATION_THREW');
  assert.deepEqual(out2.record.transport.terminalError, { errorClass: 'und_err_socket', name: 'TypeError', status: null, message: 'terminated' });
  // pure classifier: HTTP status, fetch failed, long text truncated
  assert.deepEqual(wire.goalExtensionWireErrorOf(Object.assign(new Error('fetch failed'), { status: 529 })), { errorClass: 'fetch_failed', name: 'Error', status: 529, message: 'fetch failed' });
  assert.equal(wire.goalExtensionWireErrorOf(new Error('word '.repeat(200))).message.length, 300);
});
