// Source wiring regressions only. These do not manufacture an original Goal,
// successful physical lease release, user decision, driver grant or execution.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";
const text = await readFile(new URL("../../src/engine.ts", import.meta.url), "utf8");
const source = ts.createSourceFile("engine.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
function nodes(root, predicate) {
  const result = [];
  function visit(node) { if (predicate(node)) result.push(node); ts.forEachChild(node, visit); }
  visit(root); return result;
}
const calls = (root, name) => nodes(root, node => ts.isCallExpression(node) && node.expression.getText(source) === name);
const nativeBranches = nodes(source, node => ts.isIfStatement(node) && node.expression.getText(source) === "nativeExecution");

test("production offline branch uses one fixed factory and never the NONAUTHORITY probe", () => {
  assert.equal(nativeBranches.length, 1);
  const branch = nativeBranches[0].thenStatement;
  assert.equal(calls(branch, "captureWorkflowGoalHostPostProducerGeneration").length, 1);
  assert.equal(calls(branch, "reserveWorkflowGoalNativeFactory").length, 1);
  assert.equal(calls(branch, "nativeFactory.stageGeneration").length, 1);
  assert.equal(calls(branch, "assertWorkflowGoalPostProducerRequestsSettled").length, 0);
  assert.equal(calls(branch, "observeWorkflowGoalCandidate").length, 0);
  assert.equal(calls(branch, "settledWorkflowGoalChildRequests").length, 0);
  assert.doesNotMatch(branch.getText(source), /originalHostWorkProbe|onGoalPostProducerWork|createGoalExecutionSession|stopOwned:\s*async/);
  assert.match(branch.getText(source), /live\.admissions\.get\(compiledTask\.id\) !== prepared/);
  assert.match(branch.getText(source), /live\.host !== policyInput\.host/);
});

test("original capture and factory/queue reservation precede the branch's first await", () => {
  const branch = nativeBranches[0].thenStatement;
  const capture = calls(branch, "captureWorkflowGoalHostPostProducerGeneration")[0];
  const reserve = calls(branch, "reserveWorkflowGoalNativeFactory")[0];
  const awaits = nodes(branch, ts.isAwaitExpression);
  assert(awaits.length > 0);
  assert(capture.getStart(source) < reserve.getStart(source));
  assert(reserve.getStart(source) < awaits[0].getStart(source));
  const body = branch.getText(source);
  assert(body.indexOf("assertScheduleLeaseActive(leaseSignal)") < body.indexOf("captureWorkflowGoalHostPostProducerGeneration"));
  assert(body.indexOf("policyInput.stopSignal.throwIfAborted()") < body.indexOf("captureWorkflowGoalHostPostProducerGeneration"));
  assert(body.indexOf("live.hostWork?.has(compiledTask.id)") < body.indexOf("reserveWorkflowGoalNativeFactory"));
  assert.match(body, /hostStartHolds/);
  assert.match(body, /group\.add\(queue\.holdStarts\(\)\)/);
  assert.match(body, /registerWorkflowStopFence/);
  assert.match(body, /lifetimeSignal\.addEventListener\("abort", unregister/);
  assert.match(body, /if \(lifetimeSignal\.aborted\) unregister\(\)/);
});

test("long native work starts only in the successful physical-release observers", () => {
  const startsIn = root => nodes(root, node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "startAfterLease");
  const owners = ["scheduleRun", "submitWorkflowGoalHumanReview"];
  assert.equal(startsIn(source).length, owners.length, "no kickoff outside the two original lease owners");
  for (const name of owners) {
    const functions = nodes(source, node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.equal(functions.length, 1, name);
    const owner = functions[0];
    const starts = startsIn(owner);
    assert.equal(starts.length, 1, `${name} owns exactly one kickoff`);
    const call = starts[0];
    const enclosingLease = calls(owner, "withRunLease").find(node => node.arguments.length >= 4 &&
      call.getStart(source) >= node.arguments[3].getStart(source) && call.end <= node.arguments[3].end);
    assert(enclosingLease, `${name}: kickoff must be within actual fourth-argument physical release observer`);
    const observer = enclosingLease.arguments[3];
    assert(ts.isArrowFunction(observer));
    assert(!observer.modifiers?.some(x => x.kind === ts.SyntaxKind.AsyncKeyword));
    assert(call.getStart(source) > enclosingLease.arguments[2].end, "kickoff is not the lease-held work callback");
    const body = observer.getText(source);
    assert(body.includes('liveGoalPolicyAdmissions.get(`${resolve(cwd)}\\0${runId}`)?.hostWork?.values()'));
    const returns = nodes(observer.body, ts.isReturnStatement);
    assert.equal(returns.length, 1, "the synchronous observer explicitly returns only undefined");
    assert.equal(returns[0].expression?.getText(source), "undefined");
    if (name === "scheduleRun") {
      const consumeWake = body.indexOf("consumeWake");
      assert(consumeWake >= 0 && consumeWake < body.indexOf("startAfterLease"), "scheduler consumes the observed wake before kickoff");
    }
  }
});

test("ordinary source collection and the old probe cannot run as production fallbacks", () => {
  const guarded = nodes(source, node => ts.isIfStatement(node) && node.expression.getText(source) === "!nativeExecution");
  const collectors = guarded.filter(node => calls(node.thenStatement, "observeWorkflowGoalCandidate").length > 0);
  assert.equal(collectors.length, 2, "both admitted-child and local original collection are separate legacy branches");
  const probeBranches = nodes(source, node => ts.isIfStatement(node) &&
    node.expression.getText(source).startsWith("!nativeExecution && generation &&"));
  assert.equal(probeBranches.length, 1);
  assert.equal(calls(probeBranches[0].thenStatement, "assertWorkflowGoalPostProducerRequestsSettled").length, 1);
  assert.match(probeBranches[0].getText(source), /originalHostWorkProbe/);
  assert.match(probeBranches[0].getText(source), /stopOwned: async \(\) => \{\}/);
});

test("native waiting uses existing scheduler wake/state rather than model polling or a new generation", () => {
  const body = nativeBranches[0].thenStatement.getText(source);
  assert.match(body, /task\.status = "running"; task\.statusDetail = "goal_host_work_waiting"/);
  assert.match(body, /await writeRunRecord\(cwd, run\)/);
  assert.match(body, /await nativeFactory\.queue\.stop\(\)/);
  assert.match(body, /outsideRunLeaseContext\(\(\) => watchRun\(cwd, run\.runId, options\)\)/);
  assert.match(body, /return false/);
  assert.doesNotMatch(body, /runDynamicAgentRequest|runWorkflowSpec|createGoalRequestBudget|createGoalSdkRealm|setTimeout|setInterval/);
  assert.match(body, /nativeFactory\.sources\(handoff\.generation\)/);
});
