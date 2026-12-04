import assert from "node:assert/strict";
import test from "node:test";
import {
  snapshotWorkflowHeadlessBootstrapV1,
  workflowHeadlessBootstrapDigest,
  workflowHeadlessBootstrapLaunchOptions,
} from "../../.tmp/unit/workflow-headless-bootstrap.js";

// Pure descriptor tests only: these values never authorize a process or Goal.
const descriptor = () => ({ schema: "pi-subagent-headless-bootstrap-v1", sessionMode: "memory-only",
  node: { path: "/DATA/node", sha256: "a".repeat(64), bytes: 1, mode: 0o755 },
  root: "/DATA/root", entry: "entry.mjs",
  files: [{ path: "entry.mjs", sha256: "b".repeat(64), bytes: 5, mode: 0o644 }] });
const launch = value => ({ bootstrap: value,
  expectedSha256: value === undefined ? undefined : workflowHeadlessBootstrapDigest(value),
  noExtensions: true, model: "openai/EXPLICIT_DATA_MODEL", thinking: "high",
  tools: ["goal_candidate_read"], skillDiscovery: "disabled",
  api: { supportsHeadlessBootstrapV1: () => true } });

test("absent bootstrap preserves exact empty options and never probes", () => {
  let calls = 0;
  const result = workflowHeadlessBootstrapLaunchOptions({ ...launch(undefined), model: undefined,
    tools: undefined, thinking: undefined, noExtensions: undefined, skillDiscovery: undefined,
    api: { supportsHeadlessBootstrapV1() { calls++; throw Error("must not call"); } } });
  assert.equal(JSON.stringify(result), "{}"); assert.equal(calls, 0);
  assert.throws(() => workflowHeadlessBootstrapLaunchOptions({ ...launch(undefined), expectedSha256: "a".repeat(64) }));
});
test("forwarded descriptor is a recursively frozen independent snapshot", () => {
  const value = descriptor(), result = workflowHeadlessBootstrapLaunchOptions(launch(value));
  assert.notEqual(result.headlessBootstrap, value);
  for (const item of [result, result.headlessBootstrap, result.headlessBootstrap.node,
    result.headlessBootstrap.files, result.headlessBootstrap.files[0]]) assert.ok(Object.isFrozen(item));
  value.files[0].bytes++; assert.equal(result.headlessBootstrap.files[0].bytes, 5);
});
const mutations = {
  schema: x => x.schema = "other", session: x => x.sessionMode = "file",
  root: x => x.root = "/DATA/../root", entry: x => x.entry = "../entry.mjs",
  missingEntry: x => x.entry = "missing.mjs", credential: x => { x.entry = "auth.json"; x.files[0].path = x.entry; },
  executable: x => x.node.mode = 0o644, mode: x => x.files[0].mode = 0o777,
  hash: x => x.files[0].sha256 = "B".repeat(64), bytes: x => x.files[0].bytes = 0,
  negativeZero: x => x.files[0].bytes = -0, sparse: x => x.files.length = 2,
  duplicate: x => x.files.push({ ...x.files[0] }), unsorted: x => x.files.unshift({ ...x.files[0], path: "z.mjs" }),
  extra: x => x.env = {}, malformedUnicode: x => x.entry = "\ud800.mjs",
};
for (const [name, mutate] of Object.entries(mutations)) test(`reject malformed descriptor: ${name}`, () => {
  const value = descriptor(); mutate(value);
  assert.throws(() => snapshotWorkflowHeadlessBootstrapV1(value));
});
test("snapshot rejects getter/proxy input without dispatch", () => {
  let calls = 0; const value = descriptor();
  Object.defineProperty(value, "root", { enumerable: true, get() { calls++; throw Error("private error"); } });
  assert.throws(() => snapshotWorkflowHeadlessBootstrapV1(value));
  assert.throws(() => snapshotWorkflowHeadlessBootstrapV1(new Proxy(descriptor(), { get() { calls++; throw Error(); } })));
  assert.equal(calls, 0);
});
test("all launch-bearing descriptor bytes change the sealed digest", () => {
  const value = descriptor(), input = launch(value);
  for (const mutate of [x => x.root = "/OTHER/root", x => x.node.path = "/OTHER/node",
    x => x.node.sha256 = "c".repeat(64), x => x.node.bytes++, x => x.node.mode = 0o555,
    x => x.files[0].bytes++, x => x.files[0].sha256 = "c".repeat(64), x => x.files[0].mode = 0o444]) {
    const changed = descriptor(); mutate(changed);
    assert.throws(() => workflowHeadlessBootstrapLaunchOptions({ ...input, bootstrap: changed }));
  }
});
test("explicit route rejects unsupported API, implicit profile and fallback", () => {
  for (const patch of [{ api: {} }, { api: { supportsHeadlessBootstrapV1: () => false } },
    { api: { supportsHeadlessBootstrapV1: () => 1 } }, { model: undefined }, { thinking: undefined },
    { thinking: "auto" }, { tools: undefined }, { tools: ["subagent"] }, { tools: ["read", "read"] },
    { noExtensions: undefined }, { skillDiscovery: "enabled" }, { expectedSha256: undefined }])
    assert.throws(() => workflowHeadlessBootstrapLaunchOptions({ ...launch(descriptor()), ...patch }));
});
test("invalid profile refuses before capability callback; callback failure is redacted", () => {
  let calls = 0;
  assert.throws(() => workflowHeadlessBootstrapLaunchOptions({ ...launch(descriptor()), thinking: "auto",
    api: { supportsHeadlessBootstrapV1() { calls++; return true; } } }));
  assert.equal(calls, 0);
  assert.throws(() => workflowHeadlessBootstrapLaunchOptions({ ...launch(descriptor()),
    api: { supportsHeadlessBootstrapV1() { throw Error("private error"); } } }),
    error => error.message === "Workflow headless bootstrap is unavailable or changed" && error.cause === undefined);
});
