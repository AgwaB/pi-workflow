#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// OFFLINE COMPONENT FIXTURE ONLY. Never use this entry for an original Goal or paid model.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assertMemoryStartupEnvironment, assertSdkInertModelState } from "./qualify-goal-sdk-memory-startup.mjs";
import { memoryActorFixtureSource, memoryActorStreamText, assertMemoryActorRequest, createMemoryExtensionResources } from "./qualify-goal-sdk-memory-extension.mjs";
import { snapshotMemoryHeadlessArguments, assertMemorySdkParsedArguments } from "./goal-sdk-memory-arguments.mjs";

const SDK = requireInitialSdkFixture("piCodingAgent");
const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a";
const SYSTEM = "SYNTHETIC SDK ENGINE COMPONENT ONLY. No Goals, files or tools.";
const PROMPT = "Return SDK_FIXTURE_OK.";
if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
const allowed = new Set(["PATH", "HOME", "PI_OFFLINE", "LANG", "LC_ALL", "PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON"]);
assert.ok(Object.keys(process.env).every(key => allowed.has(key)), "Unexpected child environment key");
const inertEnvironment = {};
for (const key of ["PATH", "HOME", "PI_OFFLINE", "LANG", "LC_ALL"]) inertEnvironment[key] = process.env[key];
assertMemoryStartupEnvironment(inertEnvironment);
const invocation = snapshotMemoryHeadlessArguments(process.argv.slice(2));
assert.equal(invocation.model, "memory-sdk-fixture/fixture-echo"); assert.equal(invocation.thinking, "off");
assert.equal(invocation.systemPrompt, SYSTEM); assert.equal(invocation.prompt, PROMPT);
assert.deepEqual(invocation.tools, []); assert.deepEqual(invocation.extensions, []);
assert.ok(process.cwd().startsWith(`${ROOT}/`), "Fixture cwd must stay in the explicitly approved disposable root");
const owned = await mkdtemp(join(process.cwd(), "memory-sdk-fixture-"));
const agentDir = join(owned, "agent"), discovery = join(owned, "discovery"), home = join(owned, "home"), tmp = join(owned, "tmp");
for (const path of [agentDir, discovery, home, tmp]) await mkdir(path, { mode: 0o700 });
Object.assign(process.env, { HOME: home, TMPDIR: tmp, PI_CODING_AGENT_DIR: agentDir, JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
const record = { schema: "goal-memory-engine-sdk-fixture-v1", scope: "GENERIC_ENGINE_SDK_FIXTURE_NOT_ORIGINAL_GOAL_OR_PAID", status: "failed",
  node: process.version, pid: process.pid, owned, SDK, fetchAttempts: 0, starts: 0, hooks: {}, errors: [], disposeReturned: false,
  durableBindingObserved: Object.hasOwn(process.env, "PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON"), originalGoal: "not-established", paidAuthority: false };
let ready = false, runtime, disposing;
globalThis.fetch = async (input, init) => {
  record.fetchAttempts++;
  assert.ok(ready && record.fetchAttempts === 1, "Only one explicit in-memory fixture request");
  record.request = await assertMemoryActorRequest(input, init);
  return new Response(memoryActorStreamText(), { status: 200, headers: { "content-type": "text/event-stream" } });
};
try {
  const sdk = await import(pathToFileURL(join(SDK, "dist/index.js")).href);
  const ai = await import(pathToFileURL(join(SDK, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
  assertMemorySdkParsedArguments(invocation, sdk.parseArgs(invocation.args));
  const fixture = join(owned, "fixture-provider.ts");
  await writeFile(fixture, memoryActorFixtureSource(), { flag: "wx", mode: 0o600 });
  const bus = sdk.createEventBus();
  bus.on("memory-sdk-fixture-event", value => {
    assert.equal(value.hasUI, false); assert.equal(value.mode, "json");
    record.hooks[value.kind] = (record.hooks[value.kind] ?? 0) + 1;
  });
  const loaded = await sdk.discoverAndLoadExtensions([fixture], discovery, agentDir, bus);
  assert.deepEqual(loaded.errors, []); assert.deepEqual(loaded.extensions.map(extension => extension.path), [fixture]);
  const resources = createMemoryExtensionResources(loaded, invocation.systemPrompt);
  const manager = sdk.SessionManager.inMemory(process.cwd(), invocation.sessionId === undefined ? undefined : { id: invocation.sessionId });
  let created = false;
  const factory = async ({ cwd, agentDir: actualAgent, sessionManager, sessionStartEvent }) => {
    assert.ok(!created && cwd === process.cwd() && actualAgent === agentDir && sessionManager === manager); created = true;
    const models = await sdk.ModelRuntime.create({ credentials: new ai.InMemoryCredentialStore(), modelsStore: new ai.InMemoryModelsStore(),
      modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
    const settings = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false, provider: { maxRetries: 0 } }, cacheWarming: "off" });
    try {
      const result = await sdk.createAgentSession({ cwd, agentDir, modelRuntime: models, settingsManager: settings, sessionManager, sessionStartEvent,
        resourceLoader: resources, tools: [], noTools: "all", thinkingLevel: "off" });
      return { ...result, services: { cwd, agentDir, modelRuntime: models, settingsManager: settings, resourceLoader: resources, diagnostics: [] }, diagnostics: [] };
    } catch (error) { await models.settleCredentialWrites(); throw error; }
  };
  runtime = await sdk.createAgentSessionRuntime(factory, { cwd: process.cwd(), agentDir, sessionManager: manager });
  assertSdkInertModelState(runtime.session.model); assert.equal(manager.getSessionFile(), undefined);
  if (invocation.sessionId !== undefined) assert.equal(manager.getSessionId(), invocation.sessionId);
  const available = await runtime.services.modelRuntime.getAvailable("memory-sdk-fixture"); assert.equal(available.length, 1);
  const model = runtime.services.modelRuntime.getModel("memory-sdk-fixture", "fixture-echo"); assert.ok(model);
  await runtime.session.setModel(model, { persist: false });
  assert.equal(runtime.session.thinkingLevel, "off"); assert.deepEqual(runtime.session.getActiveToolNames(), []);
  runtime.session.subscribe(event => { if (event.type === "agent_start") record.starts++; });
  const dispose = runtime.dispose.bind(runtime);
  runtime.dispose = () => disposing ??= (async () => { await dispose(); record.disposeReturned = true; })();
  ready = true;
  // The genuine public SDK writes its OWN session header and JSON event stream.
  // No CLI frames or assistant results are manufactured by this fixture entry.
  const code = await sdk.runPrintMode(runtime, { mode: "json", messages: [invocation.prompt] });
  ready = false;
  assert.equal(code, 0); assert.equal(runtime.session.getLastAssistantText(), "SDK_FIXTURE_OK");
  assert.equal(record.fetchAttempts, 1); assert.equal(record.starts, 1); assert.equal(record.disposeReturned, true);
  assert.deepEqual(record.hooks, { before_provider_request: 1, after_provider_response: 1, provider_stream_event: 3 });
  record.status = "passed";
} catch (error) {
  record.errors.push(error instanceof Error ? error.message : "Component fixture failure");
  if (runtime && !record.disposeReturned) {
    try { await runtime.dispose(); record.disposeReturned = true; }
    catch { record.errors.push("Actual SDK cleanup did not settle"); }
  }
}
await writeFile(join(process.cwd(), "sdk-memory-fixture-observation.json"), `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", mode: 0o600 });
process.exitCode = record.status === "passed" ? 0 : 1;
