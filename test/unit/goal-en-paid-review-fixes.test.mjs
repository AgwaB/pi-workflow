import { join } from 'node:path';
// EN: regression tests for review findings F4/F5/F6/F7 of the EK paid chain.
// SOURCE-DERIVED transpile of private nodes (no export/test hook); real compiler
// No network/model/credential/paid call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { requireInitialSdkFixture, initialSdkSkip, initialSdkTest } from './helpers/initial-sdk-lane.mjs';

function extract(file, names) {
  const text = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');
  const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const nodes = ast.statements.filter(n => names.includes(n.name?.text));
  assert.equal(nodes.length, names.length, file);
  return { text, js: ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText };
}
const factory = extract('goal-execution-native-factory.ts', ['fail', 'runWorkflowGoalPaidFrames']);
const run = new Function('createHash', `${factory.js}\nreturn runWorkflowGoalPaidFrames;`)(createHash);
const runtime = extract('goal-workflow-runtime.ts', ['sealWorkflowGoalRequestPlan']);
const seal = new Function('compileScienceRequestPlanV1', `${runtime.js}\nreturn sealWorkflowGoalRequestPlan;`)(compileScienceRequestPlanV1);
const PK = initialSdkSkip ? undefined : readFileSync(join(requireInitialSdkFixture('codePythonRuntime'), 'inputs/packet-B30.json'));
const pkSha = initialSdkSkip ? undefined : createHash('sha256').update(PK).digest('hex');
const sha = t => createHash('sha256').update(t, 'utf8').digest('hex');
const prompt = (text, placeholders) => ({ kind: placeholders ? 'handoff-template' : 'single', text, sha256: sha(text), bytes: Buffer.byteLength(text), ...(placeholders ? { placeholders } : {}) });
const plan = (frames, limits = { maxPromptBytes: 1 << 20 }) => ({ ok: true, label: 'smoke-non-scientific', scientific: false, includedInResultTable: false,
  planSha256: 'c'.repeat(64), totals: { requests: frames.length }, limits, frames: frames.map((f, index) => ({ index, ...f })) });
const known = text => ({ result: { disposition: 'known', sdk: { message: { content: text === undefined ? [] : [{ type: 'text', text }] } } }, receipt: {} });
const args = (p, execute, mayStart = () => {}) => ({ plan: p, maximumRequests: 80, bindingId: 'b', deadline: 1, execute, mayStart, progress() {} });
const factorySource = readFileSync(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
const driverText = factorySource.slice(factorySource.indexOf('async driver({ request, capture, grant, signal })'), factorySource.indexOf('void controllerOpening.catch'));

test('EN-F4 stop before any wire attempt is "stopped" (not UNKNOWN); known-without-text counts as known; refusals are labelled refused', async () => {
  const p = plan([{ role: 'a', prompt: prompt('A') }]);
  const paused = await run(args(p, async () => assert.fail('no frame'), () => { throw Error('paused'); }));
  assert.equal(paused.kind, 'stopped'); assert.equal(paused.progress.attempted, 0); assert.equal(paused.progress.unknown, 0);
  const empty = await run(args(p, async () => known(undefined)));
  assert.equal(empty.progress.known, 1); assert.equal(empty.progress.unknown, 0); assert.equal(empty.records[0].disposition, 'known');
  const lost = await run(args(p, async () => { throw Error('auth'); }));
  assert.equal(lost.kind, 'unknown'); assert.equal(lost.progress.unknown, 1);
  assert.equal((driverText.match(/status: "paid-plan-refused"/g) ?? []).length, (driverText.match(/disposition: "refused"/g) ?? []).length);
  assert.match(driverText, /frames\.kind === "stopped"/);
});

test('EN-F5 single-pass handoff fill, sent-prompt sha/bytes recorded, plan limits enforced at runtime', async () => {
  const sent = [];
  const p = plan([{ role: 'a', prompt: prompt('A') }, { role: 'b', prompt: prompt('B') },
    { role: 'c', prompt: prompt('[{{HANDOFF:a}}|{{HANDOFF:b}}]', ['{{HANDOFF:a}}', '{{HANDOFF:b}}']) }]);
  const outs = ['x{{HANDOFF:b}}y', 'Q', 'done'];
  const r = await run(args(p, async req => { sent.push(req.context.messages[0].content); return known(outs[sent.length - 1]); }));
  assert.equal(sent[2], '[x{{HANDOFF:b}}y|Q]'); // prior output is never re-substituted
  assert.equal(r.records[2].finalSha256, sha(sent[2])); assert.equal(r.records[2].finalBytes, Buffer.byteLength(sent[2]));
  const small = plan(p.frames.map(({ index, ...f }) => f), { maxPromptBytes: 10 });
  const calls = [];
  const s = await run(args(small, async req => { calls.push(req.id); return known(outs[calls.length - 1]); }));
  assert.equal(calls.length, 2); assert.equal(s.progress.attempted, 2); assert.equal(s.progress.stopped, 'prompt-too-large');
  const edge = plan(p.frames.map(({ index, ...f }) => f), { maxPromptBytes: 1 << 20, maxHandoffBytesPerEdge: 2 });
  const e = await run(args(edge, async () => known('long-output')));
  assert.equal(e.progress.attempted, 2); assert.equal(e.progress.stopped, 'handoff-too-large');
});

initialSdkTest('EN-F5 plan limits are sealed using the CT fixture', () => {
  const compiled = compileScienceRequestPlanV1({ approvalId: 'smoke:x', mode: 'smoke', seed: 1, maxPromptBytes: 1 << 20, maxHandoffBytesPerEdge: 64, repetitions: 1, structures: ['CP'],
    profiles: [{ id: 'p', provider: 'openai-codex', model: 'm', effort: 'low' }], tasks: [{ id: 't', kind: 'code-packet', packetPath: 'p.json' }],
    sources: [{ path: 'p.json', sha256: pkSha, bytes: PK }],
    budget: { requestLimit: 10, generationLimit: 10, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 } });
  if (compiled.ok) assert.deepEqual(compiled.limits, { maxPromptBytes: 1 << 20, maxHandoffBytesPerEdge: 64 });
  else assert.fail(`compile refused: ${compiled.code} ${compiled.detail}`);
});

initialSdkTest('EN-F7 sealing uses the actual settled generation count (not a constant 0)', () => {
  const declared = { approvalId: 'smoke:x', mode: 'smoke', seed: 1, maxPromptBytes: 1 << 20, repetitions: 1, structures: ['CP'],
    profiles: [{ id: 'p', provider: 'openai-codex', model: 'm', effort: 'low' }], tasks: [{ id: 't', kind: 'code-packet', packetPath: 'p.json' }],
    sources: [{ path: 'p.json', sha256: pkSha }], goalHeadroomRequests: 0, generationLimit: 3, plannedGenerations: 1 };
  const files = [{ path: 'p.json', bytes: PK }];
  assert.equal(seal(declared, files, { cap: 10, used: 0, generationsUsed: 1 }).ok, true);
  const over = seal(declared, files, { cap: 10, used: 0, generationsUsed: 3 });
  assert.equal(over.ok, false);
  assert.equal(seal(declared, files, { cap: 10, used: 0 }).ok, false); // unknown generations => refuse, never 0
  assert.doesNotMatch(runtime.text, /generationsUsed: budget \? 0 :/);
});
