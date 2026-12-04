import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { channel as diagnosticsChannel } from "node:diagnostics_channel";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  observeGoalWorkspaceReferences,
  observeGoalWorkspaceOrigin,
  prepareGoalWorkspaceHost,
  resolveGoalWorkspaceReadableSource,
} from "../../.tmp/unit/goal-workspace-host.js";
import {
  captureGoalNativeReadWitness,
  openGoalCandidateToolChannel,
  registerGoalCandidateTools,
} from "../../.tmp/unit/workflow-goal-workspace-tools.js";

async function fixture(t, observePage) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "goal-reference-budget-")));
  const origin = join(root, "origin");
  await mkdir(origin);
  const bytes = Buffer.alloc(53_310, 97);
  const references = Array.from({ length: 31 }, (_, index) => `ref-${String(index).padStart(2, "0")}.txt`);
  for (const path of references)
    await writeFile(join(origin, path), path === references[0] ? bytes : "immutable reference\n", { mode: 0o444 });
  const request = {
    originRoot: origin, workspaceRoot: join(root, "candidate"), workspaceId: "reference-budget",
    mode: "mutation", repository: "nonGit", scope: Array.from({ length: 12 }, (_, index) => `out-${index}.txt`).sort(),
    referencePaths: references, protectedPaths: references.slice(0, 10), artifactRoot: join(root, "source"),
  };
  request.expectedReferenceManifest = await observeGoalWorkspaceReferences(request);
  const workspace = await prepareGoalWorkspaceHost(request, { assertCurrent() {}, assertLive() {} });
  const wrapped = { ...workspace, async readSourcePage(...args) {
    const result = await workspace.readSourcePage(...args);
    observePage();
    return result;
  } };
  const stopped = new AbortController();
  const opened = await openGoalCandidateToolChannel({
    directory: join(root, "rpc"), evidenceRoot: join(root, "operations"), identity: { test: "reference-budget" },
    attemptKey: "reference-budget", workspace: wrapped, tools: ["goal_candidate_read"],
    assertCurrent: async () => "original-budget-authority", assertLive() { stopped.signal.throwIfAborted(); }, stopped: stopped.signal,
  });
  const tools = new Map();
  registerGoalCandidateTools({ registerTool(tool) { tools.set(tool.name, tool); }, setActiveTools() {}, on() {} }, opened.channel);
  t.after(async () => { await opened.drain().catch(() => undefined); await workspace.cleanup(); await rm(root, { recursive: true }); });
  return { root, workspace, opened, stopped, read: tools.get("goal_candidate_read"), path: references[0], bytes };
}

function turn(id, params, result) {
  return [{ role: "assistant", content: [{ type: "toolCall", id, name: "goal_candidate_read", arguments: params }] },
    { role: "toolResult", toolCallId: id, toolName: "goal_candidate_read", content: result.content, isError: false }];
}

test("reference batches yield acknowledged progress before the unchanged hard deadline", async t => {
  let clock = 0, advance = true;
  t.mock.method(performance, "now", () => clock);
  const f = await fixture(t, () => { if (advance) clock += 8_000; });
  const firstParams = { path: f.path, cursor: "", maxPages: 32 };
  const first = await f.read.execute("budget-first", firstParams);
  assert.equal(first.details.status, "partial");
  assert.equal(first.details.stopReason, "time-budget");
  assert.equal(first.details.returnedPages, 2);
  assert.equal(first.details.eof, false);
  assert.equal(first.details.historicalPages, undefined);
  const expected = [await resolveGoalWorkspaceReadableSource(f.workspace, f.path)];
  const partialWitness = captureGoalNativeReadWitness({ messages: turn("budget-first", firstParams, first) }, "reference-budget");
  assert.throws(() => f.opened.assertNativeReadCoverage(expected, partialWitness), /EOF|cursor gap/);
  advance = false;
  const nextParams = { path: f.path, cursor: first.details.nextCursor, maxPages: 32 };
  const next = await f.read.execute("budget-next", nextParams);
  assert.equal(next.details.status, "ok");
  assert.equal(next.details.eof, true);
  const pages = [...first.details.pages, ...next.details.pages];
  assert.deepEqual(Buffer.concat(pages.map(value => Buffer.from(value.page.content, value.page.encoding))), f.bytes);
  assert.equal(new Set(pages.map(value => value.operationId)).size, pages.length);
  const witness = captureGoalNativeReadWitness({ messages: [...turn("budget-first", firstParams, first), ...turn("budget-next", nextParams, next)] }, "reference-budget");
  assert.doesNotThrow(() => f.opened.assertNativeReadCoverage(expected, witness));
  await f.opened.drain();
  assert.doesNotThrow(() => f.opened.assertCompleteSourceReadCoverage(expected));
  assert.deepEqual(await readFile(join(f.root, "origin", f.path)), f.bytes);
});

test("reference batch budget does not hide an aborted sent operation as normal partial progress", async t => {
  let clock = 0, calls = 0, stop;
  t.mock.method(performance, "now", () => clock);
  const f = await fixture(t, () => {
    clock += 8_000;
    if (++calls === 2) stop.abort(new Error("real original caller cancellation"));
  });
  stop = f.stopped;
  const result = await f.read.execute("cancel-budget", { path: f.path, cursor: "", maxPages: 32 });
  assert.equal(result.details.status, "unknown");
  assert.equal(result.details.stopReason, "unknown");
  assert.equal(result.details.historicalPages, true);
  assert.notEqual(result.details.stopReason, "time-budget");
  await assert.rejects(f.opened.drain(), /UNKNOWN/);
  assert.throws(() => captureGoalNativeReadWitness({ messages: turn("cancel-budget", { path: f.path, cursor: "", maxPages: 32 }, result) }, "reference-budget"), /UNKNOWN|historical/);
});

test("Git origin batches manifest metadata without caching tracked bytes", async t => {
  const root = await mkdtemp(join(tmpdir(), "goal-origin-query-"));
  t.after(() => rm(root, { recursive: true }));
  const git = args => execFileSync("git", args, { cwd: root });
  git(["init", "-q"]);
  git(["config", "user.name", "Origin Test"]);
  git(["config", "user.email", "origin@example.invalid"]);
  await writeFile(join(root, "tracked.txt"), "head");
  await writeFile(join(root, "run.sh"), "echo head\n");
  await chmod(join(root, "run.sh"), 0o755);
  git(["add", "."]);
  git(["commit", "-qm", "origin fixture"]);
  await writeFile(join(root, "tracked.txt"), "index");
  git(["add", "tracked.txt"]);
  await writeFile(join(root, "tracked.txt"), "worktree");
  let commands = [];
  const events = diagnosticsChannel("child_process");
  const observe = ({ process: child }) => child.once("spawn", () => {
    if (child.spawnfile === "git") commands.push(child.spawnargs);
  });
  events.subscribe(observe);
  t.after(() => events.unsubscribe(observe));
  const request = { originRoot: root, repository: "git", scope: ["run.sh", "tracked.txt", ...Array.from({ length: 12 }, (_, i) => `absent-${i}.txt`)].sort() };
  const first = await observeGoalWorkspaceOrigin(request);
  assert.equal(commands.filter(args => args.includes("ls-tree")).length, 2, "capture and revalidation each query HEAD metadata once for the entire manifest");
  assert.equal(commands.filter(args => args.includes("ls-files")).length, 2, "capture and revalidation each query index metadata once for the entire manifest");
  const file = first.files.find(value => value.path === "tracked.txt");
  assert.equal(Buffer.from(file.head.hex, "hex").toString(), "head");
  assert.equal(Buffer.from(file.index.hex, "hex").toString(), "index");
  assert.equal(Buffer.from(file.worktree.hex, "hex").toString(), "worktree");
  assert.equal(first.files.find(value => value.path === "run.sh").head.mode, "0755");
  assert(first.files.filter(value => value.path.startsWith("absent-")).every(value => value.head === null && value.index === null && value.worktree === null));
  commands = [];
  await writeFile(join(root, "tracked.txt"), "changed!");
  const next = await observeGoalWorkspaceOrigin(request);
  assert.equal(Buffer.from(next.files.find(value => value.path === "tracked.txt").worktree.hex, "hex").toString(), "changed!", "same-length replacement is observed from full bytes, not a cached listing or stat");
  assert.equal(commands.filter(args => args.includes("ls-tree")).length, 2);
  assert.equal(commands.filter(args => args.includes("ls-files")).length, 2);
});
