// IJ: consent polish. (a) a provider extension used by the work model OR the paid-trial model is named in
// Models as one short "sign-in" line; (b) paid trials show the real planned count and the ceiling;
// (c) the cost line says what the worst case is; (d) the real TUI dialog shows Run / Change / Cancel.
// Offline: fake agent dir + fake package + fake registry; no credentials, network or model calls.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatGoalExecutionConsent, GOAL_CONSENT_RUN, GOAL_CONSENT_CHANGE, GOAL_CONSENT_CANCEL } from "../../.tmp/unit/goal-consent-summary.js";
import { GoalConsentDialog } from "../../.tmp/unit/goal-consent-dialog.js";
import { goalDefinitionFromDraft } from "../../.tmp/unit/goal-draft.js";
import { observeGoalHostProviderRegistry, recordGoalHostProviderRegistry, resolveGoalProviderExtension, setGoalHostProviderObservation } from "../../.tmp/unit/goal-provider-extension.js";
import { initTheme } from "@earendil-works/pi-coding-agent";

initTheme(undefined, false);
const API = "cortexkit-anthropic-messages";
const COST = { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 };
async function fakeAgent() {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "ij-agent-")));
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { anthropic: { models: [{ id: "claude-haiku-5-5", api: API }] } } }));
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", type: "module",
    pi: { extensions: ["./dist/index.js"] } }));
  await writeFile(join(pkg, "dist", "index.js"), "export default pi => pi.registerProvider({ id: 'anthropic' });\n");
  return dir;
}
// pi-coding-agent ModelRegistry shape: getAll + getRegisteredProviderIds + find (catalogue cost).
const registry = (models, registered) => ({ getAll: () => models, getRegisteredProviderIds: () => registered,
  find: (p, id) => models.find(m => m.provider === p && m.id === id) });
const withExtension = registry([{ provider: "anthropic", id: "claude-opus-5-5", api: API, cost: COST },
  { provider: "anthropic", id: "claude-haiku-5-5", api: API, cost: COST }, { provider: "openai", id: "gpt-x", api: "openai-responses" }], ["anthropic"]);

const paths = ["work/PLAN.json", "work/run.py", "work/test.py", "work/campaign.py", "inputs/packet.json"];
const base = { profile: "campaign-python-v1", imageId: `sha256:81c0aac584c3${"e".repeat(52)}`, planPath: paths[0], runnerPath: paths[1],
  offlineTestPath: paths[3], paidApproval: "required", limits: { jobs: 4, jobTimeoutMs: 600000, memoryMiB: 256, pids: 32, scratchMiB: 16,
    inputBytes: 1048576, outputBytes: 33554432, campaignRequests: 15, outputTokensPerRequest: 2048, campaignConcurrency: 1, trials: 1 } };
const smokePlan = { mode: "smoke", approvalId: "smoke:owner", seed: 1, maxPromptBytes: 1 << 20, repetitions: 1, structures: ["CP"],
  profiles: [{ id: "haiku-low", provider: "anthropic", model: "claude-haiku-5-5", effort: "low" }],
  tasks: [{ id: "t", kind: "code-packet", packetPath: paths[4] }], sources: [{ path: paths[4], sha256: "b".repeat(64) }],
  goalHeadroomRequests: 0, generationLimit: 3, plannedGenerations: 1 };
const consent = (execution, workModel = "anthropic/claude-opus-5-5", width = 160) => {
  const definition = goalDefinitionFromDraft({ name: "smoke-gk", objective: "smoke-gk paid smoke test", changes: paths,
    checks: [{ kind: "command", command: ["/usr/bin/python3", "work/test.py"], timeoutSeconds: 60 }], maxTries: 3, maxRequests: 15,
    applyToFiles: false, execution }, () => "missing").definition;
  return formatGoalExecutionConsent({ definition, request: "smoke-gk paid smoke test", generationLimit: 3,
    exclusions: ["deployment", "credentials"], profile: { roles: [{ role: "planning", model: workModel, thinking: "medium" }] } }, width);
};
// verified=false: the registry observation only (no bound host runner, so no extension-set refusal and no
// catalogue price); verified=true is not forged here (the live smoke shows it). priced: catalogue cost recorded.
async function withAgent(t, { priced = false } = {}) {
  const dir = await fakeAgent(), previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => { setGoalHostProviderObservation(undefined); recordGoalHostProviderRegistry(undefined);
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(dir, { recursive: true, force: true }); });
  if (priced) recordGoalHostProviderRegistry(withExtension);
  else { recordGoalHostProviderRegistry(undefined); setGoalHostProviderObservation(observeGoalHostProviderRegistry(withExtension)); }
  return resolveGoalProviderExtension(["anthropic/claude-haiku-5-5"]).manifestSha256.slice(0, 12);
}
const models = view => view.slice(view.indexOf("\n  Models\n"), view.indexOf("\n  Limits\n"));

test("IJ-1 paid consent with the provider extension: one short sign-in line in Models", async t => {
  const id = await withAgent(t);
  const view = consent({ ...base, requestPlan: smokePlan });
  const lines = models(view).split("\n").filter(line => line.includes("sign-in"));
  assert.deepEqual(lines, [`    • sign-in: @cortexkit/pi-anthropic-auth@2.6.0 (${id}), credentials never read`], view);
  assert.doesNotMatch(view, /signs in by itself|Provider extension:|Provenance:/);
});

test("IJ-2 a paid-trial model served by the extension is named even when the work model is a stock provider", async t => {
  const id = await withAgent(t);
  const view = consent({ ...base, requestPlan: smokePlan }, "openai/gpt-x");
  assert.match(models(view), new RegExp(`^    • sign-in: @cortexkit/pi-anthropic-auth@2\\.6\\.0 \\(${id}\\), credentials never read$`, "m"), view);
  // offline-only never sends paid trial requests: no paid-trial sign-in is added for it
  assert.doesNotMatch(consent({ ...base, mode: "offline-only" }, "openai/gpt-x"), /sign-in/);
});

test("IJ-3 paid trials line: real planned count and the ceiling", async t => {
  await withAgent(t, { priced: true });
  // the view wraps at its own width; the operator and this test compare whitespace-normalized text
  const flat = consent({ ...base, requestPlan: smokePlan }).replace(/\s+/g, " ");
  assert.ok(flat.includes(" • paid trials (smoke test, not scientific): anthropic/claude-haiku-5-5, thinking low; up to 2048 output tokens each; " +
    "2 planned (up to 15 if the model needs more) • sign-in:"), flat);
  assert.doesNotMatch(consent({ ...base, requestPlan: smokePlan }), /planned at most/);
});

test("IJ-4 cost line names the worst case and stays an estimate", async t => {
  await withAgent(t, { priced: true });
  const view = consent({ ...base, requestPlan: smokePlan });
  assert.equal(view.split("\n").filter(line => line.includes("paid-trial cost")).length, 1, view);
  assert.match(view, /^    • estimated paid-trial cost at most \$31\.86 \(worst case: every allowed request at full size; an estimate, not a cap\)$/m);
});

test("IJ-5 the real TUI consent dialog shows the button row Run / Change / Cancel", async t => {
  await withAgent(t, { priced: true });
  assert.deepEqual([GOAL_CONSENT_RUN, GOAL_CONSENT_CHANGE, GOAL_CONSENT_CANCEL], ["Run", "Change", "Cancel"]);
  const summary = consent({ ...base, requestPlan: smokePlan }, undefined, 120);
  const dialog = new GoalConsentDialog({ requestRender() {}, terminal: { columns: 120, rows: 400 } }, { fg: (_r, v) => v, bold: v => v },
    { matches: () => false }, "Run this Goal?", summary, [GOAL_CONSENT_RUN, GOAL_CONSENT_CHANGE, GOAL_CONSENT_CANCEL], () => {});
  const rendered = dialog.render(120).map(line => line.trim());
  const buttons = rendered.filter(line => /^(→\s*)?(Run|Change|Cancel)$/.test(line)).map(line => line.replace(/^→\s*/, ""));
  assert.deepEqual(buttons, ["Run", "Change", "Cancel"], rendered.join("\n"));
  assert.ok(rendered.findIndex(line => line.includes("paid-trial cost")) < rendered.findIndex(line => /^(→\s*)?Run$/.test(line)));
});
