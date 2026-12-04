import assert from "node:assert/strict";
import { initialSdkSkip, initialSdkTest as test } from './helpers/initial-sdk-lane.mjs';
const { initialCompositionArguments } = initialSdkSkip ? {} : await import("../../tools/release/qualify-goal-sdk-initial-native-auth.mjs");

test("initial native qualifier requires one explicit NONSECRET case", () => {
  for (const kind of ["normal", "refuse", "missing", "wrong-provider", "wrong-key", "aborted", "reused", "compaction", "branch-summary"])
    assert.equal(initialCompositionArguments(["--case", kind]), kind);
});
test("qualifier cannot choose another SDK, provider or output root", () => {
  for (const args of [[], ["--case", "other"], ["--case", "normal", "--sdk", "/elsewhere"], ["--case", "normal", "--key", "fixed"]])
    assert.throws(() => initialCompositionArguments(args));
});
test("SDK operation origin failures have separate explicit technical cases", () => {
  assert.equal(initialCompositionArguments(["--case", "view-throw"]), "view-throw");
  assert.equal(initialCompositionArguments(["--case", "foreign-view"]), "foreign-view");
});
