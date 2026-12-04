#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// Actual public SDK/native projection + original stream; SYNTHETIC memory only.
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMemoryHeadlessRuntime } from "./goal-sdk-memory-runtime.mjs";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";
const REPORT = requireInitialSdkFixture("reportRoot");
const SDK = join(REPORT, "parallel-bm/sdk-summary-boundary/build-a/package");
const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a/auth-file-component-fparxdp8";
const KEY = "NONSECRET_NATIVE_COMPOSITION_ONLY";
export function compositionArguments(args) {
  assert.ok(args.length === 2 && args[0] === "--case" && ["normal", "refuse"].includes(args[1]));
  return args[1];
}
function responses() {
  const item = { type: "message", id: "native-auth-item", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: "NATIVE_AUTH_OK", annotations: [] }] };
  const response = { id: "native-auth-response", object: "response", model: "gpt-4o", status: "completed", output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
  return [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_text.delta", output_index: 0, item_id: item.id, content_index: 0, delta: "NATIVE_AUTH_OK" },
    { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response },
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}
export async function qualifyNativeComposition(args) {
  const testCase = compositionArguments(args);
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  const parent = await lstat(ROOT); assert.ok(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid() && (parent.mode & 0o7777) === 0o700);
  const root = await mkdtemp(join(ROOT, "native-composition-"));
  const cwd = join(root, "workspace"), agentDir = join(root, "agent");
  for (const name of ["home", "tmp", "workspace", "agent", "discovery"]) await mkdir(join(root, name), { mode: 0o700 });
  Object.assign(process.env, { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: agentDir, JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
  const record = { schema: "sdk-native-auth-composition-qualification-v1", scope: "SYNTHETIC_PUBLIC_SDK_NOT_ORIGINAL_GOAL_OR_AUTHORITY", node: process.version,
    testCase, root, sdkRoot: SDK, status: "failed", nativePrepareCalls: 0, composedStreamCalls: 0, authOperations: 0, getApiKeyCalls: 0, fetchCalls: 0, nativeEvents: {}, runtimeKeyMutations: 0 };
  let runtime, hostRuntime, frame, operation, disposeReturned = false;
  try {
    const { guardCounts } = await import(pathToFileURL(join(REPORT, "parallel-bh/sdk-owned-auth-operation/test/guard.mjs")).href);
    // Fixed in-memory HTTP DATA for the pristine builtin adapter, never a network request or CLI frame.
    globalThis.fetch = async (input, init) => {
      record.fetchCalls++; assert.equal(record.fetchCalls, 1); assert.equal(testCase, "normal");
      const request = input instanceof Request ? input : undefined;
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : request?.url;
      assert.equal(url, "https://api.openai.com/v1/responses"); assert.equal(init?.method ?? request?.method, "POST");
      const headers = new Headers(init?.headers ?? request?.headers);
      assert.equal(headers.get("authorization"), `Bearer ${KEY}`); assert.equal(headers.get("x-owned-fixture"), "native-composition");
      const body = JSON.parse(init?.body ?? await request.clone().text());
      assert.equal(body.model, "gpt-4o"); assert.equal(body.max_output_tokens, 64); assert.equal(body.stream, true);
      return new Response(responses(), { headers: { "content-type": "text/event-stream" } });
    };
    const sdk = await import(pathToFileURL(join(SDK, "dist/index.js")).href);
    const ai = await import(pathToFileURL(join(SDK, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
    const storage = await import(pathToFileURL(join(SDK, "dist/core/auth-storage.js")).href);
    const observer = join(root, "native-observer.mjs"), events = sdk.createEventBus();
    events.on("native-composition-event", kind => { record.nativeEvents[kind] = (record.nativeEvents[kind] ?? 0) + 1; });
    await writeFile(observer, `export default pi => { pi.on("before_provider_request", event => { if (!event.payload || event.payload.model !== "gpt-4o") throw Error("Fixed builtin fixture payload required"); pi.events.emit("native-composition-event", "before"); return { ...event.payload, max_output_tokens: 64 }; }); pi.on("after_provider_response", () => pi.events.emit("native-composition-event", "after")); pi.on("provider_stream_event", () => pi.events.emit("native-composition-event", "stream")); };\n`, { flag: "wx", mode: 0o600 });
    const loaded = await sdk.discoverAndLoadExtensions([observer], join(root, "discovery"), agentDir, events);
    const argv = ["--print", "--mode", "json", "--no-context-files", "--no-skills", "--no-extensions", "--exclude-tools", "subagent", "--no-session",
      "--system-prompt", "SYNTHETIC NATIVE AUTH COMPOSITION ONLY.", "--model", "openai/gpt-4o", "--thinking", "off", "--no-tools", "--extension", observer, "Return NATIVE_AUTH_OK."];
    const prepared = await createMemoryHeadlessRuntime({ sdk, ai, args: argv, loaded, cwd, agentDir }); runtime = prepared.runtime;
    hostRuntime = await sdk.ModelRuntime.create({ credentials: storage.AuthStorage.inMemory({ openai: { type: "api_key", key: KEY } }),
      modelsStore: new ai.InMemoryModelsStore(), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
    const hostModel = hostRuntime.getModel("openai", "gpt-4o");
    const agent = runtime.session.agent, nativePrepare = agent.prepareRequest, nativeStream = agent.streamFunction;
    assert.equal(typeof nativePrepare, "function"); assert.equal(typeof nativeStream, "function"); assert.equal(agent.getApiKey, undefined);
    // SDK projection remains first, untouched. Its resolved native model and
    // EXACT second-argument signal establish this fixture's one-use frame.
    agent.prepareRequest = async (request, signal) => {
      record.nativePrepareCalls++; assert.ok(!frame && !operation && signal instanceof AbortSignal);
      const projected = await nativePrepare.call(agent, request, signal);
      const model = projected?.model ?? request.model;
      assert.equal(`${model.provider}/${model.id}`, "openai/gpt-4o");
      const proof = hostRuntime.captureRequestAuthProvenance(hostModel);
      operation = hostRuntime.startRequestAuthOperation(hostModel, proof, { signal, credentialEffects: "no-refresh-no-command", timeoutMs: 5000 });
      record.authOperations++;
      try {
        if (testCase === "refuse") operation.stop();
        const response = await operation.response;
        assert.equal(response.ok, true, "Synthetic host auth refused before native streaming");
        assert.equal(response.resolution.auth.apiKey, KEY);
        frame = { signal, model, apiKey: response.resolution.auth.apiKey, headers: { "x-owned-fixture": "native-composition" } };
      } finally { operation.stop(); await operation.settled; operation = undefined; }
      return projected; // no fabricated context, routing, options or SDK frame
    };
    // AgentSession now recognizes this explicit public callback as configured
    // authentication. It is not called by preflight and replaces no native hook.
    const nativeAuthCallback = provider => {
      record.getApiKeyCalls++; assert.ok(frame); assert.equal(provider, frame.model.provider);
      assert.equal(frame.signal.aborted, false); return frame.apiKey;
    };
    agent.getApiKey = nativeAuthCallback;
    agent.streamFunction = (model, context, options) => {
      record.composedStreamCalls++;
      assert.ok(frame); assert.equal(model, frame.model); assert.equal(options.signal, frame.signal);
      assert.equal(frame.signal.aborted, false); assert.equal(options.apiKey, frame.apiKey);
      const owned = frame; frame = undefined;
      // No alternate provider/transport/events: exact original SDK stream.
      return nativeStream.call(agent, model, context, { ...options, headers: { ...options.headers, ...owned.headers } });
    };
    const nativeDispose = runtime.dispose.bind(runtime);
    runtime.dispose = async () => { await nativeDispose(); disposeReturned = true; };
    record.printExit = await sdk.runPrintMode(runtime, { mode: "json", messages: ["Return NATIVE_AUTH_OK."] });
    const finalMessage = agent.state.messages.findLast(message => message.role === "assistant");
    record.assistantStopReason = finalMessage?.stopReason;
    // SDK print exit0 alone does not establish a successful provider response.
    assert.equal(disposeReturned, true); prepared.assertCurrentProfile(); assert.equal(agent.getApiKey, nativeAuthCallback); assert.equal(frame, undefined);
    assert.equal(record.nativePrepareCalls, 1); assert.equal(record.authOperations, 1);
    if (testCase === "normal") {
      assert.equal(record.printExit, 0); assert.equal(record.assistantStopReason, "stop"); assert.equal(record.getApiKeyCalls, 1); assert.equal(record.composedStreamCalls, 1); assert.equal(record.fetchCalls, 1);
      assert.equal(runtime.session.getLastAssistantText(), "NATIVE_AUTH_OK");
      assert.deepEqual(record.nativeEvents, { before: 1, after: 1, stream: 5 });
    } else { assert.equal(record.assistantStopReason, "error"); assert.equal(record.getApiKeyCalls, 0); assert.equal(record.composedStreamCalls, 0); assert.equal(record.fetchCalls, 0); }
    assert.equal(runtime.services.modelRuntime.getRegisteredProviderConfig("openai"), undefined);
    assert.equal(runtime.services.modelRuntime.getRegisteredNativeProvider("openai"), undefined);
    record.guards = guardCounts(); assert.equal(record.guards.network, 0); assert.equal(record.guards.commands, 0);
    record.status = "passed";
  } catch (error) { record.error = { name: error instanceof Error ? error.name : "Unknown", code: typeof error?.code === "string" ? error.code : null }; }
  finally {
    operation?.stop(); await operation?.settled;
    if (runtime && !disposeReturned) { await runtime.dispose(); disposeReturned = true; }
    await hostRuntime?.settleCredentialWrites(); frame = undefined;
    record.disposeReturned = disposeReturned;
  }
  await writeFile(join(root, "observation.json"), JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return record;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await qualifyNativeComposition(process.argv.slice(2));
  console.log("QUALIFIER_RESULT:" + JSON.stringify({ status: result.status, observation: join(result.root, "observation.json"), scope: result.scope }));
  process.exitCode = result.status === "passed" ? 0 : 1;
}
