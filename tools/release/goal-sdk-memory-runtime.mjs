import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { isAbsolute, normalize } from "node:path";
import { snapshotMemoryHeadlessArguments } from "./goal-sdk-memory-arguments.mjs";

const FAIL = "Memory SDK session changed its explicit headless profile";

/** A profile observation, NEVER a Goal admission, credential provenance or grant. */
export function assertMemoryHeadlessSession(session, model, invocation) {
  assert.ok(isDeepStrictEqual(session.model, model), FAIL);
  assert.equal(`${session.model.provider}/${session.model.id}`, invocation.model, FAIL);
  assert.equal(session.thinkingLevel, invocation.thinking, FAIL);
  assert.equal(session.sessionManager.getSessionFile(), undefined, FAIL);
  assert.deepEqual(session.getActiveToolNames(), invocation.tools, FAIL);
  if (invocation.sessionId !== undefined) assert.equal(session.sessionManager.getSessionId(), invocation.sessionId, FAIL);
}

export function memoryHeadlessResources(loaded, systemPrompt) {
  // The caller must pass the SAME complete actual public SDK loader result.
  // Structural data supplied by a test never establishes that origin.
  assert.deepEqual(loaded.errors, []);
  assert.ok(Array.isArray(loaded.extensions) && loaded.runtime && typeof systemPrompt === "string");
  return {
    getExtensions: () => loaded,
    getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }), getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt, getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources: () => { throw new Error("Memory headless resource contribution is not admitted"); },
    reload: async () => { throw new Error("Memory headless reload is not admitted"); },
  };
}

/**
 * Public SDK composition only. The caller owns pre-import SDK/source/alias closure,
 * private HOME/agent/tmp, exact admitted extensions, transport and original engine
 * release. None of those are granted by these parameters or this factory.
 * No credential lookup or prompt is performed here; the auth bridge stays separate.
 */
export async function createMemoryHeadlessRuntime({ sdk, ai, args, loaded, cwd, agentDir }) {
  const invocation = snapshotMemoryHeadlessArguments(args);
  for (const path of [cwd, agentDir]) assert.ok(typeof path === "string" && isAbsolute(path) && normalize(path) === path &&
    !path.includes("\0") && !path.includes("\\") && Buffer.from(path, "utf8").toString("utf8") === path, FAIL);
  const actualPaths = loaded.extensions.map(extension => extension.path);
  assert.deepEqual(actualPaths, invocation.extensions, "Only the exact ordered public SDK-loaded extensions are admitted");
  const resources = memoryHeadlessResources(loaded, invocation.systemPrompt);
  const sessionManager = sdk.SessionManager.inMemory(cwd, invocation.sessionId === undefined ? undefined : { id: invocation.sessionId });
  let entered = false, originalModel, preparationCleanup;
  const createRuntime = async options => {
    // A child has one original task/session identity. SDK replacement operations
    // are explicitly unsupported; do not silently open/fork a file-backed session.
    assert.ok(!entered && options.cwd === cwd && options.agentDir === agentDir && options.sessionManager === sessionManager, FAIL);
    entered = true;
    const modelRuntime = await sdk.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(), modelsStore: new ai.InMemoryModelsStore(),
      modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
    });
    let session, cleanup;
    const retirePreparation = () => cleanup ??= (async () => {
      try { await session?.abort(); }
      finally {
        try { session?.dispose(); }
        finally { await modelRuntime.settleCredentialWrites(); }
      }
    })();
    try {
      const slash = invocation.model.indexOf("/");
      const model = modelRuntime.getModel(invocation.model.slice(0, slash), invocation.model.slice(slash + 1));
      assert.ok(model && `${model.provider}/${model.id}` === invocation.model && (model.type ?? "chat") === "chat" && model.api !== "pi-virtual", FAIL);
      originalModel = structuredClone(model);
      assert.ok(ai.getSupportedThinkingLevels(model).includes(invocation.thinking), "Declared effort is not supported; no clamping or replacement is allowed");
      const settingsManager = sdk.SettingsManager.inMemory({
        compaction: { enabled: false }, retry: { enabled: false, provider: { maxRetries: 0 } }, cacheWarming: "off",
      });
      const result = await sdk.createAgentSession({
        cwd, agentDir, model, modelRuntime, settingsManager, sessionManager, sessionStartEvent: options.sessionStartEvent,
        resourceLoader: resources, tools: [...invocation.tools], noTools: "all", excludeTools: ["subagent"], thinkingLevel: invocation.thinking,
      });
      session = result.session;
      assert.equal(result.modelFallbackMessage, undefined, FAIL);
      // Extension tools are bound by SDK startup below, not by a fake API call.
      assert.ok(isDeepStrictEqual(session.model, model), FAIL);
      assert.equal(session.thinkingLevel, invocation.thinking, FAIL);
      preparationCleanup = retirePreparation;
      return { ...result, services: { cwd, agentDir, modelRuntime, settingsManager, resourceLoader: resources, diagnostics: [] }, diagnostics: [] };
    } catch (error) { await retirePreparation(); throw error; }
  };
  let runtime;
  try { runtime = await sdk.createAgentSessionRuntime(createRuntime, { cwd, agentDir, sessionManager }); }
  catch (error) {
    await preparationCleanup?.();
    throw error;
  }
  // Only observe on this real public API hook. SDK print mode still owns actual
  // binding/events/prompt/disposal; do not replace its CLI frames or callbacks.
  const assertCurrentProfile = () => {
    assert.equal(runtime.session.sessionManager, sessionManager, FAIL);
    assertMemoryHeadlessSession(runtime.session, originalModel, invocation);
  };
  return Object.freeze({ runtime, invocation, assertCurrentProfile });
}
