// DATA only. No real credential, SDK/AuthStorage execution or original lifetime.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { goalSdkSyntheticRegimes } from "../../.tmp/unit/goal-execution-sdk-regimes.js";
const direct = { api: "openai-responses", provider: "openai", baseUrl: "https://api.openai.com/v1" };
const cases = [
  ["anthropic-messages", "anthropic", "https://api.anthropic.com", ["api-key-like", "anthropic-oauth-like"]],
  ["openai-responses", "openai", "https://api.openai.com/v1", ["api-key-like", "openai-sign-in-like"]],
  ["openai-codex-responses", "openai-codex", "https://chatgpt.com/backend-api", ["codex-unsigned-jwt"]],
  ["google-generative-ai", "google", "https://generativelanguage.googleapis.com/v1beta", ["api-key-like"]],
];
for (const [api, provider, baseUrl, expected] of cases)
  test(`explicit synthetic regime DATA: ${api}`, () => {
    const input = { api, provider, baseUrl }, before = JSON.stringify(input);
    const data = goalSdkSyntheticRegimes(input);
    assert.equal(data.schema, "goal-sdk-synthetic-regimes-v1");
    assert.equal(data.sourceAssumption, "pi-ai-1.5.2-adapter-predicates");
    assert.equal(data.actualCredentialKind, "unresolved-not-observed");
    assert.deepEqual(data.regimes.map(row => row.id), expected);
    assert.equal(JSON.stringify(input), before);
    assert.equal(Object.isFrozen(input), false);
    assert.ok(Object.isFrozen(data)); assert.ok(Object.isFrozen(data.regimes));
    for (const row of data.regimes) {
      assert.ok(Object.isFrozen(row)); assert.match(row.syntheticKey, /synthetic/);
      assert.deepEqual(Object.keys(row), ["id", "syntheticKey"]);
    }
    assert.throws(() => data.regimes.push({}), TypeError);
    assert.throws(() => { data.regimes[0].syntheticKey = "not-allowed"; }, TypeError);
  });
test("OpenAI predicate preserves EXACT provider/baseUrl spelling, no normalizing aliases", () => {
  for (const input of [
    { ...direct, baseUrl: direct.baseUrl + "/" },
    { ...direct, baseUrl: "https://API.openai.com/v1" },
    { ...direct, baseUrl: "https://api.openai.com:443/v1" },
    { ...direct, baseUrl: direct.baseUrl + "?version=1" },
    { ...direct, provider: "openai-compatible" },
  ]) assert.deepEqual(goalSdkSyntheticRegimes(input).regimes.map(row => row.id), ["api-key-like"]);
});
test("synthetic token spellings exercise inspected predicates, not real authentication", () => {
  const openai = goalSdkSyntheticRegimes(direct).regimes;
  assert.ok(openai[0].syntheticKey.startsWith("sk-"));
  assert.equal(openai[1].syntheticKey.startsWith("sk-"), false);
  const anthropic = goalSdkSyntheticRegimes({ api: cases[0][0], provider: cases[0][1], baseUrl: cases[0][2] }).regimes;
  assert.equal(anthropic[0].syntheticKey.includes("sk-ant-oat"), false);
  assert.equal(anthropic[1].syntheticKey.includes("sk-ant-oat"), true);
  const codex = goalSdkSyntheticRegimes({ api: cases[2][0], provider: cases[2][1], baseUrl: cases[2][2] }).regimes[0];
  const [header, payload, signature] = codex.syntheticKey.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "none" });
  assert.deepEqual(JSON.parse(Buffer.from(payload, "base64url").toString()), { "https://api.openai.com/auth": { chatgpt_account_id: "offline-account" } });
  assert.equal(signature, "synthetic-not-a-credential");
});
test("exact own primitive metadata boundary rejects getters/proxies without effects", () => {
  let effects = 0;
  const proxy = new Proxy({}, { ownKeys() { effects++; throw Error("keys"); }, getPrototypeOf() { effects++; throw Error("prototype"); }, get() { effects++; throw Error("get"); } });
  const getter = Object.defineProperty({ ...direct }, "api", { enumerable: true, get() { effects++; throw Error("get"); } });
  const hidden = Object.defineProperty({ ...direct }, "api", { enumerable: false, value: direct.api });
  for (const value of [proxy, getter, hidden, { ...direct, [Symbol("extra")]: 1 }, Object.create(direct), [direct]])
    assert.throws(() => goalSdkSyntheticRegimes(value));
  assert.equal(effects, 0);
});
test("unknown/missing/extra/nonprimitive metadata refuses; no kind or credential is accepted", () => {
  let effects = 0;
  const coerced = { toString() { effects++; throw Error("coerce"); } };
  for (const value of [null, undefined, "{}", {}, { ...direct, api: "unsupported" },
    { ...direct, api: coerced }, { ...direct, provider: coerced }, { ...direct, baseUrl: coerced },
    { ...direct, provider: "" }, { ...direct, baseUrl: "" },
    { ...direct, provider: "p".repeat(257) }, { ...direct, baseUrl: "x".repeat(8193) },
    { ...direct, actualCredentialKind: "oauth" }, { ...direct, apiKey: "not-used" }])
    assert.throws(() => goalSdkSyntheticRegimes(value));
  assert.equal(effects, 0);
  const ordinary = Object.assign(Object.create(null), direct);
  assert.deepEqual(goalSdkSyntheticRegimes(ordinary), goalSdkSyntheticRegimes(direct));
});
test("roundtripped/copied fixture DATA stays unresolved and has no original-custody brand", () => {
  const data = goalSdkSyntheticRegimes(direct), copied = JSON.parse(JSON.stringify(data));
  assert.deepEqual(copied, data);
  assert.equal(copied.actualCredentialKind, "unresolved-not-observed");
  assert.equal(Object.getOwnPropertySymbols(data).length, 0);
  for (const row of data.regimes) assert.equal(Object.getOwnPropertySymbols(row).length, 0);
});
test("static selector only: no SDK/auth/effect invocation or authority registration", async () => {
  const source = await readFile(new URL("../../src/goal-execution-sdk-regimes.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /from ["']@earendil-works\//);
  assert.doesNotMatch(source, /(?:globalThis\.)?fetch\(|createGoalSdkRealm\(|resolveWorkflowGoalSdkCredential\(|createGoalRequestBudget\(|process\.env|AuthStorage|new WeakMap|Symbol\(/);
  assert.match(source, /data.provider === "openai" && data.baseUrl === "https:\/\/api.openai.com\/v1"/);
});
