import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { snapshotMemoryHeadlessArguments, assertMemorySdkParsedArguments } from "../../tools/release/goal-sdk-memory-arguments.mjs";
const jiti = createJiti(import.meta.url, { fsCache: false, esmEvalTempFile: false, tryNative: false, interopDefault: false });
const { buildPiArgv } = await jiti.import("../../tools/release/goal-sdk-memory-engine-candidate/src/runners/headless-argv.ts");
function argv(extra = {}) {
  return buildPiArgv({ agent: "metadata-only", task: "exact task\nbytes", model: "openai/model-DATA", thinking: "high", tools: [],
    systemPrompt: "literal system DATA", noExtensions: true, extensions: ["/exact/request.ts"], skills: [], ...extra }).slice(1);
}
function parserData(snapshot) {
  return { diagnostics: [], unknownFlags: new Map(), messages: [snapshot.prompt], fileArgs: [], mode: "json", print: true,
    model: snapshot.model, thinking: snapshot.thinking, systemPrompt: snapshot.systemPrompt, sessionId: snapshot.sessionId,
    ...(snapshot.sessionId === undefined ? { noSession: true } : {}),
    ...(snapshot.tools.length ? { tools: [...snapshot.tools] } : { noTools: true }), extensions: [...snapshot.extensions],
    noContextFiles: true, noSkills: true, noExtensions: true, excludeTools: ["subagent"] };
}

test("strict memory argv snapshots the actual candidate builder bytes with explicit model/effort/tools and no defaults", () => {
  for (const extra of [{}, { sessionId: "original-session-id-DATA", tools: ["goal_candidate_read", "goal_candidate_write"] }]) {
    const input = argv(extra), snapshot = snapshotMemoryHeadlessArguments(input);
    assert.deepEqual(snapshot.args, input); assert.equal(snapshot.prompt, "exact task\nbytes");
    assert.equal(snapshot.model, "openai/model-DATA"); assert.equal(snapshot.thinking, "high");
    assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.args) && Object.isFrozen(snapshot.tools));
    assert.equal(Object.hasOwn(snapshot, "approved"), false);
  }
});

test("strict argv rejects duplicate/unknown flags, key or resume injection, file args and incomplete explicit profile", () => {
  const input = argv();
  for (const bad of [[], ["--api-key", "not-a-secret", ...input], ["--resume", ...input], ["--offline", ...input],
    ["--model", "other/model", ...input], ["--extension", "/exact/request.ts", ...input],
    [...input.slice(0, -1), "@hidden-file"], [...input.slice(0, -1), "--help"],
    argv({ systemPrompt: undefined }), argv({ model: undefined }), argv({ thinking: undefined }), argv({ skills: ["/unqualified-skill.md"] }),
    argv({ noExtensions: false }), argv({ tools: ["read*"] }), argv({ tools: ["subagent"] }), argv({ tools: ["read", "read"] })])
    assert.throws(() => snapshotMemoryHeadlessArguments(bad));
});

test("strict argv refuses selector normalization, model effort suffixes, path aliases and budget expansion", () => {
  for (const bad of [argv({ model: "openai/model:high" }), argv({ model: " model " }), argv({ extensions: ["./extension.ts"] }),
    argv({ extensions: ["/path/../extension.ts"] }), argv({ task: "x".repeat(1024 * 1024 + 1) }), argv({ task: "bad\ud800" })])
    assert.throws(() => snapshotMemoryHeadlessArguments(bad));
});

test("strict argv reads dense own DATA only and never executes getter/proxy callbacks", () => {
  let effects = 0; const accessor = argv();
  Object.defineProperty(accessor, "0", { enumerable: true, get() { effects++; return "--mode"; } });
  const proxy = new Proxy(argv(), { get() { effects++; return "x"; }, ownKeys() { effects++; return []; } });
  assert.throws(() => snapshotMemoryHeadlessArguments(accessor)); assert.throws(() => snapshotMemoryHeadlessArguments(proxy));
  assert.throws(() => snapshotMemoryHeadlessArguments(new Array(1))); assert.equal(effects, 0);
});

test("SDK parser comparison is DATA-only and rejects drift instead of treating copied fields as SDK or Goal authority", () => {
  const snapshot = snapshotMemoryHeadlessArguments(argv()); assertMemorySdkParsedArguments(snapshot, parserData(snapshot));
  for (const change of [p => p.diagnostics.push({ type: "warning" }), p => p.unknownFlags.set("key", true), p => p.fileArgs.push("file"),
    p => p.messages[0] = "repaired prompt", p => p.model = "other/model", p => p.thinking = "max", p => p.mode = "rpc",
    p => p.systemPrompt = "changed", p => p.sessionId = "other", p => p.noSession = false, p => p.noTools = false,
    p => p.tools = ["read"], p => p.extensions = [], p => p.noExtensions = false, p => p.excludeTools = []]) {
    const data = parserData(snapshot); change(data); assert.throws(() => assertMemorySdkParsedArguments(snapshot, data));
  }
});
