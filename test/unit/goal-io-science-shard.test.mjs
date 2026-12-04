// IO: scientific shard table + shard-bound request plans over the REAL frozen inputs (07h packet-B30, revision-d
// public 18 files) + whole-table-only aggregation + paid-runner shard gate / trial-scoped handoffs.
// No model, network or credential. The paid runner is the module-private loop, source-transpiled like EJ.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { compileScienceShardTableV1, verifyScienceShardTable, scienceShardBinding, aggregateScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalExecutionAuthority } from '../../.tmp/unit/goal-execution-policy.js';
import { requireInitialSdkFixture, initialSdkSkip, initialSdkTest } from './helpers/initial-sdk-lane.mjs';

const { sources, tasks } = initialSdkSkip ? {} : (() => {
  const REPO = requireInitialSdkFixture('analyzeRepo');
  const CODE = `${REPO}/reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1/runtime`;
  const RD = `${REPO}/reports/analysis/goal-live-debug-20261115/parallel-bl/research-c3-correction`;
  const bundle = JSON.parse(readFileSync(`${CODE}/BUNDLE.json`, 'utf8'));
  const manifest = JSON.parse(readFileSync(`${RD}/REVISION-MANIFEST.json`, 'utf8'));
  const pins = manifest.files.filter(f => f.path.startsWith('public/'));
  const codeSource = { path: 'code-07h/inputs/packet-B30.json', sha256: bundle.files['inputs/packet-B30.json'], bytes: readFileSync(`${CODE}/inputs/packet-B30.json`) };
  const researchSources = pins.map(p => ({ path: `research-d/${p.path}`, sha256: p.sha256, bytes: readFileSync(`${RD}/revision-d/${p.path}`) }));
  const sources = [codeSource, ...researchSources];
  const tasks = [{ id: 'code-07h', kind: 'code-packet', packetPath: codeSource.path },
    { id: 'research-d', kind: 'file-bundle', paths: researchSources.map(s => s.path).sort() }];
  return { sources, tasks };
})();
const MODELS = [['opus', 'claude-opus-5-5'], ['sonnet', 'claude-sonnet-5-5'], ['haiku', 'claude-haiku-5-5']];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const profiles = MODELS.flatMap(([short, model]) => EFFORTS.map(e => ({ id: `${short}-${e}`, provider: 'anthropic', model, effort: e })));
const STRUCT = ['S0', 'M0', 'FR', 'CP'];
const tableInput = { tableId: 'hard-cmp-a1', profiles, taskIds: ['code-07h', 'research-d'], structures: STRUCT, repetitions: 3,
  seed: 0x01a1d5f7, perRunRequestCeiling: 80, orchestrationReserve: 16 };
const table = compileScienceShardTableV1(tableInput);
const BUDGET = used => ({ requestLimit: 80, generationLimit: 10, requestsUsed: used, generationsUsed: 0, goalHeadroomRequests: 16, plannedGenerations: 1 });
const shardPlan = (index, extra = {}) => {
  const shard = table.shards[index - 1];
  return compileScienceRequestPlanV1({ approvalId: shard.approvalId, mode: 'scientific', seed: shard.seed, maxPromptBytes: 524288,
    maxHandoffBytesPerEdge: 49152, budget: BUDGET(4), profiles: profiles.filter(p => p.id === shard.profileId), tasks, sources,
    structures: STRUCT, repetitions: 1, shard: scienceShardBinding(table, index), ...extra });
};

test('IO-1 whole table: 15 profiles x 2 tasks x 4 structures x 3 reps -> 45 shards of 20 paid requests (+16 reserve <= 80)', () => {
  assert.equal(table.ok, true);
  assert.deepEqual(table.totals, { cells: 120, trials: 360, shards: 45, paidRequests: 900, maxRunRequests: 36 });
  assert.ok(table.shards.every(s => s.plannedPaidRequests === 20 && s.trials.length === 8));
  assert.ok(verifyScienceShardTable(table));
  // every cell: exactly 3 trials, in 3 different shards, one per repetition block
  const where = new Map();
  for (const s of table.shards) for (const c of s.cells) where.set(c, [...(where.get(c) ?? []), [s.index, s.repetition]]);
  assert.equal(where.size, 120);
  for (const list of where.values()) { assert.equal(new Set(list.map(x => x[0])).size, 3); assert.deepEqual(list.map(x => x[1]).sort(), [1, 2, 3]); }
  // repetition blocks are contiguous and each contains every profile once
  for (const r of [1, 2, 3]) assert.deepEqual(table.shards.filter(s => s.repetition === r).map(s => s.profileId).sort(), profiles.map(p => p.id).sort());
  assert.deepEqual(compileScienceShardTableV1(tableInput), table, 'deterministic');
  assert.notDeepEqual(compileScienceShardTableV1({ ...tableInput, seed: 7 }).shards.map(s => s.profileId), table.shards.map(s => s.profileId));
  assert.equal(new Set(table.shards.map(s => s.seed)).size, 45, 'per-shard sealed seeds');
  assert.ok(table.shards.every(s => Number.isSafeInteger(s.seed) && s.seed >= 0 && s.seed <= 16777216), 'seed fits declaration parser');
});

test('IO-2 refusals: per-run ceiling exceeded (no clamp), invalid ids/structures, tamper detected', () => {
  assert.equal(compileScienceShardTableV1({ ...tableInput, orchestrationReserve: 61 }).code, 'run-ceiling');
  assert.equal(compileScienceShardTableV1({ ...tableInput, perRunRequestCeiling: 35 }).code, 'run-ceiling');
  assert.equal(compileScienceShardTableV1({ ...tableInput, structures: ['S0', 'S0'] }).code, 'table');
  assert.equal(compileScienceShardTableV1({ ...tableInput, profiles: [...profiles, profiles[0]] }).code, 'table');
  assert.equal(verifyScienceShardTable({ ...table, seed: 1 }), false);
  const shards = table.shards.slice(); shards[0] = { ...shards[0], profileId: shards[1].profileId };
  assert.equal(verifyScienceShardTable({ ...table, shards }), false);
});

initialSdkTest('IO-3 shard-bound request plan over real sources: 20 frames, global repetition in trial ids, handoff worst-case fits 524288', () => {
  const index = table.shards.find(s => s.repetition === 2).index;
  const plan = shardPlan(index);
  assert.equal(plan.ok, true, plan.detail);
  assert.equal(plan.frames.length, 20); assert.equal(plan.totals.trials, 8);
  assert.ok(plan.trialOrder.every(t => t.endsWith('#r2'))); assert.ok(plan.frames.every(f => f.repetition === 2));
  assert.deepEqual(plan.shard, scienceShardBinding(table, index));
  assert.equal(plan.label, 'scientific'); assert.equal(plan.includedInResultTable, true);
  const merger = plan.frames.find(f => f.taskId === 'research-d' && f.role === 'merger' && f.structure === 'M0');
  const worst = merger.prompt.bytes - merger.prompt.placeholders.join('').length + 2 * 49152;
  assert.ok(worst <= 524288, `worst ${worst}`);
  // the known blocker reproduces with 65536/edge (no truncation, whole refusal)
  const old = shardPlan(index, { maxHandoffBytesPerEdge: 65536 });
  assert.equal(old.ok, false); assert.equal(old.code, 'prompt-too-large'); assert.equal(old.required, 547858);
  // per-run budget: used 4 + 20 + headroom 16 <= 80; used 45 refused
  assert.deepEqual(plan.budgetCheck, { planned: 20, headroom: 16, limit: 80 });
  assert.equal(shardPlan(index, { budget: BUDGET(45) }).code, 'requests-exceed');
});

initialSdkTest('IO-4 shard binding refusals: smoke, repetitions>1, malformed binding', () => {
  const b = scienceShardBinding(table, 1);
  assert.equal(shardPlan(1, { repetitions: 3 }).code, 'shard');
  assert.equal(shardPlan(1, { shard: { ...b, tableSha256: 'x' } }).code, 'shard');
  assert.equal(shardPlan(1, { shard: { ...b, index: 46, count: 45 } }).code, 'shard');
  assert.equal(shardPlan(1, { mode: 'smoke', approvalId: 'smoke:x' }).code, 'shard');
});

initialSdkTest('IO-5 declaration parser: shard accepted only for scientific repetitions=1 with sha-pinned table', () => {
  const allowed = sources.map(s => s.path);
  const limits = { jobs: 4, jobTimeoutMs: 600000, memoryMiB: 256, pids: 32, scratchMiB: 16, inputBytes: 1048576, outputBytes: 33554432,
    campaignRequests: 80, outputTokensPerRequest: 65536, campaignConcurrency: 1, trials: 8 };
  const decl = { mode: 'scientific', approvalId: table.shards[0].approvalId, seed: 1, maxPromptBytes: 524288, maxHandoffBytesPerEdge: 49152,
    repetitions: 1, structures: STRUCT, profiles: [profiles[0]], tasks, sources: sources.map(({ path, sha256 }) => ({ path, sha256 })),
    goalHeadroomRequests: 16, generationLimit: 3, plannedGenerations: 1, shard: scienceShardBinding(table, 1) };
  const exec = plan => ({ profile: 'campaign-python-v1', imageId: 'sha256:' + 'a'.repeat(64), planPath: 'work/PLAN.json', runnerPath: 'work/run.py',
    offlineTestPath: 'work/campaign.py', paidApproval: 'required', limits, requestPlan: plan });
  const w = [...allowed, 'work/PLAN.json', 'work/run.py', 'work/campaign.py'];
  const parsed = parseGoalExecutionAuthority(exec(decl), w);
  assert.deepEqual(parsed.requestPlan.shard, scienceShardBinding(table, 1));
  assert.throws(() => parseGoalExecutionAuthority(exec({ ...decl, repetitions: 3 }), w), /repetitions 1/);
  assert.throws(() => parseGoalExecutionAuthority(exec({ ...decl, mode: 'smoke', approvalId: 'smoke:x' }), w), /scientific/);
  assert.throws(() => parseGoalExecutionAuthority(exec({ ...decl, shard: { ...decl.shard, extra: 1 } }), w));
  assert.throws(() => parseGoalExecutionAuthority(exec({ ...decl, shard: { ...decl.shard, index: 46 } }), w), /exceeds count/);
});

test('IO-6 aggregation: claim only over the complete table; missing shard / UNKNOWN / infra / foreign -> no claim', () => {
  const all = table.shards.map(s => ({ shard: scienceShardBinding(table, s.index), profileId: s.profileId, planSha256: 'p',
    trials: s.trials.map(trialId => ({ trialId, disposition: 'scored' })) }));
  const ok = aggregateScienceShardTableV1(table, all);
  assert.equal(ok.complete, true); assert.equal(ok.scientificClaimAllowed, true); assert.equal(ok.counts.scored, 360);
  const fmt = all.map((r, i) => i ? r : { ...r, trials: r.trials.map((t, j) => j ? t : { ...t, disposition: 'format-failure' }) });
  assert.equal(aggregateScienceShardTableV1(table, fmt).scientificClaimAllowed, true, 'pre-registered format failure is a scored disposition');
  const missing = aggregateScienceShardTableV1(table, all.slice(1));
  assert.equal(missing.complete, false); assert.equal(missing.scientificClaimAllowed, false); assert.deepEqual(missing.missingShards, [1]);
  const unknown = all.map((r, i) => i ? r : { ...r, trials: r.trials.map((t, j) => j ? t : { ...t, disposition: 'unknown' }) });
  assert.equal(aggregateScienceShardTableV1(table, unknown).scientificClaimAllowed, false);
  const infra = all.map((r, i) => i ? r : { ...r, trials: r.trials.map((t, j) => j ? t : { ...t, disposition: 'infrastructure-failure' }) });
  assert.equal(aggregateScienceShardTableV1(table, infra).scientificClaimAllowed, false);
  const dropped = all.map((r, i) => i ? r : { ...r, trials: r.trials.slice(1) });
  assert.equal(aggregateScienceShardTableV1(table, dropped).complete, false);
  const foreign = all.map((r, i) => i ? r : { ...r, shard: { ...r.shard, tableSha256: '0'.repeat(64) } });
  const f = aggregateScienceShardTableV1(table, foreign);
  assert.equal(f.scientificClaimAllowed, false); assert.match(f.problems.join(), /foreign/);
  const dup = aggregateScienceShardTableV1(table, [...all, all[0]]);
  assert.equal(dup.scientificClaimAllowed, false);
});

// ---- module-private paid frame loop (source transpile, as EJ) ----
const text = readFileSync(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');
const names = new Set(['fail', 'runWorkflowGoalPaidFrames']);
const ast = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const js = ts.transpileModule(ast.statements.filter(n => names.has(n.name?.text)).map(n => n.getText(ast)).join('\n'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const run = new Function('createHash', `${js}\nreturn runWorkflowGoalPaidFrames;`)(createHash);
const executor = () => { const seen = []; return { seen, async execute(req) {
  seen.push(req); const prompt = req.context.messages[0].content;
  return { result: { disposition: 'known', sdk: { message: { content: [{ type: 'text', text: `OUT<${req.id}>` }] } } }, receipt: { id: req.id } };
} }; };

initialSdkTest('IO-7 paid loop: sealed scientific shard runs all 20 frames; handoffs are trial-scoped; result not a table row by itself', async () => {
  const plan = shardPlan(1), k = executor();
  const out = await run({ plan, maximumRequests: 20, bindingId: table.shards[0].profileId, deadline: 1e12, execute: r => k.execute(r), mayStart() {}, progress() {} });
  assert.equal(out.kind, 'known'); assert.equal(out.progress.known, 20); assert.equal(out.includedInResultTable, false);
  const idOf = f => `${plan.planSha256.slice(0, 16)}-f${f.index}`;
  for (const f of plan.frames.filter(x => x.prompt.kind === 'handoff-template')) {
    const sent = k.seen[f.index].context.messages[0].content;
    for (const h of f.prompt.placeholders) {
      const from = plan.frames.find(x => x.trialId === f.trialId && `{{HANDOFF:${x.role}}}` === h);
      assert.ok(sent.includes(`OUT<${idOf(from)}>`), `${f.trialId} ${f.role} got its own trial's ${from.role}`);
      for (const other of plan.frames.filter(x => x.trialId !== f.trialId && `{{HANDOFF:${x.role}}}` === h))
        assert.ok(!sent.includes(`OUT<${idOf(other)}>`), 'no cross-trial handoff');
    }
  }
});

initialSdkTest('IO-8 paid loop refusals before any frame: unsharded scientific, repetition drift, forged cross-trial handoff order', async () => {
  const plan = shardPlan(1);
  const { shard, ...unsharded } = plan;
  const drift = { ...plan, frames: plan.frames.map((f, i) => i ? f : { ...f, repetition: 9 }) };
  const firstHandoff = plan.frames.findIndex(f => f.prompt.kind === 'handoff-template');
  // move a handoff frame so its source role only exists in ANOTHER trial before it
  const h = plan.frames[firstHandoff];
  const otherTrial = plan.frames.filter(f => f.trialId !== h.trialId);
  const forged = { ...plan, frames: [...otherTrial, h].map((f, index) => ({ ...f, index })) };
  for (const [p, re] of [[unsharded, /PAID_PLAN_SCIENTIFIC_SHARD_REQUIRED/], [drift, /PAID_PLAN_SCIENTIFIC_SHARD_REQUIRED/], [forged, /PAID_PLAN_HANDOFF_ORDER/]]) {
    const k = executor();
    await assert.rejects(run({ plan: { ...p, totals: { ...p.totals, requests: p.frames.length } }, maximumRequests: 80, bindingId: 'x', deadline: 1e12,
      execute: r => k.execute(r), mayStart() {}, progress() {} }), re);
    assert.equal(k.seen.length, 0);
  }
});
