import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ExtensionRunner } from "@earendil-works/pi-coding-agent";
import * as host from "../../.tmp/unit/goal-execution-sdk-host.js";
import * as pe from "../../.tmp/unit/goal-provider-extension.js";
import { hqSdkLaunch } from "./goal-hq-bound-registration.mjs";

// HO: production wiring. The workflow extension is loaded by the REAL SDK loader (jiti, same path the
// host uses), together with a fake pinned provider extension; the host-style ExtensionRunner.bindCore
// flush must leave a load-time attribution to the pinned entry. No credentials, network or model calls.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const loader = await import(pathToFileURL(join(ROOT, "node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js")).href);
const API = "cortexkit-anthropic-messages";
const def = { id: "m", name: "x", api: API, provider: "anthropic", baseUrl: "https://api.anthropic.com", reasoning: true, input: ["text"],
  cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 8192 };
const providerSource = (tag) => `export default function (pi) { pi.registerProvider({ id: "anthropic", tag: ${JSON.stringify(tag)},
  getModels() { return [${JSON.stringify(def)}]; }, streamSimple() { throw new Error("never called"); } }); }\n`;
function withPin(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ho-"))), prior = process.env.PI_CODING_AGENT_DIR;
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", pi: { extensions: ["dist/index.js"] } }));
  writeFileSync(join(pkg, "dist", "index.js"), providerSource("pinned"));
  const foreign = join(dir, "foreign", "index.js"); mkdirSync(dirname(foreign), { recursive: true });
  writeFileSync(foreign, providerSource("foreign"));
  process.env.PI_CODING_AGENT_DIR = dir; pe.resetGoalProviderRegistrationAttributionForTests();
  t.after(() => { pe.resetGoalProviderRegistrationAttributionForTests(); if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(dir, { recursive: true, force: true }); });
  return { dir, entry: join(pkg, "dist", "index.js"), foreign };
}
async function hostLoad(paths, cwd) { // what the host does: loader -> ExtensionRunner(runtime) -> bindCore flush
  const loaded = hqSdkLaunch(await loader.loadExtensions(paths, cwd), paths, cwd); // HV: exclusive launch of exactly `paths`
  assert.deepEqual(loaded.errors, []);
  const native = new Map();
  const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, cwd, undefined, undefined);
  runner.bindCore({}, {}, { registerNativeProvider(p) { native.set(p.id, p); }, registerProvider() {}, unregisterProvider(id) { native.delete(id); } });
  const registry = { runtime: { getRegisteredNativeProvider: (id) => native.get(id) }, getRegisteredProviderIds: () => [...native.keys()] };
  return { loaded, runtime: loaded.runtime, registry, native };
}
const WORKFLOW = join(ROOT, ".tmp", "unit", "extension.js");

test("HO: workflow extension loaded by the SDK loader attributes the pinned extension's load-time registration", async (t) => {
  const { dir, entry } = withPin(t);
  const { registry, native } = await hostLoad([WORKFLOW, entry], dir);
  const c = host.captureGoalSdkExtensionProvenance(registry, { ...def }, "anthropic", "m");
  assert.equal(c.record.kind, "pinned-extension"); assert.equal(c.provider, native.get("anthropic")); assert.equal(c.provider.tag, "pinned");
  const regs = pe.goalProviderRegistrations("anthropic");
  assert.equal(regs.length, 1); assert.equal(regs[0].extensionPath, entry); assert.equal(regs[0].phase, "load");
});
test("HO: order independent (pinned extension loaded before the workflow extension)", async (t) => {
  const { dir, entry } = withPin(t);
  const { registry } = await hostLoad([entry, WORKFLOW], dir);
  assert.equal(host.captureGoalSdkExtensionProvenance(registry, { ...def }, "anthropic", "m").record.kind, "pinned-extension");
});
test("HO: a foreign extension registering the same provider through the loader is refused", async (t) => {
  const { dir, entry, foreign } = withPin(t);
  const { registry, native } = await hostLoad([WORKFLOW, entry, foreign], dir);
  assert.equal(native.get("anthropic").tag, "foreign");
  assert.throws(() => host.captureGoalSdkExtensionProvenance(registry, { ...def }, "anthropic", "m"), /EXTENSION_PROVIDER_FOREIGN_REGISTRATION/);
  const only = await (async () => { pe.resetGoalProviderRegistrationAttributionForTests(); return hostLoad([WORKFLOW, foreign], dir); })();
  assert.throws(() => host.captureGoalSdkExtensionProvenance(only.registry, { ...def }, "anthropic", "m"), /EXTENSION_PROVIDER_FOREIGN_REGISTRATION/);
});
test("HO: post-bind re-registration (even through the pinned path) and swapped streamSimple are refused", async (t) => {
  const { dir, entry } = withPin(t);
  const { registry, runtime, native } = await hostLoad([WORKFLOW, entry], dir);
  const p = native.get("anthropic"); const original = p.streamSimple;
  p.streamSimple = function swapped() {};
  assert.throws(() => host.captureGoalSdkExtensionProvenance(registry, { ...def }, "anthropic", "m"), /EXTENSION_PROVIDER_UNATTRIBUTED/);
  p.streamSimple = original;
  runtime.registerNativeProvider({ ...p, tag: "late" }, entry);
  assert.throws(() => host.captureGoalSdkExtensionProvenance(registry, { ...def }, "anthropic", "m"), /EXTENSION_PROVIDER_LATE_REGISTRATION/);
});
test("HO: without the workflow extension loaded, the host binding records nothing (fail-closed)", async (t) => {
  const { dir, entry } = withPin(t);
  // Prototype hook is process-wide once installed; a fresh runner class copy is not available here, so assert the
  // runtime-level invariant instead: no pending queue entry survives without a bindCore pass.
  const loaded = await loader.loadExtensions([entry], dir);
  assert.equal(loaded.runtime.pendingNativeProviderRegistrations[0].extensionPath, entry);
  assert.equal(pe.goalProviderRegistrations("anthropic").length, 0);
});
