import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as host from "../../.tmp/unit/goal-execution-sdk-host.js";
import * as wire from "../../.tmp/unit/goal-execution-extension-wire.js";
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

// GY: fake pinned extension package (temp agent dir), fake registry, fake provider with custom api + custom stream.
// No credentials, no network, no model calls.
function withDir(t) {
  hnReset();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gy-wire-"))), prior = process.env.PI_CODING_AGENT_DIR;
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  hnEntry = join(pkg, "dist", "index.js");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", pi: { extensions: ["dist/index.js"] } }));
  writeFileSync(join(pkg, "dist", "index.js"), "export default function () {}\n");
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { hnReset();  if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(dir, { recursive: true, force: true }); });
  return { entry: join(pkg, "dist", "index.js") };
}
class Runtime { constructor(map) { this.map = map; } getRegisteredNativeProvider(id) { return this.map.get(id); } }
class Registry { constructor(map) { this.runtime = new Runtime(map); } getRegisteredProviderIds() { return [...this.runtime.map.keys()]; } getProvider(id) { return this.runtime.map.get(id); } }
const API = "cortexkit-anthropic-messages";
const model = (over = {}) => ({ id: "claude-haiku-5-5", name: "Haiku", api: API, provider: "anthropic", baseUrl: "https://api.anthropic.com",
  reasoning: true, input: ["text"], cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }, contextWindow: 200000, maxTokens: 64000, ...over });
const usage = (input, output) => ({ input, output, cacheRead: 3, cacheWrite: 2, totalTokens: input + output + 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
function eventStream(events, final) {
  return { async *[Symbol.asyncIterator]() { for (const e of events) yield e; }, result: async () => final };
}
function fakeProvider(behaviour = "ok") {
  const calls = [];
  const provider = {
    id: "anthropic", name: "Fake CortexKit", auth: { apiKey: { name: "x" } },
    getModels: () => [model()],
    streamSimple(m, context, options) {
      calls.push({ m, context, options });
      const n = calls.length;
      const message = { role: "assistant", content: [{ type: "text", text: `frame ${n}` }], api: API, provider: "anthropic", model: m.id,
        usage: usage(10 * n, 4 * n), stopReason: "stop", timestamp: 1 };
      if (behaviour === "throw") throw new Error("boom");
      if (behaviour === "error") return eventStream([{ type: "start", partial: message }, { type: "error", reason: "error", error: { ...message, stopReason: "error" } }], message);
      if (behaviour === "no-terminal") return eventStream([{ type: "start", partial: message }], message);
      if (behaviour === "two-done") return eventStream([{ type: "done", reason: "stop", message }, { type: "done", reason: "stop", message }], message);
      return eventStream([{ type: "start", partial: message }, { type: "done", reason: "stop", message }], message);
    },
  };
  provider.stream = provider.streamSimple;
  return { provider, calls };
}
const selection = (over = {}) => ({ id: "b", provider: "anthropic", model: "claude-haiku-5-5", effort: "low", maxTokens: 1000, ...over });
function setup(t, behaviour, ceiling = 5) {
  const fake = withDir(t);
  const { provider, calls } = fakeProvider(behaviour);
  const map = new Map([["anthropic", pinnedRegistration(provider)]]), registry = new Registry(map);
  const raw = model();
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw, "anthropic", raw.id);
  const dto = wire.validateGoalExtensionModelDto(raw, selection(), provider);
  const w = wire.openGoalExtensionPaidWire({ registry, raw, captured, dto, ceiling });
  return { fake, provider, calls, map, registry, raw, captured, dto, w };
}
const ctx = (text) => ({ systemPrompt: "s", messages: [{ role: "user", content: text, timestamp: 1 }] });

test("GY DTO accept: pinned extension model validated against the registered definition (no clamp)", (t) => {
  withDir(t);
  const { provider } = fakeProvider();
  const dto = wire.validateGoalExtensionModelDto(model(), selection({ temperature: 0.5 }), provider);
  assert.deepEqual(dto.options, { maxTokens: 1000, reasoning: "low", temperature: 0.5, maxRetries: 0 });
  assert.equal(dto.model.api, API);
  assert.match(dto.dtoHash, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(dto) && Object.isFrozen(dto.options) && Object.isFrozen(dto.model));
  // sdk-host projection no longer refuses the pinned extension api; stock refusal for unknown api stays.
  const meta = host.inspectGoalSdkHostMetadata([model()], selection(), { schema: "goal-extension-provenance/v1", kind: "pinned-extension",
    name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", identityHash: "a".repeat(64), providerId: "anthropic", modelId: "claude-haiku-5-5", api: API });
  assert.equal(meta.available, true, meta.reason);
  assert.equal(meta.model.api, API);
  assert.equal(meta.options.maxTokens, 1000);
  const other = host.inspectGoalSdkHostMetadata([model({ api: "someone-else" })], selection(), { schema: "sdk-request-auth-provenance/v1",
    source: "stock-builtin", overlays: "none", providerId: "anthropic", modelId: "claude-haiku-5-5", epoch: 1 });
  assert.equal(other.available, false);
  assert.match(other.reason, /UNSUPPORTED_MODEL_OR_OPTIONS_DTO_NO_CLAMP/);
});

test("GY DTO refuse: over limit (no clamp), unsupported effort, definition mismatch, unpinned api", (t) => {
  withDir(t);
  const { provider } = fakeProvider();
  assert.throws(() => wire.validateGoalExtensionModelDto(model(), selection({ maxTokens: 64001 }), provider), /EXTENSION_MAXTOKENS_OUT_OF_LIMIT/);
  assert.throws(() => wire.validateGoalExtensionModelDto(model(), selection({ maxTokens: 0 }), provider), /EXTENSION_MAXTOKENS_OUT_OF_LIMIT/);
  assert.throws(() => wire.validateGoalExtensionModelDto(model(), selection({ effort: "xhigh" }), provider), /UNSUPPORTED_EFFORT_NO_CLAMP/);
  assert.throws(() => wire.validateGoalExtensionModelDto(model({ reasoning: false }), selection(), undefined), /UNSUPPORTED_EFFORT_NO_CLAMP/);
  assert.throws(() => wire.validateGoalExtensionModelDto(model({ maxTokens: 128000 }), selection(), provider), /EXTENSION_MODEL_DEFINITION_MISMATCH/);
  assert.throws(() => wire.validateGoalExtensionModelDto(model({ api: "anthropic-messages" }), selection(), provider), /EXTENSION_API_UNPINNED/);
  assert.throws(() => wire.validateGoalExtensionModelDto(model(), selection({ temperature: 3 }), provider), /UNSUPPORTED_TEMPERATURE/);
});

test("GY two paid frames run through the extension's own stream function with ledger/evidence", async (t) => {
  const s = setup(t, "ok");
  const a = await s.w.frame(ctx("one"));
  const b = await s.w.frame(ctx("two"));
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[0].m, s.raw); // exact registered model object, not a copy
  assert.deepEqual({ ...s.calls[0].options, signal: undefined }, { maxTokens: 1000, reasoning: "low", maxRetries: 0, signal: undefined });
  assert.equal(a.status, "completed"); assert.equal(b.status, "completed");
  assert.equal(a.message.content[0].text, "frame 1");
  const ledger = s.w.ledger();
  assert.equal(ledger.used, 2); assert.equal(ledger.ceiling, 5);
  assert.equal(ledger.records.length, 2);
  for (const [i, r] of ledger.records.entries()) {
    assert.equal(r.frame, i + 1);
    assert.equal(r.countingLevel, "stream-call");
    assert.match(r.countingNote, /provider-internal retries are not visible/);
    assert.equal(r.provenanceKind, "pinned-extension");
    assert.deepEqual({ ...r.provenance, identityHash: "x" }, { name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", identityHash: "x", providerId: "anthropic", api: API });
    assert.equal(r.dtoHash, s.dto.dtoHash);
    assert.equal(r.status, "completed");
    assert.equal(r.stopReason, "stop");
  }
  assert.deepEqual(ledger.records[1].usage, { input: 20, output: 8, cacheRead: 3, cacheWrite: 2, tokens: 30 });
  assert.ok(Object.isFrozen(ledger.records[0]));
});

test("GY identity drift refuses before the call and is not counted (provider object, stream function, pin file, definition)", async (t) => {
  const s = setup(t, "ok");
  await s.w.frame(ctx("one"));
  s.provider.streamSimple = function swapped() { throw new Error("must not be called"); };
  await assert.rejects(s.w.frame(ctx("two")), /EXTENSION_IDENTITY_DRIFT/);
  assert.equal(s.calls.length, 1);
  assert.equal(s.w.ledger().used, 1);
  await assert.rejects(s.w.frame(ctx("three")), /EXTENSION_WIRE_POISONED/);

  const s2 = setup(t, "ok");
  s2.map.set("anthropic", fakeProvider().provider);
  await assert.rejects(s2.w.frame(ctx("x")), /EXTENSION_IDENTITY_DRIFT/);
  const s3 = setup(t, "ok");
  writeFileSync(s3.fake.entry, "export default function () { /* drift */ }\n");
  await assert.rejects(s3.w.frame(ctx("x")), /EXTENSION_IDENTITY_DRIFT/);
  const s4 = setup(t, "ok");
  s4.provider.getModels = () => [model({ maxTokens: 999 })];
  await assert.rejects(s4.w.frame(ctx("x")), /EXTENSION_IDENTITY_DRIFT/);
  const s5 = setup(t, "ok");
  let hostOk = true;
  const w5 = wire.openGoalExtensionPaidWire({ registry: s5.registry, raw: s5.raw, captured: s5.captured, dto: s5.dto, ceiling: 2,
    assertHostCurrent: () => { if (!hostOk) throw new Error("GOAL_SDK_HOST_ORIGINAL_MODEL_RETIRED"); } });
  hostOk = false;
  await assert.rejects(w5.frame(ctx("x")), /EXTENSION_IDENTITY_DRIFT/);
  for (const x of [s2, s3, s4]) assert.equal(x.calls.length, 0);
  assert.equal(s5.calls.length, 0);
});

test("GY ceiling: reserved before the call; at ceiling no call is made", async (t) => {
  const s = setup(t, "ok", 2);
  await s.w.frame(ctx("1")); await s.w.frame(ctx("2"));
  await assert.rejects(s.w.frame(ctx("3")), /REQUEST_CEILING_REACHED/);
  assert.equal(s.calls.length, 2);
  assert.equal(s.w.ledger().used, 2);
  assert.throws(() => wire.openGoalExtensionPaidWire({ registry: s.registry, raw: s.raw, captured: s.captured, dto: s.dto, ceiling: 0 }), /CEILING_REQUIRED/);
});

for (const behaviour of ["throw", "error", "no-terminal", "two-done"]) {
  test(`GY UNKNOWN on ambiguity (${behaviour}): counted, no retry, wire poisoned`, async (t) => {
    const s = setup(t, behaviour);
    const r = await s.w.frame(ctx("1"));
    assert.equal(r.status, "UNKNOWN");
    assert.equal(s.calls.length, 1);
    const ledger = s.w.ledger();
    assert.equal(ledger.used, 1);
    assert.equal(ledger.records[0].status, "UNKNOWN");
    assert.equal(ledger.records[0].usage, undefined);
    assert.equal(ledger.records[0].countingLevel, "stream-call");
    await assert.rejects(s.w.frame(ctx("2")), /EXTENSION_WIRE_POISONED/);
    assert.equal(s.calls.length, 1);
  });
}
