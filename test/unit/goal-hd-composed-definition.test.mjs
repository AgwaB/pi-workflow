import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as host from "../../.tmp/unit/goal-execution-sdk-host.js";
import * as lane from "../../.tmp/unit/goal-execution-extension-paid-lane.js";
import { resetGoalProviderRegistrationAttributionForTests as hnReset } from "../../.tmp/unit/goal-provider-extension.js";
import { hqBoundRegistration } from "./goal-hq-bound-registration.mjs";
// HN: fake providers enter through the SAME attribution path as production: an attributed SDK-shaped
// ExtensionRuntime receives registerNativeProvider(provider, extension.path) from the PINNED entry
// (loader.js: runtime.registerNativeProvider(provider, extension.path)). Checks are not weakened.
let hnEntry;
function pinnedRegistration(provider, extensionPath = hnEntry) {
  const rt = { pendingNativeProviderRegistrations: [], pendingProviderRegistrations: [], registerNativeProvider() {}, registerProvider() {} };
  void rt; return hqBoundRegistration(provider, extensionPath, hnEntry).provider; // HQ: production bindCore hook path
}

// HD: composed-runtime definition reference (owner models.json override shape); fake pinned extension; no network/credentials.
function withDir(t) {
  hnReset();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hd-lane-"))), prior = process.env.PI_CODING_AGENT_DIR;
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  hnEntry = join(pkg, "dist", "index.js");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", pi: { extensions: ["dist/index.js"] } }));
  writeFileSync(join(pkg, "dist", "index.js"), "export default function () {}\n");
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { hnReset();  if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(dir, { recursive: true, force: true }); });
  return { pkg };
}
class Runtime { constructor(map) { this.map = map; } getRegisteredNativeProvider(id) { return this.map.get(id); } }
class Registry { constructor(map) { this.runtime = new Runtime(map); } getRegisteredProviderIds() { return [...this.runtime.map.keys()]; } getProvider(id) { return this.runtime.map.get(id); } }
const API = "cortexkit-anthropic-messages";
const base = () => ({ id: "claude-haiku-5-5", name: "Haiku", api: API, provider: "anthropic", baseUrl: "https://api.anthropic.com",
  reasoning: true, input: ["text"], cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }, contextWindow: 200000, maxTokens: 64000 });
// Extension definition: 4 keys. Owner models.json entry (SDK modelFromJson): 7 keys -> composed runtime model.
const extDef = () => ({ ...base(), thinkingLevelMap: { off: null, minimal: null, xhigh: "xhigh", max: "max" } });
const composedModel = () => ({ ...base(), thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  inputLimits: undefined, promptCache: undefined, samplingParams: undefined, samplingParamsByThinkingLevel: undefined, headers: undefined });
class ComposedRegistry extends Registry {
  constructor(map, composed) { super(map); this.composed = composed; }
  getProvider(id) { return this.composed.get(id); }
}
function setup(t, composedList = [composedModel()], native = {}) {
  withDir(t);
  const calls = [];
  const provider = { id: "anthropic", name: "Fake", auth: { apiKey: { name: "x" } }, getModels: () => [extDef()], ...native,
    streamSimple(m, context, options) {
      calls.push({ m, options });
      const message = { role: "assistant", content: [{ type: "text", text: "ok" }], api: API, provider: "anthropic", model: m.id,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 }, stopReason: "stop", timestamp: 1 };
      return { async *[Symbol.asyncIterator]() { yield { type: "done", reason: "stop", message }; }, result: async () => message };
    } };
  const composedProvider = { id: "anthropic", getModels: () => composedList.map(x => ({ ...x })) };
  const registry = new ComposedRegistry(new Map([["anthropic", pinnedRegistration(provider)]]), new Map([["anthropic", composedProvider]]));
  const raw = composedModel();
  return { provider, calls, registry, raw };
}
const selection = { id: "b", provider: "anthropic", model: "claude-haiku-5-5", effort: "low", maxTokens: 256 };
const ctx = { systemPrompt: "s", messages: [{ role: "user", content: "hi", timestamp: 1 }] };

test("HD-1 composed runtime model (models.json 7-key map over 4-key extension def) observes and reaches the provider stream once with sealed raw/options", async (t) => {
  const { calls, registry, raw } = setup(t);
  const obs = lane.observeGoalExtensionProvider({ registry, raw, selection });
  assert.deepEqual(obs.dto.options, { maxTokens: 256, reasoning: "low", maxRetries: 0 });
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw, "anthropic", raw.id);
  const binding = { id: "b", kind: "pinned-extension", observation: obs, wire: { registry, raw, captured } };
  const view = lane.goalPaidLaneApprovalView({ bindings: [binding], ceiling: 1 });
  const l = lane.openGoalPaidLane({ bindings: [binding], ceiling: 1, view, approval: { viewHash: view.viewHash } });
  const r = await l.frame({ id: "f1", bindingId: "b", context: ctx });
  assert.equal(r.status, "completed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].m, raw);
  assert.deepEqual(calls[0].options, { maxTokens: 256, reasoning: "low", maxRetries: 0 });
});
test("HD-2 raw differing from the SDK-composed runtime model still refuses (definition fields)", (t) => {
  const { registry } = setup(t);
  const raw = { ...composedModel(), maxTokens: 32000 };
  assert.throws(() => lane.observeGoalExtensionProvider({ registry, raw, selection }), /GOAL_EXTENSION_MODEL_DEFINITION_MISMATCH/);
  const raw2 = { ...composedModel(), thinkingLevelMap: { ...composedModel().thinkingLevelMap, low: null } };
  assert.throws(() => lane.observeGoalExtensionProvider({ registry, raw: raw2, selection }), /GOAL_EXTENSION_MODEL_DEFINITION_MISMATCH/);
});
test("HD-3 identity: composed model absent/duplicated or registry without getProvider refuses; pinned registered def must still exist", (t) => {
  const s1 = setup(t, []);
  assert.throws(() => lane.observeGoalExtensionProvider({ registry: s1.registry, raw: s1.raw, selection }), /GOAL_EXTENSION_MODEL_DEFINITION_UNAVAILABLE/);
  const s2 = setup(t, [composedModel(), composedModel()]);
  assert.throws(() => lane.observeGoalExtensionProvider({ registry: s2.registry, raw: s2.raw, selection }), /GOAL_EXTENSION_MODEL_DEFINITION_UNAVAILABLE/);
  const s3 = setup(t, undefined, { getModels: () => [] });
  assert.throws(() => lane.observeGoalExtensionProvider({ registry: s3.registry, raw: s3.raw, selection }), /GOAL_EXTENSION_MODEL_DEFINITION_UNAVAILABLE/);
  const s4 = setup(t);
  class BareRegistry { constructor(map) { this.runtime = new Runtime(map); } getRegisteredProviderIds() { return [...this.runtime.map.keys()]; } }
  const bare = new BareRegistry(new Map([["anthropic", s4.provider]]));
  assert.throws(() => lane.observeGoalExtensionProvider({ registry: bare, raw: s4.raw, selection }), /GOAL_EXTENSION_MODEL_DEFINITION_UNAVAILABLE/);
});
test("HD-4 composed provider getter is never invoked (getter on getProvider refuses)", (t) => {
  const { registry, raw } = setup(t);
  let invoked = false;
  Object.defineProperty(registry, "getProvider", { get() { invoked = true; return () => undefined; } });
  assert.throws(() => lane.observeGoalExtensionProvider({ registry, raw, selection }), /GOAL_EXTENSION_MODEL_DEFINITION_UNAVAILABLE/);
  assert.equal(invoked, false);
});
