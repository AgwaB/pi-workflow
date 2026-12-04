// AUTHORED ONLY: parent runs these pure DTO/source checks. No original grants,
// credentials, SDK worker/backend, Root reservation or physical request is made.
// Numeric equality is a denial-only restriction, NOT scientific qualification.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { zstdCompressSync } from "node:zlib";
import ts from "typescript";
import { assertGoalSdkDeclaredNumericWireOptions as restrict } from "../../.tmp/unit/goal-execution-sdk-strict-wire.js";
import { GOAL_SDK_DEFAULT_LIMITS } from "../../.tmp/unit/goal-execution-sdk-realm.js";

const REFUSED = "GOAL_SDK_DECLARED_NUMERIC_WIRE_REFUSED";
const HEADER_SECRET = "SYNTHETIC_NUMERIC_HEADER_SECRET";
const QUERY_SECRET = "SYNTHETIC_NUMERIC_QUERY_SECRET";
const BODY_SECRET = "SYNTHETIC_NUMERIC_BODY_SECRET";
const APIS = [
  {
    api: "anthropic-messages",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    path: "/v1/messages",
    cap: "max_tokens",
  },
  {
    api: "openai-responses",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    path: "/v1/responses",
    cap: "max_output_tokens",
  },
  {
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    path: "/backend-api/codex/responses",
    cap: "max_output_tokens",
  },
  {
    api: "google-generative-ai",
    provider: "google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    path: "/v1beta/models/numeric-data-only:streamGenerateContent",
    cap: "maxOutputTokens",
  },
];
const limits = (extra = {}) => ({ ...GOAL_SDK_DEFAULT_LIMITS, ...extra });
function request(api, options = {}) {
  return {
    model: {
      id: "numeric-data-only",
      name: "SYNTHETIC NUMERIC DTO",
      api: api.api,
      provider: api.provider,
      baseUrl: api.baseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0.125, output: 1.25, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32768,
      maxTokens: 4096,
    },
    context: { messages: [] },
    options: {
      maxTokens: 256,
      transport: "sse",
      maxRetries: 0,
      disableContinuation: true,
      cacheRetention: "none",
      ...options,
    },
  };
}
function body(api, cap = 256, extra = {}) {
  const numeric = { [api.cap]: cap, ...extra };
  return api.provider === "google" ? { generationConfig: numeric } : numeric;
}
function numericJson(api, cap, temperature) {
  const numeric = `{"${api.cap}":${cap}${temperature === undefined ? "" : `,"temperature":${temperature}`}}`;
  return api.provider === "google"
    ? `{"generationConfig":${numeric}}`
    : numeric;
}
function wire(api, value, extra = {}) {
  const bytes =
    Buffer.isBuffer(value) || value instanceof Uint8Array
      ? value
      : Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
  return {
    url:
      new URL(api.baseUrl).origin +
      api.path +
      (api.provider === "google" ? `?alt=sse&key=${QUERY_SECRET}` : ""),
    method: "POST",
    headers: [
      ["authorization", `Bearer ${HEADER_SECRET}`],
      ["content-type", "application/json"],
    ],
    bodyBase64: Buffer.from(bytes).toString("base64"),
    redirect: "error",
    ...extra,
  };
}
function refused(action) {
  assert.throws(action, (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, REFUSED);
    assert.equal(Object.hasOwn(error, "cause"), false);
    const diagnostic = `${error.name}\n${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    for (const secret of [
      HEADER_SECRET,
      QUERY_SECRET,
      BODY_SECRET,
      "https://api.openai.com",
      "https://chatgpt.com",
      "https://generativelanguage.googleapis.com",
    ])
      assert.equal(diagnostic.includes(secret), false);
    return true;
  });
}
function check(api, options, value, selectedLimits = limits()) {
  return restrict(request(api, options), wire(api, value), selectedLimits);
}

for (const api of APIS) {
  test(`${api.api}: exact cap and fractional explicit temperature are unchanged, returning no DATA`, () => {
    for (const temperature of [0, 0.1, 0.25, 1.125, 2])
      assert.equal(
        check(api, { temperature }, body(api, 256, { temperature })),
        undefined,
      );
    assert.equal(check(api, {}, body(api)), undefined);
    // Different legal numeric spelling/whitespace is not a numeric mismatch.
    assert.equal(
      check(
        api,
        { temperature: 0.25 },
        ` \n ${numericJson(api, "2.56e2", "2.5e-1")} \t`,
      ),
      undefined,
    );
    assert.equal(check(api, {}, numericJson(api, "256.000")), undefined);
    assert.equal(check(api, { maxTokens: 16 }, body(api, 16)), undefined);
    assert.equal(check(api, { maxTokens: 4096 }, body(api, 4096)), undefined);
  });
  test(`${api.api}: missing, changed, unsafe, fractional or nonprimitive cap always refuses`, () => {
    for (const cap of [
      null,
      false,
      true,
      "256",
      [],
      {},
      0,
      -0,
      -1,
      15,
      255,
      257,
      256.5,
      4096,
      2 ** 53,
    ])
      refused(() => check(api, {}, body(api, cap)));
    const omitted = body(api);
    delete (api.provider === "google" ? omitted.generationConfig : omitted)[
      api.cap
    ];
    refused(() => check(api, {}, omitted));
    refused(() => check(api, {}, numericJson(api, "1e400")));
    // A native ceiling or context-fitting decrease is not the declared cap.
    refused(() => check(api, { maxTokens: 1024 }, body(api, 256)));
    refused(() =>
      check(
        api,
        {},
        api.provider === "google"
          ? { generationConfig: { max_tokens: 256 } }
          : { maxTokens: 256 },
      ),
    );
  });
  test(`${api.api}: explicit temperature must exist and match without coercion or rounding`, () => {
    refused(() => check(api, { temperature: 0.25 }, body(api)));
    for (const temperature of [
      null,
      false,
      "0.25",
      [],
      {},
      0,
      -0,
      0.25000000000000006,
      0.5,
    ])
      refused(() =>
        check(api, { temperature: 0.25 }, body(api, 256, { temperature })),
      );
    refused(() =>
      check(
        api,
        { temperature: 0.1 },
        body(api, 256, { temperature: 0.10000000000000002 }),
      ),
    );
    refused(() =>
      check(api, { temperature: 0.25 }, numericJson(api, "256", "1e400")),
    );
    refused(() =>
      check(api, { temperature: 0 }, numericJson(api, "256", "-0")),
    );
    refused(() =>
      check(api, { temperature: -0 }, numericJson(api, "256", "0")),
    );
    // The pure assertion retains the original descriptor's -0, not its JSON clone.
    assert.equal(
      check(api, { temperature: -0 }, numericJson(api, "256", "-0")),
      undefined,
    );
  });
  test(`${api.api}: absent declared temperature invents no effective default or extra permission`, () => {
    assert.equal(check(api, {}, body(api)), undefined);
    assert.equal(
      check(api, {}, body(api, 256, { temperature: 1.75 })),
      undefined,
    );
    // Other controls are not interpreted as effort equivalence by this helper.
    assert.equal(
      check(
        api,
        {},
        { ...body(api), unrelated_control: { state: "unqualified" } },
      ),
      undefined,
    );
  });
  test(`${api.api}: nonobject/unknown body and malformed declared options refuse`, () => {
    for (const value of [
      "null",
      "[]",
      "true",
      "256",
      '"body-not-an-object"',
      "{}",
    ])
      refused(() => check(api, {}, value));
    for (const options of [
      { maxTokens: undefined },
      { maxTokens: null },
      { maxTokens: "256" },
      { maxTokens: 256.5 },
      { maxTokens: 4097 },
      { maxTokens: -0 },
      { temperature: undefined },
      { temperature: NaN },
      { temperature: Infinity },
      { temperature: -0.1 },
      { temperature: 2.01 },
      { temperature: "0.25" },
      { reasoning: "unknown-effort" },
      { reasoning: "xhigh" },
    ])
      refused(() => check(api, options, body(api)));
    const missing = request(api);
    delete missing.options.maxTokens;
    refused(() => restrict(missing, wire(api, body(api)), limits()));
    const unsupported = request(api, { reasoning: "xhigh" });
    unsupported.model.reasoning = true;
    refused(() => restrict(unsupported, wire(api, body(api)), limits()));
  });
  test(`${api.api}: identity and bounded zstd inspect the exact serialized numeric DATA`, () => {
    const selectedRequest = request(api, { temperature: 0.25 });
    const text = JSON.stringify({
      ...body(api, 256, { temperature: 0.25 }),
      prompt: BODY_SECRET.repeat(1000),
    });
    const plain = Buffer.from(text),
      compressed = zstdCompressSync(plain);
    assert.ok(compressed.length < plain.length - 1);
    const compressedWire = wire(api, compressed, {
      headers: [["content-encoding", "zstd"]],
    });
    assert.equal(
      restrict(
        selectedRequest,
        compressedWire,
        limits({ requestBytes: plain.length }),
      ),
      undefined,
    );
    refused(() =>
      restrict(
        selectedRequest,
        compressedWire,
        limits({ requestBytes: plain.length - 1 }),
      ),
    );
    refused(() =>
      restrict(
        selectedRequest,
        compressedWire,
        limits({ requestBytes: compressed.length - 1 }),
      ),
    );
    const identityWire = wire(api, plain, {
      headers: [["content-encoding", "identity"]],
    });
    assert.equal(
      restrict(
        selectedRequest,
        identityWire,
        limits({ requestBytes: plain.length }),
      ),
      undefined,
    );
    refused(() =>
      restrict(
        selectedRequest,
        identityWire,
        limits({ requestBytes: plain.length - 1 }),
      ),
    );
    const changed = zstdCompressSync(
      Buffer.from(numericJson(api, "255", "0.25")),
    );
    refused(() =>
      restrict(
        selectedRequest,
        wire(api, changed, { headers: [["content-encoding", "zstd"]] }),
        limits(),
      ),
    );
    refused(() =>
      restrict(
        selectedRequest,
        wire(api, Buffer.from(BODY_SECRET), {
          headers: [["content-encoding", "zstd"]],
        }),
        limits(),
      ),
    );
  });
}

test("Codex cap omission and OpenAI Sign-in-like cap/explicit-temperature omissions stay refused", () => {
  const codex = APIS[2],
    openai = APIS[1];
  refused(() =>
    check(
      codex,
      { temperature: 0.25 },
      { temperature: 0.25, reasoning: { effort: "low" } },
    ),
  );
  refused(() => check(openai, { temperature: 0.25 }, { input: BODY_SECRET }));
  refused(() => check(openai, {}, { input: BODY_SECRET }));
  refused(() =>
    check(openai, { temperature: 0.25 }, { max_output_tokens: 256 }),
  );
  // No external source records, eligibility cells or refusal table are modified.
});
test("Google numeric container must be one unambiguous own object", () => {
  const api = APIS[3];
  for (const generationConfig of [
    null,
    [],
    256,
    "config",
    true,
    [{ maxOutputTokens: 256 }],
    { max_output_tokens: 256 },
  ])
    refused(() => check(api, {}, { generationConfig, maxOutputTokens: 256 }));
  refused(() =>
    check(
      api,
      { temperature: 0.25 },
      { generationConfig: { maxOutputTokens: 256 }, temperature: 0.25 },
    ),
  );
});
test("duplicate numeric, container and unrelated JSON keys, including escaped aliases, refuse", () => {
  const api = APIS[1];
  for (const text of [
    '{"max_output_tokens":256,"max_output_tokens":256}',
    '{"max_output_tokens":255,"max_output_tokens":256}',
    '{"max_output_tokens":256,"max_output_\\u0074okens":256}',
    '{"max_output_tokens":256,"temperature":0.5,"temperature":0.25}',
    '{"max_output_tokens":256,"temperature":0.25,"temperat\\u0075re":0.25}',
    '{"max_output_tokens":256,"unrelated":{"field":1,"field":2}}',
    '{"max_output_tokens":256,"unrelated":[{"field":1,"\\u0066ield":1}]}',
  ])
    refused(() => check(api, {}, text));
  refused(() =>
    check(
      APIS[3],
      {},
      '{"generationConfig":{"maxOutputTokens":255},"generationConfig":{"maxOutputTokens":256}}',
    ),
  );
  refused(() =>
    check(
      APIS[3],
      {},
      '{"generationConfig":{"maxOutputTokens":256,"maxOutputTokens":256}}',
    ),
  );
  assert.equal(
    check(
      api,
      { temperature: 0.25 },
      String.raw`{"max_output_\u0074okens":256,"temperature":0.25,"text":"quoted \"same\":1, \"same\":2; { [ ] } \\"}`,
    ),
    undefined,
  );
  assert.equal(
    check(
      api,
      {},
      { max_output_tokens: 256, rows: [{ name: "one" }, { name: "two" }] },
    ),
    undefined,
  );
});
test("strict UTF8/JSON/finite DATA and complexity checks never leak parser contents", () => {
  const api = APIS[1];
  for (const bytes of [
    [0xc3, 0x28],
    [0xc0, 0xaf],
    [0xed, 0xa0, 0x80],
    [0xf0, 0x9f, 0x92],
    [0xff],
  ]) {
    const invalid = Buffer.concat([
      Buffer.from('{"max_output_tokens":256,"secret":"'),
      Buffer.from(bytes),
      Buffer.from(` ${BODY_SECRET}"}`),
    ]);
    refused(() => check(api, {}, invalid));
  }
  const canonical = Buffer.from(JSON.stringify(body(api)));
  refused(() =>
    check(api, {}, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), canonical])),
  );
  for (const text of [
    "",
    `{${BODY_SECRET}`,
    '{"max_output_tokens":256,}',
    '{"max_output_tokens":256} trailing',
    '{"max_output_tokens":256/*comment*/}',
    '{"max_output_tokens":NaN}',
    '{"max_output_tokens":Infinity}',
    '{"max_output_tokens":256,"text":"\\ud800"}',
    '{"max_output_tokens":256,"text":"\\udc00"}',
    '{"max_output_tokens":256,"__proto__":{}}',
    '{"max_output_tokens":256,"text":"raw\nnewline"}',
  ])
    refused(() => check(api, {}, text));
  refused(() =>
    check(
      api,
      {},
      `{"max_output_tokens":256,"deep":${"[".repeat(26)}0${"]".repeat(26)}}`,
    ),
  );
  refused(() => check(api, {}, { ...body(api), large: Array(4097).fill(0) }));
  const many = Array.from({ length: 4000 }, () => ({ a: 1, b: 2, c: 3, d: 4 }));
  refused(() => check(api, {}, { ...body(api), many }));
  assert.equal(
    check(api, {}, { ...body(api), text: "valid unicode 🧪 한글" }),
    undefined,
  );
});
test("unknown/composite encodings, duplicate headers and noncanonical base64 refuse", () => {
  const api = APIS[1],
    selected = request(api);
  for (const encoding of [
    "gzip",
    "br",
    "deflate",
    "ZSTD",
    " zstd",
    "zstd, identity",
    "",
    null,
  ])
    refused(() =>
      restrict(
        selected,
        wire(api, body(api), { headers: [["content-encoding", encoding]] }),
        limits(),
      ),
    );
  for (const headers of [
    [
      ["content-encoding", "identity"],
      ["content-encoding", "zstd"],
    ],
    [["Content-Encoding", "identity"]],
    [["authorization", `${HEADER_SECRET}\r\nextra`]],
  ])
    refused(() =>
      restrict(selected, wire(api, body(api), { headers }), limits()),
    );
  for (const bodyBase64 of [
    "e30",
    "e30===",
    "e31=",
    "e30=\n",
    "-___",
    "!!!!",
    256,
    null,
  ])
    refused(() =>
      restrict(selected, wire(api, body(api), { bodyBase64 }), limits()),
    );
  const target = wire(api, body(api));
  for (const url of [
    `https://${QUERY_SECRET}.invalid/${BODY_SECRET}`,
    `not-a-url-${QUERY_SECRET}`,
    `${target.url}?secret=${QUERY_SECRET}`,
  ])
    refused(() => restrict(selected, { ...target, url }, limits()));
  const unknownApi = request(api);
  unknownApi.model.api = "unknown-api";
  refused(() => restrict(unknownApi, target, limits()));
});
test("request, limits and wire descriptor graphs refuse without getters/proxy/coercion effects", () => {
  const api = APIS[1];
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error(BODY_SECRET);
  };
  const proxy = (value) =>
    new Proxy(value, {
      get: effect,
      ownKeys: effect,
      getPrototypeOf: effect,
      getOwnPropertyDescriptor: effect,
      has: effect,
    });
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  for (const hostile of [
    proxy({}),
    revoked.proxy,
    new Map(),
    new Number(1),
    new Date(),
    Object.create(proxy({})),
  ]) {
    refused(() => restrict(hostile, wire(api, body(api)), limits()));
    refused(() => restrict(request(api), hostile, limits()));
    refused(() => restrict(request(api), wire(api, body(api)), hostile));
  }
  for (const field of ["model", "context", "options"]) {
    const selected = request(api);
    Object.defineProperty(selected, field, { enumerable: true, get: effect });
    refused(() => restrict(selected, wire(api, body(api)), limits()));
  }
  for (const field of ["maxTokens", "temperature"]) {
    const selected = request(api);
    Object.defineProperty(selected.options, field, {
      enumerable: true,
      get: effect,
    });
    refused(() => restrict(selected, wire(api, body(api)), limits()));
  }
  for (const field of ["url", "headers", "bodyBase64"]) {
    const target = wire(api, body(api));
    Object.defineProperty(target, field, { enumerable: true, get: effect });
    refused(() => restrict(request(api), target, limits()));
  }
  const bounds = limits();
  Object.defineProperty(bounds, "requestBytes", {
    enumerable: true,
    get: effect,
  });
  refused(() => restrict(request(api), wire(api, body(api)), bounds));
  const pair = ["authorization", HEADER_SECRET];
  Object.defineProperty(pair, "1", { enumerable: true, get: effect });
  for (const headers of [
    [pair],
    proxy([]),
    [proxy(["content-type", "application/json"])],
    [revoked.proxy],
  ])
    refused(() =>
      restrict(request(api), wire(api, body(api), { headers }), limits()),
    );
  const selected = request(api);
  selected.options = proxy(selected.options);
  refused(() => restrict(selected, wire(api, body(api)), limits()));
  const nested = request(api);
  nested.context.messages = [proxy({})];
  refused(() => restrict(nested, wire(api, body(api)), limits()));
  const coercion = request(api);
  coercion.options.temperature = {
    valueOf: effect,
    toString: effect,
    toJSON: effect,
  };
  refused(() => restrict(coercion, wire(api, body(api)), limits()));
  const toJSON = wire(api, body(api));
  toJSON.toJSON = effect;
  refused(() => restrict(request(api), toJSON, limits()));
  assert.equal(effects, 0);
});
test("hidden/symbol/sparse/extended DTOs and invalid byte limits cannot bypass restriction", () => {
  const api = APIS[1];
  const targets = [wire(api, body(api)), wire(api, body(api))];
  Object.defineProperty(targets[0], "hidden", { value: HEADER_SECRET });
  targets[1][Symbol("secret")] = BODY_SECRET;
  for (const target of targets)
    refused(() => restrict(request(api), target, limits()));
  const sparse = new Array(1),
    extended = [["content-type", "application/json"]];
  extended.extra = "not-a-header";
  for (const headers of [sparse, extended])
    refused(() =>
      restrict(request(api), wire(api, body(api), { headers }), limits()),
    );
  for (const requestBytes of [
    undefined,
    null,
    "1000",
    0,
    -1,
    -0,
    1.5,
    NaN,
    Infinity,
    512 * 1024 + 1,
  ])
    refused(() =>
      restrict(request(api), wire(api, body(api)), limits({ requestBytes })),
    );
  const selected = request(api, { temperature: 0.25 }),
    target = wire(api, body(api, 256, { temperature: 0.25 })),
    bounds = limits();
  const before = JSON.stringify([selected, target, bounds]);
  assert.equal(restrict(selected, target, bounds), undefined);
  assert.equal(JSON.stringify([selected, target, bounds]), before);
  assert.equal(Object.isFrozen(selected), false);
  assert.equal(Object.isFrozen(target.headers), false);
  const nullOptions = request(api);
  nullOptions.options = Object.assign(Object.create(null), nullOptions.options);
  assert.equal(
    restrict(nullOptions, wire(api, body(api)), limits()),
    undefined,
  );
});

// SOURCE checks below use the TypeScript AST/scanner, not compact-line literals.
const source = await readFile(
  new URL("../../src/goal-execution-sdk-transport.ts", import.meta.url),
  "utf8",
);
const helperSource = await readFile(
  new URL("../../src/goal-execution-sdk-strict-wire.ts", import.meta.url),
  "utf8",
);
const httpsSource = await readFile(
  new URL("../../src/goal-execution-https.ts", import.meta.url),
  "utf8",
);
const oldTestSource = await readFile(
  new URL("goal-sdk-transport-v3.test.mjs", import.meta.url),
  "utf8",
);
const parseTs = (name, text) =>
  ts.createSourceFile(
    name,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
const transportAst = parseTs("transport.ts", source);
const helperAst = parseTs("strict-wire.ts", helperSource);
const httpsAst = parseTs("https.ts", httpsSource);
const oldTestAst = ts.createSourceFile(
  "baseline.mjs",
  oldTestSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
function nodes(root, predicate) {
  const result = [];
  const visit = (node) => {
    if (predicate(node)) result.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return result;
}
function only(values) {
  assert.equal(values.length, 1);
  return values[0];
}
function tokens(text) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    text,
  );
  const result = [];
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken)
    result.push(scanner.getTokenText());
  return result;
}
const spelling = (node) => tokens(node.getText()).join(" ");
const calls = (root, expression) =>
  nodes(
    root,
    (node) =>
      ts.isCallExpression(node) && spelling(node.expression) === expression,
  );
const declaration = (root, name) =>
  only(
    nodes(
      root,
      (node) =>
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === name,
    ),
  );
function statementOf(node) {
  while (node && !ts.isStatement(node)) node = node.parent;
  assert.ok(node);
  return node;
}
function baseline(name) {
  const value = declaration(oldTestAst, name).initializer;
  assert.ok(ts.isTaggedTemplateExpression(value));
  assert.equal(spelling(value.tag), "String . raw");
  assert.ok(ts.isNoSubstitutionTemplateLiteral(value.template));
  return value.template.rawText ?? value.template.text;
}
const onFetch = only(
  nodes(
    transportAst,
    (node) => ts.isMethodDeclaration(node) && node.name.getText() === "onFetch",
  ),
);
const restriction = only(
  calls(transportAst, "assertGoalSdkDeclaredNumericWireOptions"),
);
const constructor = declaration(transportAst, "createGoalSdkHttpsRequest");
const choice = constructor.initializer;

test("SOURCE AST: fixed V3 constructor denial follows original guards and precedes actual HTTPS/reserve; V2 stays original", () => {
  assert.ok(ts.isConditionalExpression(choice));
  assert.equal(spelling(choice.condition), "entry . version === 3");
  assert.equal(spelling(choice.whenFalse), "createOriginalGoalSdkHttpsRequest");
  const wrapper = choice.whenTrue;
  assert.ok(ts.isArrowFunction(wrapper));
  assert.deepEqual(wrapper.parameters.map((node) => node.name.getText()), ["input", "abort"]);
  assert.ok(constructor.parent.flags & ts.NodeFlags.Const);
  assert.equal(restriction.parent.parent, wrapper.body);
  assert.deepEqual(restriction.arguments.map(spelling), [
    "request", "input . wire", "input . limits",
  ]);
  const realHttps = only(calls(transportAst, "createOriginalGoalSdkHttpsRequest"));
  assert.equal(realHttps.parent.parent, wrapper.body);
  assert.deepEqual(realHttps.arguments.map(spelling), ["input", "abort"]);
  assert.ok(restriction.end < realHttps.getStart());
  assert.equal(wrapper.body.statements.at(-1), realHttps.parent);
  assert.equal(nodes(wrapper.body, ts.isAwaitExpression).length, 0);
  assert.deepEqual(
    nodes(wrapper.body, ts.isCallExpression).map((node) => spelling(node.expression)),
    ["Object . hasOwn", "Object . is", "assertGoalSdkDeclaredNumericWireOptions", "createOriginalGoalSdkHttpsRequest"],
  );
  // The local binding dominates SDK creation; the unchanged onFetch uses it.
  const realm = only(calls(transportAst, "createGoalSdkRealm"));
  assert.equal(statementOf(constructor).parent, statementOf(realm).parent);
  assert.ok(constructor.end < realm.getStart());
  const httpsCall = only(calls(onFetch, "createGoalSdkHttpsRequest"));
  const reserve = only(calls(onFetch, "original . reserve"));
  assert.ok(httpsCall.getStart() < reserve.getStart());
  assert.equal(calls(onFetch, "createOriginalGoalSdkHttpsRequest").length, 0);
  const imported = only(transportAst.statements.filter(ts.isImportDeclaration).filter(
    (node) => node.moduleSpecifier.text === "./goal-execution-https.js",
  ));
  const original = only(imported.importClause.namedBindings.elements.filter(
    (node) => node.name.text === "createOriginalGoalSdkHttpsRequest",
  ));
  assert.equal(original.propertyName.text, "createGoalSdkHttpsRequest");
  // Refuse earlier signed-zero normalization without repairing request DATA.
  assert.deepEqual(only(calls(wrapper.body, "Object . is")).arguments.map(spelling), [
    "binding . options . temperature", "request . options . temperature",
  ]);
  const prefix = source.slice(onFetch.body.getStart(), httpsCall.getStart());
  for (const expression of [
    "assertMayStart",
    "sdk ! . assertSourceCurrent",
    "auth . assertWireCurrent",
    "current",
  ])
    assert.ok(
      calls(
        parseTs("prefix.ts", `function guardPrefix() ${prefix}}`),
        expression,
      ).length > 0,
      expression,
    );
  assert.ok(
    tokens(prefix)
      .join(" ")
      .includes("sdk ! . bootstrapDigest !== profile . bootstrapDigest"),
  );
  assert.ok(tokens(prefix).join(" ").includes("if ( https ) throw new Error"));
});
test("SOURCE tokens: unchanged original physical/settlement handler and lifetime fences remain intact", () => {
  const disposition = statementOf(declaration(transportAst, "disposition"));
  assert.deepEqual(
    tokens(source.slice(onFetch.getStart(), disposition.getStart())),

    tokens(baseline("legacyPhysical")),
  );
  const kernel = only(
    nodes(
      transportAst,
      (node) =>
        ts.isFunctionDeclaration(node) &&
        node.name?.text === "openWorkflowGoalSdkTransportKernel",
    ),
  );
  const current = statementOf(declaration(kernel, "current"));
  const close = statementOf(declaration(kernel, "close"));
  assert.deepEqual(
    tokens(source.slice(current.getStart(), close.end)),
    tokens(baseline("legacyLifecycle")),
  );
  const v2 = only(
    nodes(
      transportAst,
      (node) =>
        ts.isFunctionDeclaration(node) &&
        node.name?.text === "openWorkflowGoalSdkTransport",
    ),
  );
  assert.deepEqual(
    tokens(source.slice(v2.getStart(), v2.body.statements[0].getStart())),
    tokens(baseline("legacySignature")),
  );
  assert.equal(calls(v2, "assertGoalSdkDeclaredNumericWireOptions").length, 0);
  assert.equal(
    spelling(
      only(calls(v2, "openWorkflowGoalSdkTransportKernel")).arguments[0],
    ),
    "{ version : 2 , input }",
  );
});
test("SOURCE AST: HTTPS owns its bounded synchronous snapshot before asynchronous Root prepare", () => {
  const fn = only(
    nodes(
      httpsAst,
      (node) =>
        ts.isFunctionDeclaration(node) &&
        node.name?.text === "createGoalSdkHttpsRequest",
    ),
  );
  const validate = only(calls(fn, "validateGoalSdkWire"));
  const ownWire = declaration(fn, "wire");
  const decode = only(calls(fn, "decodeGoalSdkBytes"));
  const prepare = only(calls(fn, "prepare"));
  assert.ok(validate.getStart() < ownWire.getStart());
  assert.ok(ownWire.end < decode.getStart());
  assert.ok(decode.end < prepare.getStart());
  assert.equal(calls(ownWire, "checked . headers . map").length, 1);
  assert.equal(
    nodes(fn.body, ts.isAwaitExpression).some(
      (node) => node.getStart() < decode.end,
    ),
    false,
  );
  assert.deepEqual(validate.arguments.map(spelling), [
    "input . wire",
    "model",
    "limits",
  ]);
  assert.deepEqual(decode.arguments.map(spelling), [
    "wire . bodyBase64",
    "limits . requestBytes",
  ]);
});
test("SOURCE AST: helper is synchronous bounded DATA refusal, not a new permission/callback/codec seam", () => {
  assert.deepEqual(
    helperAst.statements
      .filter(ts.isImportDeclaration)
      .map((node) => node.moduleSpecifier.text),
    ["node:zlib", "./goal-execution-sdk-realm.js"],
  );
  const exported = helperAst.statements.filter((node) =>
    node.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    ),
  );
  const fn = only(exported);
  assert.ok(ts.isFunctionDeclaration(fn));
  assert.equal(fn.name.text, "assertGoalSdkDeclaredNumericWireOptions");
  assert.equal(fn.type.kind, ts.SyntaxKind.VoidKeyword);
  assert.deepEqual(
    fn.parameters.map((parameter) => [
      parameter.name.getText(),
      parameter.type.kind,
    ]),
    [
      ["request", ts.SyntaxKind.UnknownKeyword],
      ["wire", ts.SyntaxKind.UnknownKeyword],
      ["limits", ts.SyntaxKind.UnknownKeyword],
    ],
  );
  assert.equal(
    nodes(
      fn,
      (node) =>
        ts.isAwaitExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isFunctionExpression(node),
    ).length,
    0,
  );
  const validateRequest = only(calls(fn, "validateGoalSdkRequest"));
  const declaredTemperature = declaration(fn, "declaredTemperature");
  const validateWire = only(calls(fn, "validateGoalSdkWire"));
  assert.ok(validateRequest.end < declaredTemperature.getStart());
  assert.equal(calls(validateWire.arguments[0], "goalSdkJson").length, 1);
  assert.equal(
    spelling(only(calls(fn, "zstdDecompressSync")).arguments[1]),
    "{ maxOutputLength : checkedLimits . requestBytes }",
  );
  const errors = nodes(
    helperAst,
    (node) => ts.isNewExpression(node) && spelling(node.expression) === "Error",
  );
  assert.equal(errors.length, 1);
  assert.equal(errors[0].arguments.length, 1);
  assert.equal(errors[0].arguments[0].text, REFUSED);
  assert.equal(
    nodes(
      fn,
      (node) =>
        ts.isReturnStatement(node) &&
        node.expression &&
        spelling(node.expression) !== "refuse ( )",
    ).length,
    0,
  );
  const identifiers = new Set(
    nodes(helperAst, ts.isIdentifier).map((node) => node.text),
  );
  for (const forbidden of [
    "fetch",
    "console",
    "process",
    "structuredClone",
    "FileAuthStorage",
    "createGoalExecutionSession",
    "openWorkflowGoalNativeRequests",
    "createGoalSdkRealm",
    "original",
    "grant",
    "scientificEligibility",
  ])
    assert.equal(identifiers.has(forbidden), false, forbidden);
  assert.equal(calls(fn, "Object . is").length, 2);
});
