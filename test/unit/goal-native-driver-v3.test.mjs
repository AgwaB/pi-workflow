// AUTHORED, NOT RUN by this worker. NEGATIVE original-authority + SOURCE only.
// No genuine Root/lifetime/capture/grant/model/observation/credential is minted.
// No positive SDK/auth/physical/cancellation/liveness or product approval claim.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  openWorkflowGoalNativeDriver,
  openWorkflowGoalNativeDriverV3,
} from "../../.tmp/unit/goal-execution-native-driver.js";
import {
  openWorkflowGoalSdkEvidenceTransport,
  openWorkflowGoalSdkEvidenceTransportV3,
} from "../../.tmp/unit/goal-execution-sdk-evidence.js";
import { workflowGoalNativeSdkObservationModel } from "../../.tmp/unit/goal-execution-sdk-observation.js";

const driverOptions = (effect) => ({
  lifetime: {},
  grant: {},
  capture: {},
  operationId: "negative-only",
  profile: {},
  observation: {},
  maximumRecordBytes: 1024,
  maximumTotalBytes: 4096,
  assertMayStartRequest: effect,
  publishCoverage: effect,
});
const evidenceOptions = (effect) => ({
  catalogRoot: "/unopened-catalog",
  maximumRecordBytes: 1024,
  maximumTotalBytes: 4096,
  transport: {
    lifetime: {},
    grant: {},
    capture: {},
    operationId: "negative-only",
    evidenceRoot: "/unopened-requests",
    socketPath: "/unopened-socket/requests.sock",
    attemptKey: "unopened",
    profile: {},
    credential: effect,
    assertMayStartRequest: effect,
    publishCoverage: effect,
  },
});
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

test("V3 invalid original lifetimes refuse before model/profile/capture/start/credential/coverage effects", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const hostile = poison(effect);
  const getter = Object.defineProperty({}, "rootRunId", {
    enumerable: true,
    get: effect,
  });
  for (const lifetime of [
    undefined,
    null,
    0,
    "negative",
    {},
    Object.freeze({}),
    getter,
    hostile,
  ]) {
    await assert.rejects(
      openWorkflowGoalNativeDriverV3({
        ...driverOptions(effect),
        lifetime,
        observation: hostile,
        profile: hostile,
        capture: hostile,
        grant: hostile,
      }),
      /original host lifetime/,
    );
    const value = evidenceOptions(effect);
    await assert.rejects(
      openWorkflowGoalSdkEvidenceTransportV3({
        ...value,
        transport: {
          ...value.transport,
          lifetime,
          profile: hostile,
          capture: hostile,
          grant: hostile,
        },
      }),
      /original host lifetime/,
    );
  }
  assert.equal(effects, 0);
});

test("retained H1 accessor refuses invalid Root before observing handle/ID proxies, getters or coercion", () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const hostile = poison(effect),
    getter = Object.defineProperty({}, "models", { get: effect });
  const data = JSON.parse(
    '{"schema":"goal-native-sdk-observation-v2","rootRunId":"not-original","models":[]}',
  );
  for (const lifetime of [undefined, null, {}, Object.freeze({}), hostile])
    for (const observation of [
      undefined,
      null,
      {},
      data,
      { ...data },
      getter,
      hostile,
    ])
      for (const bindingId of ["negative", null, hostile, { toString: effect }])
        assert.throws(
          () =>
            workflowGoalNativeSdkObservationModel(
              lifetime,
              observation,
              bindingId,
            ),
          /original host lifetime/,
        );
  assert.equal(effects, 0);
  // These are invalid-lifetime negatives, NOT genuine-life forged membership
  // tests. Private issuer/same-life/retirement wiring is inspected below only.
});

test("V3 driver requires exact own options with no getter/proxy/hidden/missing or actor-selected extras", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const bag = driverOptions(effect);
  for (const key of Object.keys(bag)) {
    await assert.rejects(
      openWorkflowGoalNativeDriverV3(
        Object.defineProperty({ ...bag }, key, {
          enumerable: true,
          get: effect,
        }),
      ),
      /exact own options/,
    );
    await assert.rejects(
      openWorkflowGoalNativeDriverV3(
        Object.defineProperty({ ...bag }, key, {
          enumerable: false,
          value: bag[key],
        }),
      ),
      /exact own options/,
    );
    const missing = { ...bag };
    delete missing[key];
    await assert.rejects(
      openWorkflowGoalNativeDriverV3(missing),
      /exact own options/,
    );
  }
  const revoked = Proxy.revocable(bag, {});
  revoked.revoke();
  for (const value of [
    poison(effect),
    revoked.proxy,
    Object.create(bag),
    [],
    null,
    ...[
      "version",
      "mode",
      "sdkRoot",
      "registry",
      "models",
      "model",
      "apiKey",
      "credential",
      "budget",
      "socketPath",
      "catalogRoot",
      "evidenceRoot",
    ].map((key) => ({ ...bag, [key]: "not-authority" })),
    { ...bag, [Symbol("extra")]: effect },
  ])
    await assert.rejects(
      openWorkflowGoalNativeDriverV3(value),
      /exact own options/,
    );
  assert.equal(effects, 0);
});

test("V3 evidence descriptor boundaries include transport and optional coverage without evaluating any accessor", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const bag = evidenceOptions(effect);
  for (const key of Object.keys(bag))
    await assert.rejects(
      openWorkflowGoalSdkEvidenceTransportV3(
        Object.defineProperty({ ...bag }, key, {
          enumerable: true,
          get: effect,
        }),
      ),
      /exact own options/,
    );
  for (const key of Object.keys(bag.transport)) {
    const transport = Object.defineProperty({ ...bag.transport }, key, {
      enumerable: true,
      get: effect,
    });
    await assert.rejects(
      openWorkflowGoalSdkEvidenceTransportV3({ ...bag, transport }),
      /exact own options/,
    );
  }
  for (const value of [
    poison(effect),
    Object.create(bag),
    { ...bag, version: 3 },
    { ...bag, transport: poison(effect) },
    { ...bag, transport: { ...bag.transport, apiKey: "not-a-credential" } },
  ])
    await assert.rejects(
      openWorkflowGoalSdkEvidenceTransportV3(value),
      /exact own options/,
    );
  assert.equal(effects, 0);
});

test("serialized/copied observation DATA cannot bypass original authority in V3 driver", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const data = {
    schema: "goal-native-sdk-observation-v2",
    rootRunId: "not-original",
    models: [],
    candidateHash: "1".repeat(64),
    bootstrapDigest: "2".repeat(64),
  };
  for (const observation of [
    data,
    { ...data },
    JSON.parse(JSON.stringify(data)),
    poison(effect),
  ])
    await assert.rejects(
      openWorkflowGoalNativeDriverV3({ ...driverOptions(effect), observation }),
      /original host lifetime/,
    );
  assert.equal(effects, 0);
});

test("legacy V2 still refuses invalid original authority; V3 observation is not a legacy option", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const { observation: _observation, ...legacy } = driverOptions(effect);
  await assert.rejects(
    openWorkflowGoalNativeDriver(legacy),
    /original host lifetime/,
  );
  await assert.rejects(
    openWorkflowGoalNativeDriver(driverOptions(effect)),
    /exact own options/,
  );
  await assert.rejects(
    openWorkflowGoalSdkEvidenceTransport(evidenceOptions(effect)),
    /original host lifetime/,
  );
  assert.equal(effects, 0);
});

const root = new URL("../../", import.meta.url);
const [
  driver,
  observation,
  evidence,
  transport,
  host,
  runtime,
  paging,
  catalog,
] = await Promise.all(
  [
    "goal-execution-native-driver",
    "goal-execution-sdk-observation",
    "goal-execution-sdk-evidence",
    "goal-execution-sdk-transport",
    "goal-execution-sdk-host",
    "goal-workflow-runtime",
    "goal-native-evidence-page",
    "goal-native-evidence-catalog",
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
const v2 = between(
  driver,
  "export async function openWorkflowGoalNativeDriver(",
  "/** Explicit INACTIVE V3 composition",
);
const v3 = driver.slice(
  driver.indexOf("export async function openWorkflowGoalNativeDriverV3("),
);
const accessor = observation.slice(
  observation.indexOf("export function workflowGoalNativeSdkObservationModel("),
);
const model = between(
  observation,
  "  originalModel(bindingId:",
  "  checkOriginalModels():",
);
const v3Evidence = between(
  evidence,
  "export async function openWorkflowGoalSdkEvidenceTransportV3(",
  "type EvidenceEntry =",
);
const evidenceKernel = evidence.slice(
  evidence.indexOf("async function openWorkflowGoalSdkEvidenceKernel("),
);
const live = between(v3, "  const live = () => {", "  const close = ():");
const close = between(
  v3,
  "  const close = ():",
  "  bindWorkflowGoalHostLifetimeFence(lifetime, close);",
);

test("SOURCE H1: private issued/same-life/nonretired and primitive ID precede retained original row/current metadata/return", () => {
  assert.match(
    observation,
    /const observations = new WeakMap<\s*WorkflowGoalNativeSdkObservation,/,
  );
  inOrder(accessor, [
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "const state = observations.get(handle);",
    "state.attempt.lifetime !== lifetime",
    "state.attempt.check();",
    'typeof bindingId !== "string"',
    "return state.attempt.originalModel(bindingId);",
  ]);
  inOrder(model, [
    "this.check();",
    "this.original.prepared.models.find((row) => row.input.id === bindingId)",
    "describeWorkflowGoalSdkModel(row.handle)",
    "JSON.stringify(current) !== JSON.stringify(row.metadata)",
    "this.check(); // Fence retirement",
    "return row.handle;",
    "void this.close();",
  ]);
  assert.doesNotMatch(
    model + accessor,
    /captureWorkflowGoalSdkModel|prepareWorkflowGoalNativeModels|observations.set|new WeakMap|apiKey|resolveWorkflowGoalSdkCredential|\bas\s+(?:unknown|GoalSdkHostModel)/,
  );
  assert.equal((observation.match(/this.original = /g) ?? []).length, 1);
  assert.equal((observation.match(/observations.set\(/g) ?? []).length, 1);
  const cleanup = between(observation, "  close():", "  start():");
  assert.match(
    cleanup,
    /Promise.allSettled\(owned.map\(\(realm\) => realm.result\)\)/,
  );
  assert.doesNotMatch(
    cleanup,
    /currentness|prepareWorkflowGoalNativeModels|this.promise|revalidateOriginal/,
  );
});

test("SOURCE full H3: genuine paid/capture/life before profile, early fence before off-lease currentness and original model use", () => {
  inOrder(v3, [
    'const d = fields(options, ["observation"]);',
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);",
    "const captured = goalExecutionCapturedSnapshot(capture);",
    "const original = () => {",
    "assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId,",
    "original();",
    "snapshotGoalNativeSdkProfileV3(d.profile.value)",
    "const { profile, profileHash } = full;",
    "profileHash !== captured.profileHash",
    'context.allowedEffects.includes("request-benchmark")',
    "profile.maximumRequests > context.requestCap",
    "profile.maximumRequests > context.execution.limits.campaignRequests",
    "describeWorkflowGoalNativeSdkObservation(lifetime, observation)",
    "allocated.add(grant);",
    "bindWorkflowGoalHostLifetimeFence(lifetime, close);",
    "await assertWorkflowGoalNativeSdkObservationCurrent(lifetime, observation); live();",
    "const model = workflowGoalNativeSdkObservationModel(lifetime, observation, binding.id);",
    "models.set(binding.id, model);",
    "directoryOpening = createGoalNativeSocketDirectory();",
    "opening = openWorkflowGoalSdkEvidenceTransportV3(",
  ]);
  assert.doesNotMatch(
    v3,
    /captureWorkflowGoalSdkModel\(|snapshotGoalNativeSdkProfile\(|goalNativeSdkProfileHash\(|sourceVariants\[0\]|createGoalRequestBudget|remainingRequests|maximumRequests:\s*80/,
  );
  assert.equal(
    (
      driver.match(
        /const allocated = new WeakSet<GoalExecutionDriverGrant>\(\)/g,
      ) ?? []
    ).length,
    1,
  );
  for (const branch of [v2, v3]) {
    inOrder(branch, [
      "if (allocated.has(grant))",
      "allocated.add(grant);",
      "await ",
    ]);
    assert.doesNotMatch(branch, /allocated.delete|allocated =|allocated.clear/);
  }
});

test("SOURCE all alternatives: ORIGINAL candidate/PLAN order/options/auth/root/bootstrap/catalog and every source proof match H3", () => {
  for (const fragment of [
    "observed.rootRunId !== context.rootRunId",
    "observed.candidateHash !== captured.candidateHash",
    "observed.sdkRoot !== profile.sdkRoot",
    "observed.bootstrapDigest !== profile.bootstrapDigest",
    "observed.models.length !== profile.bindings.length",
    "observed.nativePlan.modelInputs.length !== profile.bindings.length",
    "for (const [index, binding] of profile.bindings.entries())",
    "observed.nativePlan.modelInputs[index]",
    "goalWorkflowHash(row.input) !== goalWorkflowHash(input)",
    "input.id !== binding.id",
    'input.effort !== (binding.options.reasoning ?? "off")',
    "input.maxTokens !== binding.options.maxTokens",
    'Object.hasOwn(input, "temperature") !== Object.hasOwn(binding.options, "temperature")',
    "!Object.is(input.temperature, binding.options.temperature)",
    "row.metadata.authSourceHash !== binding.authSourceHash",
    "goalWorkflowHash(row.metadata.model) !== goalWorkflowHash(binding.model)",
    "goalWorkflowHash(row.metadata.options) !== goalWorkflowHash(binding.options)",
    "row.regimes.length !== binding.sourceVariants.length",
    "for (const [variantIndex, variant] of binding.sourceVariants.entries())",
    "row.regimes[variantIndex]",
    "variant.id !== regime.syntheticCredentialRegime",
    "JSON.stringify(variant.source.catalog) !== JSON.stringify(observed.catalog)",
    "JSON.stringify(variant.source) !== JSON.stringify(regime.sourceEnforceInstall)",
    "variant.source.proof.digest !== regime.record.result.sourceProof?.digest",
    "variant.source.proof.digest !== regime.enforce.result.sourceProof?.digest",
  ])
    assert.ok(v3.includes(fragment), fragment);
  assert.doesNotMatch(
    live,
    /await |assertWorkflowGoalNativeSdkObservationCurrent|assertWorkflowGoalHostLifetimeSourcesCurrent|assertGoalExecutionCaptureCurrent|JSON.stringify|sourceVariants/,
  );
  assert.match(
    live,
    /workflowGoalNativeSdkObservationModel\(lifetime, observation, bindingId\) !== model/,
  );
});

test("SOURCE F1: exact retained H1 enters original V3 resolver and original one-use transport/wire guards survive every physical await", () => {
  const credential = between(
    v3,
    "        async credential(binding, signal) {",
    "    evidence = await opening;",
  );
  inOrder(credential, [
    "live();",
    "const model = models.get(binding.id);",
    "await resolveWorkflowGoalSdkCredentialV3({ lifetime, model, profile, bindingId: binding.id, grant, capture, operationId, signal });",
    "live();",
    "return credential;",
  ]);
  const start = between(
    v3,
    "        assertMayStartRequest() {",
    "        async credential(",
  );
  inOrder(start, [
    "live();",
    "const returned: unknown = assertMayStartRequest();",
    "returned !== undefined",
    "live();",
  ]);
  assert.doesNotMatch(
    start + credential,
    /assertWorkflowGoalNativeSdkObservationCurrent|assertWorkflowGoalHostLifetimeSourcesCurrent|captureWorkflowGoalSdkModel/,
  );
  assert.match(
    transport,
    /takeWorkflowGoalSdkCredentialV3\(lifetime, opaqueV3\)/,
  );
  assert.match(transport, /port.profileHash !== profile.profileHash/);
  assert.match(transport, /source = alternative.source;/);
  inOrder(transport, [
    "token = await original.reserve(requestId, commitment);",
    "auth.assertWireCurrent(wire);",
    "await original.release(token);",
    "auth.assertWireCurrent(wire);",
    "await original.preparePhysical();",
    "auth.assertWireCurrent(wire);",
  ]);
  assert.match(
    transport,
    /assertDispatchCurrent\(commitment\) \{[\s\S]*?auth.assertWireCurrent\(wire\);[\s\S]*?original.assertPhysical\(token, commitment\)/,
  );
  assert.match(host, /models.get\(model\) !== state/);
  assert.match(
    host,
    /current\(state\); \/\/ Original raw model, private SDK source view/,
  );
});

test("SOURCE evidence: fixed V2/V3 entry selection shares ONE append/late-UNKNOWN collection/catalog-close kernel", () => {
  inOrder(v3Evidence, [
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);",
    "goalExecutionCapturedSnapshot(capture)",
    "assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId,",
    "snapshotGoalNativeSdkProfileV3(t.profile.value)",
    "full.profileHash !== captured.profileHash",
    "profile: full.profile",
    "openWorkflowGoalSdkEvidenceKernel({ version: 3, input }",
  ]);
  assert.match(
    evidence,
    /openWorkflowGoalSdkEvidenceKernel\(\{ version: 2, input \}/,
  );
  assert.equal(
    (
      evidence.match(/async function openWorkflowGoalSdkEvidenceKernel\(/g) ??
      []
    ).length,
    1,
  );
  for (const fragment of [
    "const appends = new Map",
    "const collection = await transport.collect();",
    "const original = transport.execute(value)",
  ])
    assert.equal(evidence.split(fragment).length - 1, 1, fragment);
  assert.equal(evidence.split("evidence.append(result)").length - 1, 2); // Execute + coalesced final collection.
  inOrder(evidenceKernel, [
    "assertGoalSdkEvidenceNamespacesDisjoint([catalogRoot, input.evidenceRoot, input.socketPath]);",
    "maximumTotalBytes > context.execution.limits.outputBytes",
    "openWorkflowGoalSdkTransport(entry.input)",
    "openWorkflowGoalSdkTransportV3(entry.input)",
    "openWorkflowGoalNativeEvidenceCatalog({",
    "retired = true;",
    "closing = new Promise<void>",
    "const collection = await transport.collect();",
    "for (const result of collection.results)",
    "await evidence.append(result);",
    "await evidence.close();",
  ]);
  assert.match(
    evidenceKernel,
    /collection.missingResults > 0 \|\| collection.cleanupUnresolved/,
  );
  assert.match(evidenceKernel, /appends.get\(original\)/);
  assert.match(evidenceKernel, /appends.set\(original, work\)/);
  assert.match(catalog, /observeGoalNativeSdkResultSource\(result, expected\)/);
  assert.match(catalog, /receipts.get\(receipt\)/);
  assert.doesNotMatch(
    evidenceKernel,
    /await .*credential|await .*currentness|\.admit\(|input\.close|Root.*drain/,
  );
});

test("SOURCE cleanup/paths: fixed original run namespace, owned openings before yield, child collection/catalog/channel before empty parent", () => {
  assert.match(v3, /workflowGoalNativeRunPaths\(lifetime, operationId\)/);
  assert.match(v3, /catalogRoot: paths.catalogRoot/);
  assert.match(v3, /evidenceRoot: paths.requestEvidenceRoot/);
  assert.match(v3, /socketPath: directory.socketPath/);
  inOrder(v3, [
    "directoryOpening = createGoalNativeSocketDirectory();",
    "directory = await directoryOpening; live();",
    "opening = openWorkflowGoalSdkEvidenceTransportV3(",
    "evidence = await opening; live();",
  ]);
  inOrder(close, [
    "if (closing) return closing;",
    "closing = Promise.resolve().then(async () => {",
    "evidence ?? await opening?",
    "await port.close();",
    "directory ?? await directoryOpening?",
    "await root.close();",
  ]);
  assert.doesNotMatch(
    close,
    /assertWorkflowGoalNativeSdkObservationCurrent|assertGoalExecutionCaptureCurrent|assertWorkflowGoalHostLifetimeSourcesCurrent|await .*credential|await .*observation|await .*currentness|Promise.all|input\.close/,
  );
  assert.doesNotMatch(
    v3,
    /revokeWorkflowGoalHostLifetime|allocated.delete|refund\(|reset\(|FileAuthStorage|process.env|fetch\(|import\(/,
  );
});

test("SOURCE paging: every host-only page reuses ORIGINAL opaque receipt read, exact byte offset and unchanged UTF-8 DATA helper", () => {
  for (const branch of [v2, v3]) {
    assert.match(branch, /read: port.read, source: port.source, close/);
    assert.match(
      branch,
      /!Number.isSafeInteger\(offset\) \|\| Object.is\(offset, -0\) \|\| offset < 0/,
    );
    assert.match(
      branch,
      /pageGoalNativeEvidenceData\(await port.read\(receipt\), offset\)/,
    );
  }
  assert.match(paging, /offset > totalBytes/);
  assert.match(paging, /offset splits a UTF-8 scalar/);
  assert.match(paging, /GOAL_NATIVE_EVIDENCE_PAGE_BYTES = 2048/);
});

test("SOURCE legacy wiring remains V2; observation DTO/currentness stays v2 and both original refusal gates stay closed", () => {
  assert.match(v2, /snapshotGoalNativeSdkProfile\(d.profile.value\)/);
  assert.match(v2, /captureWorkflowGoalSdkModel\(lifetime,/);
  assert.match(
    v2,
    /resolveWorkflowGoalSdkCredential\(\{ lifetime, model, profile,/,
  );
  assert.match(v2, /opening = openWorkflowGoalSdkEvidenceTransport\(/);
  assert.doesNotMatch(
    v2,
    /ObservationCurrent|ObservationModel|CredentialV3|TransportV3|ProfileV3/,
  );
  assert.match(observation, /schema: "goal-native-sdk-observation-v2"/);
  assert.match(
    observation,
    /await state.attempt.assertCurrent\(\);\s*state.attempt.checkOriginalModels\(\)/,
  );
  assert.match(
    runtime,
    /Goal execution host integration is not available; no execution consent or run can be issued/,
  );
  assert.match(
    runtime,
    /Goal execution host integration is not available; no execution admission can be issued/,
  );
});
