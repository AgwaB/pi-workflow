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

// GZ: fake pinned extension (temp agent dir) + fake registry/provider; no credentials, network or model calls.
function withDir(t) {
  hnReset();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gz-lane-"))), prior = process.env.PI_CODING_AGENT_DIR;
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
const model = () => ({ id: "claude-haiku-5-5", name: "Haiku", api: API, provider: "anthropic", baseUrl: "https://api.anthropic.com",
  reasoning: true, input: ["text"], cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }, contextWindow: 200000, maxTokens: 64000 });
function fake() {
  const calls = [];
  const provider = { id: "anthropic", name: "Fake", auth: { apiKey: { name: "x" } }, getModels: () => [model()],
    streamSimple(m, context, options) {
      calls.push({ context, options }); const n = calls.length;
      const message = { role: "assistant", content: [{ type: "text", text: `frame ${n}` }], api: API, provider: "anthropic", model: m.id,
        usage: { input: 10 * n, output: 4 * n, cacheRead: 0, cacheWrite: 0, totalTokens: 14 * n }, stopReason: "stop", timestamp: 1 };
      return { async *[Symbol.asyncIterator]() { yield { type: "start", partial: message }; yield { type: "done", reason: "stop", message }; }, result: async () => message };
    } };
  provider.stream = provider.streamSimple;
  return { provider, calls };
}
const selection = { id: "b", provider: "anthropic", model: "claude-haiku-5-5", effort: "low", maxTokens: 1000 };
const ctx = (text) => ({ systemPrompt: "s", messages: [{ role: "user", content: text, timestamp: 1 }] });
function setup(t) {
  withDir(t);
  const { provider, calls } = fake();
  const registry = new Registry(new Map([["anthropic", pinnedRegistration(provider)]])), raw = model();
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw, "anthropic", raw.id);
  return { provider, calls, registry, raw, captured };
}

test("GZ observation: describe-only for pinned extension (no stream call, no credential, no network)", (t) => {
  const { calls, registry, raw } = setup(t);
  const obs = lane.observeGoalExtensionProvider({ registry, raw, selection });
  assert.equal(calls.length, 0);
  assert.equal(obs.kind, "pinned-extension");
  assert.equal(obs.mode, "describe-only");
  assert.equal(obs.credentialRead, false); assert.equal(obs.network, false);
  assert.equal(obs.provenance.name, "@cortexkit/pi-anthropic-auth");
  assert.equal(obs.definition.api, API);
  assert.match(obs.observationHash, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(obs));
});

test("GZ full paid lane: view → exact approval → 2 frames via extension stream → ledger/evidence/sources → oracle", async (t) => {
  const { calls, registry, raw, captured, provider } = setup(t);
  const obs = lane.observeGoalExtensionProvider({ registry, raw, selection });
  const stockCalls = [];
  const bindings = [
    { id: "b", kind: "pinned-extension", observation: obs, wire: { registry, raw, captured } },
    { id: "s", kind: "stock", execute: async (v) => { stockCalls.push(v); return { stock: true }; } },
  ];
  const view = lane.goalPaidLaneApprovalView({ bindings, ceiling: 2 });
  assert.match(view.text, /Provenance: pinned-extension @cortexkit\/pi-anthropic-auth@2\.6\.0/);
  assert.match(view.text, /observation describe-only/);
  assert.throws(() => lane.openGoalPaidLane({ bindings, ceiling: 2, view, approval: { viewHash: "0".repeat(64) } }), /EXACT_APPROVAL_REQUIRED/);
  const paid = lane.openGoalPaidLane({ bindings, ceiling: 2, view, approval: { viewHash: view.viewHash } });
  const r1 = await paid.frame({ id: "f1", bindingId: "b", context: ctx("one") });
  const r2 = await paid.frame({ id: "f2", bindingId: "b", context: ctx("two") });
  assert.equal(r1.status, "completed"); assert.equal(r2.status, "completed");
  assert.equal(calls.length, 2); assert.equal(stockCalls.length, 0);
  assert.equal(calls[0].options.maxRetries, 0);
  await assert.rejects(paid.frame({ id: "f3", bindingId: "b", context: ctx("three") }), /REQUEST_CEILING_REACHED/);
  assert.equal(calls.length, 2);
  const published = paid.publish();
  assert.equal(published.ledger.used, 2); assert.equal(published.ledger.ceiling, 2);
  assert.deepEqual(published.ledger.records.map((r) => [r.frame, r.provenanceKind, r.status, r.countingLevel]),
    [[1, "pinned-extension", "completed", "stream-call"], [2, "pinned-extension", "completed", "stream-call"]]);
  assert.equal(published.sources.length, 2);
  assert.equal(published.approvalViewHash, view.viewHash);
  // Oracle reads ONLY published evidence and verifies the digests.
  const oracle = lane.readGoalPaidLanePublication(published);
  assert.deepEqual(oracle.frames.map((f) => [f.id, f.text, f.tokens]), [["f1", "frame 1", 14], ["f2", "frame 2", 28]]);
  const tampered = structuredClone(published); tampered.evidence[0].text = "x";
  assert.throws(() => lane.readGoalPaidLanePublication(tampered), /EVIDENCE_DIGEST/);
  assert.ok(provider);
});

test("GZ routing: stock binding keeps stock transport; extension identity drift refuses before call", async (t) => {
  const { calls, registry, raw, captured } = setup(t);
  const obs = lane.observeGoalExtensionProvider({ registry, raw, selection });
  const stockCalls = [];
  const bindings = [
    { id: "b", kind: "pinned-extension", observation: obs, wire: { registry, raw, captured } },
    { id: "s", kind: "stock", execute: async (v) => { stockCalls.push(v); return { stock: true }; } },
  ];
  const view = lane.goalPaidLaneApprovalView({ bindings, ceiling: 3 });
  const paid = lane.openGoalPaidLane({ bindings, ceiling: 3, view, approval: { viewHash: view.viewHash } });
  const s = await paid.frame({ id: "s1", bindingId: "s", context: ctx("x") });
  assert.deepEqual(s.result, { stock: true }); assert.equal(stockCalls.length, 1); assert.equal(calls.length, 0);
  registry.runtime.map.set("anthropic", fake().provider); // different provider object
  const drift = await paid.frame({ id: "f1", bindingId: "b", context: ctx("y") }).catch((e) => e);
  assert.match(String(drift?.message ?? drift?.record?.reason), /DRIFT|IDENTITY/);
  assert.equal(calls.length, 0);
  await assert.rejects(paid.frame({ id: "z", bindingId: "nope", context: ctx("z") }), /BINDING_UNKNOWN/);
});

test("GZ observation refuses unpinned / stock-provenance providers", (t) => {
  withDir(t);
  const { provider } = fake();
  const registry = new Registry(new Map([["openai", provider]]));
  assert.throws(() => lane.observeGoalExtensionProvider({ registry, raw: model(), selection }));
});
