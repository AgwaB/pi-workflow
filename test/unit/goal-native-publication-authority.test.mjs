// Inert declaration/consent DATA. No original Goal, user approval, runtime,
// receipt, SDK/backend or publication capability is created by these tests.
import test from "node:test";
import assert from "node:assert/strict";
import { parseGoalExecutionAuthority, GOAL_EXECUTION_TOOL_PARAMETERS } from "../../.tmp/unit/goal-execution-policy.js";
import { goalDefinitionFromDraft } from "../../.tmp/unit/goal-draft.js";
import { formatGoalExecutionConsent } from "../../.tmp/unit/goal-consent-summary.js";
import { goalHash, goalJson } from "../../.tmp/unit/goal-json.js";
const inputs = ["inert/PLAN.json", "inert/runner.py", "inert/offline.py"];
const outputs = ["inert/RESULTS.json", "inert/EVIDENCE.jsonl"];
const scope = [...inputs, ...outputs];
const declaration = () => ({ profile: "campaign-python-v1", imageId: `sha256:${"a".repeat(64)}`,
  planPath: inputs[0], runnerPath: inputs[1], offlineTestPath: inputs[2], paidApproval: "required",
  limits: { jobs: 1, jobTimeoutMs: 20000, memoryMiB: 128, pids: 32, scratchMiB: 8,
    inputBytes: 65536, outputBytes: 65536, campaignRequests: 8, outputTokensPerRequest: 256, campaignConcurrency: 1, trials: 1 } });
test("absent outputPaths preserves original declaration bytes/hash without defaults", () => {
  const original = declaration(), before = goalJson(original), parsed = parseGoalExecutionAuthority(original, scope);
  assert.equal(goalJson(parsed), before); assert.equal(goalHash(parsed), goalHash(original));
  assert.equal(Object.hasOwn(parsed, "outputPaths"), false);
  assert.equal(GOAL_EXECUTION_TOOL_PARAMETERS.required.includes("outputPaths"), false);
});
test("explicit output authority is an immutable ordered original W subset, not new write scope", () => {
  const input = { ...declaration(), mode: "offline-only", outputPaths: [...outputs] };
  const parsed = parseGoalExecutionAuthority(input, scope);
  assert.deepEqual(parsed.outputPaths, outputs); assert(Object.isFrozen(parsed.outputPaths));
  input.outputPaths.reverse(); assert.deepEqual(parsed.outputPaths, outputs);
  const reversed = parseGoalExecutionAuthority({ ...declaration(), outputPaths: [...outputs].reverse() }, scope);
  assert.deepEqual(reversed.outputPaths, [...outputs].reverse()); assert.notEqual(goalHash(parsed), goalHash(declaration()));
});
for (const [label, outputPaths, allowed] of [
  ["missing array", null, scope], ["empty", [], scope], ["foreign", ["outside.json"], scope],
  ["parent directory", ["inert"], scope], ["plan", [inputs[0]], scope], ["runner", [inputs[1]], scope],
  ["offline input", [inputs[2]], scope], ["duplicate", [outputs[0], outputs[0]], scope],
  ["case alias", ["inert/out", "INERT/OUT"], [...scope, "inert/out", "INERT/OUT"]],
  ["ancestor alias", ["inert/out", "inert/out/part"], [...scope, "inert/out", "inert/out/part"]],
  ["traversal", ["../out"], scope], ["non-string", [3], scope],
]) test(`explicit output authority refuses ${label}`, () => {
  assert.throws(() => parseGoalExecutionAuthority({ ...declaration(), outputPaths }, allowed));
});
test("output authority ownership refuses accessors/proxies without evaluating caller hooks", () => {
  let effects = 0;
  const getter = Object.defineProperty(declaration(), "outputPaths", { enumerable: true, get() { effects++; return outputs; } });
  const proxy = new Proxy([], { get() { effects++; throw Error("get"); }, ownKeys() { effects++; return []; } });
  assert.throws(() => parseGoalExecutionAuthority(getter, scope));
  assert.throws(() => parseGoalExecutionAuthority({ ...declaration(), outputPaths: proxy }, scope));
  assert.equal(effects, 0);
});
test("new declaration displays exact output scope and limits without minting a human decision", () => {
  const execution = { ...declaration(), mode: "offline-only", outputPaths: [...outputs] };
  const built = goalDefinitionFromDraft({ name: "inert-pub-data", objective: "INERT DATA only", changes: scope,
    checks: [{ kind: "rubric", statement: "inert" }], execution }, () => "missing");
  assert.deepEqual(built.definition.goal.authority.execution.outputPaths, outputs);
  const summary = formatGoalExecutionConsent({ definition: built.definition }, 180);
  assert.match(summary, /run records are written only to: /);
  for (const path of outputs) assert(summary.includes(path));
  assert.match(summary, /each file at most 8192 bytes/); assert.match(summary, /declared output budget/);
  assert.match(summary, /uncertain writes stop without replay/);
  assert.match(summary, /trials: offline only/);
  assert.equal(Object.hasOwn(built.definition.goal.authority.execution, "approved"), false);
});
