// Generic finite DATA only; no original Goal/receipt/admission/SDK/approval.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { encodeGoalNativeEvidenceData } from "../../.tmp/unit/goal-native-evidence-codec.js";
import { goalHash } from "../../.tmp/unit/goal-json.js";
import { assertGoalNativeAgentRequestOrder, encodeGoalNativeScoreInput } from "../../.tmp/unit/goal-execution-native-score.js";
const maximum = 1024 * 1024;
const sha = value => createHash("sha256").update(value).digest("hex");
function record(id, data) {
  const encoded = encodeGoalNativeEvidenceData(data, maximum);
  return { id, text: encoded.text, bytes: encoded.bytes, sha256: encoded.sha256 };
}
function input(order, dependent = true) {
  const plan = { schema: "goal-campaign-plan-v1", inputPaths: ["scorer.py"],
    profiles: [{ id: "p", provider: "inert", model: "DATA", effort: "low" }],
    cells: [{ id: "pair", task: "DATA", taskKind: "code", structure: "CP", repeats: 1,
      agents: [
        { id: "author", role: "author", profileId: "p", after: [], requests: 2, tokens: 40, tools: 0, seconds: 4 },
        { id: "critic", role: "critic", profileId: "p", after: dependent ? ["author"] : [], requests: 1, tokens: 20, tools: 0, seconds: 2 },
      ], requestsPerTrial: 3, tokensPerTrial: 60, toolsPerTrial: 0, secondsPerTrial: 6 }],
    protocol: { seed: "inert", trialOrder: ["pair-r1"], trialsPerJob: 1, concurrency: 1,
      scorerPath: "scorer.py", primaryScore: "primary", secondaryScore: "secondary", formatFailure: "zero",
      infrastructureFailure: "stop-unscored", dataDisclosure: "inert", tokenAccounting: "input-output-cache",
      unknown: "stop-without-retry", replay: "forbidden" } };
  const requests = order.map((agentId, index) => {
    const requestId = `request-${index}`, raw = record(`raw-${index}`, { inert: true });
    const { text: unused, ...view } = raw;
    const logical = record(requestId, { schema: "goal-offline-sdk-request-v1", requestId, trialId: "pair-r1", agentId,
      profileId: "p", outcome: "completed", syntheticOnly: true, scientificEligibility: "not-established", records: [view] });
    return { requestId, trialId: "pair-r1", agentId, profileId: "p", record: logical, records: [raw] };
  });
  return { schema: "goal-native-score-input-v1", offlineOnly: true, scientificEligibility: "not-established",
    operationId: "inert", candidateHash: sha("candidate"), captureHash: sha("capture"), profileHash: sha("profile"),
    planHash: goalHash(plan), nativePlanHash: sha("native"), protocolHash: sha("protocol"), scorerPath: "scorer.py",
    scorerSha256: sha("scorer"), formatFailure: "zero", plan,
    modelInputs: [{ id: "p", provider: "inert", model: "DATA", effort: "low", maxTokens: 256 }], requests };
}
test("DAG predecessor cannot continue after its dependent has begun", () => {
  assert.throws(() => encodeGoalNativeScoreInput(input(["author", "critic", "author"]), maximum), /AGENT_DEPENDENCY/);
});
test("predecessor can use multiple requests before its dependent begins", () => {
  assert.equal(encodeGoalNativeScoreInput(input(["author", "author", "critic"]), maximum).data.requests.length, 3);
});
test("request counts remain maxima, not mandatory work or extra request authority", () => {
  assert.equal(encodeGoalNativeScoreInput(input(["author", "critic"]), maximum).data.requests.length, 2);
});
test("independent agents may interleave without inventing a declared dependency", () => {
  assert.equal(encodeGoalNativeScoreInput(input(["author", "critic", "author"], false), maximum).data.requests.length, 3);
});
test("shared order gate refuses before a new inert reservation and retains request maxima", () => {
  const agents = input([]).plan.cells[0].agents.map(({ id, after }) => ({ id, after }));
  let reservations = 0;
  assert.throws(() => {
    assertGoalNativeAgentRequestOrder({ agents, requests: ["author", "critic", "author"] });
    reservations++;
  }, /AGENT_DEPENDENCY/);
  assert.equal(reservations, 0);
  for (const requests of [["author"], ["author", "critic"], ["author", "author", "critic"]])
    assert.doesNotThrow(() => assertGoalNativeAgentRequestOrder({ agents, requests }));
});
test("shared order gate keeps transitive predecessors closed and independent agents unconstrained", () => {
  const agents = [{ id: "a", after: [] }, { id: "b", after: ["a"] }, { id: "c", after: ["b"] }, { id: "d", after: [] }];
  assert.doesNotThrow(() => assertGoalNativeAgentRequestOrder({ agents, requests: ["a", "d", "a", "b", "d", "c", "d"] }));
  for (const requests of [["a", "b", "c", "a"], ["a", "b", "c", "b"], ["b"], ["a", "c"], ["foreign"]])
    assert.throws(() => assertGoalNativeAgentRequestOrder({ agents, requests }), /AGENT_DEPENDENCY/);
});
test("shared DATA gate rejects caller hooks, malformed census and excessive request arrays without effects", () => {
  let effects = 0;
  const getter = Object.defineProperty({}, "agents", { enumerable: true, get() { effects++; return []; } });
  const proxy = new Proxy({}, { get() { effects++; }, ownKeys() { effects++; return []; }, getPrototypeOf() { effects++; return null; } });
  for (const value of [getter, proxy, { agents: [], requests: [] },
    { agents: [{ id: "a", after: ["foreign"] }], requests: [] },
    { agents: [{ id: "a", after: [] }, { id: "a", after: [] }], requests: [] },
    { agents: [{ id: "a", after: [] }], requests: Array(4097).fill("a") }])
    assert.throws(() => assertGoalNativeAgentRequestOrder(value));
  assert.equal(effects, 0);
});
test("source: fixed production sdk-submit invokes the SAME gate before its request reservation and resource start", async () => {
  const source = await readFile(new URL("../../src/goal-execution-offline-driver.ts", import.meta.url), "utf8");
  const ast = ts.createSourceFile("driver.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const nodes = []; function visit(node) { nodes.push(node); ts.forEachChild(node, visit); } visit(ast);
  const branch = nodes.find(node => ts.isCaseClause(node) && ts.isStringLiteral(node.expression) && node.expression.text === "sdk-submit");
  assert(branch); const calls = []; function inspect(node) { if (ts.isCallExpression(node)) calls.push(node); ts.forEachChild(node, inspect); } inspect(branch);
  const gate = calls.find(node => node.expression.getText(ast) === "assertGoalNativeAgentRequestOrder");
  const reserve = calls.find(node => node.expression.getText(ast) === "requestRows.set");
  const start = calls.find(node => node.expression.getText(ast) === "completeRequest");
  assert(gate && reserve && start); assert(gate.pos < reserve.pos && reserve.pos < start.pos);
  assert.match(gate.getText(ast), /requestRows\.values\(\)/);
  assert.match(gate.getText(ast), /\.concat\(agentDecl\.id\)/);
});
