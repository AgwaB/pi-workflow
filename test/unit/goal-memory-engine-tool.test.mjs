import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
const base = new URL("../../tools/release/", import.meta.url);

test("SOURCE-only real engine fixture is confined to the exact approved root and never uses private piCommand or API test setters", async () => {
  const source = await readFile(new URL("qualify-goal-memory-engine.mjs", base), "utf8");
  assert.ok(source.includes('const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a"'));
  assert.ok(source.includes("assertMemoryStartupEnvironment(process.env)"));
  assert.ok(source.includes("api.runSubagent({ backend:")); assert.ok(source.includes("headlessBootstrap: bootstrap, durableLaunchBarrier: descriptor"));
  assert.equal(source.includes("piCommand:"), false); assert.equal(source.includes("setSubagentApiForTests("), false);
  assert.ok(source.includes("api.waitForDurableLaunchBarrierV2Ready(descriptor)"));
  assert.ok(source.includes("api.waitForDurableLaunchBarrierV2Ack(descriptor, resolution.decision)"));
  assert.ok(source.includes("api.assertDurableLaunchBarrierV2ExecutionAuthorized(descriptor, ack)"));
});

test("SOURCE-only negative case mutates only the disposable entry after actual READY and preserves the real failed run", async () => {
  const source = await readFile(new URL("qualify-goal-memory-engine.mjs", base), "utf8");
  const ready = source.indexOf("ready = await api.waitForDurableLaunchBarrierV2Ready"), mutation = source.indexOf("const target = join(bootstrapRoot, bootstrap.entry)"), release = source.indexOf("resolution = await api.resolveDurableLaunchBarrierV2Release");
  assert.ok(ready >= 0 && ready < mutation && mutation < release);
  assert.ok(source.includes('waited.snapshot.status, readyRevoke ? "cancelled" : readySourceDrift ? "failed" : "completed"'));
  assert.ok(source.includes('assert.equal(snapshot.failureKind, readyRevoke ? "user_cancelled" : "validation")'));
  assert.ok(source.includes('event.type === "attempt.process_started"'));
});

test("SOURCE-only builtin fixture uses the actual reusable factory and a pre-READY declared observer, not a replacement provider or CLI", async () => {
  const child = await readFile(new URL("goal-sdk-memory-factory-child.mjs", base), "utf8");
  assert.ok(child.includes("await createMemoryHeadlessRuntime({ sdk, ai, args: invocation.args, loaded, cwd: process.cwd(), agentDir })"));
  assert.equal(child.includes("sdk.createAgentSession("), false); assert.equal(child.includes("pi.registerProvider("), false);
  assert.ok(child.includes('modelRuntime.setRuntimeApiKey("openai", KEY)'));
  assert.ok(child.includes('sdk.runPrintMode(runtime, { mode: "json", messages: [invocation.prompt] })'));
  assert.ok(child.includes('body.max_output_tokens, 64')); assert.equal(child.includes("console.log("), false);
  assert.ok(child.includes('runtime.session.model.api, "openai-responses"'));
  assert.ok(child.includes('https://api.openai.com/v1/responses')); assert.ok(child.includes('type: "response.completed"'));
  const parent = await readFile(new URL("qualify-goal-memory-engine.mjs", base), "utf8");
  assert.ok(parent.includes('entry: reusableFactory ? "goal-sdk-memory-factory-child.mjs"'));
  assert.ok(parent.indexOf('name = "memory-factory-observer.ts"') < parent.indexOf("api.runSubagent("));
  assert.ok(parent.includes('max_output_tokens: 64'));
});

test("SOURCE-only READY revocation uses the public one-use decision and preserves cancelled rather than completed status", async () => {
  const source = await readFile(new URL("qualify-goal-memory-engine.mjs", base), "utf8");
  assert.ok(source.includes('if (readyRevoke) {\n    resolution = await api.revokeDurableLaunchBarrierV2(descriptor'));
  assert.ok(source.includes('record.resolution = resolution; assert.equal(resolution.outcome, "revoked")'));
  assert.ok(source.includes('readyRevoke ? "cancelled"'));
  assert.ok(source.includes('readyRevoke ? "user_cancelled"'));
});

test("SOURCE-only fixture child lets the genuine SDK produce JSON protocol events instead of a fake CLI emitter", async () => {
  const source = await readFile(new URL("goal-sdk-memory-fixture-child.mjs", base), "utf8");
  assert.ok(source.includes('sdk.runPrintMode(runtime, { mode: "json", messages: [invocation.prompt] })'));
  assert.equal(source.includes("console.log("), false); assert.equal(source.includes("process.stdout.write("), false);
  assert.ok(source.includes("assertMemorySdkParsedArguments(invocation, sdk.parseArgs(invocation.args))"));
  assert.ok(source.includes('assert.equal(invocation.model, "memory-sdk-fixture/fixture-echo")'));
  assert.ok(source.includes('assert.equal(invocation.thinking, "off")'));
  assert.ok(source.includes("assert.deepEqual(invocation.tools, [])"));
});

test("SOURCE-only child constructor overrides every file-backed SDK default before any model prompt", async () => {
  const source = await readFile(new URL("goal-sdk-memory-fixture-child.mjs", base), "utf8");
  for (const exact of ["credentials: new ai.InMemoryCredentialStore()", "modelsStore: new ai.InMemoryModelsStore()", "modelsPath: null",
    "refreshOnCreate: false", "allowModelNetwork: false", "sdk.SettingsManager.inMemory", "sdk.SessionManager.inMemory",
    'persist: false', 'cacheWarming: "off"', "record.fetchAttempts === 1", "assertMemoryActorRequest(input, init)"])
    assert.ok(source.includes(exact), exact);
  assert.equal(source.includes("AuthStorage.create("), false); assert.equal(source.includes("DefaultResourceLoader("), false);
  assert.ok(source.indexOf("Object.assign(process.env") < source.indexOf("await import("));
  assert.ok(source.indexOf("globalThis.fetch =") < source.indexOf("await import("));
});
