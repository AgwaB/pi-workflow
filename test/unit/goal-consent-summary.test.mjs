import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { formatGoalExecutionConsent, formatGoalProfileExceptionConsent, isGoalProfileExceptionPreview, wrapGoalConsentText } from "../../.tmp/unit/goal-consent-summary.js";
import { GoalConsentDialog, showGoalConsentDialog } from "../../.tmp/unit/goal-consent-dialog.js";

const rubric = (id, statement) => ({ id, verifier: { kind: "model-rubric", config: { rubric: { statement } } } });

test("consent separates read-only references from editable and merely protected files", () => {
  const p = preview();
  p.definition.goal.authority.referencePaths = [
    "reference.txt",
    "protected-ref.txt",
  ];
  p.definition.goal.authority.protectedPaths.push("protected-ref.txt");
  const summary = formatGoalExecutionConsent(p);
  assert.match(
    summary,
    /Read-only reference inputs\n    • reference.txt\n    • protected-ref.txt/,
  );
  assert.match(summary, /Protection alone does not permit reading content/);
  const changes = summary.slice(
    summary.indexOf("What it may change"),
    summary.indexOf("Read-only reference inputs"),
  );
  assert.doesNotMatch(changes, /reference.txt|protected-ref.txt/);
});
function preview(overrides = {}) {
  return {
    request: "Fix CSV.\n\nTarget: Make its tests pass.", generationLimit: 10,
    definition: { name: "csv-parser", defaults: { fast: "on" }, goal: {
      objective: "Make the CSV parser handle quotes.",
      criteria: [{ id: "tests", verifier: { kind: "deterministic", producerId: "command-exit-v1",
        config: { argv: ["node", "--test", "test/csv.test.mjs"], timeoutMs: 60000 } } },
        rubric("quality", "It handles quotes."),
        { id: "human", verifier: { kind: "human", config: { condition: { statement: "It reads well" } } } },
        { id: "exact", verifier: { kind: "deterministic", producerId: "json-exact-value-v1", config: { expected: { ok: true } } } }],
      authority: { allowedPaths: ["src/csv.mjs"], protectedPaths: ["test/csv.test.mjs"],
        allowedEffects: ["read", "candidate-write", "verify", "origin-apply", "workflow-create"] }, limits: { requests: 40 } } },
    profile: { roles: ["planning", "research-execution", "verification"].map(role => ({ role, model: "a/luna", thinking: "medium" })) },
    workflows: [{ id: "explain", definition: { name: "explanation", goal: { objective: "Explain quoting.",
      criteria: [rubric("correct", "The explanation is correct.")], authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ["read", "verify"] } } } }],
    exclusions: ["deployment", "credentials"], ...overrides,
  };
}

test("consent uses plain words without overstating sandboxing or all-or-nothing application", () => {
  const summary = formatGoalExecutionConsent(preview());
  assert.match(summary, /^  csv-parser\n  Make the CSV parser handle quotes\./m);
  assert.match(summary, /This time: Make its tests pass\./);
  assert.match(summary, /`node --test test\/csv.test.mjs` succeeds.*up to 1 min/);
  assert.match(summary, /A model judges that: It handles quotes/);
  assert.match(summary, /You accept that: It reads well/);
  assert.match(summary, /The result is exactly \{"ok":true\}/);
  assert.match(summary, /What it may change\n    • src\/csv.mjs\n  What it never changes\n    • test\/csv.test.mjs/);
  assert.match(summary.replace(/\s+/g, " "), /If an edit is detected partway through, files already copied stay changed; the rest are not copied/);
  assert.doesNotMatch(summary, /nothing is copied|cannot publish|producerId|origin-apply|resultSlot/);
  assert.match(summary, /Publishing, deployment and credential access are not authorised/);
  assert.match(summary, /Only command checks run in a sandbox/);
  assert.match(summary, /Up to 10 tries and 40 model requests. No cost limit/);
  assert.match(summary, /Fast: every request asks for priority processing/);
  assert.match(summary, /a\/luna, thinking medium/);
  assert.match(summary, /Its objective: Explain quoting/);
  assert.match(summary, /The explanation is correct/);
});

test("long consent preserves every criterion, scope path, nested workflow and recovery fact", () => {
  const p = preview();
  const long = "문자열 " .repeat(80) + "MUST-KEEP-END";
  p.definition.goal.objective = long;
  p.definition.goal.criteria = Array.from({ length: 8 }, (_, i) => rubric(`c${i}`, `check-${i}: ${long}`));
  p.definition.goal.authority.allowedPaths = Array.from({ length: 12 }, (_, i) => `src/${"long-name".repeat(12)}-${i}.ts`);
  p.definition.goal.authority.protectedPaths = Array.from({ length: 12 }, (_, i) => `test/test-${i}.ts`);
  p.workflows = Array.from({ length: 6 }, (_, i) => ({ id: `child-${i}`, definition: { name: `child-${i}`, artifactGraph: {} },
    workflows: [{ id: `nested-${i}`, definition: { name: `nested-${i}` } }] }));
  p.profile.roles.push({ role: "final-judgment", model: "b/sol", thinking: "high" });
  p.recovery = { fromRunId: "workflow_old", priorRequests: 7, priorGenerations: 2, carriedCandidate: ["src/a.ts", "src/b.ts"] };
  const summary = formatGoalExecutionConsent(p, 60);
  assert.ok(summary.split("\n").every(line => visibleWidth(line) <= 60), summary);
  assert.equal(summary.match(/MUST-KEEP-END/g).length, 9, "no omitted objective or check tail");
  for (let i = 0; i < 8; i++) assert.match(summary, new RegExp(`check-${i}:`));
  for (let i = 0; i < 12; i++) {
    assert.ok(summary.replace(/\s+/g, "").includes(p.definition.goal.authority.allowedPaths[i]));
    assert.ok(summary.includes(`test/test-${i}.ts`));
  }
  for (let i = 0; i < 6; i++) { assert.ok(summary.includes(`child-${i}`)); assert.ok(summary.includes(`nested-${i}`)); }
  const joined = summary.replace(/\s+/g, " ");
  assert.match(joined, /Final judgment uses b\/sol, thinking high/);
  assert.match(joined, /its 2 tries and 7 requests count toward the limits/);
  assert.match(joined, /Starts from its last changes \(src\/a.ts, src\/b.ts\)/);
  assert.doesNotMatch(summary, /and \d+ more|…/);
  p.definition.goal.authority.allowedEffects = ["read", "verify"];
  assert.match(formatGoalExecutionConsent(p), /Nothing is written; it only reads and checks/);
  assert.match(formatGoalExecutionConsent({}), /could not be summarized/);
});

test("the scrollable question keeps all content and choices accessible, including narrow/wide characters", async () => {
  const text = Array.from({ length: 100 }, (_, i) => `${i}: 한글🔑 ${"wide ".repeat(10)}`).join("\n");
  let selected;
  const terminal = { rows: 24 };
  const dialog = new GoalConsentDialog({ terminal, requestRender() {} }, { bold: x => x, fg: (_, x) => x },
    { matches: () => false }, "Run this Goal?", text, ["Run this Goal", "Change something", "Cancel"], value => { selected = value; });
  const first = dialog.render(40);
  assert.ok(first.length <= 24);
  assert.ok(first.every(line => visibleWidth(line) <= 40));
  assert.match(first.join("\n"), /0: 한글🔑/);
  assert.match(first.join("\n"), /Change something/);
  assert.doesNotMatch(first.join("\n"), /99: 한글/);
  dialog.handleInput("\x1b[F"); // End, same question, not a second details screen.
  assert.match(dialog.render(40).join("\n"), /99: 한글/);
  dialog.handleInput("\x1b[B"); dialog.handleInput("\r");
  assert.equal(selected, "Change something");
  terminal.rows = 40; dialog.invalidate();
  assert.ok(dialog.render(80).length <= 40);

  const controller = new AbortController();
  let finish;
  const pending = showGoalConsentDialog({ ui: { custom(factory) {
    return new Promise(resolve => { finish = resolve; factory({ requestRender() {} }, { bold: x => x, fg: (_, x) => x },
      { matches: () => false }, resolve); });
  } } }, "Run?", text, ["Run", "Cancel"], controller.signal);
  controller.abort(); finish("Run");
  await assert.rejects(pending, /abort/i, "a stale affirmative reply after cancellation grants nothing");
});

test("literal spaces in expected values, arguments and exact paths survive both formatting and narrow wrapping", () => {
  const p = preview();
  p.definition.goal.criteria = [
    { verifier: { kind: "deterministic", producerId: "json-exact-value-v1", config: { expected: "a  b" } } },
    { verifier: { kind: "deterministic", producerId: "command-exit-v1", config: { argv: ["node", "a  b.mjs"] } } },
  ];
  p.definition.goal.authority.allowedPaths = ["src/my  file.ts"];
  const summary = formatGoalExecutionConsent(p);
  assert.match(summary, /The result is exactly "a  b"/);
  assert.match(summary, /node "a  b.mjs"/);
  assert.match(summary, /"src\/my  file.ts"/);
  for (const text of ['The result is exactly "a  b"', 'node "a  b.mjs"', 'src/my  file.ts', "한글 x  y 💡 z"]) {
    for (const width of [5, 9, 14, 24, 40]) {
      const wrapped = wrapGoalConsentText(text, width);
      assert.equal(wrapped.join(""), text, `${width}: ${JSON.stringify(wrapped)}`);
      assert.ok(wrapped.every(line => visibleWidth(line) <= width));
    }
  }
});

test("an unbroken token leaves a boundary-crossing wide character for the next line", () => {
  assert.deepEqual(wrapGoalConsentText("abcd한", 5), ["abcd", "한"]);
  for (const value of ["a".repeat(39) + "한", "a".repeat(39) + "💡", "a".repeat(39) + "👩‍💻", "가나다라한", "é".repeat(40) + "한"]) {
    for (let width = 2; width <= 80; width++) {
      const lines = wrapGoalConsentText(value, width);
      assert.equal(lines.join(""), value, `${width}: ${JSON.stringify(lines)}`);
      assert.ok(lines.every(line => visibleWidth(line) <= width), `${width}: ${JSON.stringify(lines)}`);
    }
  }
});

test("profile changes use a full readable explanation with no details/JSON choice", () => {
  const value = { schema: "workflow-goal-profile-exception-preview-v1", runId: "workflow_r",
    target: { materializedTaskId: "task-4" }, scope: { role: "verification" }, reason: "needs a stronger verifier",
    oldRuntime: { model: "a/x", thinking: "low" }, newRuntime: { model: "a/y", thinking: "high" } };
  assert.equal(isGoalProfileExceptionPreview(value), true);
  const summary = formatGoalProfileExceptionConsent(value);
  assert.match(summary, /Work to change: task-4 \(verification\)/);
  assert.match(summary, /Model: a\/x · low → a\/y · high/);
  assert.match(summary, /Why: needs a stronger verifier/);
  assert.doesNotMatch(summary, /JSON|full details/);
});
