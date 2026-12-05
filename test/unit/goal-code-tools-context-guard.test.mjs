import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { codeToolsGuardTokens } from '../../.tmp/unit/goal-execution-code-tools-codec.js';
import { codeToolsLivePayload } from '../../.tmp/unit/goal-execution-code-tools-live.js';
import { codeToolsConsentLines } from '../../.tmp/unit/goal-execution-code-tools-contract.js';
import { compileScienceCodeToolsPlanV2, SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES, SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES,
  SCIENCE_CODE_TOOLS_USAGE_DELTA, SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { CODE_TOOLS_07H_ROOT } from '../../tools/release/code-tools-07h-fixtures.mjs';

// The B100 limits of code-main-07h-b100-01 (tools/release/prepare-goal-codetools.mjs LIMITS + B100 overrides).
const b100 = { maxContextBytes: SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES, maxInitialContextBytes: 147_456, maxContextTokens: 936_000,
  maxHandoffBytesPerEdge: 65_536, maxAssistantToolBytes: 409_600, maxToolResultBytes: SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES,
  framingReserveBytes: 16_384, maxOutputTokens: 64_000, maxRoleOutputBytes: 262_144, toolBudget: 100 };
const delta = { ...b100, contextEstimate: SCIENCE_CODE_TOOLS_USAGE_DELTA };
const R = SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS;

test('default plans keep the whole-wire 1-byte-1-token guard; usage-delta uses provider tokens plus new bytes', () => {
  const known = { tokens: 280_000, bytesEstimate: 900_000 };
  // b100-01 shard 5 stopped here: ~920k estimated bytes although the provider reported ~280k prompt tokens.
  assert.equal(codeToolsGuardTokens(b100, 925_000), 941_384);
  assert.equal(codeToolsGuardTokens(b100, 925_000, known), 941_384, 'default plans ignore provider usage');
  assert.ok(codeToolsGuardTokens(b100, 925_000, known) > b100.maxContextTokens);
  // (a) bytes over the cap, known tokens + delta under it: proceeds.
  assert.equal(codeToolsGuardTokens(delta, 925_000, known), 280_000 + 25_000 + R);
  assert.ok(codeToolsGuardTokens(delta, 925_000, known) <= delta.maxContextTokens);
  assert.equal(codeToolsGuardTokens(delta, 2_400_000, known), 280_000 + 1_500_000 + R, 'every new byte still counts as a token');
  // (b) known tokens + delta over the cap: stops.
  assert.ok(codeToolsGuardTokens(delta, 3_000_000, { tokens: 900_000, bytesEstimate: 2_990_000 }) > delta.maxContextTokens);
  // Turn 0 of a role and a shrinking wire: never more permissive than the byte figure, never a negative delta.
  assert.equal(codeToolsGuardTokens(delta, 50_000), 66_384);
  assert.equal(codeToolsGuardTokens(delta, 50_000, { tokens: 400_000, bytesEstimate: 60_000 }), 66_384);
  assert.equal(codeToolsGuardTokens(delta, 900_000, { tokens: 200_000, bytesEstimate: 950_000 }), 200_000 + R);
});

test('the estimator is plan-bound: only B100 plans accept usage-delta-v1, unknown values are refused, hashes change', () => {
  const sha = b => createHash('sha256').update(b).digest('hex');
  const source = (path, text) => ({ path, sha256: sha(text), bytes: Buffer.from(text) });
  const packet = source('work/packet.json', '{"task":"t"}\n'), schema = source('work/answer.json', '{"type":"object"}');
  const base = { kind: 'code-tools-v1', resultRule: 'code-tools-trial-terminal-v1', retentionRule: 'goal-paid-tools-v1', approvalId: 'code-approval',
    profile: { id: 'sonnet55-high', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'high' },
    task: { id: 'public-code', kind: 'code-packet', packetPath: packet.path, packetSha256: packet.sha256, answerSchemaPath: schema.path,
      answerSchemaSha256: schema.sha256, candidateManifestSha256: 'a'.repeat(64) },
    sources: [packet, schema], structure: 'S0',
    budget: { requestLimit: 150, requestsUsed: 0, goalHeadroomRequests: 16, generationLimit: 1, generationsUsed: 0, plannedGenerations: 1 } };
  const compile = limits => compileScienceCodeToolsPlanV2({ ...base, limits });
  const plain = compile(b100), opted = compile(delta);
  assert.equal(plain.ok, true, plain.detail);
  assert.equal(opted.ok, true, opted.detail);
  assert.equal(Object.hasOwn(plain.limits, 'contextEstimate'), false);
  assert.equal(opted.limits.contextEstimate, SCIENCE_CODE_TOOLS_USAGE_DELTA);
  assert.notEqual(opted.planSha256, plain.planSha256);
  assert.equal(compile({ ...b100, contextEstimate: 'usage-delta-v2' }).code, 'protocol');
  assert.equal(compile({ ...b100, contextEstimate: 'bytes' }).code, 'protocol');
  const { toolBudget: _t, ...b30 } = delta;
  assert.equal(compile(b30).code, 'protocol');
});

test('live payload hook checks the frame figure for usage-delta plans and the body estimate otherwise', () => {
  const profile = { id: 'sonnet55-high', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'high' };
  const big = 'x'.repeat(960_000); // ~960k estimated bytes: over 936k with or without the framing reserve
  const body = { model: profile.model, max_tokens: 64_000, stream: true, system: [], thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: 'high' }, messages: [{ role: 'user', content: big }] };
  assert.throws(() => codeToolsLivePayload(structuredClone(body), { profile, limits: b100 }, false), /CONTEXT_CAP/);
  assert.throws(() => codeToolsLivePayload(structuredClone(body), { profile, limits: b100 }, false, 300_000), /CONTEXT_CAP/, 'default plans ignore inputTokens');
  assert.deepEqual(codeToolsLivePayload(structuredClone(body), { profile, limits: delta }, false, 300_000), body);
  for (const bad of [undefined, -1, 1.5, 936_001, Number.NaN])
    assert.throws(() => codeToolsLivePayload(structuredClone(body), { profile, limits: delta }, false, bad), /CONTEXT_CAP/, String(bad));
  // The byte cap is unchanged for usage-delta plans.
  const huge = { ...body, messages: [{ role: 'user', content: 'y'.repeat(SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES) }] };
  assert.throws(() => codeToolsLivePayload(huge, { profile, limits: delta }, false, 300_000), /CONTEXT_CAP/);
});

test('consent names the usage-delta guard only for plans that opt in', () => {
  const lines = limits => codeToolsConsentLines({ kind: 'code-tools-v1', resultRule: 'code-tools-trial-terminal-v1', retentionRule: 'goal-paid-tools-v1',
    limits, structure: 'S0' }).join('\n');
  assert.doesNotMatch(lines(b100), /usage-delta/);
  assert.match(lines(delta), new RegExp(`Context guard ${SCIENCE_CODE_TOOLS_USAGE_DELTA}: .*${R} reserve`));
});

test('B100 rerun table: three S0 trials replacing b100-01 shards 4, 5, 8 with only the guard and identity changed',
  { skip: !existsSync(join(CODE_TOOLS_07H_ROOT, 'runtime/inputs/packet-B100.json')) }, async () => {
    const prepare = await import('../../tools/release/prepare-goal-codetools.mjs');
    const rerun = prepare.buildPilot(prepare.B100_RERUN_CONFIG), original = prepare.buildPilot(prepare.B100_CONFIG);
    assert.equal(rerun.table.tableId, 'code-main-07h-b100-02');
    assert.deepEqual(rerun.table.shards.map(s => [s.profileId, s.structure, s.toolSlots, s.maxModelTurns]),
      [['opus55-high', 'S0', 100, 101], ['sonnet55-high', 'S0', 100, 101], ['sonnet55-high-2', 'S0', 100, 101]]);
    assert.deepEqual(rerun.table.profiles.map(p => [p.model, p.effort]), [['claude-opus-5-5', 'high'], ['claude-sonnet-5-5', 'high'], ['claude-sonnet-5-5', 'high']]);
    const { contextEstimate, ...rest } = rerun.table.limits;
    assert.equal(contextEstimate, SCIENCE_CODE_TOOLS_USAGE_DELTA);
    assert.deepEqual(rest, original.table.limits);
    assert.equal(rerun.table.perRunRequestCeiling, original.table.perRunRequestCeiling);
    assert.equal(rerun.table.orchestrationReserve, original.table.orchestrationReserve);
    for (const [rel, bytes] of rerun.files) if (rel.startsWith('07h/')) assert.ok(original.files.get(rel)?.equals(bytes), rel);
    assert.equal(original.table.tableSha256, 'ab2d0f2e69c1436c7056c997644bf147e77f30382d495e643817f917ffc4b5f5', 'b100-01 bytes unchanged');
    const c = rerun.cost;
    assert.deepEqual(c.perShard.map(r => r.b100Shard), [4, 5, 8]);
    assert.ok(c.expected.lowUsd > 5 && c.expected.lowUsd < c.expected.totalUsd && c.expected.totalUsd < prepare.B100_RERUN_CONFIG.stopLineUsd);
    assert.equal(c.recommendedStopLineUsd, 40);
  });
