import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalCampaignContextEstimateRefusal } from '../../.tmp/unit/goal-campaign.js';
import { fileURLToPath } from 'node:url';
import { codeToolsBodyBaseline, codeToolsBodyGuardTokens, codeToolsGuardTokens } from '../../.tmp/unit/goal-execution-code-tools-guard.js';
import { codeToolsLiveModel, codeToolsLivePayload } from '../../.tmp/unit/goal-execution-code-tools-live.js';
import { codeToolsConsentLines } from '../../.tmp/unit/goal-execution-code-tools-contract.js';
import { compileScienceCodeToolsPlanV2, SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES, SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES,
  SCIENCE_CODE_TOOLS_USAGE_DELTA, SCIENCE_CODE_TOOLS_USAGE_DELTA_V2, SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { CODE_TOOLS_07H_ROOT } from '../../tools/release/code-tools-07h-fixtures.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');
// The B100 limits of code-main-07h-b100-01 (tools/release/prepare-goal-codetools.mjs LIMITS + B100 overrides).
const b100 = { maxContextBytes: SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES, maxInitialContextBytes: 147_456, maxContextTokens: 936_000,
  maxHandoffBytesPerEdge: 65_536, maxAssistantToolBytes: 409_600, maxToolResultBytes: SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES,
  framingReserveBytes: 16_384, maxOutputTokens: 64_000, maxRoleOutputBytes: 262_144, toolBudget: 100 };
const v1 = { ...b100, contextEstimate: SCIENCE_CODE_TOOLS_USAGE_DELTA };
const v2 = { ...b100, contextEstimate: SCIENCE_CODE_TOOLS_USAGE_DELTA_V2 };
const R = SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS;
const profile = { id: 'sonnet55-high', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'high' };
const body = (messages, extra = {}) => ({ model: profile.model, max_tokens: 64_000, stream: true, system: [{ type: 'text', text: 'sys' }],
  thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'high' }, messages, ...extra });
const user = text => ({ role: 'user', content: [{ type: 'text', text }] });

test('frame figure: default plans count the whole wire; usage-delta plans use provider tokens plus new bytes', () => {
  const known = { tokens: 280_000, bytesEstimate: 900_000 };
  // b100-01 shard 5 stopped here: ~920k estimated bytes although the provider reported ~280k prompt tokens.
  assert.equal(codeToolsGuardTokens(b100, 925_000), 941_384);
  assert.equal(codeToolsGuardTokens(b100, 925_000, known), 941_384, 'default plans ignore provider usage');
  for (const l of [v1, v2]) {
    assert.equal(codeToolsGuardTokens(l, 925_000, known), 280_000 + 25_000 + R);
    assert.equal(codeToolsGuardTokens(l, 2_400_000, known), 280_000 + 1_500_000 + R, 'every new byte still counts as a token');
    assert.ok(codeToolsGuardTokens(l, 3_000_000, { tokens: 900_000, bytesEstimate: 2_990_000 }) > l.maxContextTokens);
    assert.equal(codeToolsGuardTokens(l, 50_000), 66_384);
    assert.equal(codeToolsGuardTokens(l, 50_000, { tokens: 400_000, bytesEstimate: 60_000 }), 66_384, 'never above the byte figure');
  }
});

test('body figure (v2): baseline tokens + changed or added parts in full; cache_control moves are free; removals are not credited', () => {
  const big = 'p'.repeat(900_000);
  const prev = body([user(big), user('a'.repeat(1000))], { tools: [{ name: 'sandbox_exec', cache_control: { type: 'ephemeral' } }] });
  const baseline = codeToolsBodyBaseline([prev], 300_000);
  assert.ok(baseline);
  const full = p => codeToolsBodyGuardTokens(b100, p);
  // Appended message: charged in full on top of the provider figure.
  const appended = body([user(big), user('a'.repeat(1000)), user('b'.repeat(20_000))], { tools: prev.tools });
  const add = codeToolsBodyGuardTokens(v2, appended, baseline);
  assert.ok(add > 300_000 + 20_000 + R && add < 300_000 + 20_200 + R, String(add));
  assert.ok(full(appended) > 936_000, 'the whole-body figure would refuse this body');
  assert.equal(codeToolsBodyGuardTokens(v1, appended, baseline), full(appended), 'v1 never uses a body baseline');
  assert.equal(codeToolsBodyGuardTokens(v2, appended), full(appended), 'no baseline: whole body');
  // Replaced earlier content: everything from the first differing message is charged.
  const replaced = body([user(big + 'x'), user('a'.repeat(1000)), user('b')], { tools: prev.tools });
  assert.equal(codeToolsBodyGuardTokens(v2, replaced, baseline), full(replaced));
  // A changed top-level field (system, metadata, re-added tools) is charged in full.
  const system = body([user(big), user('a'.repeat(1000))], { tools: prev.tools, system: [{ type: 'text', text: 's'.repeat(50_000) }] });
  assert.ok(codeToolsBodyGuardTokens(v2, system, baseline) >= 300_000 + 50_000 + R);
  // cache_control moved to the newest block: not content, not charged.
  const moved = structuredClone(appended);
  moved.messages[2].content[0].cache_control = { type: 'ephemeral' };
  assert.equal(codeToolsBodyGuardTokens(v2, moved, baseline), add);
  // Dropping tools/tool_choice for the final turn costs nothing extra.
  const { tools: _t, ...noTools } = appended;
  assert.ok(codeToolsBodyGuardTokens(v2, noTools, baseline) <= add);
  // Two different bodies inside one stream call: the usage cannot be attributed, so no baseline.
  assert.equal(codeToolsBodyBaseline([prev, { ...prev, metadata: { user_id: 'other-account' } }], 300_000), undefined);
  assert.equal(codeToolsBodyBaseline([prev, structuredClone(prev)], 300_000)?.tokens, 300_000);
  assert.equal(codeToolsBodyBaseline([prev], -1), undefined);
  // R2-01: only breakpoints at holder paths are free. A "cache_control" key inside tool data is content: charged and compared.
  const call = input => ({ role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'sandbox_exec', input }] });
  const withData = body([user(big), call({ command: 'ls', cache_control: 'a' })]);
  const dataBase = codeToolsBodyBaseline([withData], 300_000);
  const changedData = body([user(big), call({ command: 'ls', cache_control: 'b'.repeat(40_000) })]);
  assert.ok(codeToolsBodyGuardTokens(v2, changedData, dataBase) >= 300_000 + 40_000 + R);
  assert.equal(codeToolsBodyBaseline([withData, body([user(big), call({ command: 'ls', cache_control: 'c' })])], 300_000), undefined);
  // Key order is kept: a reordered object is a change, charged, not silently equal.
  const reordered = body([user(big), call({ cache_control: 'a', command: 'ls' })]);
  assert.ok(codeToolsBodyGuardTokens(v2, reordered, dataBase) > 300_000 + R);
});

test('the estimator is plan-bound: v1 only on B100 (kept for the consumed kit), v2 on inline plans, unknown values refused', () => {
  const source = (path, text) => ({ path, sha256: sha(text), bytes: Buffer.from(text) });
  const packet = source('work/packet.json', '{"task":"t"}\n'), schema = source('work/answer.json', '{"type":"object"}');
  const base = { kind: 'code-tools-v1', resultRule: 'code-tools-trial-terminal-v1', retentionRule: 'goal-paid-tools-v1', approvalId: 'code-approval',
    profile, task: { id: 'public-code', kind: 'code-packet', packetPath: packet.path, packetSha256: packet.sha256, answerSchemaPath: schema.path,
      answerSchemaSha256: schema.sha256, candidateManifestSha256: 'a'.repeat(64) },
    sources: [packet, schema], structure: 'S0',
    budget: { requestLimit: 150, requestsUsed: 0, goalHeadroomRequests: 16, generationLimit: 1, generationsUsed: 0, plannedGenerations: 1 } };
  const compile = limits => compileScienceCodeToolsPlanV2({ ...base, limits });
  const plain = compile(b100);
  assert.equal(plain.ok, true, plain.detail);
  assert.equal(Object.hasOwn(plain.limits, 'contextEstimate'), false);
  for (const l of [v1, v2]) {
    const opted = compile(l);
    assert.equal(opted.ok, true, opted.detail);
    assert.equal(opted.limits.contextEstimate, l.contextEstimate);
    assert.notEqual(opted.planSha256, plain.planSha256);
  }
  for (const bad of ['usage-delta-v3', 'bytes']) assert.equal(compile({ ...b100, contextEstimate: bad }).code, 'protocol');
  const { toolBudget: _t, ...b30inline } = b100;
  const inline = { ...b30inline, maxContextBytes: 6 * 1024 * 1024, maxContextTokens: 200_000 };
  const b30 = l => compileScienceCodeToolsPlanV2({ ...base, budget: { ...base.budget, requestLimit: 80 }, limits: l });
  assert.equal(b30(inline).ok, true, b30(inline).detail);
  assert.equal(b30({ ...inline, contextEstimate: SCIENCE_CODE_TOOLS_USAGE_DELTA_V2 }).ok, true);
  assert.equal(b30({ ...inline, contextEstimate: SCIENCE_CODE_TOOLS_USAGE_DELTA }).code, 'protocol', 'v1 stays B100-only');
  assert.equal(b30({ ...inline, maxToolResultBytes: 1024, maxContextBytes: 512 * 1024, contextEstimate: SCIENCE_CODE_TOOLS_USAGE_DELTA_V2 }).code, 'protocol',
    'v2 needs an inline plan');
});

test('live payload hook: v1 is retired; v2 bounds the provider body itself, not the frame figure', () => {
  const big = 'x'.repeat(960_000); // ~960k estimated bytes: over 936k with or without the framing reserve
  const one = body([user(big)]);
  assert.throws(() => codeToolsLivePayload(structuredClone(one), { profile, limits: b100 }, false), /CONTEXT_CAP/);
  assert.throws(() => codeToolsLivePayload(structuredClone(one), { profile, limits: b100 }, false, 300_000), /CONTEXT_CAP/, 'default plans ignore inputTokens');
  assert.throws(() => codeToolsLivePayload(structuredClone(one), { profile, limits: v1 }, false, 300_000), /CONTEXT_ESTIMATE_RETIRED/);
  // R1-01: a small frame figure no longer admits a large body; without a baseline the whole body counts.
  assert.throws(() => codeToolsLivePayload(structuredClone(one), { profile, limits: v2 }, false, 300_000), /CONTEXT_CAP/);
  const prev = body([user(big)]), baseline = codeToolsBodyBaseline([prev], 290_000);
  const next = body([user(big), user('y'.repeat(5000))]);
  assert.deepEqual(codeToolsLivePayload(structuredClone(next), { profile, limits: v2 }, false, 300_000, baseline), next);
  // Shape-preserving growth the frame does not see: 60k more text in an earlier block is charged and refused.
  const grown = body([user(big + 'z'.repeat(60_000)), user('y'.repeat(5000))]);
  assert.throws(() => codeToolsLivePayload(structuredClone(grown), { profile, limits: v2 }, false, 300_000, baseline), /CONTEXT_CAP/);
  const extra = body([user(big), user('y'.repeat(5000)), user('w'.repeat(650_000))]);
  assert.throws(() => codeToolsLivePayload(structuredClone(extra), { profile, limits: v2 }, false, 300_000, baseline), /CONTEXT_CAP/);
  // The frame figure is still required and still checked.
  for (const bad of [undefined, -1, 1.5, 936_001, Number.NaN])
    assert.throws(() => codeToolsLivePayload(structuredClone(next), { profile, limits: v2 }, false, bad, baseline), /CONTEXT_CAP/, String(bad));
  const huge = body([user('y'.repeat(SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES))]);
  assert.throws(() => codeToolsLivePayload(huge, { profile, limits: v2 }, false, 300_000, codeToolsBodyBaseline([huge], 1)), /CONTEXT_CAP/, 'byte cap unchanged');
});

test('live model: a body baseline carries only to the next turn of the same role, from a known call with one body shape', async () => {
  const plan = { profile, limits: { ...v2, maxContextTokens: 60_000, framingReserveBytes: 2048 } };
  const wire = JSON.stringify({ toolChoice: 'none', systemPrompt: 's', messages: [{ role: 'user', content: 'p', timestamp: 1 }] });
  const usage = { input: 100, output: 20, cacheRead: 5, cacheWrite: 7 };
  const p = 'p'.repeat(50_000), small = body([user(p)]), grown = body([user(p), user('q'.repeat(9_000))]); // grown: ~61k as a whole body
  const run = async (steps, lane = (_i, onPayload, b) => onPayload(structuredClone(b))) => {
    const out = [], model = codeToolsLiveModel(plan, async ({ onPayload }) => {
      const step = steps[out.length];
      try { for (const b of step.bodies) lane(out.length, onPayload, b); } catch (e) { out.push(String(e.message)); return { status: 'UNKNOWN', record: {} }; }
      out.push('known'); return { status: 'completed', message: {}, record: { usage } };
    });
    for (const step of steps) await model({ id: `r${out.length}`, contextSha256: sha(wire), frame: step.frame, turn: step.turn, wire,
      signal: new AbortController().signal, inputTokens: 1000 }, new Map());
    return out;
  };
  const S = { frame: 0, turn: 0, bodies: [small] };
  assert.deepEqual(await run([S, { frame: 0, turn: 1, bodies: [grown] }]), ['known', 'known']);
  assert.deepEqual(await run([S, { frame: 1, turn: 1, bodies: [grown] }]), ['known', 'GOAL_CODE_TOOLS_LIVE_CONTEXT_CAP'], 'another role');
  assert.deepEqual(await run([S, { frame: 0, turn: 2, bodies: [grown] }]), ['known', 'GOAL_CODE_TOOLS_LIVE_CONTEXT_CAP'], 'a turn gap');
  assert.deepEqual(await run([{ ...S, bodies: [small, { ...small, metadata: { user_id: 'b' } }] }, { frame: 0, turn: 1, bodies: [grown] }]),
    ['known', 'GOAL_CODE_TOOLS_LIVE_CONTEXT_CAP'], 'two body shapes in one call');
  await assert.rejects(codeToolsLiveModel({ profile, limits: v1 }, async () => assert.fail('no lane'))({ id: 'r', contextSha256: sha(wire), frame: 0,
    turn: 0, wire, signal: new AbortController().signal, inputTokens: 1 }, new Map()), /CONTEXT_ESTIMATE_RETIRED/);
});

test('consent: v1 keeps its sealed line; v2 describes an estimate over provider body parts and cached input', () => {
  const lines = limits => codeToolsConsentLines({ kind: 'code-tools-v1', resultRule: 'code-tools-trial-terminal-v1', retentionRule: 'goal-paid-tools-v1',
    limits, structure: 'S0' }).join('\n');
  assert.doesNotMatch(lines(b100), /usage-delta/);
  assert.match(lines(v1), new RegExp(`Context guard ${SCIENCE_CODE_TOOLS_USAGE_DELTA}: .*${R} reserve`));
  const text = lines(v2);
  assert.doesNotMatch(text, /usage-delta-v1/);
  assert.match(text, /usage-delta-v2 \(an estimate, not a provider count\)/);
  assert.match(text, /input \+ cache-read \+ cache-write \+ output/);
  assert.match(text, /Every rebuilt body is checked before send/);
});

test('R1-04: the codec module (offline context-format fingerprint) is byte-identical to e52d7b6', () => {
  // R2-05: a pinned digest, so the check is meaningful without git history too.
  const root = fileURLToPath(new URL('../../', import.meta.url));
  assert.equal(sha(readFileSync(join(root, 'src/goal-execution-code-tools-codec.ts'))), '755cc4f998353ea436bcd482b2eaed880b8d37cca0d25ee17fbb6c30191c8659');
});

test('paid campaigns refuse every context estimate except the default; read-only verification is unaffected', () => {
  assert.equal(goalCampaignContextEstimateRefusal(undefined), null);
  assert.equal(goalCampaignContextEstimateRefusal(b100), null);
  assert.match(goalCampaignContextEstimateRefusal(v1), /usage-delta-v1 is retired/);
  assert.match(goalCampaignContextEstimateRefusal(v2), /usage-delta-v2 is not a verified provider-token bound/);
  assert.match(goalCampaignContextEstimateRefusal({ contextEstimate: 'x' }), /unknown context estimate/);
});

test('B100 rerun table: three S0 trials replacing b100-01 shards 4, 5, 8 with only the guard and identity changed',
  { skip: !existsSync(join(CODE_TOOLS_07H_ROOT, 'runtime/inputs/packet-B100.json')) }, async () => {
    const prepare = await import('../../tools/release/prepare-goal-codetools.mjs');
    const rerun = prepare.buildPilot(prepare.B100_RERUN_CONFIG), original = prepare.buildPilot(prepare.B100_CONFIG);
    assert.equal(rerun.table.tableId, 'code-main-07h-b100-02');
    assert.equal(rerun.table.tableSha256, '9bfd7de9b917c8b95bb26889ba631b9ad3a2bf6866a54db741a675e390c36195', 'consumed b100-02 kit unchanged');
    assert.deepEqual(rerun.table.shards.map(s => [s.profileId, s.structure, s.toolSlots, s.maxModelTurns]),
      [['opus55-high', 'S0', 100, 101], ['sonnet55-high', 'S0', 100, 101], ['sonnet55-high-2', 'S0', 100, 101]]);
    const { contextEstimate, ...rest } = rerun.table.limits;
    assert.equal(contextEstimate, SCIENCE_CODE_TOOLS_USAGE_DELTA);
    assert.deepEqual(rest, original.table.limits);
    for (const [rel, bytes] of rerun.files) if (rel.startsWith('07h/')) assert.ok(original.files.get(rel)?.equals(bytes), rel);
    assert.equal(original.table.tableSha256, 'ab2d0f2e69c1436c7056c997644bf147e77f30382d495e643817f917ffc4b5f5', 'b100-01 bytes unchanged');
    assert.deepEqual(rerun.cost.perShard.map(r => r.b100Shard), [4, 5, 8]);
  });
