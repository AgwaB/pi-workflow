#!/usr/bin/env node
// LOCAL OFFLINE COMPONENT. The only lock exception is the exact owner-approved root below.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";

const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a";
if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
assertMemoryStartupEnvironment(process.env);
const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 2 && args[0] === "--case" && ["ready-source-drift", "ready-revoke", "reusable-factory-actor"].includes(args[1])),
  "Only explicit offline component cases; no arbitrary launch override");
const testCase = args[1] ?? "normal";
const readySourceDrift = testCase === "ready-source-drift", readyRevoke = testCase === "ready-revoke";
const reusableFactory = testCase === "reusable-factory-actor";
const rootStat = await lstat(ROOT);
assert.ok(rootStat.isDirectory() && !rootStat.isSymbolicLink() && (rootStat.mode & 0o7777) === 0o700 && rootStat.uid === process.getuid());
assert.equal(await realpath(ROOT), ROOT);
const owned = await mkdtemp(join(ROOT, "check-"));
const home = join(owned, "host-home"), workspace = join(owned, "workspace"), bootstrapRoot = join(owned, "bootstrap");
for (const path of [home, workspace, bootstrapRoot, join(owned, "tmp")]) await mkdir(path, { mode: 0o700 });
Object.assign(process.env, { HOME: home, TMPDIR: join(owned, "tmp"), PI_CODING_AGENT_DIR: join(home, ".pi/agent"),
  JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
globalThis.fetch = async () => { throw new Error("Network is forbidden in generic engine/SDK qualification"); };
const repo = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const packageRoot = join(repo, "tools/release/goal-sdk-memory-engine-candidate");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const record = { schema: "goal-memory-engine-component-observation-v1", scope: "REAL_ENGINE_SDK_SYNTHETIC_COMPONENT_NOT_ORIGINAL_GOAL_OR_PAID",
  approvedLockRoot: ROOT, owned, node: process.version, case: testCase, status: "failed", phase: "copy-source", sourceFiles: [], SDKFactory: "stock-public-memory-only",
  independentReview: "UNKNOWN_PROVIDER_USAGE_LIMIT_BE", originalGoal: "not-established", paidAuthority: false, networkAllowed: false };
let api, descriptor, ready, resolution, launched;
try {
  const files = [];
  const names = ["goal-sdk-memory-fixture-child.mjs", "qualify-goal-sdk-memory-extension.mjs", "qualify-goal-sdk-memory-startup.mjs", "goal-sdk-memory-arguments.mjs",
    ...(reusableFactory ? ["goal-sdk-memory-factory-child.mjs", "goal-sdk-memory-runtime.mjs"] : [])];
  for (const name of names.sort()) {
    const source = join(repo, "tools/release", name), before = await lstat(source), bytes = await readFile(source);
    assert.ok(before.isFile() && !before.isSymbolicLink());
    await writeFile(join(bootstrapRoot, name), bytes, { flag: "wx", mode: 0o644 });
    const after = await lstat(source); assert.equal(after.ino, before.ino); assert.equal(after.mtimeMs, before.mtimeMs);
    const item = { path: name, sha256: sha(bytes), bytes: bytes.byteLength, mode: 0o644 };
    files.push(item); record.sourceFiles.push({ ...item, source });
  }
  const extensions = [];
  if (reusableFactory) {
    // A declared technical payload transform, committed BEFORE READY. This is
    // not a production/scientific wire-cap repair or a provider replacement.
    const name = "memory-factory-observer.ts";
    const bytes = Buffer.from(`export default function (pi) {
 pi.on("before_provider_request", (event, ctx) => {
  if (!event.payload || event.payload.model !== "gpt-4o" || event.payload.max_tokens !== undefined || event.payload.max_completion_tokens !== undefined) throw new Error("Fixed factory fixture payload required");
  pi.events.emit("memory-factory-fixture-event", { kind: "before_provider_request", mode: ctx.mode, hasUI: ctx.hasUI });
  return { ...event.payload, max_output_tokens: 64 };
 });
 for (const kind of ["after_provider_response", "provider_stream_event"]) pi.on(kind, (_event, ctx) => {
  pi.events.emit("memory-factory-fixture-event", { kind, mode: ctx.mode, hasUI: ctx.hasUI });
 });
}\n`);
    await writeFile(join(bootstrapRoot, name), bytes, { flag: "wx", mode: 0o644 });
    files.push({ path: name, sha256: sha(bytes), bytes: bytes.length, mode: 0o644 });
    extensions.push(join(bootstrapRoot, name)); files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    record.SDKFactory = "actual-createMemoryHeadlessRuntime-pristine-builtin-nonsecret-memory-credential";
    record.independentReview = "NEW_CASE_PARENT_SOURCE_ONLY_BF_PRIOR_BYTES_RETAINED";
  }
  const nodePath = await realpath(process.execPath), nodeBytes = await readFile(nodePath), nodeStat = await lstat(nodePath);
  const bootstrap = { schema: "pi-subagent-headless-bootstrap-v1", sessionMode: "memory-only",
    node: { path: nodePath, sha256: sha(nodeBytes), bytes: nodeBytes.byteLength, mode: nodeStat.mode & 0o7777 },
    root: bootstrapRoot, entry: reusableFactory ? "goal-sdk-memory-factory-child.mjs" : "goal-sdk-memory-fixture-child.mjs", files };
  record.bootstrap = bootstrap;
  record.phase = "load-candidate-api";
  // Actual candidate code entry; no test setter, private piCommand, PATH shim or fabricated backend handle.
  api = await import(pathToFileURL(join(packageRoot, "api.mjs")).href);
  assert.equal(api.supportsHeadlessBootstrapV1(), true);
  const componentSessionId = randomUUID(); record.componentSessionId = componentSessionId;
  const subject = { schema: "generic-offline-engine-sdk-fixture-v1", bootstrap,
    model: reusableFactory ? "openai/gpt-4o" : "memory-sdk-fixture/fixture-echo", thinking: "off", tools: [], sessionId: componentSessionId };
  descriptor = await api.createDurableLaunchBarrierV2({ directory: join(owned, "barrier"),
    subjectSha256: api.durableLaunchBarrierDigest(subject), timeoutMs: 60000, pollIntervalMs: 20 });
  record.phase = "actual-public-async-engine-launch";
  launched = await api.runSubagent({ backend: "headless", cwd: workspace, task: "Return SDK_FIXTURE_OK.",
    systemPrompt: "SYNTHETIC SDK ENGINE COMPONENT ONLY. No Goals, files or tools.", model: subject.model, thinking: subject.thinking,
    tools: [], skills: [], extensions, noExtensions: true, sessionId: componentSessionId,
    headlessBootstrap: bootstrap, durableLaunchBarrier: descriptor, async: true, onComplete: "return",
    timeoutMs: 60000, runsDir: ".pi/agent/runs" });
  assert.equal(launched.status, "running"); record.runId = launched.runId; record.attemptId = launched.attemptId;
  record.phase = "actual-ready-and-release";
  ready = await api.waitForDurableLaunchBarrierV2Ready(descriptor); record.ready = ready;
  assert.equal(ready.runId, launched.runId); assert.equal(ready.attemptId, launched.attemptId);
  if (readySourceDrift) {
    // Only this disposable copy changes AFTER actual READY; retain the committed
    // descriptor. Never edit the installed SDK, candidate source or an old run.
    const target = join(bootstrapRoot, bootstrap.entry);
    const bytes = await readFile(target);
    await writeFile(target, Buffer.concat([bytes, Buffer.from("\n// owned negative source-drift fixture\n")]));
    record.ownedSourceMutation = { path: target, beforeHash: sha(bytes), afterHash: sha(await readFile(target)) };
  }
  if (readyRevoke) {
    resolution = await api.revokeDurableLaunchBarrierV2(descriptor, { cancellationId: randomUUID(), reasonSha256: sha("Owned offline component READY revocation") });
    record.resolution = resolution; assert.equal(resolution.outcome, "revoked");
  } else {
    resolution = await api.resolveDurableLaunchBarrierV2Release(descriptor, ready,
      api.durableLaunchBarrierDigest({ schema: "generic-offline-fixture-release-v1", ready, subject }));
    record.resolution = resolution; assert.equal(resolution.outcome, "released");
    const ack = await api.waitForDurableLaunchBarrierV2Ack(descriptor, resolution.decision); record.ack = ack;
    await api.assertDurableLaunchBarrierV2ExecutionAuthorized(descriptor, ack);
  }
  record.phase = "actual-engine-settlement";
  const waited = await api.waitForSubagent({ cwd: workspace, runsDir: ".pi/agent/runs", runId: launched.runId,
    attemptId: launched.attemptId, timeoutMs: 90000, pollIntervalMs: 100 });
  record.waited = waited;
  assert.equal(waited.outcome, "terminal"); assert.equal(waited.snapshot.status, readyRevoke ? "cancelled" : readySourceDrift ? "failed" : "completed");
  const snapshot = await api.getSubagentLogs({ cwd: workspace, runsDir: ".pi/agent/runs", runId: launched.runId, attemptId: launched.attemptId });
  record.snapshot = snapshot;
  if (readySourceDrift || readyRevoke) {
    assert.equal(snapshot.failureKind, readyRevoke ? "user_cancelled" : "validation");
    assert.ok(!snapshot.eventTail.some(event => event.type === "attempt.process_started"));
    await assert.rejects(lstat(join(workspace, "sdk-memory-fixture-observation.json")), { code: "ENOENT" });
    record.expectedFailure = readyRevoke ? "Actual READY revocation cancelled the real worker before SDK child entry"
      : "Declared source drift refused after actual READY/release and before SDK child entry";
  } else {
    const child = JSON.parse(await readFile(join(workspace, "sdk-memory-fixture-observation.json"), "utf8")); record.child = child;
    assert.equal(child.status, "passed"); assert.equal(child.durableBindingObserved, true);
    assert.equal(child.fetchAttempts, 1); assert.equal(child.disposeReturned, true); assert.equal(child.node, process.version);
    if (reusableFactory) {
      assert.equal(snapshot.logText.output, "SDK_FIXTURE_OK");
      const result = JSON.parse(snapshot.logText.result);
      assert.equal(result.metadata.provider, "openai"); assert.equal(result.metadata.model, "gpt-4o");
      assert.equal(result.metadata.sessionId, componentSessionId);
    }
  }
  record.phase = "finished"; record.status = "passed";
} catch (error) {
  record.error = error instanceof Error ? error.message : "Generic component check failed";
  // Fixed owned cleanup only. Never signal a PID from a file or touch any original Goal.
  if (api && descriptor && !resolution) {
    try { record.revocation = await api.revokeDurableLaunchBarrierV2(descriptor, { cancellationId: randomUUID(), reasonSha256: sha("component failure") }); }
    catch { record.revocationUnknown = true; }
  }
  if (api && launched) {
    try { record.interruption = await api.interruptSubagent({ cwd: workspace, runsDir: ".pi/agent/runs", runId: launched.runId, attemptId: launched.attemptId, reason: "Owned offline component check failed" }); }
    catch { record.interruptionUnknown = true; }
    try { record.cleanupWait = await api.waitForSubagent({ cwd: workspace, runsDir: ".pi/agent/runs", runId: launched.runId, attemptId: launched.attemptId, timeoutMs: 15000, pollIntervalMs: 100 }); }
    catch { record.cleanupUnknown = true; }
  }
}
const observation = join(owned, "observation.json");
await writeFile(observation, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({ status: record.status, observation, scope: record.scope }));
process.exitCode = record.status === "passed" ? 0 : 1;
