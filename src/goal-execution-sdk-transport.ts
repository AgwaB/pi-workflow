import { createHash } from "node:crypto";
import { isAbsolute, normalize } from "node:path";
import { performance } from "node:perf_hooks";
import { types } from "node:util";
import {
  digest,
  frozen,
  goalWorkflowHash,
  id,
  obj,
  parse,
} from "./goal-json.js";
import {
  assertGoalExecutionCaptureBinding,
  goalExecutionCapturedSnapshot,
  type CapturedExecutionInputs,
} from "./goal-execution-capture.js";
import {
  assertGoalExecutionDriverGrantCurrent,
  type GoalExecutionDriverGrant,
} from "./goal-execution-session.js";
import {
  openWorkflowGoalNativeRequests,
  type WorkflowGoalNativeRequests,
} from "./goal-execution-native-budget.js";
import {
  createGoalSdkHttpsRequest as createOriginalGoalSdkHttpsRequest,
  type GoalHttpsEvidence,
  type GoalHttpsRequest,
} from "./goal-execution-https.js";
import {
  captureGoalSdkRealmAssets,
  createGoalSdkRealm,
  validateGoalSdkLimits,
  validateGoalSdkRequest,
  type GoalSdkContext,
  type GoalSdkLimits,
  type GoalSdkModel,
  type GoalSdkSimpleOptions,
  type GoalSdkRealm,
  type GoalSdkRealmResult,
  type GoalSdkWireRequest,
} from "./goal-execution-sdk-realm.js";
import {
  snapshotGoalSdkSourceInstall,
  type GoalSdkSourceInstall,
} from "./goal-execution-sdk-source.js";
import {
  assertWorkflowGoalHostLifetimeCurrent,
  bindWorkflowGoalHostLifetimeFence,
  workflowGoalHostExecutionContext,
  workflowGoalHostLifetimeSignal,
  type PreparedWorkflowGoalHostLifetime,
} from "./goal-workflow-runtime.js";
import type {
  GoalExecutionRequestDescription,
  GoalExecutionRequestToken,
} from "./goal-execution-channel.js";
import { GoalHeldRequestDenied } from "./workflow-goal-workspace-tools.js";
import { createGoalOwnedResultDrain, type GoalOwnedResultCollection } from "./goal-owned-result-drain.js";
import { assertGoalSdkDeclaredNumericWireOptions } from "./goal-execution-sdk-strict-wire.js";
import {
  snapshotGoalNativeSdkProfileV3,
  type GoalNativeSdkBindingV3,
  type GoalNativeSdkProfileV3,
  type GoalNativeSdkSourceVariantV3,
} from "./goal-execution-sdk-profile-v3.js";
import {
  takeWorkflowGoalSdkCredentialV3,
  type GoalSdkHostCredentialV3,
} from "./goal-execution-sdk-host.js";

export interface GoalNativeSdkBinding {
  readonly id: string;
  readonly model: GoalSdkModel;
  readonly options: GoalSdkSimpleOptions;
  readonly source: GoalSdkSourceInstall;
  /** Public source-view DATA commitment, never credential/effect permission. */
  readonly authSourceHash: string;
}
export interface GoalNativeSdkProfile {
  readonly baseProfileHash: string;
  readonly scheduleHash: string;
  readonly bootstrapDigest: string;
  readonly sdkRoot: string;
  readonly maximumRequests: number;
  readonly limits: GoalSdkLimits;
  readonly bindings: readonly GoalNativeSdkBinding[];
}
/** Secret-bearing original HOST result only. Never serialize, journal or forward
 * this object; assertWireCurrent must be a fixed original auth-source checker. */
export interface GoalNativeSdkCredential {
  readonly apiKey: string;
  readonly assertWireCurrent: (wire: GoalSdkWireRequest) => void;
}
export interface GoalNativeSdkResult {
  readonly id: string;
  readonly bindingId: string;
  readonly requestHash: string;
  readonly disposition: "known" | "not-dispatched" | "unknown";
  readonly sdk: GoalSdkRealmResult | null;
  readonly https: GoalHttpsEvidence | null;
  readonly rootRequest: GoalExecutionRequestDescription | null;
  /** A timed-out/stopped original credential callback is not joined or called clean. */
  readonly credentialUnresolved: boolean;
  readonly heldRefused: boolean;
  readonly cleanupUnresolved: boolean;
  /** V3-only forensic DATA; null until private selection. Never credential,
   * source-origin, scientific qualification or paid/request authority. */
  readonly credentialRegime?: GoalNativeSdkSourceVariantV3["id"] | null;
}
export interface GoalNativeSdkResultSource {
  readonly schema: "goal-native-sdk-result-source-v1";
  readonly operationId: string;
  readonly profileHash: string;
  readonly snapshotHash: string;
  readonly id: string;
  readonly bindingId: string;
  readonly requestHash: string;
  readonly disposition: GoalNativeSdkResult["disposition"];
}
const originalSdkResults = new WeakMap<object, {
  lifetime: PreparedWorkflowGoalHostLifetime;
  capture: CapturedExecutionInputs;
  source: Readonly<GoalNativeSdkResultSource>;
}>();
/** Read-only origin observation, NEVER paid/request authority. A copied JSON
 * result or source hash cannot become an original SDK outcome. No live effect
 * check is minted here; retained forensics may be read after the driver retires. */
export function observeGoalNativeSdkResultSource(value: unknown, expected: Readonly<{
  lifetime: PreparedWorkflowGoalHostLifetime;
  capture: CapturedExecutionInputs;
  operationId: string;
  profileHash: string;
}>): Readonly<GoalNativeSdkResultSource> {
  if (!value || typeof value !== "object" || types.isProxy(value))
    throw new Error("Goal original SDK result required");
  const issued = originalSdkResults.get(value);
  if (!issued) throw new Error("Goal original SDK result required");
  const bound = own(expected, ["lifetime", "capture", "operationId", "profileHash"]);
  if (issued.lifetime !== bound.lifetime || issued.capture !== bound.capture ||
      issued.source.operationId !== bound.operationId || issued.source.profileHash !== bound.profileHash)
    throw new Error("Goal original SDK result scope mismatch");
  return issued.source;
}
/** Private SDK output is already bounded/validated by its realm and native
 * evidence decoders. Freeze its entire plain DATA graph before exposing it;
 * caller mutation must not turn an original outcome into fabricated evidence.
 * Do not use authority JSON here: SDK message strings may exceed 16k and usage
 * prices are finite fractional data, not authority counters. This helper ONLY
 * freezes DATA; calling it does not register origin or validate result shape. */
export function freezeGoalNativeSdkResultData(result: GoalNativeSdkResult): GoalNativeSdkResult {
  const pending: unknown[] = [result], seen = new Set<object>();
  while (pending.length) {
    const value = pending.pop();
    if (value === null || value === undefined || typeof value === "string" || typeof value === "boolean") continue;
    if (typeof value === "number" && Number.isFinite(value)) continue;
    if (typeof value !== "object" || types.isProxy(value)) throw new Error("Goal SDK result non-data graph");
    if (seen.has(value)) continue;
    seen.add(value);
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null && !(Array.isArray(value) && prototype === Array.prototype))
      throw new Error("Goal SDK result non-data prototype");
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (typeof key !== "string" || !("value" in descriptor)) throw new Error("Goal SDK result non-data field");
      pending.push(descriptor.value);
    }
    Object.freeze(value);
  }
  return result;
}
export interface WorkflowGoalSdkTransport {
  execute(
    input: Readonly<{
      id: string;
      bindingId: string;
      context: GoalSdkContext;
      /** Fixed original job/agent monotonic deadline. Frames/turns never reset it. */
      deadline: number;
    }>,
  ): Promise<GoalNativeSdkResult>;
  /** Retires starts and collects ONLY this transport's owned completions. Late
   * issued originals remain forensic DATA, never renewed request permission. */
  collect(): Promise<GoalOwnedResultCollection<GoalNativeSdkResult>>;
  close(): Promise<void>;
}
function own(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error("Goal native SDK plain profile data required");
  const d = Object.getOwnPropertyDescriptors(value),
    names = Reflect.ownKeys(d);
  if (
    names.length !== keys.length ||
    names.some((name) => typeof name !== "string" || !keys.includes(name)) ||
    Object.values(d).some((field) => !field.enumerable || !("value" in field))
  )
    throw new Error("Goal native SDK exact own profile fields required");
  return Object.fromEntries(keys.map((key) => [key, d[key].value]));
}
/** Exact top-level request DATA only; does not mint a request, SDK origin or
 * permission. Nested context is still validated by validateGoalSdkRequest. */
export function snapshotGoalNativeSdkExecutionInput(value: unknown) {
  const data = own(value, ["id", "bindingId", "context", "deadline"]);
  const identity = parse<{ id: string; bindingId: string }>(
    { id: data.id, bindingId: data.bindingId }, obj({ id, bindingId: id }),
  );
  const deadline = data.deadline;
  if (typeof deadline !== "number" || !Number.isFinite(deadline) || deadline <= 0)
    throw new Error("Goal native SDK finite monotonic deadline required");
  return Object.freeze({ ...identity, deadline, context: data.context });
}
function bindingValues(value: unknown): unknown[] {
  if (
    !Array.isArray(value) ||
    types.isProxy(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length < 1 ||
    value.length > 128
  )
    throw new Error("Goal native SDK bounded bindings required");
  const d = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(d).length !== value.length + 1 ||
    Array.from({ length: value.length }, (_, i) => d[String(i)]).some(
      (field) => !field || !field.enumerable || !("value" in field),
    )
  )
    throw new Error("Goal native SDK own binding data required");
  return Array.from({ length: value.length }, (_, i) => d[String(i)].value);
}
function snapshot(value: GoalNativeSdkProfile) {
  const data = own(value, [
    "baseProfileHash",
    "scheduleHash",
    "bootstrapDigest",
    "sdkRoot",
    "maximumRequests",
    "limits",
    "bindings",
  ]);
  const {
    baseProfileHash,
    scheduleHash,
    bootstrapDigest,
    sdkRoot,
    maximumRequests,
  } = data;
  digest(baseProfileHash);
  digest(scheduleHash);
  digest(bootstrapDigest);
  if (
    typeof maximumRequests !== "number" ||
    !Number.isSafeInteger(maximumRequests) ||
    maximumRequests < 1 ||
    maximumRequests > 10000 ||
    typeof sdkRoot !== "string" ||
    !isAbsolute(sdkRoot) ||
    normalize(sdkRoot) !== sdkRoot ||
    sdkRoot.endsWith("/")
  )
    throw new Error("Goal native SDK profile invalid");
  const limits = validateGoalSdkLimits(data.limits),
    seen = new Set<string>();
  const bindings = bindingValues(data.bindings).map((value) => {
    const binding = own(value, [
        "id",
        "model",
        "options",
        "source",
        "authSourceHash",
      ]),
      bindingId = binding.id;
    digest(binding.authSourceHash);
    if (typeof bindingId !== "string")
      throw new Error("Goal native SDK binding identity invalid");
    id(bindingId);
    if (seen.has(bindingId))
      throw new Error("Goal native SDK duplicate binding");
    seen.add(bindingId);
    const template = validateGoalSdkRequest({
      model: binding.model,
      options: binding.options,
      context: { messages: [] },
    });
    const source = snapshotGoalSdkSourceInstall(binding.source);
    if (source.mode !== "enforce")
      throw new Error(
        "Goal native SDK requires original enforce proof; no record fallback",
      );
    return Object.freeze({
      id: bindingId,
      model: frozen(template.model),
      options: frozen(template.options),
      source,
      authSourceHash: binding.authSourceHash as string,
    });
  });
  const identity = {
    schema: "goal-native-sdk-profile-v2",
    baseProfileHash,
    scheduleHash,
    bootstrapDigest,
    sdkRoot,
    maximumRequests,
    limits,
    bindings: bindings.map((b) => ({
      id: b.id,
      model: b.model,
      options: b.options,
      authSourceHash: b.authSourceHash,
      sourceCatalog: b.source.catalog.digest,
      sourceProof: b.source.proof.digest,
      entryParentURL: b.source.entryParentURL,
    })),
  };
  return {
    profileHash: goalWorkflowHash(identity),
    baseProfileHash,
    scheduleHash,
    maximumRequests,
    sdkRoot,
    bootstrapDigest,
    limits,
    bindings,
  };
}
/** DATA hash only. The original fixed factory must include this exact profile in
 * its Core capture and genuine paid view; hashing never grants effect authority. */
export function goalNativeSdkProfileHash(value: GoalNativeSdkProfile): string {
  return snapshot(value).profileHash;
}

/** Whole SDK-profile DATA validation snapshot, NEVER qualification or authority.
 * Dedicated SDK/source validators copy the full bindings, catalog and proof;
 * large public catalogs must not pass through the small Goal authority codec.
 * Model/options and limits are already fresh validated copies. */
export function snapshotGoalNativeSdkProfile(value: GoalNativeSdkProfile) {
  const description = snapshot(value);
  Object.freeze(description.limits);
  Object.freeze(description.bindings);
  return Object.freeze(description);
}

/** Original Core-paid driver composition: SDK private worker -> ONE native HTTPS
 * invocation -> SAME root reservation/release/barrier/physical token/ACK settle.
 * This is not a UI/admission/activation API. The production factory must supply
 * exact qualified bindings, original auth port, scheduling caps and deadlines.
 * Never expose it or its callbacks to a candidate/actor. */
export async function openWorkflowGoalSdkTransport(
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
  return openWorkflowGoalSdkTransportKernel({ version: 2, input });
}

/** Explicit INACTIVE full-H3 seam, not admission or factory qualification. The
 * fixed entrypoint alone selects V3; no actor option selects a credential mode.
 * Own descriptors are checked before copying references or inspecting metadata.
 * Both original Goal gates remain closed. Never expose these host callbacks. */
export async function openWorkflowGoalSdkTransportV3(
  input: Readonly<{
    lifetime: PreparedWorkflowGoalHostLifetime;
    grant: GoalExecutionDriverGrant;
    capture: CapturedExecutionInputs;
    operationId: string;
    evidenceRoot: string;
    socketPath: string;
    attemptKey: string;
    profile: GoalNativeSdkProfileV3;
    credential(
      binding: Readonly<GoalNativeSdkBindingV3>,
      signal: AbortSignal,
    ): Promise<GoalSdkHostCredentialV3>;
    assertMayStartRequest(): void;
    publishCoverage?: Parameters<
      typeof openWorkflowGoalNativeRequests
    >[0]["publishCoverage"];
  }>,
): Promise<WorkflowGoalSdkTransport> {
  if (!input || typeof input !== "object" || types.isProxy(input))
    throw new Error("Goal native SDK V3 own options required");
  own(input, [
    "lifetime", "grant", "capture", "operationId", "evidenceRoot",
    "socketPath", "attemptKey", "profile", "credential", "assertMayStartRequest",
    ...(Object.hasOwn(input, "publishCoverage") ? ["publishCoverage"] : []),
  ]);
  // No await/caller code between descriptor validation and this reference copy.
  const owned = Object.freeze({ ...input });
  if (
    typeof owned.operationId !== "string" ||
    typeof owned.evidenceRoot !== "string" ||
    typeof owned.socketPath !== "string" ||
    typeof owned.attemptKey !== "string" ||
    typeof owned.credential !== "function" ||
    types.isProxy(owned.credential) ||
    types.isGeneratorFunction(owned.credential) ||
    typeof owned.assertMayStartRequest !== "function" ||
    types.isProxy(owned.assertMayStartRequest) ||
    types.isAsyncFunction(owned.assertMayStartRequest) ||
    types.isGeneratorFunction(owned.assertMayStartRequest) ||
    (owned.publishCoverage !== undefined &&
      (typeof owned.publishCoverage !== "function" ||
        types.isProxy(owned.publishCoverage) ||
        types.isGeneratorFunction(owned.publishCoverage)))
  )
    throw new Error("Goal native SDK V3 fixed host options required");
  return openWorkflowGoalSdkTransportKernel({ version: 3, input: owned });
}

// Complete immutable H3, including ALL alternatives. This is not a V2 profile,
// selected-subprofile hash, credential classification or source-origin proof.
function snapshotV3TransportProfile(value: GoalNativeSdkProfileV3) {
  const full = snapshotGoalNativeSdkProfileV3(value);
  return Object.freeze({ ...full.profile, profileHash: full.profileHash });
}

type SdkTransportEntry =
  | {
      readonly version: 2;
      readonly input: Parameters<typeof openWorkflowGoalSdkTransport>[0];
    }
  | {
      readonly version: 3;
      readonly input: Parameters<typeof openWorkflowGoalSdkTransportV3>[0];
    };

/** ONE private lifecycle/physical kernel. Version selection is fixed above, not
 * caller configuration. No top-level host calls: SDKHost imports the V2 DATA
 * snapshot, so this module's reciprocal private-take import must remain inert. */
async function openWorkflowGoalSdkTransportKernel(
  entry: SdkTransportEntry,
): Promise<WorkflowGoalSdkTransport> {
  const input = entry.input;
  const { lifetime, grant, capture, operationId } = input;
  if (entry.version === 3) {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
  }
  const captured = goalExecutionCapturedSnapshot(capture);
  const live = () => {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    if (entry.version === 3)
      assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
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
      throw new Error("Goal native SDK requires the original live paid driver");
  };
  live(); // No credential callback or SDK worker before genuine original Core paid grant.
  const profile =
      entry.version === 2
        ? snapshot(entry.input.profile)
        : snapshotV3TransportProfile(entry.input.profile),
    assets = captureGoalSdkRealmAssets();
  if (
    profile.bootstrapDigest !== assets.digest ||
    profile.profileHash !== captured.profileHash ||
    typeof input.credential !== "function" ||
    typeof input.assertMayStartRequest !== "function" ||
    types.isProxy(input.assertMayStartRequest) ||
    types.isAsyncFunction(input.assertMayStartRequest)
  )
    throw new Error(
      "Goal native SDK profile differs from original paid capture",
    );
  const context = workflowGoalHostExecutionContext(lifetime);
  if (
    context.requestCap === undefined ||
    profile.maximumRequests > context.requestCap ||
    profile.maximumRequests > context.execution.limits.campaignRequests
  )
    throw new Error(
      "Goal native SDK subordinate cap exceeds original authority",
    );
  const bindings = new Map<string, (typeof profile.bindings)[number]>(
    profile.bindings.map((binding) => [binding.id, binding] as const),
  );
  const issueResult = (result: GoalNativeSdkResult): GoalNativeSdkResult => {
    // Only this private closure, created after the genuine original paid grant,
    // can record origin. This observes failed/non-dispatched outcomes too; it
    // never fabricates dispatch, usage, success or renewed effect permission.
    freezeGoalNativeSdkResultData(result);
    const source: Readonly<GoalNativeSdkResultSource> = Object.freeze({
      schema: "goal-native-sdk-result-source-v1",
      operationId,
      profileHash: profile.profileHash,
      snapshotHash: captured.snapshotHash,
      id: result.id,
      bindingId: result.bindingId,
      requestHash: result.requestHash,
      disposition: result.disposition,
    });
    originalSdkResults.set(result, { lifetime, capture, source });
    return result;
  };
  const signal = workflowGoalHostLifetimeSignal(lifetime),
    credentialV2 = entry.version === 2 ? entry.input.credential : undefined,
    credentialV3 = entry.version === 3 ? entry.input.credential : undefined,
    startGuard = input.assertMayStartRequest;
  let requests: WorkflowGoalNativeRequests | undefined,
    opening: Promise<WorkflowGoalNativeRequests> | undefined;
  let sdk: GoalSdkRealm | undefined, https: GoalHttpsRequest | undefined;
  const ownedRealms = new Set<GoalSdkRealm>(),
    ownedHttps = new Set<GoalHttpsRequest>();
  const retirement = new AbortController();
  let closed = false,
    busy = false,
    poisoned = false,
    resourceClosing: Promise<void> | undefined,
    closing: Promise<void> | undefined;
  const runs = new Map<
    string,
    { hash: string; promise: Promise<GoalNativeSdkResult> }
  >();
  const current = () => {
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
  bindWorkflowGoalHostLifetimeFence(lifetime, close);
  try {
    opening = openWorkflowGoalNativeRequests({
      lifetime,
      grant,
      capture,
      operationId,
      evidenceRoot: input.evidenceRoot,
      socketPath: input.socketPath,
      attemptKey: input.attemptKey,
      ...(input.publishCoverage
        ? { publishCoverage: input.publishCoverage }
        : {}),
    });
    requests = await opening;
    current();
  } catch (error) {
    try {
      await close();
    } catch {
      throw new Error(
        "Goal native SDK namespace construction/cleanup unresolved",
      );
    }
    throw error;
  }
  const original = requests;
  return Object.freeze({
    close,
    collect: () => drain.retire(),
    execute(value: Parameters<WorkflowGoalSdkTransport["execute"]>[0]) {
      let requestId: string,
        binding: (typeof profile.bindings)[number],
        request: ReturnType<typeof validateGoalSdkRequest>,
        deadline: number,
        requestHash: string;
      try {
        assertMayStart();
        const identity = snapshotGoalNativeSdkExecutionInput(value);
        requestId = identity.id;
        deadline = identity.deadline;
        const selected = bindings.get(identity.bindingId);
        if (!selected)
          throw new Error(
            "Goal native SDK binding is not in the frozen paid profile",
          );
        binding = selected;
        const remaining = deadline - performance.now();
        if (remaining < 1 || remaining > context.execution.limits.jobTimeoutMs)
          throw new Error(
            "Goal native SDK original deadline expired or exceeds admitted job time",
          );
        request = validateGoalSdkRequest({
          model: binding.model,
          options: binding.options,
          context: identity.context,
        });
        requestHash = createHash("sha256")
          .update(JSON.stringify({ request, bindingId: binding.id, deadline }))
          .digest("hex");
        const old = runs.get(requestId);
        if (old) {
          if (old.hash !== requestHash) {
            poisoned = true;
            throw new Error("Goal native SDK identity collision; no replay");
          }
          return old.promise;
        }
        if (busy || runs.size >= profile.maximumRequests)
          throw new Error(
            "Goal native SDK busy or original subordinate cap exhausted",
          );
        current(); // Final fence AFTER all request DATA validation, before scheduling.
      } catch (error) {
        return Promise.reject(error);
      }
      busy = true;
      let admitted = false;
      const promise = Promise.resolve().then(
        async (): Promise<GoalNativeSdkResult> => {
          // A failed collector admission must not leave a scheduled private
          // result issuer outside collection membership, even on future changes.
          if (!admitted) throw new Error("Goal native SDK completion was not admitted");
          let token: GoalExecutionRequestToken | undefined,
            result: GoalSdkRealmResult | null = null,
            transport: GoalHttpsEvidence | null = null;
          let credentialPending = false,
            reservationAttempted = false,
            heldRefused = false;
          // Per-request ONLY: late lookup completion cannot swap another run's
          // source/regime. The raw lookup is never collection membership.
          let credentialRegime: GoalNativeSdkSourceVariantV3["id"] | null = null;
          const remainingLimits = () => {
            const remaining = Math.floor(deadline - performance.now());
            if (remaining < 1)
              throw new Error(
                "Goal native SDK fixed original deadline expired",
              );
            return validateGoalSdkLimits({
              ...profile.limits,
              wallMs: Math.min(profile.limits.wallMs, remaining),
            });
          };
          const description = () => (token ? original.describe(token) : null);
          try {
            assertMayStart();
            remainingLimits();
            // Race original host auth against the fixed deadline/stop; do NOT join
            // an arbitrary credential/OAuth callback during resource retirement.
            const local = new AbortController();
            const abort = () => local.abort();
            signal.addEventListener("abort", abort, { once: true });
            retirement.signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted || retirement.signal.aborted) local.abort();
            const timer = setTimeout(
              () => local.abort(),
              Math.max(1, Math.floor(deadline - performance.now())),
            );
            let auth!: GoalNativeSdkCredential;
            let opaqueV3: GoalSdkHostCredentialV3 | undefined;
            try {
              credentialPending = true;
              let lookup: Promise<void>;
              const unavailable = () => {
                credentialPending = false;
                throw new Error("Goal original SDK credential unavailable");
              };
              try {
                if (
                  entry.version === 2 &&
                  credentialV2 &&
                  "source" in binding
                ) {
                  const originalLookup = credentialV2(binding, local.signal);
                  lookup = Promise.resolve(originalLookup).then((value) => {
                    credentialPending = false;
                    auth = value;
                  }, unavailable);
                } else if (
                  entry.version === 3 &&
                  credentialV3 &&
                  "sourceVariants" in binding
                ) {
                  const originalLookup = credentialV3(binding, local.signal);
                  lookup = Promise.resolve(originalLookup).then((value) => {
                    credentialPending = false;
                    opaqueV3 = value;
                  }, unavailable);
                } else {
                  throw new Error(
                    "Goal original SDK credential version mismatch",
                  );
                }
              } catch {
                credentialPending = false;
                throw new Error("Goal original SDK credential unavailable");
              }
              await new Promise<void>((resolve, reject) => {
                const stop = () =>
                  reject(
                    new Error("Goal original SDK credential stopped/deadline"),
                  );
                local.signal.addEventListener("abort", stop, { once: true });
                if (local.signal.aborted) stop();
                void lookup.then(
                  () => {
                    local.signal.removeEventListener("abort", stop);
                    resolve();
                  },
                  () => {
                    local.signal.removeEventListener("abort", stop);
                    reject(
                      new Error("Goal original SDK credential unavailable"),
                    );
                  },
                );
              });
            } finally {
              clearTimeout(timer);
              signal.removeEventListener("abort", abort);
              retirement.signal.removeEventListener("abort", abort);
            }
            assertMayStart();
            let source: GoalSdkSourceInstall;
            if (entry.version === 3 && "sourceVariants" in binding) {
              if (!opaqueV3)
                throw new Error(
                  "Goal original SDK opaque V3 credential unavailable",
                );
              // Private issuer consumes ONCE, only after race/current/start fences.
              // Plain apiKey/source/regime DATA cannot supply this membership.
              const port = takeWorkflowGoalSdkCredentialV3(lifetime, opaqueV3);
              const alternatives = binding.sourceVariants.filter(
                (variant) => variant.id === port.regimeId,
              );
              if (
                port.profileHash !== profile.profileHash ||
                port.bindingId !== binding.id ||
                alternatives.length !== 1
              )
                throw new Error(
                  "Goal original SDK V3 whole profile/binding mismatch",
                );
              const alternative = alternatives[0];
              if (
                port.source.mode !== "enforce" ||
                alternative.source.mode !== "enforce" ||
                port.source.catalog.digest !== alternative.source.catalog.digest ||
                port.source.proof.digest !== alternative.source.proof.digest ||
                port.source.entryParentURL !== alternative.source.entryParentURL
              )
                throw new Error(
                  "Goal original SDK V3 committed source mismatch",
                );
              // Worker source comes from OUR complete H3, not the returned port.
              source = alternative.source;
              auth = port;
              credentialRegime = port.regimeId;
              assertMayStart(); // Fixed host take callbacks cannot bypass pause/retirement.
            } else if (entry.version === 2 && "source" in binding) {
              source = binding.source;
            } else {
              throw new Error("Goal original SDK binding version mismatch");
            }
            if (
              !auth ||
              typeof auth.apiKey !== "string" ||
              typeof auth.assertWireCurrent !== "function"
            )
              throw new Error("Goal original SDK credential shape unavailable");
            // Keep the original physical/settlement handler intact. Only V3
            // binds this fixed synchronous denial before the HTTPS constructor;
            // V2 retains the original constructor, not a caller-supplied adapter.
            const createGoalSdkHttpsRequest: typeof createOriginalGoalSdkHttpsRequest =
              entry.version === 3
                ? (input, abort) => {
                    if (
                      Object.hasOwn(binding.options, "temperature") &&
                      !Object.is(binding.options.temperature, request.options.temperature)
                    )
                      throw new Error("GOAL_SDK_DECLARED_NUMERIC_WIRE_REFUSED");
                    assertGoalSdkDeclaredNumericWireOptions(request, input.wire, input.limits);
                    return createOriginalGoalSdkHttpsRequest(input, abort);
                  }
                : createOriginalGoalSdkHttpsRequest;
            sdk = createGoalSdkRealm(
              {
                sdkRoot: profile.sdkRoot,
                request,
                source,
                limits: remainingLimits(),
                apiKey: auth.apiKey,
                onFetch(wire, abort) {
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
            const disposition = token ? "known" : "not-dispatched";
            return issueResult({
              id: requestId,
              bindingId: binding.id,
              requestHash,
              disposition,
              sdk: result,
              https: transport,
              rootRequest: description(),
              credentialUnresolved: credentialPending,
              heldRefused,
              cleanupUnresolved: false,
              ...(entry.version === 3 ? { credentialRegime } : {}),
            });
          } catch (error) {
            if (error instanceof GoalHeldRequestDenied) heldRefused = true;
            sdk?.stop();
            https?.stop();
            if (sdk && !result) result = await sdk.result;
            if (https && !transport) transport = await https.settled;
            // No fabricated dispatch, uncertain refund, replacement token or retry.
            // Any unresolved original reservation remains UNKNOWN even if native
            // invocation intent was false. Raw auth/SDK errors are never returned.
            let rootRequest: GoalExecutionRequestDescription | null = null;
            try {
              rootRequest = description();
            } catch {
              /* Original channel may already be retired. */
            }
            let cleanupUnresolved = false;
            if (reservationAttempted || result?.unresolved) {
              poisoned = true;
              try {
                // Resource retirement only: joining our own result collection
                // here would make this completion wait for itself.
                await closeResources();
              } catch {
                cleanupUnresolved = true;
              }
            }
            return issueResult({
              id: requestId,
              bindingId: binding.id,
              requestHash,
              disposition:
                reservationAttempted || result?.unresolved
                  ? "unknown"
                  : "not-dispatched",
              sdk: result,
              https: transport,
              rootRequest,
              credentialUnresolved: credentialPending,
              heldRefused,
              cleanupUnresolved,
              ...(entry.version === 3 ? { credentialRegime } : {}),
            });
          } finally {
            busy = false;
            sdk = undefined;
            https = undefined;
          }
        },
      );
      // Membership and identity reserve BEFORE the first async credential/worker
      // step. Rejected admission cannot run the private result-producing body.
      try {
        drain.admit(promise); // SDK-owned wrapper, NEVER originalLookup/UI/driver.
        runs.set(requestId, { hash: requestHash, promise });
        admitted = true;
      } catch (error) {
        busy = false;
        void promise.catch(() => undefined);
        return Promise.reject(error);
      }
      return promise;
    },
  });
}
