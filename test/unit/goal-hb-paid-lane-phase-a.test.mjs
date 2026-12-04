import * as costBound from "../../.tmp/unit/goal-cost-bound.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { resetGoalProviderRegistrationAttributionForTests as hnReset } from "../../.tmp/unit/goal-provider-extension.js";
import { hqBoundRegistration } from "./goal-hq-bound-registration.mjs";
import { requireInitialSdkFixture, initialSdkSkip, initialSdkTest } from './helpers/initial-sdk-lane.mjs';
// HN: fake providers enter through the SAME attribution path as production: an attributed SDK-shaped
// ExtensionRuntime receives registerNativeProvider(provider, extension.path) from the PINNED entry
// (loader.js: runtime.registerNativeProvider(provider, extension.path)). Checks are not weakened.
let hnEntry;
function pinnedRegistration(provider, extensionPath = hnEntry) {
  const rt = { pendingNativeProviderRegistrations: [], pendingProviderRegistrations: [], registerNativeProvider() {}, registerProvider() {} };
  void rt; return hqBoundRegistration(provider, extensionPath, hnEntry).provider; // HQ: production bindCore hook path
}

// HB: phase A lane-aware. Root override (HB_ROOT) runs the SAME test against a pre-change tree (failing-first).
const root = process.env.HB_ROOT ?? new URL("../../", import.meta.url).pathname;
const host = await import(`${root}/.tmp/unit/goal-execution-sdk-host.js`);
const lane = await import(`${root}/.tmp/unit/goal-execution-extension-paid-lane.js`);
const { goalHash, goalWorkflowHash } = await import(`${root}/.tmp/unit/goal-json.js`);
const { compileScienceRequestPlanV1 } = await import(`${root}/.tmp/unit/goal-execution-science-request-plan.js`);
const text = readFileSync(`${root}/src/goal-execution-native-factory.ts`, "utf8");

// Real private producer (paidViewQualification, the phase-B envelope check) extracted from the factory source.
const names = new Set(["fail", "sealedPlanDigest", "paidViewQualification", "PAID_COST_QUALIFICATION"]);
const ast = ts.createSourceFile("x.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nameOf = n => n.name?.text ?? n.declarationList?.declarations?.[0]?.name?.text;
const js = ts.transpileModule(ast.statements.filter(n => names.has(nameOf(n))).map(n => n.getText(ast)).join("\n"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const sealed = new Map(); const lookup = h => sealed.get(h);
const mod = new Function("createHash", "goalExecutionDockerInputs", "goalExecutionCapturedSnapshot", "goalNativeSdkProfileV3Hash", "goalHash", "goalWorkflowHash",
  "isGoalPaidExtensionLaneProfile", "goalPaidExtensionLaneProfileHash", "goalRequestCostBoundMicros", "GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE",
  `${js}\nreturn { qualify: paidViewQualification, digest: sealedPlanDigest };`)(createHash, h => lookup(h).docker, h => lookup(h).snapshot,
  () => { throw new Error("stock profile V3 hash: not a V3 profile"); }, goalHash, goalWorkflowHash,
  lane.isGoalPaidExtensionLaneProfile, lane.goalPaidExtensionLaneProfileHash, costBound.goalRequestCostBoundMicros, costBound.GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE);

function withDir(t) {
  hnReset();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hb-lane-"))), prior = process.env.PI_CODING_AGENT_DIR;
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  hnEntry = join(pkg, "dist", "index.js");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", pi: { extensions: ["dist/index.js"] } }));
  writeFileSync(join(pkg, "dist", "index.js"), "export default function () {}\n");
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { hnReset();  if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(dir, { recursive: true, force: true }); });
}
class Runtime { constructor(map) { this.map = map; } getRegisteredNativeProvider(id) { return this.map.get(id); } }
class Registry { constructor(map) { this.runtime = new Runtime(map); } getRegisteredProviderIds() { return [...this.runtime.map.keys()]; } getProvider(id) { return this.runtime.map.get(id); } }
const API = "cortexkit-anthropic-messages";
const rawModel = () => ({ id: "claude-haiku-5-5", name: "Haiku", api: API, provider: "anthropic", baseUrl: "https://api.anthropic.com",
  reasoning: true, input: ["text"], cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }, contextWindow: 200000, maxTokens: 64000 });
function extension(t, maxTokens = 256) {
  withDir(t);
  const calls = [];
  const provider = { id: "anthropic", name: "Fake", auth: { apiKey: { name: "x" } }, getModels: () => [rawModel()],
    streamSimple(m, context, options) { calls.push({ m, options });
      const message = { role: "assistant", content: [{ type: "text", text: "ok" }], api: API, provider: "anthropic", model: m.id,
        usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5 }, stopReason: "stop", timestamp: 1 };
      return { async *[Symbol.asyncIterator]() { yield { type: "done", reason: "stop", message }; }, result: async () => message }; } };
  const registry = new Registry(new Map([["anthropic", pinnedRegistration(provider)]])), raw = rawModel();
  const captured = host.captureGoalSdkExtensionProvenance(registry, raw, "anthropic", raw.id);
  const selection = { id: "haiku-low", provider: "anthropic", model: raw.id, effort: "low", maxTokens };
  const observation = lane.observeGoalExtensionProvider({ registry, raw, selection });
  const binding = { id: "haiku-low", kind: "pinned-extension", observation, wire: { registry, raw, captured } };
  return { calls, binding, observation, raw };
}
const H = c => c.repeat(64);
const packet = "code-07h/inputs/packet-B30.json";
const src = initialSdkSkip ? undefined : (() => {
  const CODE = requireInitialSdkFixture('codePythonRuntime');
  const bundle = JSON.parse(readFileSync(`${CODE}/BUNDLE.json`, "utf8"));
  return { path: packet, sha256: bundle.files["inputs/packet-B30.json"], bytes: readFileSync(`${CODE}/inputs/packet-B30.json`) };
})();
const MAXP = 1 << 20;
const plan = initialSdkSkip ? undefined : compileScienceRequestPlanV1({ approvalId: "smoke:owner", mode: "smoke", seed: 1, maxPromptBytes: MAXP,
  budget: { requestLimit: 15, generationLimit: 10, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 },
  profiles: [{ id: "haiku-low", provider: "anthropic", model: "claude-haiku-5-5", effort: "low" }], sources: [src],
  tasks: [{ id: "code-07h", kind: "code-packet", packetPath: src.path }], structures: ["CP"], repetitions: 1 });
if (!initialSdkSkip) { assert.equal(plan.ok, true, JSON.stringify(plan).slice(0, 300)); assert.equal(plan.frames.length, 2); }
const campaign = { schema: "goal-campaign-plan-v1", inputPaths: [packet, "score.mjs"],
  profiles: [{ id: "haiku-low", provider: "anthropic", model: "claude-haiku-5-5", effort: "low" }],
  cells: [{ id: "c1", task: "code-07h", taskKind: "code", structure: "CP", repeats: 1,
    agents: [{ id: "producer", role: "producer", profileId: "haiku-low", after: [], requests: 1, tokens: 256, tools: 0, seconds: 60 },
      { id: "challenger", role: "challenger", profileId: "haiku-low", after: ["producer"], requests: 1, tokens: 256, tools: 0, seconds: 60 }],
    requestsPerTrial: 2, tokensPerTrial: 512, toolsPerTrial: 0, secondsPerTrial: 120 }],
  protocol: { seed: "1", trialOrder: ["c1-r1"], trialsPerJob: 1, concurrency: 1, scorerPath: "score.mjs", primaryScore: "p",
    secondaryScore: "s", formatFailure: "f", infrastructureFailure: "i", dataDisclosure: "d", tokenAccounting: "input-output-cache",
    unknown: "stop-without-retry", replay: "forbidden" } };
const context = { goalName: "G", objective: "O", definitionHash: H("d"), execution: { imageId: `sha256:${H("e")}`, planPath: "plan.json", limits: { outputBytes: 1 << 20 } } };
function laneProfile(ext, ceiling = 15) {
  const view = lane.goalPaidLaneApprovalView({ bindings: [ext.binding], ceiling });
  const o = ext.observation;
  return { view, ...lane.goalPaidExtensionLaneProfile({ baseProfileHash: H("1"), scheduleHash: H("2"), maximumRequests: ceiling, view,
    bindings: [{ id: "haiku-low", model: { api: API, provider: "anthropic", id: "claude-haiku-5-5", baseUrl: "https://api.anthropic.com",
      cost: rawModel().cost }, options: { maxTokens: o.dto.options.maxTokens, reasoning: "low" },
      authSourceHash: goalHash(o.provenance), observation: o }] }) };
}
function seal(profileHash) {
  const handle = Object.freeze({});
  const commitment = { profileHash, manifestSha256: H("b"),
    files: [{ path: src.path, bytes: src.bytes.length, sha256: src.sha256, mode: 0o644 }, { path: "score.mjs", bytes: 1, sha256: H("a"), mode: 0o644 }],
    requestPlan: { hash: mod.digest(plan), planSha256: plan.planSha256, label: plan.label, requests: plan.frames.length, refusal: null } };
  const snapshot = { candidateHash: H("c"), profileHash, snapshotHash: goalHash(commitment) };
  sealed.set(handle, { snapshot, docker: { commitment, expectedManifestSha256: H("b"), requestPlan: plan } });
  return { handle, snapshot };
}
const build = (s, prof) => mod.qualify(context, context, s.handle, { declaration: { campaign } }, prof, 15, 15); // HF: live remaining = sealed ceiling here

initialSdkTest("HB-1 phase A: pinned-extension lane profile qualifies as the consented envelope (model/effort/2 requests/maxTokens/provenance/cost)", t => {
  assert.equal(typeof lane.goalPaidExtensionLaneProfile, "function", "lane profile producer missing (phase A not lane-aware)");
  const ext = extension(t); const { view, profile, profileHash } = laneProfile(ext);
  const s = seal(profileHash); const parsed = build(s, profile);
  assert.equal(profile.lane.viewHash, view.viewHash); assert.equal(profile.lane.text, view.text);
  assert.equal(parsed.caps.requests, 2); assert.equal(parsed.profiles[0].model, "claude-haiku-5-5"); assert.equal(parsed.profiles[0].wireEffort, "low");
  assert.equal(parsed.profiles[0].endpoint, "https://api.anthropic.com/");
  assert.equal(parsed.cost.estimatedMaximumMicros, Math.ceil(2 * ((MAXP + 8192) * 2 + 256 * 5))); // IH: 1h cache write 2x input > cacheWrite 1.25
  assert.match(view.text, /maxTokens 256/); assert.match(view.text, /@cortexkit\/pi-anthropic-auth/, "provenance kind+identity committed");
});
initialSdkTest("HB-2 profileHash commits the lane view hash; a different lane view (maxTokens) is outside the consent; tamper -> refusal", t => {
  const a = laneProfile(extension(t, 256)), b = laneProfile(extension(t, 512));
  assert.notEqual(a.view.viewHash, b.view.viewHash); assert.notEqual(a.profileHash, b.profileHash);
  const tampered = JSON.parse(JSON.stringify(a.profile)); tampered.lane.text += " "; 
  assert.throws(() => lane.goalPaidExtensionLaneProfileHash(tampered), /LANE_PROFILE_INVALID/);
  const s = seal(a.profileHash);
  assert.throws(() => build(s, b.profile), /PAID_VIEW_PROFILE_DRIFT/, "another lane profile is refused in phase B (PAID_FRAME_OUTSIDE_CONSENT)");
});
initialSdkTest("HB-3 phase B consumes exactly the approved lane view hash (open with it; any other hash refuses)", async t => {
  const ext = extension(t); const { view, profile } = laneProfile(ext);
  const paid = lane.openGoalPaidLane({ bindings: [ext.binding], ceiling: 15, view, approval: { viewHash: profile.lane.viewHash } });
  const out = await lane.goalPaidLaneFrameExecutor(paid, "haiku-low")({ id: "f0", bindingId: "haiku-low", context: { messages: [] }, deadline: performance.now() + 5000 });
  assert.equal(out.result.disposition, "known"); assert.equal(ext.calls[0].options.maxTokens, 256);
  assert.equal(paid.publish().approvalViewHash, profile.lane.viewHash);
  assert.throws(() => lane.openGoalPaidLane({ bindings: [ext.binding], ceiling: 15, view, approval: { viewHash: H("0") } }), /EXACT_APPROVAL_REQUIRED/);
});
test("HB-4 factory wiring: phase A lane-aware before stock observation; phase B requires the approved lane profile; stock unchanged", () => {
  const paidAt = text.indexOf("function reserveWorkflowGoalPaidNativeFactory"), stageAt = text.indexOf("stageGeneration(value", paidAt);
  const stage = text.slice(stageAt, text.indexOf("sources(generation: number)", stageAt));
  assert.ok(paidAt > 0 && stageAt > paidAt && stage.length > 100);
  assert.match(stage, /paidExtensionPhaseA\(lifetime, nativePlan\.modelInputs/);
  assert.match(stage, /laneProfile \?\? await \(async \(\) => \{\s*const observation = await observeWorkflowGoalNativeSdk\(lifetime\)[^]*prepareWorkflowGoalNativeSdkProfileV3/);
  const lf = text.slice(text.indexOf("function paidExtensionLaneFor("), text.indexOf("type PaidGeneration = {"));
  assert.match(lf, /if \(!lane\) \{ if \(r\) fail\("PAID_EXTENSION_LANE_NOT_APPROVED"\); return undefined; \}/);
  assert.match(lf, /view\.viewHash !== profile\.lane\.viewHash/);
  assert.match(lf, /approval: Object\.freeze\(\{ viewHash: profile\.lane\.viewHash \}\)/);
  assert.match(text, /paidExtensionLaneFor\(lifetime, sealed, maximumRequests, profile\)/);
});
