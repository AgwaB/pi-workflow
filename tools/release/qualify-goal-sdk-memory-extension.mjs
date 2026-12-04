#!/usr/bin/env node
// SDK 1.5.2 docs/extensions.md + examples/sdk/06-extensions.ts and12-full-control.ts.
// Public discoverAndLoadExtensions creates the real SDK API/runtime; no API or UI shim.
// Use the reviewed managed command with network/source-write denial. Not a CLI replacement.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertMemoryStartupEnvironment, assertSdkInertModelState } from "./qualify-goal-sdk-memory-startup.mjs";

const FIXTURE_PROVIDER = "memory-sdk-fixture";
const FIXTURE_MODEL = "fixture-echo";
const FIXTURE_URL = "https://memory-sdk-fixture.invalid/v1/chat/completions";
const FIXTURE_REPLY = "SDK_FIXTURE_OK";
const FIXTURE_EVENTS = ["before_provider_request", "after_provider_response", "provider_stream_event"];

// Official compatible-endpoint registration uses the built-in OpenAI adapter,
// never a custom stream that bypasses SDK instrumentation. Synthetic component
// model/caps/prices only: this is NOT a scientific table, real credential or Goal.
export function memoryActorFixtureSource() {
  const config = {
    name: "MEMORY FIXTURE ONLY - NO REAL SERVICE", baseUrl: "https://memory-sdk-fixture.invalid/v1",
    api: "openai-completions", apiKey: "SYNTHETIC_MEMORY_ONLY_NOT_A_SECRET",
    models: [{ type: "chat", id: FIXTURE_MODEL, name: "SDK fixture echo", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 64 }],
  };
  return `// Synthetic non-secret source fixture, NOT an auth.json/store or real credential.\nexport default function (pi) {\n pi.registerProvider(${JSON.stringify(FIXTURE_PROVIDER)}, ${JSON.stringify(config)});\n for (const kind of ${JSON.stringify(FIXTURE_EVENTS)}) pi.on(kind, (_event, ctx) => {\n  pi.events.emit("memory-sdk-fixture-event", { kind, mode: ctx.mode, hasUI: ctx.hasUI });\n });\n}\n`;
}

export function memoryActorStreamText() {
  const base = { id: "memory-fixture-response", object: "chat.completion.chunk", created: 0, model: FIXTURE_MODEL };
  return [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: FIXTURE_REPLY }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { ...base, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
  ].map(value => `data: ${JSON.stringify(value)}\n\n`).join("") + "data: [DONE]\n\n";
}

export async function assertMemoryActorRequest(input, init) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : undefined;
  assert.equal(url, FIXTURE_URL, "Only the inert in-memory fixture endpoint is allowed");
  assert.equal(init?.method ?? (input instanceof Request ? input.method : undefined), "POST");
  const body = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
  assert.ok(typeof body === "string" && Buffer.byteLength(body) <= 1048576);
  const payload = JSON.parse(body);
  assert.equal(payload.model, FIXTURE_MODEL); assert.equal(payload.stream, true);
  assert.ok(payload.tools === undefined || (Array.isArray(payload.tools) && payload.tools.length === 0));
  const caps = ["max_tokens", "max_completion_tokens"].filter(key => Object.hasOwn(payload, key));
  assert.equal(caps.length, 1); assert.equal(payload[caps[0]], 64, "No SDK wire-cap repair or clamping in fixture");
  return { bytes: Buffer.byteLength(body), sha256: createHash("sha256").update(body).digest("hex") };
}

export function parseMemoryExtensionArguments(args) {
  const values = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (!["--sdk-root", "--mode"].includes(key) || values.has(key) || typeof args[i + 1] !== "string")
      throw new Error("Expected --sdk-root <absolute> and --mode factory|lifecycle|actor");
    values.set(key, args[i + 1]);
  }
  if (values.size !== 2 || !isAbsolute(values.get("--sdk-root") ?? "") || !["factory", "lifecycle", "actor"].includes(values.get("--mode")))
    throw new Error("Expected --sdk-root <absolute> and --mode factory|lifecycle|actor");
  return { sdkRoot: resolve(values.get("--sdk-root")), mode: values.get("--mode") };
}

// Structural DATA check only, never an SDK/Goal authority issuer. The caller below supplies
// the entire result DIRECTLY from the public SDK loader, not a caller JSON reconstruction.
function assertGoalRegistrationMetadata(extension, entry) {
  assert.equal(extension.path, entry);
  assert.ok(extension.tools instanceof Map);
  for (const name of ["workflow_goal", "workflow_goal_draft", "workflow_goal_control"])
    assert.ok(extension.tools.has(name), `Missing actual workflow registration: ${name}`);
  assert.ok(extension.handlers instanceof Map);
  for (const name of ["session_start", "session_shutdown"])
    assert.ok(extension.handlers.get(name)?.length >= 2, `Missing real issuer/workflow handlers: ${name}`);
}

export function assertMemoryExtensionRegistrations(result, entry) {
  assert.deepEqual(result.errors, [], "Actual SDK loader must report zero errors");
  assert.equal(result.extensions.length, 1, "Only the exact workflow factory is admitted");
  assertGoalRegistrationMetadata(result.extensions[0], entry);
  assert.ok(result.runtime && typeof result.runtime === "object");
}

export function assertMemoryActorRegistrations(result, entry, fixtureEntry) {
  assert.deepEqual(result.errors, []); assert.equal(result.extensions.length, 2);
  assert.deepEqual(result.extensions.map(extension => extension.path).sort(), [entry, fixtureEntry].sort());
  assertGoalRegistrationMetadata(result.extensions.find(extension => extension.path === entry), entry);
  const fixture = result.extensions.find(extension => extension.path === fixtureEntry);
  for (const kind of FIXTURE_EVENTS) assert.equal(fixture.handlers.get(kind)?.length, 1);
  assert.ok(result.runtime && typeof result.runtime === "object");
}

export function createMemoryExtensionResources(loaded, systemPrompt = "Memory-only workflow extension lifecycle qualification. No prompts or Goal execution.") {
  return {
    getExtensions: () => loaded, // SAME complete real SDK result and shared runtime.
    getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }), getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined, getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources: () => { throw new Error("Unreviewed extension resource contribution"); },
    reload: async () => { throw new Error("Unreviewed extension reload"); },
  };
}

async function packageInfo(root, name) {
  const file = join(root, "package.json");
  const s = await lstat(file);
  assert.ok(s.isFile() && !s.isSymbolicLink());
  const bytes = await readFile(file);
  const value = JSON.parse(bytes.toString("utf8"));
  assert.equal(value.name, name); assert.equal(value.version, "1.5.2");
  return { name: value.name, version: value.version, manifestHash: createHash("sha256").update(bytes).digest("hex") };
}

async function ownFiles(root, relative = "") {
  const files = [];
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    assert.ok(!entry.isSymbolicLink(), "Unexpected link in private root");
    // Even an unexpected EMPTY credential fixture must not be read/hashed.
    assert.ok(!["auth.json", "credentials.json", ".npmrc", ".netrc"].includes(entry.name), "Credential DATA file is forbidden");
    if (entry.isDirectory()) files.push(...await ownFiles(root, name));
    else {
      assert.ok(entry.isFile(), "Unexpected special file in private root");
      const file = join(root, name); const s = await lstat(file);
      files.push({ path: name, bytes: s.size, mode: s.mode & 0o777, sha256: createHash("sha256").update(await readFile(file)).digest("hex") });
    }
  }
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export async function qualifyMemoryExtension(args) {
  const { sdkRoot, mode } = parseMemoryExtensionArguments(args);
  const actor = mode === "actor";
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const entry = join(repo, "src/extension.ts");
  const entryStat = await lstat(entry);
  assert.ok(entryStat.isFile() && !entryStat.isSymbolicLink());
  const entryHash = createHash("sha256").update(await readFile(entry)).digest("hex");
  const aiRoot = join(sdkRoot, "node_modules/@earendil-works/pi-ai");
  const packages = await Promise.all([
    packageInfo(sdkRoot, "@earendil-works/pi-coding-agent"),
    packageInfo(aiRoot, "@earendil-works/pi-ai"),
    packageInfo(join(sdkRoot, "node_modules/@earendil-works/pi-agent-core"), "@earendil-works/pi-agent-core"),
  ]);
  const root = await mkdtemp("/private/tmp/goal-sdk-extension-");
  const cwd = join(root, "workspace"); const agentDir = join(root, "agent");
  for (const p of [cwd, agentDir, join(root, "home"), join(root, "tmp")]) await mkdir(p, { mode: 0o700 });
  // Jiti public options: lib/types.d.ts:81-96,240-258. Any ESM temporary file
  // remains in this owned TMP_DIR. Never patch Jiti/SDK or substitute its loader.
  Object.assign(process.env, {
    HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: agentDir,
    JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false",
  });
  const fixtureEntry = join(root, "fixture-provider.ts");
  let fixtureSourceHash;
  if (actor) {
    const source = memoryActorFixtureSource();
    await writeFile(fixtureEntry, source, { flag: "wx", mode: 0o600 });
    fixtureSourceHash = createHash("sha256").update(source).digest("hex");
  }
  let fetchAttempts = 0; let transportReady = false; let requestMetadata;
  globalThis.fetch = async (input, init) => {
    fetchAttempts++;
    if (!actor || !transportReady || fetchAttempts !== 1) throw new Error("Only one in-memory fixture fetch is permitted");
    requestMetadata = await assertMemoryActorRequest(input, init);
    (init?.signal ?? (input instanceof Request ? input.signal : undefined))?.throwIfAborted();
    return new Response(memoryActorStreamText(), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const record = {
    schema: "goal-sdk-memory-extension-observation-v1", scope: actor ? "SDK_ACTOR_SYNTHETIC_FIXTURE_NOT_ORIGINAL_GOAL_OR_SCIENCE" : "SDK_EXTENSION_COMPONENT_NOT_ORIGINAL_GOAL_OR_ADMISSION",
    root, mode, entry, entryHash, packages, fixtureSourceHash, status: "failed", phase: "sdk-import", fetchAttempts: 0,
    fixtureEvents: {}, fixtureEventContexts: [],
    agentStartsObserved: 0, modelPromptSubmitted: false, goalRunIssued: false, paidAuthorityIssued: false,
    sdkBindReturned: false, sdkDisposeReturned: false, handlerErrors: [],
    qualifications: { originalGoal: "not-established", tuiConsent: "not-established", child: "not-established", paidH1: "not-established" },
  };
  let runtime; let disposal; let unsubscribeFixture;
  const dispose = () => disposal ??= runtime.dispose();
  try {
    const sdk = await import(pathToFileURL(join(sdkRoot, "dist/index.js")).href);
    const ai = await import(pathToFileURL(join(aiRoot, "dist/index.js")).href);
    record.phase = "factory";
    assert.deepEqual(await ownFiles(cwd), []); assert.deepEqual(await ownFiles(agentDir), []);
    // Bounded discovery: both standard locations are fresh/private and empty.
    const eventBus = sdk.createEventBus();
    if (actor) unsubscribeFixture = eventBus.on("memory-sdk-fixture-event", data => {
      assert.ok(FIXTURE_EVENTS.includes(data.kind));
      record.fixtureEvents[data.kind] = (record.fixtureEvents[data.kind] ?? 0) + 1;
      record.fixtureEventContexts.push({ kind: data.kind, mode: data.mode, hasUI: data.hasUI });
    });
    const loaded = await sdk.discoverAndLoadExtensions(actor ? [entry, fixtureEntry] : [entry], cwd, agentDir, eventBus);
    if (actor) assertMemoryActorRegistrations(loaded, entry, fixtureEntry);
    else assertMemoryExtensionRegistrations(loaded, entry);
    const goalExtension = loaded.extensions.find(extension => extension.path === entry);
    record.registrations = {
      tools: [...goalExtension.tools.keys()].sort(),
      sessionStart: goalExtension.handlers.get("session_start").length,
      sessionShutdown: goalExtension.handlers.get("session_shutdown").length,
    };
    if (mode !== "factory") {
      record.phase = "sdk-memory-lifecycle";
      const createRuntime = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
        const modelRuntime = await sdk.ModelRuntime.create({
          credentials: new ai.InMemoryCredentialStore(), modelsStore: new ai.InMemoryModelsStore(),
          modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
        });
        const settingsManager = sdk.SettingsManager.inMemory(actor
          ? { compaction: { enabled: false }, retry: { enabled: false, provider: { maxRetries: 0 } }, cacheWarming: "off" }
          : { compaction: { enabled: false }, retry: { enabled: false } });
        const resourceLoader = actor ? createMemoryExtensionResources(loaded, "Synthetic SDK echo fixture only. Do not run Goals or tools.") : createMemoryExtensionResources(loaded);
        try {
          const session = await sdk.createAgentSession({
            cwd, agentDir, modelRuntime, settingsManager, sessionManager, sessionStartEvent,
            resourceLoader, tools: [], noTools: "all", thinkingLevel: "off",
          });
          return { ...session, services: { cwd, agentDir, modelRuntime, settingsManager, resourceLoader, diagnostics: [] }, diagnostics: [] };
        } catch (error) { await modelRuntime.settleCredentialWrites(); throw error; }
      };
      runtime = await sdk.createAgentSessionRuntime(createRuntime, { cwd, agentDir, sessionManager: sdk.SessionManager.inMemory(cwd) });
      runtime.session.subscribe(event => { if (event.type === "agent_start") record.agentStartsObserved++; });
      assertSdkInertModelState(runtime.session.model);
      if (!actor) assert.equal(runtime.services.modelRuntime.getAvailableSnapshot().length, 0);
      assert.equal(runtime.session.sessionManager.getSessionFile(), undefined);
      assert.deepEqual(runtime.session.getActiveToolNames(), []);
      await runtime.session.bindExtensions({ mode: "print", onError: error => record.handlerErrors.push({ extensionPath: error.extensionPath, error: String(error.error) }) });
      record.sdkBindReturned = true;
      assertSdkInertModelState(runtime.session.model);
      if (actor) {
        record.phase = "single-synthetic-sdk-request";
        const available = await runtime.services.modelRuntime.getAvailable(FIXTURE_PROVIDER);
        assert.equal(available.length, 1);
        const model = runtime.services.modelRuntime.getModel(FIXTURE_PROVIDER, FIXTURE_MODEL);
        assert.ok(model); assert.equal(model.provider, FIXTURE_PROVIDER); assert.equal(model.id, FIXTURE_MODEL);
        await runtime.session.setModel(model, { persist: false });
        assert.deepEqual(runtime.session.getActiveToolNames(), []);
        transportReady = true; record.modelPromptSubmitted = true;
        await runtime.session.prompt("Return SDK_FIXTURE_OK.");
        transportReady = false;
        assert.equal(runtime.session.getLastAssistantText(), FIXTURE_REPLY);
        record.syntheticReply = FIXTURE_REPLY; record.syntheticRequest = requestMetadata;
        assert.equal(record.fixtureEvents.before_provider_request, 1);
        assert.equal(record.fixtureEvents.after_provider_response, 1);
        assert.ok(record.fixtureEvents.provider_stream_event >= 2);
        assert.ok(record.fixtureEventContexts.every(value => value.hasUI === false && value.mode === "print"));
      }
      await dispose(); record.sdkDisposeReturned = true;
    }
    record.workspaceFiles = await ownFiles(cwd); record.agentFiles = await ownFiles(agentDir);
    assert.deepEqual(record.workspaceFiles, [], "No run/index/config writes are admitted in pristine workspace");
    assert.deepEqual(record.agentFiles, [], "No agent/config/auth writes are admitted");
    record.temporaryFiles = await ownFiles(join(root, "tmp"));
    assert.deepEqual(record.handlerErrors, []);
    assert.equal(record.agentStartsObserved, actor ? 1 : 0); assert.equal(fetchAttempts, actor ? 1 : 0);
    record.phase = "finished"; record.status = "passed";
  } catch (error) {
    record.error = error instanceof Error ? error.message : String(error);
    if (runtime && !record.sdkDisposeReturned) {
      try { await dispose(); record.sdkDisposeReturned = true; }
      catch (cleanupError) { record.cleanupError = String(cleanupError); }
    }
  }
  unsubscribeFixture?.();
  record.fetchAttempts = fetchAttempts;
  await writeFile(join(root, "observation.json"), `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return record;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const record = await qualifyMemoryExtension(process.argv.slice(2));
  console.log(JSON.stringify({ observation: join(record.root, "observation.json"), status: record.status, scope: record.scope }));
  process.exitCode = record.status === "passed" ? 0 : 1;
}
