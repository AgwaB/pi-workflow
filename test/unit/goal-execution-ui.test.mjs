import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalExecutionSession, goalExecutionRequestFingerprint } from '../../.tmp/unit/goal-execution-session.js';
import { presentGoalPaidExecutionApproval } from '../../.tmp/unit/goal-execution-ui.js';
const hash = letter => letter.repeat(64);
function view() {
  return { schema: 'goal-paid-execution-view-v1', operationId: 'paid-operation', goalName: 'Campaign', objective: 'Every original criterion',
    definitionHash: hash('a'), candidateHash: hash('2'), profileHash: hash('3'), snapshotHash: hash('b'), bundleHash: hash('c'), imageId: `sha256:${hash('d')}`,
    inputs: [{ path: 'work/PLAN.json', kind: 'candidate', sha256: hash('e'), bytes: 12, mode: 0o644 }],
    profiles: [{ id: 'p', provider: 'openai', model: 'offline-fixture', effort: 'low', wireEffort: 'reasoning.effort=low', endpoint: 'https://api.example.test/v1/responses', requestShapeHash: hash('f') }],
    cells: [{ id: 'cell', task: 'task', structure: 'S0', repeats: 1,
      agents: [{ id: 'solver', profileId: 'p', requests: 2, tokens: 20, tools: 0, seconds: 60 }],
      requestsPerTrial: 2, tokensPerTrial: 20, toolsPerTrial: 0, secondsPerTrial: 60 }],
    caps: { trials: 1, requests: 2, tokens: 20, tools: 0, concurrency: 1, remainingGoalRequests: 5, outputBytes: 4096 },
    cost: { kind: 'estimated-risk', estimatedMaximumMicros: 1000, qualification: 'fixture-only', basis: 'fixture-only' }, unknown: 'stop-without-retry' };
}

// Unit-only injected host/UI fixtures: NOT authenticated transport, actual human
// consent, durable storage or a real Goal/provider/paid execution qualification.
async function fixture(t, choose) {
  const stop = new AbortController(), owner = {}, origin = {}, data = view();
  let offered, effects = 0, uiCalls = 0, originalCurrent = true, assertions = 0;
  const session = createGoalExecutionSession({ ownerId: 'ui-owner', owner, epoch: 1, stopped: stop.signal,
    profiles: [{ id: 'paid', kind: 'paid', profileHash: data.profileHash }],
    assertLive(actual, epoch) { assert.equal(actual, owner); assert.equal(epoch, 1); assert(originalCurrent); },
    async captureSnapshot() { return { candidateHash: data.candidateHash, profileHash: data.profileHash, snapshotHash: data.snapshotHash }; },
    async assertSnapshotCurrent() { assert(originalCurrent); },
    presentApproval(prompt, capability) { offered = { prompt, capability }; },
    async driver() { effects++; return { kind: 'known', output: null }; },
    async createExclusive() { return 'created'; }, async update() {},
  });
  t.after(() => session.stop());
  const submitted = { operationId: data.operationId, profileId: 'paid', expectedCandidateHash: data.candidateHash };
  const request = { ...submitted, requestFingerprint: goalExecutionRequestFingerprint(submitted) };
  const identity = { operationId: request.operationId, requestFingerprint: request.requestFingerprint };
  await session.request(request, origin); session.acknowledgeSubmission(origin, identity);
  assert.equal((await session.advance(identity)).phase, 'waiting-approval'); await session.offerApproval(identity);
  const ctx = { hasUI: true, mode: 'tui', ui: { async select(title, choices, options) {
    uiCalls++; assert(title.includes('separate paid decision')); assert.deepEqual(choices, ['Cancel', 'Run these trials']);
    assert.equal(options.signal, stop.signal); return choose(title, choices, options);
  } } };
  const input = { ctx, session, ...offered, view: data, signal: stop.signal, width: 160,
    assertOriginal(parsed, prompt) { assertions++; assert(originalCurrent); assert.equal(parsed.definitionHash, data.definitionHash); assert.equal(prompt, offered.prompt); } };
  return { input, session, identity, stop, effects: () => effects, uiCalls: () => uiCalls, assertions: () => assertions,
    revokeOwner() { originalCurrent = false; } };
}

test('paid UI only consumes the original capability after an explicit Run, never advances or sends', async t => {
  const f = await fixture(t, () => 'Run these trials');
  assert.equal((await presentGoalPaidExecutionApproval(f.input)).phase, 'approved');
  assert.equal(f.uiCalls(), 1); assert(f.assertions() >= 2); assert.equal(f.effects(), 0);
  assert.throws(() => f.session.decideApproval(f.input.capability, 'approve'), /untrusted/);
});

test('Cancel, Escape and an unexpected UI result cannot approve trials', async t => {
  for (const choice of ['Cancel', undefined, 'yes']) {
    const f = await fixture(t, () => choice);
    assert.equal((await presentGoalPaidExecutionApproval(f.input)).phase, 'denied'); assert.equal(f.effects(), 0);
  }
});

test('headless/RPC contexts and mismatched displays refuse before showing a paid dialog', async t => {
  for (const change of [input => { input.ctx.mode = 'rpc'; }, input => { input.ctx.hasUI = false; },
    input => { input.view = { ...input.view, snapshotHash: hash('9') }; }]) {
    const f = await fixture(t, () => 'Run these trials'); change(f.input);
    await assert.rejects(presentGoalPaidExecutionApproval(f.input)); assert.equal(f.uiCalls(), 0); assert.equal(f.effects(), 0);
  }
});

test('late affirmative reply after cancellation or original-owner loss cannot approve', async t => {
  for (const reason of ['stop', 'owner']) {
    let reply, entered;
    const shown = new Promise(resolve => { entered = resolve; });
    const f = await fixture(t, () => { entered(); return new Promise(resolve => { reply = resolve; }); });
    const pending = presentGoalPaidExecutionApproval(f.input); await shown;
    if (reason === 'stop') { f.stop.abort(); await f.session.stop(); } else f.revokeOwner();
    reply('Run these trials'); await assert.rejects(pending); assert.equal(f.effects(), 0);
  }
});

test('async original binding rejection is refused before UI and observed without an unhandled rejection', async t => {
  const f = await fixture(t, () => 'Run these trials');
  f.input.assertOriginal = async () => { throw new Error('invalid async original binding fixture'); };
  await assert.rejects(presentGoalPaidExecutionApproval(f.input), /must be synchronous/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.uiCalls(), 0); assert.equal(f.effects(), 0);
});

test('paid UI captures its original assertion callback instead of reading mutable options after waiting', async t => {
  let reply, entered; const shown = new Promise(resolve => { entered = resolve; });
  const f = await fixture(t, () => { entered(); return new Promise(resolve => { reply = resolve; }); });
  const pending = presentGoalPaidExecutionApproval(f.input); await shown;
  f.input.assertOriginal = () => { throw new Error('replacement callback must not be read'); };
  reply('Cancel'); assert.equal((await pending).phase, 'denied'); assert(f.assertions() >= 2);
});
