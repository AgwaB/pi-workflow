#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// Technical no-prompt qualification of the ACTUAL reusable memory factory.
// The explicit builtin/off profile below is not a scientific default or Goal admission.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";
import { assertMemorySdkParsedArguments } from "./goal-sdk-memory-arguments.mjs";
import { createMemoryHeadlessRuntime } from "./goal-sdk-memory-runtime.mjs";

const SDK = requireInitialSdkFixture("piCodingAgent");
const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a";
const CASES = new Set(["normal", "session-id", "unsupported-effort"]);
export function memoryFactoryProbeArguments(args) {
  assert.ok(args.length === 0 || (args.length === 2 && args[0] === "--case" && CASES.has(args[1])), "Only explicit no-prompt technical cases");
  const testCase = args[1] ?? "normal";
  const invocation = ["--print", "--mode", "json", "--no-context-files", "--no-skills", "--no-extensions", "--exclude-tools", "subagent",
    ...(testCase === "session-id" ? ["--session-id", "memory-factory-technical-id"] : ["--no-session"]),
    "--system-prompt", "TECHNICAL FACTORY QUALIFICATION ONLY. No prompt or model request.",
    "--model", "openai/gpt-4o", "--thinking", testCase === "unsupported-effort" ? "max" : "off", "--no-tools",
    "This parser input is never submitted as a model prompt."];
  return { testCase, invocation };
}
async function filesUnder(root, relative = "") {
  const files = [];
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await filesUnder(root, path));
    else { assert.ok(entry.isFile() && !entry.isSymbolicLink(), "Unexpected special file or link in owned probe root"); files.push(path); }
  }
  return files.sort();
}
export async function qualifyMemoryFactory(args) {
  const { testCase, invocation } = memoryFactoryProbeArguments(args);
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  const root = await mkdtemp(join(ROOT, "factory-"));
  const cwd = join(root, "workspace"), agentDir = join(root, "agent"), discovery = join(root, "discovery");
  for (const path of [cwd, agentDir, discovery, join(root, "home"), join(root, "tmp")]) await mkdir(path, { mode: 0o700 });
  Object.assign(process.env, { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: agentDir,
    JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
  const record = { schema: "goal-sdk-memory-factory-observation-v1", scope: "NO_PROMPT_COMPONENT_NOT_GOAL_OR_SCIENCE",
    root, testCase, node: process.version, status: "failed", fetchAttempts: 0, starts: 0, promptSubmitted: false,
    factoryReturned: false, disposeReturned: false, originalGoal: "not-established", paidAuthority: false };
  globalThis.fetch = async () => { record.fetchAttempts++; throw new Error("Network forbidden in no-prompt factory qualification"); };
  let runtime, disposing;
  const dispose = () => disposing ??= (async () => { await runtime.dispose(); record.disposeReturned = true; })();
  try {
    const sdk = await import(pathToFileURL(join(SDK, "dist/index.js")).href);
    const ai = await import(pathToFileURL(join(SDK, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
    const loaded = await sdk.discoverAndLoadExtensions([], discovery, agentDir, sdk.createEventBus());
    assert.deepEqual(loaded.errors, []); assert.deepEqual(loaded.extensions, []);
    // This is the SAME reusable factory, not a second equivalent implementation.
    if (testCase === "unsupported-effort") {
      await assert.rejects(createMemoryHeadlessRuntime({ sdk, ai, args: invocation, loaded, cwd, agentDir }),
        /Declared effort is not supported; no clamping or replacement is allowed/);
      record.expectedRejection = "unsupported declared effort; no runtime or prompt issued";
    } else {
      const prepared = await createMemoryHeadlessRuntime({ sdk, ai, args: invocation, loaded, cwd, agentDir });
      runtime = prepared.runtime; record.factoryReturned = true;
      assertMemorySdkParsedArguments(prepared.invocation, sdk.parseArgs(invocation));
      prepared.assertCurrentProfile();
      record.profile = { model: prepared.invocation.model, thinking: prepared.invocation.thinking, tools: [...prepared.invocation.tools],
        sessionId: runtime.session.sessionManager.getSessionId(), sessionFile: runtime.session.sessionManager.getSessionFile() ?? null };
      record.requestProjectionInstalled = typeof runtime.session.agent.prepareRequest === "function";
      record.getApiKeyConfigured = runtime.session.agent.getApiKey !== undefined;
      runtime.session.subscribe(event => { if (event.type === "agent_start") record.starts++; });
      const originalDispose = runtime.dispose.bind(runtime);
      runtime.dispose = () => disposing ??= (async () => { await originalDispose(); record.disposeReturned = true; })();
      assert.equal(await sdk.runPrintMode(runtime, { mode: "json", messages: [] }), 0);
      prepared.assertCurrentProfile(); assert.equal(record.disposeReturned, true);
    }
    assert.equal(record.fetchAttempts, 0); assert.equal(record.starts, 0);
    record.filesBeforeObservation = await filesUnder(root); assert.deepEqual(record.filesBeforeObservation, []);
    record.status = "passed";
  } catch (error) {
    record.error = error instanceof Error ? error.message : "No-prompt factory qualification failed";
    if (runtime && !record.disposeReturned) {
      try { await dispose(); }
      catch { record.cleanupError = "Actual runtime cleanup failed"; }
    }
  }
  await writeFile(join(root, "observation.json"), `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return record;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const record = await qualifyMemoryFactory(process.argv.slice(2));
  console.log(JSON.stringify({ status: record.status, observation: join(record.root, "observation.json"), scope: record.scope }));
  process.exitCode = record.status === "passed" ? 0 : 1;
}
