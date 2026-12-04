import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';

initialSdkTest("plain-package qualification accepts only exact owned cases, no SDK/auth override", async () => {
  const { parsePlainAuthCase } = await import("../../tools/release/qualify-goal-sdk-plain-auth.mjs");
  for (const name of ["memory", "file", "cancel", "shared", "never-memory", "session", "extension", "readonly-reload", "nonextensible-read-state"])
    assert.equal(parsePlainAuthCase(["--case", name]), name);
  for (const args of [[], ["--case", "unknown"], ["--case", "memory", "--sdk", "/other"], ["--auth", "memory"]])
    assert.throws(() => parsePlainAuthCase(args));
});
test("SOURCE plain composition imports public package, not a source-substitution loader", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-plain-auth.mjs", import.meta.url), "utf8");
  assert.ok(source.includes('join(SDK, "dist/index.js")'));
  assert.ok(source.includes("registry.startRequestAuthOperation"));
  assert.ok(source.includes("registry.getRequestAuthOperationView"));
  assert.doesNotMatch(source, /installSdkCandidateLoader|registerHooks|runPrintMode\(|\.prompt\(/);
  assert.ok(source.includes("response.resolution.auth.apiKey === KEY"));
});
test("SOURCE F1 plain cases observe real dependency dispatch and preserve source slots", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-plain-auth.mjs", import.meta.url), "utf8");
  assert.ok(source.indexOf("lockfile.lock = function") < source.indexOf("const sdk = await import"));
  assert.ok(source.includes("Reflect.apply(original, this, args)"));
  assert.ok(source.includes("assert.equal(nativeDispatches, 0)"));
  assert.ok(source.includes("Object.preventExtensions(store.readState)"));
  assert.ok(source.includes("restoreProbe?.()"));
});
test("SOURCE same reusable factory uses the exact argv contract, with no submitted prompt", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-plain-auth.mjs", import.meta.url), "utf8");
  assert.ok(source.includes('args: ["--print", "--mode", "json"'));
  assert.ok(source.includes("child = await createMemoryHeadlessRuntime({ sdk, ai"));
  assert.ok(source.includes("child.runtime.session.bindExtensions({})"));
  assert.ok(source.includes("child.runtime.session.modelRuntime instanceof sdk.ModelRuntime"));
});
test("SOURCE full workflow extension uses public discovery, actual SDK context and explicit registered tools", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-plain-auth.mjs", import.meta.url), "utf8");
  assert.ok(source.includes('new URL("../../src/extension.ts", import.meta.url)'));
  assert.ok(source.includes("sdk.discoverAndLoadExtensions(extensions"));
  assert.ok(source.includes("ctx.modelRegistry instanceof ModelRegistry"));
  assert.ok(source.includes("...extension.tools.keys()"));
  assert.ok(source.includes('observation.operationMethod, "function"'));
});

test("SOURCE cleanup joins only SDK-origin operations and its explicit fixture holder", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-plain-auth.mjs", import.meta.url), "utf8");
  const cleanup = source.slice(source.indexOf("  } finally {"));
  assert.ok(cleanup.includes("operation.stop()")); assert.ok(cleanup.includes("await operation.settled"));
  assert.doesNotMatch(cleanup, /await operation\.response|await .*asyncChain/);
  assert.ok(source.includes("record.externalHolderNotAdopted = true"));
});
