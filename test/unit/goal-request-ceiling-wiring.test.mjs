// Step 2 (owner decision "the model decides how many requests; the harness only
// caps and tells the model"): the real request facade counts every physical HTTP
// send for any fetch-injecting provider adapter, stops at the ceiling, and tells
// the model its usage in a separate harness message. Offline fakes only.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isGoalMeteredModel, WORKFLOW_GOAL_REQUEST_CEILING_NOTE } from "../../.tmp/unit/goal-workflow-runtime.js";
import { GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH, goalRequestBudgetNote } from "../../.tmp/unit/goal-request-ceiling.js";
import { createHash } from "node:crypto";
import { createGoalRequestBudget, openGoalRequestBudgetChannel, registerGoalRequestBudget }
  from "../../.tmp/unit/workflow-goal-workspace-tools.js";

const usage = { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

async function facade(t, { limit, model, resend = false, client = false, ceilingNote = true }) {
  const root = await mkdtemp(join(tmpdir(), "goal-ceiling-wiring-"));
  const budget = createGoalRequestBudget(limit);
  const selected = `${model.provider}/${model.id}`;
  const channel = await openGoalRequestBudgetChannel({
    directory: join(root, "rpc"), evidenceRoot: join(root, "evidence"), identity: { test: "ceiling" },
    attemptKey: "ceiling", model: selected, budget, ceilingNote,
    current: async () => "authority", live() {}, stopped: new AbortController().signal,
  });
  const bytes = await readFile(channel.extensionPath, "utf8");
  const args = JSON.parse(`[${bytes.slice(bytes.indexOf("registerGoalRequestBudget(pi, ") + 30, bytes.lastIndexOf(");"))}]`);
  const counters = { physical: 0, contexts: [] };
  // Anthropic-shaped adapter: a strict-tools 400 makes it resend inside ONE stream call.
  const stream = (_actual, context, options) => (async function* () {
    counters.contexts.push(context);
    const response = await options.fetch("https://fake.invalid/v1/messages", { method: "POST", body: "{\"n\":1}" });
    if (resend && response.status === 400)
      await options.fetch("https://fake.invalid/v1/messages", { method: "POST", body: "{\"n\":2}" });
    yield { type: "done", message: { role: "assistant", content: [], api: model.api, provider: model.provider,
      model: model.id, usage, stopReason: "stop", timestamp: Date.now() } };
  })();
  const original = { stream, streamSimple: stream };
  const handlers = new Map(); let registered;
  registerGoalRequestBudget({ on(n, h) { handlers.set(n, h); }, registerProvider(p) { registered = p; } },
    ...args);
  handlers.get("session_start")({}, { model, modelRegistry: {
    getRegisteredProviderConfig() {}, getRegisteredNativeProvider() {}, getProvider() { return original; }, find() { return model; } } });
  t.after(async () => { await channel.drain().catch(() => undefined); await rm(root, { recursive: true, force: true }); });
  let first = true;
  return { budget, counters, channel, async run() {
    const events = [];
    for await (const event of registered.streamSimple(model, { systemPrompt: "task", messages: [] }, {
      ...(client ? { client: {} } : {}),
      fetch: async () => { counters.physical++; const status = resend && first ? 400 : 200; first = false; return { ok: status === 200, status }; },
    })) events.push(event);
    return events;
  } };
}

const anthropic = { provider: "anthropic", id: "claude-fixture", api: "anthropic-messages" };

test("runtime qualification is provider-agnostic for fetch-injecting adapters (contract change from OpenAI-only)", () => {
  for (const model of ["openai/x", "openai-codex/x", "anthropic/claude-x", "google/gemini-x"]) assert.equal(isGoalMeteredModel(model), true, model);
  for (const model of ["fixture/model", undefined, "anthropic"]) assert.equal(isGoalMeteredModel(model), false, String(model));
});

test("Anthropic-shaped internal resend is counted 2 and allowed under the ceiling", async t => {
  const f = await facade(t, { limit: 3, model: anthropic, resend: true });
  const events = await f.run();
  assert.equal(events.at(-1).type, "done", "no replay-denied UNKNOWN for an adapter resend");
  assert.equal(f.counters.physical, 2);
  assert.equal(f.budget.ceilingSnapshot().used, 2, "each physical HTTP send is its own reservation");
  assert.equal(await f.budget.settledRequestCount(), 2);
  assert.doesNotThrow(() => f.budget.assertSettled());
});

test("ceiling reached stops further sends", async t => {
  const f = await facade(t, { limit: 1, model: anthropic, resend: true });
  const events = await f.run();
  assert.equal(f.counters.physical, 1, "the second send never reaches the network");
  assert.equal(events.at(-1).type, "error");
  assert.equal(f.budget.ceilingSnapshot().used, 1);
});

test("model receives the budget note with used/remaining as a separate trailing message", async t => {
  const f = await facade(t, { limit: 80, model: anthropic });
  await f.run(); await f.run();
  const notes = f.counters.contexts.map(context => context.messages.at(-1).content[0].text);
  assert.match(notes[0], /used 0 of 80 \(80 remaining\)/);
  assert.match(notes[1], /used 1 of 80 \(79 remaining\)/);
  assert.equal(f.counters.contexts[0].systemPrompt, "task");
  assert.equal(f.counters.contexts[0].messages.length, 1, "the task messages are untouched; only the note is added");
});

test("adapters that bypass fetch (options.client) stay refused", async t => {
  const f = await facade(t, { limit: 3, model: anthropic, client: true });
  const events = await f.run();
  assert.equal(events.at(-1).type, "error");
  assert.equal(f.counters.physical, 0);
});

// FC: the REAL runtime request channel (prepareWorkflowGoalRequestChannel) opts in
// with this exported constant, so a live Goal's model receives the note.
test("runtime execution path enables the model-facing budget note; its template hash is the committed one", async t => {
  assert.equal(WORKFLOW_GOAL_REQUEST_CEILING_NOTE, true, "the real runtime call site passes ceilingNote");
  const f = await facade(t, { limit: 80, model: anthropic, ceilingNote: WORKFLOW_GOAL_REQUEST_CEILING_NOTE });
  const bytes = await readFile(f.channel.extensionPath, "utf8");
  assert.match(bytes, /\{"ceiling":80,"usedAtLaunch":0\}\);\n$/, "extension bytes carry ceiling and usage at launch");
  await f.run(); await f.run();
  const [first, second] = f.counters.contexts;
  assert.equal(first.messages.length, 1, "exactly one separate harness message is appended");
  assert.equal(first.messages[0].role, "user");
  assert.equal(first.messages[0].content[0].text, goalRequestBudgetNote({ ceiling: 80, used: 0 }));
  assert.match(first.messages[0].content[0].text, /ceiling of 80 .*used 0 of 80 \(80 remaining\)/);
  assert.match(second.messages[0].content[0].text, /used 1 of 80 \(79 remaining\)/);
  assert.equal(first.systemPrompt, "task", "task bytes untouched");
  const template = (await import("../../.tmp/unit/goal-request-ceiling.js")).GOAL_REQUEST_BUDGET_NOTE_TEMPLATE;
  assert.equal(createHash("sha256").update(template, "utf8").digest("hex"), GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH,
    "the delivered note comes from the template whose hash is committed in requestPlan");
});
