// Authored generic/negative/source checks only. No original Goal, lifetime,
// grant, peer, model H1, observation, actor permission or approval is fabricated.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";
import * as runtime from "../../.tmp/unit/goal-workflow-runtime.js";
import * as factory from "../../.tmp/unit/goal-execution-native-factory.js";
const root = new URL("../../src/", import.meta.url);
const texts = Object.fromEntries(await Promise.all(["goal-workflow-runtime.ts", "goal-execution-native-factory.ts", "goal-execution-offline-driver.ts"]
  .map(async name => [name, await readFile(new URL(name, root), "utf8")])));
const asts = Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)]));
function walk(node, predicate) { const found = []; const visit = n => { if (predicate(n)) found.push(n); ts.forEachChild(n, visit); }; visit(node); return found; }
function fn(file, name) { const list = asts[file].statements.filter(n => ts.isFunctionDeclaration(n) && n.name?.text === name); assert.equal(list.length, 1, name); return list[0]; }
function body(file, name) { return fn(file, name).getText(asts[file]); }

for (const name of ["prepareWorkflowGoalHostPostProducerVerifierPhase"]) {
  test(`${name} rejects unknown lifetime before source/metadata/generation coercion`, () => {
    let effects = 0;
    const hostile = new Proxy({}, { get() { effects++; throw Error("caller getter"); }, ownKeys() { effects++; throw Error("caller keys"); } });
    assert.throws(() => runtime[name]({}, hostile), /original host lifetime/);
    assert.equal(effects, 0);
  });
}
test("factory original evidence lookup cannot reserve a factory or authorize labels", () => {
  let effects = 0;
  const hostile = new Proxy({}, { get() { effects++; throw Error("caller getter"); }, ownKeys() { effects++; throw Error("caller keys"); } });
  assert.throws(() => factory.prepareWorkflowGoalNativeExecutionEvidence({}, hostile), /original host lifetime/);
  assert.equal(effects, 0);
  const code = body("goal-execution-native-factory.ts", "prepareWorkflowGoalNativeExecutionEvidence");
  assert(code.indexOf("assertWorkflowGoalHostLifetimeCurrent") < code.indexOf("nat(generation)"));
  assert.doesNotMatch(code, /reserveWorkflowGoalNativeFactory\(/);
  assert.match(code, /reservations\.get\(lifetime\)/);
});

test("native lease-held verifier entry consumes exact private templates, no source re-read or drain", () => {
  const file = "goal-workflow-runtime.ts", node = fn(file, "prepareWorkflowEngineGoalVerifiers"), ast = asts[file];
  const branch = walk(node, n => ts.isIfStatement(n) && n.expression.getText(ast).includes('mode === "offline-only"'))[0];
  assert(branch);
  const code = branch.thenStatement.getText(ast);
  assert.match(code, /verifierPhaseReady/);
  assert.match(code, /source !== entry\.settledResult!\.sources\[index\]/);
  assert.match(code, /requests: \[\.\.\.phase\.requests\]/);
  assert.match(code, /dynamic: structuredClone\(phase\.dynamic\)/);
  assert.doesNotMatch(code, /readRunRecord\(|readCompiledWorkflow\(|\.drain\(|captureWorkflowGoalVerifierSourceEvidence\(|buildWorkflowEngineGoalVerifiers\(/);
  assert.match(node.getText(ast), /return buildWorkflowEngineGoalVerifiers\(input, prepared, generation, sources\)/);
});

test("original verifier scope construction is coalesced in its fixed post-release source phase", () => {
  const code = body("goal-workflow-runtime.ts", "prepareWorkflowGoalHostPostProducerVerifierPhase");
  assert.match(code, /if \(entry\.verifierPhase\) return entry\.verifierPhase/);
  assert.match(code, /entry\.verifierPhase = Promise\.resolve\(\)\.then/);
  assert.match(code, /settleWorkflowGoalHostPostProducerGeneration\(lifetime, generation\)/);
  assert.match(code, /buildWorkflowEngineGoalVerifiers\(guard\.preparation\(state\.prepared\), state\.prepared, generation, settled\.sources\)/);
  assert.match(code, /entry\.verifierPhaseReady = true/);
  assert.match(code, /entry\.refused = true/);
  assert.doesNotMatch(code, /createGoalRequestBudget|startAfterLease\(|captureNativeSdkHostObservation|\.stop\(/);
});

test("factory's second source item is staged only after the original job has settled", () => {
  const text = texts["goal-execution-native-factory.ts"];
  assert.match(text, /job\.phase === "settled" && previous\.jobSucceeded \? verifierSources\(previous\) : job/);
  assert.match(text, /id: `verifier-sources-\$\{entry\.generation\}`/);
  assert.match(text, /await prepareWorkflowGoalHostPostProducerVerifierPhase\(lifetime, entry\.generation\)/);
  assert.match(text, /queue\.observe\(`verifier-sources-\$\{generation\}`\)\?\.phase !== "settled"/);
  assert.doesNotMatch(text, /\.startAfterLease\s*\(/);
  const ast = asts["goal-execution-native-factory.ts"];
  const retire = walk(ast, n => ts.isFunctionDeclaration(n) && n.name?.text === "stopOwned")[0];
  assert(retire);
  assert.doesNotMatch(retire.getText(ast), /verifierPhase|prepareWorkflowGoalHostPostProducerVerifierPhase/);
});

test("original store index is charged/published before Core returns its actual index commitment", () => {
  const text = texts["goal-execution-offline-driver.ts"];
  const summary = text.indexOf('const receipt = await put("summary"');
  const index = text.indexOf('const index = completed ? await put("index"', summary);
  const closed = text.indexOf("await close();", index);
  const output = text.indexOf('indexHash: index.view.sha256', closed);
  assert(summary > 0 && index > summary && closed > index && output > closed);
  assert.match(text.slice(index, closed), /records: \[\.\.\.run\.receipts\.values\(\)\]\.map\(value => value\.view\)/);
  assert.match(text.slice(index, closed), /scientificEligibility: "not-established"/);
});

test("subject snapshot is actual Core/index/receipt data, never a caller-supplied factory", () => {
  const text = texts["goal-execution-native-factory.ts"];
  assert.match(text, /data\.indexHash !== requiredRecords\[1\]\.sha256/);
  assert.match(text, /data\.evidenceHash !== requiredRecords\[0\]\.sha256/);
  assert.match(text, /\["summary", "index", "description", "docker"\]/);
  assert.match(text, /await pageWorkflowGoalOfflineEvidence\(lifetime, entry\.operationId, recordId, offset\)/);
  assert.match(text, /record\.sha256 !== page\.sha256 \|\| record\.bytes !== page\.totalBytes/);
  assert.match(text, /schema: "goal-native-execution-evidence-read-v1"/);
});

test("immutable verifier subject cannot omit or replace original native commitments", () => {
  const code = body("goal-workflow-runtime.ts", "originalGoalVerifierExecutionEvidence");
  assert.match(code, /snapshot\.executionEvidence === undefined \|\|/);
  assert.match(code, /workflowDefinitionFingerprint\(snapshot\.executionEvidence\) !== workflowDefinitionFingerprint\(actual\.snapshot\)/);
  const source = body("goal-workflow-runtime.ts", "assertWorkflowGoalOriginalSource");
  assert.match(source, /if \(!stopping\) originalGoalVerifierExecutionEvidence\(prepared, snapshot\)/);
  const build = body("goal-workflow-runtime.ts", "buildWorkflowEngineGoalVerifiers");
  assert.match(build, /executionEvidence: executionEvidence\.snapshot/);
  assert.match(build, /if \(executionEvidence && !sourceEvidence\) throw/);
});

test("actor DATA port is attached only through the original private verifier source evidence", () => {
  const text = texts["goal-workflow-runtime.ts"];
  assert.match(text, /capturedBinding\.discriminator === "verifier" && capturedBinding\.sourceEvidence\.executionEvidence/);
  assert.match(text, /executionEvidence: capturedBinding\.sourceEvidence\.executionEvidence/);
  assert.match(text, /const executionEvidence = snapshot\.executionEvidence && originalGoalVerifierExecutionEvidence\(prepared, snapshot\)!\.binding/);
  assert.match(text, /verifierExecutionEvidenceBindings\.set\(executionEvidence/);
  assert.match(body("goal-workflow-runtime.ts", "verifierSourceEvidenceRegistryMatches"), /issued\.prepared === prepared && issued\.generation === evidence\.producerGeneration/);
  assert.match(body("goal-workflow-runtime.ts", "verifierSourceEvidenceMatchesTemplate"), /evidence\.executionEvidence === captured\.executionEvidence/);
  assert.match(text, /These DATA pages cannot satisfy required W\/R source-file reads/);
  assert.match(text, /Synthetic SDK results do not complete the paid scientific comparison/);
});

// PC-1 structural regressions only: never fabricate an original child/lifetime.
test("PC1 native source checks derive a private original post-producer guard after evidence validation", () => {
  const file = "goal-workflow-runtime.ts", node = fn(file, "assertWorkflowGoalOriginalSource"), ast = asts[file];
  const guard = walk(node, n => ts.isVariableDeclaration(n) && n.name.getText(ast) === "postProducer")[0];
  assert.ok(guard, "native child validation must not fall back to the retired producer input");
  const code = guard.getText(ast);
  assert.match(code, /!stopping && engine\.preview\.definition\.goal\.authority\.execution\?\.mode === "offline-only"/);
  assert.match(code, /makeGoalHostPostProducerGuard\(hostLifetimesByAdmission\.get\(prepared\)!, snapshot\.generation\)/);
  assert(node.getText(ast).indexOf("originalGoalVerifierExecutionEvidence(prepared, snapshot)") < guard.getStart(ast) - node.getStart(ast));
});
test("PC1 child source observation uses the retained family guard, not its original lease-bound input", () => {
  const code = body("goal-workflow-runtime.ts", "assertWorkflowGoalOriginalSource");
  assert.match(code, /else if \(postProducer\)/);
  assert.match(code, /await postProducer\.observe\(\(\) => readCompiledWorkflow\(input\.cwd, producerRun\.runId\)\)/);
  assert.match(code, /await assertGoalChildObservation\(child, producerRun, producerCompiled, postProducer\)/);
  assert.match(code, /if \(stopping\) await assertGoalChildBinding\(child, input, producerRun, undefined, false, undefined, true\)/);
  assert.match(code, /else await assertWorkflowGoalChildCurrent\(child, producerRun\)/, "legacy path remains unchanged");
});
test("PC1 host-candidate source reobservation carries the same private guard into nested child checks", () => {
  const file = "goal-workflow-runtime.ts", node = fn(file, "assertWorkflowGoalOriginalSource"), ast = asts[file];
  const calls = walk(node, n => ts.isCallExpression(n) && n.expression.getText(ast) === "observeOwnedWorkflowGoalCandidate");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].arguments.map(n => n.getText(ast)), ["input", "prepared", "producerRun", "producer", "stopping", "postProducer"]);
  const observer = body(file, "observeOwnedWorkflowGoalCandidate");
  assert.equal((observer.match(/await assertGoalChildObservation\(binding\.child, run, compiled, postProducer\)/g) ?? []).length, 2);
});
