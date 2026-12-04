import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = process.env.FW_ROOT ?? new URL('../../', import.meta.url).pathname;
const factory = readFileSync(`${root}/src/goal-execution-native-factory.ts`, 'utf8');
const engine = readFileSync(`${root}/src/engine.ts`, 'utf8');
const body = factory.slice(factory.indexOf('function reserveWorkflowGoalPaidNativeFactory'), factory.indexOf('export function reserveWorkflowGoalNativeFactory'));

test('FW engine schedules the exact paid declaration as native work', () => {
  assert.match(engine, /paidExecution = [^;]*mode === undefined[^;]*paidApproval === "required"[^;]*request-benchmark/s);
  assert.match(engine, /nativeExecution = !!generation && \(goalAuthority\.execution\?\.mode === "offline-only" \|\| paidExecution\)/);
});
test('FW phase A reserves without ports; phase B release gate precedes produce at driver entry', () => {
  const gate = body.indexOf('if (!released) fail("PAID_RELEASE_REQUIRED")');
  const produce = body.indexOf('ports = produceWorkflowGoalPaidFixedPorts(lifetime)');
  const driver = body.indexOf('async driver(');
  assert.ok(driver > 0 && gate > driver && produce > gate, 'release gate inside driver entry, before produce');
  assert.ok(produce < body.indexOf('ports.wire', driver), 'produce before any wire');
  assert.equal((body.match(/produceWorkflowGoalPaidFixedPorts\(/g) ?? []).length, 1);
});
test('FW the Goal consent is the only human decision: no paid screen, no approval channel', () => {
  for (const removed of [/presentApproval/, /decideApproval/, /offerApproval/, /PaidExecutionUi/, /goal-execution-paid-exact-approval/, /goal-execution-native-ui/])
    assert.doesNotMatch(factory, removed);
  const release = body.slice(body.indexOf('assertPaidAuthority('), body.indexOf('async driver('));
  assert.match(release, /PAID_RELEASE_REPLACED/, 'one release binding per operation');
  assert.doesNotMatch(release, /ui\.|select\(|custom\(|showGoalConsentDialog/, 'never asks');
});
test('FW paid sources are published (no PAID_SOURCES_NOT_PUBLISHED)', () => {
  assert.doesNotMatch(body, /PAID_SOURCES_NOT_PUBLISHED/);
  assert.match(body, /kind: "host-paid-frames"/);
  assert.match(factory, /schema: "goal-paid-sources-v1"/);
});
test('FW/FX paid view never synthesizes unqualified image/endpoint/cost', () => {
  // FX: qualification now comes from the private sealed-data producer; still no literal synthesis.
  assert.match(factory, /function paidViewQualification\(/);
  assert.doesNotMatch(factory, /imageId: `sha256:/);
});
