#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// Actual NONSECRET SDK FileJob/shared lock + owned transport-cleanup mechanics.
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, realpath, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { setImmediate as immediate, setTimeout as delay } from "node:timers/promises";
import { observeInitialSdkOwnedAuth, joinInitialSdkOwnedCleanup } from "../../.tmp/unit/goal-initial-sdk-auth-operation.js";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";
const REPORT = requireInitialSdkFixture("reportRoot");
const SDK = join(REPORT, "parallel-bm/sdk-summary-boundary/build-a/package");
const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a/auth-file-component-fparxdp8";
const KEY = "sk-NONSECRET_CLEANUP_ONLY";
export function cleanupArguments(args) {
  assert.ok(args.length === 2 && args[0] === "--mode" && ["baseline", "candidate"].includes(args[1])); return args[1];
}
function latch() { let release; const promise = new Promise(resolve => release = resolve); return { promise, release }; }
async function until(predicate) { const deadline = performance.now() + 5000; while (!predicate()) { assert.ok(performance.now() < deadline); await delay(3); } }
export async function qualifyAuthCleanup(args) {
  const mode = cleanupArguments(args);
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  const parent = await lstat(ROOT); assert.ok(parent.isDirectory() && !parent.isSymbolicLink() && parent.uid === process.getuid() && (parent.mode & 0o7777) === 0o700); assert.equal(await realpath(ROOT), ROOT);
  const root = await mkdtemp(join(ROOT, "auth-cleanup-"));
  for (const name of ["home", "tmp", "agent"]) await mkdir(join(root, name), { mode: 0o700 });
  Object.assign(process.env, { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: join(root, "agent"), JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
  const record = { schema: "sdk-owned-cleanup-failure-v1", scope: "FILEJOB_CLEANUP_MECHANICS_NOT_ORIGINAL_GOAL_AUTHORITY", node: process.version,
    mode, root, sdkRoot: SDK, status: "failed", operations: 0, rawAuthOrDriverJoinedByCleanup: false };
  const controls = [], operations = [], resources = new Set();
  const held = latch(), releaseHolder = latch(); let holder, holderControl, runtime, drainResult;
  try {
    const { guardCounts } = await import(pathToFileURL(join(REPORT, "parallel-bh/sdk-owned-auth-operation/test/guard.mjs")).href);
    const sdk = await import(pathToFileURL(join(SDK, "dist/index.js")).href), ai = await import(pathToFileURL(join(SDK, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
    const storage = await import(pathToFileURL(join(SDK, "dist/core/auth-storage.js")).href);
    const file = join(root, "fixture-auth.json"); await writeFile(file, JSON.stringify({ openai: { type: "api_key", key: KEY } }), { flag: "wx", mode: 0o600 });
    const store = storage.AuthStorage.create(file);
    runtime = await sdk.ModelRuntime.create({ credentials: store, modelsStore: new ai.InMemoryModelsStore(), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
    const model = runtime.getModel("openai", "gpt-4o"), stamp = await lstat(file); await utimes(file, stamp.atime, new Date(stamp.mtimeMs + 2000));
    holderControl = new AbortController();
    holder = new storage.FileAuthStorageBackend(file).withLockAsync(async () => { held.release(); await releaseHolder.promise; return { result: undefined }; }, { signal: holderControl.signal });
    void holder.catch(() => undefined); await held.promise;
    const start = () => {
      const proof = runtime.captureRequestAuthProvenance(model), controller = new AbortController(); controls.push(controller);
      const operation = runtime.startRequestAuthOperation(model, proof, { signal: controller.signal, credentialEffects: "no-refresh-no-command", timeoutMs: 5000 });
      operations.push(operation); record.operations++; return { proof, controller, operation };
    };
    const a = start(), b = start();
    await until(() => store.readState.reload?.readers === 2); record.actualFileJobObserved = true;
    const source = runtime.getRequestAuthProvenanceView(a.proof);
    const owned = observeInitialSdkOwnedAuth({ operation: a.operation, readView: () => runtime.getRequestAuthOperationView(a.operation),
      provider: "openai", model: "gpt-4o", epoch: source.epoch, signal: a.controller.signal, timeoutMs: 5000,
      check() { a.controller.signal.throwIfAborted(); runtime.getRequestAuthProvenanceView(a.proof); }, register(resource) { resources.add(resource); } });
    a.controller.abort(); assert.equal((await owned.response).ok, false); await until(() => store.readState.reload?.readers === 1);
    let terminal = false; void owned.settled.then(() => terminal = true); await immediate(); assert.equal(terminal, false);
    record.actualFixedTerminalPending = true;
    const transportError = new Error("NONSECRET_TRANSPORT_DRAIN_FAILURE"); let finished = false;
    // Replay ONLY the previous two cleanup lines for the baseline control; this
    // is not an original Goal/channel bypass or an authority constructor.
    const previousOrder = async transport => { await transport; await Promise.all([...resources].map(value => value.settled)); };
    const cleanup = mode === "candidate" ? joinInitialSdkOwnedCleanup(Promise.reject(transportError), resources) : previousOrder(Promise.reject(transportError));
    drainResult = cleanup.then(() => { finished = true; return { resolved: true }; }, error => { finished = true; return { error }; });
    await immediate(); record.completedBeforeNativeTerminal = finished; assert.equal(terminal, false);
    releaseHolder.release(); await holder;
    const response = await b.operation.response; assert.ok(response.ok && response.resolution.auth.apiKey === KEY);
    await a.operation.settled; await b.operation.settled; assert.equal(terminal, true);
    await assert.rejects(lstat(file + ".lock"), { code: "ENOENT" }); record.actualNativeTerminalAndUnlock = true;
    const outcome = await drainResult; assert.equal(outcome.error, transportError); record.originalTransportFailureRetained = true;
    await runtime.settleCredentialWrites(); record.guards = guardCounts(); assert.deepEqual(record.guards, { network: 0, commands: 0 });
    // Old-order early rejection remains a genuine failed safety receipt.
    assert.equal(record.completedBeforeNativeTerminal, false, "Cleanup rejected before the SDK FileJob terminal"); record.status = "passed";
  } catch (error) { record.error = { name: error instanceof Error ? error.name : "Unknown" }; }
  finally {
    for (const control of controls) control.abort(); for (const operation of operations) operation.stop();
    holderControl?.abort(); releaseHolder.release(); if (holder) try { await holder; } catch { record.holderCleanupFailed = true; }
    for (const operation of operations) await operation.settled; await drainResult; record.cleanupReturned = true;
  }
  await writeFile(join(root, "observation.json"), JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 }); return record;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await qualifyAuthCleanup(process.argv.slice(2));
  console.log("QUALIFIER_RESULT:" + JSON.stringify({ status: result.status, observation: join(result.root, "observation.json"), scope: result.scope }));
  process.exitCode = result.status === "passed" ? 0 : 1;
}
