// IT: a Goal run admits ONE paid operation under ONE job deadline (native-factory PAID_SINGLE_OPERATION, deadline =
// entered + jobTimeoutMs - 1s) and a trial's handoffs cannot cross runs. So the smallest unit that bounds the per-run
// frame loop is ONE trial. The shard table gains an opt-in runUnit 'trial': every shard is exactly one
// profile x task x structure x repetition, sealed into the digest; the default (IO 'profile-repetition') is unchanged.
// No model, network or credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileScienceRequestPlanV1 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { aggregateScienceShardTableV1, compileScienceShardTableV1, scienceShardBinding, verifyScienceShardTable } from '../../.tmp/unit/goal-execution-science-shard-table.js';

const MODELS = [['opus', 'claude-opus-5-5'], ['sonnet', 'claude-sonnet-5-5'], ['haiku', 'claude-haiku-5-5']];
const profiles = MODELS.flatMap(([s, model]) => ['low', 'medium', 'high', 'xhigh', 'max'].map(e => ({ id: `${s}-${e}`, provider: 'anthropic', model, effort: e })));
const base = { tableId: 'it-t', profiles, taskIds: ['code-07h', 'research-d'], structures: ['S0', 'M0', 'FR', 'CP'], repetitions: 3,
  seed: 0x01a1d5f7, perRunRequestCeiling: 80, orchestrationReserve: 16,
  outputTokensByProfile: Object.fromEntries(profiles.map(p => [p.id, 128000])), formatOutcomeRule: 'trial-format-failure-v1' };
const PER = { S0: 1, M0: 3, FR: 4, CP: 2 };

test('IT: runUnit trial -> one shard per trial; 360 shards, 900 paid, max run 4+16', () => {
  const t = compileScienceShardTableV1({ ...base, runUnit: 'trial' });
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.equal(t.runUnit, 'trial');
  assert.equal(t.shards.length, 360);
  assert.deepEqual(t.totals, { cells: 120, trials: 360, shards: 360, paidRequests: 900, maxRunRequests: 20 });
  for (const s of t.shards) {
    assert.equal(s.cells.length, 1); assert.equal(s.trials.length, 1);
    const [profileId, taskId, structure] = s.cells[0].split('/');
    assert.equal(s.profileId, profileId); assert.equal(s.taskId, taskId); assert.equal(s.structure, structure);
    assert.equal(s.plannedPaidRequests, PER[structure]);
    assert.equal(s.trials[0], `${s.cells[0]}#r${s.repetition}`);
    assert.match(s.approvalId, /^it-t:shard-\d{3}$/);
    assert.ok(s.seed >= 0 && s.seed <= 0xffffff);
  }
  // fairness: each cell exactly once per repetition, each repetition block holds every cell once, blocks in order
  const seen = new Map();
  for (const s of t.shards) { const k = s.cells[0]; seen.set(k, [...(seen.get(k) ?? []), s.repetition]); }
  assert.equal(seen.size, 120);
  for (const reps of seen.values()) assert.deepEqual(reps, [1, 2, 3]);
  for (let r = 1; r <= 3; r++) assert.deepEqual(t.shards.slice((r - 1) * 120, r * 120).map(s => s.repetition), Array(120).fill(r));
  // sealed shuffle: order within a block is not the declaration order, and differs between blocks
  const order = r => t.shards.filter(s => s.repetition === r).map(s => s.cells[0]);
  assert.notDeepEqual(order(1), order(2));
  assert.equal(verifyScienceShardTable(t), true);
});

test('IT: default and explicit profile-repetition are byte-identical (IO/IS digest unchanged)', () => {
  const a = compileScienceShardTableV1(base), b = compileScienceShardTableV1({ ...base, runUnit: 'profile-repetition' });
  assert.equal(a.ok, true); assert.equal(a.tableSha256, b.tableSha256);
  assert.equal(a.shards.length, 45); assert.equal(Object.hasOwn(a, 'runUnit'), false);
  assert.equal(a.shards[0].taskId, undefined);
});

test('IT: runUnit is sealed into the digest and validated', () => {
  const t = compileScienceShardTableV1({ ...base, runUnit: 'trial' }), d = compileScienceShardTableV1(base);
  assert.notEqual(t.tableSha256, d.tableSha256);
  assert.equal(verifyScienceShardTable({ ...t, runUnit: 'profile-repetition' }), false);
  const bad = compileScienceShardTableV1({ ...base, runUnit: 'task' });
  assert.equal(bad.ok, false); assert.equal(bad.code, 'run-unit');
  const over = compileScienceShardTableV1({ ...base, runUnit: 'trial', perRunRequestCeiling: 19 });
  assert.equal(over.ok, false); assert.equal(over.code, 'run-ceiling');
});

test('IT: whole-table aggregation over trial shards', () => {
  const t = compileScienceShardTableV1({ ...base, runUnit: 'trial' });
  const results = t.shards.map(s => ({ shard: scienceShardBinding(t, s.index), profileId: s.profileId, planSha256: 'x',
    trials: s.trials.map(trialId => ({ trialId, disposition: 'scored' })) }));
  const all = aggregateScienceShardTableV1(t, results);
  assert.equal(all.complete, true); assert.equal(all.scientificClaimAllowed, true); assert.equal(all.counts.scored, 360);
  const part = aggregateScienceShardTableV1(t, results.slice(1));
  assert.equal(part.scientificClaimAllowed, false); assert.deepEqual(part.missingShards, [t.shards[0].index]);
});

test('IT: a trial shard compiles to exactly its planned paid frames (one task x one structure)', () => {
  const t = compileScienceShardTableV1({ ...base, runUnit: 'trial' });
  const src = { path: 'w/a.txt', sha256: createHash('sha256').update('abc\n').digest('hex'), bytes: Buffer.from('abc\n') };
  for (const structure of ['S0', 'M0', 'FR', 'CP']) {
    const s = t.shards.find(x => x.structure === structure && x.taskId === 'code-07h');
    const plan = compileScienceRequestPlanV1({ approvalId: s.approvalId, mode: 'scientific', seed: s.seed, maxPromptBytes: 1 << 20, maxHandoffBytesPerEdge: 4096,
      budget: { requestLimit: 80, generationLimit: 3, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 16, plannedGenerations: 1 },
      profiles: [profiles.find(p => p.id === s.profileId)], sources: [src], tasks: [{ id: 'code-07h', kind: 'code-packet', packetPath: src.path }],
      structures: [structure], repetitions: 1, shard: scienceShardBinding(t, s.index) });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.equal(plan.frames.length, s.plannedPaidRequests);
    assert.ok(plan.frames.every(f => f.trialId.endsWith(`#r${s.repetition}`)));
  }
});
