import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildGoalWorkerRequest } from "../../.tmp/unit/goal-workflow-generated-template.js";
import { parseGoalWorkflowSpec } from "../../.tmp/unit/goal-workflow-schema.js";
import * as runtime from "../../.tmp/unit/goal-workflow-runtime.js";
import { registerGoalCandidateTools } from "../../.tmp/unit/workflow-goal-workspace-tools.js";

// A real Haiku smoke copied the prose notation cursor:"" literally and sent the
// two-character value '""'. Instructions must never present that notation.
const literalNotation = /cursor:\s*\\?"\\?"/;

function codingTemplate() {
  const definition = parseGoalWorkflowSpec({
    schemaVersion: 1,
    defaults: { maxRuntimeMs: 12345 },
    goal: {
      objective: "Produce the captured child result",
      criteria: [{ id: "ready", verifier: {
        kind: "deterministic", producerId: "json-exact-value-v1", target: "artifact",
        subject: { artifact: "control", path: "$.result", resultSlot: "result" },
        config: { comparison: "canonical-json-equality", expected: { ready: true } },
      } }],
      authority: { allowedPaths: ["input.txt"], protectedPaths: [], allowedEffects: ["candidate-write", "read", "verify"] },
      nesting: { maxDepth: 3 },
    },
  });
  return JSON.stringify(buildGoalWorkerRequest({ definition, request: "edit input", id: "result", prompt: "Proposed work: edit" }));
}

function readTool() {
  const tools = new Map();
  registerGoalCandidateTools({ registerTool(tool) { tools.set(tool.name, tool); }, setActiveTools() {}, on() {} },
    { tools: ["goal_candidate_read", "goal_candidate_write"] });
  return tools.get("goal_candidate_read");
}

test("coder template shows an omitted-cursor first read, never cursor:\"\" notation", () => {
  const text = codingTemplate();
  assert.doesNotMatch(text, literalNotation);
  assert.match(text, /first page of a path, omit cursor/);
  assert.match(text, /\{\\"path\\":\\"input\.txt\\"\}/, "shows an omitted-cursor example on an admitted path");
});

test("goal_candidate_read schema keeps cursor optional and documents omission for the first page", () => {
  const tool = readTool();
  assert.deepEqual(tool.parameters.required, ["path"]);
  const cursor = tool.parameters.properties.cursor;
  assert.equal(cursor.type, "string");
  assert.doesNotMatch(cursor.description, literalNotation);
  assert.doesNotMatch(tool.description, literalNotation);
  assert.match(cursor.description, /first page.*omit cursor/i);
  assert.match(tool.description, /first page.*omit cursor/i);
});

test("verifier and runtime prompt sources no longer use the cursor:\"\" notation", () => {
  for (const file of ["goal-workflow-commands.js", "goal-workflow-generated-template.js", "goal-workflow-runtime.js", "workflow-goal-workspace-tools.js"])
    assert.doesNotMatch(readFileSync(new URL(`../../.tmp/unit/${file}`, import.meta.url), "utf8"), literalNotation, file);
});

function sourceProgress() {
  assert.equal(typeof runtime.createGoalCandidateSourceProgress, "function", "source progress is testable");
  return runtime.createGoalCandidateSourceProgress();
}
const actionable = error =>
  /omit cursor on the first read/i.test(error.message) &&
  /exact nextCursor returned by the previous goal_candidate_read/.test(error.message);

test("first source read without cursor starts at the beginning; explicit empty cursor still restarts", () => {
  const progress = sourceProgress();
  assert.equal(progress.resolve("work/PLAN.json", undefined), undefined);
  assert.equal(progress.resolve("work/PLAN.json", ""), undefined);
});

test("malformed or invented first cursors stay rejected with actionable guidance", () => {
  const progress = sourceProgress();
  for (const cursor of ['""', "''", "forged", " "]) {
    assert.throws(() => progress.resolve("work/PLAN.json", cursor), error =>
      /Goal candidate source cursor lacks original host progress/.test(error.message) && actionable(error));
  }
  assert.throws(() => progress.resolve("work/PLAN.json", '""'), /quote characters/);
});

test("cursors that diverge from acknowledged progress stay rejected with actionable guidance", () => {
  const progress = sourceProgress();
  const digest = "a".repeat(64);
  progress.settle({ path: "work/PLAN.json", cursor: null, nextCursor: "host-1", eof: false,
    expectedDigest: digest, sourceDigest: digest, returnedBytes: 10, returnedLines: 1, evidenceRef: "e1" });
  assert.equal(progress.resolve("work/PLAN.json", undefined), "host-1");
  assert.equal(progress.resolve("work/PLAN.json", "host-1"), "host-1");
  for (const cursor of ['""', "forged"])
    assert.throws(() => progress.resolve("work/PLAN.json", cursor), error =>
      /Goal candidate source cursor changed from original host progress/.test(error.message) && actionable(error));
});

test("workspace host cursor rejection carries the same actionable guidance", () => {
  const text = readFileSync(new URL("../../.tmp/unit/goal-workspace-host.js", import.meta.url), "utf8");
  assert.match(text, /Goal source cursor is foreign, stale, or malformed\. Omit cursor on the first read of a path; afterwards pass only the exact nextCursor returned by the previous goal_candidate_read\./);
});
