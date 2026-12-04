import assert from "node:assert/strict";
import test from "node:test";
import { summaryBoundaryArguments } from "../../tools/release/qualify-goal-sdk-session-summary-boundary.mjs";
import { cleanupArguments } from "../../tools/release/qualify-goal-sdk-auth-cleanup.mjs";

test("summary regression names only two pinned packages and actual session entry points", () => {
  for (const sdk of ["baseline", "candidate"]) for (const kind of ["compact", "tree"])
    assert.deepEqual(summaryBoundaryArguments(["--sdk", sdk, "--case", kind]), { sdk, kind });
  assert.throws(() => summaryBoundaryArguments(["--sdk", "/unqualified", "--case", "compact"]));
  assert.throws(() => summaryBoundaryArguments(["--sdk", "candidate", "--case", "compact", "--key", "not-used"]));
});
test("cleanup regression has no arbitrary SDK, resource or queue input", () => {
  assert.equal(cleanupArguments(["--mode", "baseline"]), "baseline");
  assert.equal(cleanupArguments(["--mode", "candidate"]), "candidate");
  assert.throws(() => cleanupArguments([]));
  assert.throws(() => cleanupArguments(["--mode", "candidate", "--sdk", "/unqualified"]));
});
