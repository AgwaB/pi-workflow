import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, realpathSync } from "node:fs";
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

// HA: paid factory dispatch helpers. Fake pinned extension (temp agent dir), no credentials/network/model calls.
function withDir(t) {
  hnReset();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ha-lane-"))), prior = process.env.PI_CODING_AGENT_DIR;
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  hnEntry = join(pkg, "dist", "index.js");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", pi: { extensions: ["dist/index.js"] } }));
  writeFileSync(join(pkg, "dist", "index.js"), "export default function () {}\n");
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { hnReset();  if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(dir, { recursive: true, force: true }); });
}
class Runtime { constructor(map) { this.map = map; } getRegisteredNativeProvider(id) { return this.map.get(id); } }
class Registry { constructor(map) { this.runtime = new Runtime(map); } getRegisteredProviderIds() { return [...this.runtime.map.keys()]; } getProvider(id) { return this.runtime.map.get(id); } }
const API = "cortexkit-anthropic-messages";
const model = () => ({ id: "claude-haiku-5-5", name: "Haiku", api: API, provider: "anthropic", baseUrl: "https://api.anthropic.com",
  reasoning: true, input: ["text"], cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }, contextWindow: 200000, maxTokens: 64000 });
function setup(t, { fail = false } = {}) {
  withDir(t);
  const calls = [];
  const provider = { id: "anthropic", name: "Fake", auth: { apiKey: { name: "x" } }, getModels: () => [model()],
    streamSimple(m, context, options) {
      calls.push({ model: m, context, options });
      const message = { role: "assistant", content: [{ type: "text", text: `out ${calls.length}` }], api: API, provider: "anthropic", model: m.id,
        usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5 }, stopReason: fail ? "error" : "stop", timestamp: 1 };
      return { async *[Symbol.asyncIterator]() { yield { type: "done", reason: "stop", message }; }, result: async () => message };
    } };
  const registry = new Registry(new Map([["anthropic", pinnedRegistration(provider)]])), raw = model();
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw, "anthropic", raw.id);
  const selection = { id: "b", provider: "anthropic", model: raw.id, effort: "low", maxTokens: 1000 };
  const observation = lane.observeGoalExtensionProvider({ registry, raw, selection });
  const bindings = [{ id: "b", kind: "pinned-extension", observation, wire: { registry, raw, captured } }];
  const view = lane.goalPaidLaneApprovalView({ bindings, ceiling: 2 });
  return { calls, raw, captured, bindings, view, paid: lane.openGoalPaidLane({ bindings, ceiling: 2, view, approval: { viewHash: view.viewHash } }) };
}

test("HA kind: sealed authSource provenance decides the lane; unknown extension kinds refuse", () => {
  assert.equal(lane.goalPaidLaneBindingKind({ schema: "goal-extension-provenance/v1", kind: "pinned-extension" }), "pinned-extension");
  assert.equal(lane.goalPaidLaneBindingKind({ schema: "sdk-request-auth-provenance/v1", source: "stock-builtin" }), "stock");
  assert.throws(() => lane.goalPaidLaneBindingKind({ schema: "goal-extension-provenance/v1", kind: "other" }), /BINDING_KIND_UNKNOWN/);
  assert.throws(() => lane.goalPaidLaneBindingKind(undefined), /AUTH_SOURCE_REQUIRED/);
});

test("HA executor: frame loop contract -> extension stream with exact sealed model/options; known + text, receipt = ledger record", async (t) => {
  const { calls, raw, paid } = setup(t);
  const execute = lane.goalPaidLaneFrameExecutor(paid, "b");
  const out = await execute({ id: "p-f0", bindingId: "b", context: { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, deadline: performance.now() + 60_000 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, raw); // exact sealed raw object
  assert.equal(calls[0].options.maxTokens, 1000); assert.equal(calls[0].options.reasoning, "low"); assert.equal(calls[0].options.maxRetries, 0);
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.equal(out.result.disposition, "known");
  assert.equal(out.result.sdk.message.content[0].text, "out 1");
  assert.equal(out.receipt.provenanceKind, "pinned-extension"); assert.equal(out.receipt.status, "completed");
  await assert.rejects(execute({ id: "p-f1", bindingId: "x", context: {}, deadline: performance.now() + 1000 }), /BINDING_MISMATCH/);
  const pub = paid.publish();
  assert.equal(pub.ledger.used, 1); assert.equal(pub.sources.length, 1);
  assert.equal(lane.readGoalPaidLanePublication(pub).frames[0].text, "out 1");
});

test("HA executor: ambiguous final message -> unknown disposition (consumed, no retry)", async (t) => {
  const { calls, paid } = setup(t, { fail: true });
  const out = await lane.goalPaidLaneFrameExecutor(paid, "b")({ id: "u0", bindingId: "b", context: {}, deadline: performance.now() + 60_000 });
  assert.equal(out.result.disposition, "unknown"); assert.equal(calls.length, 1);
});

test("HA factory source: paid driver routes pinned-extension sealed bindings to the extension lane; stock path keeps ports.wire", () => {
  const src = readFileSync(new URL("../../src/goal-execution-native-factory.ts", import.meta.url), "utf8");
  const driver = src.slice(src.indexOf("async driver({ request, capture, grant, signal })"));
  assert.match(driver, /paidExtensionLaneFor\(/);
  assert.match(driver, /goalPaidLaneFrameExecutor\(/);
  const ext = driver.indexOf("paidExtensionLaneFor("), wire = driver.indexOf("ports.wire(");
  assert.ok(ext > 0 && wire > ext, "extension dispatch decided before the stock wire opens");
  assert.match(src, /lanePublication/);
});
