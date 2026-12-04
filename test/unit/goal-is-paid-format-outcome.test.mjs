// IS: pre-registered sealed FORMAT outcome for scientific shards. A known (settled) frame that stopped at maxTokens
// (stopReason "length") or returned no text (thinking-only) seals THAT trial as a format failure: its remaining frames
// are never sent (no paid request, no handoff of truncated text), and the loop continues with the next trial. The run is
// not halted (only UNKNOWN / infrastructure / pin drift stop a shard). Smoke plans keep the HI behaviour unchanged.
// The shard table digest binds per-profile maxTokens and the format rule. No model, network or credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { compileScienceShardTableV1, scienceShardBinding, verifyScienceShardTable } from '../../.tmp/unit/goal-execution-science-shard-table.js';

const text = await readFile(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nodes = ast.statements.filter(n => ['fail', 'runWorkflowGoalPaidFrames'].includes(n.name?.text));
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const run = new Function('createHash', `${js}\nreturn runWorkflowGoalPaidFrames;`)(createHash);

const src = { path: 'w/a.txt', sha256: createHash('sha256').update('abc\n').digest('hex'), bytes: Buffer.from('abc\n') };
const profiles = [{ id: 'opus-low', provider: 'anthropic', model: 'claude-opus-5-5', effort: 'low' }];
const tableInput = { tableId: 'is-t', profiles, taskIds: ['t'], structures: ['CP', 'S0', 'FR'], repetitions: 1, seed: 5,
  perRunRequestCeiling: 80, orchestrationReserve: 16 };
const table = compileScienceShardTableV1(tableInput);
assert.equal(table.ok, true, JSON.stringify(table));
const plan = compileScienceRequestPlanV1({ approvalId: table.shards[0].approvalId, mode: 'scientific', seed: table.shards[0].seed,
  maxPromptBytes: 1 << 20, maxHandoffBytesPerEdge: 4096,
  budget: { requestLimit: 80, generationLimit: 3, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 16, plannedGenerations: 1 },
  profiles, sources: [src], tasks: [{ id: 't', kind: 'code-packet', packetPath: src.path }], structures: ['CP', 'S0', 'FR'], repetitions: 1,
  shard: scienceShardBinding(table, 1) });
assert.equal(plan.ok, true, JSON.stringify(plan).slice(0, 300));
const usage = { input: 4, output: 2048, cacheRead: 0, cacheWrite: 9 };
const reply = (stopReason, content) => ({ result: { disposition: 'known', sdk: { message: { stopReason, usage, content } } }, receipt: null });
const base = execute => ({ plan, maximumRequests: plan.frames.length, bindingId: 'opus-low', deadline: 1e12, execute, mayStart() {}, progress() {} });
const firstOf = trialPrefix => plan.frames.find(f => f.trialId.includes(trialPrefix));

test('IS-1 scientific: stopReason length seals that trial as format failure, skips its remaining frames, other trials run', async () => {
  const cp = firstOf('/CP#'); const sent = [];
  const out = await run(base(async r => { const f = plan.frames.find(x => r.id.endsWith(`-f${x.index}`)); sent.push(f.index);
    return f.index === cp.index ? reply('length', [{ type: 'text', text: 'truncated' }]) : reply('stop', [{ type: 'text', text: 'ok' }]); }));
  const cpFrames = plan.frames.filter(f => f.trialId === cp.trialId).map(f => f.index);
  assert.equal(cpFrames.length, 2);
  assert.deepEqual(sent, plan.frames.map(f => f.index).filter(i => i !== cpFrames[1]), 'challenger of the length trial is never sent');
  assert.equal(out.kind, 'known');
  assert.deepEqual(out.stop, { code: null, frame: null, cause: null });
  assert.deepEqual(out.progress, { planned: plan.frames.length, attempted: plan.frames.length - 1, known: plan.frames.length - 1, unknown: 0,
    stopped: null, formatFailures: 1, skipped: 1 });
  assert.deepEqual(out.formatOutcomes, [{ trialId: cp.trialId, frame: cp.index, cause: 'length', skippedFrames: [cpFrames[1]] }]);
  assert.equal(out.records.find(r => r.index === cp.index).outcome.stopReason, 'length');
});

test('IS-2 scientific: known-no-text (thinking only) is a sealed format outcome, not a shard halt', async () => {
  const s0 = firstOf('/S0#'), fr = firstOf('/FR#');
  const out = await run(base(async r => { const i = Number(r.id.split('-f').at(-1));
    return i === s0.index || i === fr.index ? reply('length', [{ type: 'thinking', thinking: 'SECRET' }]) : reply('stop', [{ type: 'text', text: 'ok' }]); }));
  assert.equal(out.kind, 'known');
  assert.equal(out.stop.code, null);
  const frSkipped = plan.frames.filter(f => f.trialId === fr.trialId && f.index !== fr.index).map(f => f.index);
  assert.equal(frSkipped.length, 3);
  assert.deepEqual(out.formatOutcomes.map(o => [o.trialId, o.cause, o.skippedFrames]).sort(),
    [[s0.trialId, 'known-no-text', []], [fr.trialId, 'known-no-text', frSkipped]].sort());
  assert.equal(out.progress.skipped, 3); assert.equal(out.progress.formatFailures, 2);
  assert.doesNotMatch(JSON.stringify(out), /SECRET/);
});

test('IS-3 scientific: UNKNOWN still stops the shard (no retry); format outcomes so far are kept', async () => {
  const cp = firstOf('/CP#'); let n = 0;
  const out = await run(base(async r => { const i = Number(r.id.split('-f').at(-1)); n++;
    if (i === cp.index) return reply('length', [{ type: 'text', text: 'x' }]);
    return n >= 3 ? { result: { disposition: 'unknown', sdk: null }, receipt: null } : reply('stop', [{ type: 'text', text: 'ok' }]); }));
  assert.equal(out.kind, 'unknown');
  assert.match(out.stop.code, /^frame-\d+-unknown$/);
  assert.equal(out.progress.unknown, 1);
});

test('IS-4 smoke plans keep HI behaviour (length passes text on; known-no-text stops; progress shape unchanged)', async () => {
  const smoke = compileScienceRequestPlanV1({ approvalId: 'smoke:is', mode: 'smoke', seed: 1, maxPromptBytes: 1 << 20,
    budget: { requestLimit: 80, generationLimit: 10, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 },
    profiles, sources: [src], tasks: [{ id: 't', kind: 'code-packet', packetPath: src.path }], structures: ['CP'], repetitions: 1 });
  const b = execute => ({ ...base(execute), plan: smoke, maximumRequests: 2 });
  const a = await run(b(async () => reply('length', [{ type: 'text', text: 'x' }])));
  assert.deepEqual(a.progress, { planned: 2, attempted: 2, known: 2, unknown: 0, stopped: null });
  assert.equal(a.formatOutcomes, undefined);
  const c = await run(b(async () => reply('length', [{ type: 'thinking', thinking: 't' }])));
  assert.equal(c.stop.code, 'frame-0-known-no-text');
});

test('IS-5 summary publishes formatOutcomes for scientific shards', () => {
  assert.match(text, /formatOutcomes: frames\.formatOutcomes/);
});

test('IS-6 shard table binds per-profile maxTokens + format rule into the digest (no clamp; invalid refused)', () => {
  const withTokens = compileScienceShardTableV1({ ...tableInput, outputTokensByProfile: { 'opus-low': 65536 }, formatOutcomeRule: 'trial-format-failure-v1' });
  assert.equal(withTokens.ok, true, JSON.stringify(withTokens));
  assert.notEqual(withTokens.tableSha256, table.tableSha256);
  assert.deepEqual(withTokens.outputTokensByProfile, { 'opus-low': 65536 });
  assert.equal(withTokens.formatOutcomeRule, 'trial-format-failure-v1');
  assert.ok(verifyScienceShardTable(withTokens));
  assert.equal(compileScienceShardTableV1({ ...tableInput, outputTokensByProfile: { 'opus-low': 65537 }, formatOutcomeRule: 'trial-format-failure-v1' }).tableSha256 === withTokens.tableSha256, false);
  for (const bad of [{ 'opus-low': 0 }, { 'opus-low': 131073 }, { 'opus-low': 1.5 }, {}, { 'opus-low': 10, other: 10 }])
    assert.equal(compileScienceShardTableV1({ ...tableInput, outputTokensByProfile: bad, formatOutcomeRule: 'trial-format-failure-v1' }).code, 'output-tokens', JSON.stringify(bad));
  assert.equal(compileScienceShardTableV1({ ...tableInput, outputTokensByProfile: { 'opus-low': 10 }, formatOutcomeRule: 'halt' }).code, 'format-rule');
  // legacy (no new fields) digest unchanged
  assert.equal(compileScienceShardTableV1(tableInput).tableSha256, table.tableSha256);
});
