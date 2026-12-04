// AUTHORED, NOT RUN by this worker. No positive Root lifetime is manufactured.
// These are DATA/negative/static tests, not SDK, auth, option or live approval.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { zstdCompressSync } from "node:zlib";
import {
  observeWorkflowGoalNativeSdk,
  assertWorkflowGoalNativeSdkObservationCurrent,
  describeWorkflowGoalNativeSdkObservation,
  goalSdkObservationResponseData,
  projectGoalSdkObservationWire,
} from "../../.tmp/unit/goal-execution-sdk-observation.js";
const APIs = [
  "anthropic-messages",
  "openai-responses",
  "openai-codex-responses",
  "google-generative-ai",
];
const TEXT = "SDK SYNTHETIC OBSERVATION ONLY";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const source = () =>
  readFile(
    new URL("../../src/goal-execution-sdk-observation.ts", import.meta.url),
    "utf8",
  );
function wire(body, extra = {}) {
  const bytes =
    typeof body === "string"
      ? Buffer.from(body)
      : Buffer.from(JSON.stringify(body));
  return {
    url: "https://example.invalid/v1/responses?key=SYNTHETIC_QUERY_SECRET&alt=sse",
    method: "POST",
    headers: [
      ["authorization", "Bearer SYNTHETIC_HEADER_SECRET"],
      ["content-type", "application/json"],
    ],
    bodyBase64: bytes.toString("base64"),
    redirect: "error",
    ...extra,
  };
}
function deepFrozen(value) {
  if (value && typeof value === "object") {
    assert.ok(Object.isFrozen(value));
    for (const child of Object.values(value)) deepFrozen(child);
  }
}
test("forged and proxy lifetimes refuse without consulting their properties", async () => {
  let effects = 0;
  const proxy = new Proxy(
    {},
    {
      get() {
        effects++;
        throw Error("get");
      },
      ownKeys() {
        effects++;
        throw Error("keys");
      },
      getPrototypeOf() {
        effects++;
        throw Error("prototype");
      },
    },
  );
  const getter = Object.defineProperty({}, "rootRunId", {
    get() {
      effects++;
      throw Error("getter");
    },
  });
  for (const lifetime of [
    null,
    undefined,
    {},
    getter,
    proxy,
    Object.freeze({}),
  ]) {
    await assert.rejects(
      observeWorkflowGoalNativeSdk(lifetime),
      /original host lifetime/,
    );
    await assert.rejects(
      observeWorkflowGoalNativeSdk(lifetime),
      /original host lifetime/,
    );
  }
  assert.equal(effects, 0);
});
test("copied/foreign DATA cannot reconstruct observation custody (no genuine positive)", () => {
  let effects = 0;
  const foreign = new Proxy(
    {},
    {
      get() {
        effects++;
        throw Error("handle getter");
      },
      ownKeys() {
        effects++;
        throw Error("handle keys");
      },
    },
  );
  const copied = JSON.parse(
    '{"schema":"goal-native-sdk-observation-v1","rootRunId":"not-original"}',
  );
  for (const handle of [{}, copied, { ...copied }, foreign])
    assert.throws(
      () => describeWorkflowGoalNativeSdkObservation({}, handle),
      /original host lifetime/,
    );
  assert.equal(effects, 0);
  // A genuine-lifetime cross-handle positive/negative test is deliberately NOT
  // faked here. Static checks below cover private WeakMap and same-life wiring.
});
test("async currentness rejects invalid lifetimes before touching handle DATA/proxies/getters", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("unexpected reflection");
  };
  const proxy = new Proxy(
    {},
    {
      get: effect,
      ownKeys: effect,
      getOwnPropertyDescriptor: effect,
      getPrototypeOf: effect,
      has: effect,
    },
  );
  const getter = Object.defineProperty({}, "rootRunId", {
    enumerable: true,
    get: effect,
  });
  const data = JSON.parse(
    '{"schema":"goal-native-sdk-observation-v2","rootRunId":"not-original","models":[],"budget":{"cap":80,"used":0,"remaining":80}}',
  );
  for (const lifetime of [
    null,
    undefined,
    {},
    Object.freeze({}),
    getter,
    proxy,
  ])
    for (const handle of [
      null,
      undefined,
      {},
      data,
      { ...data },
      getter,
      proxy,
    ])
      await assert.rejects(
        assertWorkflowGoalNativeSdkObservationCurrent(lifetime, handle),
        /original host lifetime/,
      );
  assert.equal(effects, 0);
  // No original Root/lifetime/model is fabricated. Actual issued-handle success,
  // same-life foreign refusal, coalescing and cancellation liveness are NOT
  // exercised here; the following checks inspect source wiring only.
});
for (const api of APIs)
  test(`pure synthetic SSE DATA: ${api}`, () => {
    const text = goalSdkObservationResponseData(api, "inert-model");
    const events = text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)));
    assert.ok(events.length > 0);
    if (api === "anthropic-messages") {
      assert.equal(events.at(-1).type, "message_stop");
      assert.equal(
        events.find((event) => event.type === "content_block_delta").delta.text,
        TEXT,
      );
    } else if (api === "google-generative-ai") {
      assert.equal(events[0].candidates[0].content.parts[0].text, TEXT);
      assert.equal(events[0].candidates[0].finishReason, "STOP");
    } else {
      assert.equal(events.at(-1).type, "response.completed");
      assert.equal(events.at(-1).response.status, "completed");
      assert.equal(events.at(-1).response.output[0].content[0].text, TEXT);
    }
    assert.doesNotMatch(text, /SYNTHETIC_HEADER_SECRET|SYNTHETIC_QUERY_SECRET/);
  });
const bodies = [
  {
    max_tokens: 17,
    temperature: 0.35,
    thinking: { type: "enabled", budget_tokens: 1024 },
    output_config: { effort: "low" },
  },
  { max_output_tokens: 19, temperature: 0.5, reasoning: { effort: "medium" } },
  { reasoning: { effort: "high" }, store: false }, // Native Codex omission is OBSERVED, not repaired.
  {
    generationConfig: {
      maxOutputTokens: 23,
      temperature: 0.25,
      thinkingConfig: { thinkingBudget: 4096 },
    },
  },
];
for (const [index, api] of APIs.entries())
  test(`wire DATA preserves ${api} fields without guessed effort/caps`, () => {
    const raw = `  ${JSON.stringify(bodies[index])}\n`,
      request = wire(raw),
      before = JSON.stringify(request);
    const observed = projectGoalSdkObservationWire(api, request);
    assert.equal(observed.bodyBytes, Buffer.byteLength(raw));
    assert.equal(observed.bodySha256, hash(raw));
    assert.equal(JSON.stringify(request), before);
    assert.equal(Object.isFrozen(request), false);
    assert.equal(observed.origin, "https://example.invalid");
    assert.equal(observed.pathname, "/v1/responses");
    assert.deepEqual(observed.queryNames, ["alt", "key"]);
    assert.equal(observed.querySha256, hash(new URL(request.url).search));
    assert.deepEqual(observed.headerNames, ["authorization", "content-type"]);
    const path =
      index === 0
        ? "thinking"
        : index === 3
          ? "generationConfig.thinkingConfig"
          : "reasoning";
    const expected =
      index === 3
        ? bodies[index].generationConfig.thinkingConfig
        : bodies[index][path];
    assert.deepEqual(observed.projection.effort[path], {
      state: "present",
      value: expected,
    });
    if (index === 0)
      assert.deepEqual(
        observed.projection.effort.output_config.value,
        bodies[0].output_config,
      );
    const capPath =
      index === 0
        ? "max_tokens"
        : index === 3
          ? "generationConfig.maxOutputTokens"
          : "max_output_tokens";
    assert.deepEqual(
      observed.projection.serializedCap[capPath],
      index === 2
        ? { state: "omitted" }
        : { state: "present", value: [17, 19, null, 23][index] },
    );
    assert.deepEqual(
      observed.projection.temperature,
      index === 2
        ? { state: "omitted" }
        : { state: "present", value: [0.35, 0.5, null, 0.25][index] },
    );
    assert.equal(observed.projection.qualification, "observation-only");
    assert.doesNotMatch(
      JSON.stringify(observed),
      /SYNTHETIC_HEADER_SECRET|SYNTHETIC_QUERY_SECRET|Bearer /,
    );
    deepFrozen(observed);
    assert.throws(() => observed.headerNames.push("mutated"), TypeError);
  });
test("exact byte hash differs for formatting; opaque/invalid body semantics stay UNKNOWN", () => {
  const compact = projectGoalSdkObservationWire(
    APIs[1],
    wire('{"max_output_tokens":16}'),
  );
  const pretty = projectGoalSdkObservationWire(
    APIs[1],
    wire('{ "max_output_tokens": 16 }'),
  );
  assert.notEqual(compact.bodySha256, pretty.bodySha256);
  assert.deepEqual(compact.projection, pretty.projection);
  for (const request of [
    wire("not JSON"),
    wire("{}", { headers: [["content-encoding", "unrecognized"]] }),
  ]) {
    const observed = projectGoalSdkObservationWire(APIs[2], request);
    assert.equal(observed.projection.state, "unknown");
    assert.deepEqual(observed.projection.effort.reasoning, {
      state: "unknown",
    });
    assert.deepEqual(observed.projection.serializedCap.max_output_tokens, {
      state: "unknown",
    });
  }
});
test("Codex zstd wire is hashed unmodified and separately projected as DATA", () => {
  const body = Buffer.from(JSON.stringify({ reasoning: { effort: "low" } })),
    bytes = zstdCompressSync(body);
  const request = wire("", {
    headers: [["content-encoding", "zstd"]],
    bodyBase64: bytes.toString("base64"),
  });
  const observed = projectGoalSdkObservationWire(APIs[2], request);
  assert.equal(observed.bodySha256, hash(bytes));
  assert.equal(observed.bodyBytes, bytes.length);
  assert.deepEqual(observed.projection.effort.reasoning, {
    state: "present",
    value: { effort: "low" },
  });
  assert.deepEqual(observed.projection.serializedCap.max_output_tokens, {
    state: "omitted",
  });
});
test("the shared bounded observation copy retains finite DATA -0 and fractional fields", () => {
  const observed = projectGoalSdkObservationWire(
    APIs[1],
    wire(
      '{"temperature":-0,"reasoning":{"effort":"low","budget":-0,"fraction":0.35}}',
    ),
  );
  assert.ok(Object.is(observed.projection.temperature.value, -0));
  assert.ok(Object.is(observed.projection.effort.reasoning.value.budget, -0));
  assert.equal(observed.projection.effort.reasoning.value.fraction, 0.35);
  deepFrozen(observed);
});
test("DATA helpers reject unsupported API, coercion, proxy/getter wire and non-POST", () => {
  assert.throws(() => goalSdkObservationResponseData("unsupported", "model"));
  assert.throws(() =>
    goalSdkObservationResponseData(APIs[0], {
      toString() {
        throw Error("coercion");
      },
    }),
  );
  let effects = 0;
  const getter = Object.defineProperty({}, "url", {
    enumerable: true,
    get() {
      effects++;
      throw Error("getter");
    },
  });
  const proxy = new Proxy(
    {},
    {
      ownKeys() {
        effects++;
        throw Error("proxy");
      },
    },
  );
  for (const input of [getter, proxy, wire("{}", { method: "GET" })])
    assert.throws(() => projectGoalSdkObservationWire(APIs[0], input));
  assert.equal(effects, 0);
});
test("static: every model keeps explicit synthetic regimes and their separate record/enforce custody", async () => {
  const text = await source();
  assert.match(
    text,
    /goalSdkSyntheticRegimes\(\{ api: row.metadata.model.api,/,
  );
  assert.match(text, /for \(const regime of listed.regimes\) \{/);
  assert.match(
    text,
    /const record = await observe\(row, \{[\s\S]*?mode: "record",\s*\}, regime\)/,
  );
  assert.match(
    text,
    /const enforce = await observe\(row, sourceEnforceInstall, regime\)/,
  );
  assert.match(text, /apiKey: regime.syntheticKey/);
  assert.match(text, /actualCredentialKind: listed.actualCredentialKind/);
  assert.equal(
    (text.match(/syntheticCredentialRegime: regime.id/g) ?? []).length,
    3,
  );
  assert.match(text, /schema: "goal-native-sdk-observation-v2"/);
  assert.doesNotMatch(text, /SYNTHETIC_KEY|SYNTHETIC_CODEX_KEY/);
});
test("static: original model handles survive neither realm awaits nor final recapture substitution", async () => {
  const text = await source();
  assert.match(
    text,
    /const result = await realm.result;\s*this.check\(\);\s*describeWorkflowGoalSdkModel\(row.handle\);/,
  );
  assert.match(
    text,
    /for \(const \[index, row\] of prepared.models.entries\(\)\) \{\s*const current = describeWorkflowGoalSdkModel\(row.handle\);/,
  );
  assert.doesNotMatch(text, /captureWorkflowGoalSdkModel\(/);
});
test("static: async currentness requires private issued membership before fixed restriction", async () => {
  const text = await source();
  const current = text.slice(
    text.indexOf(
      "export async function assertWorkflowGoalNativeSdkObservationCurrent(",
    ),
    text.indexOf("/** Readonly historical DATA observer"),
  );
  assert.match(
    current,
    /\): Promise<void> \{\s*assertWorkflowGoalHostLifetimeCurrent\(lifetime\);[^\n]*\n\s*const state = observations.get\(handle\);/,
  );
  assert.match(
    current,
    /if \(!state \|\| state.attempt.lifetime !== lifetime\)\s*fail\("ORIGINAL_OBSERVATION_REQUIRED"\)/,
  );
  assert.match(
    current,
    /await state.attempt.assertCurrent\(\);\s*state.attempt.checkOriginalModels\(\);/,
  );
  assert.match(
    current,
    /catch \{\s*await state.attempt.close\(\);[^\n]*\n\s*fail\("CURRENTNESS_FAILED_ATTEMPT_RETIRED"\)/,
  );
  assert.doesNotMatch(
    current,
    /Object\.|JSON\.|copyData|freezeOwned|return .*handle|observations.set|createGoalSdkRealm|captureGoalSdkRealmAssets|apiKey|budget/,
  );
  assert.equal((text.match(/observations.set\(/g) ?? []).length, 1);
});
test("static: revalidation retains original references and never substitutes fresh model handles", async () => {
  const text = await source();
  assert.match(
    text,
    /interface ObservationOriginalReferences \{\s*readonly prepared: Readonly<WorkflowGoalNativeModelPreparation>;\s*readonly sdkRoot: string;\s*readonly captured: ReturnType<typeof sources>;\s*readonly assets: ReturnType<typeof captureGoalSdkRealmAssets>;/,
  );
  assert.match(text, /private original\?: ObservationOriginalReferences/);
  assert.equal((text.match(/this.original = /g) ?? []).length, 1);
  assert.match(
    text,
    /this.original = \{ prepared, sdkRoot, captured, assets \};/,
  );
  const validation = text.slice(
    text.indexOf("  private async revalidateOriginal("),
    text.indexOf("  private async run():"),
  );
  assert.match(
    text,
    /const \{ prepared, sdkRoot, captured, assets \} = original;/,
  );
  assert.match(
    validation,
    /const fresh = await prepareWorkflowGoalNativeModels\(this.lifetime\);\s*this.checkOriginalModels\(\);/,
  );
  assert.match(validation, /fresh.rootRunId !== prepared.rootRunId/);
  assert.match(validation, /fresh.candidateHash !== prepared.candidateHash/);
  assert.match(
    validation,
    /fresh.nativePlan.nativePlanHash !== prepared.nativePlan.nativePlanHash/,
  );
  assert.match(
    validation,
    /JSON.stringify\(fresh.nativePlan\) !== JSON.stringify\(prepared.nativePlan\)/,
  );
  assert.match(validation, /fresh.models.length !== prepared.models.length/);
  assert.match(
    validation,
    /JSON.stringify\(fresh.models\[index\].input\) !== JSON.stringify\(row.input\)/,
  );
  assert.match(
    validation,
    /JSON.stringify\(fresh.models\[index\].metadata\) !== JSON.stringify\(row.metadata\)/,
  );
  assert.match(
    validation,
    /await assertWorkflowGoalHostLifetimeSourcesCurrent\(this.lifetime\);\s*this.checkOriginalModels\(\);/,
  );
  assert.match(
    validation,
    /captured.catalog.digest !== recaptured.catalog.digest/,
  );
  assert.match(
    validation,
    /JSON.stringify\(captured.catalog.node\) !== JSON.stringify\(recaptured.catalog.node\)/,
  );
  assert.match(
    validation,
    /JSON.stringify\(captured.publicRoots\) !== JSON.stringify\(recaptured.publicRoots\)/,
  );
  assert.match(
    validation,
    /for \(const realm of this.realms\) realm.assertSourceCurrent\(\);\s*assets.assertCurrent\(\);\s*this.checkOriginalModels\(\);\s*return fresh;/,
  );
  assert.doesNotMatch(
    validation,
    /fresh.models[^\n]*\.handle|this.original\s*=|copyData|freezeOwned|createGoalSdkRealm|\.budget|\.used|\.remaining/,
  );
  assert.equal(
    (text.match(/const fresh = await prepareWorkflowGoalNativeModels\(/g) ?? [])
      .length,
    1,
  );
  assert.match(
    text,
    /const fresh = await this.revalidateOriginal\(\);\s*this.checkOriginalModels\(\);/,
  );
  assert.match(text, /budget: fresh.budget/); // Historical observation only; never compared/reset.
  assert.match(
    text,
    /this.checkOriginalModels\(\);[^\n]*Private issuance[^\n]*\n\s*const handle = Object.freeze/,
  );
});
test("static: all retained original models are directly described across every currentness yield/final", async () => {
  const text = await source();
  const guard = text.slice(
    text.indexOf("  checkOriginalModels():"),
    text.indexOf("  assertCurrent():"),
  );
  assert.match(
    guard,
    /this.check\(\);\s*if \(!this.original\) fail\("ORIGINAL_REFERENCES_REQUIRED"\);/,
  );
  assert.match(
    guard,
    /for \(const row of this.original.prepared.models\) \{\s*const current = describeWorkflowGoalSdkModel\(row.handle\);/,
  );
  assert.match(
    guard,
    /JSON.stringify\(current\) !== JSON.stringify\(row.metadata\)/,
  );
  assert.match(guard, /this.check\(\);[^\n]*fixed host metadata callback/);
  assert.match(
    text,
    /const result = await realm.result;\s*this.check\(\);\s*describeWorkflowGoalSdkModel\(row.handle\);\s*this.checkOriginalModels\(\);/,
  );
  assert.match(
    text,
    /\}, regime\);\s*this.checkOriginalModels\(\);\s*if \(!record.result.sourceProof\)/,
  );
  assert.match(
    text,
    /const enforce = await observe\(row, sourceEnforceInstall, regime\);\s*this.checkOriginalModels\(\);/,
  );
});
test("static: checks coalesce a published native promise and only successful checks clear it", async () => {
  const text = await source();
  const check = text.slice(
    text.indexOf("  assertCurrent():"),
    text.indexOf("  private async revalidateOriginal("),
  );
  assert.match(
    check,
    /this.check\(\);\s*if \(this.currentness\) return this.currentness;/,
  );
  assert.match(check, /const pending = new Promise<void>\(/);
  const published = check.indexOf("this.currentness = pending;");
  assert.ok(published >= 0 && published < check.indexOf("void (async () =>"));
  assert.match(
    check,
    /await this.revalidateOriginal\(\);\s*this.checkOriginalModels\(\);\s*this.currentness = undefined;[^\n]*\n\s*resolve\(\);/,
  );
  assert.equal((text.match(/this.currentness = undefined/g) ?? []).length, 1);
  assert.match(
    check,
    /catch \{[\s\S]*?await this.close\(\);[\s\S]*?reject\(new Error\("GOAL_SDK_OBSERVATION_CURRENTNESS_FAILED_ATTEMPT_RETIRED"\)\)/,
  );
  assert.match(check, /catch \(error\) \{\s*reject\(error\);\s*return;/);
  assert.match(check, /return pending;/);
  assert.doesNotMatch(
    check,
    /createGoalSdkRealm|new Worker|Promise.race|AbortController|observations.set|attempts.set/,
  );
});
test("static: retirement is permanent and lifetime cleanup joins only fixed owned realm results", async () => {
  const text = await source();
  assert.match(text, /if \(this.closing\) fail\("ATTEMPT_RETIRED"\)/);
  assert.match(
    text,
    /if \(prior\) \{\s*prior.check\(\);[^\n]*\n\s*return prior.promise;/,
  );
  assert.match(text, /state.attempt.check\(\);\s*return state.data;/);
  const close = text.slice(
    text.indexOf("  close():"),
    text.indexOf("  start():"),
  );
  assert.match(close, /if \(this.closing\) return this.closing;/);
  assert.match(
    close,
    /this.closing = new Promise<void>[\s\S]*?const owned = \[...this.realms\];[\s\S]*?realm.stop\(\)/,
  );
  assert.match(
    close,
    /Promise.allSettled\(owned.map\(\(realm\) => realm.result\)\)/,
  );
  assert.doesNotMatch(
    close,
    /currentness|revalidateOriginal|prepareWorkflowGoalNativeModels|this.promise|revokeWorkflowGoalHostLifetime/,
  );
  assert.equal((text.match(/this.closing = /g) ?? []).length, 1);
  assert.doesNotMatch(
    text,
    /attempts.delete|observations.delete|this.closing = undefined|this.original = fresh/,
  );
  assert.match(
    text,
    /bindWorkflowGoalHostLifetimeFence\(lifetime, \(\) => attempt.close\(\)\)/,
  );
});
test("static: serialized body commitment precedes body semantic decoding", async () => {
  const text = await source();
  const hash = text.indexOf("const bodySha256 = sha(bytes)");
  assert.ok(hash >= 0);
  assert.ok(hash < text.indexOf("zstdDecompressSync(bytes"));
  assert.ok(hash < text.indexOf('new TextDecoder("utf-8", { fatal: true })'));
  assert.doesNotMatch(text, /bodySha256: sha\(bytes\)/);
});
test("static: original-only guarded entry, fixed source record/enforce and no active authority paths", async () => {
  const text = await source();
  assert.match(
    text,
    /export async function observeWorkflowGoalNativeSdk\(\s*lifetime: PreparedWorkflowGoalHostLifetime,\s*\): Promise<WorkflowGoalNativeSdkObservation> \{\s*assertWorkflowGoalHostLifetimeCurrent\(lifetime\)/,
  );
  assert.match(
    text,
    /attempts\.set\(lifetime, attempt\);[\s\S]*bindWorkflowGoalHostLifetimeFence/,
  );
  assert.match(text, /prepareWorkflowGoalNativeModels\(this.lifetime\)/);
  assert.match(text, /new WeakMap<\s*WorkflowGoalNativeSdkObservation,/);
  assert.match(text, /observations.get\(handle\)/);
  assert.match(text, /state.attempt.lifetime !== lifetime/);
  assert.match(
    text,
    /join\(root, "node_modules", "@earendil-works", "pi-ai"\)/,
  );
  assert.match(text, /collectGoalSdkPublicPackageRoots\(/);
  assert.match(text, /captureGoalSdkSourceCatalog\(/);
  assert.match(text, /sdk\[0\].version !== "1.5.2"/);
  assert.match(text, /entryParentURL: assets.workerURL,\s*mode: "record"/);
  assert.match(text, /mode: "enforce",\s*proof: record.result.sourceProof/);
  assert.match(
    text,
    /this.realms.push\(realm\);[\s\S]*const result = await realm.result/,
  );
  assert.match(text, /this.closing = new Promise<void>[\s\S]*realm.stop\(\)/);
  assert.match(text, /owned.map\(\(realm\) => realm.result\)/);
  assert.match(
    text,
    /request: \{\s*model: metadata.model,\s*options: metadata.options,\s*context: context\(\),?\s*\}/,
  );
  assert.match(text, /return new Response\(\s*goalSdkObservationResponseData/);
  assert.match(
    text,
    /function copyData<T>[\s\S]*encodeGoalNativeEvidenceData\(/,
  );
  assert.doesNotMatch(text, /JSON\.stringify\(value\)/);
  assert.doesNotMatch(
    text,
    /(?:globalThis\.)?fetch\(|https\.request\(|resolveWorkflowGoalSdkCredential\(|createGoalRequestBudget\(|openNativeRequests\(|FileAuthStorage|AuthStorage\.create|decideApproval\(|process\.env|import\(/,
  );
  assert.doesNotMatch(
    text,
    /export (?:async )?function (?:sources|installationRoot)|export class/,
  );
  assert.doesNotMatch(text, /from ["']@earendil-works\//);
});
