// The pinned Codex adapter omits the output cap; the stock SDK worker adds the
// declared cap as max_output_tokens so the strict wire guard can verify it.
// No credentials, network or provider request: the adapter test uses a fake
// fetch and a synthetic token.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { goalSdkCodexDeclaredCapPayload as addCap } from "../../.tmp/unit/goal-execution-sdk-worker.js";
import { assertGoalSdkDeclaredNumericWireOptions as restrict } from "../../.tmp/unit/goal-execution-sdk-strict-wire.js";
import { GOAL_SDK_DEFAULT_LIMITS } from "../../.tmp/unit/goal-execution-sdk-realm.js";

const STOPPED = /Goal SDK private transport stopped/;
const CODEX_PIN = "4a756bd6c87a6357a811ee512f47d5c3991026bcd213e00a4330be7b0fb4a80d";

test("adds the declared cap and keeps every other field", () => {
  const body = { model: "m", input: [], reasoning: { effort: "high" }, stream: true };
  const out = addCap(body, 128000);
  assert.deepEqual(out, { ...body, max_output_tokens: 128000 });
  assert.equal(Object.hasOwn(body, "max_output_tokens"), false);
  assert.deepEqual(addCap({ max_output_tokens: 64 }, 64), { max_output_tokens: 64 });
});

test("refuses bodies and caps it cannot verify", () => {
  for (const body of [null, undefined, "x", 1, [], new (class Body {})(), Object.create(null)])
    assert.throws(() => addCap(body, 64), STOPPED);
  for (const cap of [0, -1, 1.5, "64", Number.MAX_SAFE_INTEGER + 1, undefined, NaN])
    assert.throws(() => addCap({}, cap), STOPPED);
  assert.throws(() => addCap({ max_output_tokens: 65 }, 64), STOPPED);
  assert.throws(() => addCap({ max_output_tokens: "64" }, 64), STOPPED);
  const accessor = {};
  Object.defineProperty(accessor, "max_output_tokens", { enumerable: true, get: () => 64 });
  assert.throws(() => addCap(accessor, 64), STOPPED);
});

function pinnedCodexAdapter() {
  const roots = [
    join(process.env.HOME ?? "", ".nvm/versions/node", process.version,
      "lib/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-ai"),
  ];
  for (const root of roots) {
    const file = join(root, "dist/api/openai-codex-responses.js");
    if (existsSync(file) && createHash("sha256").update(readFileSync(file)).digest("hex") === CODEX_PIN) return file;
  }
  return undefined;
}

const adapter = pinnedCodexAdapter();
test("pinned Codex adapter: body without the hook is refused, with the hook passes the strict wire guard",
  { skip: adapter ? false : "pinned pi-ai 1.5.2 Codex adapter not installed" }, async () => {
    const { streamSimple } = await import(pathToFileURL(adapter).href);
    const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "synthetic" } })).toString("base64url");
    const token = `e30.${claim}.sig`;
    const model = { id: "gpt-6.1-sol", name: "synthetic", api: "openai-codex-responses", provider: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api", reasoning: true, input: ["text"],
      cost: { input: 1, output: 10, cacheRead: 0, cacheWrite: 0 }, contextWindow: 500000, maxTokens: 128000 };
    const request = { model, context: { messages: [] },
      options: { maxTokens: 4096, reasoning: "high", transport: "sse", maxRetries: 0, disableContinuation: true, cacheRetention: "none" } };
    const capture = async (withHook) => {
      let seen;
      const fetch = async (url, init) => {
        const headers = new Headers(init.headers);
        const raw = Buffer.from(init.body);
        const bytes = headers.get("content-encoding") === "zstd" ? zstdDecompressSync(raw) : raw;
        seen = { url: String(url), headers: [...headers.entries()], body: raw, json: JSON.parse(bytes.toString("utf8")) };
        throw new Error("synthetic: no network");
      };
      const stream = streamSimple(model, { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, {
        ...request.options, apiKey: token, env: {}, fetch,
        ...(withHook ? { onPayload: (body) => addCap(body, request.options.maxTokens) } : {}),
      });
      for await (const event of stream) if (event.type === "done" || event.type === "error") break;
      assert.ok(seen, "adapter reached fetch");
      return seen;
    };
    const wire = (seen) => ({ url: seen.url, method: "POST", headers: seen.headers,
      bodyBase64: seen.body.toString("base64"), redirect: "error" });

    const before = await capture(false);
    assert.equal(Object.hasOwn(before.json, "max_output_tokens"), false);
    assert.throws(() => restrict(request, wire(before), GOAL_SDK_DEFAULT_LIMITS), /GOAL_SDK_DECLARED_NUMERIC_WIRE_REFUSED/);

    const after = await capture(true);
    assert.equal(after.json.max_output_tokens, 4096);
    assert.equal(restrict(request, wire(after), GOAL_SDK_DEFAULT_LIMITS), undefined);
    const { max_output_tokens: _cap, ...rest } = after.json;
    const { ...restBefore } = before.json;
    assert.deepEqual(Object.keys(rest).sort(), Object.keys(restBefore).sort());
  });
