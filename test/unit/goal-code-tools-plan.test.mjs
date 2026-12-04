import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileScienceRequestPlanV1, compileScienceCodeToolsPlanV2, scienceCodeToolsRoles, SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES,
  SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES, SCIENCE_CODE_TOOLS_B100_JOB_MS } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { compileScienceShardTableV1, verifyScienceShardTable, compileScienceCodeToolsShardTableV2, compileScienceCodeToolsShardPlanV2,
  verifyScienceCodeToolsShardTableV2 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalExecutionAuthority } from '../../.tmp/unit/goal-execution-policy.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = x => x === null || typeof x !== 'object' ? JSON.stringify(x) : Array.isArray(x) ? `[${x.map(canonical).join(',')}]`
  : `{${Object.keys(x).sort().map(k => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`;
const source = (path, text) => ({ path, sha256: sha(text), bytes: Buffer.from(text) });
const packet = source('work/packet.json', '{"task":"Add two integers. 한글"}\n');
const schema = source('work/answer.json', '{"type":"object"}');
const profile = { id: 'offline', provider: 'synthetic', model: 'sample', effort: 'low' };
const task = { id: 'public-code', kind: 'code-packet', packetPath: packet.path, packetSha256: packet.sha256,
  answerSchemaPath: schema.path, answerSchemaSha256: schema.sha256, candidateManifestSha256: 'a'.repeat(64) };
const limits = { maxContextBytes: 524_288, maxInitialContextBytes: 65_536, maxContextTokens: 100_000,
  maxHandoffBytesPerEdge: 4096, maxAssistantToolBytes: 4096, maxToolResultBytes: 8192, framingReserveBytes: 8192,
  maxOutputTokens: 8192, maxRoleOutputBytes: 8192 };
const protocol = { kind: 'code-tools-v1', resultRule: 'code-tools-trial-terminal-v1', retentionRule: 'goal-paid-tools-v1', limits };
const budget = { requestLimit: 80, requestsUsed: 0, goalHeadroomRequests: 16, generationLimit: 1, generationsUsed: 0, plannedGenerations: 1 };
const base = { ...protocol, task, profile, structure: 'FR', approvalId: 'code-approval', sources: [packet, schema], budget };
const all = { ...protocol, tableId: 'new-code-table', approvalId: 'code-approval', profiles: [profile], tasks: [task], structures: ['S0', 'M0', 'FR', 'CP'],
  repetitions: 2, seed: 7, perRunRequestCeiling: 80, orchestrationReserve: 16 };

test('v2 single trial role DAG, B30 fairness, terminal reserve and pinned inputs for all four structures', () => {
  const expected = {
    S0: [['solver', 30, []]], M0: [['solver-a', 10, []], ['solver-b', 10, []], ['merger', 10, ['solver-a', 'solver-b']]],
    FR: [['planner', 6, []], ['worker-a', 8, ['planner']], ['worker-b', 8, ['planner']], ['merger', 8, ['worker-a', 'worker-b']]],
    CP: [['producer', 15, []], ['challenger', 15, ['producer']]],
  };
  for (const structure of all.structures) {
    const plan = compileScienceCodeToolsPlanV2({ ...base, structure });
    assert.equal(plan.ok, true, plan.detail);
    assert.equal(plan.schema, 'science-request-plan-v2');
    assert.equal(plan.kind, 'code-tools-v1');
    assert.equal(plan.trialId, `offline/public-code/${structure}#r1`);
    assert.equal(plan.tool, 'sandbox_exec');
    assert.equal(plan.dockerContract, '07h-claude-v1-docker-v1');
    assert.deepEqual(plan.frames.map(f => [f.role, f.toolSlots, f.handoffsFrom]), expected[structure]);
    assert.equal(plan.finalRole, expected[structure].at(-1)[0]);
    assert.equal(plan.totals.requests, 30 + expected[structure].length);
    assert.equal(plan.totals.maxModelTurns, plan.totals.requests);
    assert.equal(plan.totals.roleFrames, plan.frames.length);
    for (const f of plan.frames) {
      assert.equal(f.maxModelTurns, f.toolSlots + 1);
      assert.deepEqual(f.limits, limits);
      assert.match(f.prompt.text, /Add two integers. 한글/);
      for (const previous of f.handoffsFrom) assert.ok(f.prompt.text.includes(`Answer from ${previous}:\n{{HANDOFF:${previous}}}`));
      assert.equal(f.prompt.bytes, Buffer.byteLength(f.prompt.text));
      assert.equal(f.prompt.sha256, sha(f.prompt.text));
    }
    assert.deepEqual(plan, compileScienceCodeToolsPlanV2({ ...base, structure, sources: [schema, packet] }));
    const { planSha256, ...body } = plan;
    assert.equal(planSha256, sha(canonical(body)));
    assert.notEqual(planSha256, compileScienceCodeToolsPlanV2({ ...base, structure, task: { ...task, candidateManifestSha256: 'b'.repeat(64) } }).planSha256);
  }
  scienceCodeToolsRoles('S0')[0].toolSlots = 100; // detached, cannot mutate the contract
  assert.equal(scienceCodeToolsRoles('S0')[0].toolSlots, 30);
});

test('v2 refuses absent opt-in, bad bindings, mismatched schema, and byte-budget/context overflow without clamping', () => {
  const compile = overrides => compileScienceCodeToolsPlanV2({ ...base, ...overrides });
  assert.equal(compile({ kind: undefined }).code, 'protocol');
  assert.equal(compile({ allocation: { FR: [{ toolSlots: 100 }] } }).code, 'protocol');
  assert.equal(compile({ resultRule: undefined }).code, 'protocol');
  assert.equal(compile({ retentionRule: 'goal-paid-text-v1' }).code, 'protocol');
  assert.equal(compile({ approvalId: 'smoke:wrong' }).code, 'approval');
  assert.equal(compile({ task: { ...task, answerSchemaSha256: 'invalid' } }).code, 'trial');
  assert.equal(compile({ task: { ...task, packetPath: '../packet.json' } }).code, 'trial');
  assert.equal(compile({ sources: [packet, packet] }).code, 'sources');
  assert.equal(compile({ sources: Array(2) }).code, 'sources');
  assert.equal(compile({ sources: [packet, { ...schema, bytes: Buffer.from('[]') }] }).code, 'source-hash-mismatch');
  const notObject = source(schema.path, '[]');
  assert.equal(compile({ sources: [packet, notObject], task: { ...task, answerSchemaSha256: notObject.sha256 } }).code, 'answer-schema');
  assert.equal(compile({ limits: { ...limits, maxContextBytes: 524_289 } }).code, 'protocol');
  assert.equal(compile({ limits: { ...limits, maxInitialContextBytes: 4096 } }).code, 'prompt-too-large');
  assert.equal(compile({ limits: { ...limits, maxContextBytes: 100_000 } }).code, 'context-too-large');
  assert.equal(compile({ budget: { ...budget, requestsUsed: 'UNKNOWN' } }).code, 'budget-unknown');
  assert.equal(compile({ budget: { ...budget, requestsUsed: Number.MAX_SAFE_INTEGER } }).code, 'overflow');
  assert.equal(compile({ budget: { ...budget, generationsUsed: Number.MAX_SAFE_INTEGER } }).code, 'overflow');
  assert.equal(compile({ budget: { ...budget, generationsUsed: 1 } }).code, 'generations-exceed');
  assert.equal(compile({ budget: { ...budget, requestsUsed: 30, requestLimit: 1000 } }).ok, true);
  const refused = compile({ budget: { ...budget, requestsUsed: 31, requestLimit: 1000 } });
  assert.deepEqual([refused.code, refused.required, refused.available], ['requests-exceed', 81, 80]);
  assert.equal(compile({ budget: { ...budget, requestLimit: 49 } }).code, 'requests-exceed');
});

test('v2 table re-derives schedule, validates counts and checks headroom across every cell', () => {
  const extra = { ...all, profiles: [profile, { ...profile, id: 'offline-two' }] };
  const table = compileScienceCodeToolsShardTableV2(extra);
  assert.equal(table.ok, true, table.detail);
  assert.equal(table.schema, 'science-shard-table-v2');
  assert.equal(verifyScienceShardTable(table), false, 'legacy aggregator must not accept v2 tables');
  assert.deepEqual(table.requestsPerTrial, { S0: 31, M0: 33, FR: 34, CP: 32 });
  assert.deepEqual(table.totals, { cells: 8, trials: 16, shards: 16, paidRequests: 520, maxModelTurns: 520, toolSlots: 480, roleFrames: 40, maxRunRequests: 50 });
  assert.equal(new Set(table.shards.flatMap(s => s.trials)).size, 16);
  assert.deepEqual(compileScienceCodeToolsShardTableV2(extra), table);
  assert.equal(verifyScienceCodeToolsShardTableV2(JSON.parse(JSON.stringify(table))), true);
  const { tableSha256, ...forged } = structuredClone(table);
  assert.equal(sha(canonical(forged)), tableSha256);
  forged.shards[0].plannedPaidRequests--;
  assert.equal(verifyScienceCodeToolsShardTableV2({ ...forged, tableSha256: sha(canonical(forged)) }), false);
  assert.equal(compileScienceCodeToolsShardTableV2({ ...all, structures: ['S0', 'FR', 'FR'] }).code, 'table');
  assert.equal(compileScienceCodeToolsShardTableV2({ ...all, profiles: Array(1) }).code, 'table');
  assert.equal(compileScienceCodeToolsShardTableV2({ ...all, runUnit: 'profile-repetition' }).code, 'protocol');
  assert.equal(compileScienceCodeToolsShardTableV2({ ...all, perRunRequestCeiling: 49 }).code, 'run-ceiling');
  assert.equal(compileScienceCodeToolsShardTableV2({ ...all, perRunRequestCeiling: 1000, orchestrationReserve: 47 }).code, 'run-ceiling');
  assert.equal(compileScienceCodeToolsShardTableV2({ ...all, orchestrationReserve: 46 }).totals.maxRunRequests, 80);
  assert.equal(compileScienceCodeToolsShardTableV2({ ...all, repetitions: Number.MAX_SAFE_INTEGER }).code, 'overflow');
  assert.equal(compileScienceCodeToolsShardTableV2({ ...all, repetitions: 30_000 }).code, 'table-too-large');
  assert.equal(compileScienceCodeToolsShardTableV2({ ...all, orchestrationReserve: Number.MAX_SAFE_INTEGER }).code, 'overflow');
  const shard = table.shards.find(s => s.repetition === 2 && s.structure === 'FR');
  const compile = (b, index = shard.index) => compileScienceCodeToolsShardPlanV2(table, index, [packet, schema], b);
  const plan = compile({ ...budget, requestsUsed: 30 });
  assert.equal(plan.ok, true, plan.detail);
  assert.equal(plan.approvalId, shard.approvalId);
  assert.equal(plan.trialId, shard.trials[0]);
  assert.equal(plan.shard.tableSha256, table.tableSha256);
  assert.equal(compile({ ...budget, requestsUsed: 31 }).code, 'requests-exceed');
  assert.equal(compile({ ...budget, goalHeadroomRequests: 15 }).code, 'budget');
  assert.equal(compile(budget, 0).code, 'shard');
});

const auth = { profile: 'campaign-python-v1', imageId: `sha256:${'a'.repeat(64)}`, planPath: 'work/plan.json', runnerPath: 'work/run.py',
  offlineTestPath: 'work/test.py', paidApproval: 'required', limits: { jobs: 1, jobTimeoutMs: 600_000, memoryMiB: 512, pids: 128, scratchMiB: 64,
    inputBytes: 10_000, outputBytes: 10_000, campaignRequests: 80, outputTokensPerRequest: 8192, campaignConcurrency: 1, trials: 1 } };
const allowed = [auth.planPath, auth.runnerPath, auth.offlineTestPath, task.packetPath, task.answerSchemaPath, 'public.txt'];
test('policy parses only explicit v2 declarations and rejects legacy or host authority fields in them', () => {
  const { budget: _budget, sources: _sources, ...decl } = base;
  const requestPlan = { ...decl, goalHeadroomRequests: 16, generationLimit: 1, plannedGenerations: 1 };
  assert.deepEqual(parseGoalExecutionAuthority({ ...auth, requestPlan }, allowed).requestPlan, requestPlan);
  assert.equal(Object.isFrozen(parseGoalExecutionAuthority({ ...auth, requestPlan }, allowed).requestPlan.task), true);
  for (const extra of [{ kind: 'bad' }, { kind: undefined }, { dockerPath: '/host' }, { mode: 'scientific' }, { roles: [] },
    { task: { ...task, answerSchemaPath: 'outside.json' } }, { approvalId: 'smoke:1' }, { limits: { ...limits, extra: 10 } },
    { shard: { tableId: 'bad', index: 5, count: 1, repetition: 1, tableSha256: 'a'.repeat(64) } }]) {
    assert.throws(() => parseGoalExecutionAuthority({ ...auth, requestPlan: { ...requestPlan, ...extra } }, allowed));
  }
  assert.throws(() => parseGoalExecutionAuthority({ ...auth, mode: 'offline-only', requestPlan }, allowed), /offline-only/);
  assert.equal(Object.hasOwn(parseGoalExecutionAuthority(auth, allowed), 'requestPlan'), false);
});

test('B100 requires an explicit budget, inline wire reserve, a 1M total window and live Root headroom', () => {
  const b100 = { ...limits, toolBudget: 100, maxContextBytes: SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES,
    maxToolResultBytes: SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES, maxContextTokens: 936_000, maxOutputTokens: 64_000 };
  const compile = (l, b = { ...budget, requestLimit: 150 }) => compileScienceCodeToolsPlanV2({ ...base, structure: 'S0', limits: l, budget: b });
  const plan = compile(b100);
  assert.equal(plan.ok, true, plan.detail);
  assert.equal(plan.totals.maxModelTurns, 101);
  assert.equal(compile({ ...b100, toolBudget: 99 }).code, 'protocol');
  assert.equal(compile({ ...b100, maxContextTokens: 936_001 }).code, 'protocol');
  assert.equal(compile({ ...b100, maxContextBytes: 6 * 1024 * 1024 }).code, 'context-too-large');
  assert.equal(compile(b100, { ...budget, requestLimit: 150, requestsUsed: 34 }).code, 'requests-exceed');
  const { sources: _sources, budget: _budget, ...decl } = base;
  const requestPlan = { ...decl, structure: 'S0', limits: b100, goalHeadroomRequests: 16, generationLimit: 1, plannedGenerations: 1 };
  const execution = { ...auth, limits: { ...auth.limits, jobTimeoutMs: SCIENCE_CODE_TOOLS_B100_JOB_MS }, requestPlan };
  assert.equal(parseGoalExecutionAuthority(execution, allowed).limits.jobTimeoutMs, SCIENCE_CODE_TOOLS_B100_JOB_MS);
  assert.throws(() => parseGoalExecutionAuthority({ ...execution, limits: { ...execution.limits, jobTimeoutMs: SCIENCE_CODE_TOOLS_B100_JOB_MS + 1 } }, allowed), /jobTimeoutMs/);
  assert.throws(() => parseGoalExecutionAuthority({ ...execution, requestPlan: { ...requestPlan, limits } }, allowed), /jobTimeoutMs/);
});

test('v1 research declaration, frame bytes and whole-plan/table hashes match HEAD 3fa5861', () => {
  const frozen = source('public.txt', 'public research: 한글\n');
  const decl = { mode: 'scientific', approvalId: 'research-approval', seed: 7, maxPromptBytes: 65536, maxHandoffBytesPerEdge: 4096,
    profiles: [profile], structures: ['FR'], repetitions: 1, tasks: [{ id: 'research', kind: 'file-bundle', paths: [frozen.path] }],
    sources: [{ path: frozen.path, sha256: frozen.sha256 }], goalHeadroomRequests: 16, generationLimit: 1, plannedGenerations: 1 };
  assert.deepEqual(parseGoalExecutionAuthority({ ...auth, requestPlan: decl }, allowed).requestPlan, decl);
  const plan = compileScienceRequestPlanV1({ ...decl, sources: [frozen], budget });
  assert.equal(plan.planSha256, 'f1f6440b050c1a8d5dc21cc9a5e77091456cd197436385bd3c1ed120e52d8509');
  assert.equal(sha(JSON.stringify(plan)), '58ceee6185edf9755a7db4d024f55621f813a45e05212408209ffb5cc2c13a3c');
  assert.equal(plan.frames[0].prompt.sha256, '4ee2530da9e1029e0c29532a74e1a22b06ddac71124251e510675a362799dc7c');
  const table = compileScienceShardTableV1({ tableId: 'research', profiles: [profile], taskIds: ['research'], structures: ['FR'],
    repetitions: 1, seed: 7, perRunRequestCeiling: 80, orchestrationReserve: 16 });
  assert.equal(table.tableSha256, '2b2b883f96b405b5889579b959809dc6125a35fff7219f55e78cf809217625f8');
  assert.equal(sha(JSON.stringify(table)), '4cbe00a388b8d50ae226683c8e33b72ab3fd136b689b2ea2cfdbc0d574a0728b');
});
