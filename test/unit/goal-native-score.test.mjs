// Inert finite DATA only. No original Goal/lifetime/grant/receipt/peer/SDK or approval.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { encodeGoalNativeEvidenceData } from "../../.tmp/unit/goal-native-evidence-codec.js";
import { goalHash } from "../../.tmp/unit/goal-json.js";
import { encodeGoalNativeScoreInput, parseGoalNativeScoreDataText, validateGoalNativeScoreOutput } from "../../.tmp/unit/goal-execution-native-score.js";
const max = 1024 * 1024;
const sha = text => createHash("sha256").update(text).digest("hex");
const clone = value => JSON.parse(JSON.stringify(value));
const text = value => encodeGoalNativeEvidenceData(value, max).text;
const record = (id, value) => { const raw = text(value); return { id, text: raw, bytes: Buffer.byteLength(raw), sha256: sha(raw) }; };
function fixture(policy = "zero") {
  const plan = { schema: "goal-campaign-plan-v1", inputPaths: ["scoring.py"],
    profiles: [{ id: "profile-a", provider: "inert", model: "DATA-model", effort: "low" }],
    cells: [{ id: "single", task: "DATA-code", taskKind: "code", structure: "S0", repeats: 2,
      agents: [{ id: "one", role: "worker", profileId: "profile-a", after: [], requests: 2, tokens: 40, tools: 0, seconds: 4 }],
      requestsPerTrial: 2, tokensPerTrial: 40, toolsPerTrial: 0, secondsPerTrial: 4 },
    { id: "pair", task: "DATA-research", taskKind: "research", structure: "CP", repeats: 1,
      agents: ["author", "critic"].map((id, i) => ({ id, role: id, profileId: "profile-a", after: i ? ["author"] : [], requests: 1, tokens: 20, tools: 0, seconds: 2 })),
      requestsPerTrial: 2, tokensPerTrial: 40, toolsPerTrial: 0, secondsPerTrial: 4 }],
    protocol: { seed: "inert-data", trialOrder: ["single-r2", "pair-r1", "single-r1"], trialsPerJob: 3, concurrency: 1,
      scorerPath: "scoring.py", primaryScore: "owner-primary", secondaryScore: "owner-secondary", formatFailure: policy,
      infrastructureFailure: "stop-unscored", dataDisclosure: "inert-test-only", tokenAccounting: "input-output-cache", unknown: "stop-without-retry", replay: "forbidden" } };
  const assignments = [["single-r2", "one"], ["pair-r1", "author"], ["pair-r1", "critic"], ["single-r1", "one"]];
  const requests = assignments.map(([trialId, agentId], i) => {
    const requestId = `request-${i}`, raw = record(`raw-${i}`, { fraction: 0.125, negativeZero: -0, syntheticOnly: true });
    const { text: _text, ...view } = raw;
    const logical = record(requestId, { schema: "goal-offline-sdk-request-v1", requestId, trialId, agentId, profileId: "profile-a",
      outcome: "completed", syntheticOnly: true, scientificEligibility: "not-established", records: [view], message: { text: "INERT DATA" } });
    return { requestId, trialId, agentId, profileId: "profile-a", record: logical, records: [raw] };
  });
  return { schema: "goal-native-score-input-v1", offlineOnly: true, scientificEligibility: "not-established", operationId: "inert-operation",
    candidateHash: sha("candidate DATA"), captureHash: sha("capture DATA"), profileHash: sha("profile DATA"), planHash: goalHash(plan), nativePlanHash: sha("native DATA"),
    protocolHash: sha("protocol DATA"), scorerPath: "scoring.py", scorerSha256: sha("scorer DATA"), formatFailure: policy,
    plan, modelInputs: [{ id: "profile-a", provider: "inert", model: "DATA-model", effort: "low", maxTokens: 256, temperature: 0.35 }], requests };
}
function output(input, policy = input.data.formatFailure) {
  return { schema: "goal-native-score-data-v1", inputSha256: input.sha256, primaryScore: "owner-primary", secondaryScore: "owner-secondary", formatFailure: policy,
    trials: input.data.plan.protocol.trialOrder.map(id => ({ id, outcome: "scored", primary: 0.375, secondary: -0,
      agents: (id.startsWith("single") ? ["one"] : ["author", "critic"]).map(agent => ({ id: agent, profileId: "profile-a",
        requestIds: input.data.requests.filter(request => request.trialId === id && request.agentId === agent).map(request => request.requestId) })), details: { note: "INERT DATA" } })) };
}

test("closed whole-table DATA preserves declared order, raw fractions/-0 and supplied score values", () => {
  const data = fixture(), input = encodeGoalNativeScoreInput(data, max);
  assert.equal(input.sha256, sha(input.text));
  assert.equal(input.bytes, Buffer.byteLength(input.text));
  assert.equal(input.data.planHash, goalHash(data.plan));
  assert.equal(input.data.modelInputs[0].temperature, 0.35);
  assert.equal(input.data.requests[0].records[0].text, '{"fraction":0.125,"negativeZero":-0,"syntheticOnly":true}');
  assert(Object.isFrozen(input.data.requests));
  const scored = validateGoalNativeScoreOutput(text(output(input)), input, max);
  assert.deepEqual(scored.trials.map(row => row.id), data.plan.protocol.trialOrder);
  assert.equal(scored.trials[0].primary, 0.375);
  assert(Object.is(scored.trials[0].secondary, -0));
  assert(Object.isFrozen(scored.trials));
});

test("finite decoder accepts inert whitespace/numeric spelling but preserves numeric -0 and reserved DATA keys", () => {
  const data = parseGoalNativeScoreDataText(' { "x": -0.0, "cost": 1.25e-3, "constructor": "DATA", "__proto__": {"x":1} } ', max);
  assert(Object.is(data.x, -0)); assert.equal(data.cost, 0.00125);
  assert.equal(data.constructor, "DATA"); assert.equal(Object.hasOwn(data, "__proto__"), true);
  assert.equal(Object.getPrototypeOf(data), Object.prototype);
});
for (const [label, value] of [
  ["duplicate", '{"x":1,"x":2}'], ["escaped duplicate", '{"x":1,"\\u0078":2}'],
  ["non-finite", '{"x":1e999}'], ["nan", '{"x":NaN}'], ["trailing", '{} false'], ["BOM", '\ufeff{}'],
  ["lone decoded surrogate", '{"x":"\\ud800"}'], ["raw surrogate", '"\ud800"'], ["trailing comma", '[1,]'],
  ["missing", ''], ["sparse", '[,]'], ["depth", '['.repeat(66) + '0' + ']'.repeat(66)],
]) test(`finite decoder refuses ${label}`, () => assert.throws(() => parseGoalNativeScoreDataText(value, max)));

test("decoder and encoder deny coercion/proxies/getters before effects, without authority JSON widening", () => {
  let effects = 0;
  const proxy = new Proxy({}, { get() { effects++; throw Error("get"); }, ownKeys() { effects++; throw Error("keys"); }, getPrototypeOf() { effects++; throw Error("prototype"); } });
  const getter = Object.defineProperty({}, "schema", { enumerable: true, get() { effects++; return "bad"; } });
  for (const value of [proxy, getter]) assert.throws(() => encodeGoalNativeScoreInput(value, max));
  for (const value of [proxy, { toString() { effects++; return "{}"; } }]) assert.throws(() => parseGoalNativeScoreDataText(value, max));
  for (const cap of [-0, 0, -1, 1.5, Infinity, NaN, 64 * 1024 * 1024 + 1]) assert.throws(() => encodeGoalNativeScoreInput(proxy, cap));
  assert.equal(effects, 0);
});

test("output input-envelope getters/proxies never execute", () => {
  let effects = 0; const input = encodeGoalNativeScoreInput(fixture(), max);
  const getter = Object.defineProperty({ ...input }, "data", { enumerable: true, get() { effects++; return input.data; } });
  const proxy = new Proxy(input, { get() { effects++; throw Error("get"); }, ownKeys() { effects++; throw Error("keys"); }, getPrototypeOf() { effects++; throw Error("prototype"); } });
  for (const bad of [getter, proxy]) assert.throws(() => validateGoalNativeScoreOutput("{}", bad, max));
  assert.equal(effects, 0);
});

for (const [label, mutate] of [
  ["input commitment", d => { d.planHash = sha("other"); }], ["scorer path", d => { d.scorerPath = "other.py"; }],
  ["profile omission", d => { d.modelInputs = []; }], ["model substitution", d => { d.modelInputs[0].model = "OTHER"; }],
  ["effort substitution", d => { d.modelInputs[0].effort = "max"; }], ["missing explicit cap", d => { delete d.modelInputs[0].maxTokens; }],
  ["normalized temperature", d => { d.modelInputs[0].temperature = -0; }], ["unknown schema field", d => { d.extra = true; }],
  ["trial omission", d => { d.requests.pop(); }], ["agent omission", d => { d.requests.splice(2, 1); }],
  ["extra request identity", d => { d.requests.push(clone(d.requests[0])); }],
  ["trial order", d => { [d.requests[0], d.requests[3]] = [d.requests[3], d.requests[0]]; }],
  ["DAG order", d => { [d.requests[1], d.requests[2]] = [d.requests[2], d.requests[1]]; }],
  ["raw bytes", d => { d.requests[0].records[0].bytes++; }], ["raw hash", d => { d.requests[0].records[0].sha256 = sha("other"); }],
  ["raw variant omission", d => { d.requests[0].records = []; }],
  ["logical data", d => { d.requests[0].record = record(d.requests[0].requestId, { outcome: "unknown" }); }],
  ["format policy", d => { d.formatFailure = "unscored"; }],
]) test(`whole input refuses ${label}`, () => { const data = fixture(); mutate(data); assert.throws(() => encodeGoalNativeScoreInput(data, max)); });

for (const [label, mutate] of [
  ["omitted trial", d => { d.trials.pop(); }], ["extra trial", d => { d.trials.push(clone(d.trials[0])); }],
  ["trial order", d => { d.trials.reverse(); }], ["agent omission", d => { d.trials[1].agents.pop(); }],
  ["agent order", d => { d.trials[1].agents.reverse(); }], ["request omission", d => { d.trials[0].agents[0].requestIds = []; }],
  ["foreign request", d => { d.trials[0].agents[0].requestIds = ["foreign"]; }],
  ["foreign input", d => { d.inputSha256 = sha("other"); }], ["primary name", d => { d.primaryScore = "invented"; }],
  ["policy", d => { d.formatFailure = "unscored"; }], ["self-certified eligibility", d => { d.scientificEligibility = "passed"; }],
  ["fake infra success", d => { d.trials[0].outcome = "infrastructure-failed"; }],
  ["null scored", d => { d.trials[0].primary = null; }], ["unknown field", d => { d.trials[0].average = 1; }],
]) test(`whole output refuses ${label}`, () => { const input = encodeGoalNativeScoreInput(fixture(), max), data = output(input); mutate(data); assert.throws(() => validateGoalNativeScoreOutput(text(data), input, max)); });

test("declared zero/unscored format failures are explicit; no fallback formula, repair or negative-zero normalization", () => {
  for (const policy of ["zero", "unscored"]) {
    const input = encodeGoalNativeScoreInput(fixture(policy), max), data = output(input);
    data.trials[0] = { ...data.trials[0], outcome: "format-failed", primary: policy === "zero" ? 0 : null, secondary: policy === "zero" ? 0 : null };
    assert.equal(validateGoalNativeScoreOutput(text(data), input, max).trials[0].outcome, "format-failed");
    data.trials[0].primary = policy === "zero" ? -0 : 0;
    assert.throws(() => validateGoalNativeScoreOutput(text(data), input, max));
  }
});
test("an intact DATA commitment or copied envelope does not claim original execution or success", () => {
  const input = encodeGoalNativeScoreInput(fixture(), max);
  assert.equal(input.data.offlineOnly, true); assert.equal(input.data.scientificEligibility, "not-established");
  const corrupted = { ...input, text: input.text + " " };
  assert.throws(() => validateGoalNativeScoreOutput(text(output(input)), corrupted, max));
  assert.throws(() => validateGoalNativeScoreOutput(text(output(input)), input, 20));
});

test("input and scorer-output caps are independent, without reducing either declared bound", () => {
  const data = fixture(), request = data.requests[0];
  const payload = JSON.parse(request.record.text); payload.message = { text: "x".repeat(16000) };
  request.record = record(request.requestId, payload);
  const input = encodeGoalNativeScoreInput(data, max), scoredText = text(output(input));
  assert(input.bytes > 16000 && Buffer.byteLength(scoredText) < 4096);
  assert.equal(validateGoalNativeScoreOutput(scoredText, input, 4096).trials.length, 3);
});

test("source: fixed original driver selects actual scorer constructor, original receipts and full-table validation", async () => {
  const source = await readFile(new URL("../../src/goal-execution-offline-driver.ts", import.meta.url), "utf8");
  const ast = ts.createSourceFile("driver.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS), found = [];
  function visit(node) { found.push(node); ts.forEachChild(node, visit); } visit(ast);
  const binding = found.find(n => ts.isImportSpecifier(n) && n.name.text === "runGoalDockerJob");
  assert.equal(binding.propertyName.text, "runGoalDockerScoredJob");
  const calls = found.filter(n => ts.isCallExpression(n) && n.expression.getText(ast) === "runGoalDockerJob");
  assert.equal(calls.length, 1); assert.equal(calls[0].arguments.length, 1, "no injected production transport");
  const code = source.replace(/\s+/g, " ");
  assert.match(code, /case "scoring-prepare":/); assert.match(code, /case "scoring-status":/);
  assert.match(code, /const logicalText = await store!\.read\(row\.receipt\)/);
  assert.match(code, /const original = run\.receipts\.get\(view\.id as string\)/);
  assert.match(code, /const text = await store!\.read\(original\)/);
  assert.match(code, /scoringState = "pending"/); assert.match(code, /scoringInputReceipt = receipt; scoringInput = input; scoringState = "ready"/);
  assert.match(code, /const terminalDocker = docker\.then/); assert.match(code, /rawScore = await readGoalDockerScoredOutput\(result\)/);
  assert.match(code, /validateGoalNativeScoreOutput\(observed\.rawScore, scoringInput, streamBytes\)/);
  assert.match(code, /const completed = exactFinal && completedPrograms && !!campaign/);
  assert.match(code, /campaignHash: campaign\.view\.sha256, scoreHash: observed\.scoreReceipt\.view\.sha256/);
  const close = found.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "close"), identifiers = [];
  const inspect = node => { if (ts.isIdentifier(node)) identifiers.push(node.text); ts.forEachChild(node, inspect); }; inspect(close);
  assert(identifiers.includes("dockerPublications"));
  assert.doesNotMatch(identifiers.join(" "), /prepareScoring|scoringInput|preparation/);
});

test("source: original verifier subject requires actual Core scorer and campaign commitments", async () => {
  const code = (await readFile(new URL("../../src/goal-execution-native-factory.ts", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(code, /\.concat\(\["score-output", "campaign"\]\)/);
  assert.match(code, /data\.scoreHash !== requiredRecords\[4\]\.sha256/);
  assert.match(code, /data\.campaignHash !== requiredRecords\[5\]\.sha256/);
  assert.match(code, /\.concat\(\["scorer-input", "score-output", "campaign"\]\)/);
  assert.match(code, /scientificEligibility: "not-established"/);
});
