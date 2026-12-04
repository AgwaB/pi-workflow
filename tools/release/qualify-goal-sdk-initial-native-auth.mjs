#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// NONSECRET public SDK qualification, not original request/paid authority.
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { composeInitialSdkNativeAuth } from "./goal-initial-sdk-native-composition.mjs";
import { observeInitialSdkOwnedAuth } from "../../.tmp/unit/goal-initial-sdk-auth-operation.js";
import { createMemoryHeadlessRuntime } from "./goal-sdk-memory-runtime.mjs";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";
const REPORT = requireInitialSdkFixture("reportRoot");
const SDK = join(REPORT, "parallel-bm/sdk-summary-boundary/build-a/package");
const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a/auth-file-component-fparxdp8";
// Native OpenAI distinguishes API-key shape (sk-) from ChatGPT access tokens.
// Deliberately NONSECRET; the fixed prefix selects the intended native regime.
const KEY = "sk-NONSECRET_INITIAL_NATIVE_ONLY", WRONG = "NONSECRET_WRONG_INITIAL_NATIVE_ONLY";
const CASES = ["normal", "refuse", "missing", "wrong-provider", "wrong-key", "aborted", "reused", "compaction", "branch-summary", "view-throw", "foreign-view"];
export function initialCompositionArguments(args) {
  assert.ok(args.length === 2 && args[0] === "--case" && CASES.includes(args[1])); return args[1];
}
function responses() {
  const item = { type: "message", id: "initial-item", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: "INITIAL_NATIVE_OK", annotations: [] }] };
  const response = { id: "initial-response", object: "response", model: "gpt-4o", status: "completed", output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
  return [{ type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_text.delta", output_index: 0, item_id: item.id, content_index: 0, delta: "INITIAL_NATIVE_OK" },
    { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response }]
    .map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}
export async function qualifyInitialNativeAuth(args) {
  const testCase = initialCompositionArguments(args);
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  const parent = await lstat(ROOT); assert.ok(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid() && (parent.mode & 0o7777) === 0o700);
  const root = await mkdtemp(join(ROOT, "initial-native-")), cwd = join(root, "workspace"), agentDir = join(root, "agent");
  for (const name of ["home", "tmp", "workspace", "agent", "discovery"]) await mkdir(join(root, name), { mode: 0o700 });
  Object.assign(process.env, { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: agentDir, JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
  const record = { schema: "sdk-initial-native-auth-qualification-v1", scope: "SYNTHETIC_COMPONENT_NOT_ORIGINAL_GOAL_OR_AUTHORITY", node: process.version,
    testCase, root, sdkRoot: SDK, credentialKind: "NONSECRET_OPENAI_API_KEY_SHAPE", status: "failed", nativePrepareCalls: 0, nativeStreamCalls: 0, authOperations: 0, fetchCalls: 0, nativeEvents: {}, runtimeKeyMutations: 0 };
  let runtime, host, operation, resource, composition, disposed = false;
  try {
    const { guardCounts } = await import(pathToFileURL(join(REPORT, "parallel-bh/sdk-owned-auth-operation/test/guard.mjs")).href);
    globalThis.fetch = async (input, init) => {
      record.fetchCalls++; assert.ok(["normal", "reused"].includes(testCase)); assert.equal(record.fetchCalls, 1);
      const request = input instanceof Request ? input : undefined;
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : request?.url;
      record.fetchStage = "url"; assert.equal(url, "https://api.openai.com/v1/responses");
      const headers = new Headers(init?.headers ?? request?.headers);
      record.fetchStage = "authorization"; assert.equal(headers.get("authorization"), `Bearer ${KEY}`);
      record.fetchStage = "fixture-header"; assert.equal(headers.get("x-owned-fixture"), "initial-native");
      const body = JSON.parse(init?.body ?? await request.clone().text());
      record.fetchStage = "model"; assert.equal(body.model, "gpt-4o"); record.fetchStage = "cap"; assert.equal(body.max_output_tokens, 64);
      record.fetchStage = "fixed-response"; return new Response(responses(), { headers: { "content-type": "text/event-stream" } });
    };
    const sdk = await import(pathToFileURL(join(SDK, "dist/index.js")).href);
    const ai = await import(pathToFileURL(join(SDK, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
    const { AuthStorage } = await import(pathToFileURL(join(SDK, "dist/core/auth-storage.js")).href);
    const events = sdk.createEventBus(); events.on("initial-native-event", kind => record.nativeEvents[kind] = (record.nativeEvents[kind] ?? 0) + 1);
    const observer = join(root, "observer.mjs");
    await writeFile(observer, `export default pi => { pi.on("before_provider_request", event => { pi.events.emit("initial-native-event", "before"); return { ...event.payload, max_output_tokens: 64 }; }); pi.on("after_provider_response", () => pi.events.emit("initial-native-event", "after")); pi.on("provider_stream_event", () => pi.events.emit("initial-native-event", "stream")); };\n`, { flag: "wx", mode: 0o600 });
    const loaded = await sdk.discoverAndLoadExtensions([observer], join(root, "discovery"), agentDir, events);
    const argv = ["--print", "--mode", "json", "--no-context-files", "--no-skills", "--no-extensions", "--exclude-tools", "subagent", "--no-session",
      "--system-prompt", "NONSECRET technical initial native fixture.", "--model", "openai/gpt-4o", "--thinking", "off", "--no-tools", "--extension", observer, "Return INITIAL_NATIVE_OK."];
    const prepared = await createMemoryHeadlessRuntime({ sdk, ai, args: argv, loaded, cwd, agentDir }); runtime = prepared.runtime;
    host = await sdk.ModelRuntime.create({ credentials: AuthStorage.inMemory({ openai: { type: "api_key", key: KEY } }), modelsStore: new ai.InMemoryModelsStore(), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
    const hostModel = host.getModel("openai", "gpt-4o"), agent = runtime.session.agent, nativePrepare = agent.prepareRequest, nativeStream = agent.streamFunction;
    agent.prepareRequest = function(...values) { record.nativePrepareCalls++; return Reflect.apply(nativePrepare, agent, values); };
    agent.streamFunction = function(...values) { record.nativeStreamCalls++; return Reflect.apply(nativeStream, agent, values); };
    composition = composeInitialSdkNativeAuth({ agent, declaredModel: "openai/gpt-4o", createAssistantMessageEventStream: ai.createAssistantMessageEventStream,
      async reserveAuth({ model, signal }) {
        record.authOperations++; assert.equal(`${model.provider}/${model.id}`, "openai/gpt-4o");
        const proof = host.captureRequestAuthProvenance(hostModel), source = host.getRequestAuthProvenanceView(proof);
        operation = host.startRequestAuthOperation(hostModel, proof, { signal, credentialEffects: "no-refresh-no-command", timeoutMs: 5000 });
        // Metadata only: never serialize auth values into an observation.
        void operation.response.then(result => {
          if (!result.ok) return;
          const fields = value => Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(value))
            .map(([key, descriptor]) => [key, "value" in descriptor ? typeof descriptor.value : "accessor"]));
          record.sdkResolutionFields = fields(result.resolution);
          record.sdkAuthFields = fields(result.resolution.auth);
        });
        try {
          resource = observeInitialSdkOwnedAuth({ operation, provider: "openai", model: "gpt-4o", epoch: source.epoch, signal, timeoutMs: 5000,
            readView() { if (testCase === "view-throw") throw Error("NONSECRET view refusal");
              const view = host.getRequestAuthOperationView(operation); return testCase === "foreign-view" ? { ...view, epoch: view.epoch + 1 } : view; },
            check() { signal.throwIfAborted(); host.getRequestAuthProvenanceView(proof); },
            register(owned) { assert.equal(resource, undefined); resource = owned; record.fixedTerminalRegistered = true; } });
          if (testCase === "refuse") resource.stop(); const result = await resource.response;
          if (!result.ok) throw Error("NONSECRET auth refusal"); return { apiKey: result.auth.apiKey, headers: { ...result.auth.headers, "x-owned-fixture": "initial-native" } };
        } finally { resource?.stop(); operation.stop(); await operation.settled; resource = undefined; operation = undefined; }
      } });
    if (["normal", "refuse", "view-throw", "foreign-view"].includes(testCase)) {
      record.path = "real-AgentSession-print";
      record.printExit = await sdk.runPrintMode(runtime, { mode: "json", messages: ["Return INITIAL_NATIVE_OK."] });
      const final = agent.state.messages.findLast(message => message.role === "assistant"); record.stopReason = final?.stopReason;
      assert.equal(record.stopReason, testCase === "normal" ? "stop" : "error");
      if (testCase === "normal") assert.equal(runtime.session.getLastAssistantText(), "INITIAL_NATIVE_OK");
      else assert.equal(final.errorMessage, "Goal initial SDK request refused");
    } else if (["compaction", "branch-summary"].includes(testCase)) {
      record.path = "real-SDK-public-summary-function-direct-stream-refusal";
      const controller = new AbortController(), model = agent.state.model;
      const message = { role: "user", content: "NONSECRET fixed source-only summary fixture.", timestamp: Date.now() };
      if (testCase === "compaction") await assert.rejects(sdk.generateSummaryWithUsage([message], model, undefined, undefined, undefined,
        controller.signal, undefined, undefined, "off", agent.streamFunction), error => error.message === "Summarization failed: Goal initial SDK request refused");
      else { const result = await sdk.generateBranchSummary([{ type: "message", id: "fixture-entry", parentId: null, timestamp: new Date().toISOString(), message }],
        { model, signal: controller.signal, streamFn: agent.streamFunction, thinkingLevel: "off" });
        assert.equal(result.error, "Branch summarization failed: Goal initial SDK request refused"); }
      assert.equal(record.authOperations, 0); assert.equal(record.nativePrepareCalls, 0); record.stopReason = "error";
    } else {
      record.path = "real-SDK-projection-and-public-hook-contract-negative";
      const controller = new AbortController(), request = { context: agent.state, model: agent.state.model, thinkingLevel: "off" };
      let model = request.model;
      if (testCase !== "missing") { const projected = await agent.prepareRequest(request, controller.signal); model = projected?.model ?? request.model; }
      if (testCase === "aborted") controller.abort();
      const key = agent.getApiKey(testCase === "wrong-provider" ? "anthropic" : model.provider);
      const options = { signal: controller.signal, apiKey: testCase === "wrong-key" ? WRONG : key, maxTokens: 64 };
      const first = await agent.streamFunction(model, { messages: [] }, options);
      const initial = await first.result(); record.firstStopReason = initial.stopReason; let final = initial;
      if (testCase === "reused") { assert.equal(initial.stopReason, "stop"); final = await (await agent.streamFunction(model, { messages: [] }, options)).result(); }
      assert.equal(final.stopReason, testCase === "aborted" ? "aborted" : "error");
      assert.equal(final.errorMessage, "Goal initial SDK request refused");
      assert.ok(!JSON.stringify(final).includes(KEY) && !JSON.stringify(final).includes(WRONG)); record.stopReason = final.stopReason;
    }
    prepared.assertCurrentProfile(); composition.assertCurrent();
    const successful = ["normal", "reused"].includes(testCase);
    assert.equal(record.fetchCalls, successful ? 1 : 0); assert.equal(record.nativeStreamCalls, successful ? 1 : 0);
    if (testCase === "normal") assert.deepEqual(record.nativeEvents, { before: 1, after: 1, stream: 5 });
    // Direct public StreamFn calls are outside AgentSession's run-scoped
    // extension callbacks. Do not fabricate those events for a replay probe.
    if (testCase === "reused") assert.deepEqual(record.nativeEvents, {});
    assert.equal(runtime.services.modelRuntime.getRegisteredProviderConfig("openai"), undefined);
    record.guards = guardCounts(); assert.equal(record.guards.network, 0); assert.equal(record.guards.commands, 0);
    record.summarySupport = composition.summarySupport; record.status = "passed";
  } catch (error) { record.error = { name: error instanceof Error ? error.name : "Unknown" }; }
  finally { resource?.stop(); operation?.stop(); await operation?.settled; composition?.retire(); if (runtime) { await runtime.dispose(); disposed = true; } await host?.settleCredentialWrites(); record.disposed = disposed; }
  await writeFile(join(root, "observation.json"), JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 }); return record;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await qualifyInitialNativeAuth(process.argv.slice(2));
  console.log("QUALIFIER_RESULT:" + JSON.stringify({ status: result.status, observation: join(result.root, "observation.json"), scope: result.scope }));
  process.exitCode = result.status === "passed" ? 0 : 1;
}
