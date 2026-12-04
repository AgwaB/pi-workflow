// FH (parent decision; owner policy "the model decides how many requests; the
// harness only keeps a ceiling and tells the model"): providers whose transport
// is not fetch-injectable (an extension-registered provider override such as an
// owner auth extension, or a custom transport) are counted once per SDK stream
// call. HTTP-send counting stays where the harness fetch is injected.
// Offline fakes only: no network, credentials or model calls.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import http from "node:http";
import { formatGoalExecutionConsent } from "../../.tmp/unit/goal-consent-summary.js";
import { createGoalRequestBudget, openGoalRequestBudgetChannel, registerGoalRequestBudget }
  from "../../.tmp/unit/workflow-goal-workspace-tools.js";

const usage = { input: 3, output: 2, cacheRead: 7, cacheWrite: 4, totalTokens: 16,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const anthropic = { provider: "anthropic", id: "claude-fixture", api: "anthropic-messages" };

async function facade(t, { limit, extensionProvider, fail = false, serviceTier, failMessage, failThrow }) {
  const root = await mkdtemp(join(tmpdir(), "goal-fh-"));
  // KF: a failing fake first makes one real loopback send, so its failure is a SENT (ambiguous) request; a failure with
  // no observed send is a provably unsent pre-send rejection and is re-issued (goal-kf-unsent-pre-send.test.mjs).
  const server = http.createServer((_q, r) => r.end("ok"));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const sendUrl = `http://127.0.0.1:${server.address().port}/`;
  const budget = createGoalRequestBudget(limit);
  const evidenceRoot = join(root, "evidence");
  const channel = await openGoalRequestBudgetChannel({
    directory: join(root, "rpc"), evidenceRoot, identity: { test: "fh" },
    attemptKey: "fh", model: `${anthropic.provider}/${anthropic.id}`, budget, ceilingNote: true,
    ...(serviceTier ? { serviceTier } : {}),
    current: async () => "authority", live() {}, stopped: new AbortController().signal,
  });
  const bytes = await readFile(channel.extensionPath, "utf8");
  const args = JSON.parse(`[${bytes.slice(bytes.indexOf("registerGoalRequestBudget(pi, ") + 30, bytes.lastIndexOf(");"))}]`);
  const counters = { transportCalls: 0, injectedFetchCalls: 0, physical: 0, contexts: [], options: [] };
  // Extension-shaped provider: its own transport (like fetchPiOAuth); never uses options.fetch.
  const custom = (_actual, context, options) => (async function* () {
    counters.contexts.push(context); counters.options.push(options); counters.transportCalls++;
    if (failThrow || fail) await (await fetch(sendUrl)).text();
    if (failThrow) throw new Error(failThrow);
    if (fail) { yield { type: "error", reason: "error", error: { role: "assistant", content: [], api: anthropic.api,
      provider: anthropic.provider, model: anthropic.id, usage: { ...usage, totalTokens: 0 }, stopReason: "error", timestamp: Date.now(),
      ...(failMessage ? { errorMessage: failMessage } : {}) } }; return; }
    yield { type: "done", message: { role: "assistant", content: [], api: anthropic.api, provider: anthropic.provider,
      model: anthropic.id, usage, stopReason: "stop", timestamp: Date.now() } };
  })();
  // Built-in-shaped adapter: sends through the injected fetch.
  const builtin = (_actual, context, options) => (async function* () {
    counters.contexts.push(context); counters.options.push(options);
    await options.fetch("https://fake.invalid/v1/messages", { method: "POST", body: "{\"n\":1}" });
    yield { type: "done", message: { role: "assistant", content: [], api: anthropic.api, provider: anthropic.provider,
      model: anthropic.id, usage, stopReason: "stop", timestamp: Date.now() } };
  })();
  const stream = extensionProvider ? custom : builtin;
  const original = { stream, streamSimple: stream };
  const handlers = new Map(); let registered;
  registerGoalRequestBudget({ on(n, h) { handlers.set(n, h); }, registerProvider(p) { registered = p; } }, ...args);
  handlers.get("session_start")({}, { model: anthropic, modelRegistry: {
    getRegisteredProviderConfig() { return extensionProvider ? { api: anthropic.api, streamSimple: custom } : undefined; },
    getRegisteredNativeProvider() {}, getProvider() { return original; }, find() { return anthropic; } } });
  t.after(async () => { await channel.drain().catch(() => undefined); await rm(root, { recursive: true, force: true }); });
  return { budget, counters, evidenceRoot, async run() {
    const events = [];
    for await (const event of registered.streamSimple(anthropic, { systemPrompt: "task", messages: [] }, {
      fetch: async () => { counters.injectedFetchCalls++; counters.physical++; return { ok: true, status: 200 }; },
    })) events.push(event);
    return events;
  } };
}

test("FH: extension-registered provider (custom transport) is accepted and counted per stream call", async t => {
  const f = await facade(t, { limit: 3, extensionProvider: true });
  const events = await f.run();
  assert.equal(events.at(-1).type, "done", "no longer refused before send");
  assert.equal(f.counters.transportCalls, 1);
  assert.equal(f.counters.injectedFetchCalls, 0, "the owner's transport is used as registered");
  assert.equal(f.budget.ceilingSnapshot().used, 1);
  assert.equal(await f.budget.settledRequestCount(), 1);
  assert.deepEqual(f.budget.requestCountingLevels(), [{ countingLevel: "stream-call", phase: "settled",
    usage: { tokens: 3 + 4 + 2, cacheRead: 7 } }]);
  const [name] = await readdir(f.evidenceRoot);
  const receipt = JSON.parse(await readFile(join(f.evidenceRoot, name), "utf8"));
  assert.equal(receipt.countingLevel, "stream-call");
  assert.match(receipt.countingNote, /provider-internal retries are not visible/);
  assert.deepEqual(receipt.usage, { tokens: 9, cacheRead: 7 });
  assert.equal(f.counters.options[0].maxRetries, 0, "no harness retry is requested");
});

test("FH: the ceiling stops further stream calls before the provider is invoked", async t => {
  const f = await facade(t, { limit: 2, extensionProvider: true });
  assert.equal((await f.run()).at(-1).type, "done");
  assert.equal((await f.run()).at(-1).type, "done");
  const third = await f.run();
  assert.equal(third.at(-1).type, "error");
  assert.equal(third.at(-1).error.usage.totalTokens, 0, "never released: proven unsent");
  assert.equal(f.counters.transportCalls, 2, "the third call never reaches the provider");
  assert.equal(f.budget.ceilingSnapshot().used, 2);
});

test("FH: the budget note is still attached at stream-call level", async t => {
  const f = await facade(t, { limit: 5, extensionProvider: true });
  await f.run(); await f.run();
  const notes = f.counters.contexts.map(context => context.messages.at(-1).content[0].text);
  assert.match(notes[0], /used 0 of 5 \(5 remaining\)/);
  assert.match(notes[1], /used 1 of 5 \(4 remaining\)/);
  assert.equal(f.counters.contexts[0].systemPrompt, "task");
});

test("FH: an ambiguous (error) stream call stays consumed/UNKNOWN; no harness retry", async t => {
  const f = await facade(t, { limit: 3, extensionProvider: true, fail: true });
  const events = await f.run();
  assert.equal(events.at(-1).type, "error");
  assert.equal(f.counters.transportCalls, 1, "not retried by the harness");
  assert.equal(f.budget.ceilingSnapshot().used, 1, "consumed");
  assert.equal(await f.budget.settledRequestCount(), null, "UNKNOWN");
  assert.equal(f.budget.requestCountingLevels()[0].phase, "unknown");
});

test("FJ: the provider's original error survives (sanitized) in the reported failure and the receipt", async t => {
  const secret = "sk-ant-oat01-" + "A".repeat(40);
  const failMessage = `Sticky-balanced routing is waiting for current OAuth quota snapshots; authorization: Bearer ${secret} x-api-key: ${secret}\n` + "z".repeat(2000);
  const f = await facade(t, { limit: 3, extensionProvider: true, fail: true, failMessage });
  const events = await f.run();
  const last = events.at(-1);
  assert.equal(last.type, "error");
  assert.match(last.error.errorMessage, /Goal request denied or UNKNOWN; original reservation retained/);
  assert.match(last.error.errorMessage, /provider error: Sticky-balanced routing is waiting for current OAuth quota snapshots/);
  assert.doesNotMatch(last.error.errorMessage, /sk-ant|AAAAAAAAAAAAAAAAAAAA|Bearer [A-Za-z0-9]/);
  assert.ok(last.error.errorMessage.length < 700, "capped");
  assert.equal(f.counters.transportCalls, 1, "no harness retry");
  assert.equal(await f.budget.settledRequestCount(), null, "still UNKNOWN");
  assert.equal(f.budget.requestCountingLevels()[0].phase, "unknown");
  const [name] = await readdir(f.evidenceRoot);
  const bytes = await readFile(join(f.evidenceRoot, name), "utf8");
  const receipt = JSON.parse(bytes);
  assert.match(receipt.providerError, /^Sticky-balanced routing is waiting for current OAuth quota snapshots/);
  assert.ok(receipt.providerError.length <= 400);
  assert.doesNotMatch(bytes, /sk-ant|AAAAAAAAAAAAAAAAAAAA/);
});

test("FJ: a thrown provider error is preserved too (sanitized)", async t => {
  const f = await facade(t, { limit: 3, extensionProvider: true, failThrow: "socket hang up; cookie: session=abcdefghijklmnopqrstuvwxyz0123456789" });
  const last = (await f.run()).at(-1);
  assert.equal(last.type, "error");
  assert.match(last.error.errorMessage, /provider error: socket hang up/);
  assert.doesNotMatch(last.error.errorMessage, /abcdefghijklmnopqrstuvwxyz0123456789/);
  assert.equal(f.counters.transportCalls, 1);
});

test("FH: Fast (priority tier) at stream-call level stays refused (payload hook unproven)", async t => {
  const f = await facade(t, { limit: 3, extensionProvider: true, serviceTier: "priority" });
  const events = await f.run();
  assert.equal(events.at(-1).type, "error");
  assert.equal(f.counters.transportCalls, 0);
  assert.equal(f.budget.ceilingSnapshot().used, 0);
});

test("FH: http-send path unchanged for fetch-injecting adapters", async t => {
  const f = await facade(t, { limit: 3, extensionProvider: false });
  assert.equal((await f.run()).at(-1).type, "done");
  assert.equal(f.counters.physical, 1);
  assert.deepEqual(f.budget.requestCountingLevels(), [{ countingLevel: "http-send", phase: "settled" }]);
  const [name] = await readdir(f.evidenceRoot);
  const receipt = JSON.parse(await readFile(join(f.evidenceRoot, name), "utf8"));
  assert.deepEqual(Object.keys(receipt).sort(), ["authority", "commitment", "id", "phase", "schema"], "http-send receipt bytes unchanged");
});

const counting = "Counted per HTTP send, or per model stream call when the provider uses its own transport.";

test("FH: the consent shows the counting level (the only screen; no paid approval screen exists)", () => {
  const consent = formatGoalExecutionConsent({ request: "Fix CSV.", generationLimit: 10,
    definition: { name: "csv", goal: { objective: "Fix quotes.",
      criteria: [{ id: "r", verifier: { kind: "model-rubric", config: { rubric: { statement: "ok" } } } }],
      authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ["read", "verify"] }, limits: { requests: 3 } } },
    profile: { roles: [{ role: "planning", model: "anthropic/claude-haiku-5-5", thinking: "low" }] },
    exclusions: ["deployment", "credentials"] }, 400);
  // IH: the counting level is technical detail: not on the plain consent (it stays in the model-facing note and,
  // for paid trials, under the consent's Details as "requests are counted per HTTP send, or per model stream call ...").
  assert.ok(!consent.replace(/\s+/g, " ").includes(counting), "consent main view");
  assert.match(consent, /up to 3 model requests in total \(the model sees how many remain\)/);
});
