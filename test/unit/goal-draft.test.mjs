import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  GOAL_DRAFT_DEFAULTS,
  GoalDraftError,
  goalDefinitionFromDraft,
  goalDraftInstruction,
  goalDraftName,
} from "../../.tmp/unit/goal-draft.js";
import workflowExtension from "../../.tmp/unit/extension.js";
import { saveGoalDraftFile, setGoalDraftSaveHookForTests } from "../../.tmp/unit/goal-draft-store.js";
import { GOAL_APPROVAL_OPTIONAL_NOTE, goalApprovalRequired } from "../../.tmp/unit/goal-approval.js";

// Most tests below cover the Run / Change / Cancel dialog, so they keep approval required.
// The optional-approval tests (the default) unset it for their own duration.
process.env.PI_WORKFLOW_GOAL_APPROVAL = "required";
function withOptionalApproval(t, value) {
  const prior = process.env.PI_WORKFLOW_GOAL_APPROVAL;
  if (value === undefined) delete process.env.PI_WORKFLOW_GOAL_APPROVAL;
  else process.env.PI_WORKFLOW_GOAL_APPROVAL = value;
  t.after(() => { process.env.PI_WORKFLOW_GOAL_APPROVAL = prior; });
}

const files = new Set(["test/csv.test.mjs", "src/csv.mjs", "README.md"]);
const isFile = path => files.has(path) ? "file" : path === "src" || path === "test" ? "directory" : "missing";
const commandCheck = { kind: "command", command: ["node", "--test", "test/csv.test.mjs"] };

test("draft references are explicit existing read-only inputs, not inferred from protection or command arguments", () => {
  const { definition } = goalDefinitionFromDraft(
    {
      name: "refs",
      objective: "Explain",
      references: ["README.md"],
      protect: ["README.md"],
      checks: [{ kind: "rubric", statement: "Correct" }],
    },
    isFile,
  );
  assert.deepEqual(definition.goal.authority.allowedPaths, []);
  assert.deepEqual(definition.goal.authority.referencePaths, ["README.md"]);
  assert.equal(definition.goal.criteria[0].verifier.subject.path, "$.result");
  assert.equal(
    definition.goal.authority.allowedEffects.includes("candidate-write"),
    false,
  );
  const coding = goalDefinitionFromDraft(
    {
      name: "coding-refs",
      objective: "Fix",
      changes: ["src/csv.mjs"],
      references: ["README.md"],
      checks: [commandCheck],
    },
    isFile,
  ).definition;
  assert.deepEqual(coding.goal.authority.referencePaths, ["README.md"]);
  assert.deepEqual(coding.goal.authority.protectedPaths, ["test/csv.test.mjs"]);
  const legacy = goalDefinitionFromDraft(
    {
      name: "legacy",
      objective: "Fix",
      changes: ["src/csv.mjs"],
      checks: [commandCheck],
    },
    isFile,
  ).definition;
  assert.equal(Object.hasOwn(legacy.goal.authority, "referencePaths"), false);
  for (const references of [["missing"], ["src"], ["src/csv.mjs"]])
    assert.throws(
      () =>
        goalDefinitionFromDraft(
          {
            name: "bad-ref",
            objective: "Fix",
            changes: ["src/csv.mjs"],
            references,
            checks: [commandCheck],
          },
          isFile,
        ),
      GoalDraftError,
    );
});

test("a draft becomes a Goal definition with visible defaults and protected test files", () => {
  const { definition, automatic } = goalDefinitionFromDraft({
    name: "Fix CSV parser!", objective: "  Make parseCsvLine handle quoted fields.  ",
    checks: [commandCheck], changes: ["src/csv.mjs", "src/quote.mjs"],
  }, isFile);
  assert.equal(definition.name, "fix-csv-parser");
  assert.equal(definition.goal.objective, "Make parseCsvLine handle quoted fields.");
  assert.deepEqual(definition.goal.criteria, [{ id: "done", verifier: { kind: "deterministic", producerId: "command-exit-v1",
    target: "candidate", subject: { resultSlot: "result", artifact: "control" }, config: { argv: ["node", "--test", "test/csv.test.mjs"] } } }]);
  assert.deepEqual(definition.goal.authority, { allowedPaths: ["src/csv.mjs", "src/quote.mjs"], protectedPaths: ["test/csv.test.mjs"],
    allowedEffects: ["read", "candidate-write", "verify", "origin-apply", "workflow-create"] });
  assert.deepEqual(definition.goal.limits, { requests: GOAL_DRAFT_DEFAULTS.requests, generations: GOAL_DRAFT_DEFAULTS.generations });
  assert.equal(definition.defaults, undefined, "Fast stays off unless asked");
  assert.deepEqual(automatic, ["test/csv.test.mjs is protected because a check runs it."]);
});

test("a draft keeps the user's own choices: no applying, limits, Fast and other check kinds", () => {
  const { definition, automatic } = goalDefinitionFromDraft({
    name: "docs", objective: "Explain the parser.",
    checks: [{ kind: "rubric", statement: "The README explains quoting." }, { kind: "human", statement: "Reads well" },
      { ...commandCheck, cwd: "pkg", timeoutSeconds: 30 }],
    changes: ["README.md", "test/csv.test.mjs"], protect: ["LICENSE"], applyToFiles: false,
    maxTries: 3, maxRequests: 12, fast: true,
  }, isFile);
  assert.deepEqual(definition.goal.criteria.map(c => [c.id, c.verifier.producerId]), [
    ["done", "json-control-rubric-v1"], ["done-2", "human-acceptance-v1"], ["done-3", "command-exit-v1"]]);
  const exact = goalDefinitionFromDraft({ name: "json", objective: "Return JSON", checks: [{ kind: "exact", expected: { ok: true } }] }, isFile);
  assert.deepEqual(exact.definition.goal.criteria[0].verifier.config, { comparison: "canonical-json-equality", expected: { ok: true } });
  assert.equal(exact.definition.goal.criteria[0].verifier.subject.path, "$.result");
  assert.deepEqual(definition.goal.criteria[2].verifier.config, { argv: ["node", "--test", "test/csv.test.mjs"], cwd: "pkg", timeoutMs: 30000 });
  assert.deepEqual(definition.goal.authority.allowedEffects, ["read", "candidate-write", "verify", "workflow-create"]);
  assert.deepEqual(definition.goal.authority.protectedPaths, ["LICENSE"], "a file the user allows to change is not protected");
  assert.deepEqual(automatic, []);
  assert.deepEqual(definition.goal.limits, { requests: 12, generations: 3 });
  assert.deepEqual(definition.defaults, { fast: "on" });
  const here = goalDefinitionFromDraft({ name: "here", objective: "o", checks: [{ ...commandCheck, cwd: "." }], changes: ["src/csv.mjs"] }, isFile);
  assert.deepEqual(here.definition.goal.criteria[0].verifier.config, { argv: ["node", "--test", "test/csv.test.mjs"] },
    "the project directory itself needs no cwd");
  assert.deepEqual(here.definition.goal.authority.protectedPaths, ["test/csv.test.mjs"]);
  const readOnly = goalDefinitionFromDraft({ name: "check", objective: "o", checks: [{ kind: "human", statement: "ok" }] }, isFile);
  assert.deepEqual(readOnly.definition.goal.authority.allowedEffects, ["read", "verify", "workflow-create"]);
});

test("draft checks select physical candidate evidence for coding and result data for noncoding", async () => {
  const { readSimpleJsonPath } = await import("../../.tmp/unit/workflow-runtime.js");
  for (const kind of ["rubric", "human"]) for (const coding of [false, true]) {
    const { definition } = goalDefinitionFromDraft({ name: "subject", objective: "Use the real evidence",
      checks: [{ kind, statement: "The answer is correct" }], ...(coding ? { changes: ["src/csv.mjs"] } : {}) }, isFile);
    const subject = definition.goal.criteria[0].verifier.subject;
    const candidate = { schemaVersion: 1, workspaceId: "fixture", baselineHash: "a".repeat(64), files: [] };
    const evidence = coding ? { schema: "goal-candidate-evidence-v1", candidate } : { result: { answer: 42 } };
    assert.equal(subject.path, coding ? "$.candidate" : "$.result");
    assert.deepEqual(readSimpleJsonPath(evidence, subject.path), coding ? candidate : { answer: 42 });
  }
  assert.throws(() => goalDefinitionFromDraft({ name: "exact-code", objective: "Return exact JSON",
    changes: ["src/csv.mjs"], checks: [{ kind: "exact", expected: { answer: 42 } }] }, isFile),
    /Exact JSON checks.*returned JSON.*command check/);
});

test("an unusable draft is refused with a reason the model can act on", () => {
  for (const [draft, reason] of [
    [null, /must be an object/],
    [{ name: "--", objective: "o", checks: [commandCheck] }, /letters or digits/],
    [{ name: "x", objective: " ", checks: [commandCheck] }, /objective/],
    [{ name: "x", objective: "o", checks: [] }, /at least one/],
    [{ name: "x", objective: "o", checks: Array(9).fill({ kind: "human", statement: "s" }) }, /at most 8/],
    [{ name: "x", objective: "o", checks: [{ kind: "command", command: [] }], changes: ["src/csv.mjs"] }, /check 1 needs "command"/],
    [{ name: "x", objective: "o", checks: [commandCheck], changes: ["src"] }, /changes must list exact files, not directories or other entries: src\./],
    [{ name: "x", objective: "o", checks: [commandCheck], changes: ["src/csv.mjs"], protect: ["test"] }, /protect must list exact files/],
    [{ name: "x", objective: "o", checks: [{ kind: "rubric" }] }, /check 1 needs "statement"/],
    [{ name: "x", objective: "o", checks: [{ kind: "exact" }] }, /check 1 needs "expected"/],
    [{ name: "x", objective: "o", checks: [{ kind: "shell" }] }, /kind must be one of/],
    [{ name: "x", objective: "o", checks: [commandCheck] }, /list the files the Goal may change/],
    [{ name: "x", objective: "o", checks: [commandCheck], changes: ["../outside"] }, /inside the project/],
    [{ name: "x", objective: "o", checks: [commandCheck], changes: ["/etc"] }, /inside the project/],
    [{ name: "x", objective: "o", checks: [{ kind: "human", statement: "s" }], maxTries: 0 }, /maxTries/],
    [{ name: "x", objective: "o", checks: [{ kind: "human", statement: "s" }], maxCostUsd: -1 }, /maxCostUsd/],
    [{ name: "x", objective: "o", checks: [{ kind: "human", statement: "s" }], maxCostUsd: 0.5 }, /Dollar-capped Goals cannot run yet/],
  ]) assert.throws(() => goalDefinitionFromDraft(draft, isFile), error => error instanceof GoalDraftError && reason.test(error.message),
    JSON.stringify(draft));
  assert.equal(goalDraftName("  CSV Parser: Quotes  "), "csv-parser-quotes");
});

test("the drafting instruction asks the model to look first and ask only when essential", () => {
  const withObjective = goalDraftInstruction("make csv tests pass");
  assert.match(withObjective, /this as a Goal: make csv tests pass/);
  assert.match(withObjective, /Ask the user one short question only if something essential is missing/);
  assert.match(withObjective, /call workflow_goal_draft/);
  assert.match(withObjective, /exact files the work needs to change or create \(not directories\)/);
  assert.match(goalDraftInstruction(""), /what they asked for in this conversation/);
});

function surface() {
  const commands = new Map(), tools = new Map(), handlers = new Map(), sent = [];
  workflowExtension({
    on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); },
    registerCommand(name, value) { commands.set(name, value); },
    registerTool(value) { tools.set(value.name, value); },
    getThinkingLevel() { return "high"; },
    sendMessage(message, options) { sent.push({ message, options }); },
  });
  return { commands, tools, handlers, sent };
}

function tuiContext(cwd, ui) {
  return { cwd, hasUI: true, mode: "tui", model: { provider: "openai", id: "gpt-5.1" },
    modelRegistry: { getAvailable: () => [{ provider: "openai", id: "gpt-5.1", name: "gpt-5.1", reasoning: true }] },
    sessionManager: { getSessionId: () => "draft-session", getSessionFile: () => join(cwd, "session.jsonl"), getCwd: () => cwd },
    ui: { notify() {}, setStatus() {}, setWidget() {}, confirm: async () => { throw new Error("no plain confirmation"); }, ...ui } };
}

async function project(t) {
  const cwd = await mkdtemp(join(tmpdir(), "goal-draft-tool-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "src")); await mkdir(join(cwd, "test"));
  await writeFile(join(cwd, "src", "csv.mjs"), "export const x = 1;\n");
  await writeFile(join(cwd, "test", "csv.test.mjs"), "import test from 'node:test';\n");
  return cwd;
}

const draft = { name: "fix-csv", objective: "Make the CSV tests pass.", request: "고쳐줘",
  checks: [{ kind: "human", statement: "The parser output looks right" }], changes: ["src/csv.mjs"] };
const text = result => result.content.map(part => part.text).join("\n");

test("bare /workflow goal and create hand the conversation to the model without fixed questions or launch", async t => {
  const cwd = await project(t);
  for (const [args, content] of [["goal", /what they asked for in this conversation/],
    ["goal ", /what they asked for in this conversation/], ["goal create make the csv tests pass", /this as a Goal: make the csv tests pass/]]) {
    const { commands, sent } = surface();
    const notices = [];
    await commands.get("workflow").handler(args, tuiContext(cwd, {
      input: async () => { throw new Error("no fixed question"); },
      select: async () => { throw new Error("no fixed question"); },
      notify(message) { notices.push(message); },
    }));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].message.customType, "workflow-goal-draft");
    assert.equal(sent[0].message.display, false);
    assert.match(sent[0].message.content, content);
    assert.deepEqual(sent[0].options, { triggerTurn: true, deliverAs: "followUp" });
    assert.match(notices.join("\n"), /It will ask you to confirm before anything runs/);
    assert.deepEqual(await readdir(cwd), ["src", "test"], "nothing is saved or started by the command itself");
  }
});

test("/workflow goal <request> passes the full inline request to drafting without create or fixed questions", async t => {
  const cwd = await project(t);
  for (const request of ["테스트가 통과하도록 CSV 파서를 고쳐줘", "fix parsing of \"a  b.csv\" with 3 tries",
    "runbook.md의 예제를 고쳐줘", "Keep this line\nand this second line", "--manual is request text, not the wizard",
    '"run npm test and fix its failures"']) {
    const { commands, sent } = surface();
    const notices = [];
    await commands.get("workflow").handler(`goal ${request}`, tuiContext(cwd, {
      input: async () => { throw new Error("no fixed question"); },
      select: async () => { throw new Error("no fixed question"); },
      notify(message, level) { notices.push({ message, level }); },
    }));
    assert.equal(sent.length, 1, JSON.stringify(notices));
    assert.equal(sent[0].message.customType, "workflow-goal-draft");
    assert.equal(sent[0].message.display, false);
    assert.ok(sent[0].message.content.startsWith(`The user wants to work toward this as a Goal: ${request}\n\nPrepare it`),
      "quotes, spaces, line breaks and the whole request reach the drafting model unchanged");
    assert.deepEqual(sent[0].options, { triggerTurn: true, deliverAs: "followUp" });
    assert.equal(notices.some(n => n.level === "error"), false);
    assert.deepEqual(await readdir(cwd), ["src", "test"], "the command neither saves nor starts a Goal before consent");
  }
});

test("inline Goal help advertises the request syntax while reserved commands and RPC still refuse invalid use", async t => {
  const cwd = await project(t);
  const { commands, sent } = surface();
  const notices = [];
  const ctx = tuiContext(cwd, {
    input: async () => { throw new Error("invalid commands must not open an input"); },
    select: async () => { throw new Error("invalid commands must not open a selector"); },
    notify(message, level) { notices.push({ message, level }); },
  });
  await commands.get("workflow").handler("goal help", ctx);
  assert.match(notices.at(-1).message, /^  \/workflow goal <what you want> +Prepare the Goal, then confirm$/m);
  for (const [args, message] of [["goal pause", /exactly one workflow run ID/], ["goal judge", /exactly one workflow run ID/],
    ["goal profile", /exactly one workflow run ID/], ["goal run", /Goal run needs a saved Goal definition/],
    ["goal run csv-parser", /This Goal run needs a request/], ["goal protected help", /protected Goal interface is not part/],
    ...["apply", "background", "wait"].map(action => [`goal ${action} workflow_owned`, /Unsupported Goal action/])]) {
    await commands.get("workflow").handler(args, ctx);
    assert.equal(notices.at(-1).level, "error", args);
    assert.match(notices.at(-1).message, message, args);
  }
  await commands.get("workflow").handler("goal 테스트를 고쳐줘", { ...ctx, mode: "rpc" });
  assert.equal(notices.at(-1).level, "error");
  assert.match(notices.at(-1).message, /require the interactive Pi TUI/);
  assert.equal(sent.length, 0, "management errors and non-TUI calls must not become drafting requests");
  assert.deepEqual(await readdir(cwd), ["src", "test"]);
});

test("the draft tool saves the draft and asks once: Run, Change or Cancel", async t => {
  const cwd = await project(t);
  const { tools, handlers } = surface();
  // A live Pi session, as when the model calls the tool in the TUI.
  for (const fn of handlers.get("session_start") ?? []) await fn({}, tuiContext(cwd, {}));
  t.after(async () => { for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, tuiContext(cwd, {})); });
  const tool = tools.get("workflow_goal_draft");
  const dialogs = [];
  const cancelled = await tool.execute("call", draft, new AbortController().signal, undefined, tuiContext(cwd, {
    async select(title, options) {
      dialogs.push({ title, options });
      return title.startsWith("Run this Goal?") ? "Cancel" : options[0];
    },
    input: async () => { throw new Error("no question on cancel"); },
  }));
  const consent = dialogs.find(dialog => dialog.title.startsWith("Run this Goal?\n"));
  assert.ok(consent, JSON.stringify(dialogs.map(d => d.title.slice(0, 60))));
  assert.deepEqual(consent.options, ["Run", "Change", "Cancel"]);
  assert.match(consent.title, /^  fix-csv; Make the CSV tests pass\.\n  This time: 고쳐줘$/m);
  assert.match(consent.title, /^    • You accept that: The parser output looks right$/m);
  assert.match(consent.title, /^  May change\n    • src\/csv\.mjs$/m);
  assert.match(text(cancelled), /^The user cancelled\. Nothing was started\. The draft stays saved in \.pi\/workflows\/fix-csv\.json\.$/);
  const saved = JSON.parse(await readFile(join(cwd, ".pi", "workflows", "fix-csv.json"), "utf8"));
  assert.equal(saved.name, "fix-csv");
  assert.deepEqual(saved.goal.limits, { requests: 40, generations: 10 });
  const runs = (await readdir(join(cwd, ".pi", "workflows"))).filter(name => name.startsWith("workflow_"));
  assert.deepEqual(runs, [], "a cancelled consent creates no run");

  // "Change something" asks what to change and hands it back to the model; the draft is revised in place.
  const changed = await tool.execute("call", { ...draft, checks: [{ kind: "human", statement: "Looks right to me" }] },
    new AbortController().signal, undefined, tuiContext(cwd, {
      select: async (title, options) => title.startsWith("Run this Goal?") ? "Change" : options[0],
      input: async title => { assert.equal(title, "What should change?"); return "use npm test instead"; },
    }));
  assert.match(text(changed), /^The user wants changes before running it: "use npm test instead"\. Revise the draft and call workflow_goal_draft again/);
  const revised = JSON.parse(await readFile(join(cwd, ".pi", "workflows", "fix-csv.json"), "utf8"));
  assert.equal(revised.goal.criteria[0].verifier.config.condition.statement, "Looks right to me");
});

test("a read-only protected file stays unchanged through command preflight and no Goal starts without consent", async t => {
  const cwd = await project(t);
  await mkdir(join(cwd, "sealed"));
  const file = join(cwd, "sealed", "BUNDLE.json"), bytes = '{"consumed":true}\n';
  await writeFile(file, bytes);
  await chmod(file, 0o444);
  const { tools, handlers } = surface();
  for (const fn of handlers.get("session_start") ?? []) await fn({}, tuiContext(cwd, {}));
  t.after(async () => { for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, tuiContext(cwd, {})); });
  const dialogs = [];
  const result = await tools.get("workflow_goal_draft").execute("call", { ...draft, name: "sealed-csv",
    checks: [commandCheck], protect: ["sealed/BUNDLE.json"] }, new AbortController().signal, undefined, tuiContext(cwd, {
    async select(title, options) { dialogs.push({ title, options }); return title.startsWith("Run this Goal?") ? "Cancel" : options[0]; },
    input: async () => { throw new Error("no fixed questions"); },
  }));
  const consent = dialogs.find(dialog => dialog.title.startsWith("Run this Goal?\n"));
  if (process.platform === "darwin") {
    assert.ok(consent, text(result));
    assert.deepEqual(consent.options, ["Run", "Change", "Cancel"]);
    assert.match(consent.title, /sealed\/BUNDLE\.json/);
    assert.match(text(result), /^The user cancelled\. Nothing was started\./);
  } else {
    assert.equal(consent, undefined);
    assert.match(text(result), /^The Goal could not be prepared: Goal command verifier requires the macOS sandbox/);
  }
  assert.equal(await readFile(file, "utf8"), bytes);
  assert.equal((await stat(file)).mode & 0o7777, 0o444);
  const saved = JSON.parse(await readFile(join(cwd, ".pi", "workflows", "sealed-csv.json"), "utf8"));
  assert.ok(saved.goal.authority.protectedPaths.includes("sealed/BUNDLE.json"));
  assert.deepEqual((await readdir(join(cwd, ".pi", "workflows"))).filter(name => name.startsWith("workflow_")), []);
});

test("the draft tool never overwrites a definition it did not write and never runs without the screen", async t => {
  const cwd = await project(t);
  const { tools } = surface();
  const tool = tools.get("workflow_goal_draft");
  await mkdir(join(cwd, ".pi", "workflows"), { recursive: true });
  await writeFile(join(cwd, ".pi", "workflows", "mine.json"), "{\"user\":true}\n");
  const noUi = { cwd, hasUI: false, mode: "print" };
  const refused = await tool.execute("call", { ...draft, name: "mine" }, new AbortController().signal, undefined, noUi);
  assert.match(text(refused), /mine\.json already exists and was not drafted in this session; choose another name/);
  assert.equal(await readFile(join(cwd, ".pi", "workflows", "mine.json"), "utf8"), "{\"user\":true}\n");
  const saved = await tool.execute("call", { ...draft, name: "headless" }, new AbortController().signal, undefined, noUi);
  assert.match(text(saved), /^Saved the draft in \.pi\/workflows\/headless\.json\. A Goal can only be started from the interactive Pi screen, so nothing was started\.$/);
  const invalid = await tool.execute("call", { ...draft, checks: [] }, new AbortController().signal, undefined, noUi);
  assert.match(text(invalid), /^The draft cannot be used: checks must list at least one way/);
});

test("the control tool needs the screen, says when no Goal fits, and asks before pausing", async t => {
  const cwd = await project(t);
  const { tools } = surface();
  const tool = tools.get("workflow_goal_control");
  const headless = await tool.execute("call", { action: "pause" }, new AbortController().signal, undefined, { cwd, hasUI: false, mode: "print" });
  assert.match(text(headless), /only from the interactive Pi screen/);
  const none = await tool.execute("call", { action: "pause" }, new AbortController().signal, undefined, tuiContext(cwd, {
    select: async () => { throw new Error("nothing to choose"); } }));
  assert.equal(text(none), "No Goal is running in this project.");
  const noneStopped = await tool.execute("call", { action: "continue" }, new AbortController().signal, undefined, tuiContext(cwd, {
    select: async () => { throw new Error("nothing to choose"); } }));
  assert.equal(text(noneStopped), "No stopped Goal in this project can be continued.");
  const unknown = await tool.execute("call", { action: "stop", goal: "nope" }, new AbortController().signal, undefined, tuiContext(cwd, {
    select: async () => { throw new Error("nothing to choose"); } }));
  assert.equal(text(unknown), "No Goal in this project matches \"nope\".");
  const bad = await tool.execute("call", { action: "apply" }, new AbortController().signal, undefined, tuiContext(cwd, {}));
  assert.equal(text(bad), "action must be pause, stop, continue or judge.");
});

test("the control tool asks which Goal when several fit, and nothing changes unless the user confirms", async t => {
  const cwd = await project(t);
  for (const [runId, name, updatedAt] of [["workflow_aa1_one", "csv-parser", "2026-11-11T01:00:00.000Z"],
    ["workflow_bb2_two", "docs", "2026-11-11T02:00:00.000Z"]]) {
    await mkdir(join(cwd, ".pi", "workflows", runId), { recursive: true });
    await writeFile(join(cwd, ".pi", "workflows", runId, "run.json"), JSON.stringify({ schemaVersion: 1, runId, name, status: "running",
      cwd, updatedAt, goalParticipation: { schemaVersion: 1, resumeRequired: false, goalPaths: ["goal"] },
      tasks: [{ taskId: "task-1", specId: "goal.main", kind: "goal", status: "running" }] }));
  }
  const before = await readFile(join(cwd, ".pi", "workflows", "workflow_aa1_one", "run.json"), "utf8");
  const { tools } = surface();
  const tool = tools.get("workflow_goal_control");
  const dialogs = [];
  const none = await tool.execute("call", { action: "pause" }, new AbortController().signal, undefined, tuiContext(cwd, {
    async select(title, options) { dialogs.push({ title, options }); return "None"; } }));
  assert.deepEqual(dialogs, [{ title: "Which Goal should Pi pause?",
    options: ["docs · running · workflow_bb2_two", "csv-parser · running · workflow_aa1_one", "None"] }], "newest first");
  assert.equal(text(none), "The user did not choose a Goal; nothing was changed.");
  dialogs.length = 0;
  const kept = await tool.execute("call", { action: "stop", goal: "csv-parser" }, new AbortController().signal, undefined, tuiContext(cwd, {
    async select(title, options) { dialogs.push({ title, options }); return "Keep it running"; } }));
  assert.deepEqual(dialogs, [{ title: "Stop the Goal csv-parser now?\n\n  The model request in progress is cut off.\n" +
    "  It can be continued later as a new run, after you confirm again.", options: ["Stop it now", "Keep it running"] }]);
  assert.equal(text(kept), "The user chose to keep the Goal csv-parser running.");
  // A Goal that already finished is named as such; no dialog is shown.
  await writeFile(join(cwd, ".pi", "workflows", "workflow_bb2_two", "run.json"), JSON.stringify({ schemaVersion: 1,
    runId: "workflow_bb2_two", name: "docs", status: "completed", cwd, updatedAt: "2026-11-11T03:00:00.000Z",
    goalParticipation: { schemaVersion: 1, resumeRequired: false, goalPaths: ["goal"] },
    tasks: [{ taskId: "task-1", specId: "goal.main", kind: "goal", status: "completed" }] }));
  const finished = await tool.execute("call", { action: "pause", goal: "docs" }, new AbortController().signal, undefined,
    tuiContext(cwd, { select: async () => { throw new Error("no dialog for a finished Goal"); } }));
  assert.equal(text(finished), "The Goal docs has already finished, so there is nothing to pause.");
  assert.equal(await readFile(join(cwd, ".pi", "workflows", "workflow_aa1_one", "run.json"), "utf8"), before);
});

test("cancelled calls cannot save or act on a later affirmative dialog reply", async t => {
  const cwd = await project(t);
  const { tools, handlers } = surface();
  const ctx = tuiContext(cwd, {});
  for (const fn of handlers.get("session_start") ?? []) await fn({}, ctx);
  t.after(async () => { for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx); });
  const cancelled = AbortSignal.abort();
  await assert.rejects(tools.get("workflow_goal_draft").execute("c", draft, cancelled, undefined, ctx), /abort/i);
  await assert.rejects(readFile(join(cwd, ".pi", "workflows", "fix-csv.json")), { code: "ENOENT" });
  await assert.rejects(tools.get("workflow_goal_control").execute("c", { action: "pause" }, cancelled, undefined, ctx), /abort/i);
  for (const action of ["draft", "pause", "stop"]) {
    const runId = "workflow_cc3_cancel";
    const dir = join(cwd, ".pi", "workflows", runId);
    await mkdir(dir, { recursive: true });
    const bytes = JSON.stringify({ schemaVersion: 1, runId, name: "live", cwd, status: "running", updatedAt: new Date().toISOString(),
      goalParticipation: { schemaVersion: 1, resumeRequired: false, goalPaths: ["goal"] },
      tasks: [{ taskId: "task-1", kind: "goal", specId: "goal.main", status: "running" }] });
    await writeFile(join(dir, "run.json"), bytes);
    const controller = new AbortController();
    let dialogSeen = false;
    const tool = tools.get(action === "draft" ? "workflow_goal_draft" : "workflow_goal_control");
    await assert.rejects(tool.execute("c", action === "draft" ? draft : { action, goal: runId }, controller.signal, undefined,
      tuiContext(cwd, { select: async (title, options) => {
        if (title.startsWith("Run this Goal?") || title.startsWith("Pause the Goal") || title.startsWith("Stop the Goal")) {
          dialogSeen = true; controller.abort();
        }
        return options[0];
      } })), /abort/i);
    assert.ok(dialogSeen, action);
    assert.equal(await readFile(join(dir, "run.json"), "utf8"), bytes);
    assert.deepEqual((await readdir(join(cwd, ".pi", "workflows"))).filter(x => x.startsWith("workflow_")), [runId]);
  }
});

test("saved ownership is session-local and never adopts later edits", async t => {
  const cwd = await project(t);
  const { tools, handlers } = surface();
  const tool = tools.get("workflow_goal_draft");
  const noUi = { ...tuiContext(cwd, {}), hasUI: false, mode: "print" };
  for (const fn of handlers.get("session_start") ?? []) await fn({}, noUi);
  const first = await tool.execute("c", draft, new AbortController().signal, undefined, noUi);
  assert.match(text(first), /Saved the draft/);
  const file = join(cwd, ".pi", "workflows", "fix-csv.json");
  const authored = await readFile(file, "utf8");
  await writeFile(file, `${authored} `);
  const edited = await tool.execute("c", draft, new AbortController().signal, undefined, noUi);
  assert.match(text(edited), /already exists and was not drafted in this session/);
  assert.equal(await readFile(file, "utf8"), `${authored} `);
  await writeFile(file, authored);
  for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, noUi);
  for (const fn of handlers.get("session_start") ?? []) await fn({}, noUi);
  const otherSession = await tool.execute("c", draft, new AbortController().signal, undefined, noUi);
  assert.match(text(otherSession), /already exists and was not drafted in this session/);
  assert.equal(await readFile(file, "utf8"), authored);
  for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, noUi);
});

test("draft publication stays in its pinned directory even if the pathname is replaced by a symlink", async t => {
  const cwd = await project(t);
  const outside = await project(t);
  const folder = join(cwd, ".pi", "workflows"); await mkdir(folder, { recursive: true });
  const file = join(folder, "test-draft.json");
  t.after(() => setGoalDraftSaveHookForTests());
  const saved = await saveGoalDraftFile(cwd, file, { own: true }, undefined, new AbortController().signal);
  assert.equal(saved.bytes, '{\n  "own": true\n}\n');
  await writeFile(file, "human edit");
  await assert.rejects(saveGoalDraftFile(cwd, file, { own: false }, saved, new AbortController().signal), /draft changed/);
  assert.equal(await readFile(file, "utf8"), "human edit");
  await writeFile(file, saved.bytes);
  for (const previous of [undefined, saved]) {
    setGoalDraftSaveHookForTests(async () => {
      await rename(folder, `${folder}-pinned`);
      await symlink(outside, folder);
    });
    await assert.rejects(saveGoalDraftFile(cwd, previous ? file : join(folder, "new-draft.json"), { outside: false }, previous,
      new AbortController().signal), /draft folder changed/);
    assert.deepEqual(await readdir(outside), ["src", "test"], "not even a temporary file is written outside");
    await rm(folder); await rename(`${folder}-pinned`, folder);
  }
});

test("failed and unsuccessful-finished Goals can be selected for continuation; achieved and recovered ones cannot", async t => {
  const cwd = await project(t);
  for (const [id, status, achieved] of [["failed", "failed", false], ["unfinished", "completed", false],
    ["achieved", "completed", true], ["recovered", "interrupted", false]]) {
    const runId = `workflow_${id}`;
    const dir = join(cwd, ".pi", "workflows", runId); await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "run.json"), JSON.stringify({ schemaVersion: 1, runId, name: id, cwd, status,
      updatedAt: "2026-11-11T03:00:00.000Z", goalParticipation: { schemaVersion: 1, resumeRequired: false, goalPaths: ["goal"] },
      tasks: [{ taskId: "task-1", specId: "goal.main", kind: "goal", status: "completed", ...(achieved ? { goal: { state: "engine:achieved" } } : {}) }] }));
    if (id === "recovered") await writeFile(join(dir, "goal-recovery.json"), JSON.stringify({ schema: "goal-recovery-marker-v1",
      state: "recovered", recoveredRunId: "workflow_successor" }));
  }
  const { tools } = surface();
  let asked = false;
  const result = await tools.get("workflow_goal_control").execute("c", { action: "continue" }, new AbortController().signal, undefined,
    tuiContext(cwd, { select: async (title, choices) => {
      asked = true; assert.equal(title, "Which Goal should Pi continue?");
      assert.equal(choices.length, 3); assert.ok(choices.some(x => x.startsWith("failed ·")));
      assert.ok(choices.some(x => x.startsWith("unfinished ·"))); return "None";
    } }));
  assert.ok(asked); assert.match(text(result), /nothing was changed/);
});

test("Goal tool rows use readable labels rather than argument or model-guidance dumps", () => {
  const { tools } = surface();
  const prepare = tools.get("workflow_goal_draft"), control = tools.get("workflow_goal_control");
  const rendered = component => component.render(80).map(line => line.trimEnd()).join("\n");
  assert.equal(rendered(prepare.renderCall({ name: "csv", objective: "internal draft values" })), "Prepare a Goal");
  assert.equal(rendered(control.renderCall({ action: "pause", goal: "workflow_internal" })), "Pause the Goal");
  assert.equal(rendered(control.renderCall(null)), "Control a Goal");
  assert.equal(rendered(prepare.renderResult({ content: [{ type: "text", text: "model instructions: revise and call workflow_goal_draft" }],
    details: { displayText: "Requested change: use three tries" } })), "Requested change: use three tries");
});

test("a requested dollar cap is refused before saving or asking the person to run", async t => {
  const cwd = await project(t); const { tools } = surface();
  const result = await tools.get("workflow_goal_draft").execute("c", { ...draft, maxCostUsd: 0.5 }, new AbortController().signal, undefined,
    tuiContext(cwd, { select: async () => { throw new Error("no consent for an unsupported cap"); } }));
  assert.match(text(result), /Dollar-capped Goals cannot run yet/);
  assert.match(text(result), /Do not remove the cap/);
  await assert.rejects(readFile(join(cwd, ".pi", "workflows", "fix-csv.json")), { code: "ENOENT" });
});

test("Goal approval is optional unless PI_WORKFLOW_GOAL_APPROVAL asks for it; unknown values keep asking", () => {
  for (const value of [undefined, "", " ", "optional", "OPTIONAL "])
    assert.equal(goalApprovalRequired(value === undefined ? {} : { PI_WORKFLOW_GOAL_APPROVAL: value }), false, String(value));
  for (const value of ["required", " Required", "yes", "requird"])
    assert.equal(goalApprovalRequired({ PI_WORKFLOW_GOAL_APPROVAL: value }), true, value);
});

test("with optional approval the drafting instruction, help and notices say no approval is needed", async t => {
  withOptionalApproval(t, undefined);
  assert.match(goalDraftInstruction("x"), /starts the Goal; approval is optional, so do not ask the user to run or approve it\./);
  assert.doesNotMatch(goalDraftInstruction("x"), /you cannot answer it/);
  const cwd = await project(t);
  const { commands, sent } = surface();
  const notices = [];
  const ctx = tuiContext(cwd, {
    input: async () => { throw new Error("no fixed question"); },
    select: async () => { throw new Error("no dialog"); },
    notify(message) { notices.push(message); },
  });
  await commands.get("workflow").handler("goal fix the csv tests", ctx);
  assert.equal(sent.length, 1);
  assert.match(sent[0].message.content, /approval is optional/);
  assert.equal(notices.at(-1), "Pi is preparing the Goal from your request. It shows the summary and starts it; no approval is needed.");
  await commands.get("workflow").handler("goal help", ctx);
  assert.match(notices.at(-1), /^  \/workflow goal <what you want> +Prepare the Goal and start it$/m);
  assert.match(notices.at(-1), /PI_WORKFLOW_GOAL_APPROVAL=required/);
  assert.doesNotMatch(notices.at(-1), /asks you to confirm/);
  assert.deepEqual(await readdir(cwd), ["src", "test"], "the command itself still neither saves nor starts anything");
});

test("with optional approval the draft tool shows the full summary and goes ahead without any dialog", async t => {
  withOptionalApproval(t, undefined);
  const cwd = await project(t);
  const { tools, handlers } = surface();
  for (const fn of handlers.get("session_start") ?? []) await fn({}, tuiContext(cwd, {}));
  t.after(async () => { for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, tuiContext(cwd, {})); });
  const tool = tools.get("workflow_goal_draft");
  assert.match(tool.description, /approval is optional/);
  assert.ok(tool.promptGuidelines.some(line => /Do not ask the user to press Run or to approve it/.test(line)));
  assert.equal(tool.promptGuidelines.some(line => /you cannot confirm for them/.test(line)), false);
  const notices = [], dialogs = [];
  const controller = new AbortController();
  // Stop right after the summary is shown: past that point the call proceeds exactly as after a Run click,
  // and a unit test must not launch Goal workers.
  await assert.rejects(tool.execute("call", draft, controller.signal, undefined, tuiContext(cwd, {
    async select(title, options) {
      dialogs.push(title);
      if (title.startsWith("Run this Goal?")) throw new Error("the Run dialog must not open");
      return options[0];
    },
    input: async () => { throw new Error("no question"); },
    notify(message, level) {
      notices.push({ message, level });
      if (message.startsWith("Starting this Goal\n")) controller.abort();
    },
  })), /abort/i);
  assert.equal(dialogs.some(title => title.startsWith("Run this Goal?")), false);
  const shown = notices.find(n => n.message.startsWith("Starting this Goal\n"));
  assert.ok(shown, JSON.stringify(notices.map(n => n.message.slice(0, 60))));
  assert.equal(shown.level, "info");
  assert.match(shown.message, /^  fix-csv; Make the CSV tests pass\.\n  This time: 고쳐줘$/m);
  assert.match(shown.message, /^    • You accept that: The parser output looks right$/m);
  assert.match(shown.message, /^  May change\n    • src\/csv\.mjs$/m);
  assert.ok(shown.message.endsWith(`\n\n${GOAL_APPROVAL_OPTIONAL_NOTE}`));
  assert.deepEqual((await readdir(join(cwd, ".pi", "workflows"))).filter(name => name.startsWith("workflow_")), [],
    "the cancelled call started nothing after the summary");
});

test("with optional approval the control tool pauses and stops without a dialog", async t => {
  withOptionalApproval(t, "optional");
  const cwd = await project(t);
  const runId = "workflow_dd4_live";
  await mkdir(join(cwd, ".pi", "workflows", runId), { recursive: true });
  await writeFile(join(cwd, ".pi", "workflows", runId, "run.json"), JSON.stringify({ schemaVersion: 1, runId, name: "csv-parser",
    status: "running", cwd, updatedAt: "2026-11-11T01:00:00.000Z",
    goalParticipation: { schemaVersion: 1, resumeRequired: false, goalPaths: ["goal"] },
    tasks: [{ taskId: "task-1", specId: "goal.main", kind: "goal", status: "running" }] }));
  const { tools } = surface();
  const tool = tools.get("workflow_goal_control");
  assert.match(tool.description, /Approval is optional/);
  assert.equal(tool.promptGuidelines.some(line => /you cannot confirm for them/.test(line)), false);
  for (const action of ["pause", "stop"]) {
    const dialogs = [];
    const result = await tool.execute("call", { action, goal: "csv-parser" }, new AbortController().signal, undefined, tuiContext(cwd, {
      async select(title, options) { dialogs.push(title); return options.at(-1); } }));
    assert.deepEqual(dialogs, [], action);
    // The fixture run is not live in this session, so reaching the live-host refusal shows the call went
    // straight to the action instead of asking (a dialog answer here would have kept it running).
    assert.match(text(result), /^That did not work: .*same-live-session host/, action);
  }
});
