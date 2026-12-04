import test from "node:test";
import assert from "node:assert/strict";
import {
  bindWorkflowGoalSdkHost,
  assertGoalSdkAuthHeadersMatch,
  captureWorkflowGoalSdkModel,
  describeWorkflowGoalSdkModel,
  inspectGoalSdkHostMetadata,
  resolveWorkflowGoalSdkCredential,
} from "../../.tmp/unit/goal-execution-sdk-host.js";
import { assertGoalExecutionDriverGrantCurrent } from "../../.tmp/unit/goal-execution-session.js";
import { goalWorkflowHash } from "../../.tmp/unit/goal-json.js";

// Inert PUBLIC metadata fixtures and NEGATIVE opaque handles only. Never create
// an original lifetime/Core session/UI/peer/paid approval, registry instance,
// actual credential callback, SDK worker, network request or filesystem fixture.
const model = () => ({
  id: "public-metadata-only",
  name: "PUBLIC METADATA ONLY",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "https://api.anthropic.com",
  reasoning: true,
  input: ["text"],
  cost: { input: 0.25, output: 1.75, cacheRead: 0.025, cacheWrite: 0.3125 },
  contextWindow: 32768,
  maxTokens: 4096,
});
const input = (patch = {}) => ({
  id: "metadata-low",
  provider: "anthropic",
  model: "public-metadata-only",
  effort: "low",
  maxTokens: 512,
  ...patch,
});
const inspect = (m = model(), options = input()) =>
  inspectGoalSdkHostMetadata([m], options);
const refused = (result, reason) => {
  assert.equal(result.available, false);
  assert.match(result.reason, reason);
  assert.ok(Object.isFrozen(result));
};

test("finite fractional public prices and options are retained, hashed and deeply frozen DATA", () => {
  const m = model();
  m.cost.tiers = [
    {
      input: 0.125,
      output: 0.5,
      cacheRead: 0.0125,
      cacheWrite: 0.2,
      inputTokensAbove: 1000,
    },
  ];
  const result = inspect(m, input({ temperature: 0.25 }));
  assert.equal(result.available, true);
  assert.deepEqual(result.model, m);
  assert.equal(result.options.temperature, 0.25);
  assert.equal(result.options.maxTokens, 512);
  assert.equal(result.options.reasoning, "low");
  assert.match(result.metadataHash, /^[a-f0-9]{64}$/);
  for (const v of [
    result,
    result.model,
    result.model.cost,
    result.model.cost.tiers,
    result.model.cost.tiers[0],
    result.options,
  ])
    assert.ok(Object.isFrozen(v));
  assert.equal(
    inspect(structuredClone(m), input({ temperature: 0.25 })).metadataHash,
    result.metadataHash,
  );
  const next = structuredClone(m);
  next.cost.input += 0.0001;
  assert.notEqual(
    inspect(next, input({ temperature: 0.25 })).metadataHash,
    result.metadataHash,
  );
  assert.notEqual(
    inspect(m, input({ temperature: 0.5 })).metadataHash,
    result.metadataHash,
  );
});

test("metadata projection never mutates inputs or turns them into an original handle", () => {
  const m = model(),
    options = input(),
    copy = structuredClone({ m, options });
  const result = inspect(m, options);
  assert.deepEqual({ m, options }, copy);
  assert.throws(
    () => describeWorkflowGoalSdkModel(result),
    /ORIGINAL_MODEL_HANDLE_REQUIRED/,
  );
  assert.throws(
    () => describeWorkflowGoalSdkModel({ ...result }),
    /ORIGINAL_MODEL_HANDLE_REQUIRED/,
  );
  assert.throws(
    () => describeWorkflowGoalSdkModel(JSON.parse(JSON.stringify(result))),
    /ORIGINAL_MODEL_HANDLE_REQUIRED/,
  );
});

test("nonreasoning metadata supports off ONLY, including its early return before null mappings", () => {
  const m = {
    ...model(),
    reasoning: false,
    thinkingLevelMap: { off: null, high: "high" },
  };
  const off = inspect(m, input({ effort: "off" }));
  assert.equal(off.available, true);
  assert.equal(Object.hasOwn(off.options, "reasoning"), false);
  for (const effort of ["minimal", "low", "medium", "high", "xhigh", "max"])
    refused(inspect(m, input({ effort })), /UNSUPPORTED_EFFORT_NO_CLAMP/);
});
for (const effort of ["off", "minimal", "low", "medium", "high"])
  test(`1.5.2 metadata supports ${effort} absent mapping, but not null`, () => {
    assert.equal(inspect(model(), input({ effort })).available, true);
    refused(
      inspect(
        { ...model(), thinkingLevelMap: { [effort]: null } },
        input({ effort }),
      ),
      /UNSUPPORTED_EFFORT_NO_CLAMP/,
    );
  });
for (const effort of ["xhigh", "max"])
  test(`1.5.2 metadata ${effort} requires an explicit non-null mapping, never clamps`, () => {
    refused(inspect(model(), input({ effort })), /UNSUPPORTED_EFFORT_NO_CLAMP/);
    refused(
      inspect(
        { ...model(), thinkingLevelMap: { [effort]: null } },
        input({ effort }),
      ),
      /UNSUPPORTED_EFFORT_NO_CLAMP/,
    );
    const result = inspect(
      { ...model(), thinkingLevelMap: { [effort]: "high" } },
      input({ effort }),
    );
    assert.equal(result.available, true);
    assert.equal(result.options.reasoning, effort);
    assert.equal(result.model.thinkingLevelMap[effort], "high");
  });
for (const [name, patch] of [
  ["output above model maximum", { maxTokens: 4097 }],
  ["fractional output", { maxTokens: 512.5 }],
  ["DTO output minimum", { maxTokens: 15 }],
  ["zero output", { maxTokens: 0 }],
  ["temperature overflow", { temperature: 2.01 }],
  ["nonfinite temperature", { temperature: NaN }],
  ["effort whitespace", { effort: " low " }],
  ["model whitespace", { model: " public-metadata-only " }],
  ["provider whitespace", { provider: "anthropic " }],
  ["binding whitespace", { id: "metadata-low " }],
])
  test(`metadata does not clamp/trim ${name}`, () =>
    refused(inspect(model(), input(patch)), /GOAL_SDK_HOST_/));

for (const [name, value] of [
  ["headers", {}],
  ["samplingParams", {}],
  ["samplingParamsByThinkingLevel", {}],
  ["providerOptions", {}],
  ["env", {}],
  ["fallback", []],
  ["fallbackModels", []],
  ["virtual", false],
  ["custom", false],
  [
    "onPayload",
    () => {
      throw new Error("not called");
    },
  ],
])
  test(`selected model explicitly refuses unsupported semantic field ${name}`, () => {
    refused(
      inspect({ ...model(), [name]: value }),
      /UNSUPPORTED_(MODEL_SEMANTICS|NON_DATA_METADATA)/,
    );
  });
test("baseUrl overrides, custom providers, compatibility extensions and unknown request options are refused", () => {
  refused(
    inspect({ ...model(), baseUrl: "https://example.invalid" }),
    /DTO_NO_CLAMP/,
  );
  refused(
    inspect({ ...model(), provider: "custom" }, input({ provider: "custom" })),
    /DTO_NO_CLAMP/,
  );
  refused(
    inspect({ ...model(), compat: { supportsMagic: true } }),
    /DTO_NO_CLAMP/,
  );
  refused(inspect(model(), { ...input(), headers: {} }), /OWN_FIELDS_REQUIRED/);
  // Explicit undefined is not silently erased, even on an unsupported field.
  refused(inspect({ ...model(), headers: undefined }), /NON_DATA_METADATA/);
});
test("exact provider/id must occur uniquely; no fallback or first-match selection", () => {
  refused(
    inspectGoalSdkHostMetadata([model(), structuredClone(model())], input()),
    /DUPLICATE_MODEL/,
  );
  refused(inspectGoalSdkHostMetadata([], input()), /MODEL_UNAVAILABLE/);
  refused(
    inspect(model(), input({ model: "another-model" })),
    /MODEL_UNAVAILABLE/,
  );
  const other = { ...model(), provider: "other-provider", headers: {} };
  assert.equal(
    inspectGoalSdkHostMetadata([other, model()], input()).available,
    true,
  );
});
test("fractional/nonfinite cost and unsupported nested semantics are distinguished without omission", () => {
  assert.equal(inspect().available, true);
  for (const value of [-0.25, Infinity, NaN])
    refused(
      inspect({ ...model(), cost: { ...model().cost, input: value } }),
      /GOAL_SDK_HOST_/,
    );
  refused(
    inspect({ ...model(), cost: { ...model().cost, unit: "per-token" } }),
    /DTO_NO_CLAMP/,
  );
  refused(
    inspect({ ...model(), thinkingLevelMap: { ultra: "high" } }),
    /OWN_FIELDS_REQUIRED/,
  );
});

test("metadata accessors/proxies/callbacks/toJSON/iterators/coercion have ZERO effects", () => {
  let effects = 0;
  const getter = model();
  Object.defineProperty(getter, "id", {
    enumerable: true,
    get() {
      effects++;
      return "public-metadata-only";
    },
  });
  const nested = model();
  Object.defineProperty(nested.cost, "input", {
    enumerable: true,
    get() {
      effects++;
      return 1;
    },
  });
  const proxy = new Proxy(model(), {
    get() {
      effects++;
    },
    getPrototypeOf() {
      effects++;
    },
    ownKeys() {
      effects++;
    },
  });
  const protoProxy = Object.create(
    new Proxy(
      {},
      {
        get() {
          effects++;
        },
        getPrototypeOf() {
          effects++;
        },
        ownKeys() {
          effects++;
        },
      },
    ),
  );
  const callback = {
    ...model(),
    onPayload() {
      effects++;
    },
  };
  const coercion = {
    ...model(),
    cost: {
      ...model().cost,
      input: {
        valueOf() {
          effects++;
          return 1;
        },
      },
    },
  };
  const json = {
    ...model(),
    toJSON() {
      effects++;
      return model();
    },
  };
  for (const m of [getter, nested, proxy, protoProxy, callback, coercion, json])
    refused(inspect(m), /GOAL_SDK_HOST_/);
  const list = [model()];
  Object.defineProperty(list, "0", {
    enumerable: true,
    get() {
      effects++;
      return model();
    },
  });
  const iterable = [model()];
  iterable[Symbol.iterator] = function* () {
    effects++;
    yield model();
  };
  const options = input();
  Object.defineProperty(options, "effort", {
    enumerable: true,
    get() {
      effects++;
      return "low";
    },
  });
  refused(inspectGoalSdkHostMetadata(list, input()), /GOAL_SDK_HOST_/);
  refused(inspectGoalSdkHostMetadata(iterable, input()), /GOAL_SDK_HOST_/);
  refused(inspect(model(), options), /GOAL_SDK_HOST_/);
  refused(
    inspectGoalSdkHostMetadata(
      new Proxy([], {
        ownKeys() {
          effects++;
          return [];
        },
      }),
      input(),
    ),
    /GOAL_SDK_HOST_/,
  );
  assert.equal(effects, 0);
});

test("bind is nonthrowing refused DATA (version-specific for 1.1.0) for absent/current impostor and proxy facades; ZERO method calls", () => {
  let effects = 0;
  const unavailable = {
    getAvailable() {
      effects++;
      return [model()];
    },
    getApiKeyAndHeaders() {
      effects++;
    },
  };
  const getter = {};
  Object.defineProperty(getter, "runtime", {
    get() {
      effects++;
      return {};
    },
  });
  const proxy = new Proxy(
    {},
    {
      get() {
        effects++;
      },
      ownKeys() {
        effects++;
      },
      getPrototypeOf() {
        effects++;
      },
    },
  );
  for (const [registry, version] of [
    [unavailable, "1.1.0"],
    [undefined, "1.5.2"],
    [unavailable, "1.5.2"],
    [getter, "1.5.2"],
    [proxy, "1.5.2"],
  ]) {
    const result = bindWorkflowGoalSdkHost(
      {},
      registry,
      "/public-sdk-metadata-only",
      version,
    );
    // Still refused; an unsupported Pi version keeps its specific reason (M3).
    refused(result, version === "1.1.0" ? /^GOAL_SDK_HOST_INSTALLED_1_5_2_REQUIRED$/ : /ABI_UNAVAILABLE/);
  }
  const host = new Proxy(
    {},
    {
      ownKeys() {
        effects++;
        return [];
      },
    },
  );
  refused(
    bindWorkflowGoalSdkHost(
      host,
      unavailable,
      "/public-sdk-metadata-only",
      "1.5.2",
    ),
    /INVALID_HOST/,
  );
  assert.equal(effects, 0);
});
test("bind-once retains initial unavailable binding and never accepts a replacement", () => {
  const host = {},
    registry = {},
    result = bindWorkflowGoalSdkHost(
      host,
      registry,
      "/public-sdk-metadata-only",
      "1.5.2",
    );
  assert.strictEqual(
    bindWorkflowGoalSdkHost(
      host,
      registry,
      "/public-sdk-metadata-only",
      "1.5.2",
    ),
    result,
  );
  refused(
    bindWorkflowGoalSdkHost(host, {}, "/public-sdk-metadata-only", "1.5.2"),
    /REBIND_FORBIDDEN/,
  );
  refused(
    bindWorkflowGoalSdkHost(host, registry, "/another-root", "1.5.2"),
    /REBIND_FORBIDDEN/,
  );
  refused(
    bindWorkflowGoalSdkHost(
      host,
      registry,
      "/public-sdk-metadata-only",
      "1.1.0",
    ),
    /REBIND_FORBIDDEN/,
  );
});
test("negative lifetime and copied handles cannot read metadata, acquire custody or trigger credentials", async () => {
  let effects = 0;
  const metadata = input();
  Object.defineProperty(metadata, "model", {
    enumerable: true,
    get() {
      effects++;
      return "never";
    },
  });
  const negative = Object.freeze({}),
    copied = { ...negative },
    json = JSON.parse(JSON.stringify(negative));
  const proxy = new Proxy(
    {},
    {
      get() {
        effects++;
      },
      ownKeys() {
        effects++;
      },
      getPrototypeOf() {
        effects++;
      },
    },
  );
  for (const handle of [negative, copied, json, proxy]) {
    assert.throws(() => captureWorkflowGoalSdkModel(handle, metadata));
    assert.throws(
      () => describeWorkflowGoalSdkModel(handle),
      /ORIGINAL_MODEL_HANDLE_REQUIRED/,
    );
    assert.throws(
      () =>
        assertGoalExecutionDriverGrantCurrent(
          handle,
          negative,
          0,
          "negative-only",
          "1".repeat(64),
          "2".repeat(64),
        ),
      /grant unavailable or mismatched/,
    );
    await assert.rejects(
      resolveWorkflowGoalSdkCredential({
        lifetime: handle,
        model: copied,
        profile: {},
        bindingId: "negative-only",
        grant: copied,
        capture: json,
        operationId: "negative-only",
        signal: new AbortController().signal,
      }),
    );
  }
  const bag = {
    lifetime: negative,
    model: negative,
    bindingId: "negative-only",
    grant: copied,
    capture: json,
    operationId: "negative-only",
    signal: new AbortController().signal,
  };
  Object.defineProperty(bag, "profile", {
    enumerable: true,
    get() {
      effects++;
      return {};
    },
  });
  await assert.rejects(
    resolveWorkflowGoalSdkCredential(bag),
    /OWN_FIELDS_REQUIRED/,
  );
  assert.equal(effects, 0);
});

const sourceView = (patch = {}) => ({
  schema: "sdk-request-auth-provenance/v1",
  source: "stock-builtin",
  overlays: "none",
  providerId: "anthropic",
  modelId: "public-metadata-only",
  epoch: 0,
  ...patch,
});
test("synthetic public source DATA is exactly committed with fractional metadata, never an opaque handle", () => {
  const m = model(),
    selection = input({ temperature: 0.25 }),
    source = sourceView();
  const result = inspectGoalSdkHostMetadata([m], selection, source);
  assert.equal(result.available, true);
  assert.deepEqual(result.authSource, source);
  assert.equal(result.credentialEffects, "no-refresh-no-command");
  const authSourceHash = goalWorkflowHash({ schema: "goal-sdk-auth-source-v2", authSource: source, credentialEffects: "no-refresh-no-command" });
  assert.equal(result.authSourceHash, authSourceHash);
  assert.notEqual(result.authSourceHash, goalWorkflowHash(source), "old unrestricted source hash cannot commit this effects restriction");
  assert.equal(
    result.metadataHash,
    goalWorkflowHash({
      schema: "goal-sdk-host-metadata-v3",
      model: result.model,
      options: result.options,
      authSource: source,
      credentialEffects: "no-refresh-no-command",
      authSourceHash,
    }),
  );
  assert.ok(Object.isFrozen(result.authSource));
  assert.notStrictEqual(result.authSource, source);
  assert.equal(
    result.metadataHash,
    inspectGoalSdkHostMetadata(
      [structuredClone(m)],
      structuredClone(selection),
      structuredClone(source),
    ).metadataHash,
  );
  for (const next of [sourceView({ epoch: 1 })])
    assert.notEqual(
      inspectGoalSdkHostMetadata([m], selection, next).metadataHash,
      result.metadataHash,
    );
  assert.notEqual(
    inspectGoalSdkHostMetadata(
      [{ ...m, cost: { ...m.cost, input: 0.125 } }],
      selection,
      source,
    ).metadataHash,
    result.metadataHash,
  );
  assert.notEqual(
    inspectGoalSdkHostMetadata([m], input({ temperature: 0.5 }), source)
      .metadataHash,
    result.metadataHash,
  );
  for (const copy of [
    result,
    structuredClone(result),
    result.authSource,
    { authSourceHash: result.authSourceHash },
  ])
    assert.throws(
      () => describeWorkflowGoalSdkModel(copy),
      /ORIGINAL_MODEL_HANDLE_REQUIRED/,
    );
});
test("public source view rejects missing, extra, stale-schema, overlay, noninteger and mismatched source DATA", () => {
  const missing = sourceView();
  delete missing.epoch;
  for (const value of [
    undefined,
    null,
    {},
    missing,
    sourceView({ extra: true }),
    sourceView({ schema: "sdk-request-auth-provenance/v0" }),
    sourceView({ source: "custom" }),
    sourceView({ overlays: "headers" }),
    sourceView({ providerId: "openai" }),
    sourceView({ modelId: "another-model" }),
    ...[-1, -0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "0"].map(
      (epoch) => sourceView({ epoch }),
    ),
  ])
    refused(
      inspectGoalSdkHostMetadata([model()], input(), value),
      /GOAL_SDK_HOST_/,
    );
});
test("source-view getters, proxies, callbacks and coercion have zero effects", () => {
  let effects = 0;
  const getter = sourceView();
  Object.defineProperty(getter, "epoch", {
    enumerable: true,
    get() {
      effects++;
      return 0;
    },
  });
  const proxy = new Proxy(sourceView(), {
    get() {
      effects++;
    },
    ownKeys() {
      effects++;
    },
    getPrototypeOf() {
      effects++;
    },
  });
  for (const value of [
    getter,
    proxy,
    sourceView({
      epoch: {
        valueOf() {
          effects++;
          return 0;
        },
      },
    }),
    sourceView({
      toJSON() {
        effects++;
        return sourceView();
      },
    }),
  ])
    refused(
      inspectGoalSdkHostMetadata([model()], input(), value),
      /GOAL_SDK_HOST_/,
    );
  assert.equal(effects, 0);
});
test("public method presence binds only inert metadata without touching lazy host/private SDK fields or methods", async () => {
  let effects = 0;
  const carrier = Object.defineProperty({}, "availableModels", {
    get() {
      effects++;
      throw Error("never");
    },
  });
  // Plain inert method carrier, NOT an SDK instance or original host/context.
  const api = Object.fromEntries(
    [
      "getAvailable",
      "captureRequestAuthProvenance",
      "getRequestAuthProvenanceView",
      "getApiKeyAndHeadersWithProvenance",
    ].map((name) => [
      name,
      () => {
        effects++;
        throw Error("must not execute");
      },
    ]),
  );
  for (const fn of Object.values(api))
    for (const name of ["name", "length", "call", "apply", "bind"])
      Object.defineProperty(fn, name, {
        get() {
          effects++;
          throw Error("callable property must not be read");
        },
      });
  for (const name of ["runtime", "credentials", "config"])
    Object.defineProperty(api, name, {
      get() {
        effects++;
        throw Error("private field must not be read");
      },
    });
  const status = bindWorkflowGoalSdkHost(
    carrier,
    api,
    "/public-sdk-metadata-only",
    "1.5.2",
  );
  assert.deepEqual(status, { available: true }); // Metadata only, no runtime qualification.
  assert.strictEqual(
    bindWorkflowGoalSdkHost(carrier, api, "/public-sdk-metadata-only", "1.5.2"),
    status,
  );
  const negative = Object.freeze({});
  assert.throws(() => captureWorkflowGoalSdkModel(negative, input()));
  const projected = inspectGoalSdkHostMetadata(
    [model()],
    input(),
    sourceView(),
  );
  await assert.rejects(
    resolveWorkflowGoalSdkCredential({
      lifetime: negative,
      model: projected,
      profile: { authSourceHash: projected.authSourceHash },
      bindingId: "metadata-low",
      grant: {},
      capture: {},
      operationId: "negative-only",
      signal: new AbortController().signal,
    }),
  );
  assert.equal(effects, 0);
});
test("every missing/accessor/proxy public ABI method fails unavailable with zero effects and no old fallback", () => {
  let effects = 0;
  const names = [
    "getAvailable",
    "captureRequestAuthProvenance",
    "getRequestAuthProvenanceView",
    "getApiKeyAndHeadersWithProvenance",
  ];
  for (const name of names)
    for (const kind of ["missing", "getter", "proxy"]) {
      const api = Object.fromEntries(
        names.map((key) => [
          key,
          () => {
            effects++;
          },
        ]),
      );
      api.getApiKeyAndHeaders = () => {
        effects++;
      };
      if (kind === "missing") delete api[name];
      else if (kind === "getter")
        Object.defineProperty(api, name, {
          get() {
            effects++;
            return () => {};
          },
        });
      else
        api[name] = new Proxy(() => {}, {
          apply() {
            effects++;
          },
          get() {
            effects++;
          },
        });
      refused(
        bindWorkflowGoalSdkHost({}, api, "/public-sdk-metadata-only", "1.5.2"),
        /ABI_UNAVAILABLE/,
      );
    }
  assert.equal(effects, 0);
});
test("pure synthetic resolved-header comparison is case-insensitive but preserves every exact value", () => {
  const source = {
    Authorization: "Bearer SYNTHETIC-NOT-A-CREDENTIAL",
    "X-Synthetic": "Exact Value",
  };
  const actual = [
    ["authorization", source.Authorization],
    ["x-SYNTHETIC", "Exact Value"],
    ["content-type", "application/json"],
  ];
  const before = structuredClone({ source, actual });
  assert.doesNotThrow(() => assertGoalSdkAuthHeadersMatch(source, actual));
  assert.deepEqual({ source, actual }, before);
  assert.doesNotThrow(() => assertGoalSdkAuthHeadersMatch(undefined, []));
  for (const wire of [
    [],
    [["authorization", source.Authorization]],
    [["authorization", "Bearer WRONG"]],
    [
      ["authorization", source.Authorization],
      ["x-synthetic", "exact value"],
    ],
    [
      ["authorization", source.Authorization],
      ["x-synthetic", "Exact Value"],
      ["X-SYNTHETIC", "Exact Value"],
    ],
  ])
    assert.throws(() => assertGoalSdkAuthHeadersMatch(source, wire), /AUTH_/);
  assert.throws(
    () => assertGoalSdkAuthHeadersMatch({ X: "one", x: "one" }, [["x", "one"]]),
    /AMBIGUOUS/,
  );
  assert.throws(
    () => assertGoalSdkAuthHeadersMatch({ X: undefined }, []),
    /GOAL_SDK_HOST_/,
  );
  assert.throws(
    () => assertGoalSdkAuthHeadersMatch({ X: "line\r\nbreak" }, []),
    /AUTH_/,
  );
});
test("pure synthetic auth-header comparator rejects getters/proxies/iterators/coercion without effects", () => {
  let effects = 0;
  const getter = Object.defineProperty({}, "X", {
    enumerable: true,
    get() {
      effects++;
      return "value";
    },
  });
  const proxy = new Proxy(
    {},
    {
      ownKeys() {
        effects++;
      },
      getPrototypeOf() {
        effects++;
      },
    },
  );
  const iterator = [["x", "value"]];
  iterator[Symbol.iterator] = function* () {
    effects++;
    yield ["x", "value"];
  };
  const arrayGetter = [];
  Object.defineProperty(arrayGetter, "0", {
    enumerable: true,
    get() {
      effects++;
      return ["x", "value"];
    },
  });
  for (const source of [
    getter,
    proxy,
    {
      X: {
        toString() {
          effects++;
          return "value";
        },
      },
    },
  ])
    assert.throws(() => assertGoalSdkAuthHeadersMatch(source, []));
  for (const wire of [iterator, arrayGetter, proxy])
    assert.throws(() => assertGoalSdkAuthHeadersMatch({ x: "value" }, wire));
  assert.equal(effects, 0);
});
