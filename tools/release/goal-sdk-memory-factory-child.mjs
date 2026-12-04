#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// SYNTHETIC ENGINE COMPONENT ONLY: actual reusable factory + builtin native adapter.
// NONSECRET in-memory credential below is never an original Goal credential/source.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";
import { snapshotMemoryHeadlessArguments, assertMemorySdkParsedArguments } from "./goal-sdk-memory-arguments.mjs";
import { createMemoryHeadlessRuntime } from "./goal-sdk-memory-runtime.mjs";

const SDK = requireInitialSdkFixture("piCodingAgent");
const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a";
const KEY = "SYNTHETIC_MEMORY_FACTORY_NOT_A_SECRET";
// Native Responses DATA, not CLI/assistant frames. See the actual 1.5.2
// pi-ai processResponsesStream response.created/output_item/text/completed arms.
function responseFixtureText() {
  const item = { type: "message", id: "memory-factory-message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: "SDK_FIXTURE_OK", annotations: [] }] };
  const response = { id: "memory-factory-response", object: "response", model: "gpt-4o", status: "completed", output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
  return [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_text.delta", output_index: 0, item_id: item.id, content_index: 0, delta: "SDK_FIXTURE_OK" },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}
if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
assert.ok(Object.keys(process.env).every(key => ["PATH", "HOME", "PI_OFFLINE", "LANG", "LC_ALL", "PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON"].includes(key)));
assertMemoryStartupEnvironment(Object.fromEntries(["PATH", "HOME", "PI_OFFLINE", "LANG", "LC_ALL"].map(key => [key, process.env[key]])));
const invocation = snapshotMemoryHeadlessArguments(process.argv.slice(2));
assert.equal(invocation.model, "openai/gpt-4o"); assert.equal(invocation.thinking, "off");
assert.equal(invocation.systemPrompt, "SYNTHETIC SDK ENGINE COMPONENT ONLY. No Goals, files or tools.");
assert.equal(invocation.prompt, "Return SDK_FIXTURE_OK."); assert.deepEqual(invocation.tools, []);
assert.equal(invocation.extensions.length, 1); assert.ok(invocation.extensions[0].startsWith(`${ROOT}/`));
assert.ok(process.cwd().startsWith(`${ROOT}/`));
const owned = await mkdtemp(join(process.cwd(), "memory-factory-fixture-"));
const agentDir = join(owned, "agent"), discovery = join(owned, "discovery"), home = join(owned, "home"), tmp = join(owned, "tmp");
for (const path of [agentDir, discovery, home, tmp]) await mkdir(path, { mode: 0o700 });
Object.assign(process.env, { HOME: home, TMPDIR: tmp, PI_CODING_AGENT_DIR: agentDir, JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
const record = { schema: "goal-memory-engine-reusable-factory-fixture-v1", scope: "TECHNICAL_FACTORY_FIXTURE_NOT_GOAL_OR_SCIENCE",
  status: "failed", node: process.version, pid: process.pid, owned, fetchAttempts: 0, starts: 0, hooks: {}, disposeReturned: false,
  durableBindingObserved: Object.hasOwn(process.env, "PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON"),
  factory: "actual-createMemoryHeadlessRuntime", credential: "NONSECRET_EXPLICIT_SDK_IN_MEMORY_ONLY", originalGoal: "not-established", paidAuthority: false };
let ready = false, runtime, disposing;
globalThis.fetch = async (input, init) => {
  record.fetchAttempts++;
  assert.ok(ready && record.fetchAttempts === 1);
  const request = input instanceof Request ? input : undefined;
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : request?.url;
  assert.equal(url, "https://api.openai.com/v1/responses"); assert.equal(init?.method ?? request?.method, "POST");
  assert.equal(new Headers(init?.headers ?? request?.headers).get("authorization"), `Bearer ${KEY}`);
  const bytes = init?.body ?? (request ? await request.clone().text() : undefined);
  assert.equal(typeof bytes, "string"); assert.ok(Buffer.byteLength(bytes) <= 1024 * 1024);
  const body = JSON.parse(bytes);
  assert.equal(body.model, "gpt-4o"); assert.equal(body.stream, true); assert.equal(body.max_output_tokens, 64);
  assert.equal(body.max_tokens, undefined); assert.equal(body.max_completion_tokens, undefined); assert.ok(body.tools === undefined || body.tools.length === 0);
  record.request = { bytes: Buffer.byteLength(bytes), sha256: createHash("sha256").update(bytes).digest("hex"), declaredTechnicalCap: 64 };
  return new Response(responseFixtureText(),
    { status: 200, headers: { "content-type": "text/event-stream" } });
};
try {
  const sdk = await import(pathToFileURL(join(SDK, "dist/index.js")).href);
  const ai = await import(pathToFileURL(join(SDK, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
  assertMemorySdkParsedArguments(invocation, sdk.parseArgs(invocation.args));
  const bus = sdk.createEventBus();
  bus.on("memory-factory-fixture-event", value => {
    assert.equal(value.hasUI, false); assert.equal(value.mode, "json");
    record.hooks[value.kind] = (record.hooks[value.kind] ?? 0) + 1;
  });
  const loaded = await sdk.discoverAndLoadExtensions(invocation.extensions, discovery, agentDir, bus);
  assert.deepEqual(loaded.errors, []);
  const prepared = await createMemoryHeadlessRuntime({ sdk, ai, args: invocation.args, loaded, cwd: process.cwd(), agentDir });
  runtime = prepared.runtime; prepared.assertCurrentProfile();
  assert.equal(runtime.session.model.api, "openai-responses"); record.api = runtime.session.model.api;
  // The public method writes ONLY to this factory's explicitly in-memory store.
  // No FileAuthStorage, actual credential, OAuth or credential command is used.
  await runtime.services.modelRuntime.setRuntimeApiKey("openai", KEY);
  prepared.assertCurrentProfile();
  assert.equal(runtime.services.modelRuntime.getRegisteredProviderConfig("openai"), undefined);
  assert.equal(runtime.services.modelRuntime.getRegisteredNativeProvider("openai"), undefined);
  runtime.session.subscribe(event => { if (event.type === "agent_start") record.starts++; });
  const originalDispose = runtime.dispose.bind(runtime);
  runtime.dispose = () => disposing ??= (async () => { await originalDispose(); record.disposeReturned = true; })();
  ready = true;
  assert.equal(await sdk.runPrintMode(runtime, { mode: "json", messages: [invocation.prompt] }), 0);
  ready = false; prepared.assertCurrentProfile();
  assert.equal(runtime.session.getLastAssistantText(), "SDK_FIXTURE_OK");
  assert.equal(record.fetchAttempts, 1); assert.equal(record.starts, 1); assert.equal(record.disposeReturned, true);
  assert.deepEqual(record.hooks, { before_provider_request: 1, after_provider_response: 1, provider_stream_event: 5 });
  record.status = "passed";
} catch (error) {
  // Do not forward arbitrary SDK/provider errors that might someday include keys.
  record.error = "Reusable-factory technical component did not satisfy its fixed contract";
  if (runtime && !record.disposeReturned) {
    try { await runtime.dispose(); record.disposeReturned = true; }
    catch { record.cleanupError = "Owned SDK cleanup did not settle"; }
  }
}
await writeFile(join(process.cwd(), "sdk-memory-fixture-observation.json"), `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", mode: 0o600 });
process.exitCode = record.status === "passed" ? 0 : 1;
