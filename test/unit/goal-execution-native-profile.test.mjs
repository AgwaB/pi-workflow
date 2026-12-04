// AUTHORED, NOT RUN by this worker. NEGATIVE original-lifetime + SOURCE only.
// No genuine Root/issued observation/H1/capture/grant/credential is manufactured.
// These checks do not qualify positive runtime, SDK science, headroom or effects.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { prepareWorkflowGoalNativeSdkProfileV3 } from "../../.tmp/unit/goal-execution-native-profile.js";

const poison = (effect) =>
  new Proxy(
    {},
    {
      get: effect,
      ownKeys: effect,
      getPrototypeOf: effect,
      getOwnPropertyDescriptor: effect,
      has: effect,
    },
  );
const callerData = () => ({
  baseProfileHash: "1".repeat(64),
  scheduleHash: "2".repeat(64),
  maximumRequests: 1,
  limits: {}, // Deliberately incomplete DATA, never a default SDK profile.
});

test("lifetime FIRST: invalid originals reject without observation/options getter, proxy or coercion effects", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const hostile = poison(effect);
  const getter = Object.defineProperty({}, "rootRunId", { get: effect });
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const getterOptions = Object.defineProperty({}, "baseProfileHash", {
    enumerable: true,
    get: effect,
  });
  const getterObservation = Object.defineProperty({}, "models", {
    get: effect,
  });
  for (const lifetime of [
    undefined,
    null,
    false,
    0,
    1n,
    "not-original",
    Symbol("not-original"),
    {},
    Object.freeze({}),
    getter,
    hostile,
    revoked.proxy,
  ]) {
    for (const [observation, data] of [
      [hostile, hostile],
      [getterObservation, getterOptions],
      [revoked.proxy, revoked.proxy],
      [
        { toJSON: effect, toString: effect },
        { toJSON: effect, toString: effect },
      ],
      [null, null],
      [undefined, undefined],
    ]) {
      await assert.rejects(
        prepareWorkflowGoalNativeSdkProfileV3(lifetime, observation, data),
        /original host lifetime/,
      );
    }
  }
  assert.equal(effects, 0);
});

test("forged/copied observation DATA and apparent commitments cannot bypass the original lifetime gate", async () => {
  const forged = {
    schema: "goal-native-sdk-observation-v2",
    rootRunId: "not-original",
    candidateHash: "3".repeat(64),
    sdkRoot: "/unopened-not-original-sdk",
    bootstrapDigest: "4".repeat(64),
    models: [],
  };
  for (const observation of [
    {},
    forged,
    { ...forged },
    Object.freeze({ ...forged }),
    JSON.parse('{"schema":"goal-native-sdk-observation-v2","models":[]}'),
  ]) {
    await assert.rejects(
      prepareWorkflowGoalNativeSdkProfileV3({}, observation, callerData()),
      /original host lifetime/,
    );
  }
  // NOT genuine-life foreign-membership coverage. The private issuer/same-life
  // lookup and retained-original continuity are inspected in SOURCE below.
});

test("forged/malformed options cannot bypass lifetime FIRST (own-descriptor validation is SOURCE-only)", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const bag = callerData(),
    hostile = poison(effect);
  const cases = [
    undefined,
    null,
    [],
    () => effect(),
    hostile,
    Object.create(bag),
    { ...bag, limits: hostile },
    { ...bag, maximumRequests: { valueOf: effect, toString: effect } },
    { ...bag, baseProfileHash: { toString: effect } },
    { ...bag, [Symbol("extra")]: effect },
  ];
  for (const key of Object.keys(bag)) {
    cases.push(
      Object.defineProperty({ ...bag }, key, { enumerable: true, get: effect }),
    );
    cases.push(
      Object.defineProperty({ ...bag }, key, {
        enumerable: false,
        value: bag[key],
      }),
    );
    const missing = { ...bag };
    delete missing[key];
    cases.push(missing);
  }
  for (const key of [
    "sdkRoot",
    "bootstrapDigest",
    "models",
    "sourceVariants",
    "registry",
    "adapter",
    "credential",
    "callback",
    "budget",
    "remainingRequests",
    "profileHash",
  ])
    cases.push({ ...bag, [key]: hostile });
  // Changed prototypes must not launder native internal slots into DATA. No
  // entry is traversed here; these remain invalid-lifetime negatives, not a
  // claim that the genuine-life descriptor boundary was exercised at runtime.
  for (const native of [
    new Map([["unchecked", hostile]]),
    new Set([hostile]),
    new WeakMap(),
    new WeakSet(),
    new Date(0),
    /not-data/,
    new Number(1),
    new Uint8Array(0),
    Promise.resolve(null),
    new Error("not-data"),
  ]) {
    Object.setPrototypeOf(native, Object.prototype);
    cases.push(Object.assign(native, bag));
  }
  for (const data of cases) {
    await assert.rejects(
      prepareWorkflowGoalNativeSdkProfileV3({}, hostile, data),
      /original host lifetime/,
    );
  }
  assert.equal(effects, 0);
});

const root = new URL("../../", import.meta.url);
const [source, observation, snapshot, host, runtime] = await Promise.all(
  [
    "goal-execution-native-profile",
    "goal-execution-sdk-observation",
    "goal-execution-sdk-profile-v3",
    "goal-execution-sdk-host",
    "goal-workflow-runtime",
  ].map((name) => readFile(new URL(`src/${name}.ts`, root), "utf8")),
);
function between(text, start, end) {
  const a = text.indexOf(start),
    b = text.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `SOURCE boundaries: ${start} / ${end}`);
  return text.slice(a, b);
}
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
const optionsShape = between(
  source,
  "export interface WorkflowGoalNativeSdkProfileV3Options {",
  "\nfunction invalid():",
);
const ordinary = between(
  source,
  "function ordinaryRecord(",
  "\nfunction profileOptions(",
);
const options = between(
  source,
  "function profileOptions(",
  "/** Requires the SAME private",
);
const body = source.slice(
  source.indexOf(
    "export async function prepareWorkflowGoalNativeSdkProfileV3(",
  ),
);
const checkModel = between(body, "  const checkModel =", "  const bindings =");
const bindings = between(
  body,
  "  const bindings =",
  "  // The existing bounded validator",
);
const full = between(
  body,
  "  const full = snapshotGoalNativeSdkProfileV3({",
  "  const recheck =",
);
const recheck = between(
  body,
  "  const recheck =",
  "  recheck();\n  // Constructor-only",
);

test("SOURCE exact four-field readonly caller shape; no alternate exported DATA-to-issuer or permission result", () => {
  assert.deepEqual(
    [...optionsShape.matchAll(/^  readonly (\w+):/gm)].map((m) => m[1]),
    ["baseProfileHash", "scheduleHash", "maximumRequests", "limits"],
  );
  assert.match(optionsShape, /readonly limits: Readonly<GoalSdkLimits>/);
  assert.deepEqual(
    [...source.matchAll(/^export (?:async function|interface) (\w+)/gm)].map(
      (m) => m[1],
    ),
    [
      "WorkflowGoalNativeSdkProfileV3Options",
      "prepareWorkflowGoalNativeSdkProfileV3",
    ],
  );
  assert.match(
    body,
    /\): Promise<ReturnType<typeof snapshotGoalNativeSdkProfileV3>> \{/,
  );
  assert.match(body, /\n  return full;\n\}\s*$/);
  assert.doesNotMatch(
    source,
    /new WeakMap|new WeakSet|unique symbol|Symbol\(|export class|observations\.set|models\.set/,
  );
});

test("SOURCE descriptor boundary rejects proxies/native masquerading before reflection; limits leaves use only the existing snapshot", () => {
  inOrder(ordinary, [
    'typeof value !== "object"',
    "types.isProxy(value)",
    "types.isMap(value)",
    "types.isSet(value)",
    "Object.getPrototypeOf(value)",
    "prototype !== Object.prototype && prototype !== null",
  ]);
  for (const guard of [
    "isWeakMap",
    "isWeakSet",
    "isDate",
    "isRegExp",
    "isBoxedPrimitive",
    "isAnyArrayBuffer",
    "isArrayBufferView",
    "isPromise",
    "isNativeError",
    "isArgumentsObject",
    "isModuleNamespaceObject",
    "isKeyObject",
    "isCryptoKey",
    "isMapIterator",
    "isSetIterator",
    "isGeneratorObject",
  ])
    assert.ok(ordinary.includes(`types.${guard}(value)`), guard);
  assert.match(ordinary, /Array\.isArray\(value\)/);
  inOrder(options, [
    "ordinaryRecord(value);",
    '["baseProfileHash", "scheduleHash", "maximumRequests", "limits"]',
    "Object.getOwnPropertyDescriptors(value)",
    "Reflect.ownKeys(descriptors).length !== fields.length",
    "!Object.hasOwn(descriptors, key)",
    "!descriptors[key].enumerable",
    '!("value" in descriptors[key])',
    "ordinaryRecord(descriptors.limits.value);",
    "return descriptors;",
  ]);
  assert.doesNotMatch(
    source,
    /validateGoalSdkLimits\(|sdkFields\(|descriptors\.limits\.value\.|data\.(?:limits|maximumRequests|baseProfileHash|scheduleHash)|Number\(|String\(|parseInt\(|parseFloat\(/,
  );
});

test("SOURCE lifetime FIRST, original off-lease currentness THEN describe the SAME observation before caller options or H1 use", () => {
  assert.match(body, /\{\s*assertWorkflowGoalHostLifetimeCurrent\(lifetime\);/);
  inOrder(body, [
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "await assertWorkflowGoalNativeSdkObservationCurrent(lifetime, observation);",
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "const observed = describeWorkflowGoalNativeSdkObservation(lifetime, observation);",
    "const descriptors = profileOptions(data);",
    "const retained: GoalSdkHostModel[] = [];",
    "const bindings = observed.models.map((row, index) => {",
    "const model = workflowGoalNativeSdkObservationModel(lifetime, observation, row.input.id);",
    "const metadata = checkModel(index, model);",
    "retained.push(model);",
    "const full = snapshotGoalNativeSdkProfileV3({",
    "  recheck();\n  // Constructor-only",
    "await assertWorkflowGoalNativeSdkObservationCurrent(lifetime, observation);",
    "  recheck(); // After the awaited restriction",
    "return full;",
  ]);
  assert.equal((body.match(/await /g) ?? []).length, 2);
  assert.equal(
    (
      body.match(
        /await assertWorkflowGoalNativeSdkObservationCurrent\(lifetime, observation\);/g,
      ) ?? []
    ).length,
    2,
  );
  assert.doesNotMatch(body, /\b(?:observation|lifetime)\s*=/);
  assert.equal((body.match(/\bobserved\s*=(?!=)/g) ?? []).length, 1);
});

test("SOURCE original H1 is directly described and compared with original model/options/authSource and PLAN order before use", () => {
  assert.match(
    body,
    /observed\.models\.length !== observed\.nativePlan\.modelInputs\.length/,
  );
  inOrder(checkModel, [
    "const row = observed.models[index], input = observed.nativePlan.modelInputs[index];",
    "const metadata = describeWorkflowGoalSdkModel(model);",
    "row.input !== input",
    "metadata !== row.metadata",
    "metadata.model !== row.metadata.model",
    "metadata.options !== row.metadata.options",
    "metadata.authSource !== row.metadata.authSource",
    "metadata.authSourceHash !== row.metadata.authSourceHash",
    "metadata.metadataHash !== row.metadata.metadataHash",
    "metadata.bindingId !== input.id",
    "metadata.sdkRoot !== observed.sdkRoot",
    "metadata.credentialEffects !== GOAL_SDK_CREDENTIAL_EFFECTS",
    "metadata.model.provider !== input.provider",
    "metadata.model.id !== input.model",
    "!Object.is(metadata.options.maxTokens, input.maxTokens)",
    "metadata.options.reasoning === undefined",
    'input.effort !== "off"',
    "metadata.options.reasoning !== input.effort",
    'Object.hasOwn(metadata.options, "temperature") !== Object.hasOwn(input, "temperature")',
    "!Object.is(metadata.options.temperature, input.temperature)",
    'row.actualCredentialKind !== "unresolved-not-observed"',
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "return metadata;",
  ]);
  assert.match(
    bindings,
    /model: metadata\.model,\s*options: metadata\.options,\s*authSourceHash: metadata\.authSourceHash/,
  );
  assert.doesNotMatch(
    source,
    /captureWorkflowGoalSdkModel|prepareWorkflowGoalNativeModels|inspectGoalSdkHostMetadata|as unknown|as GoalSdkHostModel/,
  );
});

test("SOURCE ALL original regime IDs/sourceEnforceInstall alternatives enter the nine-field complete H3, never selection/V2", () => {
  assert.match(
    bindings,
    /sourceVariants: row\.regimes\.map\(\(regime\) => \(\{\s*id: regime\.syntheticCredentialRegime,\s*source: regime\.sourceEnforceInstall,/,
  );
  assert.deepEqual(
    [...full.matchAll(/^    (\w+)(?::|,)/gm)].map((m) => m[1]),
    [
      "schema",
      "sourceSelector",
      "baseProfileHash",
      "scheduleHash",
      "bootstrapDigest",
      "sdkRoot",
      "maximumRequests",
      "limits",
      "bindings",
    ],
  );
  for (const fragment of [
    'schema: "goal-native-sdk-profile-v3"',
    'sourceSelector: "pi-ai-1.5.2-adapter-predicates-v1"',
    "baseProfileHash: descriptors.baseProfileHash.value",
    "scheduleHash: descriptors.scheduleHash.value",
    "bootstrapDigest: observed.bootstrapDigest",
    "sdkRoot: observed.sdkRoot",
    "maximumRequests: descriptors.maximumRequests.value",
    "limits: descriptors.limits.value",
  ])
    assert.ok(full.includes(fragment), fragment);
  assert.equal(
    (source.match(/snapshotGoalNativeSdkProfileV3\(/g) ?? []).length,
    1,
  );
  assert.doesNotMatch(
    body,
    /\.filter\(|\.sort\(|\.reverse\(|\.find\(|\.slice\(|regimes\[0\]|sourceVariants\[0\]|sdkIdentityHash|requestShapeHash|sourceProof:|catalog:/,
  );
  assert.doesNotMatch(
    source,
    /snapshotGoalNativeSdkProfile\(|goalNativeSdkProfileHash\(|goalNativeSdkProfileV3Hash\(|goalWorkflowHash\(|createHash\(/,
  );
});

test("SOURCE retained references are rechecked after the awaited restriction and immediately before final DATA return", () => {
  inOrder(recheck, [
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "describeWorkflowGoalNativeSdkObservation(lifetime, observation) !== observed",
    "for (const [index, model] of retained.entries())",
    "const row = observed.models[index];",
    "workflowGoalNativeSdkObservationModel(lifetime, observation, row.input.id) !== model",
    "checkModel(index, model);",
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "describeWorkflowGoalNativeSdkObservation(lifetime, observation) !== observed",
  ]);
  assert.match(
    body,
    /await assertWorkflowGoalNativeSdkObservationCurrent\(lifetime, observation\);\s*recheck\(\);[^\n]*\n  return full;/,
  );
  assert.doesNotMatch(
    recheck,
    /await |retained\.push|retained\[.*\]\s*=|captureWorkflow|\bnew\s+[A-Z]|\bprepare\w*\(/,
  );
});

test("SOURCE borrowed original observation APIs prove private issuance/same-life custody, never reconstruct H1 from DATA", () => {
  const current = between(
    observation,
    "export async function assertWorkflowGoalNativeSdkObservationCurrent(",
    "/** Readonly historical DATA observer",
  );
  const describe = between(
    observation,
    "export function describeWorkflowGoalNativeSdkObservation(",
    "/** HOST ONLY retained metadata-custody reference",
  );
  const accessor = observation.slice(
    observation.indexOf(
      "export function workflowGoalNativeSdkObservationModel(",
    ),
  );
  const originalModel = between(
    observation,
    "  originalModel(bindingId:",
    "  checkOriginalModels():",
  );
  for (const view of [current, describe, accessor])
    inOrder(view, [
      "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
      "const state = observations.get(handle);",
      "state.attempt.lifetime !== lifetime",
      'fail("ORIGINAL_OBSERVATION_REQUIRED")',
    ]);
  inOrder(current, [
    "await state.attempt.assertCurrent();",
    "state.attempt.checkOriginalModels();",
  ]);
  inOrder(accessor, [
    "state.attempt.check();",
    'typeof bindingId !== "string"',
    "return state.attempt.originalModel(bindingId);",
  ]);
  inOrder(originalModel, [
    "this.original.prepared.models.find((row) => row.input.id === bindingId)",
    "describeWorkflowGoalSdkModel(row.handle)",
    "JSON.stringify(current) !== JSON.stringify(row.metadata)",
    "return row.handle;",
  ]);
  const hostDescribe = between(
    host,
    "export function describeWorkflowGoalSdkModel(",
    "\nfunction headerMap(",
  );
  inOrder(hostDescribe, [
    "const state = models.get(handle);",
    "current(state);",
    "return state.description;",
  ]);
  assert.doesNotMatch(
    accessor + originalModel + hostDescribe,
    /captureWorkflowGoalSdkModel\(|prepareWorkflowGoalNativeModels\(/,
  );
});

test("SOURCE existing snapshot owns/freezes the full bounded V3 and hashes every original alternative", () => {
  assert.match(
    snapshot,
    /const limits = validateGoalSdkLimits\(data\.limits\)/,
  );
  assert.match(snapshot, /const checked = validateGoalSdkRequest\(template\);/);
  assert.match(snapshot, /ownCheckedRequestData\(template, checked\)/);
  assert.match(
    snapshot,
    /if \(variant\.id !== expected\[index\]\.id\) invalid\(\)/,
  );
  assert.match(snapshot, /preflightSource\(variant\.source\)/);
  assert.match(snapshot, /snapshotGoalSdkSourceInstall\(variant\.source\)/);
  assert.match(
    snapshot,
    /const profile: Readonly<GoalNativeSdkProfileV3> = Object\.freeze\(/,
  );
  assert.match(
    snapshot,
    /sourceVariants: binding\.sourceVariants\.map\(\(variant\) => \(\{/,
  );
  assert.match(snapshot, /sourceCatalog: variant\.source\.catalog\.digest/);
  assert.match(snapshot, /sourceProof: variant\.source\.proof\.digest/);
  assert.match(snapshot, /return Object\.freeze\(\{ profile, profileHash \}\)/);
});

test("SOURCE no defaults, budgets, authority issuance, SDK/auth/backend execution, cleanup joins or activation", () => {
  assert.match(
    source,
    /future\s*\* fixed factory must separately derive and authenticate all those obligations/,
  );
  assert.match(
    source,
    /DATA, NOT proof of full schedule, whole-Goal headroom, remaining budget, Core/,
  );
  assert.match(source, /actualCredentialKind stays unresolved-not-observed/);
  assert.match(source, /Original Goal4 remains OPEN/);
  assert.match(
    source,
    /OFF-LEASE, outside authenticated handlers, schedulers and physical guards/,
  );
  assert.doesNotMatch(
    source,
    /DEFAULT|\?\?|\.budget\b|\.remaining\b|remainingRequests\b|Math\.|maximumRequests:\s*\d|wallMs:\s*\d|maxTokens:\s*\d/,
  );
  assert.doesNotMatch(
    source,
    /structuredClone\(|JSON\.|Object\.values\(|Object\.entries\(|Object\.freeze\(/,
  );
  assert.doesNotMatch(
    source,
    /bindWorkflowGoalHostLifetimeFence|revokeWorkflowGoalHostLifetime|Promise\.(?:all|allSettled|race)|\.drain\(|\.close\(/,
  );
  assert.doesNotMatch(
    source,
    /resolveWorkflowGoalSdkCredential|classifyGoalSdkCredentialRegime|FileAuthStorage|AuthStorage|process\.env|fetch\(|import\(|new Worker|createGoalSdkRealm|createGoalRequestBudget|Grant\(|captureGoalExecutionInputs|openWorkflowGoalNativeDriver/,
  );
  assert.deepEqual(
    [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]),
    [
      "node:util",
      "./goal-execution-sdk-host.js",
      "./goal-execution-sdk-observation.js",
      "./goal-execution-sdk-profile-v3.js",
      "./goal-execution-sdk-realm.js",
      "./goal-workflow-runtime.js",
    ],
  );
  for (const message of [
    "Goal execution host integration is not available; no execution consent or run can be issued",
    "Goal execution host integration is not available; no execution admission can be issued",
  ])
    assert.ok(runtime.includes(message), message);
});
