import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as host from "../../.tmp/unit/goal-execution-sdk-host.js";
import { describeGoalProviderProvenance, setGoalHostProviderObservation } from "../../.tmp/unit/goal-provider-extension.js";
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

// GX: fake pinned extension package on disk (temp agent dir), fake registry. No credentials, no network.
function fakeAgentDir({ name = "@cortexkit/pi-anthropic-auth", version = "2.6.0" } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gx-prov-")));
  const pkg = join(dir, "npm", "node_modules", ...name.split("/"));
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, version, pi: { extensions: ["dist/index.js"] } }));
  writeFileSync(join(pkg, "dist", "index.js"), "export default function () {}\n");
  return { dir, entry: join(pkg, "dist", "index.js") };
}
class Runtime { constructor(map) { this.map = map; } getRegisteredNativeProvider(id) { return this.map.get(id); } }
class Registry {
  constructor(map) { this.runtime = new Runtime(map); }
  getRegisteredProviderIds() { return [...this.runtime.map.keys()]; }
}
const raw = (api = "cortexkit-anthropic-messages") => ({ provider: "anthropic", id: "claude-haiku-5-5", api });
function withDir(t, options) {
  hnReset();
  const fake = fakeAgentDir(options), prior = process.env.PI_CODING_AGENT_DIR;
  hnEntry = fake.entry;
  process.env.PI_CODING_AGENT_DIR = fake.dir;
  t.after(() => { hnReset();  if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(fake.dir, { recursive: true, force: true }); });
  return fake;
}

test("GX accept: provider registered by the pinned extension gets a pinned-extension record", (t) => {
  withDir(t);
  const provider = { id: "anthropic" }, registry = new Registry(new Map([["anthropic", pinnedRegistration(provider)]]));
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw(), "anthropic", "claude-haiku-5-5");
  assert.equal(captured.provider, provider);
  assert.deepEqual({ ...captured.record, identityHash: "x" }, { schema: "goal-extension-provenance/v1", kind: "pinned-extension",
    name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", identityHash: "x", providerId: "anthropic",
    modelId: "claude-haiku-5-5", api: "cortexkit-anthropic-messages" });
  assert.match(captured.record.identityHash, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(captured.record));
  host.assertGoalSdkExtensionProvenanceCurrent(registry, raw(), captured); // unchanged -> ok
  assert.match(host.formatGoalSdkProvenanceLine(captured.record), /^Provenance: pinned-extension @cortexkit\/pi-anthropic-auth@2\.6\.0 \(identity [0-9a-f]{12}\) anthropic\/cortexkit-anthropic-messages$/);
  const meta = host.inspectGoalSdkHostMetadata([{ ...raw(), name: "h", baseUrl: "https://api.anthropic.com", reasoning: false, input: ["text"],
    cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 }],
    { id: "b", provider: "anthropic", model: "claude-haiku-5-5", effort: "off", maxTokens: 50 }, captured.record);
  // GY: the pinned extension api now passes the extension DTO branch (was the GX blocker).
  assert.equal(meta.available, true, meta.reason);
  assert.equal(meta.model.api, "cortexkit-anthropic-messages");
});

test("GX refuse: unpinned api, mismatched version, unregistered provider", (t) => {
  withDir(t, { version: "2.5.9" });
  const registry = new Registry(new Map([["anthropic", { id: "anthropic" }]]));
  assert.throws(() => host.captureGoalSdkExtensionProvenance(registry, raw("someone-else-messages"), "anthropic", "claude-haiku-5-5"), /EXTENSION_PROVIDER_UNPINNED/);
  assert.throws(() => host.captureGoalSdkExtensionProvenance(registry, raw(), "anthropic", "claude-haiku-5-5"), /EXTENSION_PROVIDER_UNPINNED/);
  assert.throws(() => host.captureGoalSdkExtensionProvenance(new Registry(new Map()), raw(), "anthropic", "claude-haiku-5-5"), /EXTENSION_PROVIDER_NOT_REGISTERED/);
  // forged view data never passes as pinned when name/version differ from the policy
  assert.equal(host.inspectGoalSdkHostMetadata([], {}, { schema: "goal-extension-provenance/v1" }).available, false);
});

test("GX drift between capture and wire refuses before wire (file identity, provider object, api)", (t) => {
  const fake = withDir(t);
  const map = new Map([["anthropic", pinnedRegistration({ id: "anthropic" })]]), registry = new Registry(map);
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw(), "anthropic", "claude-haiku-5-5");
  writeFileSync(fake.entry, "export default function () { /* drift */ }\n");
  assert.throws(() => host.assertGoalSdkExtensionProvenanceCurrent(registry, raw(), captured), /EXTENSION_PROVENANCE_DRIFT/);
  writeFileSync(fake.entry, "export default function () {}\n");
  host.assertGoalSdkExtensionProvenanceCurrent(registry, raw(), captured);
  map.set("anthropic", { id: "anthropic" }); // re-registered different object
  assert.throws(() => host.assertGoalSdkExtensionProvenanceCurrent(registry, raw(), captured), /EXTENSION_PROVENANCE_DRIFT/);
  map.set("anthropic", captured.provider);
  assert.throws(() => host.assertGoalSdkExtensionProvenanceCurrent(registry, raw("anthropic-messages"), captured), /EXTENSION_PROVENANCE_DRIFT/);
  map.delete("anthropic");
  assert.throws(() => host.assertGoalSdkExtensionProvenanceCurrent(registry, raw(), captured), /EXTENSION_PROVENANCE_DRIFT/);
});

test("GX stock provider path unchanged: stock view hash identical, pre-wire refusal present in sources", async () => {
  const stock = { schema: "sdk-request-auth-provenance/v1", source: "stock-builtin", overlays: "none", providerId: "anthropic", modelId: "m", epoch: 2 };
  const m = { provider: "anthropic", id: "m", api: "anthropic-messages", name: "m", baseUrl: "https://api.anthropic.com", reasoning: false,
    input: ["text"], cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 };
  const r = host.inspectGoalSdkHostMetadata([m], { id: "b", provider: "anthropic", model: "m", effort: "off", maxTokens: 50 }, stock);
  assert.equal(r.available, true);
  assert.deepEqual(r.authSource, stock);
  assert.equal(host.formatGoalSdkProvenanceLine(stock), "Provenance: stock-builtin (SDK request-auth provenance)");
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../../src/goal-execution-sdk-host.ts", import.meta.url), "utf8");
  assert.match(src, /source = f\.capture\.invoke\(raw\); \/\/ Stock SDK provenance first, unchanged\./);
  assert.equal(src.match(/if \(state\.extension\) fail\("EXTENSION_AMBIENT_AUTH_NOT_READ"\);/g)?.length, 2);
  assert.match(src, /export function assertWorkflowGoalSdkModelWireCurrent/);
});

test("GX consent/paid line appears only for the pinned extension", (t) => {
  withDir(t);
  setGoalHostProviderObservation({ overridden: { anthropic: ["cortexkit-anthropic-messages"] }, models: {} });
  t.after(() => setGoalHostProviderObservation(undefined));
  assert.match(describeGoalProviderProvenance(["anthropic/claude-haiku-5-5"]), /^Provenance: pinned-extension @cortexkit\/pi-anthropic-auth@2\.6\.0 \(identity [0-9a-f]{12}\)/);
  setGoalHostProviderObservation({ overridden: {}, models: {} });
  assert.equal(describeGoalProviderProvenance(["anthropic/claude-haiku-5-5"]), undefined);
});

test("HN GX negative: unattributed / foreign-path / direct-registry providers are never pinned-extension", (t) => {
  const fake = withDir(t);
  // 1) no registration event at all (e.g. ctx.modelRegistry.registerProvider bypass)
  assert.throws(() => host.captureGoalSdkExtensionProvenance(new Registry(new Map([["anthropic", { id: "anthropic" }]])), raw(), "anthropic", "claude-haiku-5-5"), /EXTENSION_PROVIDER_UNATTRIBUTED/);
  // 2) attributed, but registered by a different extension path for the pinned id
  hnReset();
  const foreign = pinnedRegistration({ id: "anthropic" }, "/tmp/hn-foreign-extension/index.js");
  assert.throws(() => host.captureGoalSdkExtensionProvenance(new Registry(new Map([["anthropic", foreign]])), raw(), "anthropic", "claude-haiku-5-5"), /EXTENSION_PROVIDER_FOREIGN_REGISTRATION/);
  // 3) pinned entry registered object A, live registry holds unregistered object B
  hnReset(); pinnedRegistration({ id: "anthropic" }, fake.entry);
  assert.throws(() => host.captureGoalSdkExtensionProvenance(new Registry(new Map([["anthropic", { id: "anthropic" }]])), raw(), "anthropic", "claude-haiku-5-5"), /EXTENSION_PROVIDER_UNATTRIBUTED/);
});
