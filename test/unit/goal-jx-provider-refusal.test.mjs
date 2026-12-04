// JX (parallel-jw root cause: Sonnet FR merger frame ended stop_reason=refusal, category=reasoning_extraction; a4 run5/run14).
// R1: the pinned extension's exact refusal label on an error terminal with usage is a DEFINITE provider outcome: the wire
//     settles it "completed" with stopReason "refusal", its usage, and NO content (never an answer or a handoff). Any other
//     error wording, missing usage, extra text or abort stays UNKNOWN.
// R2: a plan that seals 'trial-provider-refusal-v1' records it as the trial outcome 'provider-refusal' (known, costed from
//     usage, remaining frames of that trial unsent, the loop goes on); without the sealed rule it stays UNKNOWN (old tables).
// R3: the shard table seals the rule (and the a5 neutral handoff framing) in its digest; aggregation counts 'provider-refusal'.
// R4: the request plan's neutral-v2 framing labels prior answers "Answer from <role>:" (no "verbatim"); v1 unchanged.
// R5: the consent shows the rule when the table seals it.
// Evidence shape = parallel-jw run1 frame 3 (events 287, responseEvents 285, responseBytes 3688, terminal error,
// usage in 4 / out 3484 / cacheWrite 142425), no content. JX_UNIT_DIR / JX_SRC_DIR may point at an older build (failing-first).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
const U = process.env.JX_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
const SRC = process.env.JX_SRC_DIR || new URL('../../src/', import.meta.url).pathname;
process.env.PI_CODING_AGENT_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'jx-agent-')));
globalThis.fetch = async () => { throw new Error('JX test: network refused'); };
const host = await import(U + 'goal-execution-sdk-host.js');
const wire = await import(U + 'goal-execution-extension-wire.js');
const c = await import(U + 'goal-campaign.js');
const { compileScienceRequestPlanV1 } = await import(U + 'goal-execution-science-request-plan.js');
const { compileScienceShardTableV1, scienceShardBinding, aggregateScienceShardTableV1 } = await import(U + 'goal-execution-science-shard-table.js');
const { resetGoalProviderRegistrationAttributionForTests: hnReset } = await import(U + 'goal-provider-extension.js');
const { hqBoundRegistration } = await import('./goal-hq-bound-registration.mjs');

const LABEL = 'Claude refused this request (stop_reason: refusal, category: reasoning_extraction).';
let hnEntry;
function withDir(t) {
  hnReset();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jx-wire-'))), prior = process.env.PI_CODING_AGENT_DIR;
  const pkg = join(dir, 'npm', 'node_modules', '@cortexkit', 'pi-anthropic-auth');
  hnEntry = join(pkg, 'dist', 'index.js');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@cortexkit/pi-anthropic-auth', version: '2.6.0', pi: { extensions: ['dist/index.js'] } }));
  writeFileSync(hnEntry, 'export default function () {}\n');
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { hnReset(); if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(dir, { recursive: true, force: true }); });
}
class Runtime { constructor(map) { this.map = map; } getRegisteredNativeProvider(id) { return this.map.get(id); } }
class Registry { constructor(map) { this.runtime = new Runtime(map); } getRegisteredProviderIds() { return [...this.runtime.map.keys()]; } getProvider(id) { return this.runtime.map.get(id); } }
const API = 'cortexkit-anthropic-messages';
const model = () => ({ id: 'claude-sonnet-5-5', name: 'Sonnet', api: API, provider: 'anthropic', baseUrl: 'https://api.anthropic.com',
  reasoning: true, input: ['text'], cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }, contextWindow: 200000, maxTokens: 128000 });
const jwUsage = () => ({ input: 4, output: 3484, cacheRead: 0, cacheWrite: 142425, totalTokens: 145913, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
function eventStream(events, final) { return { async *[Symbol.asyncIterator]() { for (const e of events) yield e; }, result: async () => final }; }
// jw frame-3 shape: start + 285 response events (3688 delta bytes) + one error terminal; the error message carries usage.
function refusalStream(m, over = {}) {
  const partial = { role: 'assistant', content: [{ type: 'thinking', thinking: 'SECRET-THINKING', thinkingSignature: '' }], api: API, provider: 'anthropic', model: m.id,
    usage: jwUsage(), stopReason: 'error', errorMessage: LABEL, timestamp: 1, ...over };
  const deltas = Array.from({ length: 285 }, (_, i) => ({ type: 'thinking_delta', contentIndex: 0, delta: i < 268 ? 'x'.repeat(13) : 'x'.repeat(12), partial }));
  return eventStream([{ type: 'start', partial }, ...deltas, { type: 'error', reason: 'error', error: partial }], partial);
}
function wsetup(t, make) {
  withDir(t);
  const provider = { id: 'anthropic', name: 'Fake CortexKit', auth: { apiKey: { name: 'x' } }, getModels: () => [model()], streamSimple: (m) => make(m) };
  provider.stream = provider.streamSimple;
  const map = new Map([['anthropic', hqBoundRegistration(provider, hnEntry, hnEntry).provider]]), registry = new Registry(map);
  const raw = model();
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw, 'anthropic', raw.id);
  const dto = wire.validateGoalExtensionModelDto(raw, { id: 'b', provider: 'anthropic', model: raw.id, effort: 'medium', maxTokens: 128000 }, provider);
  return wire.openGoalExtensionPaidWire({ registry, raw, captured, dto, ceiling: 5 });
}
const ctx = { systemPrompt: 's', messages: [{ role: 'user', content: 'x', timestamp: 1 }] };

test('JX-R1a wire: exact refusal label + usage on the error terminal settles completed/refusal, usage kept, no content', async (t) => {
  const w = wsetup(t, m => refusalStream(m));
  const out = await w.frame(ctx);
  assert.equal(out.status, 'completed');
  assert.equal(out.record.stopReason, 'refusal');
  assert.equal(out.record.refusalCategory, 'reasoning_extraction');
  assert.deepEqual({ ...out.record.usage }, { input: 4, output: 3484, cacheRead: 0, cacheWrite: 142425, tokens: 145913 });
  assert.equal(out.message.stopReason, 'refusal');
  assert.deepEqual(out.message.content, []);
  assert.equal('errorMessage' in out.message, false);
  assert.doesNotMatch(JSON.stringify(out), /SECRET-THINKING/);
});

test('JX-R1b wire: anything less certain stays UNKNOWN (other wording, extra text, no usage, no category ok)', async (t) => {
  for (const [over, want] of [
    [{ errorMessage: 'Claude ended this request with an unsupported stop reason (stop_reason: weird).' }, 'UNKNOWN'],
    [{ errorMessage: LABEL + ' extra' }, 'UNKNOWN'],
    [{ errorMessage: 'Anthropic request failed: HTTP 500 ' + LABEL }, 'UNKNOWN'],
    [{ usage: undefined }, 'UNKNOWN'],
    [{ stopReason: 'aborted' }, 'UNKNOWN'],
    [{ errorMessage: 'Claude refused this request (stop_reason: refusal).' }, 'completed'],
  ]) {
    const w = wsetup(t, m => refusalStream(m, over));
    const out = await w.frame(ctx);
    assert.equal(out.status, want, JSON.stringify(over));
    if (want === 'UNKNOWN') assert.equal(out.record.reason, 'PROVIDER_ERROR_EVENT');
  }
});

// Frame loop extracted from the source (as IS tests do), driven by a fake execute.
const ftext = readFileSync(join(SRC, 'goal-execution-native-factory.ts'), 'utf8');
const ast = ts.createSourceFile('x.ts', ftext, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nodes = ast.statements.filter(n => ['fail', 'runWorkflowGoalPaidFrames'].includes(n.name?.text));
const run = new Function('createHash', `${ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText}\nreturn runWorkflowGoalPaidFrames;`)(createHash);
const src = { path: 'w/a.txt', sha256: createHash('sha256').update('abc\n').digest('hex'), bytes: Buffer.from('abc\n') };
const profiles = [{ id: 'sonnet-medium', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'medium' }];
const tableInput = { tableId: 'jx-t', profiles, taskIds: ['t'], structures: ['FR', 'CP'], repetitions: 1, seed: 7, perRunRequestCeiling: 80,
  orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-medium': 128000 }, formatOutcomeRule: 'trial-format-failure-v1' };
function planFor(table, extra = {}) {
  return compileScienceRequestPlanV1({ approvalId: table.shards[0].approvalId, mode: 'scientific', seed: table.shards[0].seed,
    maxPromptBytes: 1 << 20, maxHandoffBytesPerEdge: 49152,
    budget: { requestLimit: 80, generationLimit: 3, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 16, plannedGenerations: 1 },
    profiles, sources: [src], tasks: [{ id: 't', kind: 'code-packet', packetPath: src.path }], structures: ['FR', 'CP'], repetitions: 1,
    shard: scienceShardBinding(table, 1), ...extra });
}
const reply = (stopReason, content, usage = { input: 4, output: 3484, cacheRead: 0, cacheWrite: 142425 }) =>
  ({ result: { disposition: 'known', sdk: { message: { stopReason, usage, content } } }, receipt: { status: 'completed', stopReason } });
const loop = (plan, refuseAt) => run({ plan, maximumRequests: plan.frames.length, bindingId: 'sonnet-medium', deadline: 1e12, mayStart() {}, progress() {},
  execute: async r => { const i = Number(r.id.split('-f').at(-1)); return i === refuseAt ? reply('refusal', []) : reply('stop', [{ type: 'text', text: `answer ${i}` }]); } });

test('JX-R2a sealed rule: FR merger refusal = trial outcome provider-refusal (known, costed), the next trial still runs', async () => {
  const table = compileScienceShardTableV1({ ...tableInput, refusalOutcomeRule: 'trial-provider-refusal-v1' });
  assert.equal(table.ok, true, JSON.stringify(table));
  const plan = planFor(table, { refusalOutcomeRule: 'trial-provider-refusal-v1' });
  assert.equal(plan.ok, true, JSON.stringify(plan).slice(0, 300));
  assert.equal(plan.refusalOutcomeRule, 'trial-provider-refusal-v1');
  const fr = plan.frames.filter(f => f.structure === 'FR'), planner = fr[0];
  const out = await loop(plan, planner.index);
  assert.equal(out.kind, 'known');
  assert.deepEqual(out.stop, { code: null, frame: null, cause: null });
  assert.equal(out.progress.unknown, 0);
  assert.equal(out.progress.providerRefusals, 1);
  assert.equal(out.progress.formatFailures, 0);
  assert.deepEqual(out.formatOutcomes, [{ trialId: planner.trialId, frame: planner.index, cause: 'provider-refusal', skippedFrames: fr.slice(1).map(f => f.index) }]);
  const rec = out.records.find(r => r.index === planner.index);
  assert.equal(rec.disposition, 'known');
  assert.equal(rec.outcome.stopReason, 'refusal');
  assert.deepEqual({ ...rec.outcome.usage }, { input: 4, output: 3484, cacheRead: 0, cacheWrite: 142425 });
  assert.equal(rec.outcome.textBytes, null);
  assert.equal(out.records.filter(r => plan.frames[r.index].structure === 'CP').length, 2, 'the CP trial still runs');
  const merger = fr[3], mergerOut = await loop(plan, merger.index);
  assert.equal(mergerOut.kind, 'known');
  assert.deepEqual(mergerOut.formatOutcomes.map(o => [o.frame, o.cause, o.skippedFrames]), [[merger.index, 'provider-refusal', []]]);
});

test('JX-R2b without the sealed rule (old tables/plans) a refusal stays UNKNOWN and stops (cause WIRE_PROVIDER_REFUSAL)', async () => {
  const table = compileScienceShardTableV1(tableInput);
  const plan = planFor(table);
  const merger = plan.frames.filter(f => f.structure === 'FR')[3];
  const out = await loop(plan, merger.index);
  assert.equal(out.kind, 'unknown');
  assert.equal(out.stop.code, `frame-${merger.index}-unknown`);
  assert.equal(out.stop.cause, 'WIRE_PROVIDER_REFUSAL');
});

test('JX-R3 table seals the refusal rule + neutral framing in its digest; aggregation counts provider-refusal', () => {
  const base = compileScienceShardTableV1(tableInput);
  const sealed = compileScienceShardTableV1({ ...tableInput, refusalOutcomeRule: 'trial-provider-refusal-v1', handoffFraming: 'neutral-v2' });
  assert.equal(sealed.ok, true);
  assert.equal(sealed.refusalOutcomeRule, 'trial-provider-refusal-v1');
  assert.equal(sealed.handoffFraming, 'neutral-v2');
  assert.notEqual(sealed.tableSha256, base.tableSha256);
  assert.equal(compileScienceShardTableV1({ ...tableInput, refusalOutcomeRule: 'halt' }).code, 'refusal-rule');
  const { formatOutcomeRule: _f, outputTokensByProfile: _o, ...noFormat } = tableInput;
  assert.equal(compileScienceShardTableV1({ ...noFormat, refusalOutcomeRule: 'trial-provider-refusal-v1' }).code, 'refusal-rule');
  const results = t => t.shards.map(s => ({ shard: scienceShardBinding(t, s.index), profileId: s.profileId, planSha256: 'x',
    trials: s.trials.map(id => ({ trialId: id, disposition: id.includes('/FR#') ? 'provider-refusal' : 'scored' })) }));
  const agg = aggregateScienceShardTableV1(sealed, results(sealed));
  assert.equal(agg.counts['provider-refusal'], 1);
  assert.equal(agg.scientificClaimAllowed, true);
  const old = aggregateScienceShardTableV1(base, results(base));
  assert.equal(old.counts.unknown, 1);
  assert.equal(old.scientificClaimAllowed, false);
});

test('JX-R4 neutral-v2 handoff label carries no "verbatim"; v1 prompts are byte-identical to before', () => {
  const table = compileScienceShardTableV1(tableInput);
  const v1 = planFor(table), v2 = planFor(table, { handoffFraming: 'neutral-v2' });
  const merger1 = v1.frames.find(f => f.role === 'merger'), merger2 = v2.frames.find(f => f.role === 'merger');
  assert.match(merger1.prompt.text, /\n\nHandoff from worker-a \(verbatim\):\n\{\{HANDOFF:worker-a\}\}\n\nHandoff from worker-b \(verbatim\):\n\{\{HANDOFF:worker-b\}\}$/);
  assert.equal(merger1.prompt.framingId, 'pwf-actor-task-packet-v1');
  assert.match(merger2.prompt.text, /\n\nAnswer from worker-a:\n\{\{HANDOFF:worker-a\}\}\n\nAnswer from worker-b:\n\{\{HANDOFF:worker-b\}\}$/);
  assert.doesNotMatch(merger2.prompt.text, /verbatim|reasoning|chain of thought/i);
  assert.equal(merger2.prompt.framingId, 'pwf-actor-task-packet-v2');
  assert.notEqual(v1.planSha256, v2.planSha256);
  assert.equal(compileScienceRequestPlanV1({ approvalId: 'smoke:jx', mode: 'smoke', seed: 1, maxPromptBytes: 1 << 20,
    budget: { requestLimit: 80, generationLimit: 3, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 },
    profiles, sources: [src], tasks: [{ id: 't', kind: 'code-packet', packetPath: src.path }], structures: ['CP'], repetitions: 1,
    refusalOutcomeRule: 'trial-provider-refusal-v1' }).code, 'refusal-rule');
});

test('JX-R5 consent shows the refusal rule only when the table seals it', () => {
  const plan = { planPath: '/p', tableId: 'jx-t', tableSha256: 'a'.repeat(64), shardListSha256: 'b'.repeat(64), runs: 2, perRunCeiling: 80,
    paidRequests: 8, models: ['claude-sonnet-5-5'], efforts: ['medium'], tasks: ['t'], structures: ['FR'], repetitions: 1, shards: [], cost: null, roleModels: [] };
  const terms = { stopLineMicros: 15_000_000, perRunCeiling: 80, pin: 'pin', launchFactsSha256: 'c'.repeat(64) };
  const without = c.formatGoalCampaignConsent(plan, terms, 200);
  const withRule = c.formatGoalCampaignConsent({ ...plan, refusalOutcomeRule: 'trial-provider-refusal-v1' }, terms, 200).replace(/\s+/g, ' ');
  assert.doesNotMatch(without, /provider refusal/);
  assert.match(withRule, /A request the provider definitely refuses \(stop reason "refusal"\) counts as a provider refusal for that trial: a known outcome, not unknown\./);
  assert.match(withRule, /charged at its reported usage, the rest of that trial is not sent, and the campaign goes on/);
  assert.match(withRule, /Anything less certain stays unknown\./);
});

test('JX-R6 definition request plan carries the sealed framing + refusal rule into the runtime seal (else refused)', async () => {
  const { parseGoalExecutionAuthority } = await import(U + 'goal-execution-policy.js');
  const rtext = readFileSync(join(SRC, 'goal-workflow-runtime.ts'), 'utf8');
  const rast = ts.createSourceFile('r.ts', rtext, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const rnode = rast.statements.filter(n => n.name?.text === 'sealWorkflowGoalRequestPlan');
  const seal = new Function('compileScienceRequestPlanV1', `${ts.transpileModule(rnode.map(n => n.getText(rast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText}\nreturn sealWorkflowGoalRequestPlan;`)(compileScienceRequestPlanV1);
  const table = compileScienceShardTableV1({ ...tableInput, refusalOutcomeRule: 'trial-provider-refusal-v1', handoffFraming: 'neutral-v2' });
  const declaration = { mode: 'scientific', approvalId: table.shards[0].approvalId, seed: table.shards[0].seed, maxPromptBytes: 1 << 20, maxHandoffBytesPerEdge: 49152,
    repetitions: 1, structures: ['FR', 'CP'], profiles, tasks: [{ id: 't', kind: 'code-packet', packetPath: src.path }], sources: [{ path: src.path, sha256: src.sha256 }],
    goalHeadroomRequests: 16, generationLimit: 3, plannedGenerations: 1, shard: scienceShardBinding(table, 1),
    handoffFraming: 'neutral-v2', refusalOutcomeRule: 'trial-provider-refusal-v1' };
  const execution = { profile: 'campaign-python-v1', imageId: `sha256:${'1'.repeat(64)}`, planPath: 'work/PLAN.json', runnerPath: 'work/run.py',
    offlineTestPath: 'work/test.py', paidApproval: 'required', limits: { jobs: 1, jobTimeoutMs: 60000, memoryMiB: 256, pids: 32, scratchMiB: 16,
      inputBytes: 1 << 20, outputBytes: 1 << 20, campaignRequests: 80, outputTokensPerRequest: 256, campaignConcurrency: 1, trials: 1 } };
  const ALLOWED = ['work/PLAN.json', 'work/run.py', 'work/test.py', src.path];
  const parsed = parseGoalExecutionAuthority({ ...execution, requestPlan: declaration }, ALLOWED).requestPlan;
  assert.equal(parsed.handoffFraming, 'neutral-v2');
  assert.equal(parsed.refusalOutcomeRule, 'trial-provider-refusal-v1');
  assert.throws(() => parseGoalExecutionAuthority({ ...execution, requestPlan: { ...declaration, handoffFraming: 'other' } }, ALLOWED), /handoffFraming/);
  assert.throws(() => parseGoalExecutionAuthority({ ...execution, requestPlan: { ...declaration, refusalOutcomeRule: 'halt' } }, ALLOWED), /refusalOutcomeRule/);
  const plan = seal(parsed, [{ path: src.path, bytes: src.bytes }], { cap: 80, used: 0, generationsUsed: 0 });
  assert.equal(plan.ok, true, JSON.stringify(plan).slice(0, 200));
  assert.equal(plan.refusalOutcomeRule, 'trial-provider-refusal-v1');
  assert.match(plan.frames.find(f => f.role === 'merger').prompt.text, /\n\nAnswer from worker-a:\n/);
  const { handoffFraming: _h, refusalOutcomeRule: _r, ...old } = declaration;
  const oldPlan = seal(parseGoalExecutionAuthority({ ...execution, requestPlan: old }, ALLOWED).requestPlan, [{ path: src.path, bytes: src.bytes }], { cap: 80, used: 0, generationsUsed: 0 });
  assert.equal(oldPlan.refusalOutcomeRule, undefined);
  assert.match(oldPlan.frames.find(f => f.role === 'merger').prompt.text, /Handoff from worker-a \(verbatim\):/);
});
