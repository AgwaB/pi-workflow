import assert from "node:assert/strict";
import test from "node:test";
import { assertMemoryActorRegistrations, assertMemoryActorRequest, assertMemoryExtensionRegistrations, createMemoryExtensionResources, memoryActorFixtureSource, memoryActorStreamText, parseMemoryExtensionArguments } from "../../tools/release/qualify-goal-sdk-memory-extension.mjs";

// DATA-only structural fixtures; never an SDK API/handler invocation, session or admission.
function registrationData() {
  return { errors: [], extensions: [{ path: "/exact/extension.ts",
    tools: new Map(["workflow_goal", "workflow_goal_draft", "workflow_goal_control"].map(name => [name, { name }])),
    handlers: new Map(["session_start", "session_shutdown"].map(name => [name, ["inert-data-one", "inert-data-two"]])),
  }], runtime: { inertDataMarker: true } };
}

test("extension qualifier accepts only exact factory/lifecycle modes and explicit absolute SDK root", () => {
  for (const mode of ["factory", "lifecycle"])
    assert.deepEqual(parseMemoryExtensionArguments(["--sdk-root", "/sdk", "--mode", mode]), { sdkRoot: "/sdk", mode });
  for (const args of [[], ["--sdk-root", "/sdk"], ["--sdk-root", "sdk", "--mode", "factory"],
    ["--sdk-root", "/sdk", "--mode", "paid"], ["--sdk-root", "/sdk", "--mode", "factory", "--mode", "lifecycle"],
    ["--sdk-root", "/sdk", "--mode", "factory", "dangling"], ["--sdk-root", "/sdk", "--mode", "factory", "--fixture-auth"]])
    assert.throws(() => parseMemoryExtensionArguments(args), /Expected --sdk-root/);
});

test("structural registration DATA check does not issue authority and requires full expected collections", () => {
  const data = registrationData();
  assert.equal(assertMemoryExtensionRegistrations(data, "/exact/extension.ts"), undefined);
  assert.equal(Object.hasOwn(data, "admission"), false);
  assert.equal(Object.hasOwn(data, "approved"), false);
});

test("registration DATA rejects load errors, extra/missing factories, path mismatch and missing Goal tools", () => {
  for (const mutate of [data => data.errors.push({ error: "load failed" }), data => data.extensions.push(data.extensions[0]),
    data => data.extensions.length = 0, data => data.extensions[0].path = "/other/extension.ts",
    data => data.extensions[0].tools.delete("workflow_goal_draft"), data => data.extensions[0].tools = {}]) {
    const data = registrationData(); mutate(data);
    assert.throws(() => assertMemoryExtensionRegistrations(data, "/exact/extension.ts"));
  }
});

test("registration DATA rejects incomplete issuer/workflow lifecycle handlers and missing runtime", () => {
  for (const mutate of [data => data.extensions[0].handlers.delete("session_start"),
    data => data.extensions[0].handlers.set("session_shutdown", ["only-one"]), data => data.extensions[0].handlers = {},
    data => data.runtime = undefined]) {
    const data = registrationData(); mutate(data);
    assert.throws(() => assertMemoryExtensionRegistrations(data, "/exact/extension.ts"));
  }
});

test("memory resource composition retains the exact entire result/runtime reference without rebuilding or copying", () => {
  const data = registrationData(); const resources = createMemoryExtensionResources(data);
  assert.strictEqual(resources.getExtensions(), data);
  assert.strictEqual(resources.getExtensions().runtime, data.runtime);
  assert.deepEqual(resources.getSkills(), { skills: [], diagnostics: [] });
  assert.deepEqual(resources.getPrompts(), { prompts: [], diagnostics: [] });
  assert.deepEqual(resources.getThemes(), { themes: [], diagnostics: [] });
  assert.deepEqual(resources.getAgentsFiles(), { agentsFiles: [] });
  assert.deepEqual(resources.getAppendSystemPrompt(), []);
  assert.deepEqual(resources.getAppendSystemPromptSources(), []);
});

test("memory resources reject unreviewed contributions/reload instead of dropping or discovering them", async () => {
  const resources = createMemoryExtensionResources(registrationData());
  assert.throws(() => resources.extendResources({ skillPaths: ["/unreviewed"] }), /Unreviewed extension resource/);
  await assert.rejects(resources.reload(), /Unreviewed extension reload/);
});

test("actor mode is explicit and its source registers the supported adapter, never a custom stream or auth file", () => {
  assert.deepEqual(parseMemoryExtensionArguments(["--sdk-root", "/sdk", "--mode", "actor"]), { sdkRoot: "/sdk", mode: "actor" });
  const source = memoryActorFixtureSource();
  const config = JSON.parse(source.match(/pi\.registerProvider\([^,]+, (.+)\);/)[1]);
  assert.equal(config.api, "openai-completions"); assert.equal(config.baseUrl, "https://memory-sdk-fixture.invalid/v1");
  assert.equal(config.apiKey, "SYNTHETIC_MEMORY_ONLY_NOT_A_SECRET");
  assert.equal(config.models[0].maxTokens, 64); assert.equal(config.models[0].id, "fixture-echo");
  assert.equal(Object.hasOwn(config, "streamSimple"), false);
  assert.equal(/FileAuthStorage|readFile|lockfile|process\.env|fetch\(/.test(source), false);
});

test("actor registration DATA requires both exact entries and all genuine hook registrations", () => {
  const make = () => {
    const data = registrationData();
    data.extensions.push({ path: "/exact/fixture.ts", handlers: new Map(["before_provider_request", "after_provider_response", "provider_stream_event"].map(kind => [kind, ["inert-data-only"]])) });
    return data;
  };
  const data = make(); assertMemoryActorRegistrations(data, "/exact/extension.ts", "/exact/fixture.ts");
  assert.strictEqual(createMemoryExtensionResources(data, "Synthetic only").getExtensions(), data);
  assert.equal(createMemoryExtensionResources(data, "Synthetic only").getSystemPrompt(), "Synthetic only");
  for (const change of [d => d.extensions.pop(), d => d.extensions.push(d.extensions[1]),
    d => d.extensions[1].path = "/other.ts", d => d.extensions[1].handlers.delete("after_provider_response"),
    d => d.extensions[1].handlers.set("before_provider_request", ["one", "two"]), d => d.errors.push("bad")]) {
    const changed = make(); change(changed);
    assert.throws(() => assertMemoryActorRegistrations(changed, "/exact/extension.ts", "/exact/fixture.ts"));
  }
});

function fixtureBody(extra = {}) { return JSON.stringify({ model: "fixture-echo", stream: true, max_tokens: 64, messages: [], ...extra }); }
const fixtureUrl = "https://memory-sdk-fixture.invalid/v1/chat/completions";

test("in-memory transport accepts only the exact request/cap and supports native Request without reading headers", async () => {
  const body = fixtureBody();
  const first = await assertMemoryActorRequest(fixtureUrl, { method: "POST", body });
  assert.equal(first.bytes, Buffer.byteLength(body)); assert.match(first.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(await assertMemoryActorRequest(new Request(fixtureUrl, { method: "POST", body })), first);
  assert.deepEqual(await assertMemoryActorRequest(new URL(fixtureUrl), { method: "POST", body }), first);
  await assertMemoryActorRequest(fixtureUrl, { method: "POST", body: JSON.stringify({ model: "fixture-echo", stream: true, max_completion_tokens: 64 }) });
});

test("in-memory transport refuses external URLs, wrong methods/models/tools/streams/caps and oversized DATA", async () => {
  for (const [url, init] of [["https://api.openai.com/v1/chat/completions", { method: "POST", body: fixtureBody() }],
    [fixtureUrl, { method: "GET", body: fixtureBody() }], [fixtureUrl, { method: "POST", body: "x".repeat(1048577) }],
    ...[{ model: "real-model" }, { stream: false }, { tools: [{ type: "function" }] }, { tools: {} },
      { max_tokens: 63 }, { max_tokens: null }, { max_tokens: undefined }, { max_completion_tokens: 64 }]
      .map(extra => [fixtureUrl, { method: "POST", body: fixtureBody(extra) }])])
    await assert.rejects(assertMemoryActorRequest(url, init));
});

test("synthetic SSE has explicit completion and declared synthetic usage, not a scientific result", () => {
  const text = memoryActorStreamText(); assert.ok(text.endsWith("data: [DONE]\n\n"));
  const chunks = text.split("\n\n").filter(value => value && value !== "data: [DONE]").map(value => JSON.parse(value.slice(6)));
  assert.equal(chunks.length, 3); assert.equal(chunks[0].choices[0].delta.content, "SDK_FIXTURE_OK");
  assert.equal(chunks[1].choices[0].finish_reason, "stop"); assert.equal(chunks[2].usage.total_tokens, 2);
  assert.ok(chunks.every(value => value.model === "fixture-echo"));
});
