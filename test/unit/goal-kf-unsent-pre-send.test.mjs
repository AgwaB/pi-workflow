// KF (a5 s018, parent decision): a stream call of an owner extension provider that provably never left the process
// (no outbound transport observed in its async scope) is "unsent-pre-send-rejection": not UNKNOWN, counted against the
// ceiling, re-issued (same sealed request) after a backoff; sent >= 1 keeps the UNKNOWN semantics.
// Offline only: a loopback HTTP server stands in for the network; no credentials or model calls.
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGoalRequestBudget, openGoalRequestBudgetChannel, registerGoalRequestBudget }
  from "../../.tmp/unit/workflow-goal-workspace-tools.js";
import { GOAL_REQUEST_UNSENT_RETRY_BACKOFF_MS, openGoalRequestTransportScope }
  from "../../.tmp/unit/goal-request-transport-observer.js";

const usage = { input: 3, output: 2, cacheRead: 7, cacheWrite: 4, totalTokens: 16,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const anthropic = { provider: "anthropic", id: "claude-fixture", api: "anthropic-messages" };
const STICKY = "Sticky-balanced routing is waiting for current OAuth quota snapshots";

async function loopback(t) {
  const server = http.createServer((_q, r) => r.end("ok"));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/`;
}

// behaviours[i] for the i-th stream call: "throw-before" (like stream.js:1222, thrown inside the async stream before any
// send), "fetch-then-error" (a send left, then the provider failed), "ok".
async function facade(t, { limit = 10, behaviours, backoffMs = [5, 5, 5, 5], url }) {
  const root = await mkdtemp(join(tmpdir(), "goal-kf-"));
  const budget = createGoalRequestBudget(limit);
  const evidenceRoot = join(root, "evidence");
  const channel = await openGoalRequestBudgetChannel({
    directory: join(root, "rpc"), evidenceRoot, identity: { test: "kf" },
    attemptKey: "kf", model: `${anthropic.provider}/${anthropic.id}`, budget, ceilingNote: true,
    current: async () => "authority", live() {}, stopped: new AbortController().signal,
  });
  const bytes = await readFile(channel.extensionPath, "utf8");
  const args = JSON.parse(`[${bytes.slice(bytes.indexOf("registerGoalRequestBudget(pi, ") + 30, bytes.lastIndexOf(");"))}]`);
  while (args.length < 6) args.push(null);
  args[6] = { backoffMs };
  const counters = { calls: 0, contexts: [], callTimes: [] };
  const custom = (_actual, context) => (async function* () {
    const kind = behaviours[Math.min(counters.calls, behaviours.length - 1)];
    counters.calls++; counters.contexts.push(context); counters.callTimes.push(Date.now());
    yield { type: "start", partial: { role: "assistant", content: [] } };
    if (kind === "throw-before") throw Object.assign(new Error(STICKY), { code: "ECONNRESET", syscall: "sticky-routing" });
    if (kind === "fetch-then-error") {
      await (await fetch(url)).text();
      throw new Error("socket hang up");
    }
    yield { type: "done", message: { role: "assistant", content: [], api: anthropic.api, provider: anthropic.provider,
      model: anthropic.id, usage, stopReason: "stop", timestamp: Date.now() } };
  })();
  const original = { stream: custom, streamSimple: custom };
  const handlers = new Map(); let registered;
  registerGoalRequestBudget({ on(n, h) { handlers.set(n, h); }, registerProvider(p) { registered = p; } }, ...args);
  handlers.get("session_start")({}, { model: anthropic, modelRegistry: {
    getRegisteredProviderConfig() { return { api: anthropic.api, streamSimple: custom }; },
    getRegisteredNativeProvider() {}, getProvider() { return original; }, find() { return anthropic; } } });
  t.after(async () => { await channel.drain().catch(() => undefined); await rm(root, { recursive: true, force: true }); });
  const receipts = async () => {
    const names = await readdir(evidenceRoot).catch(() => []);
    const all = await Promise.all(names.map(async name => JSON.parse(await readFile(join(evidenceRoot, name), "utf8"))));
    return all.sort((a, b) => (a.reissue ?? 0) - (b.reissue ?? 0));
  };
  return { budget, counters, receipts, async run(signal) {
    const events = [];
    for await (const event of registered.streamSimple(anthropic, { systemPrompt: "task", messages: [] }, signal ? { signal } : {}))
      events.push(event);
    return events;
  } };
}

test("KF-1: a pre-send rejection (thrown before any fetch) is unsent, settled, counted, and the same request is re-issued", async t => {
  const f = await facade(t, { behaviours: ["throw-before", "ok"], backoffMs: [40, 5, 5, 5] });
  const events = await f.run();
  assert.equal(events.at(-1).type, "done", "the re-issued request completed");
  assert.equal(events.filter(e => e.type === "start").length, 1, "the held start of the unsent issue is not replayed");
  assert.equal(f.counters.calls, 2);
  assert.ok(f.counters.callTimes[1] - f.counters.callTimes[0] >= 40, "waited the 1st backoff");
  assert.equal(f.counters.contexts[0], f.counters.contexts[1], "the SAME sealed request object is re-issued");
  assert.equal(f.budget.ceilingSnapshot().used, 2, "the unsent issue stays counted against the ceiling");
  assert.equal(await f.budget.settledRequestCount(), 2, "nothing UNKNOWN");
  const [first, second] = await f.receipts();
  assert.equal(first.phase, "settled");
  assert.equal(first.unsent, "pre-send-rejection");
  assert.equal(first.sentCount, 0);
  assert.match(first.providerError, /^Sticky-balanced routing/);
  assert.equal(first.commitment, second.commitment, "same sealed request commitment");
  assert.equal(second.reissue, 1);
  assert.equal(second.phase, "settled");
  assert.equal(second.unsent, undefined);
});

test("KF-2: a provider that sent (fetch observed) and then failed stays UNKNOWN; no re-issue", async t => {
  const url = await loopback(t);
  const f = await facade(t, { behaviours: ["fetch-then-error"], url });
  const events = await f.run();
  assert.equal(events.at(-1).type, "error");
  assert.equal(f.counters.calls, 1, "never re-issued");
  assert.equal(await f.budget.settledRequestCount(), null, "UNKNOWN");
  const [receipt] = await f.receipts();
  assert.equal(receipt.phase, "unknown");
  assert.ok(receipt.sentCount >= 1, `sent count observed: ${receipt.sentCount}`);
  assert.equal(receipt.unsent, undefined);
});

test("KF-3: after the 4th re-issue the request is UNKNOWN as before (receipts keep sentCount 0)", async t => {
  const f = await facade(t, { behaviours: ["throw-before"], backoffMs: [1, 1, 1, 1] });
  const events = await f.run();
  assert.equal(events.at(-1).type, "error");
  assert.equal(f.counters.calls, 5, "first issue + 4 re-issues");
  assert.equal(await f.budget.settledRequestCount(), null);
  const receipts = await f.receipts();
  assert.equal(receipts.length, 5);
  assert.deepEqual(receipts.slice(0, 4).map(r => [r.phase, r.unsent, r.sentCount]), Array(4).fill(["settled", "pre-send-rejection", 0]));
  assert.deepEqual([receipts[4].phase, receipts[4].unsent, receipts[4].sentCount, receipts[4].reissue], ["unknown", undefined, 0, 4]);
  assert.deepEqual(GOAL_REQUEST_UNSENT_RETRY_BACKOFF_MS, [30_000, 120_000, 300_000, 600_000]);
});

test("KF-4: a stop (abort) during the backoff ends the request with nothing UNKNOWN", async t => {
  const f = await facade(t, { behaviours: ["throw-before", "ok"], backoffMs: [60_000, 5, 5, 5] });
  const stop = new AbortController();
  const started = Date.now();
  setTimeout(() => stop.abort(), 100);
  const events = await f.run(stop.signal);
  assert.ok(Date.now() - started < 5_000, "the wait ended at the stop");
  assert.equal(events.at(-1).type, "error");
  assert.equal(f.counters.calls, 1, "not re-issued after the stop");
  assert.equal(await f.budget.settledRequestCount(), 1, "the unsent issue is settled; ledger not poisoned");
  f.budget.assertLaunchCurrent();
  const [receipt] = await f.receipts();
  assert.deepEqual([receipt.phase, receipt.unsent, receipt.sentCount], ["settled", "pre-send-rejection", 0]);
});

test("KF-5: a pause holds the re-issue at its reservation until the pause ends", async t => {
  const f = await facade(t, { behaviours: ["throw-before", "ok"], backoffMs: [20, 5, 5, 5] });
  const hold = f.budget.beginHold();
  const running = f.run();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(f.counters.calls, 0, "the first reservation is held too");
  hold.release();
  const events = await running;
  assert.equal(events.at(-1).type, "done");
  const f2 = await facade(t, { behaviours: ["throw-before", "ok"], backoffMs: [20, 5, 5, 5] });
  const run2 = f2.run();
  while (f2.counters.calls < 1) await new Promise(resolve => setTimeout(resolve, 5));
  const hold2 = f2.budget.beginHold();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(f2.counters.calls, 1, "re-issue held by the pause");
  hold2.release();
  assert.equal((await run2).at(-1).type, "done");
  assert.equal(f2.counters.calls, 2);
});

test("KF-6: transport observation is scoped to the call's async context", async t => {
  const url = await loopback(t);
  const scope = openGoalRequestTransportScope();
  const outside = fetch(url).then(r => r.text());
  await scope.run(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  await outside;
  assert.equal(scope.sentCount(), 0, "a concurrent send outside the call is not counted");
  await scope.run(async () => { await (await fetch(url)).text(); });
  assert.ok(scope.sentCount() >= 1);
  assert.ok(scope.channels().includes("undici:request:create"));
});
