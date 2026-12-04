#!/usr/bin/env node
import { requireInitialSdkFixture } from "./goal-initial-sdk-config.mjs";
// Owner-approved LOCAL NONSECRET FileAuth primitive qualification only.
// Never uses user auth/default paths, a model request, Goal/H1 or paid authority.
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, realpath, readdir, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setImmediate as immediate, setTimeout as delay } from "node:timers/promises";
import { assertMemoryStartupEnvironment } from "./qualify-goal-sdk-memory-startup.mjs";

const ROOT = "/private/tmp/goal-engine-memory-qualification-2ljy79_a/auth-file-component-fparxdp8";
const KEY = "NONSECRET_OWNED_FILE_COMPONENT_ONLY";
export function parseFileAuthCase(args) {
  assert.ok(args.length === 2 && args[0] === "--case" && ["stored", "lock-cancel", "shared-cancel", "source-fence"].includes(args[1]),
    "Only exact owned FileAuth primitive cases; no path/provider/credential override");
  return args[1];
}
function latch() { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; }
async function waitFor(predicate) {
  const end = Date.now() + 5_000;
  while (!predicate()) {
    assert.ok(Date.now() < end, "Expected actual SDK-owned pending read state");
    await delay(5);
  }
}
async function noLock(file) {
  await assert.rejects(lstat(`${file}.lock`), { code: "ENOENT" });
}
export async function qualifySdkFileAuth(args) {
  const testCase = parseFileAuthCase(args);
  if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
  assertMemoryStartupEnvironment(process.env);
  const candidate = requireInitialSdkFixture("fileAuthCandidate");
  const parent = await lstat(ROOT);
  assert.ok(parent.isDirectory() && !parent.isSymbolicLink() && (parent.mode & 0o7777) === 0o700 && parent.uid === process.getuid());
  assert.equal(await realpath(ROOT), ROOT);
  const root = await mkdtemp(join(ROOT, `${testCase}-`)), agentDir = join(root, "agent");
  for (const path of [agentDir, join(root, "home"), join(root, "tmp")]) await mkdir(path, { mode: 0o700 });
  Object.assign(process.env, { HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PI_CODING_AGENT_DIR: agentDir,
    JITI_FS_CACHE: "false", JITI_ESM_EVAL_TEMP_FILE: "false" });
  const record = { schema: "goal-sdk-owned-file-auth-observation-v1", scope: "LOCAL_TEST_OVERLAY_FILE_PRIMITIVE_NOT_ORIGINAL_GOAL_AUTHORITY",
    root, testCase, node: process.version, status: "failed", phase: "guards", fileConstructor: false, lookups: 0,
    onlyNonsecretFixture: true, userAuthAccessed: false, modelRequests: 0, originalGoal: "not-established", paidAuthority: false };
  let loader, runtime, store, holder, holderControl, held, releaseHolder, fileSettlement, sourceMutation;
  let mutationCalls = 0;
  const controllers = [];
  const observed = promise => promise.then(value => ({ value }), error => ({ error }));
  try {
    const { guardCounts } = await import(pathToFileURL(join(candidate, "test/guard.mjs")).href);
    const { installSdkCandidateLoader } = await import(pathToFileURL(join(candidate, "loader.mjs")).href);
    loader = installSdkCandidateLoader();
    const storage = await import(loader.authStorageURL);
    const { ModelRuntime } = await import(loader.runtimeURL);
    const { ModelRegistry } = await import(loader.registryURL);
    const { InMemoryModelsStore } = await import(pathToFileURL(join(loader.sdkRoot, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
    const file = join(root, "fixture-auth.json"), contents = JSON.stringify({ openai: { type: "api_key", key: KEY } });
    await writeFile(file, contents, { flag: "wx", mode: 0o600 });
    record.phase = "actual-file-constructor";
    store = storage.AuthStorage.create(file); record.fileConstructor = true;
    runtime = await ModelRuntime.create({ credentials: store, modelsStore: new InMemoryModelsStore(), modelsPath: null,
      refreshOnCreate: false, allowModelNetwork: false });
    const registry = new ModelRegistry(runtime), model = runtime.getModel("openai", "gpt-4o");
    assert.ok(model && model.api === "openai-responses");
    const source = registry.captureRequestAuthProvenance(model), view = registry.getRequestAuthProvenanceView(source);
    assert.ok(Object.isFrozen(view) && !JSON.stringify(view).includes(KEY));
    const token = storage.captureAuthStorageSource(store);
    storage.assertAuthStorageSourceCurrent(token);
    assert.throws(() => storage.captureAuthStorageFileReadSettlement(token), /provenance/i);
    const memory = storage.captureAuthStorageSource(storage.AuthStorage.inMemory());
    assert.throws(() => storage.captureAuthStorageFileReadSettlement(memory), /provenance/i);
    record.nonFileAndInactiveTerminalRefused = true;
    // Change metadata only so the genuine file revision cache must reload.
    // A cached read would not qualify the file-lock path.
    const before = await lstat(file);
    await utimes(file, before.atime, new Date(before.mtimeMs + 2_000));
    assert.notEqual((await lstat(file)).mtimeMs, before.mtimeMs); record.forcedFileRevision = true;
    if (testCase === "stored") {
      record.phase = "actual-bound-file-lookup";
      const control = new AbortController(); controllers.push(control); record.lookups++;
      const deadline = setTimeout(() => control.abort(), 5_000);
      try {
        const result = await registry.getApiKeyAndHeadersWithProvenance(model, source,
          { signal: control.signal, credentialEffects: "no-refresh-no-command" });
        assert.equal(result.ok, true); assert.equal(result.apiKey, KEY);
      } finally { clearTimeout(deadline); }
      await noLock(file); record.boundLookupMatched = true;
    } else {
      record.phase = "actual-owned-lock-holder";
      held = latch(); releaseHolder = latch(); holderControl = new AbortController();
      const backend = new storage.FileAuthStorageBackend(file);
      holder = backend.withLockAsync(async () => { held.release(); await releaseHolder.promise; return { result: undefined }; },
        { signal: holderControl.signal });
      void holder.catch(() => undefined);
      await held.promise;
      assert.ok((await lstat(`${file}.lock`)).isDirectory());
      record.holderLockObserved = true; record.phase = "actual-sdk-pending-file-read";
      const a = new AbortController(); controllers.push(a); record.lookups++;
      const readA = observed(storage.readAuthStorageWithoutCredentialEffects(token, "openai", { signal: a.signal },
        () => storage.assertAuthStorageSourceCurrent(token)));
      let readB;
      if (testCase === "shared-cancel") {
        const b = new AbortController(); controllers.push(b); record.lookups++;
        readB = observed(storage.readAuthStorageWithoutCredentialEffects(token, "openai", { signal: b.signal },
          () => storage.assertAuthStorageSourceCurrent(token)));
      }
      await waitFor(() => store.readState.reload?.readers === (readB ? 2 : 1));
      record.waitingReadersObserved = store.readState.reload.readers;
      fileSettlement = storage.captureAuthStorageFileReadSettlement(token);
      assert.strictEqual(storage.captureAuthStorageFileReadSettlement(token), fileSettlement);
      assert.throws(() => storage.captureAuthStorageFileReadSettlement({}), /provenance/i);
      record.ownedFileTerminalCaptured = true;
      if (testCase === "source-fence") {
        assert.equal(Object.hasOwn(store.storage, "withLockAsync"), false);
        sourceMutation = store.storage;
        Object.defineProperty(sourceMutation, "withLockAsync", { configurable: true, value() { mutationCalls++; throw new Error("Never dispatch replaced backend"); } });
        assert.throws(() => storage.assertAuthStorageSourceCurrent(token), /provenance/i);
        record.sourceFenceObserved = true;
      }
      a.abort(); const resultA = await readA;
      assert.ok(resultA.error && resultA.value === undefined); record.cancelledBeforeHolderRelease = true;
      assert.ok((await lstat(`${file}.lock`)).isDirectory());
      if (readB) {
        await waitFor(() => store.readState.reload?.readers === 1);
        record.independentReaderRetained = true;
      }
      releaseHolder.release(); await holder; record.holderReleased = true;
      if (readB) {
        const resultB = await readB;
        assert.equal(resultB.error, undefined); assert.equal(resultB.value.key, KEY);
        record.independentReaderMatched = true;
      }
      assert.equal(await fileSettlement, undefined); record.ownedFileTerminalReturned = true;
      if (sourceMutation) {
        Reflect.deleteProperty(sourceMutation, "withLockAsync");
        assert.throws(() => storage.assertAuthStorageSourceCurrent(token), /provenance/i);
        assert.equal(mutationCalls, 0); record.fencedCleanupCallbackDispatches = mutationCalls;
        record.restoredDescriptorDidNotReopenSource = true;
      }
      await immediate(); await noLock(file);
    }
    record.phase = "settlement-and-census";
    await runtime.settleCredentialWrites();
    assert.deepEqual(guardCounts(), { network: 0, commands: 0 }); record.guards = guardCounts();
    assert.equal(await readFile(file, "utf8"), contents, "The known NONSECRET fixture was not rewritten");
    const info = await lstat(file); assert.equal(info.mode & 0o7777, 0o600); assert.equal(info.nlink, 1);
    record.fixture = { path: file, bytes: info.size, mode: info.mode & 0o7777, unchangedKnownSyntheticData: true };
    record.filesBeforeObservation = (await readdir(root)).sort();
    assert.deepEqual(record.filesBeforeObservation, ["agent", "fixture-auth.json", "home", "tmp"]);
    record.publicSource = loader.verifyInstalledSource(); record.loadedSources = loader.loadedSources();
    record.phase = "finished"; record.status = "passed";
  } catch (error) {
    // No arbitrary SDK credential/error object is serialized or printed.
    record.error = { name: error instanceof Error ? error.name : "Unknown", code: typeof error?.code === "string" ? error.code : null };
  } finally {
    for (const control of controllers) control.abort();
    holderControl?.abort(); releaseHolder?.release();
    if (sourceMutation) Reflect.deleteProperty(sourceMutation, "withLockAsync");
    // Join the fixed holder WE opened, never an arbitrary SDK auth/source promise.
    if (holder) { try { await holder; record.ownedHolderCleanupReturned = true; } catch { record.holderCleanupFailed = true; } }
    // This was captured from the private SDK file-job registry, not an input
    // credential/source promise. It remains valid after caller cancellation.
    if (fileSettlement) { await fileSettlement; record.ownedFileCleanupReturned = true; }
    loader?.close();
  }
  await writeFile(join(root, "observation.json"), `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return record;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const record = await qualifySdkFileAuth(process.argv.slice(2));
  console.log(JSON.stringify({ status: record.status, observation: join(record.root, "observation.json"), scope: record.scope }));
  process.exitCode = record.status === "passed" ? 0 : 1;
}
