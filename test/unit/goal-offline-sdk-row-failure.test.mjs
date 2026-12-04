// gm regression: a failed synthetic SDK row must keep its ORIGINAL cause (gl smoke lost
// GOAL_OFFLINE_TOTAL_OUTPUT_OVERFLOW in an empty catch), and a known pre-write record
// refusal must not be reported as OWNED_CLEANUP_UNRESOLVED (which masked offline-failed).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { goalOfflineFailureReason } from "../../.tmp/unit/goal-execution-offline-driver.js";

const source = readFileSync(new URL("../../src/goal-execution-offline-driver.ts", import.meta.url), "utf8");
const base = { errors: ["Original owner cancelled Docker job"], jobStatus: "cancelled", entryExitCode: 137, bridgePhase: "cancelled",
  exactFinal: false, finalSeen: false, scoringState: "not-started", scoringFailure: null, coverage: false, pending: false };

test("gm: offline failure reason carries the first SDK row / record refusal cause", () => {
  const text = goalOfflineFailureReason({ ...base, sdkFailure: "sdk-1: GOAL_OFFLINE_TOTAL_OUTPUT_OVERFLOW" });
  assert.match(text, /sdk-1: GOAL_OFFLINE_TOTAL_OUTPUT_OVERFLOW/);
  assert.ok(text.indexOf("GOAL_OFFLINE_TOTAL_OUTPUT_OVERFLOW") < text.indexOf("Original owner cancelled"), "root cause first");
  assert.doesNotMatch(goalOfflineFailureReason(base), /sdk-/);
});

test("gm: completeRequest never drops the row failure cause", () => {
  assert.doesNotMatch(source, /catch\s*\{\s*row\.state\s*=\s*"failed"/);
  assert.match(source, /catch \(error\) \{[^}]*row\.failure = /);
  assert.match(source, /requests: \[\.\.\.requestRows\.entries\(\)\]\.map\(\(\[id, row\]\) => \(\{ id, trialId: row\.trialId, agentId: row\.agentId, state: row\.state, failure: row\.failure \?\? null/);
});

test("gm: pre-write record refusal is a known failure, not cleanup-unresolved", () => {
  const put = source.slice(source.indexOf("const put = async"), source.indexOf("try {\n    await current();"));
  assert.doesNotMatch(put, /catch \{ publicationFailed = true; control\.abort\(\); return fail\("RECORD_OUTPUT_OVERFLOW_OR_INVALID_DATA"\)/);
  assert.doesNotMatch(put, /\{ publicationFailed = true; control\.abort\(\); fail\("TOTAL_OUTPUT_OVERFLOW"\)/);
  assert.match(put, /refuse\("TOTAL_OUTPUT_OVERFLOW"\)/);
  // Genuinely unknown store publication stays fail-closed.
  assert.match(put, /publicationFailed = true; control\.abort\(\); return fail\("EVIDENCE_PUBLICATION_UNKNOWN"\)/);
  assert.match(source, /result\.status === "rejected" && !refusals\.has\(result\.reason\)/);
});
