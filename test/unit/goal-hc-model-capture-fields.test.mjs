import test from "node:test";
import assert from "node:assert/strict";
import * as host from "../../.tmp/unit/goal-execution-sdk-host.js";

// HC: structural copy (no secrets) of the CT SDK runtime model for anthropic/claude-haiku-5-5
// as produced by provider-composer modelFromDefinition from the owner's models.json entry
// served by @cortexkit/pi-anthropic-auth@2.6.0 (api cortexkit-anthropic-messages).
// Absent optional fields are materialized as OWN `undefined` slots (inputLimits, promptCache,
// samplingParams, samplingParamsByThinkingLevel, headers).
const realShape = (over = {}) => ({
  id: "claude-haiku-5-5", name: "Claude Haiku 5.5", api: "cortexkit-anthropic-messages", provider: "anthropic",
  baseUrl: "https://api.anthropic.com", reasoning: true,
  thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  input: ["text", "image"], inputLimits: undefined,
  cost: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625, tiers: [{ inputTokensAbove: 200000, input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }] },
  promptCache: undefined, contextWindow: 1000000, maxTokens: 128000,
  samplingParams: undefined, samplingParamsByThinkingLevel: undefined, headers: undefined,
  compat: { forceAdaptiveThinking: true, supportsStrictTools: true, supportsMidConvoEffort: true, supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true, supportsTemperature: false },
  ...over,
});
const selection = { id: "b", provider: "anthropic", model: "claude-haiku-5-5", effort: "low", maxTokens: 256 };
const withoutUndefined = (m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined));

test("HC-1 real runtime shape (own-undefined optional slots) is captured; undefined slots are stripped, hash equals absent-field model", () => {
  const r = host.inspectGoalSdkHostMetadata([realShape()], selection);
  assert.equal(r.available, true, JSON.stringify(r));
  for (const k of ["headers", "samplingParams", "samplingParamsByThinkingLevel", "inputLimits", "promptCache"])
    assert.equal(Object.hasOwn(r.model, k), false, k);
  const clean = host.inspectGoalSdkHostMetadata([withoutUndefined(realShape())], selection);
  assert.equal(clean.available, true);
  assert.equal(r.metadataHash, clean.metadataHash);
});

test("HC-2 any DEFINED headers value is refused (credential carrier never sealed)", () => {
  for (const headers of [{ "x-api-key": "REDACTED-FIXTURE" }, { authorization: "Bearer REDACTED" }, {}]) {
    const r = host.inspectGoalSdkHostMetadata([realShape({ headers })], selection);
    assert.deepEqual(r, { available: false, reason: "GOAL_SDK_HOST_UNSUPPORTED_MODEL_SEMANTICS" });
    assert.equal(JSON.stringify(r).includes("REDACTED"), false);
  }
});

test("HC-3 defined samplingParams / samplingParamsByThinkingLevel are refused (would change the wire outside approval)", () => {
  for (const over of [{ samplingParams: { temperature: 0.2 } }, { samplingParams: {} }, { samplingParamsByThinkingLevel: { low: { top_p: 0.9 } } }]) {
    const r = host.inspectGoalSdkHostMetadata([realShape(over)], selection);
    assert.deepEqual(r, { available: false, reason: "GOAL_SDK_HOST_UNSUPPORTED_MODEL_SEMANTICS" }, JSON.stringify(over));
  }
});

test("HC-4 functions/getters/unknown undefined slots stay refused", () => {
  assert.equal(host.inspectGoalSdkHostMetadata([realShape({ headers: () => ({}) })], selection).available, false);
  const getter = realShape();
  delete getter.headers;
  let invoked = false;
  Object.defineProperty(getter, "headers", { enumerable: true, get() { invoked = true; return undefined; } });
  assert.equal(host.inspectGoalSdkHostMetadata([getter], selection).available, false);
  assert.equal(invoked, false);
  assert.deepEqual(host.inspectGoalSdkHostMetadata([realShape({ unknownField: undefined })], selection),
    { available: false, reason: "GOAL_SDK_HOST_UNSUPPORTED_MODEL_SEMANTICS" });
  assert.equal(host.inspectGoalSdkHostMetadata([realShape({ id: undefined })], selection).available, false);
});
