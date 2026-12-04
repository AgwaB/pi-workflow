import assert from "node:assert/strict";
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';

initialSdkTest("summary regression names only two pinned packages and actual session entry points", async () => {
  const { summaryBoundaryArguments } = await import("../../tools/release/qualify-goal-sdk-session-summary-boundary.mjs");
  for (const sdk of ["baseline", "candidate"]) for (const kind of ["compact", "tree"])
    assert.deepEqual(summaryBoundaryArguments(["--sdk", sdk, "--case", kind]), { sdk, kind });
  assert.throws(() => summaryBoundaryArguments(["--sdk", "/unqualified", "--case", "compact"]));
  assert.throws(() => summaryBoundaryArguments(["--sdk", "candidate", "--case", "compact", "--key", "not-used"]));
});
initialSdkTest("cleanup regression has no arbitrary SDK, resource or queue input", async () => {
  const { cleanupArguments } = await import("../../tools/release/qualify-goal-sdk-auth-cleanup.mjs");
  assert.equal(cleanupArguments(["--mode", "baseline"]), "baseline");
  assert.equal(cleanupArguments(["--mode", "candidate"]), "candidate");
  assert.throws(() => cleanupArguments([]));
  assert.throws(() => cleanupArguments(["--mode", "candidate", "--sdk", "/unqualified"]));
});
