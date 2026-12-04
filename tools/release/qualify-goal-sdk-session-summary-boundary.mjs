#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// Actual AgentSession entry points, not lower-level summary helpers or a Goal.
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createMemoryHeadlessRuntime } from "./goal-sdk-memory-runtime.mjs";
import { composeInitialSdkNativeAuth } from "./goal-initial-sdk-native-composition.mjs";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";
const REPORT = requireInitialSdkFixture("reportRoot");
const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a/auth-file-component-fparxdp8";
const PACKAGES = { baseline: "parallel-bk/parent-sdk-qualified/build-a/package", candidate: "parallel-bm/sdk-summary-boundary/build-a/package" };
export function summaryBoundaryArguments(args) {
  assert.ok(args.length === 4 && args[0] === "--sdk" && Object.hasOwn(PACKAGES, args[1]) && args[2] === "--case" && ["compact", "tree"].includes(args[3]));
  return { sdk: args[1], kind: args[3] };
}
export async function qualifySessionSummaryBoundary(args) {
  const { sdk: version, kind } = summaryBoundaryArguments(args), sdkRoot = join(REPORT, PACKAGES[version]);
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  const parent = await lstat(ROOT); assert.ok(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid() && (parent.mode & 0o7777) === 0o700);
  const root = await mkdtemp(join(ROOT, "session-summary-"));
  for (const name of ["home", "tmp", "workspace", "agent", "discovery"]) await mkdir(join(root, name), { mode: 0o700 });
  Object.assign(process.env, { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: join(root, "agent"), JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
  const record = { schema: "sdk-session-summary-auth-boundary-v1", scope: "NONSECRET_COMPONENT_NOT_ORIGINAL_GOAL_OR_AUTHORITY", node: process.version,
    version, kind, root, sdkRoot, status: "failed", ordinaryAuthLookups: 0, ownedAuthRequests: 0, nativeStreamCalls: 0, fetchCalls: 0, disposed: false };
  let runtime, composition, originalAuth;
  try {
    const { guardCounts } = await import(pathToFileURL(join(REPORT, "parallel-bh/sdk-owned-auth-operation/test/guard.mjs")).href);
    globalThis.fetch = () => { record.fetchCalls++; throw Error("No transport in summary refusal fixture"); };
    const sdk = await import(pathToFileURL(join(sdkRoot, "dist/index.js")).href), ai = await import(pathToFileURL(join(sdkRoot, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
    const loaded = await sdk.discoverAndLoadExtensions([], join(root, "discovery"), join(root, "agent"), sdk.createEventBus());
    const argv = ["--print", "--mode", "json", "--no-context-files", "--no-skills", "--no-extensions", "--exclude-tools", "subagent", "--no-session",
      "--system-prompt", "NONSECRET SDK session summary boundary fixture.", "--model", "openai/gpt-4o", "--thinking", "off", "--no-tools", "No prompt is run."];
    const prepared = await createMemoryHeadlessRuntime({ sdk, ai, args: argv, loaded, cwd: join(root, "workspace"), agentDir: join(root, "agent") }); runtime = prepared.runtime;
    const modelRuntime = runtime.services.modelRuntime, agent = runtime.session.agent, nativeStream = agent.streamFunction;
    originalAuth = modelRuntime.getAuth;
    modelRuntime.getAuth = function(...values) { record.ordinaryAuthLookups++; return Reflect.apply(originalAuth, modelRuntime, values); };
    agent.streamFunction = function(...values) { record.nativeStreamCalls++; return Reflect.apply(nativeStream, agent, values); };
    composition = composeInitialSdkNativeAuth({ agent, declaredModel: "openai/gpt-4o", createAssistantMessageEventStream: ai.createAssistantMessageEventStream,
      reserveAuth() { record.ownedAuthRequests++; throw Error("Summary must refuse before auth"); } });
    const manager = runtime.session.sessionManager;
    let target;
    for (let i = 0; i < 24; i++) {
      const id = manager.appendMessage({ role: "user", content: "NONSECRET history fixture " + i + ": " + "bounded-history ".repeat(900), timestamp: Date.now() });
      target ??= id;
    }
    record.seededEntries = 24;
    // Both calls run the genuine AgentSession preauth branch cited in F1.
    if (kind === "compact") await assert.rejects(runtime.session.compact(), error => error.message === "Summarization failed: Goal initial SDK request refused");
    else await assert.rejects(runtime.session.navigateTree(target, { summarize: true }), error => error.message === "Branch summarization failed: Goal initial SDK request refused");
    assert.equal(record.ownedAuthRequests, 0); assert.equal(record.nativeStreamCalls, 0); assert.equal(record.fetchCalls, 0);
    record.summaryRefused = true;
    modelRuntime.getAuth = originalAuth; originalAuth = undefined;
    prepared.assertCurrentProfile(); composition.assertCurrent();
    record.guards = guardCounts(); assert.equal(record.guards.network, 0); assert.equal(record.guards.commands, 0);
    // The old package's safety failure stays a failed receipt, not an expected
    // PASS. A caller cannot select an arbitrary SDK or weaken the zero bound.
    assert.equal(record.ordinaryAuthLookups, 0, "Ordinary auth lookup occurred before summary refusal");
    record.status = "passed";
  } catch (error) { record.error = { name: error instanceof Error ? error.name : "Unknown" }; }
  finally {
    if (runtime && originalAuth) runtime.services.modelRuntime.getAuth = originalAuth;
    composition?.retire(); if (runtime) { await runtime.dispose(); record.disposed = true; }
  }
  await writeFile(join(root, "observation.json"), JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 }); return record;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await qualifySessionSummaryBoundary(process.argv.slice(2));
  console.log("QUALIFIER_RESULT:" + JSON.stringify({ status: result.status, observation: join(result.root, "observation.json"), scope: result.scope }));
  process.exitCode = result.status === "passed" ? 0 : 1;
}
