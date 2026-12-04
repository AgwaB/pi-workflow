import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdtemp, writeFile, rm, lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { Script } from "node:vm";

// Execute ONLY the exact compiled local cleanup closure in a context containing
// fixed test-owned resources. No original Goal/consent/SDK-origin handle is
// manufactured. The source assertion separately checks its actual setup catch.
async function cleanupBody() {
  const source = await readFile(new URL("../../.tmp/unit/goal-workflow-runtime.js", import.meta.url), "utf8");
  const start = source.indexOf("const failSetup = async (error) => {"); assert.ok(start >= 0);
  const end = source.indexOf("\n    };", start); assert.ok(end > start);
  const closure = source.slice(start, end + "\n    };".length);
  const beginSetup = source.indexOf("let initialLifetime;", end), endSetup = source.indexOf("const initialSdkRequest", beginSetup);
  assert.ok(beginSetup > end && endSetup > beginSetup);
  const setup = source.slice(beginSetup, endSetup);
  assert.match(setup, /try \{[\s\S]*await import\("\.\/goal-execution-sdk-host\.js"\)/);
  assert.match(setup, /captureWorkflowGoalHostLifetime\(input, prepared\)/);
  assert.match(setup, /catch \(error\) \{\s*return failSetup\(error\);\s*\}/);
  assert.ok(setup.indexOf("live();") > setup.indexOf("await import"));
  return closure;
}
for (const kind of ["module-load-failure", "lifetime-revocation"]) test("compiled setup cleanup retires ownership on " + kind, async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "gsc-"))); await writeFile(join(directory, "owned.txt"), "NONSECRET", { mode: 0o600 });
  let cause;
  if (kind === "module-load-failure") {
    try { await import(pathToFileURL(join(directory, "missing-broker.mjs")).href); } catch (error) { cause = error; }
  } else cause = new Error("Goal lifetime revoked in synthetic setup seam");
  assert.ok(cause);
  let disposed = 0, retired = 0;
  const context = { retired: false, initialRelease: { retire() { retired++; } }, stop: { dispose() { disposed++; } },
    async removeDirectory() { await rm(directory, { recursive: true }); } };
  const failSetup = new Script((await cleanupBody()) + "\nfailSetup;").runInNewContext(context);
  await assert.rejects(failSetup(cause), error => error === cause);
  assert.equal(context.retired, true); assert.equal(retired, 1); assert.equal(disposed, 1);
  await assert.rejects(lstat(directory), { code: "ENOENT" });
});
test("compiled setup cleanup retains the setup error and every cleanup failure", async () => {
  const cause = new Error("NONSECRET_SETUP"), retireFailure = new Error("NONSECRET_RETIRE"), stopFailure = new Error("NONSECRET_STOP"), removeFailure = new Error("NONSECRET_REMOVE");
  let removals = 0;
  const context = { retired: false, initialRelease: { retire() { throw retireFailure; } }, stop: { dispose() { throw stopFailure; } },
    async removeDirectory() { removals++; throw removeFailure; } };
  const failSetup = new Script((await cleanupBody()) + "\nfailSetup;").runInNewContext(context);
  await assert.rejects(failSetup(cause), error => error.name === "AggregateError" &&
    error.errors[0] === cause && error.errors[1] === retireFailure && error.errors[2] === stopFailure && error.errors[3] === removeFailure);
  assert.equal(removals, 1); assert.equal(context.retired, true);
});
