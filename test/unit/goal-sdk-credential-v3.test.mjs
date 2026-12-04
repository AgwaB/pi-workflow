// PURE fixture DATA + negative impostors + SOURCE checks ONLY. No genuine Root,
// lifetime, model, capture, grant, issuer or paid approval is manufactured. No SDK
// instance, auth backend, credential file, worker, transport or signal is used.
// Positive selection/take/reentrancy/cancellation remain runtime UNEXERCISED.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { classifyGoalSdkCredentialRegime } from "../../.tmp/unit/goal-execution-sdk-credential-regime.js";
import { goalSdkSyntheticRegimes } from "../../.tmp/unit/goal-execution-sdk-regimes.js";
import {
  resolveWorkflowGoalSdkCredentialV3,
  takeWorkflowGoalSdkCredentialV3,
} from "../../.tmp/unit/goal-execution-sdk-host.js";

const anthropic = {
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "https://api.anthropic.com",
};
const openai = {
  api: "openai-responses",
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
};
const codex = {
  api: "openai-codex-responses",
  provider: "openai-codex",
  baseUrl: "https://chatgpt.com/backend-api",
};
const google = {
  api: "google-generative-ai",
  provider: "google",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
};
const apis = [anthropic, openai, codex, google];
const fake = "sk-synthetic-not-a-provider-credential";
const fixtures = [
  [anthropic, fake, "api-key-like"],
  [
    anthropic,
    "sk-ant-oat-synthetic-not-a-provider-credential",
    "anthropic-oauth-like",
  ],
  [openai, fake, "api-key-like"],
  [openai, "synthetic-not-a-provider-credential", "openai-sign-in-like"],
  [codex, "synthetic-not-a-jwt-or-credential", "codex-unsigned-jwt"],
  [google, "synthetic-not-a-provider-credential", "api-key-like"],
];
for (const [metadata, key, expected] of fixtures)
  test(`pure fixture DATA classification: ${metadata.api}/${expected}`, () => {
    const before = structuredClone(metadata);
    assert.equal(classifyGoalSdkCredentialRegime(metadata, key), expected);
    assert.deepEqual(metadata, before);
    assert.equal(Object.isFrozen(metadata), false);
    assert.equal(
      typeof classifyGoalSdkCredentialRegime(metadata, key),
      "string",
    );
  });
test("all six existing synthetic fixtures select only predeclared regime ID DATA", () => {
  let count = 0;
  for (const metadata of apis)
    for (const row of goalSdkSyntheticRegimes(metadata).regimes) {
      assert.equal(
        classifyGoalSdkCredentialRegime(metadata, row.syntheticKey),
        row.id,
      );
      count++;
    }
  assert.equal(count, 6);
});
test("Anthropic uses exact case-sensitive includes, including middle/end and prefix boundaries", () => {
  for (const key of [
    "sk-ant-oat",
    "xsk-ant-oat",
    "synthetic-sk-ant-oat-tail",
    "end-sk-ant-oat",
  ])
    assert.equal(
      classifyGoalSdkCredentialRegime(anthropic, key),
      "anthropic-oauth-like",
    );
  for (const key of [
    "sk-ant-oa",
    "SK-ant-oat",
    "sk-ant-OAT",
    "sk_ant_oat",
    "sk-ant-xoat",
  ])
    assert.equal(
      classifyGoalSdkCredentialRegime(anthropic, key),
      "api-key-like",
    );
});
test("direct OpenAI uses NOT startsWith sk-, without lowercasing or prefix searching", () => {
  for (const key of ["sk-", "sk-synthetic", "sk-sk-ant-oat"])
    assert.equal(classifyGoalSdkCredentialRegime(openai, key), "api-key-like");
  for (const key of [
    "s",
    "sk",
    "SK-synthetic",
    "xsk-synthetic",
    "synthetic-sk-",
  ])
    assert.equal(
      classifyGoalSdkCredentialRegime(openai, key),
      "openai-sign-in-like",
    );
});
test("metadata uses the helper's exact direct OpenAI predicate, never URL/provider normalization", () => {
  for (const metadata of [
    { ...openai, baseUrl: openai.baseUrl + "/" },
    { ...openai, baseUrl: "https://API.openai.com/v1" },
    { ...openai, baseUrl: "https://api.openai.com:443/v1" },
    { ...openai, baseUrl: openai.baseUrl + "?v=1" },
    { ...openai, provider: "openai-compatible" },
    { ...openai, provider: "openai " },
  ])
    assert.equal(
      classifyGoalSdkCredentialRegime(metadata, "synthetic"),
      "api-key-like",
    );
  for (const metadata of [codex, google])
    for (const key of ["sk-ant-oat-synthetic", "sk-synthetic", "synthetic"])
      assert.equal(
        classifyGoalSdkCredentialRegime(metadata, key),
        metadata === codex ? "codex-unsigned-jwt" : "api-key-like",
      );
});
test("exact host primitive key domain: endpoints, no trim/coercion, ASCII control/space/DEL rejection", () => {
  assert.equal(
    classifyGoalSdkCredentialRegime(openai, "s"),
    "openai-sign-in-like",
  );
  assert.equal(
    classifyGoalSdkCredentialRegime(openai, "sk-" + "x".repeat(8189)),
    "api-key-like",
  );
  assert.equal(
    classifyGoalSdkCredentialRegime(anthropic, "x".repeat(8192)),
    "api-key-like",
  );
  for (const key of [
    "",
    "x".repeat(8193),
    " sk-synthetic",
    "sk-synthetic ",
    "\tsk-synthetic",
    "sk-\nsynthetic",
    "sk-synthetic\r",
  ])
    assert.throws(
      () => classifyGoalSdkCredentialRegime(openai, key),
      /primitive key DATA required/,
    );
  for (const code of [...Array.from({ length: 33 }, (_, i) => i), 127])
    for (const key of [
      String.fromCharCode(code) + fake,
      fake + String.fromCharCode(code),
    ])
      assert.throws(
        () => classifyGoalSdkCredentialRegime(openai, key),
        /primitive key DATA required/,
      );
  // Match the existing host's ASCII exclusion exactly, not an invented Unicode
  // trim/normalization or a narrower ASCII-only credential alphabet.
  assert.equal(
    classifyGoalSdkCredentialRegime(openai, "\u00a0synthetic"),
    "openai-sign-in-like",
  );
});
test("strict metadata rejects unsupported/missing/extra/nonprimitive DATA without callback/getter/proxy effects", () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const proxy = new Proxy(
    {},
    {
      get: effect,
      ownKeys: effect,
      getPrototypeOf: effect,
      getOwnPropertyDescriptor: effect,
    },
  );
  const getter = Object.defineProperty({ ...openai }, "api", {
    enumerable: true,
    get: effect,
  });
  const hidden = Object.defineProperty({ ...openai }, "api", {
    enumerable: false,
    value: openai.api,
  });
  const coercion = {
    toString: effect,
    valueOf: effect,
    [Symbol.toPrimitive]: effect,
  };
  for (const metadata of [
    undefined,
    null,
    "{}",
    [],
    {},
    proxy,
    getter,
    hidden,
    Object.create(proxy),
    Object.create(openai),
    { api: openai.api, provider: openai.provider },
    { ...openai, api: "unsupported" },
    { ...openai, api: openai.api + " " },
    { ...openai, api: coercion },
    { ...openai, provider: coercion },
    { ...openai, baseUrl: coercion },
    { ...openai, provider: "" },
    { ...openai, baseUrl: "" },
    { ...openai, provider: "x".repeat(257) },
    { ...openai, baseUrl: "x".repeat(8193) },
    { ...openai, then: effect },
    { ...openai, toJSON: effect },
    { ...openai, callback: effect },
    { ...openai, [Symbol.iterator]: effect },
    { ...openai, kind: "oauth" },
  ])
    assert.throws(() => classifyGoalSdkCredentialRegime(metadata, fake));
  assert.equal(effects, 0);
  assert.equal(
    classifyGoalSdkCredentialRegime(
      Object.assign(Object.create(null), openai),
      fake,
    ),
    "api-key-like",
  );
});
test("nonprimitive keys, thenables, coercion hooks, functions and revoked proxies have zero effects", () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const proxy = new Proxy(
    {},
    { get: effect, ownKeys: effect, getPrototypeOf: effect },
  );
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const getter = Object.defineProperty({}, "then", { get: effect });
  for (const key of [
    undefined,
    null,
    false,
    0,
    1n,
    Symbol("negative-key"),
    [],
    {},
    new String(fake),
    { then: effect },
    { toJSON: effect },
    { toString: effect, valueOf: effect, [Symbol.toPrimitive]: effect },
    effect,
    new Proxy(effect, { apply: effect, get: effect }),
    proxy,
    revoked.proxy,
    getter,
  ])
    assert.throws(
      () => classifyGoalSdkCredentialRegime(openai, key),
      /primitive key DATA required/,
    );
  assert.equal(effects, 0);
});
test("invalid lifetimes refuse before inspecting any model/profile/capture/grant/signal or take handle", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const poison = new Proxy(
    {},
    {
      get: effect,
      ownKeys: effect,
      getPrototypeOf: effect,
      getOwnPropertyDescriptor: effect,
    },
  );
  const opaqueData = Object.freeze({});
  const jsonData = JSON.parse(
    JSON.stringify({ profileHash: "1".repeat(64), bindingId: "negative-only" }),
  );
  for (const lifetime of [
    undefined,
    null,
    0,
    "negative-only",
    opaqueData,
    { ...opaqueData },
    jsonData,
    poison,
  ]) {
    await assert.rejects(
      resolveWorkflowGoalSdkCredentialV3({
        lifetime,
        model: poison,
        profile: poison,
        capture: poison,
        grant: poison,
        signal: poison,
        bindingId: "negative-only",
        operationId: "negative-only",
      }),
      /original host lifetime required/,
    );
    for (const handle of [
      undefined,
      null,
      opaqueData,
      { ...opaqueData },
      jsonData,
      poison,
    ])
      assert.throws(
        () => takeWorkflowGoalSdkCredentialV3(lifetime, handle),
        /original host lifetime required/,
      );
  }
  assert.equal(effects, 0);
});
test("V3 exact eight-field descriptor boundary refuses accessors/proxies/extra fields before extraction", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const bag = {
    lifetime: {},
    model: {},
    profile: {},
    capture: {},
    grant: {},
    signal: {},
    bindingId: "negative-only",
    operationId: "negative-only",
  };
  for (const name of Object.keys(bag)) {
    const getter = Object.defineProperty({ ...bag }, name, {
      enumerable: true,
      get: effect,
    });
    await assert.rejects(
      resolveWorkflowGoalSdkCredentialV3(getter),
      /OWN_FIELDS_REQUIRED/,
    );
    const missing = { ...bag };
    delete missing[name];
    await assert.rejects(
      resolveWorkflowGoalSdkCredentialV3(missing),
      /OWN_FIELDS_REQUIRED/,
    );
  }
  await assert.rejects(
    resolveWorkflowGoalSdkCredentialV3({ ...bag, assertWireCurrent: effect }),
    /OWN_FIELDS_REQUIRED/,
  );
  await assert.rejects(
    resolveWorkflowGoalSdkCredentialV3(
      new Proxy(bag, { get: effect, ownKeys: effect, getPrototypeOf: effect }),
    ),
    /NON_DATA_OBJECT/,
  );
  assert.equal(effects, 0);
});

const root = new URL("../../", import.meta.url);
const hostText = await readFile(
  new URL("src/goal-execution-sdk-host.ts", root),
  "utf8",
);
const classifierText = await readFile(
  new URL("src/goal-execution-sdk-credential-regime.ts", root),
  "utf8",
);
function declaration(prefix) {
  const start = hostText.indexOf(prefix),
    end = hostText.indexOf("\n}\n", start);
  assert.ok(start >= 0 && end > start, prefix);
  return hostText.slice(start, end + 3);
}
const v3 = declaration(
  "export async function resolveWorkflowGoalSdkCredentialV3(\n",
);
const take = declaration("export function takeWorkflowGoalSdkCredentialV3(\n");
function inOrder(text, fragments) {
  let cursor = -1;
  for (const fragment of fragments) {
    const found = text.indexOf(fragment, cursor + 1);
    assert.ok(
      found > cursor,
      `missing/out-of-order SOURCE fragment: ${fragment}`,
    );
    cursor = found;
  }
}
test("SOURCE: V3 genuine paid/capture/model and complete-H3 fences precede the single bound lookup and final selection", () => {
  inOrder(v3, [
    "fields(input, [",
    "} = input;",
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);",
    "const captured = goalExecutionCapturedSnapshot(capture);",
    "assertGoalExecutionDriverGrantCurrent(",
    "captured.profileHash,",
    "captured.snapshotHash,",
    ') !== "paid"',
    "workflowGoalHostLifetimeSignal(lifetime).throwIfAborted();",
    "AbortSignal.prototype.throwIfAborted.call(signal);",
    '"request-benchmark"',
    "paid();",
    "const state = models.get(model);",
    "current(state);",
    "const fullProfile = snapshotGoalNativeSdkProfileV3(profile);",
    "fullProfile.profileHash !== captured.profileHash",
    "fullProfile.profile.sdkRoot !== state.binding.sdkRoot",
    "bindingId !== state.description.bindingId",
    "const selected = fullProfile.profile.bindings.filter",
    "selected[0].authSourceHash !== state.description.authSourceHash",
    "goalWorkflowHash({ model: selected[0].model, options: selected[0].options })",
    "const binding = selected[0];",
    "const check = () => {",
    "current(state);",
    "paid();",
    "await assertGoalExecutionCaptureCurrent(capture);",
    "check(); // After EVERY await/error",
    "resolved = await f.resolve.invoke(state.raw, state.source, {",
    "credentialEffects: GOAL_SDK_CREDENTIAL_EFFECTS,",
    "const auth = fields(",
    "authSnapshot = Object.freeze({",
    "await assertGoalExecutionCaptureCurrent(capture);",
    "check();",
    "const regimeId = classifyGoalSdkCredentialRegime({ api, provider, baseUrl }, apiKey);",
    "const variants = binding.sourceVariants.filter((variant) => variant.id === regimeId);",
    "if (variants.length !== 1)",
    "const variant = variants[0];",
    "credentialsV3.set(handle, {",
    "return handle;",
  ]);
  assert.equal((v3.match(/f\.resolve\.invoke\(/g) ?? []).length, 1);
  assert.equal(
    (v3.match(/snapshotGoalNativeSdkProfileV3\(profile\)/g) ?? []).length,
    1,
  );
  assert.equal((v3.match(/await /g) ?? []).length, 3);
  assert.equal(
    (
      v3.match(
        /await assertGoalExecutionCaptureCurrent\(capture\);\s*\} catch \{\s*check\(\);\s*fail\("ORIGINAL_CAPTURE_UNAVAILABLE"\);/g,
      ) ?? []
    ).length,
    2,
  );
  assert.match(
    v3,
    /credentialEffects: GOAL_SDK_CREDENTIAL_EFFECTS,\s*\}\);\s*\} catch \{\s*check\(\);\s*fail\("PUBLIC_BOUND_AUTH_UNAVAILABLE"\);\s*\}\s*check\(\);/,
  );
});
test("SOURCE: immutable owned whole H3 is retained; no raw-profile rehash, V2 projection or selected-profile authority", () => {
  assert.match(
    hostText,
    /const credentialsV3 = new WeakMap<GoalSdkHostCredentialV3, CredentialV3State>\(\);/,
  );
  assert.match(
    v3,
    /signal, fullProfile, binding, variant, apiKey, check, assertWireCurrent, used: false,/,
  );
  assert.match(
    v3,
    /lifetime, model, originalModel: state, capture, captured, grant, operationId,/,
  );
  assert.match(
    v3,
    /const handle = Object.freeze\(\{ \[credentialV3Brand\]: true as const \}\);/,
  );
  assert.doesNotMatch(
    v3,
    /goalNativeSdkProfileHash\(|goalNativeSdkProfileV3Hash\(|snapshotGoalNativeSdkProfile\(|as (?:unknown as )?GoalNativeSdkProfile|resolveWorkflowGoalSdkCredential\(/,
  );
  const afterLookup = v3.slice(v3.indexOf("resolved = await f.resolve.invoke"));
  assert.doesNotMatch(
    afterLookup,
    /goalWorkflowHash\(|snapshotGoalNativeSdkProfileV3\(|\(profile\)|syntheticKey|actualCredentialKind/,
  );
  assert.doesNotMatch(
    v3 + take,
    /new (?:Map|Set)\(|createGoalExecutionSession\(|createGoalRequestBudget\(|driverGrants\.set|Object\.assign\(handle/,
  );
  assert.match(take, /profileHash: issued.fullProfile.profileHash,/);
  assert.match(take, /source: issued.variant.source,/);
});
test("SOURCE: host take checks lifetime FIRST, issuer/same-life/nonuse next, consumes before fixed callbacks with no reopening", () => {
  inOrder(take, [
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "const issued = credentialsV3.get(handle);",
    "if (!issued || issued.lifetime !== lifetime || issued.used)",
    "issued.used = true;",
    "issued.check();",
    "Object.freeze({",
    "apiKey: issued.apiKey,",
    "assertWireCurrent: issued.assertWireCurrent,",
    "profileHash: issued.fullProfile.profileHash,",
    "bindingId: issued.binding.id,",
    "regimeId: issued.variant.id,",
    "source: issued.variant.source,",
    "issued.check();",
    "return port;",
  ]);
  assert.doesNotMatch(
    take,
    /issued\.used = false|credentialsV3\.(?:set|delete)\(|await |\.resolve\.invoke\(|catch\s*\{/,
  );
  assert.match(
    v3,
    /const check = \(\) => \{\s*paid\(\);\s*if \(models.get\(model\) !== state \|\| state.lifetime !== lifetime\)/,
  );
  assert.doesNotMatch(
    v3 + take,
    /input\.(?:check|assertWireCurrent|assertCurrent|sourceVariant|apiKey)/,
  );
});
test("SOURCE: auth DTO restrictions and original exact headers/key/model wire guard survive every await/error", () => {
  assert.match(v3, /auth.ok !== true \|\|\s*Object.hasOwn\(auth, "error"\)/);
  assert.match(
    v3,
    /typeof auth.apiKey !== "string" \|\|\s*auth.apiKey.length < 1 \|\|\s*auth.apiKey.length > 8192/,
  );
  assert.ok(v3.includes(String.raw`/[\x00-\x20\x7f]/.test(auth.apiKey)`));
  assert.match(
    v3,
    /auth.baseUrl !== undefined &&\s*auth.baseUrl !== state.description.model.baseUrl/,
  );
  assert.match(v3, /if \(auth.env !== undefined\) fields\(auth.env, \[\]\)/);
  assert.match(
    v3,
    /resolvedHeaderEntries\(auth.headers\).map\(\(pair\) => Object.freeze\(pair\)\)/,
  );
  assert.match(v3, /expected: Object.freeze\(Object.fromEntries\(headers\)\)/);
  assert.match(
    v3,
    /\} catch \{\s*check\(\);\s*fail\("PUBLIC_BOUND_AUTH_UNSUPPORTED"\)/,
  );
  const wire = v3.slice(v3.indexOf("const assertWireCurrent ="));
  inOrder(wire, [
    "check();",
    "snapshotGoalSdkHostWire(",
    "wire, state.description.model, fullProfile.profile.limits,",
    "assertGoalSdkAuthHeadersMatch(expected, checked.headers);",
    "assertWireCredential(checked, state.description.model, apiKey);",
    "} catch {",
    "check();",
    'fail("AUTH_WIRE_UNSUPPORTED");',
    "check();",
  ]);
  assert.doesNotMatch(
    v3 + classifierText,
    /console\.|JSON.stringify\((?:apiKey|key|auth|resolved)|goalWorkflowHash\((?:apiKey|key|auth|resolved)|throw (?:error|resolved)/,
  );
});
test("SOURCE: classifier is DATA-only; no actual key lookup, synthetic-key substitution, SDK/env/effect or membership issuer", () => {
  assert.match(classifierText, /goalSdkSyntheticRegimes\(metadata\)/);
  assert.match(classifierText, /key.includes\("sk-ant-oat"\)/);
  assert.match(classifierText, /!key.startsWith\("sk-"\)/);
  assert.doesNotMatch(
    classifierText,
    /from ["'](?:@earendil-works\/|node:(?:fs|module|child_process|worker_threads))/,
  );
  assert.doesNotMatch(
    classifierText,
    /\.syntheticKey|actualCredentialKind\s*[:=]|\.trim\(|String\(key\)|new WeakMap|Symbol\(|process\.env|fetch\(|\.invoke\(|createGoalSdkRealm\(/,
  );
});
test("SOURCE: inactive refusal remains; lookup is not registered/joined as SDK/UI/outer/Root cleanup", async () => {
  const runtime = await readFile(
    new URL("src/goal-workflow-runtime.ts", root),
    "utf8",
  );
  const transport = await readFile(
    new URL("src/goal-execution-sdk-transport.ts", root),
    "utf8",
  );
  assert.match(
    runtime,
    /Goal execution host integration is not available; no execution consent or run can be issued/,
  );
  assert.match(
    runtime,
    /Goal execution host integration is not available; no execution admission can be issued/,
  );
  assert.doesNotMatch(
    v3 + take,
    /bindWorkflowGoalHostLifetimeFence\(|createGoalOwnedResultDrain\(|\.admit\(|Promise\.(?:all|allSettled|race)\(|\.addEventListener\(|setTimeout\(|\.then\(|createGoalSdkRealm\(|openWorkflowGoalSdkTransport\(/,
  );
  const closeStart = transport.indexOf("const closeResources = () => {");
  const closeEnd = transport.indexOf("const original = requests;", closeStart);
  assert.ok(closeStart >= 0 && closeEnd > closeStart);
  assert.doesNotMatch(
    transport.slice(closeStart, closeEnd),
    /await (?:originalLookup|lookup|credential)|\.admit\((?:originalLookup|lookup|credential)/,
  );
  assert.match(
    transport,
    /drain.admit\(promise\); \/\/ SDK-owned wrapper, NEVER originalLookup\/UI\/driver\./,
  );
});

// Literal pre-write V2 declaration/body, also source-inspected against the public
// parent archive sdk-credential-v3-before/goal-execution-sdk-host.ts. This is an
// inert preservation fixture, NOT an executed positive resolver or credential.
// HK: the ONLY intended delta vs the archive is GX's fail-closed line
// `if (state.extension) fail("EXTENSION_AMBIENT_AUTH_NOT_READ");` (unreachable for stock
// state, which never carries `extension`); every other byte stays frozen.
const legacyV2 = String.raw`export async function resolveWorkflowGoalSdkCredential(
  input: Readonly<GoalSdkHostCredentialInput>,
): Promise<GoalNativeSdkCredential> {
  // Descriptor-only extraction; references are never reconstructed.
  fields(input, [
    "lifetime",
    "model",
    "profile",
    "bindingId",
    "grant",
    "capture",
    "operationId",
    "signal",
  ]);
  const {
    lifetime,
    model,
    profile,
    bindingId,
    grant,
    capture,
    operationId,
    signal,
  } = input;
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
  const captured = goalExecutionCapturedSnapshot(capture);
  const paid = () => {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
    if (goalExecutionCapturedSnapshot(capture) !== captured)
      fail("ORIGINAL_CAPTURE_CHANGED");
    if (
      assertGoalExecutionDriverGrantCurrent(
        grant,
        lifetime,
        0,
        operationId,
        captured.profileHash,
        captured.snapshotHash,
      ) !== "paid"
    )
      fail("ORIGINAL_PAID_GRANT_REQUIRED");
    workflowGoalHostLifetimeSignal(lifetime).throwIfAborted();
    if (!signal || types.isProxy(signal))
      fail("ORIGINAL_REQUEST_SIGNAL_REQUIRED");
    AbortSignal.prototype.throwIfAborted.call(signal);
    if (
      !workflowGoalHostExecutionContext(lifetime).allowedEffects.includes(
        "request-benchmark",
      )
    )
      fail("ORIGINAL_REQUEST_BENCHMARK_EFFECT_REQUIRED");
  };
  paid();
  const state = models.get(model);
  if (!state || state.lifetime !== lifetime)
    fail("ORIGINAL_MODEL_HANDLE_REQUIRED");
  current(state);
  const copied = snapshotGoalNativeSdkProfile(profile), hash = copied.profileHash;
  if (
    hash !== captured.profileHash ||
    copied.sdkRoot !== state.binding.sdkRoot ||
    bindingId !== state.description.bindingId
  )
    fail("WHOLE_PAID_PROFILE_MISMATCH");
  const selected = copied.bindings.filter((b) => b.id === bindingId);
  if (
    selected.length !== 1 ||
    selected[0].authSourceHash !== state.description.authSourceHash ||
    goalWorkflowHash({
      model: selected[0].model,
      options: selected[0].options,
    }) !==
      goalWorkflowHash({
        model: state.description.model,
        options: state.description.options,
      })
  )
    fail("PAID_BINDING_MISMATCH");
  const check = () => {
    paid();
    current(state); // Revalidates the private SDK source view and raw model.
    if (goalNativeSdkProfileHash(profile) !== hash)
      fail("WHOLE_PAID_PROFILE_CHANGED");
    paid();
  };
  check();
  await assertGoalExecutionCaptureCurrent(capture);
  check(); // After EVERY await, before the sole ACTIVE public resolver.
  if (state.extension) fail("EXTENSION_AMBIENT_AUTH_NOT_READ");
  const f = bindingCurrent(state.binding);
  let resolved: unknown;
  try {
    resolved = await f.resolve.invoke(state.raw, state.source, {
      signal,
      credentialEffects: GOAL_SDK_CREDENTIAL_EFFECTS,
    });
  } catch {
    check();
    fail("PUBLIC_BOUND_AUTH_UNAVAILABLE");
  }
  check();
  const auth = fields(
    resolved,
    ["ok"],
    ["apiKey", "headers", "baseUrl", "env", "error"],
  );
  if (
    auth.ok !== true ||
    Object.hasOwn(auth, "error") ||
    typeof auth.apiKey !== "string" ||
    auth.apiKey.length < 1 ||
    auth.apiKey.length > 8192 ||
    /[\x00-\x20\x7f]/.test(auth.apiKey)
  )
    fail("PUBLIC_BOUND_AUTH_UNSUPPORTED");
  if (
    auth.baseUrl !== undefined &&
    auth.baseUrl !== state.description.model.baseUrl
  )
    fail("AUTH_BASE_URL_OVERRIDE_UNSUPPORTED");
  if (auth.env !== undefined) fields(auth.env, []); // Empty own DATA only; never forward env.
  const apiKey = auth.apiKey;
  const headers = Object.freeze(
    resolvedHeaderEntries(auth.headers).map((pair) => Object.freeze(pair)),
  );
  // Own immutable copy: later mutation of a result/header object cannot rewrite
  // the original resolved commitment. This secret-bearing state stays private.
  const expected = Object.freeze(Object.fromEntries(headers));
  // Credential awaits cannot hide capture/source drift. Snapshot the returned
  // auth before another await; export nothing until this full revalidation.
  await assertGoalExecutionCaptureCurrent(capture);
  check();
  const assertWireCurrent = (wire: GoalSdkWireRequest): void => {
    check();
    const checked = snapshotGoalSdkHostWire(wire, state.description.model, copied.limits);
    assertGoalSdkAuthHeadersMatch(expected, checked.headers);
    assertWireCredential(checked, state.description.model, apiKey);
    check();
  };
  check();
  return Object.freeze({ apiKey, assertWireCurrent });
}
`;
test("SOURCE: original V2 API and entire literal resolver body are unchanged", () => {
  assert.equal(
    declaration("export async function resolveWorkflowGoalSdkCredential(\n"),
    legacyV2,
  );
});
