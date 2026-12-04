import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertMemoryHeadlessSession, memoryHeadlessResources } from "../../tools/release/goal-sdk-memory-runtime.mjs";
import { snapshotMemoryHeadlessArguments } from "../../tools/release/goal-sdk-memory-arguments.mjs";
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';

initialSdkTest("no-prompt factory probe has only explicit technical cases, never a scientific profile/default override", async () => {
  const { memoryFactoryProbeArguments } = await import("../../tools/release/qualify-goal-sdk-memory-runtime.mjs");
  for (const testCase of ["normal", "session-id", "unsupported-effort"]) {
    const probe = memoryFactoryProbeArguments(["--case", testCase]);
    const invocation = snapshotMemoryHeadlessArguments(probe.invocation);
    assert.equal(probe.testCase, testCase); assert.equal(invocation.model, "openai/gpt-4o");
    assert.equal(invocation.thinking, testCase === "unsupported-effort" ? "max" : "off");
    assert.equal(invocation.sessionId, testCase === "session-id" ? "memory-factory-technical-id" : undefined);
    assert.deepEqual(invocation.tools, []); assert.deepEqual(invocation.extensions, []);
  }
  assert.equal(memoryFactoryProbeArguments([]).testCase, "normal");
  for (const args of [["--case", "other"], ["--model", "other"], ["--case"], ["--case", "normal", "extra"]])
    assert.throws(() => memoryFactoryProbeArguments(args));
});

test("SOURCE-only probe calls the actual reusable factory with public SDK-loaded resources and submits no prompt", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-memory-runtime.mjs", import.meta.url), "utf8");
  assert.ok(source.includes("await createMemoryHeadlessRuntime({ sdk, ai, args: invocation, loaded, cwd, agentDir })"));
  assert.ok(source.includes('sdk.runPrintMode(runtime, { mode: "json", messages: [] })'));
  assert.ok(source.includes("prepared.assertCurrentProfile()")); assert.ok(source.includes("sdk.discoverAndLoadExtensions([]"));
  assert.equal(source.includes("sdk.createAgentSession("), false); assert.equal(source.includes(".prompt("), false);
  assert.ok(source.indexOf("assertMemoryStartupEnvironment(process.env)") < source.indexOf("await import("));
  assert.ok(source.indexOf("globalThis.fetch =") < source.indexOf("await import("));
});

// Inert profile/resource DATA only. These never construct a fake ExtensionAPI,
// invoke SDK handlers/constructors, or issue original Goal/admission/auth authority.
const invocation = { model: "openai/model-DATA", thinking: "high", tools: ["goal_candidate_read"], sessionId: "original-id-DATA" };
const model = { provider: "openai", id: "model-DATA", api: "openai-responses", contextWindow: 1000 };
function sessionData() {
  return { model: { ...model }, thinkingLevel: "high", getActiveToolNames: () => ["goal_candidate_read"],
    sessionManager: { getSessionFile: () => undefined, getSessionId: () => "original-id-DATA" } };
}

test("profile DATA checks exact whole model, effort, ordered tools, original ID and no persistent session", () => {
  assertMemoryHeadlessSession(sessionData(), model, invocation);
  for (const change of [s => s.model.id = "other", s => s.model.contextWindow = 2000, s => s.thinkingLevel = "max",
    s => s.getActiveToolNames = () => ["read"], s => s.sessionManager.getSessionFile = () => "/hidden-session.jsonl",
    s => s.sessionManager.getSessionId = () => "replaced-id"]) {
    const data = sessionData(); change(data); assert.throws(() => assertMemoryHeadlessSession(data, model, invocation));
  }
});

test("resource DATA composition preserves the SAME complete loader result and runtime reference", () => {
  const loaded = { extensions: [], errors: [], runtime: { DATA_ONLY: true } }, resources = memoryHeadlessResources(loaded, "exact literal prompt");
  assert.strictEqual(resources.getExtensions(), loaded); assert.strictEqual(resources.getExtensions().runtime, loaded.runtime);
  assert.equal(resources.getSystemPrompt(), "exact literal prompt"); assert.deepEqual(resources.getAgentsFiles(), { agentsFiles: [] });
  assert.deepEqual(resources.getSkills(), { skills: [], diagnostics: [] });
  assert.equal(Object.hasOwn(loaded, "approved"), false);
});

test("resources fail closed on load errors, reload and new contributions instead of ambient discovery", async () => {
  assert.throws(() => memoryHeadlessResources({ extensions: [], errors: ["load failed"], runtime: {} }, "prompt"));
  const resources = memoryHeadlessResources({ extensions: [], errors: [], runtime: {} }, "prompt");
  assert.throws(() => resources.extendResources({ path: "/other" })); await assert.rejects(resources.reload());
});

test("SOURCE-only memory factory has explicit stores/session/selection and no default services or auth lookup", async () => {
  const source = await readFile(new URL("../../tools/release/goal-sdk-memory-runtime.mjs", import.meta.url), "utf8");
  for (const exact of ["credentials: new ai.InMemoryCredentialStore()", "modelsStore: new ai.InMemoryModelsStore()", "modelsPath: null",
    "refreshOnCreate: false", "allowModelNetwork: false", "sdk.SettingsManager.inMemory", "sdk.SessionManager.inMemory",
    "options.sessionManager === sessionManager", 'model.api !== "pi-virtual"', "originalModel = structuredClone(model)",
    "ai.getSupportedThinkingLevels(model).includes(invocation.thinking)", "assertMemoryHeadlessSession(runtime.session, originalModel, invocation)"])
    assert.ok(source.includes(exact), exact);
  for (const forbidden of ["AuthStorage.create(", "createAgentSessionServices(", "DefaultResourceLoader(", "setRuntimeApiKey(",
    "getApiKeyAndHeaders(", "getAuth(", ".prompt(", "runPrintMode("])
    assert.equal(source.includes(forbidden), false, forbidden);
});
