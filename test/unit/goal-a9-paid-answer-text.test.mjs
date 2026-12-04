// A9: a scientific plan that SEALS answerTextRetention ('goal-paid-text-v1') keeps the raw text of every known paid frame in a
// durable answer store (goal-paid-text/) so a sealed post-hoc scorer can grade the trial. Older/smoke plans keep no model text on
// disk. Receipts/summary stay text-free; the settled path refuses an answer set that does not match the receipt records 1:1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { compileScienceShardTableV1, verifyScienceShardTable } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalExecutionAuthority } from '../../.tmp/unit/goal-execution-policy.js';
import { formatGoalCampaignConsent, goalCampaignLedgerIndexOfRun, readGoalCampaignPlan } from '../../.tmp/unit/goal-campaign.js';

const U = new URL('../../.tmp/unit/', import.meta.url).href;
const engine = await import(U + 'engine.js');
const answers = await import(U + 'goal-paid-answer-text.js');
const text = await readFile(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
const engineText = await readFile(new URL('../../src/engine.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nodes = ast.statements.filter(n => ['fail', 'runWorkflowGoalPaidFrames'].includes(n.name?.text));
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const run = new Function('createHash', `${js}\nreturn runWorkflowGoalPaidFrames;`)(createHash);
const sha = value => createHash('sha256').update(value, 'utf8').digest('hex');
const src = { path: 'w/a.txt', sha256: sha('abc\n'), bytes: Buffer.from('abc\n') };
const SHARD = { tableId: 'a9-t', tableSha256: 'a'.repeat(64), index: 1, count: 1, repetition: 1 };
const planOf = (mode, extra = {}) => compileScienceRequestPlanV1({ approvalId: `${mode === 'smoke' ? 'smoke:' : ''}a9`, mode, seed: 1, maxPromptBytes: 1 << 20,
  budget: { requestLimit: 80, generationLimit: 10, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 },
  profiles: [{ id: 'h', provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'low' }], sources: [src],
  tasks: [{ id: 't', kind: 'code-packet', packetPath: src.path }], structures: ['CP'], repetitions: 1,
  ...(mode === 'scientific' ? { shard: SHARD } : {}), ...extra });
const retained = planOf('scientific', { answerTextRetention: 'goal-paid-text-v1' }), plain = planOf('scientific'), smoke = planOf('smoke');
for (const plan of [retained, plain, smoke]) assert.equal(plan.ok, true, JSON.stringify(plan).slice(0, 300));
const usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 1 } };
const base = (plan, execute) => ({ plan, maximumRequests: 2, bindingId: 'h', deadline: 1e12, execute, mayStart() {}, progress() {} });
const reply = (stopReason, content) => ({ result: { disposition: 'known', sdk: { message: { stopReason, usage, content } } }, receipt: null });
const twoTexts = () => { let n = 0; return async () => reply('stop', [{ type: 'thinking', thinking: 'T' }, { type: 'text', text: n++ ? 'ANSWER-TWO é' : 'ANSWER-ONE' }]); };

test('A9-1 a sealed scientific plan returns each known text verbatim (role/trial/request bound); records stay text-free', async () => {
  const out = await run(base(retained, twoTexts()));
  assert.equal(out.kind, 'known');
  assert.equal(out.answerTextRetention, 'goal-paid-text-v1');
  assert.deepEqual(out.answers.map(a => [a.frame, a.role, a.text, a.stopReason]),
    [[0, retained.frames[0].role, 'ANSWER-ONE', 'stop'], [1, retained.frames[1].role, 'ANSWER-TWO é', 'stop']]);
  assert.deepEqual(out.answers.map(a => a.trialId), retained.frames.map(f => f.trialId));
  assert.deepEqual(out.answers.map(a => a.requestId), out.records.map(r => r.requestId));
  assert.deepEqual(out.answers.map(a => sha(a.text)), out.records.map(r => r.outcome.textSha256));
  assert.doesNotMatch(JSON.stringify(out.records), /ANSWER-/);
});
test('A9-2 without the sealed opt-in (older scientific or smoke plans) no text is retained', async () => {
  for (const plan of [plain, smoke]) {
    const out = await run(base(plan, twoTexts()));
    assert.deepEqual(out.answers, []);
    assert.equal(out.answerTextRetention, undefined);
    assert.doesNotMatch(JSON.stringify(out), /ANSWER-/);
  }
});
test('A9-3 empty joined text is no text (sealed format outcome), UNKNOWN frames add nothing, earlier texts are kept', async () => {
  const empty = await run(base(retained, async () => reply('stop', [{ type: 'text', text: '' }])));
  assert.deepEqual(empty.answers, []);
  assert.equal(empty.records[0].outcome.textSha256, null);
  assert.deepEqual(empty.formatOutcomes.map(o => [o.frame, o.cause]), [[0, 'known-no-text']]);
  let n = 0;
  const unknown = await run(base(retained, async () => n++ ? { result: { disposition: 'unknown', sdk: null }, receipt: null } : reply('stop', [{ type: 'text', text: 'first' }])));
  assert.equal(unknown.kind, 'unknown');
  assert.deepEqual(unknown.answers.map(a => [a.frame, a.text]), [[0, 'first']]);
  const cut = await run(base(retained, async () => reply('length', [{ type: 'text', text: 'partial' }])));
  assert.deepEqual(cut.answers.map(a => [a.frame, a.stopReason, a.text]), [[0, 'length', 'partial']], 'a length-cut text is kept; scoring excludes it');
});
test('A9-4 the factory records answers only under retention; texts are durable before the receipt; summary never carries text', () => {
  assert.match(text, /if \(frames\.answerTextRetention\) recordGoalPaidAnswerTexts\(factory, entry\.generation, frames\.answers\.map\(/);
  assert.ok(text.indexOf('recordGoalPaidAnswerTexts(factory') < text.indexOf('if (frames.kind === "unknown") {'), 'recorded before the UNKNOWN return');
  const summary = text.slice(text.indexOf('const records = frames.records.map('), text.indexOf('} catch (error) { // Lost ACK'));
  assert.doesNotMatch(summary, /frames\.answers/);
  assert.match(summary, /answerTextRetention: frames\.answerTextRetention/);
  const settled = engineText.slice(engineText.indexOf('const nativeSources = nativeFactory.sources(handoff.generation);'));
  assert.ok(settled.indexOf('persistWorkflowGoalPaidAnswerTexts(') < settled.indexOf('persistWorkflowGoalPaidSources('), 'answers before receipt');
  assert.match(settled, /persistWorkflowGoalPaidAnswerTexts\(\{ cwd, task, sources: nativeSources as never,/);
});
test('A9-5 engine store: exact size/hash, whole-record re-check, idempotent, and 1:1 completeness against the receipt records', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'a9-eng-')));
  const task = { files: { result: '.pi/workflows/wf-a9/tasks/task-2/result.json' } };
  const one = answers.goalPaidAnswerTextOf({ operationId: 'op', generation: 1, frame: 0, role: 'producer', trialId: 'c#r1', requestId: 'p-f0', stopReason: 'stop', text: '{"a":1}' });
  const two = answers.goalPaidAnswerTextOf({ ...one, frame: 1, role: 'challenger', requestId: 'p-f1', text: '{"a":1}' });
  const record = (a, disposition = 'known') => ({ index: a.frame, role: a.role, disposition, outcome: { textSha256: disposition === 'known' ? a.textSha256 : null } });
  const sources = (records, retention = true) => [{ taskId: '$paid', control: { summary: { records, ...(retention ? { answerTextRetention: 'goal-paid-text-v1' } : {}) } } }];
  const signal = new AbortController().signal;
  const paths = await engine.persistWorkflowGoalPaidAnswerTexts({ cwd, task, answers: [one, two], sources: sources([record(one), record(two)]), stopSignal: signal });
  assert.equal(paths.length, 2);
  for (const path of paths) assert.match(path, /tasks\/task-2\/goal-paid-text\/[0-9a-f]{64}\.json$/);
  const stored = paths.map(path => JSON.parse(readFileSync(join(cwd, path), 'utf8')));
  assert.deepEqual(stored.map(s => [s.frame, s.role, s.text, s.textSha256, s.textBytes]),
    [[0, 'producer', '{"a":1}', sha('{"a":1}'), 7], [1, 'challenger', '{"a":1}', sha('{"a":1}'), 7]]);
  assert.deepEqual(await engine.persistWorkflowGoalPaidAnswerTexts({ cwd, task, answers: [one, two], stopSignal: signal }), paths);
  await assert.rejects(engine.persistWorkflowGoalPaidAnswerTexts({ cwd, task, answers: [one], sources: sources([record(one), record(two)]), stopSignal: signal }),
    /do not match the paid receipt records/, 'a missing answer is refused');
  await assert.rejects(engine.persistWorkflowGoalPaidAnswerTexts({ cwd, task, answers: [one, two], sources: sources([record(one)]), stopSignal: signal }),
    /do not match/, 'an extra answer is refused');
  await assert.rejects(engine.persistWorkflowGoalPaidAnswerTexts({ cwd, task, answers: [one], sources: sources([record(one)], false), stopSignal: signal }),
    /do not match/, 'answers without a sealed retention are refused');
  assert.deepEqual(await engine.persistWorkflowGoalPaidAnswerTexts({ cwd, task, answers: [], sources: sources([record(one)], false), stopSignal: signal }), []);
  assert.deepEqual(await engine.persistWorkflowGoalPaidAnswerTexts({ cwd, task, answers: [one], sources: sources([record(one), record(two, 'unknown')]), stopSignal: signal }),
    [paths[0]], 'only known records with text are expected');
  await assert.rejects(engine.persistWorkflowGoalPaidAnswerTexts({ cwd, task, answers: [{ ...one, text: 'changed' }], stopSignal: signal }), /does not match its size\/hash/);
  writeFileSync(join(cwd, paths[0]), JSON.stringify({ ...stored[0], role: 'tampered' }));
  await assert.rejects(engine.persistWorkflowGoalPaidAnswerTexts({ cwd, task, answers: [one], stopSignal: signal }), /publication mismatch/, 'any field change is refused');
  assert.equal(readdirSync(join(cwd, dirname(paths[0]))).length, 2);
  const factory = {};
  answers.recordGoalPaidAnswerTexts(factory, 1, [one]); answers.recordGoalPaidAnswerTexts(factory, 1, [two]);
  assert.deepEqual(answers.goalPaidAnswerTexts(factory, 1), [one]);
  assert.deepEqual(answers.goalPaidAnswerTexts(factory, 2), []);
});
test('A9-6 retention is sealed: scientific-only in compiler and policy, covered by the plan/table digests, shown on the consent', async () => {
  assert.equal(planOf('smoke', { answerTextRetention: 'goal-paid-text-v1' }).code, 'answer-retention');
  assert.equal(planOf('scientific', { answerTextRetention: 'other' }).code, 'answer-retention');
  assert.equal(retained.answerTextRetention, 'goal-paid-text-v1');
  assert.notEqual(retained.planSha256, plain.planSha256);
  const profiles = [{ id: 'h', provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'low' }];
  const tableOf = extra => compileScienceShardTableV1({ tableId: 'a9-t', profiles, taskIds: ['t'], structures: ['S0'], repetitions: 1, seed: 7,
    perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { h: 128000 }, formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial', ...extra });
  const t1 = tableOf({ answerTextRetention: 'goal-paid-text-v1' }), t0 = tableOf({});
  assert.equal(t1.answerTextRetention, 'goal-paid-text-v1');
  assert.ok(verifyScienceShardTable(t1));
  assert.notEqual(t1.tableSha256, t0.tableSha256);
  assert.equal(tableOf({ answerTextRetention: 'x' }).code, 'answer-retention');
  const declared = { mode: 'scientific', approvalId: 'a9', seed: 1, maxPromptBytes: 1024, repetitions: 1, structures: ['S0'],
    profiles: [{ id: 'h', provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'low' }], tasks: [{ id: 't', kind: 'code-packet', packetPath: 'w/a.txt' }],
    sources: [{ path: 'w/a.txt', sha256: 'b'.repeat(64) }], goalHeadroomRequests: 16, generationLimit: 3, plannedGenerations: 1 };
  const execution = rp => ({ profile: 'campaign-python-v1', imageId: 'sha256:' + 'c'.repeat(64), planPath: 'w/PLAN.json', runnerPath: 'w/run.py',
    offlineTestPath: 'w/campaign.py', paidApproval: 'required', limits: { jobs: 4, jobTimeoutMs: 3600000, memoryMiB: 256, pids: 32, scratchMiB: 16,
    inputBytes: 1048576, outputBytes: 33554432, campaignRequests: 80, outputTokensPerRequest: 128000, campaignConcurrency: 1, trials: 1 }, requestPlan: rp });
  const allowed = ['w/PLAN.json', 'w/run.py', 'w/campaign.py', 'w/a.txt'];
  assert.equal(parseGoalExecutionAuthority(execution({ ...declared, answerTextRetention: 'goal-paid-text-v1' }), allowed).requestPlan.answerTextRetention, 'goal-paid-text-v1');
  assert.throws(() => parseGoalExecutionAuthority(execution({ ...declared, mode: 'smoke', approvalId: 'smoke:a9', answerTextRetention: 'goal-paid-text-v1' }), allowed), /answerTextRetention/);
  assert.throws(() => parseGoalExecutionAuthority(execution({ ...declared, answerTextRetention: 'yes' }), allowed), /answerTextRetention/);
  // consent: the sealed table's retention is read back and disclosed; absent = no such section
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'a9-plan-'))); mkdirSync(join(dir, 'shards'));
  // review T3: the consent shows the table's retention, the run follows each shard definition: they must agree.
  const shardsOf = (table, retention, tag) => table.shards.map(s => { const files = {};
    const definition = JSON.stringify({ goal: { authority: { execution: { requestPlan: { mode: 'scientific', ...(retention ? { answerTextRetention: retention } : {}) } } } } });
    for (const [k, ext, bytes] of [['goalDefinition', '.json', definition], ['nativePlan', '.PLAN.json', `plan:${s.index}`], ['oracleTest', '.test.py', `oracle:${s.index}`]]) {
      const path = `shards/${tag}-s${s.index}${ext}`; writeFileSync(join(dir, path), bytes); files[k] = { path, sha256: sha(bytes) }; }
    return { index: s.index, repetition: s.repetition, profile: profiles[0], seed: s.seed, approvalId: s.approvalId, paidFrames: s.plannedPaidRequests,
      planSha256: sha(`plan${s.index}`), taskId: s.taskId, structure: s.structure, ...files }; });
  for (const [table, name, retention] of [[t1, 'with', 'goal-paid-text-v1'], [t0, 'without', undefined], [t1, 'table-only', undefined], [t0, 'shard-only', 'goal-paid-text-v1']]) {
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ schema: 'science-shard-plan-v1', table: { ...table, shards: undefined }, tableSha256: table.tableSha256,
      tableShards: table.shards, parameters: { perRunRequestCeiling: 80 }, shards: shardsOf(table, retention, name) }));
  }
  for (const name of ['table-only', 'shard-only']) await assert.rejects(readGoalCampaignPlan(join(dir, `${name}.json`)), /answer retention differs from the table/);
  const terms = { stopLineMicros: 1_000_000_000, perRunCeiling: 80, pin: 'anthropic-auth@1.2.3 (id-abc)', launchFactsSha256: 'a'.repeat(64) };
  const withPlan = await readGoalCampaignPlan(join(dir, 'with.json')), withoutPlan = await readGoalCampaignPlan(join(dir, 'without.json'));
  assert.equal(withPlan.answerTextRetention, 'goal-paid-text-v1');
  assert.equal(withoutPlan.answerTextRetention, undefined);
  assert.match(formatGoalCampaignConsent(withPlan, terms, 200), /Answers kept on this Mac[\s\S]*goal-paid-text/);
  assert.match(formatGoalCampaignConsent(withPlan, terms, 400), /saved files are not uploaded[\s\S]*later roles that use it[\s\S]*replanning request/, 'review R1-UI');
  assert.doesNotMatch(formatGoalCampaignConsent(withoutPlan, terms, 200), /Answers kept on this Mac/);
});

test('A9-7 (review R2) the paid receipt is re-read in full: a pre-existing receipt with the same digest name but other content is refused', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'a9-rcpt-')));
  const task = { files: { result: '.pi/workflows/wf-r2/tasks/task-2/result.json' } };
  const sources = [{ taskId: '$paid', control: { phase: 'settled', outcome: 'known', summary: { records: [{ index: 0, role: 'solver' }] } }, identity: null }];
  const signal = new AbortController().signal;
  const path = await engine.persistWorkflowGoalPaidSources({ cwd, task, generation: 1, sources, stopSignal: signal });
  const stored = JSON.parse(readFileSync(join(cwd, path), 'utf8'));
  assert.equal(stored.sources[0].control.summary.records[0].role, 'solver');
  const cwd2 = realpathSync(mkdtempSync(join(tmpdir(), 'a9-rcpt2-')));
  const file = join(cwd2, path); mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...stored, sources: [{ ...stored.sources[0], control: { ...stored.sources[0].control, summary: { records: [{ index: 0, role: 'other' }] } } }] }));
  await assert.rejects(engine.persistWorkflowGoalPaidSources({ cwd: cwd2, task, generation: 1, sources, stopSignal: signal }));
});

test('A9-8 (review COMPAT-01) without the sealed retention an empty joined text keeps its earlier meaning (an output, handed on)', async () => {
  for (const plan of [plain, smoke]) {
    let n = 0;
    const out = await run(base(plan, async () => reply('stop', [{ type: 'text', text: n++ ? 'second' : '' }])));
    assert.equal(out.records.length, 2, 'the next role is still called');
    assert.equal(out.records[0].outcome.textBytes, 0);
    assert.deepEqual(out.formatOutcomes ?? [], []);
    assert.deepEqual(out.answers, []);
  }
});
test('A9-9 (review RUN-01) a restarted attempt id resolves to its shard (current or earlier attempt); ambiguous ids never resolve', async () => {
  const runs = [{ index: 1, goalRunId: 'wf-new', restarts: [{ goalRunId: 'wf-old' }] }, { index: 2, goalRunId: 'wf-2' }, { index: 3, goalRunId: 'wf-dup' }, { index: 4, goalRunId: 'x', restarts: [{ goalRunId: 'wf-dup' }] }];
  assert.equal(goalCampaignLedgerIndexOfRun(runs, 'wf-new'), 1);
  assert.equal(goalCampaignLedgerIndexOfRun(runs, 'wf-old'), 1, 'the earlier (restarted) attempt is found');
  assert.equal(goalCampaignLedgerIndexOfRun(runs, 'wf-2'), 2);
  assert.equal(goalCampaignLedgerIndexOfRun(runs, 'wf-dup'), undefined, 'claimed by two shards');
  assert.equal(goalCampaignLedgerIndexOfRun(runs, 'none'), undefined);
  const ext = await readFile(new URL('../../src/extension.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(ext, /\.runs\.find\(\(entry\) => entry\.goalRunId === runId\)\?\.index/, 'no observer lookup by the current id only');
  assert.equal(ext.match(/campaign\.goalCampaignLedgerIndexOfRun\(\(await store\.readLedger\(\)\)\.runs, runId\)/g)?.length, 2,
    'UNKNOWN bound lookup and the shared paid/blocked outcome lookup both resolve prior attempts');
  assert.match(ext, /const outcomeOf = async \(runId: string\) => \{[^]*?goalCampaignLedgerIndexOfRun[^]*?if \(store\.consent\.binding\.codeTools\)[^]*?if \(run\.status === "blocked"\)/);
});
