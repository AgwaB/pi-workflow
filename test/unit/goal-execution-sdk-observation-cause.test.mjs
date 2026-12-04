// GU step 1: NO_ISSUER keeps a sanitized closed-vocabulary cause. No positive
// lifetime is manufactured; authority/refusal behavior must stay unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { observeWorkflowGoalNativeSdk } from "../../.tmp/unit/goal-execution-sdk-observation.js";
import * as observationModule from "../../.tmp/unit/goal-execution-sdk-observation.js";
import { sanitizeGoalHostWorkError, goalHostWorkBlockedMessage } from "../../.tmp/unit/goal-host-work.js";

const src = () => readFile(new URL("../../src/goal-execution-sdk-observation.ts", import.meta.url), "utf8");

test("forged/foreign lifetime still refuses before any attempt (no issuer opened)", async () => {
  for (const forged of [{}, Object.freeze({}), new Proxy({}, { get() { throw new Error("touched"); } })])
    await assert.rejects(observeWorkflowGoalNativeSdk(forged), (e) => !/NO_ISSUER/.test(e.message) && !/touched/.test(e.message));
});

test("no new export, test hook or latch symbol", () => {
  assert.deepEqual(Object.keys(observationModule).sort(), [
    "assertWorkflowGoalNativeSdkObservationCurrent", "describeWorkflowGoalNativeSdkObservation",
    "goalSdkObservationResponseData", "observeWorkflowGoalNativeSdk", "projectGoalSdkObservationWire",
    "workflowGoalNativeSdkObservationModel"]);
});

test("static: NO_ISSUER catch preserves stage/cause/reason through a closed sanitizer", async () => {
  const text = await src();
  const at = text.indexOf("ATTEMPT_FAILED_NO_ISSUER");
  assert.ok(at > 0);
  // Prefix unchanged; stage/cause appended, never raw message/stack/stdout.
  assert.match(text, /fail\(`ATTEMPT_FAILED_NO_ISSUER \$\{noIssuerCause\(stage, error, realmReason\)\}`\)/);
  assert.match(text, /catch \(error\) \{\s*await this\.close\(\);/);
  assert.match(text, /let stage: NoIssuerStage = "prepare"/);
  for (const s of ["root", "sources", "assets", "observe", "revalidate", "issue"])
    assert.match(text, new RegExp(`stage = "${s}"`));
  assert.match(text, /const NO_ISSUER_REALM_REASONS = new Set/);
  assert.doesNotMatch(text.slice(text.indexOf("function noIssuerCause"), text.indexOf("function noIssuerCause") + 1400), /\.stack|stderr|stdout|String\(error\)/);
  // Credential/latch surfaces still absent from observation module.
  assert.doesNotMatch(text, /ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED|initialSdkPort|paidExactApproval|produceWorkflowGoalPaidFixedPorts/);
});

test("sanitized cause survives host-work blocked message; hostile cause text is not echoable", () => {
  const msg = "GOAL_SDK_OBSERVATION_ATTEMPT_FAILED_NO_ISSUER stage=observe cause GOAL_SDK_OBSERVATION_REALM_NOT_OBSERVED realm REALM_WORKER_EXIT_WITHOUT_RESULT";
  const out = goalHostWorkBlockedMessage({ phase: "unknown", error: sanitizeGoalHostWorkError(new Error(msg)) });
  assert.doesNotMatch(out, /redacted/);
  for (const c of ["GOAL_SDK_HOST_PUBLIC_PROVENANCE_CAPTURE_UNAVAILABLE", "GOAL_SDK_SOURCE_ENTRY_PARENT_MISMATCH", "REALM_PORT_CLOSED_WITHOUT_RESULT"])
    assert.match(sanitizeGoalHostWorkError(new Error(`X stage=prepare cause ${c} realm NONE`)), new RegExp(c));
  assert.match(out, /NO_ISSUER stage=observe cause GOAL_SDK_OBSERVATION_REALM_NOT_OBSERVED realm REALM_WORKER_EXIT_WITHOUT_RESULT/);
});
