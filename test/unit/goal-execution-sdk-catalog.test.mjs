// Path DATA / negative authority only. Never creates an original Goal or grant.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assertGoalSdkEvidenceNamespacesDisjoint, openWorkflowGoalSdkEvidenceTransport } from "../../.tmp/unit/goal-execution-sdk-evidence.js";
import { snapshotGoalNativeSdkExecutionInput } from "../../.tmp/unit/goal-execution-sdk-transport.js";
import { createGoalOwnedResultDrain } from "../../.tmp/unit/goal-owned-result-drain.js";

test("SDK evidence path DATA rejects equal, ancestor, relative and noncanonical namespaces", () => {
  assert.doesNotThrow(() => assertGoalSdkEvidenceNamespacesDisjoint(["/fixture/data", "/fixture/accounting", "/fixture/sock"]));
  for (const paths of [["/a", "/a", "/c"], ["/a", "/a/b", "/c"], ["/a/b", "/a", "/c"],
    ["a", "/b", "/c"], ["/a/../b", "/c", "/d"], ["/a/", "/b", "/c"], ["/a", "/b"]])
    assert.throws(() => assertGoalSdkEvidenceNamespacesDisjoint(paths), /namespace/);
});
test("SDK evidence constructor rejects top and nested accessors without effects", async () => {
  let effects = 0;
  await assert.rejects(openWorkflowGoalSdkEvidenceTransport({ get transport() { effects++; throw new Error(); },
    catalogRoot: "/fixture/data", maximumRecordBytes: 1, maximumTotalBytes: 1 }), /own options/);
  const transport = { get lifetime() { effects++; throw new Error(); }, grant: {}, capture: {}, operationId: "negative",
    evidenceRoot: "/fixture/accounting", socketPath: "/fixture/sock", attemptKey: "negative", profile: {},
    credential() { effects++; throw new Error(); }, assertMayStartRequest() { effects++; throw new Error(); } };
  await assert.rejects(openWorkflowGoalSdkEvidenceTransport({ transport, catalogRoot: "/fixture/data",
    maximumRecordBytes: 1, maximumTotalBytes: 1 }), /own options/);
  assert.equal(effects, 0);
});
test("SDK evidence constructor rejects proxy options without reflection or callbacks", async () => {
  let effects = 0;
  await assert.rejects(openWorkflowGoalSdkEvidenceTransport(new Proxy({}, {
    getPrototypeOf() { effects++; throw new Error(); }, ownKeys() { effects++; throw new Error(); },
  })), /own options/);
  assert.equal(effects, 0);
});
test("SDK evidence constructor refuses foreign lifetime before credential/SDK/filesystem", async () => {
  let effects = 0;
  const transport = { lifetime: {}, grant: {}, capture: {}, operationId: "negative",
    evidenceRoot: "/fixture/accounting", socketPath: "/fixture/sock", attemptKey: "negative", profile: {},
    credential() { effects++; throw new Error(); }, assertMayStartRequest() { effects++; throw new Error(); } };
  await assert.rejects(openWorkflowGoalSdkEvidenceTransport({ transport, catalogRoot: "/fixture/data",
    maximumRecordBytes: 1, maximumTotalBytes: 1 }), /original host lifetime/);
  assert.equal(effects, 0);
});
test("SDK evidence source keeps private resource close out of self result-drain join", async () => {
  const source = await readFile(new URL("../../src/goal-execution-sdk-transport.ts", import.meta.url), "utf8");
  assert.match(source, /await closeResources\(\);[\s\S]*cleanupUnresolved = true/);
  assert.match(source, /retirement\.signal\.addEventListener\("abort", abort/);
  assert.match(source, /drain\.admit\(promise\)/);
  assert.match(source, /collect: \(\) => drain\.retire\(\)/);
  const execute = source.slice(source.indexOf('execute(value: Parameters<WorkflowGoalSdkTransport["execute"]>[0])'));
  const validation = execute.indexOf("snapshotGoalNativeSdkExecutionInput(value)");
  const scheduling = execute.indexOf("busy = true;");
  const finalFence = execute.indexOf("current();", validation);
  assert.ok(validation >= 0 && finalFence >= 0 && finalFence < scheduling);
  assert.equal(execute.slice(0, scheduling).includes("value."), false);
  assert.ok(execute.indexOf("if (!admitted)") < execute.indexOf("let token:"));
  assert.ok(execute.indexOf("drain.admit(promise)") < execute.indexOf("admitted = true;"));
});

for (const field of ["id", "bindingId", "deadline", "context"]) test(`SDK request DATA refuses ${field} retirement getter without invocation`, async () => {
  let effects = 0, stops = 0;
  const drain = createGoalOwnedResultDrain(1, async () => { stops++; });
  const value = { id: "data-only", bindingId: "data-only", deadline: 100, context: { messages: [] } };
  const original = value[field];
  Object.defineProperty(value, field, { enumerable: true, get() { effects++; void drain.retire(); return original; } });
  assert.throws(() => snapshotGoalNativeSdkExecutionInput(value), /own profile fields/);
  assert.equal(effects, 0); assert.equal(stops, 0);
  assert.deepEqual((await drain.retire()).results, []);
});
test("SDK request DATA snapshots exact fields and refuses proxy/extra/missing/invalid deadlines", () => {
  const context = { messages: [] }, value = { id: "data-only", bindingId: "data-only", deadline: 100.5, context };
  const snapshot = snapshotGoalNativeSdkExecutionInput(value);
  assert.deepEqual(snapshot, value); assert.ok(Object.isFrozen(snapshot)); assert.equal(snapshot.context, context);
  value.id = "later"; assert.equal(snapshot.id, "data-only");
  for (const bad of [{ ...value, extra: true }, { id: value.id, context, deadline: 1 },
    ...[0, NaN, Infinity, "100"].map(deadline => ({ ...value, deadline }))])
    assert.throws(() => snapshotGoalNativeSdkExecutionInput(bad));
  let effects = 0;
  assert.throws(() => snapshotGoalNativeSdkExecutionInput(new Proxy(value, { ownKeys() { effects++; throw new Error(); } })));
  assert.equal(effects, 0);
});
test("unadmitted scheduled DATA guard cannot produce an orphaned outcome", async () => {
  // Native control-flow mechanics, NOT execution of an original SDK/paid path.
  let produced = 0, admitted = false;
  const drain = createGoalOwnedResultDrain(1, async () => {});
  const collection = drain.retire();
  const work = Promise.resolve().then(() => {
    if (!admitted) throw new Error("not admitted");
    produced++; return { fixture: true };
  });
  assert.throws(() => drain.admit(work), /retired/);
  await assert.rejects(work, /not admitted/);
  assert.equal(produced, 0); assert.equal((await collection).missingResults, 0);
});
