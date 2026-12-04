// ID: the Goal consent (Run / Change / Cancel) is the only human decision. The consent
// must not promise a second paid approval screen and must not show internal hashes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatGoalExecutionConsent, describeGoalEffects } from "../../.tmp/unit/goal-consent-summary.js";

const flat = text => text.replace(/\n +/g, " ");
function preview(limits, effects = ["read", "verify", "request-benchmark"]) {
  return {
    request: "Fix CSV.", generationLimit: 10,
    definition: { name: "csv", goal: { objective: "Fix quotes.",
      criteria: [{ id: "r", verifier: { kind: "model-rubric", config: { rubric: { statement: "ok" } } } }],
      authority: { allowedPaths: [], protectedPaths: [], allowedEffects: effects }, limits } },
    profile: { roles: [{ role: "planning", model: "anthropic/claude-haiku-5-5", thinking: "low" }] },
    exclusions: ["deployment", "credentials"],
  };
}

test("ID: request ceiling is one short plain line without internal hashes", () => {
  const text = formatGoalExecutionConsent(preview({ requests: 3 })).replace(/\s+/g, " ");
  // IH: one plain line under Limits; the counting level is technical detail (shown only under Details for paid trials).
  const note = text.slice(text.indexOf("• up to 3 model requests"), text.indexOf("•", text.indexOf("• up to 3 model requests") + 1)).trim();
  assert.equal(note, "• up to 3 model requests in total (the model sees how many remain)");
  assert.doesNotMatch(text, /Request ceiling|Counted per HTTP/);
  assert.doesNotMatch(note, /sha256|template/);
});

test("ID: limits line does not repeat the request count shown by the ceiling line", () => {
  const summary = flat(formatGoalExecutionConsent(preview({ requests: 3 })));
  assert.equal(summary.match(/3 model requests/g).length, 1);
  assert.match(summary, /• up to 10 tries • no cost limit/);
});

test("ID: paid effect is covered by this consent, no separate approval is promised", () => {
  assert.equal(describeGoalEffects(["request-benchmark"], false), "send paid model requests within the request ceiling");
  const summary = flat(formatGoalExecutionConsent(preview({ requests: 3 })));
  assert.doesNotMatch(summary, /separate exact|paid-trial approval|stops for your/);
});

test("ID: paid consent shows cost and requires explicit Run even with optional ordinary approval", async t => {
  const { goalDefinitionFromDraft } = await import("../../.tmp/unit/goal-draft.js");
  const { recordGoalHostProviderRegistry } = await import("../../.tmp/unit/goal-provider-extension.js");
  const paths = ["work/PLAN.json", "work/runner.py", "work/test_campaign.py", "inputs/packet.json"];
  const execution = { profile: "campaign-python-v1", imageId: `sha256:${"a".repeat(64)}`, planPath: paths[0], runnerPath: paths[1],
    offlineTestPath: paths[2], paidApproval: "required", limits: { jobs: 1, jobTimeoutMs: 120000, memoryMiB: 512, pids: 64, scratchMiB: 64,
      inputBytes: 1048576, outputBytes: 1048576, campaignRequests: 2, outputTokensPerRequest: 256, campaignConcurrency: 1, trials: 1 },
    requestPlan: { mode: "smoke", approvalId: "smoke:owner", seed: 1, maxPromptBytes: 1000, repetitions: 1, structures: ["CP"],
      profiles: [{ id: "haiku-low", provider: "anthropic", model: "claude-haiku-5-5", effort: "low" }],
      tasks: [{ id: "t", kind: "code-packet", packetPath: paths[3] }], sources: [{ path: paths[3], sha256: "b".repeat(64) }],
      goalHeadroomRequests: 0, generationLimit: 10, plannedGenerations: 1 } };
  const definition = goalDefinitionFromDraft({ name: "paid-smoke", objective: "Run the paid smoke", changes: paths,
    checks: [{ kind: "rubric", statement: "ok" }], maxTries: 10, maxRequests: 15, execution }, () => "missing").definition;
  const render = () => flat(formatGoalExecutionConsent({ definition, generationLimit: 10, exclusions: ["deployment", "credentials"],
    profile: { roles: [{ role: "planning", model: "anthropic/claude-haiku-5-5", thinking: "low" }] } }, 200));
  const { default: extension, confirmGoalPreview } = await import("../../.tmp/unit/extension.js");
  const prior = process.env.PI_WORKFLOW_GOAL_APPROVAL;
  process.env.PI_WORKFLOW_GOAL_APPROVAL = "optional";
  t.after(() => { if (prior === undefined) delete process.env.PI_WORKFLOW_GOAL_APPROVAL; else process.env.PI_WORKFLOW_GOAL_APPROVAL = prior; });
  const shown = { ...preview({ requests: 15 }), definition, workflows: [] };
  const context = choice => ({ cwd: process.cwd(), hasUI: true, mode: "tui", ui: {
    notify: () => assert.fail("paid execution cannot use the optional-start notification"),
    confirm: () => assert.fail("generic Yes cannot authorize paid execution"),
    select: async (title, actions) => {
      assert.match(title, /^Run this Goal\?/);
      assert.deepEqual(actions, ["Run", "Change", "Cancel"]);
      return choice;
    },
  } });
  for (const choice of [undefined, "Cancel", "yes"]) assert.equal(await confirmGoalPreview(context(choice), shown), false);
  assert.equal(await confirmGoalPreview(context("Run"), shown), true);
  const noRunAction = context("Run");
  delete noRunAction.ui.select;
  assert.equal(await confirmGoalPreview(noRunAction, shown), false);
  const ordinary = goalDefinitionFromDraft({ name: "ordinary", objective: "Check", checks: [{ kind: "human", statement: "ok" }] }).definition;
  const withPaidDescendant = { ...shown, definition: ordinary, workflows: [{ definition, workflows: [] }] };
  assert.equal(await confirmGoalPreview(context("Cancel"), withPaidDescendant), false);

  // A second admission cannot be smuggled in via the generic workflow resume command.
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "paid-goal-resume-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const runId = "workflow_paid_resume", dir = join(cwd, ".pi", "workflows", runId);
  await mkdir(dir, { recursive: true });
  const priorRun = JSON.stringify({ schemaVersion: 1, cwd, runId, name: "paid-smoke", status: "interrupted",
    goalParticipation: { schemaVersion: 1, resumeRequired: false, goalPaths: ["goal"] }, tasks: [] });
  await writeFile(join(dir, "run.json"), priorRun);
  await writeFile(join(dir, "compiled.json"), JSON.stringify({ tasks: [{ kind: "goal", goal: { definition } }] }));
  const commands = new Map(), notices = [], resumeChoices = [];
  extension({ on() {}, registerTool() {}, registerCommand: (name, command) => commands.set(name, command) });
  await commands.get("workflow").handler(`resume ${runId}`, { cwd, hasUI: true, mode: "tui", ui: {
    notify: message => notices.push(message), select: async (title, actions) => { resumeChoices.push({ title, actions }); return "Cancel"; },
  } });
  assert.match(resumeChoices[0]?.title ?? notices.join("\n"), /^Resume this paid Goal\?/);
  assert.deepEqual(resumeChoices.map(row => row.actions), [["Run", "Cancel"]]);
  assert.match(notices.join("\n"), /Paid Goal not resumed/);
  assert.equal(await readFile(join(dir, "run.json"), "utf8"), priorRun);
  try {
    // IH true bound: 2 x ((1000 prompt bytes + 8192 framing) x max(2 x top-tier input $2) + 256 x top-tier output $10)
    // = 2 x (9192 x 4 + 2560 = 39328 micros) = 78656 micros, rounded up to $0.08
    recordGoalHostProviderRegistry({ find: (p, id) => p === "anthropic" && id === "claude-haiku-5-5"
      ? { cost: { input: 1, output: 5, tiers: [{ input: 2, output: 10 }] } } : undefined });
    const paid = render();
    assert.match(paid, /• estimated paid-trial cost at most \$0\.08 \(worst case: every allowed request at full size; an estimate, not a cap\)/);
    assert.match(paid, /2 requests planned at most/);
    assert.match(paid, /up to 1 job of 2 min/);
    assert.match(paid, /trial ceilings: 2 requests, 256 output tokens per request, concurrency 1, 1 trial;/);
    // the whole-Goal ceiling also bounds paid requests: 1 x 39328 micros -> $0.04, "1 request"
    const one = goalDefinitionFromDraft({ name: "paid-smoke", objective: "Run the paid smoke", changes: paths,
      checks: [{ kind: "rubric", statement: "ok" }], maxTries: 10, maxRequests: 1, execution }, () => "missing").definition;
    assert.match(flat(formatGoalExecutionConsent({ definition: one, generationLimit: 10, exclusions: [], profile: { roles: [] } }, 200)),
      /1 request planned at most[^]*• up to 1 model request in total[^]*at most \$0\.04 \(worst case: every allowed request at full size; an estimate, not a cap\)/);
    recordGoalHostProviderRegistry({ find: () => undefined });
    assert.match(render(), /paid trial cost unknown \(no usable list price for anthropic\/claude-haiku-5-5\); paid trial requests will be refused/);
  } finally { recordGoalHostProviderRegistry(undefined); }
});
