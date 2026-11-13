import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatGoalExecutionConsent,
  formatGoalProfileExceptionConsent,
  isGoalProfileExceptionPreview,
} from "../../.tmp/unit/goal-consent-summary.js";

const rubric = (id, instruction) => ({ id, verifier: { kind: "model-rubric", producerId: "json-control-rubric-v1",
  target: "artifact", subject: { resultSlot: "result", artifact: "control", path: "$.candidate.files[0].value.hex" },
  config: { rubric: { instruction }, minScore: 1 } } });

function preview(overrides = {}) {
  return {
    executionFoundation: "workflow-engine",
    request: "Make parseCsvLine parse one CSV record.\n\nTarget: Implement the parser described by the Goal.",
    definition: { schemaVersion: 1, name: "csv-parser", defaults: { fast: "on" }, goal: {
      objective: "Make parseCsvLine(line) in src/csv.mjs parse one CSV record (RFC 4180 style) ".repeat(6),
      criteria: [
        { id: "tests-pass", verifier: { kind: "deterministic", producerId: "command-exit-v1", target: "candidate",
          subject: { resultSlot: "result", artifact: "control" }, config: { argv: ["node", "--test", "test/csv.test.mjs"], timeoutMs: 60000 } } },
        rubric("quality", "Score 1 only if the code is readable and handles quotes."),
        { id: "owner", verifier: { kind: "human", producerId: "owner-approval-v1", target: "artifact",
          subject: { resultSlot: "result", artifact: "control" }, config: { condition: { approval: "Owner signs off" } } } },
        { id: "exact", verifier: { kind: "deterministic", producerId: "json-exact-value-v1", target: "artifact",
          subject: { resultSlot: "summary", artifact: "control", path: "$.result" },
          config: { comparison: "canonical-json-equality", expected: { ok: true } } } },
      ],
      authority: { allowedPaths: ["src/csv.mjs"], protectedPaths: ["PROTECTED.md", "test/csv.test.mjs"],
        allowedEffects: ["read", "candidate-write", "verify", "origin-apply", "workflow-create"] },
      limits: { requests: 40 },
    } },
    profile: { roles: ["planning", "research-execution", "synthesis", "verification", "final-judgment"]
      .map(role => ({ role, model: "openai-codex/gpt-6-luna", thinking: "medium" })) },
    workflows: [{ id: "explain", definition: { goal: {} } }, { id: "lint", definition: { artifactGraph: {} } }],
    generationLimit: 10,
    ...overrides,
  };
}

test("the execution consent is plain language, fits on one screen and names what the Goal may do", () => {
  const summary = formatGoalExecutionConsent({ ...preview(), exclusions: ["deployment", "credentials"] });
  const lines = summary.split("\n");
  assert.ok(lines.length <= 41, summary);
  assert.ok(lines.every(line => line.length <= 160), summary);
  assert.doesNotMatch(summary, /producerId|candidate-write|origin-apply|"executionFoundation"|resultSlot|\$\.result/,
    "no internal field names");
  assert.match(summary, /^  csv-parser\n  Make parseCsvLine/m);
  const objective = lines.slice(lines.indexOf("  csv-parser") + 1, lines.findIndex(line => line.startsWith("  This time:")));
  assert.equal(objective.length, 3, "a long objective takes at most three lines");
  const cut = formatGoalExecutionConsent(preview(), 80).split("\n");
  assert.match(cut[cut.indexOf("  csv-parser") + 3], /…$/, "and is cut, visibly, when longer");
  assert.match(summary, /^  This time: Implement the parser described by the Goal\.$/m);
  assert.match(summary, /^  Finished when all of these hold$/m);
  assert.match(summary, /^    • `node --test test\/csv\.test\.mjs` succeeds\. It runs in a sandbox, on a copy of your files, for up to 1 min\.$/m);
  assert.match(summary, /^    • A model judges that: Score 1 only if the code is readable and handles quotes\.$/m);
  assert.match(summary, /^    • You accept that: Owner signs off$/m);
  assert.match(summary, /^    • The result is exactly \{"ok":true\}$/m);
  assert.match(summary, /^  What it may change\n    • src\/csv\.mjs\n  What it never changes\n    • PROTECTED\.md\n    • test\/csv\.test\.mjs$/m);
  assert.match(summary, /^  When it succeeds\n    • The checked changes are copied into your files\. If those files changed in the meantime, nothing is copied\.$/m);
  assert.match(summary, /^  Other workflows it may run\n    • explain: a Goal/m);
  assert.match(summary, /^    • lint: a workflow/m);
  assert.match(summary, /^  Limits\n    • Up to 10 tries and 40 model requests\. No cost limit\.$/m);
  assert.match(summary, /^    • Fast: every request asks for priority processing \(costs more\)\.$/m);
  assert.match(summary, /^    • It cannot publish, deploy, or read your credentials\.$/m);
  assert.match(summary, /^  Models\n    • openai-codex\/gpt-6-luna, thinking medium$/m);
  assert.match(summary, /keeps working without asking again until the checks pass or a limit is reached\.$/);
});

test("the execution consent wraps to the terminal and states copy-only results, mixed models, recovery and many checks", () => {
  const narrow = formatGoalExecutionConsent(preview(), 80);
  assert.ok(narrow.split("\n").every(line => line.length <= 80), narrow);
  assert.match(narrow, /^    • `node --test test\/csv\.test\.mjs` succeeds\. It runs in a sandbox, on a copy\n      of your files/m,
    "a wrapped bullet continues under its text");
  const base = preview();
  const goal = { ...base.definition.goal,
    criteria: Array.from({ length: 9 }, (_, index) => rubric(`c${index}`, "x")),
    authority: { allowedPaths: ["src/a.ts"], protectedPaths: [], allowedEffects: ["read", "candidate-write", "verify"] },
    limits: { costMicros: 500_000 } };
  const summary = formatGoalExecutionConsent(preview({
    definition: { name: "mixed", goal },
    profile: { roles: [{ role: "planning", model: "a/x", thinking: "high" }, { role: "research-execution", model: "a/x", thinking: "high" },
      { role: "verification", model: "b/y", thinking: "low" }] },
    workflows: [],
    recovery: { fromRunId: "workflow_old", priorRequests: 7, priorGenerations: 2, carriedCandidate: ["src/a.ts"] },
  }));
  assert.match(summary, /^    • and 3 more checks$/m);
  assert.match(summary, /^    • Your files are not changed; the result stays in a separate copy\.$/m);
  assert.doesNotMatch(summary, /What it never changes|Other workflows|Fast|cannot publish/);
  assert.match(summary, /^  Models\n    • a\/x, thinking high\n    • Checking uses b\/y, thinking low$/m);
  assert.match(summary, /^    • Up to 10 tries and no limit on model requests\. Estimated cost limit: \$0\.50\.$/m);
  assert.match(summary, /^  Continues an earlier run\n    • Picks up from workflow_old: its 2 tries and 7 requests count toward the limits\.\n    • Starts from its last changes \(src\/a\.ts\)\.$/m);
  const readOnly = formatGoalExecutionConsent(preview({ definition: { name: "r", goal: { ...goal,
    authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ["read", "verify"] } } } }));
  assert.match(readOnly, /^  What it may change\n    • No files$/m);
  assert.match(readOnly, /^    • Nothing is written; it only reads and checks\.$/m);
  const reset = formatGoalExecutionConsent(preview({ recovery: { fromRunId: "w", priorRequests: 1, priorGenerations: 1,
    carriedCandidate: [], candidateNotCarried: "the origin changed" } }));
  assert.match(reset, /Starts from your current files \(the origin changed\)\./);
  assert.match(formatGoalExecutionConsent({}), /could not be summarized, so it should not be started/);
});

test("the profile exception consent names the task, the runtime change and the reason", () => {
  const exception = { schema: "workflow-goal-profile-exception-preview-v1", runId: "workflow_r",
    target: { template: "goal.result", materializedTaskId: "task-4" }, scope: { role: "verification" },
    reason: "needs  a stronger\nverifier", oldRuntime: { model: "a/x", thinking: "low" }, newRuntime: { model: "a/y", thinking: "high" } };
  assert.equal(isGoalProfileExceptionPreview(exception), true);
  assert.equal(isGoalProfileExceptionPreview(preview()), false);
  assert.equal(formatGoalProfileExceptionConsent(exception), [
    "Run: workflow_r",
    "Task: task-4 (verification)",
    "Change: a/x · low → a/y · high",
    "Reason: needs a stronger verifier",
    "Only this task changes; saved profiles, other tasks and shared limits stay as they are.",
  ].join("\n"));
});
