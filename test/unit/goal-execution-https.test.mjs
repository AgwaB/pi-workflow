// Negative physical-boundary tests ONLY. No fake approval, provider or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createGoalSdkHttpsRequest } from '../../.tmp/unit/goal-execution-https.js';
import { GOAL_SDK_DEFAULT_LIMITS } from '../../.tmp/unit/goal-execution-sdk-realm.js';
const wire = () => ({ url: 'https://api.openai.com/v1/responses', method: 'POST',
  headers: [['content-type', 'application/json']], bodyBase64: Buffer.from('{"model":"negative-only"}').toString('base64'), redirect: 'error' });
const model = { id: 'negative-only', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1' };
const limits = { ...GOAL_SDK_DEFAULT_LIMITS, wallMs: 1000, operationMs: 100, exitMs: 20 };

test('HTTPS cannot start after original cancellation before preparation', async () => {
  const controller = new AbortController(); controller.abort(); let calls = 0;
  const request = createGoalSdkHttpsRequest({ wire: wire(), model, limits,
    async prepare() { calls++; }, assertDispatchCurrent() { calls++; throw Error('must not enter'); } }, controller.signal);
  await assert.rejects(request.response); const settled = await request.settled;
  assert.equal(calls, 0); assert.equal(settled.dispatched, false); assert.equal(settled.complete, false);
});

test('late preparation cannot revive an original stopped HTTPS request', async () => {
  let resolve, enteredResolve, guards = 0;
  const gate = new Promise(done => { resolve = done; }), entered = new Promise(done => { enteredResolve = done; });
  const controller = new AbortController();
  const request = createGoalSdkHttpsRequest({ wire: wire(), model, limits,
    async prepare() { enteredResolve(); await gate; },
    assertDispatchCurrent() { guards++; throw Error('no original authority'); } }, controller.signal);
  await entered; request.stop(); await assert.rejects(request.response);
  assert.equal((await request.settled).dispatched, false);
  resolve(); await new Promise(done => setImmediate(done)); assert.equal(guards, 0);
});

test('reentrant final cancellation cannot cross into native HTTPS dispatch', async () => {
  const controller = new AbortController(); let guards = 0;
  const request = createGoalSdkHttpsRequest({ wire: wire(), model, limits,
    async prepare() {}, assertDispatchCurrent() { guards++; controller.abort(); } }, controller.signal);
  await assert.rejects(request.response); const evidence = await request.settled;
  assert.equal(guards, 1); assert.equal(evidence.dispatched, false); assert.equal(evidence.complete, false);
});

test('reentrant request.stop fences even a stubbed native invocation without altering external signal', async () => {
  const original = https.request; let invocations = 0;
  https.request = () => { invocations++; const owned = new EventEmitter(); owned.destroy = () => {}; owned.end = () => {}; return owned; };
  syncBuiltinESMExports();
  try {
    const controller = new AbortController(); let request;
    request = createGoalSdkHttpsRequest({ wire: wire(), model, limits,
      async prepare() {}, assertDispatchCurrent() { request.stop(); } }, controller.signal);
    await assert.rejects(request.response); const evidence = await request.settled;
    await new Promise(done => setImmediate(done));
    assert.equal(controller.signal.aborted, false); assert.equal(evidence.dispatched, false); assert.equal(invocations, 0);
  } finally { https.request = original; syncBuiltinESMExports(); }
});

test('synchronous preparation crossing the fixed deadline cannot reach the dispatch guard', async () => {
  let guards = 0;
  const request = createGoalSdkHttpsRequest({ wire: wire(), model, limits: { ...limits, wallMs: 10, operationMs: 5 },
    async prepare() { const until = performance.now() + 40; while (performance.now() < until) {} },
    assertDispatchCurrent() { guards++; throw Error('counter only; never a native invocation'); } }, new AbortController().signal);
  await assert.rejects(request.response); await request.settled;
  assert.equal(guards, 0, 'elapsed deadline must win even before timer callbacks run');
});

test('a final guard crossing the deadline cannot enter even a stubbed native HTTPS invocation', async () => {
  const original = https.request; let invocations = 0;
  https.request = () => { invocations++; const owned = new EventEmitter(); owned.destroy = () => {}; owned.end = () => {}; return owned; };
  syncBuiltinESMExports();
  try {
    const request = createGoalSdkHttpsRequest({ wire: wire(), model, limits: { ...limits, wallMs: 10, operationMs: 5 },
      async prepare() {}, assertDispatchCurrent() { const until = performance.now() + 40; while (performance.now() < until) {} } }, new AbortController().signal);
    await assert.rejects(request.response); const evidence = await request.settled;
    assert.equal(invocations, 0); assert.equal(evidence.dispatched, false);
  } finally { https.request = original; syncBuiltinESMExports(); }
});

test('original absolute deadline wins over a longer transport wall without waiting for timers', async () => {
  let guards = 0;
  const request = createGoalSdkHttpsRequest({ wire: wire(), model, limits, deadline: performance.now() + 10,
    async prepare() { const until = performance.now() + 40; while (performance.now() < until) {} },
    assertDispatchCurrent() { guards++; throw Error('never native'); } }, new AbortController().signal);
  await assert.rejects(request.response); const evidence = await request.settled;
  assert.equal(guards, 0); assert.equal(evidence.dispatched, false); assert.equal(evidence.reason, 'absolute-request-deadline');
});

test('transport override headers and inconsistent body lengths fail before original preparation', () => {
  for (const pair of [['host', 'other.invalid'], ['expect', '100-continue'], ['transfer-encoding', 'chunked'], ['content-length', '1']]) {
    const value = wire(); value.headers.push(pair); let calls = 0;
    assert.throws(() => createGoalSdkHttpsRequest({ wire: value, model, limits,
      async prepare() { calls++; }, assertDispatchCurrent() { calls++; } }, new AbortController().signal));
    assert.equal(calls, 0);
  }
});
