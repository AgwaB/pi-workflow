#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// Genuine SDK InteractiveMode on an OS PTY, no prompt, Goal Run or fake UI API.
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { memoryHeadlessResources } from "./goal-sdk-memory-runtime.mjs";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";

const REPORT = requireInitialSdkFixture("reportRoot");
const SDK = join(REPORT, "parallel-bm/sdk-summary-boundary/build-a/package");
const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a/auth-file-component-fparxdp8";
const KEY = "NONSECRET_MEMORY_TUI_ONLY";
export async function qualifyMemoryTui(args) {
  assert.deepEqual(args, ["--case", "startup"]);
  assert.ok(process.stdin.isTTY && process.stdout.isTTY, "Actual OS PTY required; no Terminal replacement");
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  const parent = await lstat(ROOT);
  assert.ok(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid() && (parent.mode & 0o7777) === 0o700);
  assert.equal(await realpath(ROOT), ROOT);
  const root = await mkdtemp(join(ROOT, "memory-tui-")), cwd = join(root, "workspace"), agentDir = join(root, "agent");
  for (const name of ["home", "tmp", "agent", "workspace"]) await mkdir(join(root, name), { mode: 0o700 });
  Object.assign(process.env, { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: agentDir,
    JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
  const record = { schema: "goal-sdk-memory-tui-qualification-v1", scope: "LOCAL_REAL_SDK_UI_NOT_GOAL_OR_HUMAN_RUN",
    root, node: process.version, sdkRoot: SDK, status: "failed", phase: "guards", actualPty: true,
    customTerminal: false, promptSubmitted: false, modelRequests: 0, loaderHooks: 0 };
  let runtime, ui;
  try {
    const { guardCounts } = await import(pathToFileURL(join(REPORT, "parallel-bh/sdk-owned-auth-operation/test/guard.mjs")).href);
    const sdk = await import(pathToFileURL(join(SDK, "dist/index.js")).href);
    const storage = await import(pathToFileURL(join(SDK, "dist/core/auth-storage.js")).href);
    const ai = await import(pathToFileURL(join(SDK, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
    const observer = join(root, "ui-sdk-observer.mjs"), observationPath = join(root, "ui-extension-observation.json");
    const source = `import { writeFileSync } from "node:fs";\nimport { ModelRegistry, ModelRuntime, VERSION, getPackageDir } from "@earendil-works/pi-coding-agent";\nexport default pi => { const result = { starts: 0, shutdowns: 0 }; const save = () => writeFileSync(${JSON.stringify(observationPath)}, JSON.stringify(result), { mode: 0o600 });\npi.on("session_start", async (_event, ctx) => { result.starts++; result.mode = ctx.mode; result.hasUI = ctx.hasUI; result.sdkRoot = getPackageDir(); result.version = VERSION; result.registryClass = ctx.modelRegistry instanceof ModelRegistry; result.runtimeClass = ctx.modelRegistry.runtime instanceof ModelRuntime; const model = ctx.modelRegistry.find("openai", "gpt-4o"); const proof = ctx.modelRegistry.captureRequestAuthProvenance(model); const control = new AbortController(); const operation = ctx.modelRegistry.startRequestAuthOperation(model, proof, { signal: control.signal, credentialEffects: "no-refresh-no-command", timeoutMs: 5000 }); try { const response = await operation.response; result.sameUiRegistryAuthMatched = response.ok === true && response.resolution.auth.apiKey === ${JSON.stringify(KEY)}; result.operationOrigin = ctx.modelRegistry.getRequestAuthOperationView(operation).schema; } finally { operation.stop(); await operation.settled; } save(); });\npi.on("session_shutdown", () => { result.shutdowns++; save(); }); };\n`;
    await writeFile(observer, source, { flag: "wx", mode: 0o600 });
    const extension = resolve(fileURLToPath(new URL("../../src/extension.ts", import.meta.url)));
    const loaded = await sdk.discoverAndLoadExtensions([extension, observer], cwd, agentDir);
    assert.deepEqual(loaded.errors, []);
    const tools = loaded.extensions.flatMap(extension => [...extension.tools.keys()]);
    const resources = memoryHeadlessResources(loaded, "This technical UI qualification never submits a prompt.");
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    let entered = false;
    const factory = async options => {
      assert.ok(!entered && options.sessionManager === sessionManager && options.cwd === cwd && options.agentDir === agentDir);
      entered = true;
      const modelRuntime = await sdk.ModelRuntime.create({ credentials: storage.AuthStorage.inMemory({ openai: { type: "api_key", key: KEY } }),
        modelsStore: new ai.InMemoryModelsStore(), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
      const model = modelRuntime.getModel("openai", "gpt-4o"); assert.ok(model);
      const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false, provider: { maxRetries: 0 } },
        cacheWarming: "off", quietStartup: true, tuiMode: "inline" });
      const session = await sdk.createAgentSession({ cwd, agentDir, modelRuntime, model, thinkingLevel: "off", sessionManager,
        settingsManager, resourceLoader: resources, tools, noTools: "all", excludeTools: ["subagent"], sessionStartEvent: options.sessionStartEvent });
      assert.equal(session.modelFallbackMessage, undefined);
      return { ...session, services: { cwd, agentDir, modelRuntime, settingsManager, resourceLoader: resources, diagnostics: [] }, diagnostics: [] };
    };
    runtime = await sdk.createAgentSessionRuntime(factory, { cwd, agentDir, sessionManager });
    record.phase = "actual-public-interactive-init";
    ui = new sdk.InteractiveMode(runtime, { tuiMode: "inline" });
    await ui.init(); record.interactiveInitReturned = true;
    assert.deepEqual(runtime.session.getActiveToolNames(), tools);
    assert.equal(runtime.session.sessionManager.getSessionFile(), undefined);
    const started = JSON.parse(await readFile(observationPath, "utf8"));
    assert.equal(started.starts, 1); assert.equal(started.mode, "tui"); assert.equal(started.hasUI, true);
    assert.equal(started.registryClass, true); assert.equal(started.runtimeClass, true);
    assert.equal(started.sdkRoot, SDK); assert.equal(started.version, "1.5.2");
    assert.equal(started.sameUiRegistryAuthMatched, true);
    assert.equal(started.operationOrigin, "sdk-owned-request-auth-operation/v1");
    ui.stop(); ui = undefined; record.interactiveStopReturned = true;
    await runtime.dispose(); runtime = undefined; record.runtimeDisposeReturned = true;
    record.extension = JSON.parse(await readFile(observationPath, "utf8"));
    assert.equal(record.extension.shutdowns, 1);
    record.guards = guardCounts(); assert.equal(record.guards.network, 0);
    // SDK UI probes git/fd/rg. The guard rejects them BEFORE execution; these
    // denied ancillary probes are not model calls or fully-qualified UI tools.
    record.deniedAncillaryCommandAttempts = record.guards.commands;
    record.explicitTools = tools; record.phase = "finished"; record.status = "passed";
  } catch (error) {
    record.error = { name: error instanceof Error ? error.name : "Unknown", code: typeof error?.code === "string" ? error.code : null };
  } finally {
    ui?.stop(); await runtime?.dispose(); record.cleanupReturned = true;
  }
  await writeFile(join(root, "observation.json"), JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return record;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await qualifyMemoryTui(process.argv.slice(2));
  console.log("QUALIFIER_RESULT:" + JSON.stringify({ schema: result.schema, status: result.status, observation: join(result.root, "observation.json") }));
  process.exitCode = result.status === "passed" ? 0 : 1;
}
