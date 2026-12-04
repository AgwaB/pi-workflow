// Authored DATA and negative references only. No actual Goal/consent/grant/auth.
import assert from "node:assert/strict";
import { test } from "node:test";
import { goalHash, goalJson } from "../../.tmp/unit/goal-json.js";
import { parseGoalExecutionAuthority, GOAL_EXECUTION_TOOL_PARAMETERS } from "../../.tmp/unit/goal-execution-policy.js";
import { goalDefinitionFromDraft } from "../../.tmp/unit/goal-draft.js";
import { parseGoalWorkflowSpec } from "../../.tmp/unit/goal-workflow-schema.js";
import { formatGoalExecutionConsent } from "../../.tmp/unit/goal-consent-summary.js";
import { bindWorkflowGoalSdkHost, bindWorkflowGoalOfflineSdkInstallation, workflowGoalOfflineSdkSource } from "../../.tmp/unit/goal-execution-sdk-host.js";

const paths = ["work/PLAN.json", "work/runner.py", "work/test_campaign.py"];
function authority() {
  return {
    profile: "campaign-python-v1", imageId: `sha256:${"a".repeat(64)}`,
    planPath: paths[0], runnerPath: paths[1], offlineTestPath: paths[2], paidApproval: "required",
    limits: { jobs: 10, jobTimeoutMs: 120000, memoryMiB: 512, pids: 64, scratchMiB: 64,
      inputBytes: 1048576, outputBytes: 1048576, campaignRequests: 80,
      outputTokensPerRequest: 8192, campaignConcurrency: 1, trials: 32 },
  };
}
function draft(execution) {
  return goalDefinitionFromDraft({ name: "offline-integration", objective: "Exercise the offline path; not the paid comparison",
    changes: paths, checks: [{ kind: "rubric", statement: "retain actual offline evidence and report missing paid measurements" }],
    maxTries: 10, maxRequests: 80, execution }, () => "missing").definition;
}

test("absent mode preserves legacy execution bytes/hash and paid effect requirement", () => {
  const input = authority(), before = goalJson(input), hash = goalHash(input);
  const parsed = parseGoalExecutionAuthority(input, paths);
  assert.deepEqual(parsed, input);
  assert.equal(goalJson(parsed), before);
  assert.equal(goalHash(parsed), hash);
  assert.equal(Object.hasOwn(parsed, "mode"), false);
  const definition = draft(input);
  assert(definition.goal.authority.allowedEffects.includes("request-benchmark"));
  const reduced = structuredClone(definition);
  reduced.goal.authority.allowedEffects = reduced.goal.authority.allowedEffects.filter(x => x !== "request-benchmark");
  assert.throws(() => parseGoalWorkflowSpec(reduced), /request-benchmark/);
});

test("offline-only must be explicit; invalid values and unknown fields have no default", () => {
  const input = { ...authority(), mode: "offline-only" };
  const parsed = parseGoalExecutionAuthority(input, paths);
  assert.deepEqual(parsed, input);
  assert(Object.isFrozen(parsed)); assert(Object.isFrozen(parsed.limits));
  assert.notEqual(goalHash(parsed), goalHash(authority()));
  for (const mode of [undefined, null, false, 0, "", "offline", "paid", "auto"])
    assert.throws(() => parseGoalExecutionAuthority({ ...authority(), mode }, paths));
  assert.throws(() => parseGoalExecutionAuthority({ ...input, approved: true }, paths));
  assert.equal(GOAL_EXECUTION_TOOL_PARAMETERS.properties.mode.const, "offline-only");
  assert.equal(GOAL_EXECUTION_TOOL_PARAMETERS.required.includes("mode"), false);
});

test("offline-only rejects getter/proxy mode input without evaluating caller code", () => {
  let effects = 0;
  const input = authority();
  Object.defineProperty(input, "mode", { enumerable: true, get() { effects++; return "offline-only"; } });
  assert.throws(() => parseGoalExecutionAuthority(input, paths));
  const proxy = new Proxy({}, { ownKeys() { effects++; throw Error("caller trap"); }, get() { effects++; throw Error("caller trap"); } });
  assert.throws(() => parseGoalExecutionAuthority(proxy, paths));
  assert.equal(effects, 0);
});

test("offline-only draft grants no request-benchmark effect and cannot select one later", () => {
  const definition = draft({ ...authority(), mode: "offline-only" });
  assert.equal(definition.goal.authority.execution.mode, "offline-only");
  assert.equal(definition.goal.authority.execution.paidApproval, "required");
  assert(definition.goal.authority.allowedEffects.includes("execute-offline"));
  assert(!definition.goal.authority.allowedEffects.includes("request-benchmark"));
  assert.equal(definition.goal.limits.requests, 80);
  assert.equal(definition.goal.criteria[0].verifier.subject.path, "$.candidate");
  assert.deepEqual(parseGoalWorkflowSpec(definition), definition);
  const extraPaid = structuredClone(definition);
  extraPaid.goal.authority.allowedEffects.push("request-benchmark");
  assert.throws(() => parseGoalWorkflowSpec(extraPaid), /request-benchmark is forbidden/);
  for (const effect of ["read", "candidate-write", "verify", "execute-offline"]) {
    const missing = structuredClone(definition);
    missing.goal.authority.allowedEffects = missing.goal.authority.allowedEffects.filter(x => x !== effect);
    assert.throws(() => parseGoalWorkflowSpec(missing));
  }
});

test("offline-only consent distinguishes fake trials from ordinary paid Goal model requests", () => {
  const definition = draft({ ...authority(), mode: "offline-only" });
  const message = formatGoalExecutionConsent({ definition, generationLimit: 10, exclusions: ["deployment", "credentials"] }).replace(/\s+/g, " ");
  // IH: plain main view (offline only, once); technical facts stay under Details at the end.
  for (const value of ["trials: offline only", "responses are synthetic", "no paid trial requests", "no trial credential access",
    "Ordinary Goal planning", "Goal's request limit", "does not complete the paid comparison", "cannot be upgraded to paid",
    authority().imageId.slice(0, 19), ...paths, "10 jobs", "512 MiB memory", "64 processes", "inputs up to 1 MiB"])
    assert(message.includes(value), value);
  assert(!message.includes("paid trials included"));
  assert(!message.includes("stops for your separate exact approval before any paid trial"));
  assert(message.includes("never sends paid trial requests"));
  const legacy = formatGoalExecutionConsent({ definition: draft(authority()), generationLimit: 10, exclusions: ["credentials"] }).replace(/\s+/g, " ");
  assert(legacy.includes("keeps working without asking again"));
  assert(legacy.includes("workers never see credentials"));
  assert(!legacy.includes("offline only"));
});

test("public source metadata binding is not paid facade availability or genuine Goal custody", () => {
  const host = {}, registry = {};
  const available = bindWorkflowGoalSdkHost(host, registry,
    "/inert/pi-coding-agent/node_modules/@earendil-works/pi-ai", "1.5.2");
  assert.equal(available.available, false); // Public provenance methods are absent; never invoke auth.
  assert.equal(available.reason, "GOAL_SDK_HOST_PUBLIC_PROVENANCE_ABI_UNAVAILABLE");
  assert.equal(bindWorkflowGoalOfflineSdkInstallation(host, "/inert/pi-coding-agent"), true);
  assert.equal(bindWorkflowGoalOfflineSdkInstallation(host, "/inert/pi-coding-agent"), true);
  assert.equal(bindWorkflowGoalOfflineSdkInstallation(host, "/other/pi-coding-agent"), false);
  assert.throws(() => workflowGoalOfflineSdkSource(host), /original host lifetime required/);
  assert.equal(bindWorkflowGoalSdkHost(host, registry,
    "/inert/pi-coding-agent/node_modules/@earendil-works/pi-ai", "1.5.2"), available);
  assert.equal(available.available, false);
});

test("offline SDK source lookup refuses bogus lifetime before getters, registry, IO or SDK work", () => {
  let effects = 0;
  const fake = new Proxy({}, { get() { effects++; throw Error("must not inspect"); }, ownKeys() { effects++; throw Error("must not enumerate"); } });
  for (const life of [fake, {}, Object.freeze({}), null, undefined, "original", 1])
    assert.throws(() => workflowGoalOfflineSdkSource(life), /original host lifetime required/);
  assert.equal(effects, 0);
});

test("unsupported Pi version or SDK root keeps its specific fail-closed reason (not masked as ABI unavailable)", () => {
  const version = bindWorkflowGoalSdkHost({}, {}, "/inert/pi-coding-agent/node_modules/@earendil-works/pi-ai", "1.5.3");
  assert.equal(version.available, false);
  assert.equal(version.reason, "GOAL_SDK_HOST_INSTALLED_1_5_2_REQUIRED");
  const root = bindWorkflowGoalSdkHost({}, {}, "relative/pi-ai", "1.5.2");
  assert.equal(root.available, false);
  assert.equal(root.reason, "GOAL_SDK_HOST_EXACT_SDK_ROOT_REQUIRED");
});
