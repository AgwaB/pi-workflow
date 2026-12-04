// Original APIs' negative boundaries and source composition only. No fake Goal,
// lifetime, peer, original Core receipt, human Run, SDK or publication authority.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import * as runtime from "../../.tmp/unit/goal-workflow-runtime.js";
import * as factory from "../../.tmp/unit/goal-execution-native-factory.js";
const sources = Object.fromEntries(await Promise.all(["goal-workflow-runtime", "goal-execution-native-factory", "goal-execution-offline-driver"].map(async name => {
  const text = await readFile(new URL(`../../src/${name}.ts`, import.meta.url), "utf8");
  return [name, ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)];
})));
function nodes(root, match) { const found = []; function walk(node) { if (match(node)) found.push(node); ts.forEachChild(node, walk); } walk(root); return found; }
function body(file, name) { const ast = sources[file], fn = nodes(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === name)[0]; assert(fn, name); return fn.getText(ast); }
function identifiers(file, name) { const ast = sources[file], fn = nodes(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === name)[0]; return nodes(fn, ts.isIdentifier).map(node => node.text); }
for (const [name, owner] of [["workflowGoalHostPostProducerPublication", runtime], ["workflowGoalHostPostProducerVerifierSources", runtime], ["assertWorkflowGoalNativePublicationStart", factory]]) {
  test(`${name}: unknown lifetime rejected before generation/caller hooks`, () => {
    let effects = 0;
    const hostile = new Proxy({}, { get() { effects++; throw Error("get"); }, ownKeys() { effects++; throw Error("keys"); }, getPrototypeOf() { effects++; throw Error("prototype"); } });
    for (const lifetime of [{}, Object.freeze({}), hostile, null, undefined, "serialized source hash"])
      assert.throws(() => owner[name](lifetime, hostile), /original host lifetime/);
    assert.equal(effects, 0);
  });
}
test("source: original publication starts from a settled private Core job, never caller DATA", () => {
  const code = body("goal-workflow-runtime", "publishWorkflowGoalHostOutputs").replace(/\s+/g, " ");
  assert.match(code, /assertWorkflowGoalHostPostProducerGenerationCurrent\(lifetime, generation\)/);
  assert.match(code, /if \(entry\.publicationPhase\) return entry\.publicationPhase/);
  assert.match(code, /entry\.publicationPhase = Promise\.resolve\(\)\.then/);
  assert.match(code, /context\.allowedEffects\.includes\("candidate-write"\)/);
  assert.match(code, /prepareWorkflowGoalNativeExecutionEvidence\(lifetime, generation\)\.snapshot/);
  assert.match(code, /assertWorkflowGoalNativePublicationStart\(lifetime, generation\)/);
  assert.match(code, /actual\.sha256 !== expected\.sha256/);
  assert.match(code, /readWorkflowGoalOfflineEvidence\(lifetime, original\.operationId, recordId\)/);
  assert.match(code, /context\.readPaths\.includes\(path\)/);
  assert.match(code, /definition\.protectedPaths\.includes\(path\)/);
  assert.match(code, /plan\.inputPaths\.includes\(path\)/);
  assert.match(code, /maximumFileBytes: 8192/);
  assert(code.indexOf("prepareGoalNativePublicationOutputs(") < code.indexOf("const resource = workspace.publishExecutionOutput("));
  assert.match(code, /goalHash\(before\) !== candidateHash/);
  assert.match(code, /goalHash\(target\.value\)/);
  assert.match(code, /workspace\.publishExecutionOutput\(output\.path, candidateHash, beforeDigest, output\.content, owned\.guard\)/);
});
test("source: cleanup joins actual file resources, fences UNKNOWN and pins one original host guard", () => {
  const code = body("goal-workflow-runtime", "goalHostPublicationResources").replace(/\s+/g, " ");
  assert.match(code, /assertWorkflowGoalHostLifetimeCurrent\(lifetime\); const state/);
  assert.match(code, /if \(state\.publication\) return state\.publication/);
  assert.match(code, /assertWorkflowGoalHostPostProducerGenerationCurrent\(lifetime, owned\.active\.generation\)/);
  assert.doesNotMatch(identifiers("goal-workflow-runtime", "goalHostPublicationResources").join(" "), /assertWorkflowGoalNativePublicationStart/);
  assert.match(code, /state\.fences\.add/);
  assert.match(code, /owned\.retired = true; owned\.active = undefined/);
  assert.match(code, /Promise\.allSettled\(\[\.\.\.owned\.resources\]\)/);
  assert.match(code, /owned\.uncertain \|\| results\.some/);
  assert.doesNotMatch(identifiers("goal-workflow-runtime", "goalHostPublicationResources").join(" "), /publicationPhase|verifierPhase|settlement|publishWorkflowGoalHostOutputs|revokeGoalHostLifetime/);
  const publication = body("goal-workflow-runtime", "publishWorkflowGoalHostOutputs").replace(/\s+/g, " ");
  assert.match(publication, /owned\.resources\.add\(resource\)/);
  assert.match(publication, /attempt\.state = "unknown"; owned\.uncertain = true/);
  assert.match(publication, /const after = await resource;.*attempt\.state = "known"; attempt\.afterCandidateHash = goalHash\(after\); owned\.guard\.assertLive\(\)/);
  assert.match(publication, /entry\.refused = true; void revokeGoalHostLifetime\(state\)/);
});
test("source: original input snapshot is retained; actual post-publication sources feed the verifier", () => {
  const publication = body("goal-workflow-runtime", "publishWorkflowGoalHostOutputs").replace(/\s+/g, " ");
  assert.match(publication, /inputCandidateHash: original\.candidateHash/);
  assert.match(publication, /entry\.publicationEvidence = freezeData/);
  assert.match(publication, /entry\.publishedSources = await observeGoalHostPostProducerSources/);
  assert.doesNotMatch(publication, /entry\.settledResult\s*=/);
  const collect = body("goal-workflow-runtime", "observeGoalHostPostProducerSources");
  assert.match(collect, /observeOwnedWorkflowGoalCandidate/); assert.match(collect, /assertGoalChildObservation/);
  const prepare = body("goal-workflow-runtime", "prepareWorkflowGoalHostPostProducerVerifierPhase").replace(/\s+/g, " ");
  assert.match(prepare, /const original = await settleWorkflowGoalHostPostProducerGeneration/);
  assert.match(prepare, /await publishWorkflowGoalHostOutputs\(lifetime, generation\)/);
  assert.match(prepare, /Object\.freeze\(\{ \.\.\.original, sources: publishedSources \}\)/);
  assert.match(prepare, /buildWorkflowEngineGoalVerifiers\(guard\.preparation\(state\.prepared\), state\.prepared, generation, settled\.sources\)/);
  const source = sources["goal-execution-native-factory"].text.replace(/\s+/g, " ");
  assert.match(source, /entry\.sources = workflowGoalHostPostProducerVerifierSources\(lifetime, entry\.generation\)/);
  assert.match(source, /const publication = workflowGoalHostPostProducerPublication\(lifetime, entry\.generation\)/);
});
test("source: verifier materialization retains identity against private published sources, never stale pre-execution objects", () => {
  const ast = sources["goal-workflow-runtime"], consumer = nodes(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === "prepareWorkflowEngineGoalVerifiers")[0];
  const routing = nodes(consumer, node => ts.isIfStatement(node) && node.expression.getText(ast).includes("execution?.outputPaths"))[0];
  assert(routing, "explicit original output scope selects its own private identity contract");
  const published = routing.thenStatement.getText(ast).replace(/\s+/g, " ");
  assert.match(published, /!entry\.publicationEvidence/);
  assert.match(published, /!entry\.publishedSources/);
  assert.match(published, /sources\.length !== entry\.publishedSources\.length/);
  assert.match(published, /sources\.some\(\(source, index\) => source !== entry\.publishedSources!\[index\]\)/);
  assert.doesNotMatch(published, /entry\.settledResult!\.sources\[index\]/);
  const legacy = routing.elseStatement.getText(ast).replace(/\s+/g, " ");
  assert.match(legacy, /entry\.publicationEvidence \|\| entry\.publishedSources/);
  assert.match(legacy, /source !== entry\.settledResult!\.sources\[index\]/);
  assert.match(consumer.getText(ast), /!entry\.settledResult/); // Original execution/source custody remains required.
});
test("source: declared output scope requires safe mapping BEFORE SDK/store/Docker, while absence never publishes", () => {
  const source = sources["goal-execution-offline-driver"].text;
  const check = source.indexOf("const publication = parseGoalNativeOutputPublication(protocol.publication)");
  assert(check >= 0 && check < source.indexOf("collectGoalSdkPublicPackageRoots({") && check < source.indexOf("storeOpening = openGoalNativeEvidenceStore"));
  assert.match(source, /context\.protectedPaths\.includes\(output\.path\)/);
  assert.match(source, /captured\.manifest\.files\.some\(file => file\.path === output\.path\)/);
  assert.match(source, /EXPLICIT_WHOLE_SAFE_PUBLICATION_REQUIRED/);
  assert.match(source, /if \(outputPaths\)/);
  assert.match(source, /else if \(protocol\.publication !== undefined\) fail\("PUBLICATION_WITHOUT_OUTPUT_AUTHORITY"\)/);
  const prepare = body("goal-workflow-runtime", "prepareWorkflowGoalHostPostProducerVerifierPhase").replace(/\s+/g, " ");
  assert.match(prepare, /execution\.outputPaths \? await publishWorkflowGoalHostOutputs\(lifetime, generation\) : original\.sources/);
  const getter = body("goal-workflow-runtime", "workflowGoalHostPostProducerVerifierSources").replace(/\s+/g, " ");
  assert.match(getter, /execution\.outputPaths/);
  assert.match(getter, /return entry\.publishedSources/);
  assert.match(getter, /return entry\.settledResult\.sources/);
});
