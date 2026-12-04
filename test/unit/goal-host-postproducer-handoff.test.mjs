// Negative API references, source structure and isolated PURE projections only.
// No original Goal/lifetime/admission/caller/grant/approval is manufactured.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";
import * as runtime from "../../.tmp/unit/goal-workflow-runtime.js";
import { createWorkflowGoalExecutionController } from "../../.tmp/unit/goal-execution-controller.js";
const text = await readFile(new URL("../../src/goal-workflow-runtime.ts", import.meta.url), "utf8");
const source = ts.createSourceFile("runtime.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const functions = new Map(source.statements.filter(ts.isFunctionDeclaration).map(x => [x.name?.text, x]));
function fn(name) { assert(functions.has(name), name); return functions.get(name); }
function walk(root, predicate) { const result = []; const visit = n => { if (predicate(n)) result.push(n); ts.forEachChild(n, visit); }; visit(root); return result; }

// Only three side-effect-free product projection functions are evaluated, with
// a stand-in deterministic DATA serializer, not any original host/issuer state.
const projectionNames = ["goalRootMaterializationRecord", "goalPostProducerTaskProjection", "goalPostProducerRootProjection"];
const projectionJS = ts.transpileModule(projectionNames.map(name => fn(name).getText(source)).join("\n"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const projections = new Function("workflowDefinitionFingerprint", projectionJS +
  "\nreturn {task:goalPostProducerTaskProjection,root:goalPostProducerRootProjection};")(JSON.stringify);
function dataFixture() {
  const completed = id => ({ taskId: id, specId: id, status: "completed", lastMessage: "known result" });
  const policy = { taskId: "policy", specId: "policy", status: "running", lastMessage: "waiting", goal: { state: "engine:running" },
    goalRoot: { definitionFingerprint: "definition", generations: [{ generation: 0, plannerSpecId: "planner",
      workerControllerSpecId: "controller", planFingerprint: "plan", slots: { result: "worker" } }] } };
  return { policy, run: { cwd: "/inert-projection", runId: "projection-only", tasks: [policy, completed("planner"), completed("worker")] },
    compiled: { tasks: [{ id: "policy" }, { id: "planner" }, { id: "worker" }] } };
}

test("pure projection: non-authoritative text mentioning UNKNOWN does not invent uncertainty", () => {
  const task = { taskId: "data-only", status: "completed", lastMessage: "all known" };
  const known = projections.task(task);
  task.lastMessage = "Preserved prior UNKNOWN records without retry; current result is known";
  assert.equal(projections.task(task), known);
  task.goalRequestUsageIncomplete = true;
  assert.throws(() => projections.task(task));
});

test("pure projection: non-authoritative policy text is not an UNKNOWN state transition", () => {
  const f = dataFixture(), known = projections.root(f.run, f.compiled, "policy");
  f.policy.lastMessage = "Offline policy preserves UNKNOWN and never replays it";
  assert.equal(projections.root(f.run, f.compiled, "policy"), known);
  f.policy.goal.state = "engine:unknown";
  assert.throws(() => projections.root(f.run, f.compiled, "policy"));
});

test("pure projection: legitimate policy/watcher/verifier progression is not producer drift", () => {
  const f = dataFixture(), known = projections.root(f.run, f.compiled, "policy");
  f.policy.status = "pending"; f.policy.dependsOn = ["verifier"];
  f.policy.goalRoot.generations[0].verifiers = { check: "verifier" };
  f.run.tasks.push({ taskId: "verifier", specId: "verifier", status: "running" });
  f.compiled.tasks.push({ id: "verifier" });
  assert.equal(projections.root(f.run, f.compiled, "policy"), known);
  f.run.tasks.find(x => x.specId === "worker").lastMessage = "updated display";
  assert.equal(projections.root(f.run, f.compiled, "policy"), known);
  f.compiled.tasks.find(x => x.id === "worker").prompt = "changed producer";
  assert.notEqual(projections.root(f.run, f.compiled, "policy"), known);
});

test("pure projection: producer identity, slots and terminal state remain strict", () => {
  const f = dataFixture(), known = projections.root(f.run, f.compiled, "policy");
  f.run.tasks.find(x => x.specId === "worker").taskId = "replacement";
  assert.notEqual(projections.root(f.run, f.compiled, "policy"), known);
  f.policy.goalRoot.generations[0].slots.result = "missing";
  assert.throws(() => projections.root(f.run, f.compiled, "policy"));
  const b = dataFixture(); b.run.tasks.find(x => x.specId === "worker").status = "running";
  assert.throws(() => projections.root(b.run, b.compiled, "policy"));
});

test("unknown lifetime rejects before generation coercion or source/controller effects", async () => {
  let effects = 0;
  const hostile = new Proxy({}, { get() { effects++; throw Error("caller getter"); }, ownKeys() { effects++; throw Error("caller keys"); } });
  for (const life of [{}, Object.freeze({}), hostile, null, undefined, "source hash"]) {
    assert.throws(() => runtime.assertWorkflowGoalHostPostProducerGenerationCurrent(life, hostile), /original host lifetime/);
    assert.throws(() => runtime.settleWorkflowGoalHostPostProducerGeneration(life, hostile), /original host lifetime/);
  }
  assert.equal(effects, 0);
});

test("forged admission cannot invoke caller scheduler or source callbacks during capture", () => {
  let effects = 0;
  const hostile = new Proxy({}, { get() { effects++; throw Error("caller getter"); }, ownKeys() { effects++; throw Error("caller keys"); } });
  assert.throws(() => runtime.captureWorkflowGoalHostPostProducerGeneration(hostile, {}, hostile, hostile));
  assert.equal(effects, 0);
});

test("controller owned-cleanup observer is not callable without original lifetime", () => {
  let effects = 0;
  assert.throws(() => createWorkflowGoalExecutionController({ lifetime: {}, bindOwnedCleanup() { effects++; } }), /original host lifetime/);
  assert.equal(effects, 0);
});

test("capture is synchronous and retains only initial-host lifetime-backed preparations", () => {
  const capture = fn("captureWorkflowGoalHostPostProducerGeneration");
  assert(!capture.modifiers?.some(x => x.kind === ts.SyntaxKind.AsyncKeyword));
  assert.equal(walk(capture, ts.isAwaitExpression).length, 0);
  const body = capture.getText(source);
  assert.doesNotMatch(body, /await |readRunRecord\(|readCompiledWorkflow\(|\.drain\(|\.settledRequestCount\(/);
  assert.match(body, /host: original\.host, stopSignal: state\.controller\.signal/);
  assert.doesNotMatch(body, /assertCurrent: input\.assertCurrent|stopSignal: input\.stopSignal/);
  assert.match(body, /postProducerGenerations\.set/);
  assert.match(body, /engine\.budget !== state\.engine\.budget/);
});

test("offlease settlement coalesces and reuses whole original family coverage", () => {
  const body = fn("settleWorkflowGoalHostPostProducerGeneration").getText(source);
  assert.match(body, /if \(entry\.settlement\) return entry\.settlement/);
  assert.match(body, /entry\.settlement = Promise\.resolve\(\)\.then/);
  assert.match(body, /settledWorkflowGoalRequests\(input, state\.prepared, run, compiled, undefined, guard\)/);
  assert.match(body, /observeOwnedWorkflowGoalCandidate/);
  assert.match(body, /assertGoalChildObservation/);
  assert.match(body, /entry\.refused = true/);
  assert.doesNotMatch(body, /createGoalRequestBudget|createGoalExecutionSession|startAfterLease|\.advance\(/);
});

test("source-derived constructor continuation cannot open DATA resources after retirement", async () => {
  const body = await readFile(new URL("../../src/goal-execution-controller.ts", import.meta.url), "utf8");
  const constructor = body.indexOf("const constructing = Promise.resolve().then(async () => {");
  const before = body.indexOf("await current();", constructor);
  const opening = body.indexOf("storeOpening = openGoalExecutionStore", before);
  assert(constructor > 0 && before > constructor && opening > before);
  // Evaluate only the product's pre-resource await/check prefix with an ordinary
  // DATA lifecycle. No controller, Goal, lifetime or session is constructed.
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const prefix = new AsyncFunction("current", "live", "constructDataResource", body.slice(before, opening) + "constructDataResource();");
  let retired = false, opened = 0;
  const live = () => { if (retired) throw Error("DATA resource already retired"); };
  const current = async () => { await Promise.resolve(); live(); queueMicrotask(() => { retired = true; }); };
  await assert.rejects(prefix(current, live, () => { opened++; }), /already retired/);
  assert.equal(opened, 0);
});

test("controller publishes the existing raw owned drain after identity reservation", async () => {
  const body = await readFile(new URL("../../src/goal-execution-controller.ts", import.meta.url), "utf8");
  const reserve = body.indexOf("controllers.set(lifetime, constructing)");
  const observe = body.indexOf("bindOwnedCleanup?.(retireOwned)");
  assert(reserve >= 0 && observe > reserve);
  assert.match(body, /bindWorkflowGoalHostLifetimeFence\(lifetime, retireOwned\)/);
  assert.doesNotMatch(body, /bindOwnedCleanup\?\.\((?:constructing|.*\.stop|revokeWorkflowGoalHostLifetime)/);
});
