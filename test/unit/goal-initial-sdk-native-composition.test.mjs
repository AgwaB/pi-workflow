import assert from "node:assert/strict";
import { laneSdkUrl, laneFixtureUrl, initialSdkSkip, initialSdkTest as test } from './helpers/initial-sdk-lane.mjs';

// Register the read-only dispatch-return observer BEFORE loading Agent/loop.
const { dispatchReturns } = initialSdkSkip ? {} : await import(laneFixtureUrl('dispatchObserver'));
const { actualFixture, deniedTerminal } = initialSdkSkip ? {} : await import('./helpers/goal-composition-real-agent.mjs');
const { Agent } = initialSdkSkip ? {} : await import(laneSdkUrl('node_modules/@earendil-works/pi-agent-core/dist/agent.js'));
const { composeInitialSdkNativeAuth } = initialSdkSkip ? {} : await import('../../tools/release/goal-initial-sdk-native-composition.mjs');

// Real Agent privately issues every conversational frame. Fake native I/O only;
// no source/Goal authority. Legacy assertions and unreachable phases are mapped
// explicitly in parallel-da/COMPOSITION-MAPPING.md, never silently dropped.
const KEY = "NONSECRET_PRIVATE_KEY_FIXTURE", OTHER = "NONSECRET_WRONG_KEY_FIXTURE";
const refusal = "Goal initial SDK request refused";

test("native projection/result/options/callback identity survive a one-use frame", async () => {
  let projected;
  const f = actualFixture({ project(request) {
    projected = { model: request.model, context: { ...request.context, messages: [
      ...request.context.messages, { role: 'user', content: [{ type: 'text', text: 'native projection marker' }], timestamp: 1 },
    ] } }; return projected;
  } });
  const terminal = await f.prompt();
  assert.equal(f.agent.prepareRequest, f.originalPrepare);
  assert.equal(f.calls.auth, 1); assert.equal(f.calls.native, 1); assert.equal(f.calls.prepare, 1);
  assert.equal(f.calls.args[0], projected.model); assert.equal(f.calls.args[0], f.model);
  assert.notEqual(f.calls.args[1], projected.context); // Core normalizes before private mint.
  assert.ok(f.calls.args[1].messages.some(m => m.content?.some?.(c => c.text === 'native projection marker')));
  assert.equal(f.calls.args[2].signal, f.signal); assert.equal(f.calls.args[2].apiKey, KEY);
  for (const name of ['onPayload', 'onResponse', 'onProviderStreamEvent'])
    assert.equal(f.calls.args[2][name], f.callbacks[name]);
  assert.deepEqual({ ...f.calls.args[2].headers }, { 'x-owned': 'fixed' });
  assert.equal(Object.hasOwn(f.calls.args[2].headers, 'x-existing'), false);
  assert.equal(f.calls.consumed, 1); assert.equal(terminal, await f.stream.result());
  assert.ok(dispatchReturns().includes(f.stream), 'exact raw native stream, not a wrapper');
  assert.equal(terminal.stopReason, 'stop'); assert.equal(f.agent.getApiKey('openai'), undefined);
  for (const options of [f.calls.args[2], { ...f.calls.args[2], headers: { 'x-existing': 'kept' } }]) {
    const replay = await f.agent.streamFunction(f.model, f.calls.args[1], options).result();
    assert.equal(replay.stopReason, 'error'); assert.equal(replay.errorMessage, refusal);
    assert.equal(f.calls.native, 1); assert.equal(f.calls.auth, 1);
    assert.ok(!JSON.stringify(replay).includes(KEY));
  }
});
test("summary capability is explicit immutable refusal, including automatic compaction", () => {
  const f = actualFixture();
  assert.equal(f.boundary.summarySupport, 'refused-without-separately-owned-auth');
  assert.deepEqual(f.boundary.summaryCapabilities, {
    compact: false, navigateTreeSummary: false, automaticCompaction: false,
  });
  assert.ok(Object.isFrozen(f.boundary.summaryCapabilities));
  assert.equal(f.calls.prepare, 0); assert.equal(f.calls.auth, 0); assert.equal(f.calls.native, 0);
});
for (const operation of ['compact', 'navigateTreeSummary', 'automaticCompaction'])
  test('required summary scope refuses before Agent hooks/auth: ' + operation, () => {
    let inspected = 0, auth = 0;
    // A capability request is DATA, never permission or a replacement issuer.
    const agent = Object.defineProperty(new Agent({ streamFn() { throw Error(KEY); } }), 'prepareRequest', {
      get() { inspected++; throw Error(KEY); },
    });
    assert.throws(() => composeInitialSdkNativeAuth({ agent,
      requiredSummaryOperations: [operation], reserveAuth() { auth++; },
    }), error => error.message === refusal && !error.message.includes(KEY));
    assert.equal(inspected, 0); assert.equal(auth, 0);
  });
test("an existing getApiKey callback is never overwritten", () => {
  const callback = () => KEY, agent = { getApiKey: callback };
  assert.throws(() => composeInitialSdkNativeAuth({ agent }), error => error.message === refusal);
  assert.equal(agent.getApiKey, callback);
});
test("missing getkey frame returns undefined; direct summary stream refuses without auth", async () => {
  const f = actualFixture(); assert.equal(f.agent.getApiKey("openai"), undefined); deniedTerminal(await f.send().result(), f);
  assert.equal(f.calls.auth, 0); assert.equal(f.boundary.summarySupport, "refused-without-separately-owned-auth");
});
test("native routing to another declared model refuses before auth", async () => {
  const f = actualFixture({ project: () => ({ model: { provider: "other", id: "foreign" } }) });
  await assert.rejects(f.rejected(), error => error.message === refusal); assert.equal(f.calls.auth, 0);assert.equal(f.calls.native,0);
});
test("wrong-provider getkey is undefined and invalidates the frame", async () => {
  let read;
  const f = actualFixture({ afterAuth() { read = f.agent.getApiKey('anthropic'); } });
  deniedTerminal(await f.prompt(), f);
  assert.equal(read, undefined); assert.equal(f.calls.auth, 1);
  assert.equal(f.agent.getApiKey('openai'), undefined);
  deniedTerminal(await f.send().result(), f);
});
test("getkey cannot replay and never throws on a missing frame", async () => {
  const reads = [];
  const f = actualFixture({ afterAuth() {
    reads.push(f.agent.getApiKey('openai'), f.agent.getApiKey('openai'));
  } });
  deniedTerminal(await f.prompt(), f); assert.deepEqual(reads, [undefined, undefined]);
  assert.equal(f.calls.auth, 1); assert.equal(f.agent.getApiKey('openai'), undefined);
  deniedTerminal(await f.send().result(), f);
  // The successful private key phase is exercised without exposing that key:
  // after actual native dispatch, neither key nor exact-argument stream replays.
  const success = actualFixture(); assert.equal((await success.prompt()).stopReason, 'stop');
  assert.equal(success.calls.args[2].apiKey, KEY); assert.equal(success.calls.auth, 1);
  assert.equal(success.agent.getApiKey('openai'), undefined);
  const replay = await success.agent.streamFunction(...success.calls.args).result();
  assert.equal(replay.stopReason, 'error'); assert.equal(replay.errorMessage, refusal);
  assert.equal(success.calls.native, 1); assert.equal(success.calls.auth, 1);
});
test("abort after authentication discards the key and stream-encodes aborted", async () => {
  let abortedAfterAuth = false;
  const f = actualFixture({ afterAuth() {
    assert.equal(f.calls.auth, 1); assert.equal(f.calls.native, 0);
    f.agent.abort(); abortedAfterAuth = true;
  } });
  const terminal = await f.prompt(); assert.equal(abortedAfterAuth, true);
  assert.equal(terminal.stopReason, 'aborted'); assert.equal(f.calls.native, 0);
  assert.equal(f.agent.getApiKey('openai'), undefined);
  deniedTerminal(await f.send({ signal: f.signal }).result(), f, 'aborted');
  assert.ok(!JSON.stringify(terminal).includes(KEY));
});
for (const variant of ["key", "signal", "model", "header"]) test("foreign " + variant + " refuses without raw comparison errors", async () => {
  let attempt;
  const f = actualFixture({ afterAuth() {
    const options = variant === 'key' ? { apiKey: OTHER } : variant === 'signal' ? { signal: new AbortController().signal } :
      variant === 'header' ? { headers: { 'X-Owned': OTHER } } : {};
    attempt = f.send(options, variant === 'model' ? { ...f.model } : f.model);
  } });
  deniedTerminal(await f.prompt(), f); deniedTerminal(await attempt.result(), f);
  assert.equal(f.calls.auth, 1); assert.equal(f.agent.getApiKey('openai'), undefined);
  // A clone of the real successful native options/model also cannot replay.
  const success = actualFixture(); assert.equal((await success.prompt()).stopReason, 'stop');
  const [model, context, ownedOptions] = success.calls.args;
  const foreign = variant === 'key' ? { ...ownedOptions, apiKey: OTHER } :
    variant === 'signal' ? { ...ownedOptions, signal: new AbortController().signal } :
    variant === 'header' ? { ...ownedOptions, headers: { 'X-Owned': OTHER } } : ownedOptions;
  const replay = await success.agent.streamFunction(variant === 'model' ? { ...model } : model, context, foreign).result();
  assert.equal(replay.stopReason, 'error'); assert.equal(replay.errorMessage, refusal);
  assert.ok(!JSON.stringify(replay).includes(KEY)); assert.ok(!JSON.stringify(replay).includes(OTHER));
  assert.equal(success.calls.native, 1); assert.equal(success.calls.auth, 1);
});
test("stream before getkey fails and consumes the unusable frame", async () => {
  let attempt;
  const f = actualFixture({ afterAuth() { attempt = f.send({ signal: f.signal }); } });
  deniedTerminal(await f.prompt(), f); deniedTerminal(await attempt.result(), f);
  assert.equal(f.calls.auth, 1); assert.equal(f.agent.getApiKey('openai'), undefined);
  deniedTerminal(await f.send().result(), f);
});
test("native projection errors are secret-free at the SDK boundary", async () => {
  const f = actualFixture({ project() { throw Error(KEY); } });
  await assert.rejects(f.rejected(), error => error.message === refusal); assert.equal(f.calls.auth, 0);assert.equal(f.calls.native,0);
});
test("auth rejection errors are secret-free at the SDK boundary", async () => {
  const f = actualFixture({ reserve() { return Promise.reject(Error(KEY)); } });
  await assert.rejects(f.rejected(), error => error.message === refusal); deniedTerminal(await f.send().result(), f);
});
test("getter and thenable auth values are rejected without invocation", async () => {
  let invoked = 0;
  for (const auth of [Object.defineProperty({}, "apiKey", { enumerable: true, get() { invoked++; return KEY; } }),
    { then() { invoked++; }, apiKey: KEY, headers: {} }]) {
    const f = actualFixture({ reserve: () => auth }); await assert.rejects(f.rejected(), error => error.message === refusal);
    assert.equal(invoked, 0); deniedTerminal(await f.send().result(), f);
  }
});
test("retire cancels only its bounded observer, not an uncooperative source queue", async () => {
  let resolve, entered;
  const ready = new Promise(r => entered = r), raw = new Promise(r => resolve = r);
  const f = actualFixture({ reserve() { entered(); return raw; } }), prepared = f.rejected();
  const checked=assert.rejects(prepared,error=>error.message===refusal);
  await ready; f.boundary.retire(); await checked;
  assert.equal(f.calls.native,0); // raw is still pending: no join
  resolve({ apiKey: KEY, headers: {} }); await Promise.resolve();
  assert.equal(f.agent.getApiKey("openai"), undefined); deniedTerminal(await f.send().result(), f);
});
test("native abort cancels observation before a late auth result", async () => {
  let resolve, entered;
  const ready = new Promise(r => entered = r), raw = new Promise(r => resolve = r);
  const f = actualFixture({ reserve() { entered(); return raw; } }), prepared = f.rejected();
  const checked=assert.rejects(prepared,error=>error.message===refusal);
  await ready; f.agent.abort(); await checked;assert.equal(f.calls.native,0);
  resolve({ apiKey: KEY, headers: {} }); await Promise.resolve(); deniedTerminal(await f.send({signal:f.signal}).result(), f, 'aborted');
});
for (const kind of ["throw", "reject"]) test("native StreamFn " + kind + " becomes a secret-free SDK error stream", async () => {
  const f = actualFixture({ native() { if (kind === "throw") throw Error(KEY); return Promise.reject(Error(KEY)); } });
  const terminal=await f.prompt();
  assert.equal(terminal.errorMessage, refusal); assert.equal(f.calls.native, 1);assert.equal(f.calls.auth,1);
  assert.equal(terminal.stopReason,'error');assert.ok(!JSON.stringify(terminal).includes(KEY));
});
test("retired hooks cannot authenticate or stream", async () => {
  const f = actualFixture(); f.boundary.retire(); assert.throws(f.boundary.assertCurrent, error => error.message === refusal);
  await assert.rejects(f.rejected(), error => error.message === refusal); assert.equal(f.calls.auth, 0); deniedTerminal(await f.send().result(), f);
});
