// DATA/owned-completion mechanics ONLY; no original SDK, Goal, grant or approval.
import test from "node:test";
import assert from "node:assert/strict";
import { createGoalOwnedResultDrain } from "../../.tmp/unit/goal-owned-result-drain.js";

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
test("owned result drain collects late DATA after stop and joins owned cleanup", async () => {
  const completion = deferred(), cleanup = deferred();
  let stops = 0, settled = false;
  const drain = createGoalOwnedResultDrain(2, () => { stops++; return cleanup.promise; });
  drain.admit(completion.promise);
  const retired = drain.retire();
  void retired.then(() => { settled = true; });
  assert.equal(drain.retire(), retired);
  assert.equal(stops, 1);
  completion.resolve({ fixture: "DATA not SDK origin" });
  await Promise.resolve(); assert.equal(settled, false);
  cleanup.resolve();
  assert.deepEqual(await retired, { results: [{ fixture: "DATA not SDK origin" }], missingResults: 0, cleanupUnresolved: false });
});
test("owned result drain publishes before synchronous stop reentry", async () => {
  let nested, calls = 0, drain;
  drain = createGoalOwnedResultDrain(1, () => {
    calls++; nested = drain.retire();
    assert.throws(() => drain.admit(Promise.resolve(null)), /retired/);
    return Promise.resolve();
  });
  const outer = drain.retire();
  assert.equal(nested, outer); await outer; assert.equal(calls, 1);
});
test("owned result drain retains fulfilled DATA when other completions or cleanup fail", async () => {
  const drain = createGoalOwnedResultDrain(3, async () => { throw new Error("synthetic cleanup failure"); });
  drain.admit(Promise.resolve({ disposition: "unknown", fixture: true }));
  drain.admit(Promise.reject(new Error("synthetic missing result")));
  const result = await drain.retire();
  assert.deepEqual(result, { results: [{ disposition: "unknown", fixture: true }], missingResults: 1, cleanupUnresolved: true });
  assert.equal(JSON.stringify(result).includes("synthetic"), false);
  assert.ok(Object.isFrozen(result)); assert.ok(Object.isFrozen(result.results));
});
test("owned result drain keeps exact duplicates without replacement capacity", async () => {
  const drain = createGoalOwnedResultDrain(1, async () => {}), original = Promise.resolve("original DATA");
  drain.admit(original); drain.admit(original);
  assert.throws(() => drain.admit(Promise.resolve("replacement")), /capacity/);
  assert.deepEqual((await drain.retire()).results, ["original DATA"]);
});
test("owned result drain refuses thenables, proxies and subclasses without dispatch", async () => {
  let effects = 0;
  const drain = createGoalOwnedResultDrain(2, async () => {});
  assert.throws(() => drain.admit({ get then() { effects++; throw new Error(); } }), /native completion/);
  assert.throws(() => drain.admit(new Proxy(Promise.resolve(null), { getPrototypeOf() { effects++; throw new Error(); } })), /native completion/);
  class Other extends Promise {}
  assert.throws(() => drain.admit(Other.resolve(null)), /native completion/);
  for (const key of ["then", "catch", "constructor"]) {
    const changed = Promise.resolve(null);
    Object.defineProperty(changed, key, { get() { effects++; throw new Error(); } });
    assert.throws(() => drain.admit(changed), /native completion/);
  }
  assert.equal(effects, 0); assert.deepEqual((await drain.retire()).results, []);
});
test("owned result drain reports synchronous cleanup failure without raw diagnostics", async () => {
  const drain = createGoalOwnedResultDrain(1, () => { throw new Error("not exported"); });
  assert.deepEqual(await drain.retire(), { results: [], missingResults: 0, cleanupUnresolved: true });
});
test("owned result drain cancellation need not join the underlying credential fixture", async () => {
  const signal = new AbortController(), arbitrary = new Promise(() => {});
  const owned = new Promise(resolve => {
    signal.signal.addEventListener("abort", () => resolve({ fixture: "canceled", credentialUnresolved: true }), { once: true });
    void arbitrary.then(resolve);
  });
  const drain = createGoalOwnedResultDrain(1, async () => { signal.abort(); });
  drain.admit(owned);
  assert.deepEqual((await drain.retire()).results, [{ fixture: "canceled", credentialUnresolved: true }]);
});
test("owned result drain refuses nonfinite and excessive capacity", () => {
  for (const value of [0, -1, 1.5, Infinity, NaN, 10001])
    assert.throws(() => createGoalOwnedResultDrain(value, async () => {}), /capacity/);
});
