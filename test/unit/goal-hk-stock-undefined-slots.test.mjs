import test from "node:test";
import assert from "node:assert/strict";
import * as host from "../../.tmp/unit/goal-execution-sdk-host.js";

// HK: HC's own-undefined slot stripping applies ONLY to models whose api is owner-pinned
// (GOAL_PROVIDER_EXTENSION_POLICY). Stock-api models keep the exact pre-HC contract:
// an explicit own-undefined slot is never silently erased (UNSUPPORTED_NON_DATA_METADATA).
const stock = (over = {}) => ({
  provider: "anthropic", id: "m", api: "anthropic-messages", name: "m", baseUrl: "https://api.anthropic.com", reasoning: false,
  input: ["text"], cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100, ...over,
});
const sel = { id: "b", provider: "anthropic", model: "m", effort: "off", maxTokens: 50 };

test("HK-1 stock api: own-undefined optional slots are refused exactly as before HC", () => {
  assert.equal(host.inspectGoalSdkHostMetadata([stock()], sel).available, true);
  for (const k of ["headers", "samplingParams", "samplingParamsByThinkingLevel", "inputLimits", "promptCache", "compat", "thinkingLevelMap", "type"])
    assert.deepEqual(host.inspectGoalSdkHostMetadata([stock({ [k]: undefined })], sel),
      { available: false, reason: "GOAL_SDK_HOST_UNSUPPORTED_NON_DATA_METADATA" }, k);
});

test("HK-2 stock api getter is still refused without invocation; api getter never enables stripping", () => {
  let invoked = false;
  const m = stock();
  delete m.api;
  Object.defineProperty(m, "api", { enumerable: true, get() { invoked = true; return "cortexkit-anthropic-messages"; } });
  m.headers = undefined;
  assert.equal(host.inspectGoalSdkHostMetadata([m], sel).available, false);
  assert.equal(invoked, false);
});
