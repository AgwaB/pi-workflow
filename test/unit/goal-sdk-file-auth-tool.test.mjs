import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';

// These unit tests do NOT execute SDK/FileAuth constructors or touch fixtures.
initialSdkTest("FileAuth primitive CLI permits only explicit cases, never paths/keys/providers", async () => {
  const { parseFileAuthCase } = await import("../../tools/release/qualify-goal-sdk-file-auth.mjs");
  for (const name of ["stored", "lock-cancel", "shared-cancel", "source-fence"]) assert.equal(parseFileAuthCase(["--case", name]), name);
  for (const args of [[], ["--case"], ["--case", "other"], ["--path", "/user/auth.json"], ["--case", "stored", "extra"]])
    assert.throws(() => parseFileAuthCase(args));
});

test("SOURCE-only file probe fixes an owned NONSECRET path and explicit SDK services before lookup", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-file-auth.mjs", import.meta.url), "utf8");
  assert.ok(source.includes('auth-file-component-fparxdp8"'));
  assert.ok(source.includes('join(root, "fixture-auth.json")'));
  assert.ok(source.includes("store = storage.AuthStorage.create(file)"));
  for (const text of ["credentials: store", "modelsStore: new InMemoryModelsStore()", "modelsPath: null", "refreshOnCreate: false",
    'credentialEffects: "no-refresh-no-command"', "registry.captureRequestAuthProvenance(model)", "loader.verifyInstalledSource()"])
    assert.ok(source.includes(text), text);
  assert.doesNotMatch(source, /\/Users\/[^/"'`]+\/\.pi\/agent\/auth\.json/);
  assert.equal(source.includes(".prompt("), false); assert.equal(source.includes("runPrintMode("), false);
  assert.ok(source.indexOf("assertMemoryStartupEnvironment(process.env)") < source.indexOf("await import("));
});

test("SOURCE-only real file revision and held lock distinguish file work from a cached memory result", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-file-auth.mjs", import.meta.url), "utf8");
  for (const text of ["await utimes(file", "new storage.FileAuthStorageBackend(file)", "backend.withLockAsync(",
    "store.readState.reload?.readers", "record.cancelledBeforeHolderRelease = true", "record.independentReaderMatched = true", "await noLock(file)"])
    assert.ok(source.includes(text), text);
});

test("SOURCE-only cancellation captures a private SDK file-job terminal before abort, rather than polling a quiet instant", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-file-auth.mjs", import.meta.url), "utf8");
  assert.ok(source.indexOf("fileSettlement = storage.captureAuthStorageFileReadSettlement(token)") < source.indexOf("a.abort();"));
  assert.ok(source.includes("assert.equal(await fileSettlement, undefined)"));
  assert.ok(source.indexOf("record.ownedFileTerminalReturned = true") < source.indexOf('record.phase = "settlement-and-census"'));
  assert.ok(source.includes("record.nonFileAndInactiveTerminalRefused = true"));
});

test("SOURCE-only cleanup joins the fixed owned holder, not arbitrary SDK auth/source promises", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-file-auth.mjs", import.meta.url), "utf8");
  const cleanup = source.slice(source.indexOf("} finally {\n    for (const control"));
  assert.ok(cleanup.includes("holderControl?.abort(); releaseHolder?.release()"));
  assert.ok(cleanup.includes("await holder"));
  assert.equal(cleanup.includes("await readA"), false); assert.equal(cleanup.includes("await readB"), false);
  assert.equal(cleanup.includes("Promise.all"), false);
});
