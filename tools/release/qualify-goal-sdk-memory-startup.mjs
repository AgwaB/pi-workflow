#!/usr/bin/env node
// Reference composition, not execution authority:
// SDK 1.5.2 docs/sdk.md; examples/sdk/12-full-control.ts and 13-session-runtime.ts.
// ModelRuntime.create's public credentials/modelsStore overrides replace file stores.
// runPrintMode receives a genuine AgentSessionRuntime; it emits its own SDK events.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function parseMemoryStartupArguments(args) {
  const values = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (!["--sdk-root", "--mode"].includes(key) || values.has(key) || typeof args[i + 1] !== "string")
      throw new Error("Expected exactly --sdk-root <absolute> and --mode core|print");
    values.set(key, args[i + 1]);
  }
  const sdkRoot = values.get("--sdk-root");
  const mode = values.get("--mode");
  if (values.size !== 2 || !isAbsolute(sdkRoot ?? "") || !["core", "print"].includes(mode))
    throw new Error("Expected exactly --sdk-root <absolute> and --mode core|print");
  return { sdkRoot: resolve(sdkRoot), mode };
}

export function assertMemoryStartupEnvironment(env) {
  const allowed = new Set(["PATH", "HOME", "PI_OFFLINE", "LANG", "LC_ALL"]);
  if (Object.keys(env).some(key => !allowed.has(key)) || env.PATH !== "/usr/bin:/bin" ||
      env.HOME !== "/var/empty" || env.PI_OFFLINE !== "1" || env.LANG !== "C" || env.LC_ALL !== "C")
    throw new Error("Run in a fresh env -i process with the declared empty/offline environment");
}

// pi-agent-core 1.5.2 dist/agent.js:18-40 substitutes this exact inert DEFAULT_MODEL
// when SDK findInitialModel returns undefined. This assertion never supplies a model to SDK.
export function assertSdkInertModelState(model) {
  assert.deepEqual(model, {
    id: "unknown", name: "unknown", api: "unknown", provider: "unknown", baseUrl: "", reasoning: false,
    input: [], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 0, maxTokens: 0,
  }, "Expected the SDK's exact unconfigured sentinel, never a real or default scientific model");
}

async function publicPackage(root, name) {
  const file = join(root, "package.json");
  const s = await lstat(file);
  if (!s.isFile() || s.isSymbolicLink()) throw new Error("Expected a regular public package manifest");
  const bytes = await readFile(file);
  const value = JSON.parse(bytes.toString("utf8"));
  if (value.name !== name || value.version !== "1.5.2") throw new Error("Only the inspected SDK/pi-ai 1.5.2 layout is qualified");
  return { name: value.name, version: value.version, manifestHash: createHash("sha256").update(bytes).digest("hex") };
}

async function ownedFileCensus(root, relative = "") {
  const files = [];
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error("Unexpected link in owned evidence root");
    if (entry.isDirectory()) files.push(...await ownedFileCensus(root, name));
    else if (entry.isFile()) files.push(name);
    else throw new Error("Unexpected special file in owned evidence root");
  }
  return files.sort();
}

export async function qualifyMemoryStartup(args) {
  const { sdkRoot, mode } = parseMemoryStartupArguments(args);
  // Darwin adds this inert CoreFoundation metadata even after env -i (observed before SDK import).
  // Discard that one value without reading it; all other inherited keys still fail the unchanged guard.
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  // Public source manifests only. No auth/settings/credential file is admitted.
  const aiRoot = join(sdkRoot, "node_modules/@earendil-works/pi-ai");
  const agentRoot = join(sdkRoot, "node_modules/@earendil-works/pi-agent-core");
  const sdkPackage = await publicPackage(sdkRoot, "@earendil-works/pi-coding-agent");
  const aiPackage = await publicPackage(aiRoot, "@earendil-works/pi-ai");
  const agentPackage = await publicPackage(agentRoot, "@earendil-works/pi-agent-core");
  const modelSentinelSourceHash = createHash("sha256").update(await readFile(join(agentRoot, "dist/agent.js"))).digest("hex");
  const root = await mkdtemp("/private/tmp/goal-sdk-memory-");
  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  for (const directory of [cwd, agentDir, join(root, "home"), join(root, "tmp")])
    await mkdir(directory, { mode: 0o700 });
  // This process alone: set before importing SDK config. Never change the host environment.
  Object.assign(process.env, { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: agentDir });
  let fetchAttempts = 0;
  globalThis.fetch = async () => { fetchAttempts++; throw new Error("Network fetch forbidden in memory startup qualification"); };
  const record = {
    schema: "goal-sdk-memory-startup-observation-v1", scope: "COMPONENT_ONLY_NOT_ORIGINAL_GOAL_OR_ADMISSION",
    root, mode, sdkPackage, aiPackage, agentPackage, modelSentinelSourceHash, status: "failed", fetchAttempts: 0,
    originalGoalRunIssued: false, paidAuthorityIssued: false, agentStartsObserved: 0, modelPromptSubmitted: false,
    modelState: null, modelStateKind: "not-observed", originalGoalQualification: "not-established", cleanup: "not-started",
  };
  let runtime;
  let printOwnsDisposal = false;
  let disposed = false;
  let coreDisposal;
  const disposeCore = () => coreDisposal ??= runtime.dispose();
  try {
    const sdk = await import(pathToFileURL(join(sdkRoot, "dist/index.js")).href);
    const ai = await import(pathToFileURL(join(aiRoot, "dist/index.js")).href);
    const createRuntime = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
      const modelRuntime = await sdk.ModelRuntime.create({
        credentials: new ai.InMemoryCredentialStore(), modelsStore: new ai.InMemoryModelsStore(),
        modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
      });
      const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
      const extensionRuntime = sdk.createExtensionRuntime();
      // Caller-owned loader is the official full-control pattern; no DefaultResourceLoader,
      // package discovery, extension factory, UI callback or private Goal issuer is supplied.
      const resourceLoader = {
        getExtensions: () => ({ extensions: [], errors: [], runtime: extensionRuntime }),
        getSkills: () => ({ skills: [], diagnostics: [] }),
        getPrompts: () => ({ prompts: [], diagnostics: [] }),
        getThemes: () => ({ themes: [], diagnostics: [] }),
        getAgentsFiles: () => ({ agentsFiles: [] }),
        getSystemPrompt: () => "Memory-only SDK startup qualification. No model requests or Goal execution.",
        getSystemPromptSource: () => undefined,
        getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
        extendResources: () => {}, reload: async () => {},
      };
      try {
        const result = await sdk.createAgentSession({
          cwd, agentDir, modelRuntime, settingsManager, sessionManager, resourceLoader,
          sessionStartEvent, tools: [], noTools: "all", thinkingLevel: "off",
        });
        return { ...result, services: { cwd, agentDir, modelRuntime, settingsManager, resourceLoader, diagnostics: [] }, diagnostics: [] };
      } catch (error) {
        await modelRuntime.settleCredentialWrites();
        throw error;
      }
    };
    runtime = await sdk.createAgentSessionRuntime(createRuntime, {
      cwd, agentDir, sessionManager: sdk.SessionManager.inMemory(cwd),
    });
    runtime.session.subscribe(event => {
      if (event.type === "agent_start") record.agentStartsObserved++;
    });
    record.modelState = structuredClone(runtime.session.model);
    assertSdkInertModelState(record.modelState);
    record.modelStateKind = "SDK_INERT_UNKNOWN_SENTINEL_NOT_AVAILABLE_MODEL";
    assert.equal(runtime.session.sessionManager.getSessionFile(), undefined);
    assert.deepEqual(runtime.session.getActiveToolNames(), []);
    assert.equal(runtime.services.modelRuntime.getAvailableSnapshot().length, 0);
    if (mode === "print") {
      // No messages/initialMessage: actual SDK startup/header/shutdown only, no fake CLI frames.
      printOwnsDisposal = true;
      assert.equal(await sdk.runPrintMode(runtime, { mode: "json", messages: [] }), 0);
      disposed = true;
    } else {
      await runtime.session.bindExtensions({ mode: "print" });
      await disposeCore();
      disposed = true;
    }
    record.cleanup = "sdk-dispose-returned";
    assert.equal(record.agentStartsObserved, 0);
    assert.equal(fetchAttempts, 0);
    record.filesBeforeObservation = await ownedFileCensus(root);
    assert.deepEqual(record.filesBeforeObservation, [], "Memory services must not create auth/settings/session/cache files");
    record.status = "passed";
  } catch (error) {
    record.error = error instanceof Error ? error.message : String(error);
    if (runtime && !disposed && !printOwnsDisposal) {
      try { await disposeCore(); record.cleanup = "sdk-dispose-returned-after-failure"; }
      catch (cleanupError) { record.cleanup = "failed"; record.cleanupError = String(cleanupError); }
    } else if (runtime && !disposed) record.cleanup = "sdk-print-disposal-not-established";
  }
  record.fetchAttempts = fetchAttempts;
  await writeFile(join(root, "observation.json"), `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return record;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const record = await qualifyMemoryStartup(process.argv.slice(2));
  console.log(JSON.stringify({ observation: join(record.root, "observation.json"), status: record.status, scope: record.scope }));
  process.exitCode = record.status === "passed" ? 0 : 1;
}
