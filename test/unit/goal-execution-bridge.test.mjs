import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const build = resolve(
  process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit",
);
const { createGoalExecutionBridge, GOAL_EXECUTION_BRIDGE_SCHEMA: schema } =
  await import(pathToFileURL(resolve(build, "goal-execution-bridge.js")));
const limits = {
  frameBytes: 4096,
  payloadBytes: 2048,
  inputBytes: 16384,
  replyBytes: 16384,
  frames: 8,
  depth: 8,
  sequence: 8,
  wallMs: 2000,
  operationMs: 500,
};
const line = (sequence, kind = "request", payload = { step: sequence }) =>
  Buffer.from(JSON.stringify({ schema, sequence, kind, payload }) + "\n");
const turn = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
async function ready(bridge) {
  for (
    let i = 0;
    i < 20 && ["handling", "writing"].includes(bridge.status().phase);
    i++
  )
    await turn();
  assert.equal(bridge.status().phase, "open");
}
function fixture(overrides = {}, signal) {
  const writes = [],
    closes = [];
  let calls = 0;
  const bridge = createGoalExecutionBridge(
    {
      limits,
      onRequest: () => {
        calls++;
        return { outcome: "known", payload: { calls } };
      },
      ...overrides,
    },
    signal,
  );
  bridge.connect({
    write: async (text, signal) => {
      assert.equal(signal.aborted, false);
      writes.push(JSON.parse(text));
    },
    close: (disposition) => closes.push(disposition),
  });
  return { bridge, writes, closes, calls: () => calls };
}

test("same port handles request/reply/request/reply/final with frozen data and exact sequence", async () => {
  const seen = [];
  const f = fixture({
    onRequest: (frame, signal) => {
      assert.equal(Object.isFrozen(frame), true);
      assert.equal(Object.isFrozen(frame.payload.nested), true);
      assert.equal(signal.aborted, false);
      assert.throws(() => {
        frame.payload.nested[0] = 99;
      }, TypeError);
      seen.push(frame);
      return {
        outcome: "known",
        payload: { received: frame.payload.nested[0] },
      };
    },
  });
  const first = line(1, "request", { nested: ["one"] });
  // Split UTF-8/line boundaries are harmless; mutation of old buffers is not data.
  f.bridge.receive(first.subarray(0, 10));
  f.bridge.receive(first.subarray(10));
  first.fill(0);
  await ready(f.bridge);
  f.bridge.receive(line(2, "request", { nested: ["two"] }));
  await ready(f.bridge);
  f.bridge.receive(line(3, "final", { done: true }));
  assert.equal(f.bridge.status().phase, "final");
  assert.deepEqual(f.closes, ["final"]);
  f.bridge.end();
  const evidence = await f.bridge.drain();
  assert.equal(evidence.phase, "completed");
  assert.equal(evidence.unresolved, false);
  assert.equal(evidence.frames, 3);
  assert.deepEqual(evidence.finalPayload, { done: true });
  assert.deepEqual(
    f.writes,
    [1, 2].map((sequence, index) => ({
      schema,
      sequence,
      kind: "reply",
      outcome: "known",
      payload: { received: ["one", "two"][index] },
    })),
  );
  assert.deepEqual(
    evidence.operations,
    [1, 2].map((sequence) => ({
      sequence,
      outcome: "known",
      replyWritten: true,
    })),
  );
  assert.equal(Object.isFrozen(evidence.limits), true);
  assert.equal(Object.isFrozen(evidence.operations[0]), true);
  assert.deepEqual(
    seen.map((frame) => frame.sequence),
    [1, 2],
  );
  assert.equal(f.bridge.receive(line(4)), false);
  assert.equal(f.writes.length, 2);
});

test("original callback identities, limits, reply and actor data are snapshotted", async () => {
  const chosen = { ...limits };
  const response = { outcome: "known", payload: { original: true } };
  const config = { limits: chosen, onRequest: () => response };
  const bridge = createGoalExecutionBridge(config);
  const writes = [],
    closed = [];
  const port = {
    write: async (text) => writes.push(text),
    close: (why) => closed.push(why),
  };
  bridge.connect(port);
  config.onRequest = () => assert.fail("replaced handler");
  chosen.frameBytes = 1;
  port.write = () => assert.fail("replaced write callback");
  port.close = () => assert.fail("replaced close callback");
  bridge.receive(line(1));
  await ready(bridge);
  response.payload.original = false;
  assert.equal(JSON.parse(writes[0]).payload.original, true);
  assert.equal(bridge.status().limits.frameBytes, 4096);
  bridge.receive(line(2, "final", null));
  bridge.end();
  assert.equal((await bridge.drain()).phase, "completed");
  assert.deepEqual(closed, ["final"]);
});

test("host refusal is distinct from known; unknown is explicit terminal and never replayed", async () => {
  for (const outcome of ["refused", "unknown"]) {
    let calls = 0;
    const f = fixture({
      onRequest: () => {
        calls++;
        return { outcome, payload: { explanation: "original host decision" } };
      },
    });
    f.bridge.receive(
      line(1, "request", { approved: true, hash: "a".repeat(64) }),
    );
    for (let i = 0; i < 10 && !f.writes.length; i++) await turn();
    if (outcome === "refused") {
      await ready(f.bridge);
      f.bridge.receive(line(2, "final"));
      f.bridge.end();
    }
    const status = await f.bridge.drain();
    assert.equal(status.phase, outcome === "unknown" ? "failed" : "completed");
    assert.equal(status.operations[0].outcome, outcome);
    assert.equal(f.writes[0].outcome, outcome);
    assert.equal(f.writes[0].sequence, 1);
    if (outcome === "unknown") {
      assert.equal(status.unresolved, true);
      assert.equal(f.bridge.receive(line(1)), false);
      assert.deepEqual(f.closes, ["failed"]);
    }
    assert.equal(calls, 1);
  }
});

test("backpressure holds one in-flight operation and reentry cannot queue another callback", async () => {
  const blocked = deferred();
  let calls = 0,
    writes = 0;
  const bridge = createGoalExecutionBridge({
    limits,
    onRequest: () => {
      calls++;
      return { outcome: "known", payload: null };
    },
  });
  bridge.connect({
    write: () => {
      writes++;
      return blocked.promise;
    },
    close: () => {},
  });
  bridge.receive(line(1));
  await turn();
  assert.equal(bridge.status().phase, "writing");
  assert.equal(bridge.status().replyBytes, 0);
  assert.equal(bridge.receive(line(2)), false);
  const failed = await bridge.drain();
  assert.equal(failed.phase, "failed");
  assert.equal(failed.operations[0].outcome, "unknown");
  assert.equal(failed.operations[0].replyWritten, false);
  blocked.resolve();
  await turn();
  assert.equal(calls, 1);
  assert.equal(writes, 1);
  assert.deepEqual(bridge.status(), failed);
});

test("abort, operation timeout, wall timeout and EOF fence never-settling handlers and late replies", async () => {
  for (const mode of ["abort", "operation", "wall", "eof"]) {
    const stop = new AbortController(),
      gate = deferred();
    let handlerSignal;
    const f = fixture(
      {
        limits: {
          ...limits,
          operationMs: mode === "operation" ? 15 : 500,
          wallMs: mode === "wall" ? 15 : 2000,
        },
        onRequest: (_, signal) => {
          handlerSignal = signal;
          return gate.promise;
        },
      },
      stop.signal,
    );
    f.bridge.receive(line(1));
    await turn();
    if (mode === "abort") stop.abort();
    if (mode === "eof") f.bridge.end();
    const status = await f.bridge.drain();
    assert.equal(status.phase, "failed", mode);
    assert.equal(status.unresolved, true, mode);
    assert.equal(handlerSignal.aborted, true, mode);
    gate.resolve({ outcome: "known", payload: "late success cannot promote" });
    await turn();
    assert.deepEqual(f.bridge.status(), status, mode);
    assert.deepEqual(f.writes, [], mode);
    assert.deepEqual(f.closes, ["failed"], mode);
    assert.equal(status.operations[0].outcome, "unknown", mode);
  }
});

test("abort before callback dispatch and synchronous reentry never invoke a queued handler", async () => {
  for (const mode of ["abort", "reentry"]) {
    const stop = new AbortController();
    const f = fixture({}, stop.signal);
    f.bridge.receive(line(1));
    if (mode === "abort") stop.abort();
    else f.bridge.receive(line(2));
    assert.equal((await f.bridge.drain()).phase, "failed");
    assert.equal(f.calls(), 0);
    assert.deepEqual(f.writes, []);
  }
});

test("duplicate, replayed, out-of-order, malformed, invalid UTF-8 and trailing/partial frames refuse", async () => {
  const bad = [
    Buffer.from("not json\n"),
    Buffer.from("\n"),
    Buffer.from([0xff, 10]),
    Buffer.from("\ufeff" + line(1).toString()),
    line(0),
    line(2),
    line(Number.MAX_SAFE_INTEGER + 1),
    Buffer.from(
      JSON.stringify({
        schema: "v2",
        sequence: 1,
        kind: "request",
        payload: null,
      }) + "\n",
    ),
    Buffer.from(
      JSON.stringify({ schema, sequence: 1, kind: "reply", payload: null }) +
        "\n",
    ),
    Buffer.from(
      `{"schema":"${schema}","sequence":1,"sequence":1,"kind":"request","payload":null}\n`,
    ),
    Buffer.from(
      `{"schema":"${schema}","sequence":1,"kind":"request","payload":{"x":1,"\\u0078":2}}\n`,
    ),
    Buffer.concat([line(1), line(2)]),
    Buffer.concat([line(1), Buffer.from("x")]),
    line(1).subarray(0, -1),
    Buffer.from("{"),
    line(1, "request", -0.5),
    line(1, "request", "\ud800"),
  ];
  for (const bytes of bad) {
    const f = fixture();
    f.bridge.receive(bytes);
    f.bridge.end();
    const status = await f.bridge.drain();
    assert.equal(status.phase, "failed", bytes.toString());
    assert.equal(f.calls(), 0, bytes.toString());
    assert.deepEqual(f.writes, []);
  }
  for (const sequence of [1, 3]) {
    const f = fixture();
    f.bridge.receive(line(1));
    await ready(f.bridge);
    assert.equal(f.bridge.receive(line(sequence)), false);
    assert.equal((await f.bridge.drain()).phase, "failed");
    assert.equal(f.calls(), 1);
  }
  const f = fixture();
  f.bridge.receive(line(1, "final"));
  assert.equal(f.bridge.receive(Buffer.from("trailing")), false);
  assert.equal((await f.bridge.drain()).phase, "failed");
  assert.equal(f.calls(), 0);
});

test("all host-selected bounds reject without truncation or silent chunking", async () => {
  const cases = [
    [{ frameBytes: line(1).length - 1 }, line(1)],
    [{ inputBytes: line(1).length - 1 }, line(1)],
    [{ payloadBytes: 2 }, line(1)],
    [{ depth: 1 }, line(1, "request", { a: { b: 1 } })],
    [{ frameBytes: 100 }, Buffer.alloc(101, 120)],
  ];
  for (const [override, bytes] of cases) {
    const f = fixture({ limits: { ...limits, ...override } });
    assert.equal(f.bridge.receive(bytes), false);
    assert.equal((await f.bridge.drain()).phase, "failed");
    assert.equal(f.calls(), 0);
  }
  for (const override of [
    { frames: 1 },
    { sequence: 1 },
    { inputBytes: line(1).length + 1 },
  ]) {
    const f = fixture({ limits: { ...limits, ...override } });
    f.bridge.receive(line(1));
    await ready(f.bridge);
    f.bridge.receive(line(2, "final"));
    assert.equal((await f.bridge.drain()).phase, "failed");
    assert.equal(f.writes.length, 1);
  }
  for (const override of [
    { replyBytes: 1 },
    { payloadBytes: 2 },
    { frameBytes: 130 },
    { depth: 1 },
  ]) {
    const f = fixture({
      limits: { ...limits, ...override },
      onRequest: () => ({
        outcome: "known",
        payload: { nested: { x: "x".repeat(100) } },
      }),
    });
    f.bridge.receive(line(1, "request", 0));
    const status = await f.bridge.drain();
    assert.equal(status.phase, "failed");
    assert.equal(status.operations[0].outcome, "unknown");
    assert.deepEqual(f.writes, []);
  }
});

test("proxies, accessors, unsupported limits and unsafe original responses never execute getters", async () => {
  let touched = 0;
  const accessor = Object.defineProperty({}, "onRequest", {
    enumerable: true,
    get: () => {
      touched++;
      throw Error("getter");
    },
  });
  const proxy = new Proxy(
    {},
    {
      ownKeys() {
        touched++;
        throw Error("proxy");
      },
    },
  );
  for (const config of [
    accessor,
    proxy,
    { limits, onRequest: new Proxy(() => {}, {}) },
    ...Object.keys(limits).map((key) => ({
      limits: { ...limits, [key]: Infinity },
      onRequest: () => {},
    })),
    { limits: { ...limits, frameBytes: 256 * 1024 + 1 }, onRequest: () => {} },
    { limits: { ...limits, frames: 4097 }, onRequest: () => {} },
    { limits: { ...limits, depth: 25 }, onRequest: () => {} },
    { limits: { ...limits, operationMs: 30001 }, onRequest: () => {} },
  ])
    assert.throws(() => createGoalExecutionBridge(config));
  const responseAccessor = {
    outcome: "known",
    get payload() {
      touched++;
      throw Error("getter");
    },
  };
  const thenAccessor = {
    outcome: "known",
    payload: null,
    get then() {
      touched++;
      throw Error("then getter");
    },
  };
  const proxyGet = new Proxy(
    {},
    {
      get() {
        touched++;
        throw Error("proxy get");
      },
    },
  );
  for (const response of [
    proxy,
    proxyGet,
    thenAccessor,
    responseAccessor,
    { outcome: true, payload: null },
    { outcome: "known", payload: 1.25 },
  ]) {
    const f = fixture({ onRequest: () => response });
    f.bridge.receive(line(1));
    assert.equal((await f.bridge.drain()).phase, "failed");
    assert.deepEqual(f.writes, []);
  }
  assert.equal(touched, 0);
});

test("failed writes, handler rejection, missing/reused ports and empty EOF stay fail-closed", async () => {
  for (const stage of ["handler", "write"]) {
    const bridge = createGoalExecutionBridge({
      limits,
      onRequest: () => {
        if (stage === "handler") throw Error("host refused via failure");
        return { outcome: "known", payload: null };
      },
    });
    bridge.connect({
      write: async () => {
        throw Error("closed pipe");
      },
      close: () => {},
    });
    bridge.receive(line(1));
    assert.equal((await bridge.drain()).operations[0].outcome, "unknown");
  }
  const unbound = createGoalExecutionBridge({
    limits,
    onRequest: () => assert.fail("unbound"),
  });
  unbound.receive(line(1));
  assert.equal((await unbound.drain()).phase, "failed");
  const f = fixture();
  assert.throws(
    () => f.bridge.connect({ write: async () => {}, close: () => {} }),
    /reused/,
  );
  assert.equal((await f.bridge.drain()).phase, "failed");
  const empty = fixture();
  empty.bridge.end();
  assert.equal((await empty.bridge.drain()).phase, "failed");
});

test("handler reentry, blocked writer timeout, and delayed timers never dispatch/write after deadline", async () => {
  let bridge,
    calls = 0,
    writes = 0;
  bridge = createGoalExecutionBridge({
    limits,
    onRequest: () => {
      calls++;
      bridge.receive(line(2));
      return { outcome: "known", payload: null };
    },
  });
  bridge.connect({
    write: async () => {
      writes++;
    },
    close: () => {},
  });
  bridge.receive(line(1));
  assert.equal((await bridge.drain()).phase, "failed");
  assert.equal(calls, 1);
  assert.equal(writes, 0);

  const gate = deferred();
  const blocked = createGoalExecutionBridge({
    limits: { ...limits, operationMs: 15 },
    onRequest: () => ({ outcome: "known", payload: null }),
  });
  blocked.connect({ write: () => gate.promise, close: () => {} });
  blocked.receive(line(1));
  const status = await blocked.drain();
  assert.equal(status.phase, "failed");
  assert.equal(status.unresolved, true);
  assert.equal(status.operations[0].replyWritten, false);
  gate.resolve();
  await turn();
  assert.deepEqual(blocked.status(), status);

  const late = fixture({
    limits: { ...limits, operationMs: 5 },
    onRequest: () => {
      const end = performance.now() + 10;
      while (performance.now() < end) {
        /* Simulate delayed timers without I/O. */
      }
      return { outcome: "known", payload: null };
    },
  });
  late.bridge.receive(line(1));
  assert.equal((await late.bridge.drain()).phase, "failed");
  assert.deepEqual(late.writes, []);
});

test("existing strict Goal string, integer and JSON envelope limits are not raised", async () => {
  for (const value of [
    "x".repeat(16385),
    -0,
    Number.MAX_SAFE_INTEGER + 1,
    0.25,
  ]) {
    const f = fixture({
      onRequest: () => ({ outcome: "known", payload: value }),
    });
    f.bridge.receive(line(1));
    assert.equal((await f.bridge.drain()).phase, "failed");
    assert.deepEqual(f.writes, []);
  }
  const f = fixture();
  let touched = false;
  assert.equal(
    f.bridge.receive(
      new Proxy(Buffer.from("{}\n"), {
        get() {
          touched = true;
          throw Error("proxy");
        },
      }),
    ),
    false,
  );
  assert.equal((await f.bridge.drain()).phase, "failed");
  assert.equal(touched, false);
});
