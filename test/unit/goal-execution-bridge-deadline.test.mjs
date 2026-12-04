// Pure bridge component checks, never original Goal/UI/grant/SDK authority.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import ts from "typescript";
import { createGoalExecutionBridge, GOAL_EXECUTION_BRIDGE_SCHEMA as schema } from "../../.tmp/unit/goal-execution-bridge.js";
import { goalJson } from "../../.tmp/unit/goal-json.js";

const limits = Object.freeze({ frameBytes: 4096, payloadBytes: 2048,
  inputBytes: 16384, replyBytes: 16384, frames: 8, depth: 8, sequence: 8,
  wallMs: 20000, operationMs: 10000 });
const frame = (sequence, kind = "request", payload = {}) =>
  Buffer.from(JSON.stringify({ schema, sequence, kind, payload }) + "\n");
const turn = () => new Promise(setImmediate);
const deferred = () => {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
};
async function phase(bridge, expected) {
  for (let n = 0; n < 30 && bridge.status().phase !== expected; n++) await turn();
  assert.equal(bridge.status().phase, expected);
}
function fixture(t, handler, overrides = {}, write) {
  const clock = { value: 100000.25 };
  t.mock.method(performance, "now", () => clock.value);
  const writes = [], closes = [];
  const bridge = createGoalExecutionBridge({ limits: { ...limits, ...overrides }, onRequest: handler });
  bridge.connect({ write: write ?? (async (line, signal) => {
    signal.throwIfAborted(); writes.push(JSON.parse(line));
  }), close: (why) => closes.push(why) });
  t.after(async () => { bridge.abort(); await bridge.drain(); });
  return { clock, bridge, writes, closes };
}
async function finish(f, sequence = 2) {
  assert.equal(f.bridge.receive(frame(sequence, "final", { done: true })), true);
  f.bridge.end();
  assert.equal((await f.bridge.drain()).phase, "completed");
}

test("original operation deadline is captured before delayed callback scheduling, not renewed at entry", async (t) => {
  let context, atEntry;
  const f = fixture(t, (_frame, signal, operation) => {
    signal.throwIfAborted(); context = operation; atEntry = performance.now();
    return { outcome: "known", payload: { ok: true } };
  });
  f.clock.value = 100500.25;
  assert.equal(f.bridge.receive(frame(1)), true);
  f.clock.value = 103000.25; // Before the callback microtask, without real sleeping.
  await phase(f.bridge, "open");
  assert.equal(atEntry, 103000.25);
  assert.equal(context.deadline, 110500.25);
  assert.notEqual(context.deadline, atEntry + limits.operationMs);
  assert.equal(context.deadline - atEntry, 7500);
  await finish(f);
});

test("wall deadline wins when shorter, including constructor-to-request elapsed time", async (t) => {
  let context;
  const f = fixture(t, (_frame, _signal, operation) => {
    context = operation;
    return { outcome: "known", payload: null };
  }, { wallMs: 5000, operationMs: 10000 });
  f.clock.value = 102000.25;
  f.bridge.receive(frame(1));
  f.clock.value = 103000.25;
  await phase(f.bridge, "open");
  assert.equal(context.deadline, 105000.25);
  assert.notEqual(context.deadline, 112000.25);
  await finish(f);
});

test("context has one immutable own DATA field, stays host-only, and is not authority JSON", async (t) => {
  let calls = 0;
  const f = fixture(t, (request, signal, operation) => {
    calls++;
    assert.equal(signal.aborted, false);
    assert.deepEqual(Reflect.ownKeys(operation), ["deadline"]);
    assert.equal(Object.isFrozen(operation), true);
    assert.deepEqual(Object.getOwnPropertyDescriptor(operation, "deadline"), {
      value: 110000.25, enumerable: true, configurable: false, writable: false,
    });
    assert.throws(() => { operation.deadline = request.payload.deadline; }, TypeError);
    assert.throws(() => goalJson(operation)); // Fractional monotonic DATA never widens authority JSON.
    return { outcome: "known", payload: { ok: true } };
  });
  f.bridge.receive(frame(1, "request", { deadline: 999999999, operation: { deadline: 999999999 } }));
  await phase(f.bridge, "open");
  assert.deepEqual(Object.keys(f.writes[0]).sort(), ["kind", "outcome", "payload", "schema", "sequence"]);
  assert.equal(Object.hasOwn(f.writes[0], "deadline"), false);
  assert.deepEqual(f.writes[0].payload, { ok: true });
  await finish(f);
  assert.equal(calls, 1, "final never calls onRequest or receives a host context");
  assert.equal(Object.hasOwn(f.bridge.status(), "deadline"), false);
});

test("each request gets a distinct frozen operation snapshot but never renews wall time", async (t) => {
  const contexts = [];
  const f = fixture(t, (_frame, _signal, operation) => {
    contexts.push(operation);
    return { outcome: "known", payload: null };
  }, { wallMs: 15000, operationMs: 10000 });
  f.bridge.receive(frame(1));
  await phase(f.bridge, "open");
  f.clock.value = 108000.25;
  f.bridge.receive(frame(2));
  await phase(f.bridge, "open");
  assert.equal(contexts.length, 2);
  assert.notEqual(contexts[0], contexts[1]);
  assert.equal(contexts[0].deadline, 110000.25);
  assert.equal(contexts[1].deadline, 115000.25);
  assert.ok(contexts.every(Object.isFrozen));
  await finish(f, 3);
});

test("expired-before-entry callback does not run even if its microtask was queued", async (t) => {
  let calls = 0;
  const f = fixture(t, () => { calls++; return { outcome: "known", payload: null }; });
  f.bridge.receive(frame(1));
  f.clock.value = 110000.25;
  const result = await f.bridge.drain();
  assert.equal(result.phase, "failed");
  assert.equal(calls, 0);
  assert.equal(f.writes.length, 0);
  assert.equal(result.operations[0].replyWritten, false);
  assert.equal(result.operations[0].outcome, "unknown");
});

test("pending handler crossing its retained deadline is fenced; late resolution cannot write or reopen", async (t) => {
  const pending = deferred();
  let context, signal;
  const f = fixture(t, (_frame, selectedSignal, operation) => {
    signal = selectedSignal; context = operation; return pending.promise;
  });
  f.bridge.receive(frame(1));
  await turn();
  assert.equal(context.deadline, 110000.25);
  f.clock.value = context.deadline;
  assert.equal(f.bridge.receive(Buffer.alloc(0)), false); // Existing live guard observes the exact cutoff.
  const result = await f.bridge.drain();
  assert.equal(signal.aborted, true);
  assert.equal(result.phase, "failed");
  assert.equal(result.unresolved, true);
  assert.equal(result.operations[0].outcome, "unknown");
  pending.resolve({ outcome: "known", payload: { tooLate: true } });
  await turn();
  assert.equal(f.writes.length, 0);
  assert.equal(f.bridge.status().phase, "failed");
  assert.equal(f.bridge.receive(frame(2)), false);
});

test("reply delivery shares the same cutoff; a host context does not reset backpressure time", async (t) => {
  const delivery = deferred();
  let context, writeSignal, writesStarted = 0, delivered = 0;
  const f = fixture(t, (_frame, _signal, operation) => {
    context = operation; return { outcome: "known", payload: null };
  }, {}, async (_line, signal) => {
    writeSignal = signal; writesStarted++;
    await delivery.promise;
    signal.throwIfAborted(); // Fixed trusted pipe honors the original signal.
    delivered++;
  });
  f.bridge.receive(frame(1));
  await phase(f.bridge, "writing");
  assert.equal(writesStarted, 1);
  assert.equal(context.deadline, 110000.25);
  f.clock.value = context.deadline;
  assert.equal(f.bridge.receive(Buffer.alloc(0)), false);
  const result = await f.bridge.drain();
  delivery.resolve(); await turn();
  assert.equal(writeSignal.aborted, true);
  assert.equal(delivered, 0);
  assert.equal(result.replyBytes, 0);
  assert.equal(result.operations[0].replyWritten, false);
  assert.equal(result.unresolved, true);
});

test("old two-argument callback remains valid; actor envelope cannot supply host operation context", async (t) => {
  let calls = 0;
  const f = fixture(t, (_frame, signal) => {
    signal.throwIfAborted(); calls++;
    return { outcome: "known", payload: { legacy: true } };
  });
  f.bridge.receive(frame(1));
  await phase(f.bridge, "open");
  assert.equal(calls, 1);
  await finish(f);
  const g = createGoalExecutionBridge({ limits, onRequest: () => assert.fail("actor-selected context") });
  t.after(async () => { g.abort(); await g.drain(); });
  g.connect({ write: async () => {}, close: () => {} });
  const hostile = { schema, sequence: 1, kind: "request", payload: {}, operation: { deadline: 999999999 } };
  assert.equal(g.receive(Buffer.from(JSON.stringify(hostile) + "\n")), false);
  assert.equal((await g.drain()).phase, "failed");
});

test("SOURCE AST: original deadline/timers remain; only the trusted callback gets the frozen min snapshot", async () => {
  const text = await readFile(new URL("../../src/goal-execution-bridge.ts", import.meta.url), "utf8");
  const ast = ts.createSourceFile("bridge.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = [];
  function visit(node) { found.push(node); ts.forEachChild(node, visit); }
  visit(ast);
  const calls = (name) => found.filter((n) => ts.isCallExpression(n) && n.expression.getText(ast) === name);
  assert.equal(calls("onRequest").length, 1);
  assert.deepEqual(calls("onRequest")[0].arguments.map((n) => n.getText(ast)), ["frame", "life.signal", "context"]);
  const minimum = calls("Math.min").filter((n) => n.arguments[0]?.getText(ast) === "deadline");
  assert.equal(minimum.length, 1);
  assert.deepEqual(minimum[0].arguments.map((n) => n.getText(ast)), ["deadline", "operationDeadline"]);
  const context = found.find((n) => ts.isVariableDeclaration(n) && n.name.getText(ast) === "context");
  assert.ok(context);
  assert.equal(context.initializer.expression.getText(ast), "Object.freeze");
  assert.ok(context.end < calls("onRequest")[0].getStart(ast));
  const timeoutCaps = calls("setTimeout").map((n) => n.arguments[1]?.getText(ast));
  assert.ok(timeoutCaps.includes("limits.wallMs"));
  assert.ok(timeoutCaps.includes("limits.operationMs"));
  const payload = found.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === "payload");
  assert.ok(payload.getText(ast).includes("goalJson(value)"));
  assert.ok(text.includes("!bounded(l.operationMs, 30_000)"));
});
