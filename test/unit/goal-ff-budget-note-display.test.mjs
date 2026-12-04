import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { formatGoalExecutionConsent } from "../../.tmp/unit/goal-consent-summary.js";
import { GOAL_REQUEST_BUDGET_NOTE_TEMPLATE, GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH } from "../../.tmp/unit/goal-request-ceiling.js";
import { createHash } from "node:crypto";

const prefix = GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH.slice(0, 12);
const flat = text => text.replace(/\n +/g, "");

function preview(limits) {
  return {
    request: "Fix CSV.", generationLimit: 10,
    definition: { name: "csv", goal: { objective: "Fix quotes.",
      criteria: [{ id: "r", verifier: { kind: "model-rubric", config: { rubric: { statement: "ok" } } } }],
      authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ["read", "verify"] }, limits } },
    profile: { roles: [{ role: "planning", model: "anthropic/claude-haiku-5-5", thinking: "low" }] },
    exclusions: ["deployment", "credentials"],
  };
}

test("FF: the committed budget note template hash is the hash of the exact model-facing note template", () => {
  assert.equal(createHash("sha256").update(GOAL_REQUEST_BUDGET_NOTE_TEMPLATE, "utf8").digest("hex"), GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH);
  assert.match(prefix, /^[a-f0-9]{12}$/);
});

test("FF: consent shows the request ceiling in one short plain bullet, without internal hashes", () => {
  const summary = formatGoalExecutionConsent(preview({ requests: 3 }));
  const expected = "up to 3 model requests in total (the model sees how many remain)"; // IH: plain Limits line
  assert.doesNotMatch(summary, new RegExp(`${prefix}|sha256|template`), "ID: no internal hash on the consent");
  // IH: the counting level is technical detail, not on the main consent; still one bullet.
  assert.ok(flat(summary).includes(`• ${expected}`));
  assert.equal(summary.match(/3 model requests/g).length, 1);
  assert.match(summary, /• up to 10 tries\n    • no cost limit/, "IH: the request count is shown once, then tries, then cost");
  assert.ok(summary.indexOf("up to 10 tries") > summary.indexOf("up to 3 model requests"));
  for (const width of [60, 80, 100]) {
    const narrow = formatGoalExecutionConsent(preview({ requests: 3 }), width);
    assert.ok(flat(narrow).includes(expected), `width ${width}`);
    assert.ok(narrow.split("\n").every(item => visibleWidth(item) <= width));
  }
});

test("FF: consent without a request limit sends no note and shows no ceiling line", () => {
  const summary = formatGoalExecutionConsent(preview({}));
  assert.doesNotMatch(summary, /Request ceiling:|budget note template/);
  assert.match(summary, /no limit on model requests/);
});
