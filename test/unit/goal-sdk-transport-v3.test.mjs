// NEGATIVE original-authority checks and SOURCE preservation ONLY. No genuine
// Root/lifetime/capture/grant/model/credential issuer or paid approval is made.
// No auth lookup, SDK worker, filesystem fixture, physical request or signal.
// Positive V3 take/worker/physical/cancellation/liveness remain UNEXERCISED.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  openWorkflowGoalSdkTransport,
  openWorkflowGoalSdkTransportV3,
  freezeGoalNativeSdkResultData,
  observeGoalNativeSdkResultSource,
} from "../../.tmp/unit/goal-execution-sdk-transport.js";
import { takeWorkflowGoalSdkCredentialV3 } from "../../.tmp/unit/goal-execution-sdk-host.js";

function negativeOptions(effect) {
  return {
    lifetime: {},
    grant: {},
    capture: {},
    operationId: "negative-only",
    evidenceRoot: "/unopened",
    socketPath: "/unopened/socket",
    attemptKey: "unopened",
    profile: {},
    credential: effect,
    assertMayStartRequest: effect,
  };
}
function poison(effect) {
  return new Proxy(
    {},
    {
      get: effect,
      ownKeys: effect,
      getPrototypeOf: effect,
      getOwnPropertyDescriptor: effect,
    },
  );
}
test("V3 invalid original lifetimes refuse before profile/capture/auth/coverage/start effects", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const opaqueData = Object.freeze({});
  const hostile = poison(effect);
  for (const lifetime of [
    undefined,
    null,
    0,
    "negative-only",
    {},
    opaqueData,
    { ...opaqueData },
    JSON.parse("{}"),
    hostile,
  ]) {
    const input = {
      ...negativeOptions(effect),
      lifetime,
      profile: hostile,
      capture: hostile,
      grant: hostile,
      publishCoverage: effect,
    };
    await assert.rejects(
      openWorkflowGoalSdkTransportV3(input),
      /original host lifetime required/,
    );
  }
  assert.equal(effects, 0);
});
test("V3 exact own options refuse every getter/missing field, including optional coverage, with zero effects", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const bag = negativeOptions(effect);
  for (const name of [...Object.keys(bag), "publishCoverage"]) {
    const getter = Object.defineProperty({ ...bag }, name, {
      enumerable: true,
      get: effect,
    });
    await assert.rejects(
      openWorkflowGoalSdkTransportV3(getter),
      /exact own profile fields required/,
    );
    const hidden = Object.defineProperty({ ...bag }, name, {
      enumerable: false,
      value: effect,
    });
    await assert.rejects(
      openWorkflowGoalSdkTransportV3(hidden),
      /exact own profile fields required/,
    );
    if (name !== "publishCoverage") {
      const missing = { ...bag };
      delete missing[name];
      await assert.rejects(
        openWorkflowGoalSdkTransportV3(missing),
        /exact own profile fields required/,
      );
    }
  }
  assert.equal(effects, 0);
});
test("V3 refuses proxies/revoked proxies, inherited/nonplain options and mode/selector/secret extras", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const bag = negativeOptions(effect);
  const revoked = Proxy.revocable(bag, {});
  revoked.revoke();
  for (const value of [
    undefined,
    null,
    0,
    "{}",
    [],
    effect,
    poison(effect),
    revoked.proxy,
    Object.create(bag),
    Object.defineProperties(
      Object.create(poison(effect)),
      Object.getOwnPropertyDescriptors(bag),
    ),
    { ...bag, version: 3 },
    { ...bag, mode: "v3" },
    { ...bag, sourceSelector: effect },
    { ...bag, sourceVariants: [] },
    { ...bag, apiKey: "synthetic-not-a-credential" },
    { ...bag, [Symbol("extra")]: effect },
  ])
    await assert.rejects(openWorkflowGoalSdkTransportV3(value));
  assert.equal(effects, 0);
});
test("V3 rejects nonfunctions/proxy functions/generators and async start guards without invoking them", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const proxyFunction = new Proxy(effect, {
    apply: effect,
    get: effect,
    getPrototypeOf: effect,
  });
  const generator = function* () {
    effect();
  };
  const asyncGenerator = async function* () {
    effect();
  };
  for (const name of ["credential", "assertMayStartRequest", "publishCoverage"])
    for (const value of [
      null,
      false,
      0,
      "callback",
      {},
      poison(effect),
      proxyFunction,
      generator,
      asyncGenerator,
    ])
      await assert.rejects(
        openWorkflowGoalSdkTransportV3({
          ...negativeOptions(effect),
          [name]: value,
        }),
        /fixed host options required/,
      );
  await assert.rejects(
    openWorkflowGoalSdkTransportV3({
      ...negativeOptions(effect),
      assertMayStartRequest: async () => {
        effect();
      },
    }),
    /fixed host options required/,
  );
  assert.equal(effects, 0);
});
test("V3 absent/undefined/plain coverage callbacks still cannot bypass original authority", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  for (const extra of [
    {},
    { publishCoverage: undefined },
    { publishCoverage: effect },
  ])
    await assert.rejects(
      openWorkflowGoalSdkTransportV3({ ...negativeOptions(effect), ...extra }),
      /original host lifetime required/,
    );
  const nullPrototype = Object.assign(
    Object.create(null),
    negativeOptions(effect),
  );
  await assert.rejects(
    openWorkflowGoalSdkTransportV3(nullPrototype),
    /original host lifetime required/,
  );
  assert.equal(effects, 0);
});
test("forged credential DATA/JSON/copied source metadata never becomes private take or transport authority", async () => {
  let lookups = 0,
    starts = 0;
  const plain = Object.freeze({
    apiKey: "synthetic-not-a-provider-credential",
    assertWireCurrent() {
      throw Error("must not execute");
    },
    profileHash: "1".repeat(64),
    bindingId: "negative-only",
    regimeId: "api-key-like",
    source: {
      mode: "enforce",
      catalog: { digest: "2".repeat(64) },
      proof: { digest: "3".repeat(64) },
    },
  });
  for (const forged of [
    {},
    plain,
    { ...plain },
    JSON.parse(JSON.stringify(plain)),
  ]) {
    assert.throws(
      () => takeWorkflowGoalSdkCredentialV3({}, forged),
      /original host lifetime required/,
    );
    await assert.rejects(
      openWorkflowGoalSdkTransportV3({
        ...negativeOptions(() => {
          starts++;
        }),
        credential: async () => {
          lookups++;
          return forged;
        },
      }),
      /original host lifetime required/,
    );
  }
  assert.equal(lookups, 0);
  assert.equal(starts, 0);
  // This is invalid-lifetime refusal, NOT exercised positive private issuer or
  // post-paid forged-handle rejection. The SOURCE take checks below cover wiring.
});
test("legacy V2 still refuses copied captures before retrieving later options", async () => {
  let effects = 0;
  const effect = () => {
    effects++;
    throw Error("must not execute");
  };
  const input = { ...negativeOptions(effect) };
  for (const name of [
    "profile",
    "credential",
    "assertMayStartRequest",
    "publishCoverage",
  ])
    Object.defineProperty(input, name, { enumerable: true, get: effect });
  await assert.rejects(openWorkflowGoalSdkTransport(input));
  assert.equal(effects, 0);
});
test("V3 result regime DATA is frozen but cannot mint original outcome/source membership", () => {
  for (const credentialRegime of [
    null,
    "api-key-like",
    "anthropic-oauth-like",
    "openai-sign-in-like",
    "codex-unsigned-jwt",
  ]) {
    const data = {
      id: "data-only",
      bindingId: "data-only",
      requestHash: "1".repeat(64),
      disposition: "not-dispatched",
      sdk: null,
      https: null,
      rootRequest: null,
      credentialUnresolved: false,
      heldRefused: false,
      cleanupUnresolved: false,
      credentialRegime,
    };
    assert.equal(freezeGoalNativeSdkResultData(data), data);
    assert.equal(data.credentialRegime, credentialRegime);
    assert.ok(Object.isFrozen(data));
    assert.throws(
      () =>
        observeGoalNativeSdkResultSource(data, {
          lifetime: {},
          capture: {},
          operationId: "negative-only",
          profileHash: "2".repeat(64),
        }),
      /original SDK result required/,
    );
  }
  const legacy = {
    id: "data-only",
    bindingId: "data-only",
    requestHash: "1".repeat(64),
    disposition: "not-dispatched",
    sdk: null,
    https: null,
    rootRequest: null,
    credentialUnresolved: false,
    heldRefused: false,
    cleanupUnresolved: false,
  };
  freezeGoalNativeSdkResultData(legacy);
  assert.equal(Object.hasOwn(legacy, "credentialRegime"), false);
});

const root = new URL("../../", import.meta.url);
const source = await readFile(
  new URL("src/goal-execution-sdk-transport.ts", root),
  "utf8",
);
const host = await readFile(
  new URL("src/goal-execution-sdk-host.ts", root),
  "utf8",
);
const profileSource = await readFile(
  new URL("src/goal-execution-sdk-profile-v3.ts", root),
  "utf8",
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
  source,
  "export async function openWorkflowGoalSdkTransport(\n",
  "/** Explicit INACTIVE full-H3 seam",
);
const v3 = between(
  source,
  "export async function openWorkflowGoalSdkTransportV3(\n",
  "// Complete immutable H3",
);
const kernel = source.slice(
  source.indexOf("async function openWorkflowGoalSdkTransportKernel(\n"),
);
const physical = between(
  kernel,
  "                onFetch(wire, abort) {",
  "            const disposition = token ?",
);

test("SOURCE: fixed explicit entrypoints select ONE private kernel, not caller mode/adapters", () => {
  assert.match(
    v2,
    /return openWorkflowGoalSdkTransportKernel\(\{ version: 2, input \}\);/,
  );
  assert.match(v3, /profile: GoalNativeSdkProfileV3;/);
  assert.match(
    v3,
    /binding: Readonly<GoalNativeSdkBindingV3>,\s*signal: AbortSignal,\s*\): Promise<GoalSdkHostCredentialV3>;/,
  );
  assert.match(
    v3,
    /return openWorkflowGoalSdkTransportKernel\(\{ version: 3, input: owned \}\);/,
  );
  assert.equal(
    (source.match(/async function openWorkflowGoalSdkTransportKernel\(/g) ?? [])
      .length,
    1,
  );
  for (const fragment of [
    "const closeResources = () => {",
    "const drain = createGoalOwnedResultDrain",
    "openWorkflowGoalNativeRequests({",
    "sdk = createGoalSdkRealm(",
    "https = createGoalSdkHttpsRequest(",
  ])
    assert.equal(source.split(fragment).length - 1, 1, fragment);
  assert.doesNotMatch(
    v3,
    /input\.(?:version|mode|select|take|adapter|sourceVariant|apiKey)|as (?:unknown as )?GoalNativeSdk/,
  );
  assert.doesNotMatch(
    source,
    /resolveWorkflowGoalSdkCredentialV3\(|syntheticKey|goalNativeSdkProfileV3Hash\(/,
  );
});
test("SOURCE: descriptor boundary is exact and callbacks/proxies are never run by validation", () => {
  inOrder(v3, [
    "types.isProxy(input)",
    "own(input, [",
    '"lifetime", "grant", "capture", "operationId", "evidenceRoot",',
    '"socketPath", "attemptKey", "profile", "credential", "assertMayStartRequest",',
    'Object.hasOwn(input, "publishCoverage")',
    "const owned = Object.freeze({ ...input });",
    'typeof owned.credential !== "function"',
    "types.isProxy(owned.credential)",
    'typeof owned.assertMayStartRequest !== "function"',
    "types.isAsyncFunction(owned.assertMayStartRequest)",
    "owned.publishCoverage !== undefined",
    "types.isProxy(owned.publishCoverage)",
    "openWorkflowGoalSdkTransportKernel({ version: 3, input: owned })",
  ]);
  assert.doesNotMatch(
    v3,
    /owned\.(?:credential|assertMayStartRequest|publishCoverage)\(|await |\.then\(|JSON\.(?:parse|stringify)\(/,
  );
});
test("SOURCE: original paid/lifetime/capture fences precede profile/assets/callback/native construction", () => {
  inOrder(kernel, [
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);",
    "const captured = goalExecutionCapturedSnapshot(capture);",
    "const live = () => {",
    "assertGoalExecutionDriverGrantCurrent(",
    "captured.profileHash,",
    "captured.snapshotHash,",
    ') !== "paid"',
    "live(); // No credential callback",
    "snapshotV3TransportProfile(entry.input.profile)",
    "assets = captureGoalSdkRealmAssets();",
    "profile.bootstrapDigest !== assets.digest",
    "profile.profileHash !== captured.profileHash",
    "profile.maximumRequests > context.requestCap",
    "profile.maximumRequests > context.execution.limits.campaignRequests",
    "const issueResult =",
    "openWorkflowGoalNativeRequests({",
    "const originalLookup = credentialV3(binding, local.signal);",
  ]);
  assert.doesNotMatch(
    kernel,
    /requestCap\s*\?\?|remainingRequests\s*[:=]|maximumRequests\s*[:=]\s*80|createGoalRequestBudget\(|createGoalExecutionSession\(/,
  );
});
test("SOURCE: full owned H3/all alternatives are retained, never V3-to-V2 projected or rebased after lookup", () => {
  const snapshot = between(
    source,
    "function snapshotV3TransportProfile(",
    "type SdkTransportEntry =",
  );
  assert.match(
    snapshot,
    /const full = snapshotGoalNativeSdkProfileV3\(value\);\s*return Object.freeze\(\{ \.\.\.full.profile, profileHash: full.profileHash \}\);/,
  );
  assert.match(
    profileSource,
    /sourceVariants: Object.freeze\(sourceVariants\)/,
  );
  assert.match(profileSource, /sourceVariants: binding.sourceVariants.map/);
  const afterLookup = kernel.slice(
    kernel.indexOf("const originalLookup = credentialV3("),
  );
  assert.doesNotMatch(
    afterLookup,
    /snapshotGoalNativeSdkProfileV3\(|snapshotV3TransportProfile\(|goalNativeSdkProfileHash\(|profileHash\s*=|sourceVariants\.(?:splice|pop|shift)|goalWorkflowHash\(/,
  );
  assert.match(
    kernel,
    /entry.version === 2\s*\? snapshot\(entry.input.profile\)\s*: snapshotV3TransportProfile\(entry.input.profile\)/,
  );
  assert.match(
    kernel,
    /else if \(entry.version === 2 && "source" in binding\) \{\s*source = binding.source;/,
  );
  assert.doesNotMatch(
    source,
    /as (?:unknown as )?GoalNativeSdk(?:Profile|Binding|Credential)/,
  );
});
test("SOURCE: single original lookup per fixed branch races fixed deadline/stop; take happens only after current/start fences", () => {
  assert.equal(
    (kernel.match(/credentialV2\(binding, local.signal\)/g) ?? []).length,
    1,
  );
  assert.equal(
    (kernel.match(/credentialV3\(binding, local.signal\)/g) ?? []).length,
    1,
  );
  assert.equal(
    (
      kernel.match(/takeWorkflowGoalSdkCredentialV3\(lifetime, opaqueV3\)/g) ??
      []
    ).length,
    1,
  );
  const credential = between(
    kernel,
    "            // Race original host auth",
    "            sdk = createGoalSdkRealm(",
  );
  inOrder(credential, [
    "const local = new AbortController();",
    'signal.addEventListener("abort", abort, { once: true });',
    'retirement.signal.addEventListener("abort", abort, { once: true });',
    "Math.max(1, Math.floor(deadline - performance.now()))",
    "const originalLookup = credentialV3(binding, local.signal);",
    "opaqueV3 = value;",
    "await new Promise<void>(",
    'local.signal.addEventListener("abort", stop, { once: true });',
    "if (local.signal.aborted) stop();",
    "void lookup.then(",
    "clearTimeout(timer);",
    'signal.removeEventListener("abort", abort);',
    'retirement.signal.removeEventListener("abort", abort);',
    "assertMayStart();",
    "const port = takeWorkflowGoalSdkCredentialV3(lifetime, opaqueV3);",
  ]);
  const take = host.slice(
    host.indexOf("export function takeWorkflowGoalSdkCredentialV3(\n"),
  );
  inOrder(take, [
    "assertWorkflowGoalHostLifetimeCurrent(lifetime);",
    "const issued = credentialsV3.get(handle);",
    "!issued || issued.lifetime !== lifetime || issued.used",
    "issued.used = true;",
    "issued.check();",
    "return port;",
  ]);
  assert.doesNotMatch(
    take,
    /issued.used = false|credentialsV3\.(?:set|delete)\(/,
  );
  assert.match(
    kernel,
    /if \(!admitted\) throw new Error\("Goal native SDK completion was not admitted"\)/,
  );
  inOrder(kernel, [
    "const promise = Promise.resolve().then(",
    "if (!admitted)",
    "const originalLookup = credentialV3(",
    "drain.admit(promise);",
    "runs.set(requestId, { hash: requestHash, promise });",
    "admitted = true;",
  ]);
});
test("SOURCE: private port H3/binding/exact regime/source commitments match OUR enforce source before worker", () => {
  inOrder(kernel, [
    "const port = takeWorkflowGoalSdkCredentialV3(lifetime, opaqueV3);",
    "const alternatives = binding.sourceVariants.filter(",
    "(variant) => variant.id === port.regimeId,",
    "port.profileHash !== profile.profileHash",
    "port.bindingId !== binding.id",
    "alternatives.length !== 1",
    "const alternative = alternatives[0];",
    'port.source.mode !== "enforce"',
    'alternative.source.mode !== "enforce"',
    "port.source.catalog.digest !== alternative.source.catalog.digest",
    "port.source.proof.digest !== alternative.source.proof.digest",
    "port.source.entryParentURL !== alternative.source.entryParentURL",
    "source = alternative.source;",
    "auth = port;",
    "credentialRegime = port.regimeId;",
    "assertMayStart(); // Fixed host take callbacks",
    "sdk = createGoalSdkRealm(",
    "sdkRoot: profile.sdkRoot,",
    "request,",
    "source,",
    "limits: remainingLimits(),",
    "apiKey: auth.apiKey,",
  ]);
  assert.doesNotMatch(
    kernel,
    /source: port.source|source = port.source|apiKey: opaqueV3|opaqueV3\.(?:apiKey|source|regimeId)/,
  );
});
test("SOURCE: per-request V3-only forensic regime uses unchanged private frozen full-H3 result issuer", () => {
  inOrder(kernel, [
    "const issueResult = (result: GoalNativeSdkResult): GoalNativeSdkResult => {",
    "freezeGoalNativeSdkResultData(result);",
    'schema: "goal-native-sdk-result-source-v1",',
    "operationId,",
    "profileHash: profile.profileHash,",
    "snapshotHash: captured.snapshotHash,",
    "originalSdkResults.set(result, { lifetime, capture, source });",
    "async (): Promise<GoalNativeSdkResult> => {",
    'let credentialRegime: GoalNativeSdkSourceVariantV3["id"] | null = null;',
    "credentialRegime = port.regimeId;",
  ]);
  assert.equal(
    (
      kernel.match(
        /\.\.\.\(entry.version === 3 \? \{ credentialRegime \} : \{\}\)/g,
      ) ?? []
    ).length,
    2,
  );
  assert.equal((source.match(/originalSdkResults.set\(/g) ?? []).length, 1);
  assert.doesNotMatch(
    source,
    /export (?:async )?function (?:issue|register).*SdkResult/,
  );
  const outputs = kernel.slice(
    kernel.indexOf('const disposition = token ? "known"'),
  );
  assert.doesNotMatch(
    outputs,
    /apiKey|opaqueV3|sourceVariants|port\.|keyHash|secretHash/,
  );
});
test("SOURCE: deadlines/caps/collision/pause/UNKNOWN/admission and no-auth-join fences are retained", () => {
  for (const fragment of [
    "const remaining = deadline - performance.now();",
    "remaining > context.execution.limits.jobTimeoutMs",
    "JSON.stringify({ request, bindingId: binding.id, deadline })",
    "if (old.hash !== requestHash)",
    'throw new Error("Goal native SDK identity collision; no replay")',
    "if (busy || runs.size >= profile.maximumRequests)",
    "current(); // Final fence AFTER all request DATA validation, before scheduling.",
    "const remaining = Math.floor(deadline - performance.now());",
    "wallMs: Math.min(profile.limits.wallMs, remaining)",
    "if (error instanceof GoalHeldRequestDenied) heldRefused = true;",
    "if (reservationAttempted || result?.unresolved)",
    "await closeResources();",
    'reservationAttempted || result?.unresolved\n                  ? "unknown"',
    "drain.admit(promise); // SDK-owned wrapper, NEVER originalLookup/UI/driver.",
  ])
    assert.ok(kernel.includes(fragment), fragment);
  const cleanup = between(
    kernel,
    "  const closeResources = () => {",
    "  const original = requests;",
  );
  assert.doesNotMatch(
    cleanup,
    /await (?:originalLookup|lookup|credential)|\.admit\((?:originalLookup|lookup|credential)|root.*drain|driver.*close|input\.close/,
  );
  assert.doesNotMatch(
    physical,
    /takeWorkflowGoalSdkCredentialV3|credentialV[23]\(|original\.(?:refund|reset)|reserve\(.*80/,
  );
});
test("SOURCE: original SDK/native physical and settlement path is byte-preserved (inert pre-n archive fixture)", () => {
  assert.equal(physical, legacyPhysical);
});
test("SOURCE: original current/start/retirement/drain/close body is byte-preserved (inert pre-n archive fixture)", () => {
  assert.equal(
    between(
      kernel,
      "  const current = () => {",
      "  bindWorkflowGoalHostLifetimeFence(lifetime, close);",
    ),
    legacyLifecycle,
  );
});
test("SOURCE: old V2 public signature remains exact (inert pre-n archive fixture)", () => {
  assert.equal(
    v2.slice(0, v2.indexOf("  return openWorkflowGoalSdkTransportKernel")),
    legacySignature,
  );
});
test("SOURCE: reciprocal SDKHost import stays initialization-inert; both original integration gates stay closed", async () => {
  const prefix = source.slice(
    0,
    source.indexOf("export interface GoalNativeSdkBinding"),
  );
  assert.doesNotMatch(
    prefix,
    /takeWorkflowGoalSdkCredentialV3\(|snapshotGoalNativeSdkProfileV3\(|openWorkflowGoalSdkTransportKernel\(/,
  );
  assert.match(host, /from "\.\/goal-execution-sdk-transport.js"/);
  assert.match(prefix, /from "\.\/goal-execution-sdk-host.js"/);
  const runtime = await readFile(
    new URL("src/goal-workflow-runtime.ts", root),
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
    source,
    /from ["'](?:@earendil-works\/|node:(?:fs|child_process|worker_threads))|process.env|fetch\(|FileAuthStorage|proper-lockfile/,
  );
});

// Literal chunks read from the parent's pre-n archive, NOT executed paid-path
// fixtures. Tests assert preservation, not positive runtime/financial approval.
const legacySignature = String.raw`export async function openWorkflowGoalSdkTransport(
  input: Readonly<{
    lifetime: PreparedWorkflowGoalHostLifetime;
    grant: GoalExecutionDriverGrant;
    capture: CapturedExecutionInputs;
    operationId: string;
    evidenceRoot: string;
    socketPath: string;
    attemptKey: string;
    profile: GoalNativeSdkProfile;
    credential(
      binding: Readonly<GoalNativeSdkBinding>,
      signal: AbortSignal,
    ): Promise<GoalNativeSdkCredential>;
    /** Fixed ORIGINAL queue/control pause gate. Synchronous restriction, never an
     * effect issuer. Must refuse held/paused starts even after a budget hold ends. */
    assertMayStartRequest(): void;
    publishCoverage?: Parameters<
      typeof openWorkflowGoalNativeRequests
    >[0]["publishCoverage"];
  }>,
): Promise<WorkflowGoalSdkTransport> {
`;
const legacyLifecycle = String.raw`  const current = () => {
    live();
    if (closed || poisoned)
      throw new Error("Goal native SDK transport retired/UNKNOWN");
    assets.assertCurrent();
  };
  const assertMayStart = () => {
    current();
    const returned: unknown = startGuard();
    if (returned !== undefined)
      throw new Error(
        "Goal original request-start guard must synchronously return void",
      );
    current();
  };
  const closeResources = () => {
    if (resourceClosing) return resourceClosing;
    closed = true;
    let resolve!: () => void, reject!: (reason: unknown) => void;
    resourceClosing = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    // Publish BEFORE synchronous abort listeners can reenter retirement. This
    // cancels our credential race, not the arbitrary underlying SDK lookup.
    retirement.abort();
    for (const realm of ownedRealms) realm.stop();
    for (const request of ownedHttps) request.stop();
    void Promise.resolve().then(async () => {
      const owned = requests ?? (await opening?.catch(() => undefined));
      const results = await Promise.allSettled([
        ...[...ownedRealms].map(async (realm) => {
          if ((await realm.result).unresolved)
            throw new Error("Goal SDK realm unresolved");
          return undefined;
        }),
        ...[...ownedHttps].map((request) => request.settled),
        owned?.close(),
      ]);
      const failures = results.filter((result) => result.status === "rejected");
      if (failures.length)
        throw new Error("Goal native SDK owned cleanup/accounting unresolved");
    }).then(resolve, reject);
    return resourceClosing;
  };
  const drain = createGoalOwnedResultDrain<GoalNativeSdkResult>(profile.maximumRequests, closeResources);
  const close = () => {
    if (closing) return closing;
    closed = true;
    let resolve!: () => void, reject!: (reason: unknown) => void;
    closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    void drain.retire().then(collection => {
      if (collection.missingResults || collection.cleanupUnresolved)
        reject(new Error("Goal native SDK owned results/cleanup unresolved"));
      else resolve();
    }, reject);
    void closing.catch(() => undefined);
    return closing;
  };
`;
const legacyPhysical = String.raw`                onFetch(wire, abort) {
                  try {
                    assertMayStart();
                  } catch (error) {
                    if (error instanceof GoalHeldRequestDenied)
                      heldRefused = true;
                    throw error;
                  }
                  sdk!.assertSourceCurrent();
                  if (sdk!.bootstrapDigest !== profile.bootstrapDigest)
                    throw new Error("Goal original SDK bootstrap changed");
                  auth.assertWireCurrent(wire);
                  current();
                  if (https)
                    throw new Error(
                      "Goal native SDK second physical attempt refused",
                    );
                  https = createGoalSdkHttpsRequest(
                    {
                      wire,
                      model: binding.model,
                      limits: remainingLimits(),
                      deadline,
                      async prepare(commitment) {
                        try {
                          assertMayStart();
                        } catch (error) {
                          if (error instanceof GoalHeldRequestDenied)
                            heldRefused = true;
                          throw error;
                        }
                        abort.throwIfAborted();
                        sdk!.assertSourceCurrent();
                        reservationAttempted = true;
                        try {
                          token = await original.reserve(requestId, commitment);
                        } catch (error) {
                          if (error instanceof GoalHeldRequestDenied) {
                            reservationAttempted = false;
                            heldRefused = true;
                          }
                          throw error;
                        }
                        current();
                        abort.throwIfAborted();
                        auth.assertWireCurrent(wire);
                        // Release means original permission to DISPATCH, never a refund.
                        await original.release(token);
                        current();
                        abort.throwIfAborted();
                        auth.assertWireCurrent(wire);
                        sdk!.assertSourceCurrent();
                        await original.preparePhysical();
                        current();
                        abort.throwIfAborted();
                        auth.assertWireCurrent(wire);
                      },
                      assertDispatchCurrent(commitment) {
                        current();
                        sdk!.assertSourceCurrent();
                        auth.assertWireCurrent(wire);
                        if (performance.now() >= deadline)
                          throw new Error(
                            "Goal original physical deadline expired",
                          );
                        if (!token)
                          throw new Error(
                            "Goal original physical token absent",
                          );
                        original.assertPhysical(token, commitment);
                      },
                    },
                    abort,
                  );
                  ownedHttps.add(https);
                  return https.response;
                },
              },
              signal,
            );
            ownedRealms.add(sdk);
            result = await sdk.result;
            current();
            if (result.bootstrapDigest !== profile.bootstrapDigest)
              throw new Error("Goal original SDK bootstrap changed");
            if (https) transport = await https.settled;
            current();
            if (result.unresolved || (reservationAttempted && !token))
              throw new Error("Goal SDK cleanup/reservation UNKNOWN");
            if (token) {
              const before = description();
              if (before?.phase !== "dispatched")
                throw new Error(
                  "Goal SDK reservation retained without original physical settlement",
                );
              const known =
                result.outcome === "completed" &&
                !result.unresolved &&
                result.sourceProof !== null &&
                result.usage.state === "provider-observed" &&
                result.broker.logicalFetches === 1 &&
                result.broker.forwardedFetches === 1 &&
                transport?.complete === true &&
                transport.dispatched;
              await original.settle(token, known);
              if (!known)
                throw new Error("Goal native SDK provider/accounting UNKNOWN");
            }
`;
