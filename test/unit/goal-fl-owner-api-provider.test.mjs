// FL: the owner's auth extension registers a NATIVE provider (pi.registerProvider(object))
// whose models use a custom api (cortexkit-anthropic-messages). Goal workers run with
// extension isolation; when that owner provider is absent, the SDK composer falls back to
// the pi-ai api registry and fails with "No API provider registered for api". The facade
// must (a) delegate to the owner's registered stream unchanged when it is present and count
// it once, and (b) fail closed before any reservation when the selected api has no stream.
// Offline fakes only: real SDK ModelRuntime, no network, credentials or model calls.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { ModelRuntime } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/model-runtime.js";
import { AuthStorage } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js";
import { createGoalRequestBudget, openGoalRequestBudgetChannel, registerGoalRequestBudget }
  from "../../.tmp/unit/workflow-goal-workspace-tools.js";

const API = "cortexkit-anthropic-messages";
const MODEL = { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", api: API, baseUrl: "https://api.anthropic.com",
  reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 256 };
const usage = { input: 3, output: 2, cacheRead: 7, cacheWrite: 4, totalTokens: 16,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

// Same shape as @cortexkit/pi-anthropic-auth dist/index.js configureProvider(): a native
// Provider object with ambient apiKey auth, getModels() stamped with the custom api, and
// stream delegating to streamSimple.
function ownerProvider(calls) {
  const streamSimple = (model, _context, options) => {
    calls.push({ api: model.api, maxRetries: options?.maxRetries });
    const s = createAssistantMessageEventStream();
    queueMicrotask(() => { s.push({ type: "done", reason: "stop", message: { role: "assistant", content: [], api: model.api,
      provider: model.provider, model: model.id, usage, stopReason: "stop", timestamp: Date.now() } }); s.end(); });
    return s;
  };
  return { id: "anthropic", name: "Anthropic (fake owner native)", baseUrl: "https://api.anthropic.com",
    auth: { apiKey: { name: "fake", check: async () => ({ type: "api_key", source: "fake" }), resolve: async () => ({ auth: {}, source: "fake" }) } },
    getModels: () => [{ ...MODEL, provider: "anthropic", api: API }],
    stream: (model, context, options) => streamSimple(model, context, options), streamSimple };
}

async function setup(t, { owner }) {
  const root = await mkdtemp(join(tmpdir(), "goal-fl-"));
  // models.json mirrors the owner's: anthropic custom models on the custom api.
  await writeFile(join(root, "models.json"), JSON.stringify({ providers: { anthropic: { models: [MODEL] } } }));
  const runtime = await ModelRuntime.create({ credentials: AuthStorage.inMemory({}), modelsPath: join(root, "models.json"),
    modelsStorePath: join(root, "models-store.json") });
  const calls = [];
  if (owner) runtime.registerNativeProvider(ownerProvider(calls));
  const budget = createGoalRequestBudget(3);
  const channel = await openGoalRequestBudgetChannel({
    directory: join(root, "rpc"), evidenceRoot: join(root, "evidence"), identity: { test: "fl" },
    attemptKey: "fl", model: "anthropic/claude-haiku-5-5", budget, ceilingNote: true,
    current: async () => "authority", live() {}, stopped: new AbortController().signal,
  });
  const bytes = await readFile(channel.extensionPath, "utf8");
  const args = JSON.parse(`[${bytes.slice(bytes.indexOf("registerGoalRequestBudget(pi, ") + 30, bytes.lastIndexOf(");"))}]`);
  const handlers = new Map();
  const registry = { getProvider: id => runtime.getProvider(id), getRegisteredProviderConfig: id => runtime.getRegisteredProviderConfig(id),
    getRegisteredNativeProvider: id => runtime.getRegisteredNativeProvider(id),
    find: (p, id) => runtime.getProvider(p)?.getModels().find(m => m.id === id) };
  registerGoalRequestBudget({ on(n, h) { handlers.set(n, h); }, registerProvider(p) { runtime.registerNativeProvider(p); } }, ...args);
  t.after(async () => { await channel.drain().catch(() => undefined); await rm(root, { recursive: true, force: true }); });
  const model = () => runtime.getProvider("anthropic").getModels().find(m => m.id === MODEL.id);
  return { runtime, budget, calls, model, start: () => handlers.get("session_start")({}, { model: model(), modelRegistry: registry }) };
}

test("FL: owner native provider on a custom api is reached through the facade and counted once", async t => {
  const f = await setup(t, { owner: true });
  f.start();
  const events = [];
  for await (const e of f.runtime.streamSimple(f.model(), { systemPrompt: "task", messages: [] }, {})) events.push(e);
  assert.equal(events.at(-1).type, "done", events.at(-1).error?.errorMessage);
  assert.equal(f.calls.length, 1, "the owner's registered stream is invoked");
  assert.equal(f.calls[0].api, API);
  assert.equal(f.calls[0].maxRetries, 0);
  assert.equal(f.budget.ceilingSnapshot().used, 1);
  assert.equal(await f.budget.settledRequestCount(), 1);
});

test("FL: without the owner provider the custom api fails closed before any reservation", async t => {
  const f = await setup(t, { owner: false });
  assert.throws(() => f.start(), /Goal request provider api cortexkit-anthropic-messages has no registered stream/);
  assert.equal(f.budget.ceilingSnapshot().used, 0, "no request slot is consumed");
});
