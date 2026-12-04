import assert from "node:assert/strict";
import test from "node:test";
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';
import { createHash } from "node:crypto";
import { mkdir, writeFile, chmod, link, symlink, mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { observeInitialSdkOwnedAuth, joinInitialSdkOwnedCleanup } from "../../.tmp/unit/goal-initial-sdk-auth-operation.js";
import { readInitialSdkFile, assertInitialSdkCodeTree, assertInitialSdkSourceCurrent } from "../../.tmp/unit/goal-initial-sdk-source.js";
import { startWorkflowGoalInitialSdkAuth } from "../../.tmp/unit/goal-execution-sdk-host.js";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const view = Object.freeze({ schema: "sdk-owned-request-auth-operation/v1", providerId: "openai", modelId: "gpt-4o", epoch: 0, credentialEffects: "no-refresh-no-command", timeoutMs: 50 });
function operation(response, settled = Promise.resolve()) {
  let stops = 0;
  return { value: Object.freeze({ response, settled, stop() { stops++; } }), stops: () => stops };
}
function observe(op, extras = {}) {
  return observeInitialSdkOwnedAuth({ operation: op.value, readView: () => view, provider: "openai", model: "gpt-4o", epoch: 0,
    signal: new AbortController().signal, timeoutMs: 50, check() {}, register() {}, ...extras });
}
test("fixed cleanup is registered synchronously and auth is copied without source objects", async () => {
  let registered = false;
  const resolution = { auth: { apiKey: "NONSECRET_ONLY", headers: { "x-fixture": "fixed" } }, source: "fixture" };
  const op = operation(Promise.resolve({ ok: true, resolution })), owned = observe(op, { register() { registered = true; } });
  assert.equal(registered, true); const result = await owned.response;
  assert.equal(result.ok, true); assert.equal(result.auth.apiKey, "NONSECRET_ONLY");
  resolution.auth.apiKey = "changed"; assert.equal(result.auth.apiKey, "NONSECRET_ONLY"); await owned.settled; assert.equal(op.stops(), 1);
});
test("SDK explicit undefined optional auth fields are not endpoint/env overrides", async () => {
  const resolution = { auth: { apiKey: "NONSECRET_ONLY", headers: undefined, baseUrl: undefined }, env: undefined, source: undefined };
  const owned = observe(operation(Promise.resolve({ ok: true, resolution })));
  assert.equal((await owned.response).ok, true); await owned.settled;
});
for (const optional of ["endpoint", "env"]) test("actual " + optional + " override is refused", async () => {
  const resolution = optional === "endpoint" ? { auth: { apiKey: "NONSECRET_ONLY", baseUrl: "https://invalid.example" } } :
    { auth: { apiKey: "NONSECRET_ONLY" }, env: { CONFIG: "NONSECRET" } };
  assert.equal((await observe(operation(Promise.resolve({ ok: true, resolution }))).response).ok, false);
});
test("arbitrary auth response is not joined by fixed-terminal cleanup", async () => {
  const op = operation(new Promise(() => {})), owned = observe(op); owned.stop();
  assert.deepEqual(await owned.response, { ok: false }); await owned.settled; assert.equal(op.stops(), 1);
});
test("late auth completion cannot export after stop", async () => {
  let resolve; const op = operation(new Promise(r => resolve = r)), owned = observe(op); owned.stop();
  resolve({ ok: true, resolution: { auth: { apiKey: "NONSECRET_LATE" } } });
  assert.deepEqual(await owned.response, { ok: false }); await owned.settled;
});
test("deadline refuses but does not fabricate actual SDK native unlock", async () => {
  let settle, terminalDone = false; const terminal = new Promise(r => settle = r); terminal.then(() => terminalDone = true);
  const owned = observe(operation(new Promise(() => {}), terminal));
  assert.equal((await owned.response).ok, false); assert.equal(terminalDone, false); settle(); await owned.settled;
});
test("original host signal abort stops response observation", async () => {
  const controller = new AbortController(), op = operation(new Promise(() => {})), owned = observe(op, { signal: controller.signal });
  controller.abort(); assert.equal((await owned.response).ok, false); assert.equal(op.stops(), 1);
});
for (const kind of ["throw", "foreign", "thenable"]) test("view " + kind + " stops a started SDK operation before registration", () => {
  const op = operation(new Promise(() => {})); let registrations = 0, thenCalls = 0;
  const readView = () => { if (kind === "throw") throw Error("NONSECRET_VIEW_FAILURE");
    return kind === "foreign" ? { ...view, epoch: 1 } : { then() { thenCalls++; } }; };
  assert.throws(() => observe(op, { readView, register() { registrations++; } }), /Initial SDK auth unavailable/);
  assert.equal(op.stops(), 1); assert.equal(registrations, 0); assert.equal(thenCalls, 0);
});
test("failed cleanup publication still stops without waiting for auth", async () => {
  const op = operation(new Promise(() => {})), owned = observe(op, { register() { throw Error("retired"); } });
  assert.equal((await owned.response).ok, false); await owned.settled; assert.equal(op.stops(), 1);
});
test("source currentness failure after resolution refuses secret export", async () => {
  let checks = 0;
  const owned = observe(operation(Promise.resolve({ ok: true, resolution: { auth: { apiKey: "NONSECRET_ONLY" } } })),
    { check() { if (++checks > 1) throw Error("source changed"); } });
  assert.equal((await owned.response).ok, false);
});
test("auth resolution getters are never invoked", async () => {
  let getters = 0; const resolution = Object.defineProperty({}, "auth", { enumerable: true, get() { getters++; return {}; } });
  assert.equal((await observe(operation(Promise.resolve({ ok: true, resolution }))).response).ok, false); assert.equal(getters, 0);
});
test("encrypted reply rejects aggregate header overflow, not just oversized fields", async () => {
  const headers = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["x-fixture-" + i, "a".repeat(2000)]));
  const owned = observe(operation(Promise.resolve({ ok: true, resolution: { auth: { apiKey: "NONSECRET_ONLY", headers } } })));
  assert.equal((await owned.response).ok, false);
});
test("public DTO/copied phase cannot mint original private request custody", () => {
  let registers = 0;
  assert.throws(() => startWorkflowGoalInitialSdkAuth({ request: Object.freeze({ phase: "initial" }), reservation: {},
    signal: new AbortController().signal, timeoutMs: 50, register() { registers++; } }), /original initial SDK request custody unavailable/);
  assert.equal(registers, 0);
});
for (const kind of ["hash", "size", "mode", "hardlink", "symlink", "parent-symlink", "changed", "empty"]) test("held code source " + kind, async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "gip-"))), path = join(dir, "module.mjs"), body = Buffer.from(kind === "empty" ? "" : "export const fixture = true;\n");
  await writeFile(path, body, { mode: 0o644 }); const description = { path, bytes: body.length, mode: 0o644, sha256: sha(body) };
  assert.equal(readInitialSdkFile(description).equals(body), true);
  if (kind === "empty") return;
  if (kind === "hash") description.sha256 = "0".repeat(64);
  if (kind === "size") description.bytes++;
  if (kind === "mode") await chmod(path, 0o600);
  if (kind === "hardlink") await link(path, join(dir, "linked.mjs"));
  if (kind === "symlink") { await symlink(path, join(dir, "symbolic.mjs")); description.path = join(dir, "symbolic.mjs"); }
  if (kind === "parent-symlink") { await symlink(dir, join(dir, "parent")); description.path = join(dir, "parent/module.mjs"); }
  if (kind === "changed") await writeFile(path, "export const fixture = null;\n");
  assert.throws(() => readInitialSdkFile(description));
});
for (const kind of ["exact", "extra-file", "extra-directory", "missing", "symbolic-directory", "hardlink", "duplicate", "traversal", "writable-directory"]) test("code tree membership " + kind, async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "git-"))); await mkdir(join(dir, "nested"), { mode: 0o700 });
  await writeFile(join(dir, "nested/module.mjs"), "export {};\n", { mode: 0o644 });
  const files = ["nested/module.mjs"]; assertInitialSdkCodeTree(dir, files);
  if (kind === "exact") return;
  if (kind === "extra-file") await writeFile(join(dir, "unexpected.mjs"), "export {};\n");
  if (kind === "extra-directory") await mkdir(join(dir, "unexpected"));
  if (kind === "missing") files.push("missing.mjs");
  if (kind === "symbolic-directory") await symlink(join(dir, "nested"), join(dir, "alias"));
  if (kind === "hardlink") await link(join(dir, "nested/module.mjs"), join(dir, "alias.mjs"));
  if (kind === "duplicate") files.push(files[0]);
  if (kind === "traversal") files.push("../outside.mjs");
  if (kind === "writable-directory") await chmod(join(dir, "nested"), 0o777);
  assert.throws(() => assertInitialSdkCodeTree(dir, files));
});
initialSdkTest("exact staged SDK package source and complete tree are checked without SDK import", () => { assertInitialSdkSourceCurrent(); });
test("transport failure cannot finish cleanup before a registered fixed terminal", async () => {
  let release; const terminal = new Promise(resolve => release = resolve);
  const owned = observe(operation(new Promise(() => {}), terminal)); owned.stop();
  const failure = new Error("NONSECRET_TRANSPORT_FAILURE"); let done = false;
  const drain = joinInitialSdkOwnedCleanup(Promise.reject(failure), new Set([owned]));
  const checked = drain.then(() => { done = true; }, error => { done = true; throw error; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(done, false);
  release(); await assert.rejects(checked, error => error === failure);
});
test("one failed fixed terminal cannot skip a second pending fixed terminal", async () => {
  let release; const pending = new Promise(resolve => release = resolve), failure = new Error("NONSECRET_FIXED_TERMINAL_FAILURE");
  const a = observe(operation(new Promise(() => {}), Promise.reject(failure))), b = observe(operation(new Promise(() => {}), pending)); a.stop(); b.stop();
  let done = false; const drain = joinInitialSdkOwnedCleanup(Promise.resolve(), new Set([a, b]));
  const checked = drain.then(() => { done = true; }, error => { done = true; throw error; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(done, false);
  release(); await assert.rejects(checked, error => error === failure);
});
test("foreign observer cannot add an arbitrary driver/auth queue to cleanup", async () => {
  let reads = 0; const foreign = { get settled() { reads++; return new Promise(() => {}); } };
  await assert.rejects(joinInitialSdkOwnedCleanup(Promise.resolve(), new Set([foreign])), /cleanup observer unavailable/);
  assert.equal(reads, 0);
});
