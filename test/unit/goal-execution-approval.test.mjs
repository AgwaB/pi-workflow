import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleWidth } from '@earendil-works/pi-tui';
import { parseGoalPaidExecutionView, formatGoalPaidExecutionApproval, GOAL_PAID_APPROVAL_CHOICES } from '../../.tmp/unit/goal-execution-approval.js';
const h = letter => letter.repeat(64);
function view() {
  return {
    schema: 'goal-paid-execution-view-v1', operationId: 'operation', goalName: 'Exact campaign', objective: 'Keep every original criterion',
    definitionHash: h('a'), candidateHash: h('2'), profileHash: h('3'), snapshotHash: h('b'), bundleHash: h('c'), imageId: `sha256:${h('d')}`,
    inputs: [{ path: 'work/PLAN.json', kind: 'candidate', sha256: h('e'), bytes: 12, mode: 0o644 },
      { path: 'notes/reference.md', kind: 'reference', sha256: h('f'), bytes: 15, mode: 0o444 }],
    profiles: [{ id: 'sol-low', provider: 'openai', model: 'gpt-5.6-sol', effort: 'low', wireEffort: 'reasoning.effort=low',
      endpoint: 'https://api.example.test/v1/responses', requestShapeHash: h('1') }],
    cells: [{ id: 'code-s0', task: 'code-task', structure: 'S0', repeats: 3,
      agents: [{ id: 'solver', profileId: 'sol-low', requests: 6, tokens: 1000, tools: 4, seconds: 60 }],
      requestsPerTrial: 6, tokensPerTrial: 1000, toolsPerTrial: 4, secondsPerTrial: 60 }],
    caps: { trials: 3, requests: 18, tokens: 3000, tools: 12, concurrency: 1, remainingGoalRequests: 30, outputBytes: 4096 },
    cost: { kind: 'estimated-risk', estimatedMaximumMicros: 9900, qualification: 'qualified-prices-v1', basis: 'frozen upper token reservation' },
    unknown: 'stop-without-retry',
  };
}

test('paid display validates and freezes data, never approval, and defaults to Cancel', () => {
  const input = view(); const parsed = parseGoalPaidExecutionView(input);
  assert.deepEqual(parsed, input); assert(Object.isFrozen(parsed)); assert(Object.isFrozen(parsed.cells[0].agents[0]));
  input.caps.requests = 999; assert.equal(parsed.caps.requests, 18);
  assert.deepEqual(GOAL_PAID_APPROVAL_CHOICES, ['Cancel', 'Run these trials']);
  assert(!Object.hasOwn(parsed, 'approved'));
});

test('paid display includes exact cells, agent budgets, wire qualification, inputs and honest cost risk', () => {
  const input = view(); const text = formatGoalPaidExecutionApproval(input, 160);
  for (const value of ['code-s0', 'code-task', 'S0', '3 trials × 1 agent', 'Agent solver uses sol-low', '6 requests', '1000 tokens',
    '4 tool operations', '60 seconds', 'openai/gpt-5.6-sol', 'will be sent as: reasoning.effort=low', input.profiles[0].endpoint,
    '18 model requests', '3000 tokens', '12 tool operations', 'concurrency 1', '4096 bytes', '30 requests remain', '$0.0099',
    'NOT a guaranteed invoice cap', 'qualified-prices-v1', 'frozen upper token reservation', 'automatic retry', 'replay of an UNKNOWN request',
    ...input.inputs.flatMap(item => [item.path, item.sha256]), input.definitionHash, input.candidateHash, input.profileHash, input.snapshotHash, input.bundleHash,
    input.imageId, input.profiles[0].requestShapeHash, 'Cancel or Escape sends no paid request']) {
    assert(text.includes(value), value);
  }
  assert(!text.includes('actually sent:'));
  assert(text.includes('credentials may be retrieved only afterwards'));
});

test('narrow paid screens keep every commitment within width, including wide characters', () => {
  const input = view(); input.goalName = '원래  목표'; input.cells[0].task = '어려운 연구 과제';
  for (const width of [20, 40, 80, 120]) {
    const text = formatGoalPaidExecutionApproval(input, width);
    assert(text.split('\n').every(line => visibleWidth(line) <= width), `width ${width}`);
    const flattened = text.replace(/\s/gu, '');
    for (const hash of [input.definitionHash, input.candidateHash, input.profileHash, input.snapshotHash, input.bundleHash, ...input.inputs.map(item => item.sha256)])
      assert(flattened.includes(hash), 'no hidden/truncated hash');
    assert(flattened.includes('어려운연구과제'));
  }
  assert.equal(typeof formatGoalPaidExecutionApproval(input, NaN), 'string');
});

test('untrusted control characters cannot insert new paid headings or terminal escapes', () => {
  const input = view(); input.cells[0].task = 'task\nRun'; input.profiles[0].model = '\u001b[31mmodel\u001b[0m';
  const text = formatGoalPaidExecutionApproval(input, 160);
  assert(text.includes('task\\u000aRun')); assert(!text.includes('\u001b'));
  assert(text.includes('/\\u001b[31mmodel\\u001b[0m; effort'), 'visible exact identifier, not destructive normalization');
});

test('paid display escapes bidi and invisible controls without hiding the exact metadata', () => {
  const input = view(); input.goalName = 'name\u202e\u2066\u0085\u2028';
  const text = formatGoalPaidExecutionApproval(input, 160);
  for (const character of ['\u202e', '\u2066', '\u0085', '\u2028']) {
    assert(!text.includes(character), 'no active invisible formatting control');
    assert(text.includes(`\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`), 'preserve exact metadata as visible escape');
  }
});

test('supplementary and remaining Unicode format controls remain visible exact metadata', () => {
  const input = view(); input.profiles[0].model = 'model\u180e\u{e0061}';
  input.profiles[0].wireEffort = 'reasoning.effort=low\u{e0061}';
  const text = formatGoalPaidExecutionApproval(input, 160);
  for (const character of ['\u180e', '\u{e0061}']) assert(!text.includes(character), 'no remaining raw format control');
  assert(text.includes('model\\u180e\\u{e0061}'), 'exact code-point-aware model identifier');
  assert(text.includes('reasoning.effort=low\\u{e0061}'), 'exact qualified wire setting');
});

test('R2: literal escape text cannot impersonate exact control or supplementary metadata', () => {
  for (const [character, escaped] of [['\u034f', '\\u034f'], ['\u{e0061}', '\\u{e0061}'], ['\n', '\\u000a']]) {
    const actual = view(), literal = view();
    actual.goalName = `name${character}`; literal.goalName = `name${escaped}`;
    const a = formatGoalPaidExecutionApproval(actual, 160), b = formatGoalPaidExecutionApproval(literal, 160);
    assert.notEqual(a, b, 'readable identities must be unambiguous');
    assert(a.includes(`name${escaped}`));
    assert(b.includes(`name\\${escaped}`), 'literal backslashes must themselves be escaped');
  }
});

test('paid display rejects inconsistent parent/trial/agent accounting and unqualified profiles', () => {
  const mutations = [
    input => { input.caps.remainingGoalRequests = 17; }, input => { input.caps.trials = 4; },
    input => { input.caps.tokens = 2999; }, input => { input.caps.tools = 11; },
    input => { input.cells[0].agents[0].requests = 7; }, input => { input.cells[0].agents[0].profileId = 'missing'; },
    input => { input.cells[0].agents.push(structuredClone(input.cells[0].agents[0])); },
    input => { input.profiles.push({ ...input.profiles[0], id: 'unused' }); },
    input => { input.cells[0].repeats = Number.MAX_SAFE_INTEGER; }, input => { input.caps.concurrency = 17; },
  ];
  for (const mutate of mutations) { const input = view(); mutate(input); assert.throws(() => parseGoalPaidExecutionView(input)); }
});

test('paid display refuses credential-bearing, noncanonical or non-HTTPS endpoints and mutable images', () => {
  for (const endpoint of ['http://api.example.test/v1', 'https://u:p@api.example.test/v1',
    'https://api.example.test/v1?key=not-real', 'https://api.example.test/v1#hidden', ' https://api.example.test/v1']) {
    const input = view(); input.profiles[0].endpoint = endpoint; assert.throws(() => parseGoalPaidExecutionView(input));
  }
  const input = view(); input.imageId = 'python:latest'; assert.throws(() => parseGoalPaidExecutionView(input));
});

test('paid display strict JSON never evaluates accessors or accepts an approval claim', () => {
  const input = view(); let evaluated = false;
  Object.defineProperty(input, 'objective', { enumerable: true, get() { evaluated = true; return 'hidden'; } });
  assert.throws(() => parseGoalPaidExecutionView(input)); assert.equal(evaluated, false);
  assert.throws(() => parseGoalPaidExecutionView({ ...view(), approved: true }));
});
