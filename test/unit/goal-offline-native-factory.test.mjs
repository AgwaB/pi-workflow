// Generic DATA and negative/static checks ONLY. No original Goal, admission,
// lifetime, grant, capture, peer, budget, UI or paid qualification is fabricated.
// Parent must build the scoped output before running this file. Nothing here
// executes Docker, an SDK Realm, metadata worker, auth store or real networking.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveWorkflowGoalNativeFactory } from "../../.tmp/unit/goal-execution-native-factory.js";
import { parseWorkflowGoalOfflineContextText, runWorkflowGoalOfflineDriver,
  workflowGoalOfflineExecutionProfile, readWorkflowGoalOfflineEvidence,
  pageWorkflowGoalOfflineEvidence, workflowGoalOfflineEvidenceRecords,
  WORKFLOW_GOAL_OFFLINE_TECHNICAL_PROFILE } from "../../.tmp/unit/goal-execution-offline-driver.js";
import { encodeGoalNativeEvidenceData } from "../../.tmp/unit/goal-native-evidence-codec.js";
import { openGoalNativeEvidenceStore } from "../../.tmp/unit/goal-native-evidence-store.js";
import { goalJson } from "../../.tmp/unit/goal-json.js";
import ts from "typescript";
import { assertGoalSdkDeclaredNumericWireOptions } from "../../.tmp/unit/goal-execution-sdk-strict-wire.js";
import { GOAL_SDK_DEFAULT_LIMITS } from "../../.tmp/unit/goal-execution-sdk-realm.js";
import { projectGoalSdkObservationWire, goalSdkObservationResponseData } from "../../.tmp/unit/goal-execution-sdk-observation.js";

const source = name => readFile(new URL(`../../src/${name}`, import.meta.url), "utf8");
const context = value => parseWorkflowGoalOfflineContextText(value, 256 * 1024);

// Evaluate only the actual source-derived synthetic response callback with
// generic SDK DTOs. These stand-ins are NOT a Goal/factory/SDK provenance proof.
async function syntheticCallback() {
  const text = await source("goal-execution-offline-driver.ts");
  const ast = ts.createSourceFile("offline.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const methods = [];
  const visit = node => { if (ts.isMethodDeclaration(node) && node.name.getText(ast) === "onFetch") methods.push(node); ts.forEachChild(node, visit); };
  visit(ast); assert.equal(methods.length, 1);
  const js = ts.transpileModule(`({${methods[0].getText(ast)}})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText.trim().replace(/;$/, "");
  const request = { model: { id: "synthetic-callback-data-only", name: "Generic DATA only", api: "openai-codex-responses",
    provider: "openai-codex", baseUrl: "https://chatgpt.com/backend-api", reasoning: false, input: ["text"],
    cost: { input: 0.125, output: 1.25, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 4096 },
    context: { messages: [] }, options: { maxTokens: 256, temperature: 0.35, transport: "sse", maxRetries: 0, disableContinuation: true, cacheRetention: "none" } };
  return new Function("binding", "effect", "deadline", "assets", "projectGoalSdkObservationWire", "goalSdkObservationResponseData",
    "assertGoalSdkDeclaredNumericWireOptions", "sdkRequest", "realmLimits", "fail", `let wire; return ${js}.onFetch;`)(
      { model: request.model }, () => {}, Infinity, { assertCurrent() {} }, projectGoalSdkObservationWire, goalSdkObservationResponseData,
      assertGoalSdkDeclaredNumericWireOptions, request, GOAL_SDK_DEFAULT_LIMITS, code => { throw Error(code); });
}
const syntheticWire = body => ({ url: "https://chatgpt.com/backend-api/codex/responses", method: "POST", redirect: "error",
  headers: [["content-type", "application/json"]], bodyBase64: Buffer.from(JSON.stringify(body)).toString("base64") });

test("source-derived synthetic callback refuses an omitted declared cap before response", async () => {
  const callback = await syntheticCallback();
  assert.throws(() => callback(syntheticWire({ temperature: 0.35 }), new AbortController().signal), /GOAL_SDK_DECLARED_NUMERIC_WIRE_REFUSED/);
});

test("source-derived synthetic callback refuses changed declared temperature before response", async () => {
  const callback = await syntheticCallback();
  assert.throws(() => callback(syntheticWire({ max_output_tokens: 256, temperature: 0.7 }), new AbortController().signal), /GOAL_SDK_DECLARED_NUMERIC_WIRE_REFUSED/);
});

test("source-derived synthetic callback keeps a matching numeric DATA response synthetic", async () => {
  const callback = await syntheticCallback();
  const response = callback(syntheticWire({ max_output_tokens: 256, temperature: 0.35 }), new AbortController().signal);
  assert(response instanceof Response); assert.equal(response.status, 200);
  assert((await response.text()).includes("SDK SYNTHETIC OBSERVATION ONLY"));
});

test("source-derived numeric admission refuses exhausted token counters before another submit", async () => {
  const text = await source("goal-execution-offline-driver.ts");
  const ast = ts.createSourceFile("offline.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const nodes = [];
  const visit = n => { if (ts.isIfStatement(n) && n.thenStatement.getText(ast).includes('fail("ABSOLUTE_REQUEST_CAP_OR_DEADLINE")')) nodes.push(n); ts.forEachChild(n, visit); };
  visit(ast); assert.equal(nodes.length, 1);
  const deny = new Function("trial", "agent", `const now=1,deadline=100,cell={requestsPerTrial:10,tokensPerTrial:8},agentDecl={requests:10,tokens:5},geometry={totals:{requests:100}},declared={campaignRequests:100},totalRequests=0,nextRequest=0;return ${nodes[0].expression.getText(ast)};`);
  assert.equal(deny({ requests: 0, tokens: 0 }, { requests: 0, tokens: 0 }), false);
  assert.equal(deny({ requests: 0, tokens: 8 }, { requests: 0, tokens: 0 }), true);
  assert.equal(deny({ requests: 0, tokens: 0 }, { requests: 0, tokens: 5 }), true);
});

test("source: signed-zero declaration refuses before metadata DTO normalization", async () => {
  const text = await source("goal-execution-offline-driver.ts");
  const start = text.indexOf("const bindings = nativePlan.modelInputs.map");
  const deny = text.indexOf("Object.is(input.temperature, -0)", start);
  const project = text.indexOf("inspectGoalSdkHostMetadata", start);
  assert(deny > start && deny < project);
});

test("source-derived DATA-store owner is operation scoped without releasing a used owner slot", async () => {
  const text = await source("goal-execution-offline-driver.ts");
  const ast = ts.createSourceFile("offline.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const owners = [];
  const visit = n => {
    if (ts.isCallExpression(n) && n.expression.getText(ast) === "openGoalNativeEvidenceStore") {
      assert(ts.isObjectLiteralExpression(n.arguments[0]));
      const owner = n.arguments[0].properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(ast) === "owner");
      assert(owner); owners.push(owner.initializer.getText(ast));
    }
    ts.forEachChild(n, visit);
  };
  visit(ast); assert.equal(owners.length, 1);
  // Generic DATA owners ONLY: never passed to a real Goal/driver/authority API.
  const select = new Function("lifetime", "run", `return ${owners[0]};`);
  const sharedData = {}, firstOperationData = {}, secondOperationData = {};
  const root = await realpath(await mkdtemp(join(tmpdir(), "gx-operation-data-")));
  const stores = [];
  const options = (name, data) => ({ root: join(root, name), owner: select(sharedData, data), ownerId: "DATA-owner",
    epoch: 0, maximumRecords: 2, maximumRecordBytes: 1024, maximumTotalBytes: 2048 });
  try {
    const first = await openGoalNativeEvidenceStore(options("first", firstOperationData)); stores.push(first);
    const a = await first.put("one", '{"value":1}'); await first.close();
    assert.equal(await first.read(a), '{"value":1}');
    const second = await openGoalNativeEvidenceStore(options("second", secondOperationData)); stores.push(second);
    const b = await second.put("two", '{"value":2}');
    assert.equal(await second.read(b), '{"value":2}');
    await assert.rejects(openGoalNativeEvidenceStore(options("no-reopen", firstOperationData)), /owner cannot reopen/);
    assert.equal(await second.read(b), '{"value":2}');
  } finally {
    await Promise.allSettled(stores.map(store => store.close()));
    console.log("Retained generic DATA owner fixture (not a Goal):", root);
  }
});

test("factory/profile refuse lifetime labels before allocating original ownership", () => {
  const labels = Object.freeze({ rootRunId: "not-an-original-lifetime" });
  assert.throws(() => reserveWorkflowGoalNativeFactory(labels), /original|lifetime|host/i);
  assert.throws(() => workflowGoalOfflineExecutionProfile(labels), /original|lifetime|host/i);
});

test("fixed driver checks original lifetime before reading any supplied options", async () => {
  let reads = 0;
  const hostile = new Proxy({}, { ownKeys() { reads++; throw new Error("must not reflect"); },
    get() { reads++; throw new Error("must not access"); } });
  await assert.rejects(runWorkflowGoalOfflineDriver({}, hostile), /original|lifetime|host/i);
  assert.equal(reads, 0);
});

test("evidence IDs, hashes and copied labels never replace genuine lifetime custody", async () => {
  await assert.rejects(readWorkflowGoalOfflineEvidence({}, "offline-generation-1", "summary"), /original|lifetime|host/i);
  await assert.rejects(pageWorkflowGoalOfflineEvidence({}, "offline-generation-1", "sdk-1", 0), /original|lifetime|host/i);
  assert.throws(() => workflowGoalOfflineEvidenceRecords({}, "offline-generation-1"), /original|lifetime|host/i);
});

test("context DATA retains fractions and negative zero without relaxing integer authority JSON", () => {
  const text = '{"messages":[{"role":"user","content":"offline DATA","timestamp":-0}],"tools":[],"systemPrompt":"fraction 0.35"}';
  const parsed = context(text);
  assert.ok(Object.is(parsed.messages[0].timestamp, -0));
  assert.equal(encodeGoalNativeEvidenceData(parsed, 4096).text, text);
  assert.ok(Object.isFrozen(parsed));
  assert.ok(Object.isFrozen(parsed.messages));
  const fractional = context('{"messages":[{"role":"user","content":"x","timestamp":0.35}]}');
  assert.equal(fractional.messages[0].timestamp, 0.35);
  assert.throws(() => goalJson({ value: 0.35 }), /non-data/i);
  assert.throws(() => goalJson({ value: -0 }), /non-data/i);
});

test("context decoder rejects duplicate and escaped-alias keys at every depth", () => {
  for (const text of [
    '{"messages":[],"messages":[]}',
    '{"messages":[],"mess\\u0061ges":[]}',
    '{"messages":[{"role":"user","content":"x","content":"y"}]}',
    '{"messages":[{"role":"user","content":"x","con\\u0074ent":"y"}]}',
    '{"messages":[],"__proto__":{}}',
    '{"messages":[{"constructor":"x"}]}',
  ]) assert.throws(() => context(text), /DUPLICATE|ALIASED|NONCANONICAL|non-DATA/i);
});

test("context decoder rejects unbounded, nonfinite, malformed and lossy UTF-8 DATA", () => {
  for (const text of [
    '{"messages":[],"unknown":1}', '{"messages":null}', '{"messages":[]} trailing',
    '{"messages":[1e999]}', '{"messages":["\\ud800"]}', '{"messages":["\ud800"]}',
    ' {"messages":[]}', '{"messages": [ ]}', '{"messages":[],}', "null", "[]",
  ]) assert.throws(() => context(text));
  assert.throws(() => parseWorkflowGoalOfflineContextText('{"messages":[]}', 1));
  assert.throws(() => parseWorkflowGoalOfflineContextText('{"messages":[]}', -0));
  assert.throws(() => parseWorkflowGoalOfflineContextText('{"messages":[]}', 256 * 1024 + 1));
  assert.throws(() => context('{"messages":[' + '['.repeat(30) + '0' + ']'.repeat(30) + ']}'), /COMPLEXITY/);
});

test("technical offline choices are explicit, frozen engineering DATA only", () => {
  const p = WORKFLOW_GOAL_OFFLINE_TECHNICAL_PROFILE;
  assert.ok(Object.isFrozen(p));
  assert.equal(p.sdkVersion, "1.5.2");
  assert.equal(p.pendingRequests, 1);
  assert.equal(p.contextChunkBytes, 2048);
  assert.equal(p.resultPageBytes, 2048);
  assert.equal(p.supportedAgentTools, 0);
  assert.equal(p.dockerExecutable, "/usr/local/bin/docker");
  assert.equal(p.scientificEligibility, "not-established");
  assert.equal(p.finalHandshake, "request-final-then-bridge-final-frame");
  assert.equal(p.network, "fixed-private-synthetic-SSE-only");
});

test("source: synchronous factory stages fixed work but never calls the release observer", async () => {
  const text = await source("goal-execution-native-factory.ts");
  assert.match(text, /export function reserveWorkflowGoalNativeFactory\(lifetime:/);
  assert.doesNotMatch(text, /export async function reserveWorkflowGoalNativeFactory/);
  assert.match(text, /reservations\.set\(lifetime, reserved\)/);
  assert.match(text, /createGoalHostWorkQueue\(\{ lifetime, stopOwned \}\)/);
  assert.match(text, /queue\.stage\(\{ id: goalHostGenerationWorkId\(identity\.generation\)/);
  assert.doesNotMatch(text, /\.startAfterLease\s*\(/);
  const settle = text.indexOf("const settled = await settleWorkflowGoalHostPostProducerGeneration");
  const plan = text.indexOf("const originalPlan = await readWorkflowGoalExecutionPlan", settle);
  const submit = text.indexOf("await originalController.execute(submission)", plan);
  assert.ok(settle > 0 && plan > settle && submit > plan);
  assert.match(text, /entry\.sources = settled\.sources/);
  assert.match(text, /queue\.observe\(goalHostGenerationWorkId\(generation\)\)\?\.phase !== "settled"/);
  assert.match(text, /bindOwnedCleanup\(cleanup\)/);
  assert.doesNotMatch(text, /controller\.stop\(|originalController\.stop\(|queue\.stop\(|await controllerOpening/);
});

test("source: fixed production path has no credential, paid, remote transport or injected Docker port", async () => {
  const text = await source("goal-execution-offline-driver.ts");
  assert.match(text, /assertGoalExecutionDriverGrantCurrent\(grant, lifetime, 0, request\.operationId/);
  assert.match(text, /\) !== "offline"/);
  assert.match(text, /mode !== "offline-only"/);
  assert.match(text, /allowedEffects\.includes\("execute-offline"\)/);
  assert.match(text, /const dockerExecutable = await realpath\(T\.dockerExecutable\)/);
  assert.match(text, /homedir\(\), "\.docker\/run\/docker\.sock"/);
  assert.match(text, /entryPath: context\.execution\.offlineTestPath/);
  assert.match(text, /docker = runGoalDockerJob\(\{/);
  assert.match(text, /imageId: context\.execution\.imageId/);
  assert.doesNotMatch(text, /resolveWorkflowGoalSdkCredential\s*\(|getAvailable\s*\(|new Models\s*\(|assertPaidAuthority\s*\(/);
  assert.doesNotMatch(text, /(?:globalThis\.)fetch\s*\(|https\.request\s*\(|spawnDocker\s*\(|createGoalRequestBudget\s*\(/);
  assert.match(text, /return new Response\(goalSdkObservationResponseData/);
  assert.match(text, /installationRoot: sdkSource\.installationRoot/);
});

test("source: private metadata uses only generated file-backed static catalog imports after grant", async () => {
  const text = await source("goal-execution-offline-driver.ts");
  assert.match(text, /dist\/models\.generated\.js/);
  assert.match(text, /MODEL_SOURCE_SHA256 = "[a-f0-9]{64}"/);
  assert.match(text, /writeMetadataRuntime\(metadataPath, metadataText\)/);
  assert.match(text, /new Worker\(pathToFileURL\(metadataPath\), \{ execArgv: \[\], env: \{\}/);
  assert.match(text, /await metadata\("record"\)/);
  assert.match(text, /await metadata\("enforce", modelRecord\.proof\)/);
  assert.doesNotMatch(text, /eval:\s*true/);
  assert.doesNotMatch(text, /^import .* from ["'][^"']*(?:pi-ai|models\.generated)["']/m);
});

test("source: owned terminal SDK publication precedes currentness and retirement joins only resource chains", async () => {
  const text = await source("goal-execution-offline-driver.ts");
  const start = text.indexOf("const terminal = realm.result.then");
  const register = text.indexOf("realmPublications.add(terminal)", start);
  const awaitResult = text.indexOf("await terminal", register);
  const current = text.indexOf("live(); realm.assertSourceCurrent()", awaitResult);
  assert(start > 0 && register > start && awaitResult > register && current > awaitResult);
  assert(text.slice(start, register).includes("raw, true)"));
  assert.match(text, /Promise\.allSettled\(\[\.\.\.workerResults, \.\.\.terminations, \.\.\.realmPublications/);
  assert.doesNotMatch(text, /await completeRequest\(|Promise\.allSettled\([^;]*completeRequest|await .*revokeWorkflowGoalHostLifetime/);
  assert.doesNotMatch(text, /if \(ownedStoppedResult\) \{ if \(closing\)/);
});

test("source: async protocol is closed, reserves IDs before yielding, and rereads opaque result receipts", async () => {
  const text = await source("goal-execution-offline-driver.ts");
  for (const command of ["describe-page", "context-begin", "context-chunk", "sdk-submit", "sdk-status", "sdk-page", "final"])
    assert.ok(text.includes(`case "${command}":`));
  assert.match(text, /own\(frame\.payload, \["command", "trialId", "agentId", "contextSha256"\]\)/);
  assert.match(text, /own\(frame\.payload, \["command", "requestId", "offset"\]\)/);
  assert.match(text, /const requestId = `sdk-\$\{\+\+nextRequest\}`/);
  assert.match(text, /pending = true; readyContext = undefined/);
  assert.match(text, /void completeRequest\(/);
  assert.doesNotMatch(text, /await completeRequest\(/);
  assert.match(text, /pageGoalNativeEvidenceData\(await store!\.read\(row\.receipt\)/);
  assert.match(text, /deadline: Math\.min\(jobDeadline, now \+ cell\.secondsPerTrial \* 1000\)/);
  assert.match(text, /deadline: Math\.min\(trial\.deadline, now \+ agentDecl\.seconds \* 1000\)/);
  assert.match(text, /row\.state = "failed"; failed = true; control\.abort\(\)/);
  assert.match(text, /allCoverage\(\)/);
  assert.match(text, /own\(result\.bridge\?\.finalPayload, \["command"\]\)\.command === "final"/);
  assert.match(text, /const completed = exactFinal/);
  assert.match(text, /truncated/);
  assert.match(text, /TOTAL_OUTPUT_OVERFLOW/);
});
