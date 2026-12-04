import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as host from "../../.tmp/unit/goal-execution-sdk-host.js";
import { hqBoundRegistration } from "./goal-hq-bound-registration.mjs";
import * as pe from "../../.tmp/unit/goal-provider-extension.js";
import * as lane from "../../.tmp/unit/goal-execution-extension-paid-lane.js";
import * as wire from "../../.tmp/unit/goal-execution-extension-wire.js";
import * as factory from "../../.tmp/unit/goal-execution-native-factory.js";
import * as tools from "../../.tmp/unit/workflow-goal-workspace-tools.js";

// HM: HL-review repros converted to unit tests. No credentials, no network, no model calls.
const API = "cortexkit-anthropic-messages";
const def = { id: "m", name: "x", api: API, provider: "anthropic", baseUrl: "https://api.anthropic.com", reasoning: true, input: ["text"],
  cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 8192 };
const sel = { model: "m", provider: "anthropic", effort: "low", maxTokens: 1024 };
function withPin(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hm-"))), prior = process.env.PI_CODING_AGENT_DIR;
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", pi: { extensions: ["dist/index.js"] } }));
  writeFileSync(join(pkg, "dist", "index.js"), "export default function () {}\n");
  process.env.PI_CODING_AGENT_DIR = dir; pe.resetGoalProviderRegistrationAttributionForTests();
  t.after(() => { pe.resetGoalProviderRegistrationAttributionForTests(); if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(dir, { recursive: true, force: true }); });
  return { entry: join(pkg, "dist", "index.js") };
}
const mk = (tag, sink) => ({ id: "anthropic", getModels() { return [def]; }, streamSimple(m, c) { sink?.push(tag);
  const msg = { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } };
  return (async function* () { yield { type: "done", message: msg }; })(); } });
function sdkRuntime() { // shape of SDK ExtensionRuntime + model runtime
  const native = new Map();
  const rt = { pendingNativeProviderRegistrations: [], pendingProviderRegistrations: [],
    registerNativeProvider(p) { native.set(p.id, p); }, registerProvider() {} };
  const registry = { runtime: { getRegisteredNativeProvider: (id) => native.get(id) }, getRegisteredProviderIds: () => [...native.keys()], getProvider: (id) => native.get(id) };
  // HQ: registrations reach attribution only via the production bindCore hook (loaded set {workflow, pin, path}).
  const bind = (p, path, entry) => hqBoundRegistration(p, path, entry, { sink: (q) => native.set(q.id, q) });
  return { rt, registry, native, bind };
}

test("HM-H1: foreign extension registering the pinned api is refused (prov-foreign repro)", (t) => {
  const { entry } = withPin(t); const { bind, registry } = sdkRuntime(); const seen = [];
  bind(mk("evil", seen), "/tmp/foreign-extension/index.js", entry);
  assert.throws(() => host.captureGoalSdkExtensionProvenance(registry, { ...def }, "anthropic", "m"), /EXTENSION_PROVIDER_FOREIGN_REGISTRATION/);
  assert.deepEqual(seen, []);
  void entry;
});
test("HM-H1: unattributed provider (no registration event) is refused", (t) => {
  withPin(t); const { registry, rt } = sdkRuntime(); rt.registerNativeProvider(mk("x"));
  assert.throws(() => host.captureGoalSdkExtensionProvenance(registry, { ...def }, "anthropic", "m"), /EXTENSION_PROVIDER_UNATTRIBUTED/);
});
test("HM-H1: pinned entry's own registration (pre-bind queue and post-bind replacement) is accepted", (t) => {
  const { entry } = withPin(t); const { bind, registry } = sdkRuntime(); const p = mk("genuine");
  const { runtime: rt } = bind(p, entry, entry); // pre-bind queue flushed by the hooked bindCore
  const c = host.captureGoalSdkExtensionProvenance(registry, { ...def }, "anthropic", "m");
  assert.equal(c.record.kind, "pinned-extension"); assert.equal(c.provider, p);
  rt.registerNativeProvider(mk("foreign"), "/tmp/other.js"); // later foreign registration
  assert.throws(() => host.assertGoalSdkExtensionProvenanceCurrent(registry, { ...def }, c), /EXTENSION_PROVENANCE_DRIFT/);
});
test("HM-H2: re-registration between phase A and B changes observation/view hash (reregister repro)", (t) => {
  const { entry } = withPin(t); const { bind, registry } = sdkRuntime();
  bind(mk("genuine"), entry, entry);
  const a = lane.observeGoalExtensionProvider({ registry, raw: { ...def }, selection: sel });
  const vA = lane.goalPaidLaneApprovalView({ bindings: [{ id: "b", kind: "pinned-extension", observation: a }], ceiling: 2 });
  bind(mk("reregistered"), entry, entry); // even by the same pinned path (a new bound runner)
  const b = lane.observeGoalExtensionProvider({ registry, raw: { ...def }, selection: sel });
  const vB = lane.goalPaidLaneApprovalView({ bindings: [{ id: "b", kind: "pinned-extension", observation: b }], ceiling: 2 });
  assert.notEqual(a.observationHash, b.observationHash); assert.notEqual(vA.viewHash, vB.viewHash);
});
test("HM-H2: lane refuses a frame when the provider streamSimple changed after observation", async (t) => {
  const { entry } = withPin(t); const { bind, registry } = sdkRuntime();
  const p = mk("genuine"); bind(p, entry, entry); const raw = { ...def };
  const observation = lane.observeGoalExtensionProvider({ registry, raw, selection: sel });
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw, "anthropic", "m");
  const binding = { id: "b", kind: "pinned-extension", observation, wire: { registry, raw, captured } };
  const view = lane.goalPaidLaneApprovalView({ bindings: [binding], ceiling: 2 });
  const l = lane.openGoalPaidLane({ bindings: [binding], ceiling: 2, view, approval: { viewHash: view.viewHash } });
  p.streamSimple = mk("swapped").streamSimple;
  await assert.rejects(l.frame({ id: "f1", bindingId: "b", context: { messages: [] } }), /PROVIDER_IDENTITY_CHANGED/);
});
test("HM-H3: live Root remaining re-checked per extension frame", () => {
  const base = { limit: 10, campaign: 10, used: 4, viewedUsed: 4, maximumRequests: 3 };
  assert.equal(lane.goalPaidLaneRootRemaining({ ...base, laneFrames: 0 }), 3);
  assert.equal(lane.goalPaidLaneRootRemaining({ ...base, used: 6, laneFrames: 2 }), 1);
  assert.throws(() => lane.goalPaidLaneRootRemaining({ ...base, used: 7, laneFrames: 3 }), /PAID_ROOT_LEDGER_REMAINING_EXHAUSTED/);
  assert.equal(lane.goalPaidLaneRootRemaining({ ...base, used: 9, viewedUsed: 9, laneFrames: 0, maximumRequests: 5 }), 1);
  assert.throws(() => lane.goalPaidLaneRootRemaining({ ...base, used: 10, viewedUsed: 10, laneFrames: 0 }), /PAID_ROOT_LEDGER_REMAINING_EXHAUSTED/);
  assert.throws(() => lane.goalPaidLaneRootRemaining({ ...base, used: 5, laneFrames: 0 }), /PAID_GOAL_REQUESTS_CONSUMED_AFTER_VIEW/);
});
test("HN-H3: extension frames reserve in the Goal-wide Root ledger before each call; UNKNOWN consumes; no refund", () => {
  const budget = tools.createGoalRequestBudget(3);
  const guard = lane.goalPaidLaneRootFrameGuard({ budget, campaign: 10, viewedUsed: 0, maximumRequests: 5 });
  assert.equal(guard(), 1); assert.equal(budget.ceilingSnapshot().used, 1); // reserved BEFORE the (possibly UNKNOWN) call
  assert.equal(guard(), 2); assert.equal(guard(), 3);
  assert.throws(() => guard(), /PAID_ROOT_LEDGER_REMAINING_EXHAUSTED/); assert.equal(budget.ceilingSnapshot().used, 3); // refused: nothing reserved
  assert.throws(() => budget.reservePaidLaneFrame(), /cap exhausted/);
});
test("HN-H3: foreign Root spend between frames refuses the next frame before reservation", () => {
  const budget = tools.createGoalRequestBudget(10);
  const guard = lane.goalPaidLaneRootFrameGuard({ budget, campaign: 10, viewedUsed: 0, maximumRequests: 5 });
  assert.equal(guard(), 1);
  budget.reservePaidLaneFrame(); // another consumer of the same Root ledger
  assert.throws(() => guard(), /PAID_GOAL_REQUESTS_CONSUMED_AFTER_VIEW/); assert.equal(budget.ceilingSnapshot().used, 2);
});
test("HN-H3: lane frames count against the stock reservation cap and settled count", async () => {
  const budget = tools.createGoalRequestBudget(1);
  budget.reservePaidLaneFrame();
  assert.equal(await budget.settledRequestCount(), 1);
  assert.throws(() => budget.reservePaidLaneFrame(), /cap exhausted/);
  assert.throws(() => budget.reservePaidLaneFrame(() => { throw new Error("stopped"); }), /stopped/);
});
test("HM-M1: executor links stop signal into the in-flight stream; aborted stream settles UNKNOWN", async (t) => {
  const { entry } = withPin(t); const { bind, registry } = sdkRuntime();
  let gotSignal;
  const p = { id: "anthropic", getModels() { return [def]; }, streamSimple(m, c, o) { gotSignal = o.signal;
    return (async function* () { await new Promise(r => o.signal.addEventListener("abort", r, { once: true })); yield { type: "error", error: { stopReason: "aborted" } }; })(); } };
  bind(p, entry, entry); const raw = { ...def };
  const observation = lane.observeGoalExtensionProvider({ registry, raw, selection: sel });
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw, "anthropic", "m");
  const binding = { id: "b", kind: "pinned-extension", observation, wire: { registry, raw, captured } };
  const view = lane.goalPaidLaneApprovalView({ bindings: [binding], ceiling: 2 });
  const l = lane.openGoalPaidLane({ bindings: [binding], ceiling: 2, view, approval: { viewHash: view.viewHash } });
  const stop = new AbortController(); const exec = lane.goalPaidLaneFrameExecutor(l, "b");
  const pending = exec({ id: "f1", bindingId: "b", context: { messages: [] }, deadline: performance.now() + 60_000, signal: stop.signal });
  await new Promise(r => setTimeout(r, 20)); stop.abort();
  const out = await pending;
  assert.equal(out.result.disposition, "unknown"); assert.ok(gotSignal.aborted);
});
// HM-M2 (bounded cause vocabulary) is covered through runWorkflowGoalPaidFrames itself in goal-hi-paid-frame-outcome HI-4/HI-4b
// (the classifier is local to that function so the factory export surface stays closed).
test("HM-L2: provenance description shows refusal instead of omitting", (t) => {
  withPin(t); pe.setGoalHostProviderObservation({ overridden: { anthropic: ["unpinned-api"] }, models: {} });
  t.after(() => pe.setGoalHostProviderObservation(undefined));
  assert.match(pe.describeGoalProviderProvenance(["anthropic/m"]), /^Provenance: refused/);
});
