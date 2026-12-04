// HI: per-frame outcome (kind, stopReason, usage, text bytes/hash) and the exact loop stop code are
// recorded in the paid frame result, the paid summary and a durable host-published $paid receipt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';

const text = await readFile(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
const engine = await readFile(new URL('../../src/engine.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nodes = ast.statements.filter(n => ['fail', 'runWorkflowGoalPaidFrames'].includes(n.name?.text));
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const run = new Function('createHash', `${js}\nreturn runWorkflowGoalPaidFrames;`)(createHash);
const src = { path: 'w/a.txt', sha256: createHash('sha256').update('abc\n').digest('hex'), bytes: Buffer.from('abc\n') };
const plan = compileScienceRequestPlanV1({ approvalId: 'smoke:hi', mode: 'smoke', seed: 1, maxPromptBytes: 1 << 20,
  budget: { requestLimit: 80, generationLimit: 10, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 },
  profiles: [{ id: 'h', provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'low' }], sources: [src],
  tasks: [{ id: 't', kind: 'code-packet', packetPath: src.path }], structures: ['CP'], repetitions: 1 });
assert.equal(plan.ok, true, JSON.stringify(plan).slice(0, 300));
const usage = { input: 120, output: 256, cacheRead: 0, cacheWrite: 7, totalTokens: 383, cost: { total: 1 } };
const base = execute => ({ plan, maximumRequests: 2, bindingId: 'h', deadline: 1e12, execute, mayStart() {}, progress() {} });
const known = content => async () => ({ result: { disposition: 'known', sdk: { message: { stopReason: 'length', usage, content } } }, receipt: null });

test('HI-1 thinking-only known response: outcome records kind/stopReason/usage/no text; stop code known-no-text at frame 0', async () => {
  const out = await run(base(known([{ type: 'thinking', thinking: 'SECRET-THINK' }])));
  assert.equal(out.kind, 'partial');
  assert.deepEqual(out.records[0].outcome, { kind: plan.frames[0].prompt.kind, stopReason: 'length',
    usage: { input: 120, output: 256, cacheRead: 0, cacheWrite: 7 }, textBytes: null, textSha256: null });
  assert.deepEqual(out.stop, { code: 'frame-0-known-no-text', frame: 0, cause: null });
  assert.doesNotMatch(JSON.stringify(out.records.map(r => r.outcome)), /SECRET/);
});
test('HI-2 text response: textBytes/sha256 only (no text); all known -> stop code null', async () => {
  const out = await run(base(known([{ type: 'text', text: 'héllo' }])));
  assert.equal(out.kind, 'known');
  assert.equal(out.records[1].outcome.textBytes, 6);
  assert.equal(out.records[1].outcome.textSha256, createHash('sha256').update('héllo').digest('hex'));
  assert.equal(out.records[1].outcome.kind, plan.frames[1].prompt.kind);
  assert.doesNotMatch(JSON.stringify(out), /héllo/); // A9: a smoke plan never retains answer text
  assert.deepEqual(out.stop, { code: null, frame: null, cause: null });
});
test('HI-3 mayStart hold/ceiling before frame 1: stop code + bounded cause recorded', async () => {
  let n = 0;
  const out = await run({ ...base(known([{ type: 'text', text: 'x' }])), mayStart() { if (n++ === 1) throw Error('GOAL_HOST_WORK_START_HELD'); } });
  assert.deepEqual(out.stop, { code: 'pause-stop-retire', frame: 1, cause: 'GOAL_HOST_WORK_START_HELD' });
});
test('HI-4 unknown disposition: outcome still recorded (no usage invented)', async () => {
  const out = await run(base(async () => ({ result: { disposition: 'unknown', sdk: null }, receipt: null })));
  assert.deepEqual(out.records[0].outcome.usage, { input: null, output: null, cacheRead: null, cacheWrite: null });
  assert.equal(out.stop.code, 'frame-0-unknown');
  assert.equal(out.stop.cause, 'UNCLASSIFIED'); // HM-M2: bounded cause, no free text
});
test('HN HI-4b thrown frame error: UNKNOWN, cause is the closed-vocabulary code (never message text)', async () => {
  const out = await run(base(async () => { throw new Error('GOAL_PAID_LANE_PROVIDER_IDENTITY_CHANGED secret-sk-ant'); }));
  assert.equal(out.stop.code, 'frame-0-unknown');
  assert.equal(out.stop.cause, 'GOAL_PAID_LANE_PROVIDER_IDENTITY_CHANGED');
  assert.doesNotMatch(JSON.stringify(out), /secret/);
  const w = await run(base(async () => ({ result: { disposition: 'unknown', sdk: null }, receipt: { reason: 'PROVIDER_ERROR_EVENT' } })));
  assert.equal(w.stop.cause, 'WIRE_PROVIDER_ERROR_EVENT');
  const x = await run(base(async () => { throw new Error('secret sk-ant something'); }));
  assert.equal(x.stop.cause, 'UNCLASSIFIED');
});
test('HI-5 summary publishes outcome + stop; engine persists $paid sources durably (goal-paid receipt)', () => {
  assert.match(text, /finalBytes: r\.finalBytes, outcome: r\.outcome/);
  assert.match(text, /"paid-frames-partial", records, stop: frames\.stop/);
  assert.match(text, /reason: frames\.progress\.stopped, stop: frames\.stop/);
  assert.match(engine, /export async function persistWorkflowGoalPaidSources/);
  assert.match(engine, /if \(paidExecution\) await persistWorkflowGoalPaidSources\(/);
  assert.match(engine, /"goal-paid", `\$\{digest\}\.json`/);
});
test('HI-6 $paid source reads the direct controller result (summary not null) and the durable receipt redacts text', () => {
  assert.match(text, /const direct = result\?\.schema === "goal-paid-summary-v1"/);
  assert.match(text, /summary: direct \? result : result\?\.output \?\? null/);
  assert.match(engine, /k === "text" && typeof x === "string"/);
  assert.match(engine, /sources: redact\(paid\)/);
});
