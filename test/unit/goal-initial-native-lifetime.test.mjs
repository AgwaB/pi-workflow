// Actual SDK Core with NONSECRET fake transport only; no Goal/H1/Root authority is created.
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { laneSdkPackage, laneSdkUrl, laneFixtureUrl, requireInitialSdkFixture } from './helpers/initial-sdk-lane.mjs';
const { dispatchReturns } = await import(laneFixtureUrl('dispatchObserver'));
const { composeInitialNativeRequestBridge } = await import("../../tools/release/goal-initial-sdk-native-bridge.mjs");
const { Agent } = await import(laneSdkUrl("node_modules/@earendil-works/pi-agent-core/dist/agent.js"));
const { createAssistantMessageEventStream } = await import(laneSdkUrl("node_modules/@earendil-works/pi-ai/dist/index.js"));

test("an auth observation deadline must not shorten the original native request lifetime", async () => {
  const actions = [], model = { provider: "openai", id: "gpt-4o", api: "openai-responses" };
  let nativeStream, passedSignal, requestSignal, consumed = 0, sends = 0;
  const originalFetch = globalThis.fetch, fakeFetch = async () => { sends++; return {}; }; globalThis.fetch = fakeFetch;
  const agent = new Agent({ initialState: { model }, prepareRequest: async (_input, signal) => { requestSignal = signal; return { model }; },
    streamFn(m, _context, options) {
      passedSignal = options.signal;
      nativeStream = createAssistantMessageEventStream(); const owned = nativeStream, iterate = owned[Symbol.asyncIterator];
      owned[Symbol.asyncIterator] = function () { assert.equal(this, owned); consumed++; return Reflect.apply(iterate, this, []); };
      void (async () => { try {
        await options.fetch("https://NONSECRET.invalid/responses", { method: "POST", body: "{}", signal: options.signal });
        await delay(250); // native completion is later than ONLY the auth observation bound
        const done = { role: "assistant", content: [], api: m.api, provider: m.provider, model: m.id, stopReason: "stop", timestamp: 1,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
        owned.push({ type: "done", reason: "stop", message: done }); owned.end(done);
      } catch (error) { owned.end({ role: "assistant", content: [], stopReason: "error", errorMessage: String(error), usage: { totalTokens: 0 } }); } })();
      return owned;
    } });
  const bridge = composeInitialNativeRequestBridge({ agent, declaredModel: "openai/gpt-4o", timeoutMs: 100,
    createAssistantMessageEventStream,
    async exchange(data) {
      actions.push({ action: data.action, known: data.known });
      return data.action === "initial-auth" ? { status: "resolved", auth: { apiKey: "sk-NONSECRET_LIFETIME_ONLY", headers: {} } } : { status: "acknowledged" };
    } });
  try {
    await agent.prompt("NONSECRET lifetime");
    assert.strictEqual(dispatchReturns().at(-1),nativeStream,"CT_NATIVE_STREAM_IDENTITY");
    assert.equal(consumed, 1); assert.equal(agent.state.messages.at(-1), await nativeStream.result()); assert.equal(passedSignal, requestSignal);
    assert.equal((await nativeStream.result()).stopReason, "stop"); await bridge.settle();
    assert.equal(sends, 1); assert.equal(requestSignal.aborted, false);
    assert.equal(actions.filter(item => item.action === "initial-reserve").length, 1);
    assert.deepEqual(actions.filter(item => ["settle", "unknown", "initial-unsent"].includes(item.action)), [{ action: "settle", known: true }]);
  } finally { bridge.retire(); agent.abort(); await agent.waitForIdle(); assert.equal(globalThis.fetch, fakeFetch); globalThis.fetch = originalFetch; }
});
