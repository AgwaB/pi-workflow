#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// Actual plain package APIs; no test-loader, provider prompt or original Goal.
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, realpath, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { setImmediate as immediate, setTimeout as delay } from "node:timers/promises";
import { createMemoryHeadlessRuntime } from "./goal-sdk-memory-runtime.mjs";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";

const REPORT = requireInitialSdkFixture("reportRoot");
const SDK = join(REPORT, "parallel-bm/sdk-summary-boundary/build-a/package");
const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a/auth-file-component-fparxdp8";
const KEY = "NONSECRET_PLAIN_PACKAGE_AUTH_ONLY";
export function parsePlainAuthCase(args) {
  assert.ok(args.length === 2 && args[0] === "--case" &&
    ["memory", "file", "cancel", "shared", "never-memory", "session", "extension", "readonly-reload", "nonextensible-read-state"].includes(args[1]), "Exact technical case only");
  return args[1];
}
function latch() { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; }
async function until(predicate) {
  const deadline = performance.now() + 5000;
  while (!predicate()) { assert.ok(performance.now() < deadline, "Expected native SDK file-job observation"); await delay(3); }
}
async function missing(path) { await assert.rejects(lstat(path), { code: "ENOENT" }); }
export async function qualifyPlainAuth(args) {
  const testCase = parsePlainAuthCase(args);
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  const info = await lstat(ROOT);
  assert.ok(info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid() && (info.mode & 0o7777) === 0o700);
  assert.equal(await realpath(ROOT), ROOT);
  const root = await mkdtemp(join(ROOT, `plain-${testCase}-`));
  for (const name of ["home", "agent", "tmp", "workspace"]) await mkdir(join(root, name), { mode: 0o700 });
  Object.assign(process.env, { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: join(root, "agent"),
    JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
  const record = { schema: "goal-sdk-plain-auth-qualification-v1", scope: "LOCAL_PLAIN_PACKAGE_NOT_ORIGINAL_GOAL_OR_PAID",
    testCase, node: process.version, root, sdkRoot: SDK, status: "failed", phase: "guards",
    loaderHooks: 0, modelRequests: 0, promptSubmitted: false, operations: 0 };
  const controls = [], operations = [];
  let holder, held, releaseHolder, holderControl, modelRuntime, child, restoreProbe;
  const publicationCase = ["readonly-reload", "nonextensible-read-state"].includes(testCase);
  let nativeDispatches = 0;
  try {
    const { guardCounts } = await import(pathToFileURL(join(REPORT, "parallel-bh/sdk-owned-auth-operation/test/guard.mjs")).href);
    if (publicationCase) {
      // Count actual SDK dependency dispatches before its module captures lock.
      // No loader/source substitution and no replacement lock algorithm.
      const lockfile = createRequire(join(SDK, "package.json"))("proper-lockfile"), original = lockfile.lock;
      lockfile.lock = function (...args) { nativeDispatches++; return Reflect.apply(original, this, args); };
      restoreProbe = () => { lockfile.lock = original; }; record.dependencyDispatchProbe = true;
    }
    const sdk = await import(pathToFileURL(join(SDK, "dist/index.js")).href);
    const storage = await import(pathToFileURL(join(SDK, "dist/core/auth-storage.js")).href);
    const direct = await import(pathToFileURL(join(SDK, "dist/core/model-runtime.js")).href);
    const ai = await import(pathToFileURL(join(SDK, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
    assert.strictEqual(sdk.ModelRuntime, direct.ModelRuntime);
    record.publicClassIdentity = true;
    const fileCase = publicationCase || ["file", "cancel", "shared"].includes(testCase);
    let file;
    if (fileCase) {
      file = join(root, "fixture-auth.json");
      await writeFile(file, JSON.stringify({ openai: { type: "api_key", key: KEY } }), { flag: "wx", mode: 0o600 });
    }
    const store = fileCase ? storage.AuthStorage.create(file) : storage.AuthStorage.inMemory({ openai: { type: "api_key", key: KEY } });
    modelRuntime = await sdk.ModelRuntime.create({ credentials: store, modelsStore: new ai.InMemoryModelsStore(), modelsPath: null,
      refreshOnCreate: false, allowModelNetwork: false });
    const registry = new sdk.ModelRegistry(modelRuntime), model = modelRuntime.getModel("openai", "gpt-4o");
    assert.ok(model && model.api === "openai-responses");
    if (fileCase) { const s = await lstat(file); await utimes(file, s.atime, new Date(s.mtimeMs + 2000)); }
    if (testCase === "never-memory") store.storage.asyncChain = new Promise(() => {});
    record.phase = "actual-sdk-operation";
    const start = () => {
      const source = registry.captureRequestAuthProvenance(model), controller = new AbortController(); controls.push(controller);
      const operation = registry.startRequestAuthOperation(model, source,
        { signal: controller.signal, credentialEffects: "no-refresh-no-command", timeoutMs: 5000 });
      operations.push(operation); record.operations++;
      assert.ok(Object.isFrozen(operation));
      const view = registry.getRequestAuthOperationView(operation);
      assert.ok(Object.isFrozen(view) && view.schema === "sdk-owned-request-auth-operation/v1");
      assert.equal(JSON.stringify(view).includes(KEY), false);
      assert.throws(() => registry.getRequestAuthOperationView({ ...operation }), /provenance/);
      return { operation, controller };
    };
    const checkSuccess = response => assert.ok(response.ok === true && response.resolution.auth.apiKey === KEY, "Expected NONSECRET SDK auth match");
    const checkRefusal = response => assert.ok(response.ok === false && response.error === "Request auth provenance unavailable");
    if (testCase === "cancel" || testCase === "shared") {
      held = latch(); releaseHolder = latch(); holderControl = new AbortController();
      holder = new storage.FileAuthStorageBackend(file).withLockAsync(async () => {
        held.release(); await releaseHolder.promise; return { result: undefined };
      }, { signal: holderControl.signal });
      void holder.catch(() => undefined); await held.promise;
      const a = start(), b = testCase === "shared" ? start() : undefined;
      await until(() => store.readState.reload?.readers === (b ? 2 : 1));
      record.actualFileJobObserved = true;
      a.controller.abort(); checkRefusal(await a.operation.response);
      if (b) {
        await until(() => store.readState.reload?.readers === 1);
        let settled = false; void a.operation.settled.then(() => { settled = true; });
        await immediate(); assert.equal(settled, false);
        record.sharedResourceStillPending = true;
      } else {
        await a.operation.settled;
        assert.equal(store.readState.reload, undefined);
        assert.ok((await lstat(file + ".lock")).isDirectory());
        record.externalHolderNotAdopted = true;
      }
      releaseHolder.release(); await holder;
      if (b) checkSuccess(await b.operation.response);
      for (const operation of operations) assert.equal(await operation.settled, undefined);
      await missing(file + ".lock"); record.actualOwnedResourceTerminal = true;
    } else {
      if (publicationCase) {
        if (testCase === "readonly-reload") Object.defineProperty(store.readState, "reload", { value: undefined, writable: false, enumerable: true, configurable: false });
        else { assert.equal(Object.hasOwn(store.readState, "reload"), false); Object.preventExtensions(store.readState); }
      }
      const a = start();
      if (testCase === "never-memory") a.controller.abort();
      const response = await a.operation.response;
      if (publicationCase) { checkRefusal(response); assert.equal(nativeDispatches, 0); record.refusedBeforeNativeDispatch = true; }
      else if (testCase === "never-memory") { checkRefusal(response); record.arbitraryMemoryQueueNotJoined = true; }
      else { checkSuccess(response); record.authMatched = true; }
      assert.equal(await a.operation.settled, undefined);
      if (file) { await missing(file + ".lock"); record.actualOwnedResourceTerminal = true; }
      if (testCase === "session" || testCase === "extension") {
        const extensions = [];
        if (testCase === "extension") {
          const observer = join(root, "sdk-context-observer.mjs"), output = join(root, "extension-observation.json");
          const source = `import { writeFileSync } from "node:fs";\nimport { ModelRuntime, ModelRegistry, VERSION, getPackageDir } from "@earendil-works/pi-coding-agent";\nexport default pi => { const observation = { starts: 0, shutdowns: 0 };\nconst save = () => writeFileSync(${JSON.stringify(output)}, JSON.stringify(observation), { mode: 0o600 });\npi.on("session_start", (_event, ctx) => { observation.starts++; observation.version = VERSION; observation.sdkRoot = getPackageDir(); observation.registryClass = ctx.modelRegistry instanceof ModelRegistry; observation.runtimeClass = ctx.modelRegistry.runtime instanceof ModelRuntime; observation.operationMethod = typeof ctx.modelRegistry.startRequestAuthOperation; observation.operationViewMethod = typeof ctx.modelRegistry.getRequestAuthOperationView; save(); });\npi.on("session_shutdown", () => { observation.shutdowns++; save(); }); };\n`;
          await writeFile(observer, source, { flag: "wx", mode: 0o600 });
          extensions.push(resolve(fileURLToPath(new URL("../../src/extension.ts", import.meta.url))), observer);
        }
        const loaded = await sdk.discoverAndLoadExtensions(extensions, join(root, "workspace"), join(root, "agent"));
        assert.deepEqual(loaded.errors, []);
        const tools = loaded.extensions.flatMap(extension => [...extension.tools.keys()]);
        assert.equal(new Set(tools).size, tools.length);
        child = await createMemoryHeadlessRuntime({ sdk, ai, cwd: join(root, "workspace"), agentDir: join(root, "agent"), loaded,
          args: ["--print", "--mode", "json", "--no-session", "--no-context-files", ...(tools.length ? ["--tools", tools.join(",")] : ["--no-tools"]), "--no-skills", "--no-extensions",
            ...extensions.flatMap(path => ["--extension", path]), "--exclude-tools", "subagent", "--system-prompt", "No prompt in this qualification.", "--model", "openai/gpt-4o", "--thinking", "off", "UNSENT_SOURCE_QUALIFICATION"] });
        await child.runtime.session.bindExtensions({}); child.assertCurrentProfile();
        assert.ok(child.runtime.session.modelRuntime instanceof sdk.ModelRuntime);
        record.explicitExtensionTools = tools;
        await child.runtime.dispose(); child = undefined; record.sameFactorySessionBoundDisposed = true;
        if (testCase === "extension") {
          const observation = JSON.parse(await readFile(join(root, "extension-observation.json"), "utf8"));
          assert.equal(observation.starts, 1); assert.equal(observation.shutdowns, 1);
          assert.equal(observation.registryClass, true); assert.equal(observation.runtimeClass, true);
          assert.equal(observation.sdkRoot, SDK); assert.equal(observation.version, "1.5.2");
          assert.equal(observation.operationMethod, "function"); assert.equal(observation.operationViewMethod, "function");
          assert.ok(tools.includes("workflow_goal_draft") && tools.includes("workflow_goal_control"));
          record.actualWorkflowExtension = observation;
        }
      }
    }
    await modelRuntime.settleCredentialWrites();
    assert.deepEqual(guardCounts(), { network: 0, commands: 0 }); record.guards = guardCounts();
    record.privateFilesBeforeObservation = {};
    for (const name of ["home", "agent", "tmp", "workspace"]) {
      record.privateFilesBeforeObservation[name] = await readdir(join(root, name));
      assert.deepEqual(record.privateFilesBeforeObservation[name], []);
    }
    record.phase = "finished"; record.status = "passed";
  } catch (error) {
    record.error = { name: error instanceof Error ? error.name : "Unknown", code: typeof error?.code === "string" ? error.code : null };
  } finally {
    for (const control of controls) control.abort();
    for (const operation of operations) operation.stop();
    holderControl?.abort(); releaseHolder?.release();
    if (holder) { try { await holder; } catch { record.holderCleanupFailed = true; } }
    // Only SDK-origin fixed resources and the explicit holder WE opened.
    for (const operation of operations) await operation.settled;
    restoreProbe?.();
    await child?.runtime.dispose();
    record.cleanupReturned = true;
  }
  await writeFile(join(root, "observation.json"), JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return record;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const observation = await qualifyPlainAuth(process.argv.slice(2));
  console.log(JSON.stringify({ status: observation.status, observation: join(observation.root, "observation.json"), scope: observation.scope }));
  process.exitCode = observation.status === "passed" ? 0 : 1;
}
