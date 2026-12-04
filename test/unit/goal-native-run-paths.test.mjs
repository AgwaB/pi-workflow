// Pure path DATA / negative original lifetime only. No fabricated Goal context.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { goalNativeRunPathData, workflowGoalNativeRunPaths } from "../../.tmp/unit/goal-native-run-paths.js";
import { goalWorkspacePathCheck } from "../../.tmp/unit/goal-workspace.js";

test("native run path DATA keeps stores and capture as disjoint sibling leaves", () => {
  const root = "/fixture/.pi/workflows/workflow-data-only", layout = goalNativeRunPathData(root, "paid-job-1");
  assert.ok(Object.isFrozen(layout));
  const paths = Object.values(layout);
  assert.equal(new Set(paths).size, 4);
  for (const path of paths) assert.equal(dirname(path), root);
  for (const a of paths) for (const b of paths) if (a !== b) assert.equal(a.startsWith(b + sep), false);
  assert.equal(layout.catalogRoot, root + "/goal-native-evidence-paid-job-1");
});
test("native run operation DATA changes only per-operation leaves, not controller identity", () => {
  const root = "/fixture/.pi/workflows/data-only", a = goalNativeRunPathData(root, "offline-1"), b = goalNativeRunPathData(root, "paid-job-1");
  assert.equal(a.controllerJournalRoot, b.controllerJournalRoot);
  for (const key of ["captureRoot", "requestEvidenceRoot", "catalogRoot"]) assert.notEqual(a[key], b[key]);
});
test("native run path DATA refuses traversal, unsupported IDs and noncanonical parents", () => {
  for (const id of ["", ".", "..", "a/b", "/a", "a\\b", "A", "x".repeat(65), "a\u0000b"])
    assert.throws(() => goalNativeRunPathData("/fixture/root", id), /exact run directory/);
  for (const root of ["relative", "/fixture/../root", "/fixture/", "/", null])
    assert.throws(() => goalNativeRunPathData(root, "paid-job-1"), /exact run directory/);
});
test("native .pi metadata is outside the admitted W/R/P path language", () => {
  for (const path of [".pi/workflows/data/goal-native-control", "any/.pi/file", ".PI/file"])
    assert.throws(() => goalWorkspacePathCheck(path), /protected/);
});
test("original native run selector rejects foreign/copy lifetime before any path authority", () => {
  for (const lifetime of [{}, Object.freeze({ rootRunId: "fixture", cwd: "/fixture" }), null])
    assert.throws(() => workflowGoalNativeRunPaths(lifetime, "paid-job-1"), /original host lifetime/);
});
test("native selector source derives original cwd/run ID, not caller labels", async () => {
  const source = await readFile(new URL("../../src/goal-workflow-runtime.ts", import.meta.url), "utf8");
  const start = source.indexOf("export function workflowGoalHostNativeRunDirectory(");
  assert.ok(start >= 0);
  const body = source.slice(start, source.indexOf("/** Original stable-ledger", start));
  assert.match(body, /workflowGoalHostExecutionContext\(handle\)/);
  assert.match(body, /goalWorkspacePathCheck\(path\)/);
  assert.match(body, /workflowRunDir\(resolve\(state\.binding\.cwd\), state\.owner\.rootRunId\)/);
});
