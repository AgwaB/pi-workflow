import assert from "node:assert/strict";
import { test } from "node:test";
import { workflowArgumentCompletions } from "../../.tmp/unit/extension.js";

test("/workflow goal starts from the conversation without a subcommand menu stealing Enter", () => {
  for (const typed of ["goal", "goal ", "goal   ", "goal 테스트가 통과하도록 CSV 파서를 고쳐줘",
    "goal fix parsing of a CSV file", "goal runbook.md의 예제를 고쳐줘"])
    assert.equal(workflowArgumentCompletions(typed, [{ name: "csv-parser" }]), undefined,
      `${JSON.stringify(typed)} must submit directly, not select from twelve commands`);
});

test("explicit Goal command prefixes still suggest every command and saved definition", () => {
  const workflows = [{ name: "csv-parser" }, { name: "deep-review" }];
  for (const action of ["create", "run", "status", "list", "pause", "resume", "recover", "judge", "cancel", "help", "criteria", "evidence"])
    assert.ok(workflowArgumentCompletions(`goal ${action.slice(0, -1)}`, workflows)?.some(item => item.value === `goal ${action}`),
      `${action} remains available when its prefix is deliberately typed`);
  assert.match(workflowArgumentCompletions("goal creat", workflows)[0].description, /Prepare a Goal from this conversation/);
  assert.deepEqual(workflowArgumentCompletions("goal re", workflows)?.map(item => item.value), ["goal resume", "goal recover"]);
  assert.match(workflowArgumentCompletions("goal rec", workflows)[0].description, /Continue a stopped or failed Goal/);
  assert.deepEqual(workflowArgumentCompletions("goal run ", workflows)?.map(item => item.value),
    ["goal run csv-parser", "goal run deep-review"]);
  assert.deepEqual(workflowArgumentCompletions("goal run cs", workflows)?.map(item => item.label), ["csv-parser"]);
  assert.equal(workflowArgumentCompletions("goal run csv-parser \"task", workflows), undefined, "no suggestion inside the task text");
  assert.equal(workflowArgumentCompletions("goal zzz", workflows), undefined);
  assert.equal(workflowArgumentCompletions("goal status workflow_", workflows), undefined);
  assert.ok(workflowArgumentCompletions("go", workflows).some(item => item.value === "goal"), "top-level still offers goal");
  // Pi applies a completion on Enter without submitting: a fully typed command shows no popup, so Enter runs it.
  for (const typed of ["goal", "goal status", "goal run csv-parser", "list", "run deep-review"])
    assert.equal(workflowArgumentCompletions(typed, workflows), undefined, `${typed} runs on the first Enter`);
  assert.deepEqual(workflowArgumentCompletions("goal statu", workflows)?.map(item => item.value), ["goal status"]);
});
