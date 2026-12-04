import test from "node:test";
import assert from "node:assert/strict";
import { parseGoalExecutionAuthority } from "../../.tmp/unit/goal-execution-policy.js";
import { goalDefinitionFromDraft } from "../../.tmp/unit/goal-draft.js";
import { parseGoalWorkflowSpec } from "../../.tmp/unit/goal-workflow-schema.js";
import { formatGoalExecutionConsent } from "../../.tmp/unit/goal-consent-summary.js";
import { assertGoalScopeObservableBeforeConsent } from "../../.tmp/unit/goal-workflow-runtime.js";

const paths = ["work/PLAN.json", "work/runner.py", "work/test_campaign.py"];
const authority = () => ({
  profile: "campaign-python-v1", imageId: `sha256:${"a".repeat(64)}`,
  planPath: paths[0], runnerPath: paths[1], offlineTestPath: paths[2], paidApproval: "required",
  limits: { jobs: 10, jobTimeoutMs: 120000, memoryMiB: 512, pids: 64, scratchMiB: 64,
    inputBytes: 1024 * 1024, outputBytes: 1024 * 1024, campaignRequests: 80,
    outputTokensPerRequest: 8192, campaignConcurrency: 2, trials: 32 },
});

test("execution declarations retain exact scope and finite limits without issuing paid authority", () => {
  const input = authority();
  const parsed = parseGoalExecutionAuthority(input, paths);
  assert.deepEqual(parsed, input);
  assert(Object.isFrozen(parsed));
  assert(Object.isFrozen(parsed.limits));
  input.limits.jobs = 999;
  assert.equal(parsed.limits.jobs, 10);
  assert.equal(parsed.paidApproval, "required");
});

test("execution declarations reject mutable image names, commands, and approval substitutions", () => {
  for (const change of [
    { imageId: "python:latest" }, { imageId: `sha256:${"a".repeat(63)}` },
    { profile: "host-shell" }, { paidApproval: "auto" }, { approved: true },
    { command: ["docker", "run", "--privileged"] }, { dockerHost: "tcp://host:2375" },
    { environment: { API_KEY: "not-a-real-key" } },
  ]) assert.throws(() => parseGoalExecutionAuthority({ ...authority(), ...change }, paths));
});

test("execution declaration paths never imply reference/protected or broad directory write permission", () => {
  for (const change of [
    { runnerPath: "outside.py" }, { runnerPath: "../escape.py" },
    { offlineTestPath: paths[1] }, { planPath: "work" }, { runnerPath: paths[0] },
  ]) assert.throws(() => parseGoalExecutionAuthority({ ...authority(), ...change }, paths));
  assert.throws(() => parseGoalExecutionAuthority(authority(), paths.slice(1)), /exact admitted candidate/);
});

test("execution declaration budgets cannot be absent, unbounded, fractional or extended by unknown fields", () => {
  for (const key of Object.keys(authority().limits)) {
    for (const value of [0, -1, 1.5, Infinity, null, Number.MAX_SAFE_INTEGER]) {
      const input = authority(); input.limits[key] = value;
      assert.throws(() => parseGoalExecutionAuthority(input, paths));
    }
    const input = authority(); delete input.limits[key];
    assert.throws(() => parseGoalExecutionAuthority(input, paths));
  }
  const input = authority(); input.limits.unlimited = true;
  assert.throws(() => parseGoalExecutionAuthority(input, paths));
});

test("execution declarations do not evaluate authored accessors", () => {
  let evaluated = false;
  const input = authority();
  Object.defineProperty(input, "imageId", { enumerable: true, get() { evaluated = true; return "python:latest"; } });
  assert.throws(() => parseGoalExecutionAuthority(input, paths));
  assert.equal(evaluated, false);
});

test("drafts preserve opt-in execution and explicit effects without granting a paid send", () => {
  const built = goalDefinitionFromDraft({ name: "campaign", objective: "finish every original criterion", changes: paths,
    checks: [{ kind: "rubric", statement: "all original criteria hold" }], execution: authority() }, () => "missing");
  assert.deepEqual(built.definition.goal.authority.execution, authority());
  assert(built.definition.goal.authority.allowedEffects.includes("execute-offline"));
  assert(built.definition.goal.authority.allowedEffects.includes("request-benchmark"));
  assert.equal(built.definition.goal.criteria[0].verifier.subject.path, "$.candidate");
  const withoutEffect = structuredClone(built.definition);
  withoutEffect.goal.authority.allowedEffects = withoutEffect.goal.authority.allowedEffects.filter(value => value !== "execute-offline");
  assert.throws(() => parseGoalWorkflowSpec(withoutEffect), /explicit/);
  const withoutDeclaration = structuredClone(built.definition);
  delete withoutDeclaration.goal.authority.execution;
  assert.throws(() => parseGoalWorkflowSpec(withoutDeclaration), /opt-in/);
});

test("ordinary drafts emit no execution declaration or execution effects", () => {
  const built = goalDefinitionFromDraft({ name: "ordinary", objective: "keep ordinary behavior", changes: ["out.txt"],
    checks: [{ kind: "rubric", statement: "correct output" }] }, () => "missing");
  assert.equal(Object.hasOwn(built.definition.goal.authority, "execution"), false);
  assert.deepEqual(built.definition.goal.authority.allowedEffects, ["read", "candidate-write", "verify", "origin-apply", "workflow-create"]);
  assert.equal(built.definition.goal.limits.requests, 40);
});

test("execution consent discloses all ceilings, input paths and separate paid authority", () => {
  const { definition } = goalDefinitionFromDraft({ name: "campaign", objective: "all original criteria", changes: paths,
    checks: [{ kind: "rubric", statement: "every criterion" }], execution: authority() }, () => "missing");
  const message = formatGoalExecutionConsent({ definition, generationLimit: 10, exclusions: ["deployment", "credentials"] });
  // IH: plain main view; ceilings and technical facts stay listed under Details at the end.
  for (const value of [authority().imageId.slice(0, 19), ...paths, "10 jobs", "512 MiB memory", "64 processes", "64 MiB temporary",
    "inputs up to 1 MiB", "80 requests", "8192 output tokens", "concurrency 2", "32 trials",
    "keeps working without asking again", "workers never see credentials", "no network"])
    assert(message.includes(value), value);
  assert(!message.includes("separate decision")); // ID: consent is the only decision
  assert(!message.includes("Only command checks run in a sandbox"));
});

test("unintegrated execution declarations fail closed before any scope observation or consent", async () => {
  const { definition } = goalDefinitionFromDraft({ name: "campaign", objective: "all original criteria", changes: paths,
    checks: [{ kind: "rubric", statement: "every criterion" }], execution: authority() }, () => "missing");
  await assert.rejects(assertGoalScopeObservableBeforeConsent("/this-path-must-not-be-observed", definition), /host integration is not available/);
});
