// NONAUTHORITY diagnostics: AggregateError members/cause are DATA only; UNKNOWN stays UNKNOWN, no retry.
import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeGoalHostWorkError, goalHostWorkBlockedMessage, GOAL_HOST_WORK_ERROR_MAX } from '../../.tmp/unit/goal-host-work.js';

test('AggregateError members and nested cause are kept in order, sanitized and capped', () => {
  const root = new Error('GOAL_SDK_METADATA_WORKER_UNKNOWN', { cause: new Error('inner ANTHROPIC_API_KEY=sk-ant-abcdefghijk at /private/tmp/ge-x/ws') });
  const cleanup = new Error('GOAL_OFFLINE_OWNED_CLEANUP_UNRESOLVED');
  const text = sanitizeGoalHostWorkError(new AggregateError([root, cleanup], 'Goal offline actual owned cleanup unresolved; no retry'));
  assert.match(text, /^AggregateError: Goal offline actual owned cleanup unresolved; no retry/);
  const a = text.indexOf('GOAL_SDK_METADATA_WORKER_UNKNOWN'), b = text.indexOf('inner'), c = text.indexOf('GOAL_OFFLINE_OWNED_CLEANUP_UNRESOLVED');
  assert.ok(a > 0 && b > a && c > b, text);
  for (const leaked of ['sk-ant', 'private/tmp/ge-x']) assert.ok(!text.includes(leaked), `leaked ${leaked}: ${text}`);
  assert.ok(goalHostWorkBlockedMessage({ phase: 'unknown', error: text }).includes('GOAL_OFFLINE_OWNED_CLEANUP_UNRESOLVED'));
});

test('member expansion is bounded (count, depth, cycles, hostile getters)', () => {
  const many = new AggregateError(Array.from({ length: 50 }, (_, i) => new Error(`member-${i} ${'y'.repeat(300)}`)), 'outer');
  const text = sanitizeGoalHostWorkError(many);
  assert.ok(text.length <= GOAL_HOST_WORK_ERROR_MAX);
  assert.ok(text.includes('member-0') && !text.includes('member-49'));
  const cyclic = new Error('loop'); cyclic.cause = cyclic;
  assert.equal(typeof sanitizeGoalHostWorkError(new AggregateError([cyclic], 'c')), 'string');
  const hostile = new AggregateError([], 'h'); Object.defineProperty(hostile, 'errors', { get() { throw new Error('trap'); } });
  assert.match(sanitizeGoalHostWorkError(hostile), /^AggregateError: h/);
  assert.equal(sanitizeGoalHostWorkError(new Error('plain')), 'Error: plain');
});

test('fixed UPPER_SNAKE diagnostic codes survive; token-like runs are still redacted', () => {
  const text = sanitizeGoalHostWorkError(new Error('GOAL_OFFLINE_OWNED_CLEANUP_UNRESOLVED ' + 'Q'.repeat(40) + ' abcdEFGHijklMNOPqrstUVWXyz012345 AKIAABCDEFGHIJKLMNOPQRST'));
  assert.ok(text.includes('GOAL_OFFLINE_OWNED_CLEANUP_UNRESOLVED'), text);
  for (const leaked of ['QQQQQQQQQQQQQQQQQQQQQQQQ', 'abcdEFGHijkl', 'AKIAABCDEFGH']) assert.ok(!text.includes(leaked), `leaked ${leaked}: ${text}`);
});
