// IH: true per-request cost upper bound on the consent, and the plain consent layout (owner: "UX도 다시 신경써줘").
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatGoalExecutionConsent, GOAL_CONSENT_RUN, GOAL_CONSENT_CHANGE, GOAL_CONSENT_CANCEL } from "../../.tmp/unit/goal-consent-summary.js";
import { goalDefinitionFromDraft } from "../../.tmp/unit/goal-draft.js";
import { recordGoalHostProviderRegistry } from "../../.tmp/unit/goal-provider-extension.js";
import workflowExtension from "../../.tmp/unit/extension.js";
import { initTheme } from "@earendil-works/pi-coding-agent";

initTheme(undefined, false);

const paths = ["work/PLAN.json", "work/run.py", "work/test.py", "work/campaign.py", "inputs/packet.json"];
const limits = { jobs: 4, jobTimeoutMs: 600000, memoryMiB: 256, pids: 32, scratchMiB: 16, inputBytes: 1048576, outputBytes: 33554432,
  campaignRequests: 15, outputTokensPerRequest: 2048, campaignConcurrency: 1, trials: 1 };
const base = { profile: "campaign-python-v1", imageId: `sha256:81c0aac584c3${"e".repeat(52)}`, planPath: paths[0], runnerPath: paths[1],
  offlineTestPath: paths[3], paidApproval: "required", limits };
const requestPlan = { mode: "smoke", approvalId: "smoke:owner", seed: 1, maxPromptBytes: 1 << 20, repetitions: 1, structures: ["CP"],
  profiles: [{ id: "haiku-low", provider: "anthropic", model: "claude-haiku-5-5", effort: "low" }],
  tasks: [{ id: "t", kind: "code-packet", packetPath: paths[4] }], sources: [{ path: paths[4], sha256: "b".repeat(64) }],
  goalHeadroomRequests: 0, generationLimit: 3, plannedGenerations: 1 };
const consent = (execution, cost, extra = {}) => {
  recordGoalHostProviderRegistry({ find: (p, id) => p === "anthropic" && id === "claude-haiku-5-5" ? { cost } : undefined });
  const definition = goalDefinitionFromDraft({ name: "smoke-gk", objective: "smoke-gk paid smoke test", changes: paths,
    checks: [{ kind: "command", command: ["/usr/bin/python3", "work/test.py"], timeoutSeconds: 60 }], maxTries: 3, maxRequests: 15,
    applyToFiles: false, execution, ...extra }, () => "missing").definition;
  return formatGoalExecutionConsent({ definition, request: "smoke-gk paid smoke test\n\nTarget: smoke-gk paid smoke test", generationLimit: 3,
    exclusions: ["deployment", "credentials"], profile: { roles: [{ role: "planning", model: "anthropic/claude-opus-5-5", thinking: "medium" }] } }, 160);
};

test("IH-1 cost bound prices every input token at the highest input/cache-write rate (1h write = 2x input)", () => {
  // per request: (1 MiB prompt bytes + 8192 framing tokens) x max(1x2, 1.25) + 2048 x 5 = 2,123,776 micros; x 15 = $31.86 (rounded up)
  assert.match(consent({ ...base, requestPlan }, { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }),
    /^    • estimated paid-trial cost at most \$31\.86 \(worst case: every allowed request at full size; an estimate, not a cap\)$/m);
  // a catalogue cache-write price above 2x input and a dearer tier both raise the bound
  assert.match(consent({ ...base, requestPlan }, { input: 1, output: 5, cacheWrite: 3, tiers: [{ input: 1, output: 6 }] }),
    /at most \$47\.74 /); // 15 x (1056768 x 3 + 2048 x 6) = 47,738,880 micros -> $47.74
});

test("IH-2 cost bound fails closed: unknown, malformed or zero prices are shown as unknown and refused", () => {
  for (const cost of [undefined, { input: 1 }, { input: 1, output: 5, cacheWrite: "x" }, { input: 0, output: 0 }, { input: 1, output: 5, tiers: [{ input: -1 }] }]) {
    const view = consent({ ...base, requestPlan }, cost);
    assert.match(view, /paid trial cost unknown \(no usable list price for anthropic\/claude-haiku-5-5\); paid trial requests will be refused/, JSON.stringify(cost));
    assert.doesNotMatch(view, /\$0\.00/);
  }
});

test("IH-3 consent layout: plain sections in order, facts once, technical detail last", () => {
  const view = consent({ ...base, requestPlan }, { input: 1, output: 5, cacheWrite: 1.25 });
  assert.equal(view.split("\n").find(line => line.trim()), "  smoke-gk paid smoke test", "title and request once, not three times");
  const headings = view.split("\n").filter(line => /^  [A-Z]/.test(line)).map(line => line.trim());
  const sections = headings.filter(h => ["Finished when", "May change", "Models", "Limits", "Safety", "Details"].includes(h));
  assert.deepEqual(sections, ["Finished when", "May change", "Models", "Limits", "Safety", "Details"]);
  const main = view.slice(0, view.indexOf("\n  Details"));
  assert.doesNotMatch(main, /sha256|bytes|MiB|Restricted execution|Campaign ceilings|Counted per HTTP|No cost limit|Request ceiling/);
  assert.equal(view.match(/smoke test, not scientific/g).length, 1, "paid trial label once");
  assert.equal(view.match(/smoke-gk/g).length, 1, "title once");
  // IJ: real planned count (CP smoke = 2) with the ceiling; the line wraps at width 160, so compare flattened
  assert.ok(main.replace(/\s+/g, " ").includes("Models • work: anthropic/claude-opus-5-5, thinking medium • paid trials (smoke test, not scientific): " +
    "anthropic/claude-haiku-5-5, thinking low; up to 2048 output tokens each; 2 planned (up to 15 if the model needs more)"), main);
  // The host may add a sign-in identity/status line in Models; Limits still
  // follows Models, but its adjacency to the paid-trial bullet is not fixed.
  assert.match(main, /^  Limits\n    • up to 15 model requests in total \(the model sees how many remain\)\n    • up to 3 tries\n    • estimated paid-trial cost at most \$31\.86 \(worst case: every allowed request at full size; an estimate, not a cap\)\n    • no overall cost limit for the work model$/m);
  assert.match(main, /^  Safety\n    • runs in a pinned container with no network, no host shell and no credentials; only copied inputs\n    • your files stay unchanged \(results in a copy\)$/m);
  assert.match(main, /Once started it keeps working without asking again, paid trials included, until the checks pass or a limit is reached\. Anything outside what is listed here\s+is refused, not asked\. Pause or cancel any time\./);
  assert.match(view, /^  Details\n    • container image sha256:81c0aac584c3…; plan work\/PLAN\.json/m);
  assert.match(view, /inputs up to 1 MiB, outputs up to 32 MiB/);
});

test("IH-4 no request plan: no paid-trial promise; offline-only says so once", () => {
  const none = consent({ ...base }, { input: 1, output: 5 });
  assert.match(none, /paid trials: none planned \(no paid trial requests will be sent\)/);
  assert.doesNotMatch(none, /paid trials included|estimated paid-trial cost/);
  const offline = consent({ ...base, mode: "offline-only" }, { input: 1, output: 5 });
  assert.match(offline, /trials: offline only — responses are synthetic, no paid trial requests, cannot be upgraded to paid/);
  assert.match(offline, /never sends paid trial requests\. Pause or cancel any time\./);
});

test("IH-5 required Goal consent offers Run / Change / Cancel; Change outside the draft tool starts nothing and keeps the change", async t => {
  const priorApproval = process.env.PI_WORKFLOW_GOAL_APPROVAL;
  process.env.PI_WORKFLOW_GOAL_APPROVAL = "required";
  t.after(() => { if (priorApproval === undefined) delete process.env.PI_WORKFLOW_GOAL_APPROVAL; else process.env.PI_WORKFLOW_GOAL_APPROVAL = priorApproval; });
  assert.deepEqual([GOAL_CONSENT_RUN, GOAL_CONSENT_CHANGE, GOAL_CONSENT_CANCEL], ["Run", "Change", "Cancel"]);
  const cwd = await mkdtemp(join(tmpdir(), "goal-ih-change-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "src")); await writeFile(join(cwd, "src", "csv.mjs"), "export const x = 1;\n");
  const commands = new Map(), tools = new Map(), handlers = new Map();
  workflowExtension({ on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); }, registerCommand(name, value) { commands.set(name, value); },
    registerTool(value) { tools.set(value.name, value); }, getThinkingLevel() { return "high"; }, sendMessage() {} });
  const dialogs = [], notices = [], editor = [];
  let answer = "Cancel";
  const ctx = { cwd, hasUI: true, mode: "tui", model: { provider: "openai", id: "gpt-5.1" },
    modelRegistry: { getAvailable: () => [{ provider: "openai", id: "gpt-5.1", name: "gpt-5.1", reasoning: true }] },
    sessionManager: { getSessionId: () => "ih-session", getSessionFile: () => join(cwd, "session.jsonl"), getCwd: () => cwd },
    ui: { notify(message) { notices.push(message); }, setStatus() {}, setWidget() {}, setEditorText(value) { editor.push(value); },
      confirm: async () => { throw new Error("no plain confirmation"); },
      async select(title, options) { dialogs.push({ title, options }); return title.startsWith("Run this Goal?") ? answer : options[0]; },
      custom(factory) {
        return new Promise(resolve => {
          let component;
          const done = value => { component?.dispose?.(); resolve(value); };
          component = factory({ requestRender() {}, terminal: { rows: 40 } }, { fg: (_role, value) => value, bold: value => value }, { matches: () => false }, done);
          if (component?.title !== "Run this Goal?") return; // the launch loader completes through its own done callback
          dialogs.push({ title: `${component.title}\n${component.summary}`, options: component.choices.items.map(item => item.value) });
          done(answer);
        });
      },
      input: async title => { assert.equal(title, "What should change?"); return "use npm test instead"; } } };
  for (const fn of handlers.get("session_start") ?? []) await fn({}, ctx);
  t.after(async () => { for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx); });
  // save the definition through the draft tool (cancelled), then run it by name: the launch path has no draft hand-back
  await tools.get("workflow_goal_draft").execute("call", { name: "fix-csv", objective: "Make the CSV tests pass.", request: "고쳐줘",
    checks: [{ kind: "human", statement: "Looks right" }], changes: ["src/csv.mjs"] }, new AbortController().signal, undefined, ctx);
  answer = "Change";
  dialogs.length = 0;
  await commands.get("workflow").handler("goal run fix-csv 고쳐줘", ctx).catch(error => notices.push(String(error?.message ?? error)));
  const shown = dialogs.find(dialog => dialog.title.startsWith("Run this Goal?\n"));
  assert.ok(shown, JSON.stringify({ dialogs: dialogs.map(d => d.title.slice(0, 80)), notices }));
  assert.deepEqual(shown.options, ["Run", "Change", "Cancel"]);
  assert.deepEqual(editor, ["Change the Goal fix-csv: use npm test instead"]);
  assert.ok(notices.some(message => /Not started\. Your change is in the editor/.test(String(message))), JSON.stringify(notices));
  assert.deepEqual((await readdir(join(cwd, ".pi", "workflows"))).filter(name => name.startsWith("workflow_")), [], "Change starts no run");
});
