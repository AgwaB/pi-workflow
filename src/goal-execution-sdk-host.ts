import { dirname, isAbsolute, join, normalize } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { observeInitialSdkOwnedAuth, type InitialSdkOwnedAuth } from "./goal-initial-sdk-auth-operation.js";
import { assertInitialSdkSourceCurrent, assertInitialSdkHostSourceCurrent, assertInitialNativeHelperSourceCurrent, INITIAL_SDK_PACKAGE, INITIAL_SDK_NATIVE_SUPPLIER } from "./goal-initial-sdk-source.js";
import { assertWorkflowGoalInitialSdkRequest, type WorkflowGoalInitialSdkRequest } from "./goal-workflow-runtime.js";
import { types } from "node:util";
import { frozen, goalWorkflowHash, goalWorkflowJson, id } from "./goal-json.js";
import {
  validateGoalSdkRequest,
  validateGoalSdkWire,
  goalSdkJson,
  type GoalSdkWireRequest,
  type GoalSdkModel,
  type GoalSdkSimpleOptions,
} from "./goal-execution-sdk-realm.js";
import {
  goalNativeSdkProfileHash,
  snapshotGoalNativeSdkProfile,
  type GoalNativeSdkCredential,
  type GoalNativeSdkProfile,
} from "./goal-execution-sdk-transport.js";
import {
  snapshotGoalNativeSdkProfileV3,
  type GoalNativeSdkBindingV3,
  type GoalNativeSdkProfileV3,
  type GoalNativeSdkSourceVariantV3,
} from "./goal-execution-sdk-profile-v3.js";
import { classifyGoalSdkCredentialRegime } from "./goal-execution-sdk-credential-regime.js";
import { GOAL_PROVIDER_EXTENSION_POLICY, computeGoalProviderExtensionPin, goalProviderAttributionRefusal } from "./goal-provider-extension.js";
import { validateGoalExtensionModelDto } from "./goal-execution-extension-dto.js";
import {
  assertGoalExecutionCaptureBinding,
  assertGoalExecutionCaptureCurrent,
  goalExecutionCapturedSnapshot,
  type CapturedExecutionInputs,
} from "./goal-execution-capture.js";
import {
  assertGoalExecutionDriverGrantCurrent,
  type GoalExecutionDriverGrant,
} from "./goal-execution-session.js";
import {
  assertWorkflowGoalHostLifetimeCurrent,
  workflowGoalHostExecutionContext,
  workflowGoalHostLifetimeSignal,
  workflowGoalHostPolicySource,
  type PreparedWorkflowGoalHostLifetime,
  type WorkflowGoalPolicyHost,
} from "./goal-workflow-runtime.js";

/** Disabled component, not an activation/consent API. Public method presence is
 * metadata capability only, NOT installed/runtime/paid/physical qualification.
 * No SDK import, discovery, registry construction, refresh or fallback lookup.
 */
export const GOAL_SDK_CREDENTIAL_EFFECTS = "no-refresh-no-command" as const;
export interface GoalSdkHostStockAuthSource {
  readonly schema: "sdk-request-auth-provenance/v1";
  readonly source: "stock-builtin";
  readonly overlays: "none";
  readonly providerId: string;
  readonly modelId: string;
  readonly epoch: number;
}
/** PARENT DECISION (GX): provider registered by the owner-PINNED provider extension.
 * Identity only (name@version + file-tree hash + live registered provider/api);
 * auth stays the extension's own ambient auth and is NEVER read by the Goal. */
export interface GoalSdkHostExtensionAuthSource {
  readonly schema: "goal-extension-provenance/v1";
  readonly kind: "pinned-extension";
  readonly name: string;
  readonly version: string;
  readonly identityHash: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly api: string;
}
export type GoalSdkHostAuthSource = GoalSdkHostStockAuthSource | GoalSdkHostExtensionAuthSource;
/** One display line for the consent screen. */
export function formatGoalSdkProvenanceLine(source: Readonly<GoalSdkHostAuthSource>): string {
  return source.schema === "goal-extension-provenance/v1"
    ? `Provenance: pinned-extension ${source.name}@${source.version} (identity ${source.identityHash.slice(0, 12)}) ${source.providerId}/${source.api}`
    : `Provenance: ${source.source} (SDK request-auth provenance)`;
}
export interface GoalSdkHostAvailability {
  readonly available: boolean;
  readonly reason?: string;
}
export interface GoalSdkHostModelInput {
  readonly id: string;
  readonly provider: string;
  readonly model: string;
  readonly effort:
    | "off"
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
    | "max";
  readonly maxTokens: number;
  readonly temperature?: number;
}
const modelBrand: unique symbol = Symbol("goal.sdk.host.model");
export interface GoalSdkHostModel {
  readonly [modelBrand]: true;
}
export interface GoalSdkHostModelDescription {
  readonly bindingId: string;
  readonly sdkRoot: string;
  readonly model: Readonly<GoalSdkModel>;
  readonly options: Readonly<GoalSdkSimpleOptions>;
  readonly authSource: Readonly<GoalSdkHostAuthSource>;
  readonly credentialEffects: typeof GOAL_SDK_CREDENTIAL_EFFECTS;
  readonly authSourceHash: string;
  readonly metadataHash: string;
}
export type GoalSdkHostMetadataResult = Readonly<
  | {
      available: true;
      bindingId: string;
      model: Readonly<GoalSdkModel>;
      options: Readonly<GoalSdkSimpleOptions>;
      metadataHash: string;
      authSource?: Readonly<GoalSdkHostAuthSource>;
      credentialEffects?: typeof GOAL_SDK_CREDENTIAL_EFFECTS;
      authSourceHash?: string;
    }
  | { available: false; reason: string }
>;
export interface GoalSdkHostCredentialInput {
  readonly lifetime: PreparedWorkflowGoalHostLifetime;
  readonly model: GoalSdkHostModel;
  readonly profile: GoalNativeSdkProfile;
  readonly bindingId: string;
  readonly grant: GoalExecutionDriverGrant;
  readonly capture: CapturedExecutionInputs;
  readonly operationId: string;
  readonly signal: AbortSignal;
}

function fail(reason: string): never {
  throw new Error(`GOAL_SDK_HOST_${reason}`);
}
function object(value: unknown): object {
  if (
    !value ||
    (typeof value !== "object" && typeof value !== "function") ||
    types.isProxy(value)
  )
    fail("NON_DATA_OBJECT");
  return value;
}
function fields(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  const v = object(value);
  if (
    Array.isArray(v) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(v))
  )
    fail("OWN_FIELDS_REQUIRED");
  const descriptors = Object.getOwnPropertyDescriptors(v),
    keys = Reflect.ownKeys(descriptors);
  if (
    keys.some(
      (k) => typeof k !== "string" || ![...required, ...optional].includes(k),
    ) ||
    required.some((k) => !Object.hasOwn(descriptors, k)) ||
    Object.values(descriptors).some((d) => !("value" in d) || !d.enumerable)
  )
    fail("OWN_FIELDS_REQUIRED");
  return Object.fromEntries(
    keys.map((k) => [k, descriptors[k as string].value]),
  );
}
function data<T>(value: T): T {
  try {
    return JSON.parse(goalWorkflowJson(value)) as T;
  } catch {
    fail("UNSUPPORTED_NON_DATA_METADATA");
  }
}
function inputData(input: unknown): GoalSdkHostModelInput {
  const v = fields(
    data(input),
    ["id", "provider", "model", "effort", "maxTokens"],
    ["temperature"],
  );
  try {
    id(v.id);
    id(v.provider);
    id(v.model);
  } catch {
    fail("EXACT_MODEL_ID_REQUIRED");
  }
  if (
    typeof v.effort !== "string" ||
    !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(
      v.effort,
    )
  )
    fail("UNSUPPORTED_EFFORT");
  // SAFETY: descriptor-only finite DATA, never a capability. Identity/effort
  // are checked here; the DTO below checks numbers without trimming/clamping.
  return v as unknown as GoalSdkHostModelInput;
}
const modelFields = [
  "id",
  "name",
  "api",
  "provider",
  "baseUrl",
  "reasoning",
  "input",
  "inputLimits",
  "cost",
  "contextWindow",
  "maxTokens",
  "type",
  "thinkingLevelMap",
  "promptCache",
  "compat",
];
// HC: the SDK provider-composer (modelFromDefinition / extensionModelFromDefinition)
// materializes ABSENT optional Model fields as own `undefined` slots. An own-undefined
// optional slot carries no information and is stripped (never hashed, never sealed).
// headers / samplingParams / samplingParamsByThinkingLevel with ANY defined value are
// refused: headers may carry credentials and both sampling maps would change the wire
// outside the approved options (neither the stock nor the extension DTO seals them).
const modelUndefinedStrippable = [
  "inputLimits",
  "promptCache",
  "thinkingLevelMap",
  "compat",
  "type",
  "headers",
  "samplingParams",
  "samplingParamsByThinkingLevel",
];
const modelRefusedWhenDefined = ["headers", "samplingParams", "samplingParamsByThinkingLevel"];
function modelData(selected: object): Record<string, unknown> {
  const descriptors = Object.getOwnPropertyDescriptors(selected);
  const copy: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== "string") fail("UNSUPPORTED_NON_DATA_METADATA");
    const d = descriptors[key];
    if (!("value" in d) || !d.enumerable) fail("UNSUPPORTED_NON_DATA_METADATA"); // never invoke getters
    if (d.value === undefined) {
      if (!modelUndefinedStrippable.includes(key)) fail("UNSUPPORTED_MODEL_SEMANTICS");
      continue;
    }
    if (modelRefusedWhenDefined.includes(key)) fail("UNSUPPORTED_MODEL_SEMANTICS");
    copy[key] = d.value;
  }
  return data(copy);
}
// HK: HC stripping applies ONLY to an owner-pinned extension api (own DATA `api`, never a
// getter). Stock-api models keep the exact pre-HC data(selected) contract: an explicit
// own-undefined slot is never silently erased (UNSUPPORTED_NON_DATA_METADATA).
function pinnedExtensionApi(selected: object): boolean {
  const d = Object.getOwnPropertyDescriptor(selected, "api");
  return !!d && d.enumerable === true && "value" in d && typeof d.value === "string" &&
    GOAL_PROVIDER_EXTENSION_POLICY.some((item) => item.api === d.value);
}
function projection(models: unknown, input: unknown) {
  const selection = inputData(input), list = object(models);
  if (!Array.isArray(list) || Object.getPrototypeOf(list) !== Array.prototype || list.length > 4096)
    fail("BOUNDED_CACHED_MODELS_REQUIRED");
  const slots = Object.getOwnPropertyDescriptors(list);
  if (Reflect.ownKeys(slots).length !== list.length + 1)
    fail("BOUNDED_CACHED_MODELS_REQUIRED");
  const matches: { value: Record<string, unknown>; index: number }[] = [];
  for (let index = 0; index < list.length; index++) {
    const slot = slots[String(index)];
    if (!slot || !slot.enumerable || !("value" in slot)) fail("MODEL_DATA_REQUIRED");
    const v = object(slot.value);
    if (
      Array.isArray(v) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(v))
    )
      fail("MODEL_DATA_REQUIRED");
    // Inspect ONLY own identity DATA for unselected cached models. Never clone
    // unrelated options/headers or invoke a getter while searching a large SDK
    // catalog. Full strict validation still applies to the ONE selected model.
    const providerField = Object.getOwnPropertyDescriptor(v, "provider"), modelField = Object.getOwnPropertyDescriptor(v, "id");
    if (!providerField || !modelField || !providerField.enumerable || !modelField.enumerable ||
        !("value" in providerField) || !("value" in modelField) ||
        typeof providerField.value !== "string" || typeof modelField.value !== "string") fail("MODEL_ID_REQUIRED");
    if (providerField.value === selection.provider && modelField.value === selection.model)
      matches.push({ value: v as Record<string, unknown>, index });
  }
  if (matches.length !== 1)
    fail(matches.length ? "DUPLICATE_MODEL" : "MODEL_UNAVAILABLE");
  const { value: selected, index } = matches[0], model = pinnedExtensionApi(selected) ? modelData(selected) : data(selected);
  if (Object.keys(model).some((k) => !modelFields.includes(k)))
    fail("UNSUPPORTED_MODEL_SEMANTICS");
  // Installed ai 1.5.2 getSupportedThinkingLevels: nonreasoning = off only;
  // null excludes a level; xhigh/max require an explicit non-null mapping.
  const mapping =
    model.thinkingLevelMap === undefined
      ? {}
      : fields(
          model.thinkingLevelMap,
          [],
          ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
        );
  if (
    model.reasoning === false
      ? selection.effort !== "off"
      : mapping[selection.effort] === null ||
        (["xhigh", "max"].includes(selection.effort) &&
          mapping[selection.effort] === undefined)
  )
    fail("UNSUPPORTED_EFFORT_NO_CLAMP");
  const options = {
    maxTokens: selection.maxTokens,
    ...(selection.effort !== "off" ? { reasoning: selection.effort } : {}),
    ...(selection.temperature !== undefined
      ? { temperature: selection.temperature }
      : {}),
    transport: "sse",
    maxRetries: 0,
    disableContinuation: true,
    cacheRetention: "none",
  };
  let request: ReturnType<typeof validateGoalSdkRequest>;
  try {
    request = validateGoalSdkRequest({
      model,
      context: { messages: [] },
      options,
    });
  } catch {
    // GY: ONLY after the stock DTO refuses AND the api is owner-pinned: extension DTO (no clamp).
    // Stock models never reach this branch; the registered-definition cross-check runs at wire open.
    if (!GOAL_PROVIDER_EXTENSION_POLICY.some((item) => item.api === model.api))
      fail("UNSUPPORTED_MODEL_OR_OPTIONS_DTO_NO_CLAMP");
    let dto: ReturnType<typeof validateGoalExtensionModelDto>;
    try { dto = validateGoalExtensionModelDto(model, selection); }
    catch { fail("UNSUPPORTED_MODEL_OR_OPTIONS_DTO_NO_CLAMP"); }
    request = { model: dto.model, context: { messages: [] }, options: dto.options } as unknown as typeof request;
  }
  const result = frozen({
    available: true as const,
    bindingId: selection.id,
    model: request.model,
    options: request.options,
    metadataHash: goalWorkflowHash({
      schema: "goal-sdk-host-metadata-v1",
      model: request.model,
      options: request.options,
    }),
  });
  return { selection: frozen(selection), result, index };
}
function authSourceView(value: unknown): Readonly<GoalSdkHostAuthSource> {
  if (value && typeof value === "object" && !types.isProxy(value) &&
      Object.getOwnPropertyDescriptor(value, "schema")?.value === "goal-extension-provenance/v1")
    return extensionSourceView(value);
  const v = fields(value, [
    "schema",
    "source",
    "overlays",
    "providerId",
    "modelId",
    "epoch",
  ]);
  if (
    v.schema !== "sdk-request-auth-provenance/v1" ||
    v.source !== "stock-builtin" ||
    v.overlays !== "none" ||
    typeof v.providerId !== "string" ||
    typeof v.modelId !== "string" ||
    typeof v.epoch !== "number" ||
    !Number.isSafeInteger(v.epoch) ||
    v.epoch < 0 ||
    Object.is(v.epoch, -0)
  )
    fail("PUBLIC_AUTH_SOURCE_VIEW_REQUIRED");
  id(v.providerId);
  id(v.modelId);
  return frozen({
    schema: v.schema,
    source: v.source,
    overlays: v.overlays,
    providerId: v.providerId,
    modelId: v.modelId,
    epoch: v.epoch,
  });
}
function extensionSourceView(value: unknown): Readonly<GoalSdkHostExtensionAuthSource> {
  const v = fields(value, ["schema", "kind", "name", "version", "identityHash", "providerId", "modelId", "api"]);
  const policy = GOAL_PROVIDER_EXTENSION_POLICY.find((item) => item.api === v.api);
  if (v.schema !== "goal-extension-provenance/v1" || v.kind !== "pinned-extension" || !policy ||
      v.name !== policy.packageName || v.version !== policy.version ||
      typeof v.identityHash !== "string" || !/^[0-9a-f]{64}$/.test(v.identityHash) ||
      typeof v.providerId !== "string" || typeof v.modelId !== "string")
    fail("PUBLIC_AUTH_SOURCE_VIEW_REQUIRED");
  id(v.providerId);
  id(v.modelId);
  return frozen({ schema: v.schema, kind: v.kind, name: v.name, version: v.version, identityHash: v.identityHash,
    providerId: v.providerId, modelId: v.modelId, api: v.api as string });
}
function sourceMetadata(
  result: ReturnType<typeof projection>["result"],
  value: unknown,
) {
  const authSource = authSourceView(value);
  if (
    authSource.providerId !== result.model.provider ||
    authSource.modelId !== result.model.id
  )
    fail("PUBLIC_AUTH_SOURCE_MODEL_MISMATCH");
  const credentialEffects = GOAL_SDK_CREDENTIAL_EFFECTS;
  const authSourceHash = goalWorkflowHash({
    schema: "goal-sdk-auth-source-v2",
    authSource,
    credentialEffects,
  });
  return frozen({
    ...result,
    authSource,
    credentialEffects,
    authSourceHash,
    metadataHash: goalWorkflowHash({
      schema: "goal-sdk-host-metadata-v3",
      model: result.model,
      options: result.options,
      authSource,
      credentialEffects,
      authSourceHash,
    }),
  });
}
/** PUBLIC finite metadata fixture helper ONLY. Its result is DATA, never a model
 * handle, original host, source attestation or paid permission. No callbacks. */
export function inspectGoalSdkHostMetadata(
  models: unknown,
  input: unknown,
  authSource?: unknown,
): GoalSdkHostMetadataResult {
  try {
    const result = projection(models, input).result;
    // Optional fixture DATA is not capture/provenance custody or permission.
    return arguments.length > 2 ? sourceMetadata(result, authSource) : result;
  } catch (error) {
    const d =
      error && typeof error === "object" && !types.isProxy(error)
        ? Object.getOwnPropertyDescriptor(error, "message")
        : undefined;
    const message: unknown = d && "value" in d ? d.value : undefined;
    return Object.freeze({
      available: false,
      reason:
        typeof message === "string" && /^GOAL_SDK_HOST_[A-Z_]+$/.test(message)
          ? message
          : "GOAL_SDK_HOST_UNSUPPORTED_NON_DATA_METADATA",
    });
  }
}

interface Slot {
  readonly chain: readonly object[];
  readonly name: string;
  readonly descriptor: PropertyDescriptor;
}
function slot(value: unknown, name: string, inherited = false): Slot {
  const chain: object[] = [];
  let owner: object | null = object(value);
  while (owner && owner !== Object.prototype && chain.length < 6) {
    object(owner);
    chain.push(owner);
    const descriptor = Object.getOwnPropertyDescriptor(owner, name);
    if (descriptor) {
      if (!("value" in descriptor)) fail("ACCESSOR_ABI_UNSUPPORTED");
      return { chain, name, descriptor };
    }
    if (!inherited) break;
    owner = Object.getPrototypeOf(owner);
  }
  fail("FACADE_ABI_UNAVAILABLE");
}
function slotCurrent(pin: Slot): void {
  pin.chain.forEach((owner, i) => {
    object(owner);
    if (i && Object.getPrototypeOf(pin.chain[i - 1]) !== owner)
      fail("FACADE_METHOD_CHANGED");
    if (i < pin.chain.length - 1 && Object.hasOwn(owner, pin.name))
      fail("FACADE_METHOD_CHANGED");
  });
  const d = Object.getOwnPropertyDescriptor(
      pin.chain[pin.chain.length - 1],
      pin.name,
    ),
    original = pin.descriptor;
  if (
    !d ||
    !("value" in d) ||
    d.value !== original.value ||
    d.writable !== original.writable ||
    d.enumerable !== original.enumerable ||
    d.configurable !== original.configurable
  )
    fail("FACADE_METHOD_CHANGED");
}
interface PublicMethod extends Slot {
  readonly invoke: (...args: unknown[]) => unknown;
}
function method(value: unknown, name: string): PublicMethod {
  const pin = slot(value, name, true),
    fn: unknown = pin.descriptor.value;
  if (typeof fn !== "function" || types.isProxy(fn))
    fail("PUBLIC_PROVENANCE_ABI_REQUIRED");
  // Retain the exact original function/receiver without calling it or reading
  // callable properties (even native bind would consult target name/length).
  const invoke: PublicMethod["invoke"] = (...args) =>
    Function.prototype.apply.call(fn, value, args);
  return { ...pin, invoke };
}
interface Facade {
  readonly registry: object;
  readonly pins: readonly Slot[];
  readonly getAvailable: PublicMethod;
  readonly capture: PublicMethod;
  readonly view: PublicMethod;
  readonly resolve: PublicMethod;
  /** Optional pair is pinned separately: old four-method ABI remains valid. */
  readonly initial?: Readonly<{ start: PublicMethod; view: PublicMethod }>;
}
interface HostBinding {
  readonly registry: unknown;
  readonly sdkRoot: string;
  readonly version: string;
  readonly status: Readonly<GoalSdkHostAvailability>;
  readonly facade?: Facade;
  failure?: Error;
}
const bindings = new WeakMap<object, HostBinding>();
const offlineInstallationRoots = new WeakMap<object, string>();
function facade(registry: unknown): Facade {
  const r = object(registry),
    getAvailable = method(r, "getAvailable"),
    capture = method(r, "captureRequestAuthProvenance"),
    view = method(r, "getRequestAuthProvenanceView"),
    resolve = method(r, "getApiKeyAndHeadersWithProvenance");
  let initial: Facade["initial"];
  try { initial = Object.freeze({ start: method(r, "startRequestAuthOperation"), view: method(r, "getRequestAuthOperationView") }); }
  catch { /* Legacy binding is unchanged; initial operation explicitly unavailable. */ }
  return {
    ...(initial ? { initial } : {}),
    registry: r,
    getAvailable,
    capture,
    view,
    resolve,
    pins: [getAvailable, capture, view, resolve],
  };
}
/** Bind ONCE by exact host reference. No method calls (including getAvailable),
 * credential reads or filesystem discovery. ABI failure is ordinary unavailable
 * DATA and must not prevent nonexecution Goals. Rebinding cannot replace custody. */
export function bindWorkflowGoalSdkHost(
  host: WorkflowGoalPolicyHost,
  registry: unknown,
  sdkRoot: string,
  codingAgentVersion: string,
): Readonly<GoalSdkHostAvailability> {
  if (!host || typeof host !== "object" || types.isProxy(host))
    return Object.freeze({
      available: false,
      reason: "GOAL_SDK_HOST_INVALID_HOST",
    });
  const prior = bindings.get(host);
  if (prior)
    return prior.registry === registry &&
      prior.sdkRoot === sdkRoot &&
      prior.version === codingAgentVersion
      ? prior.status
      : Object.freeze({
          available: false,
          reason: "GOAL_SDK_HOST_REBIND_FORBIDDEN",
        });
  let bound: Facade | undefined, reason: string | undefined;
  try {
    // Retain the trusted original host reference without enumerating its lazy
    // runtime/model accessors. Only registry/model DATA is descriptor-validated;
    // the private lifetime lookup later proves this exact host's ownership.
    if (codingAgentVersion !== "1.5.2") fail("INSTALLED_1_5_2_REQUIRED");
    if (
      typeof sdkRoot !== "string" ||
      !isAbsolute(sdkRoot) ||
      normalize(sdkRoot) !== sdkRoot ||
      sdkRoot.endsWith("/")
    )
      fail("EXACT_SDK_ROOT_REQUIRED");
    bound = facade(registry);
  } catch (error) {
    // Still fail-closed; keep the specific version/root reason so a Pi upgrade
    // that disables paid lanes is visible (docs/usage.md "Requirements").
    const message = error instanceof Error ? error.message : "";
    reason = message === "GOAL_SDK_HOST_INSTALLED_1_5_2_REQUIRED" || message === "GOAL_SDK_HOST_EXACT_SDK_ROOT_REQUIRED"
      ? message : "GOAL_SDK_HOST_PUBLIC_PROVENANCE_ABI_UNAVAILABLE";
  }
  const status = Object.freeze(
    bound ? { available: true } : { available: false, reason: reason! },
  );
  bindings.set(host, {
    registry,
    sdkRoot,
    version: codingAgentVersion,
    status,
    ...(bound ? { facade: bound } : {}),
  });
  return status;
}
/** Metadata-only companion to the unchanged SDK binding. No facade replacement,
 * registry method, discovery or credential access. A different later root refuses
 * without mutating the first binding or any original paid-model reference. */
export function bindWorkflowGoalOfflineSdkInstallation(host: WorkflowGoalPolicyHost, installationRoot: string): boolean {
  if (!host || typeof host !== "object" || types.isProxy(host) ||
      typeof installationRoot !== "string" || !isAbsolute(installationRoot) ||
      normalize(installationRoot) !== installationRoot || installationRoot.endsWith("/")) return false;
  const binding = bindings.get(host);
  if (!binding || binding.version !== "1.5.2" ||
      binding.sdkRoot !== join(installationRoot, "node_modules", "@earendil-works", "pi-ai")) return false;
  const prior = offlineInstallationRoots.get(host);
  if (prior !== undefined) return prior === installationRoot;
  offlineInstallationRoots.set(host, installationRoot);
  return true;
}
/** Fixed OFFLINE factory metadata only. The original host supplied this public
 * package location before admission; no registry method, auth/backend, env or
 * credential is consulted. An unavailable paid provenance ABI is NOT converted
 * into a paid facade or model H1. The offline runner must independently pin and
 * validate the public SDK source and use synthetic responses without networking. */
export function workflowGoalOfflineSdkSource(lifetime: PreparedWorkflowGoalHostLifetime): Readonly<{
  sdkRoot: string; installationRoot: string; version: "1.5.2"; qualification: "offline-public-source-only";
}> {
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const host = workflowGoalHostPolicySource(lifetime), binding = bindings.get(host),
    installationRoot = offlineInstallationRoots.get(host);
  if (!binding || binding.failure || binding.version !== "1.5.2" ||
      typeof binding.sdkRoot !== "string" || !isAbsolute(binding.sdkRoot) ||
      normalize(binding.sdkRoot) !== binding.sdkRoot || binding.sdkRoot.endsWith("/") ||
      typeof installationRoot !== "string" || !isAbsolute(installationRoot) ||
      normalize(installationRoot) !== installationRoot || installationRoot.endsWith("/") ||
      binding.sdkRoot !== join(installationRoot, "node_modules", "@earendil-works", "pi-ai"))
    fail("ORIGINAL_OFFLINE_SDK_SOURCE_UNAVAILABLE");
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  if (bindings.get(workflowGoalHostPolicySource(lifetime)) !== binding || offlineInstallationRoots.get(host) !== installationRoot)
    fail("ORIGINAL_OFFLINE_SDK_SOURCE_CHANGED");
  return Object.freeze({ sdkRoot: binding.sdkRoot, installationRoot,
    version: "1.5.2", qualification: "offline-public-source-only" });
}
function bindingCurrent(binding: HostBinding): Facade {
  if (binding.failure) throw binding.failure;
  try {
    if (!binding.facade) fail("CACHED_FACADE_UNAVAILABLE");
    binding.facade.pins.forEach(slotCurrent);
    return binding.facade;
  } catch {
    binding.failure ??= new Error("GOAL_SDK_HOST_ORIGINAL_FACADE_RETIRED");
    throw binding.failure;
  }
}
interface ModelState {
  readonly lifetime: PreparedWorkflowGoalHostLifetime;
  readonly host: WorkflowGoalPolicyHost;
  readonly binding: HostBinding;
  readonly raw: object;
  /** EXACT SDK-returned opaque reference, never copied, serialized or recreated. */
  readonly source: object;
  readonly selection: GoalSdkHostModelInput;
  readonly description: GoalSdkHostModelDescription;
  /** Present ONLY for pinned-extension provenance: live registered provider object reference. */
  readonly extension?: Readonly<{ provider: object }>;
  failure?: Error;
}
/** Live registry lookup of the extension-registered provider; no auth/stream method is called. */
function registeredExtensionProvider(registry: object, providerId: string): object {
  const ids: unknown = method(registry, "getRegisteredProviderIds").invoke();
  if (!Array.isArray(ids) || !ids.includes(providerId)) fail("EXTENSION_PROVIDER_NOT_REGISTERED");
  const runtime = slot(registry, "runtime").descriptor.value;
  const provider: unknown = method(runtime, "getRegisteredNativeProvider").invoke(providerId);
  if (!provider || typeof provider !== "object" || types.isProxy(provider))
    fail("EXTENSION_PROVIDER_NOT_REGISTERED");
  return provider;
}
/** Builds/re-verifies the pinned-extension record. Refuses unpinned/mismatched extensions. */
function extensionProvenance(registry: object, raw: object, providerId: string, modelId: string) {
  const api = Object.getOwnPropertyDescriptor(raw, "api")?.value;
  if (typeof api !== "string" || !GOAL_PROVIDER_EXTENSION_POLICY.some((item) => item.api === api))
    fail("EXTENSION_PROVIDER_UNPINNED");
  const provider = registeredExtensionProvider(registry, providerId);
  let pin: ReturnType<typeof computeGoalProviderExtensionPin>;
  try { pin = computeGoalProviderExtensionPin(api); } catch { fail("EXTENSION_PROVIDER_UNPINNED"); }
  // HM-H1: the live object must be the one the pinned entry itself registered (SDK runtime attribution).
  const attribution = goalProviderAttributionRefusal(providerId, provider, pin, registry);
  if (attribution) fail(attribution);
  const record = extensionSourceView({ schema: "goal-extension-provenance/v1", kind: "pinned-extension",
    name: pin.packageName, version: pin.version, identityHash: pin.manifestSha256, providerId, modelId, api });
  return { provider, record };
}
/** Pure seam (no lifetime/credential): capture the pinned-extension record from a
 * registry + exact raw model. Throws GOAL_SDK_HOST_EXTENSION_* for anything else. */
export function captureGoalSdkExtensionProvenance(registry: unknown, raw: unknown, providerId: string, modelId: string):
  Readonly<{ provider: object; record: Readonly<GoalSdkHostExtensionAuthSource> }> {
  const built = extensionProvenance(object(registry), object(raw), providerId, modelId);
  return Object.freeze({ provider: built.provider, record: built.record as Readonly<GoalSdkHostExtensionAuthSource> });
}
/** Same identity, same registered provider object/api in the live registry — or refuse. */
export function assertGoalSdkExtensionProvenanceCurrent(registry: unknown, raw: unknown,
  prior: Readonly<{ provider: object; record: Readonly<GoalSdkHostExtensionAuthSource> }>): void {
  let now: ReturnType<typeof extensionProvenance>;
  try { now = extensionProvenance(object(registry), object(raw), prior.record.providerId, prior.record.modelId); }
  catch { fail("EXTENSION_PROVENANCE_DRIFT"); }
  if (now.provider !== prior.provider || goalWorkflowJson(now.record) !== goalWorkflowJson(prior.record))
    fail("EXTENSION_PROVENANCE_DRIFT");
}
function extensionCurrent(state: ModelState, f: Facade): void {
  assertGoalSdkExtensionProvenanceCurrent(f.registry, state.raw,
    { provider: state.extension!.provider, record: state.source as GoalSdkHostExtensionAuthSource });
}
const models = new WeakMap<GoalSdkHostModel, ModelState>();
function original(
  state: Pick<ModelState, "lifetime" | "host" | "binding">,
): Facade {
  assertWorkflowGoalHostLifetimeCurrent(state.lifetime);
  if (
    workflowGoalHostPolicySource(state.lifetime) !== state.host ||
    bindings.get(state.host) !== state.binding
  )
    fail("ORIGINAL_HOST_MISMATCH");
  workflowGoalHostLifetimeSignal(state.lifetime).throwIfAborted();
  return bindingCurrent(state.binding);
}
function current(state: ModelState): void {
  if (state.failure) throw state.failure;
  try {
    const f = original(state);
    const list: unknown = f.getAvailable.invoke();
    original(state);
    const projected = projection(list, state.selection);
    const raw: unknown = Object.getOwnPropertyDescriptor(
      object(list),
      String(projected.index),
    )?.value;
    if (raw !== state.raw) fail("ORIGINAL_MODEL_METADATA_CHANGED");
    if (state.extension) extensionCurrent(state, f);
    const view: unknown = state.extension ? state.source : f.view.invoke(state.source);
    original(state);
    const metadata = sourceMetadata(projected.result, view);
    if (
      metadata.authSourceHash !== state.description.authSourceHash ||
      metadata.metadataHash !== state.description.metadataHash
    )
      fail("ORIGINAL_MODEL_METADATA_CHANGED");
  } catch {
    state.failure ??= new Error("GOAL_SDK_HOST_ORIGINAL_MODEL_RETIRED");
    throw state.failure;
  }
}
export function captureWorkflowGoalSdkModel(
  lifetime: PreparedWorkflowGoalHostLifetime,
  input: GoalSdkHostModelInput,
): GoalSdkHostModel {
  const host = workflowGoalHostPolicySource(lifetime),
    binding = bindings.get(host);
  if (!binding) fail("ORIGINAL_HOST_UNBOUND");
  const custody = { lifetime, host, binding },
    f = original(custody);
  try {
    const list: unknown = f.getAvailable.invoke();
    original(custody);
    const selected = projection(list, input);
    const raw = object(
      Object.getOwnPropertyDescriptor(object(list), String(selected.index))
        ?.value,
    );
    let source: unknown, extension: ModelState["extension"];
    try {
      source = f.capture.invoke(raw); // Stock SDK provenance first, unchanged.
    } catch (stockError) {
      original(custody);
      // GX: ONLY providers registered by the owner-pinned extension; else stock refusal stands.
      let built: ReturnType<typeof extensionProvenance>;
      try {
        built = extensionProvenance(f.registry, raw, selected.result.model.provider, selected.result.model.id);
      } catch { throw stockError; }
      source = built.record;
      extension = Object.freeze({ provider: built.provider });
    }
    original(custody);
    if (!source || typeof source !== "object" || types.isProxy(source))
      fail("PUBLIC_AUTH_SOURCE_HANDLE_REQUIRED");
    const view: unknown = extension ? source : f.view.invoke(source);
    original(custody);
    const metadata = sourceMetadata(selected.result, view);
    const description = frozen({
      bindingId: metadata.bindingId,
      sdkRoot: binding.sdkRoot,
      model: metadata.model,
      options: metadata.options,
      authSource: metadata.authSource,
      credentialEffects: metadata.credentialEffects,
      authSourceHash: metadata.authSourceHash,
      metadataHash: metadata.metadataHash,
    });
    const state: ModelState = {
      lifetime,
      host,
      binding,
      raw,
      source,
      selection: selected.selection,
      description,
      ...(extension ? { extension } : {}),
    };
    current(state);
    const handle = Object.freeze({ [modelBrand]: true as const });
    models.set(handle, state);
    return handle;
  } catch {
    fail("PUBLIC_PROVENANCE_CAPTURE_UNAVAILABLE");
  }
}
/** PRE-WIRE check (GX): call immediately before EACH paid wire. Re-verifies the raw
 * model, facade pins and, for pinned-extension provenance, the same pin identity and
 * the same registered provider object/api in the live registry. Throws before wire. */
export function assertWorkflowGoalSdkModelWireCurrent(handle: GoalSdkHostModel): Readonly<GoalSdkHostAuthSource> {
  const state = models.get(handle);
  if (!state) fail("ORIGINAL_MODEL_HANDLE_REQUIRED");
  current(state);
  return state.description.authSource;
}
/** GY: live custody inputs for the pinned-extension PAID wire (goal-execution-extension-wire).
 * Refuses for stock provenance (stock wire unchanged). Re-verifies before returning. */
export function workflowGoalSdkExtensionWireInputs(handle: GoalSdkHostModel): Readonly<{
  registry: object; raw: object; captured: Readonly<{ provider: object; record: Readonly<GoalSdkHostExtensionAuthSource> }>;
  assertHostCurrent: () => unknown; }> {
  const state = models.get(handle);
  if (!state) fail("ORIGINAL_MODEL_HANDLE_REQUIRED");
  if (!state.extension) fail("EXTENSION_PROVENANCE_REQUIRED");
  current(state);
  return Object.freeze({ registry: bindingCurrent(state.binding).registry, raw: state.raw,
    captured: Object.freeze({ provider: state.extension.provider, record: state.source as GoalSdkHostExtensionAuthSource }),
    assertHostCurrent: () => assertWorkflowGoalSdkModelWireCurrent(handle) });
}
export function describeWorkflowGoalSdkModel(
  handle: GoalSdkHostModel,
): Readonly<GoalSdkHostModelDescription> {
  const state = models.get(handle);
  if (!state) fail("ORIGINAL_MODEL_HANDLE_REQUIRED");
  current(state);
  return state.description;
}

function headerMap(entries: unknown): Map<string, string> {
  const list: unknown = data(entries);
  if (!Array.isArray(list) || list.length > 96)
    fail("AUTH_HEADERS_UNSUPPORTED");
  const result = new Map<string, string>();
  for (const pair of list) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== "string" ||
      pair[0].length > 128 ||
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(pair[0]) ||
      typeof pair[1] !== "string" ||
      pair[1].length > 8192 ||
      /[\x00-\x1f\x7f]/.test(pair[1])
    )
      fail("AUTH_HEADERS_UNSUPPORTED");
    const name = pair[0].toLowerCase();
    if (result.has(name)) fail("AUTH_HEADERS_AMBIGUOUS");
    result.set(name, pair[1]);
  }
  return result;
}
function resolvedHeaderEntries(value: unknown): [string, string][] {
  if (value === undefined) return [];
  const v = object(value);
  if (
    Array.isArray(v) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(v))
  )
    fail("AUTH_HEADERS_UNSUPPORTED");
  const descriptors = Object.getOwnPropertyDescriptors(v),
    keys = Reflect.ownKeys(descriptors);
  if (
    keys.length > 96 ||
    keys.some((k) => typeof k !== "string") ||
    Object.values(descriptors).some((d) => !("value" in d) || !d.enumerable)
  )
    fail("AUTH_HEADERS_UNSUPPORTED");
  const entries = keys.map((k) => [k, descriptors[k as string].value]);
  headerMap(entries);
  // Primitive-only header pairs were checked above. Not a capability.
  return entries as [string, string][];
}
/** Pure SYNTHETIC DATA comparator, never an original wire/paid/source guard.
 * Every resolved header must survive unchanged; SDK's other headers may coexist.
 * No injection, omission, case-duplicate merging or value normalization. */
export function assertGoalSdkAuthHeadersMatch(
  resolved: unknown,
  wire: unknown,
): void {
  const expected = headerMap(resolvedHeaderEntries(resolved)),
    actual = headerMap(wire);
  for (const [name, value] of expected)
    if (actual.get(name) !== value) fail("AUTH_WIRE_HEADERS_MISMATCH");
}
function assertWireCredential(
  wire: GoalSdkWireRequest,
  model: GoalSdkModel,
  apiKey: string,
): void {
  const headers = headerMap(wire.headers);
  let url: URL;
  try {
    url = new URL(wire.url);
  } catch {
    fail("AUTH_WIRE_ENDPOINT_UNSUPPORTED");
  }
  const bearer = headers.get("authorization"),
    key = headers.get("x-api-key"),
    google = headers.get("x-goog-api-key"),
    query = url.searchParams.get("key");
  if (model.provider === "anthropic") {
    if (
      !(
        (key === apiKey && bearer === undefined) ||
        (bearer === `Bearer ${apiKey}` && key === undefined)
      ) ||
      google !== undefined ||
      query !== null
    )
      fail("AUTH_WIRE_CREDENTIAL_MISMATCH");
  } else if (model.provider === "google") {
    if (
      !(
        (google === apiKey && query === null) ||
        (query === apiKey && google === undefined)
      ) ||
      bearer !== undefined ||
      key !== undefined
    )
      fail("AUTH_WIRE_CREDENTIAL_MISMATCH");
  } else if (
    bearer !== `Bearer ${apiKey}` ||
    key !== undefined ||
    google !== undefined ||
    query !== null
  ) {
    fail("AUTH_WIRE_CREDENTIAL_MISMATCH");
  }
}
/** SDK wire DATA copy under the SAME existing private-frame byte/node/string
 * bounds, not Goal authority JSON. Own descriptor validation precedes header
 * iteration; the supplied model/limits are the original validated metadata.
 * This helper never proves auth, source origin or physical effect permission. */
export function snapshotGoalSdkHostWire(wire: unknown, model: GoalSdkModel, limits: Parameters<typeof validateGoalSdkWire>[2]): GoalSdkWireRequest {
  return validateGoalSdkWire(JSON.parse(goalSdkJson(wire)), model, limits);
}

/** Active original PUBLIC bound lookup only, after genuine paid Core authority.
 * Requires SDK refusal of credential commands and OAuth refresh; no compatibility
 * fallback. Original storage reads may outlive cancellation; never join them as
 * cleanup, retry or treat this candidate API as production approval.
 */
export async function resolveWorkflowGoalSdkCredential(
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

/** Explicit INACTIVE V3 seam. Never project this full profile into V2, replace
 * its H3 after lookup, or accept an actor-selected alternative as membership.
 */
export interface GoalSdkHostCredentialInputV3 {
  readonly lifetime: PreparedWorkflowGoalHostLifetime;
  readonly model: GoalSdkHostModel;
  readonly profile: GoalNativeSdkProfileV3;
  readonly bindingId: string;
  readonly grant: GoalExecutionDriverGrant;
  readonly capture: CapturedExecutionInputs;
  readonly operationId: string;
  readonly signal: AbortSignal;
}
const credentialV3Brand: unique symbol = Symbol("goal.sdk.host.credential.v3");
/** Opaque private selection custody ONLY, not Core/request/science authority.
 * Symbol copies, JSON, profile hashes and fixture DATA cannot issue membership.
 */
export interface GoalSdkHostCredentialV3 {
  readonly [credentialV3Brand]: true;
}
/** HOST ONLY secret port. Never expose to actors, serialize or journal. A future
 * transport MUST match the complete approved H3 and binding, not selected V2.
 * Source is an immutable alternative from that H3, NOT source-origin proof.
 */
export interface GoalSdkHostSecretPortV3 extends GoalNativeSdkCredential {
  readonly profileHash: string;
  readonly bindingId: string;
  readonly regimeId: GoalNativeSdkSourceVariantV3["id"];
  readonly source: GoalNativeSdkSourceVariantV3["source"];
}
interface CredentialV3State {
  readonly lifetime: PreparedWorkflowGoalHostLifetime;
  readonly model: GoalSdkHostModel;
  readonly originalModel: ModelState;
  readonly capture: CapturedExecutionInputs;
  readonly captured: ReturnType<typeof goalExecutionCapturedSnapshot>;
  readonly grant: GoalExecutionDriverGrant;
  readonly operationId: string;
  readonly signal: AbortSignal;
  readonly fullProfile: ReturnType<typeof snapshotGoalNativeSdkProfileV3>;
  readonly binding: GoalNativeSdkBindingV3;
  readonly variant: GoalNativeSdkSourceVariantV3;
  readonly apiKey: string;
  readonly check: () => void;
  readonly assertWireCurrent: (wire: GoalSdkWireRequest) => void;
  used: boolean;
}
const credentialsV3 = new WeakMap<GoalSdkHostCredentialV3, CredentialV3State>();

/** Original paid bound lookup -> selection from OWNED immutable full H3 ->
 * opaque private handle. No SDK worker, transport, activation, new grant or
 * cleanup registration. Unresolved SDK reads are NEVER joined as cleanup/UI/
 * outer driver/Root drain, retried, or treated as proof of physical release.
 */
export async function resolveWorkflowGoalSdkCredentialV3(
  input: Readonly<GoalSdkHostCredentialInputV3>,
): Promise<GoalSdkHostCredentialV3> {
  // Descriptor guards precede extraction; no reconstructed capability references.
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
  // Take ownership BEFORE lookup, retaining ALL alternatives and the SAME H3.
  // Never consult the actor's raw profile again; later mutations cannot rewrite
  // this frozen owned commitment. Live capture/paid/SDK checks remain required.
  const fullProfile = snapshotGoalNativeSdkProfileV3(profile);
  if (
    fullProfile.profileHash !== captured.profileHash ||
    fullProfile.profile.sdkRoot !== state.binding.sdkRoot ||
    bindingId !== state.description.bindingId
  )
    fail("WHOLE_PAID_PROFILE_MISMATCH");
  const selected = fullProfile.profile.bindings.filter(
    (b) => b.id === bindingId,
  );
  if (
    selected.length !== 1 ||
    selected[0].authSourceHash !== state.description.authSourceHash ||
    goalWorkflowHash({ model: selected[0].model, options: selected[0].options }) !==
      goalWorkflowHash({ model: state.description.model, options: state.description.options })
  )
    fail("PAID_BINDING_MISMATCH");
  const binding = selected[0];
  // Fixed ORIGINAL closures only, never an input callback or JSON checker.
  const check = () => {
    paid();
    if (models.get(model) !== state || state.lifetime !== lifetime)
      fail("ORIGINAL_MODEL_HANDLE_REQUIRED");
    current(state); // Original raw model, private SDK source view and facade pins.
    paid();
  };
  check();
  try {
    await assertGoalExecutionCaptureCurrent(capture);
  } catch {
    check();
    fail("ORIGINAL_CAPTURE_UNAVAILABLE");
  }
  check(); // After EVERY await/error, before the SINGLE original bound lookup.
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
  let authSnapshot: Readonly<{
    apiKey: string;
    expected: Readonly<Record<string, string>>;
  }>;
  try {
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
    if (auth.env !== undefined) fields(auth.env, []); // Empty DATA only; never forward.
    const headers = Object.freeze(
      resolvedHeaderEntries(auth.headers).map((pair) => Object.freeze(pair)),
    );
    authSnapshot = Object.freeze({
      apiKey: auth.apiKey,
      expected: Object.freeze(Object.fromEntries(headers)),
    });
  } catch {
    check();
    fail("PUBLIC_BOUND_AUTH_UNSUPPORTED"); // No raw secret/result/error escapes.
  }
  // Snapshot the auth DTO before awaiting; later SDK result/header mutation is
  // inert. Revalidate the original capture and paid/source state BEFORE selection.
  check();
  try {
    await assertGoalExecutionCaptureCurrent(capture);
  } catch {
    check();
    fail("ORIGINAL_CAPTURE_UNAVAILABLE");
  }
  check();
  const { apiKey, expected } = authSnapshot;
  const { api, provider, baseUrl } = state.description.model;
  const regimeId = classifyGoalSdkCredentialRegime({ api, provider, baseUrl }, apiKey);
  const variants = binding.sourceVariants.filter((variant) => variant.id === regimeId);
  if (variants.length !== 1) fail("PAID_SOURCE_VARIANT_MISMATCH");
  const variant = variants[0]; // Exact immutable member of the complete approved H3.
  const assertWireCurrent = (wire: GoalSdkWireRequest): void => {
    check();
    try {
      const checked = snapshotGoalSdkHostWire(
        wire, state.description.model, fullProfile.profile.limits,
      );
      assertGoalSdkAuthHeadersMatch(expected, checked.headers);
      assertWireCredential(checked, state.description.model, apiKey);
    } catch {
      check();
      fail("AUTH_WIRE_UNSUPPORTED");
    }
    check();
  };
  check();
  const handle = Object.freeze({ [credentialV3Brand]: true as const });
  credentialsV3.set(handle, {
    lifetime, model, originalModel: state, capture, captured, grant, operationId,
    signal, fullProfile, binding, variant, apiKey, check, assertWireCurrent, used: false,
  });
  return handle;
}

/** HOST ONLY one-use take. Genuine lifetime FIRST; private issuer, same lifetime
 * and nonuse next; consume BEFORE original metadata callbacks/checks. A failed
 * take never reopens. No credential lookup or authority issuance occurs here.
 */
export function takeWorkflowGoalSdkCredentialV3(
  lifetime: PreparedWorkflowGoalHostLifetime,
  handle: GoalSdkHostCredentialV3,
): Readonly<GoalSdkHostSecretPortV3> {
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const issued = credentialsV3.get(handle);
  if (!issued || issued.lifetime !== lifetime || issued.used)
    fail("ORIGINAL_UNUSED_CREDENTIAL_V3_REQUIRED");
  issued.used = true;
  issued.check();
  const port: Readonly<GoalSdkHostSecretPortV3> = Object.freeze({
    apiKey: issued.apiKey,
    assertWireCurrent: issued.assertWireCurrent,
    profileHash: issued.fullProfile.profileHash,
    bindingId: issued.binding.id,
    regimeId: issued.variant.id,
    source: issued.variant.source,
  });
  issued.check();
  return port;
}


/** Native Node require(ESM) uses the canonical file URL's existing module job,
 * not jiti's transpilation cache, a worker/vm, or a second SDK installation.
 * Source observation alone is never sufficient: the original receiver must
 * pass the pinned module's constructor AND module-local WeakMap checks.
 * No model catalog, credential resolution, refresh or final frame is requested.
 * The pre-aborted operation proves operation custody but cannot start auth. */
function assertInitialSdkRegistryRealm(binding: HostBinding, original: Facade): void {
  const registry = original.registry;
  const prototype = Object.getPrototypeOf(registry);
  if (!prototype || types.isProxy(prototype)) fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  const constructor = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
  // Ordinary DTOs refuse before consulting the native SDK module cache.
  if (typeof constructor !== "function" || types.isProxy(constructor) ||
      Object.getOwnPropertyDescriptor(constructor, "name")?.value !== "ModelRegistry")
    fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  const root = dirname(dirname(dirname(binding.sdkRoot)));
  if (root !== INITIAL_SDK_PACKAGE || !process.features.require_module)
    fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  const nativeRequire = createRequire(pathToFileURL(join(root, "package.json")));
  const loaded = (relative: string): Record<string, unknown> => {
    const path = join(root, relative);
    if (nativeRequire.resolve(path) !== path) fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
    const namespace: unknown = nativeRequire(path);
    if (!types.isModuleNamespaceObject(namespace)) fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
    return namespace as Record<string, unknown>;
  };
  const Registry = loaded("dist/core/model-registry.js").ModelRegistry;
  const Runtime = loaded("dist/core/model-runtime.js").ModelRuntime;
  const provenanceModule = loaded("dist/core/request-auth-provenance.js");
  const Core = loaded("node_modules/@earendil-works/pi-agent-core/dist/index.js").Agent;
  const CoreImplementation = loaded("node_modules/@earendil-works/pi-agent-core/dist/agent.js").Agent;
  if (typeof Registry !== "function" || typeof Runtime !== "function" || typeof Core !== "function" ||
      constructor !== Registry || prototype !== Registry.prototype || Core !== CoreImplementation ||
      typeof Object.getOwnPropertyDescriptor(Core.prototype, "isFinalRequest")?.value !== "function")
    fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  const runtime = object(Object.getOwnPropertyDescriptor(registry, "runtime")?.value);
  if (Object.getPrototypeOf(runtime) !== Runtime.prototype) fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  const methods = [original.getAvailable, original.capture, original.view, original.resolve,
    original.initial!.start, original.initial!.view];
  for (const pin of methods) {
    slotCurrent(pin);
    if (pin.chain.length !== 2 || pin.chain[1] !== Registry.prototype ||
        Object.getOwnPropertyDescriptor(Registry.prototype, pin.name)?.value !== pin.descriptor.value)
      fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  }
  // Read only the already-built snapshot's DATA descriptors. No getAvailable,
  // getModels, provider auth, credential store read or caller getter is invoked.
  const snapshot = object(Object.getOwnPropertyDescriptor(runtime, "snapshot")?.value);
  const all = object(Object.getOwnPropertyDescriptor(snapshot, "all")?.value);
  if (!Array.isArray(all)) fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  const length = Object.getOwnPropertyDescriptor(all, "length")?.value;
  if (!Number.isSafeInteger(length) || length < 1 || length > 16384)
    fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  let model: object | undefined;
  for (let i = 0; i < length; i++) {
    const candidate = object(Object.getOwnPropertyDescriptor(all, String(i))?.value);
    if (Object.getOwnPropertyDescriptor(candidate, "provider")?.value === "openai") { model = candidate; break; }
  }
  if (!model) fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  // Both calls must succeed in CT's own module-local registry/runtime/handle
  // maps. Object.create(CT.prototype), copied methods and runtime grafts fail.
  const provenance = original.capture.invoke(model);
  const view = object(original.view.invoke(provenance));
  if (typeof provenanceModule.getRequestAuthProvenanceView !== "function" ||
      Reflect.apply(provenanceModule.getRequestAuthProvenanceView, undefined, [runtime, provenance]) !== view)
    fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  if (Object.getOwnPropertyDescriptor(view, "schema")?.value !== "sdk-request-auth-provenance/v1" ||
      Object.getOwnPropertyDescriptor(view, "providerId")?.value !== "openai")
    fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  const controller = new AbortController(); controller.abort();
  const operation = original.initial!.start.invoke(model, provenance,
    { signal: controller.signal, credentialEffects: GOAL_SDK_CREDENTIAL_EFFECTS, timeoutMs: 1 });
  // CT checks the abort before launching the resolver; origin metadata remains
  // readable after stop. Never consume response/auth or mint a Core request.
  const operationView = object(original.initial!.view.invoke(operation));
  if (typeof provenanceModule.getRequestAuthOperationView !== "function" ||
      Reflect.apply(provenanceModule.getRequestAuthOperationView, undefined, [runtime, operation]) !== operationView)
    fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
  if (Object.getOwnPropertyDescriptor(operationView, "schema")?.value !== "sdk-owned-request-auth-operation/v1" ||
      Object.getOwnPropertyDescriptor(operationView, "providerId")?.value !== "openai")
    fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED");
}

/** Qualification only: all source and receiver checks are fresh. The native
 * supplier's import latch and bootstrap sdkEntry refusal remain independent. */
function assertInitialSdkInstalledRealmQualified(binding: HostBinding): void {
  const original = bindingCurrent(binding), pair = original.initial;
  if (!pair) fail("INITIAL_SDK_OWNED_OPERATION_PAIR_REQUIRED");
  slotCurrent(pair.start); slotCurrent(pair.view);
  assertInitialSdkHostSourceCurrent(binding.sdkRoot, binding.version);
  assertInitialNativeHelperSourceCurrent();
  // No cached source success: method/member drift still refuses on exit.
  if (bindingCurrent(binding) !== original) fail("INITIAL_ORIGINAL_REQUEST_CHANGED");
  slotCurrent(pair.start); slotCurrent(pair.view);
  try { assertInitialSdkRegistryRealm(binding, original); }
  catch { fail("INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED"); }
  if (bindingCurrent(binding) !== original) fail("INITIAL_ORIGINAL_REQUEST_CHANGED");
  slotCurrent(pair.start); slotCurrent(pair.view);
}

/** INITIAL original request only. This is not the paid V3 resolver and accepts
 * no paid grant, capture DTO, public host replacement or caller model/options.
 * Unknown scopes/claims refuse before catalog, source or credential access. */
export function startWorkflowGoalInitialSdkAuth(input: Readonly<{
  request: WorkflowGoalInitialSdkRequest; reservation: object; signal: AbortSignal;
  timeoutMs: number; register(resource: InitialSdkOwnedAuth): void;
}>): InitialSdkOwnedAuth {
  const custody = () => assertWorkflowGoalInitialSdkRequest(input.request, input.reservation, input.signal);
  const originalRequest = custody(), host = workflowGoalHostPolicySource(originalRequest.lifetime), binding = bindings.get(host);
  // This staged source is fixed, not discovered from env/config/PATH or a DTO.
  const fixedRoot = join(INITIAL_SDK_PACKAGE, "node_modules/@earendil-works/pi-ai");
  if (!binding || binding.sdkRoot !== fixedRoot) fail("INITIAL_FIXED_SDK_SOURCE_REQUIRED");
  const f = bindingCurrent(binding), pair = f.initial;
  if (!pair) fail("INITIAL_SDK_OWNED_OPERATION_PAIR_REQUIRED");
  slotCurrent(pair.start); slotCurrent(pair.view);
  assertInitialSdkInstalledRealmQualified(binding);
  const slash = originalRequest.declaredModel.indexOf("/"), provider = originalRequest.declaredModel.slice(0, slash), model = originalRequest.declaredModel.slice(slash + 1);
  const list = object(f.getAvailable.invoke());
  if (!Array.isArray(list) || types.isProxy(list) || list.length > 4096) fail("INITIAL_EXACT_CACHED_MODEL_REQUIRED");
  const ds = Object.getOwnPropertyDescriptors(list);
  if (Reflect.ownKeys(ds).length !== list.length + 1) fail("INITIAL_EXACT_CACHED_MODEL_REQUIRED");
  const matches: object[] = [];
  for (let i = 0; i < list.length; i++) {
    const d = ds[String(i)]; if (!d || !("value" in d) || !d.enumerable) fail("INITIAL_EXACT_CACHED_MODEL_REQUIRED");
    const raw = object(d.value), p = Object.getOwnPropertyDescriptor(raw, "provider"), m = Object.getOwnPropertyDescriptor(raw, "id");
    if (!p || !m || !("value" in p) || !("value" in m)) fail("INITIAL_EXACT_CACHED_MODEL_REQUIRED");
    if (p.value === provider && m.value === model) matches.push(raw);
  }
  if (matches.length !== 1) fail("INITIAL_EXACT_CACHED_MODEL_REQUIRED");
  const raw = matches[0]!, rawSnapshot = goalWorkflowJson(data(raw));
  custody(); const provenance = object(f.capture.invoke(raw));
  const source = authSourceView(f.view.invoke(provenance));
  if (source.schema !== "sdk-request-auth-provenance/v1") fail("INITIAL_STOCK_PROVENANCE_REQUIRED");
  if (source.providerId !== provider || source.modelId !== model) fail("INITIAL_AUTH_SOURCE_MODEL_MISMATCH");
  const check = () => {
    if (custody() !== originalRequest || workflowGoalHostPolicySource(originalRequest.lifetime) !== host || bindings.get(host) !== binding || bindingCurrent(binding) !== f)
      fail("INITIAL_ORIGINAL_REQUEST_CHANGED");
    slotCurrent(pair.start); slotCurrent(pair.view);
    if (goalWorkflowJson(data(raw)) !== rawSnapshot || goalWorkflowJson(authSourceView(f.view.invoke(provenance))) !== goalWorkflowJson(source))
      fail("INITIAL_ORIGINAL_MODEL_OR_EPOCH_CHANGED");
    custody();
  };
  assertInitialSdkSourceCurrent(); check();
  const operation = pair.start.invoke(raw, provenance, { signal: input.signal, credentialEffects: GOAL_SDK_CREDENTIAL_EFFECTS, timeoutMs: input.timeoutMs });
  // The observer stops a started operation even if private origin inspection
  // throws, without adopting an unverified terminal or exporting the SDK error.
  return observeInitialSdkOwnedAuth({ operation, readView: () => pair.view.invoke(operation), provider, model, epoch: source.epoch,
    signal: input.signal, timeoutMs: input.timeoutMs,
    check: () => { check(); assertInitialSdkSourceCurrent(); check(); }, register: input.register });
}

/** Closed supplier nomination DATA only. It neither selects a backend launch
 * nor mints request/seal/currentness/ACK authority. Even a genuine CT realm is
 * only a dormant candidate: bootstrap sdkEntry and the independent supplier
 * import latch remain refused. Installed/foreign/DTO registries have no fallback.
 * Re-observe on every call; do not cache this description as qualification. */
export function describeWorkflowGoalInitialSdkSupplier(host: WorkflowGoalPolicyHost):
  | Readonly<{ status: "refused"; reason: "INITIAL_ORIGINAL_HOST_UNQUALIFIED"; sdkEntry: "refused"; importAdmitted: false }>
  | Readonly<{ status: "dormant"; supplier: typeof INITIAL_SDK_NATIVE_SUPPLIER; sdkEntry: "refused"; importAdmitted: false }> {
  if (!workflowGoalInitialSdkPortAvailable(host))
    return Object.freeze({ status: "refused", reason: "INITIAL_ORIGINAL_HOST_UNQUALIFIED", sdkEntry: "refused", importAdmitted: false });
  return Object.freeze({ status: "dormant", supplier: INITIAL_SDK_NATIVE_SUPPLIER, sdkEntry: "refused", importAdmitted: false });
}

/** Initial qualification observation, not the ordinary binding status. Missing
 * optional pair/fixed source OR unqualified installed realm is unavailable.
 * Ordinary four-argument host binding and legacy Goal behavior are unchanged.
 * Never call getAvailable, async refresh or credential resolution here. CT's
 * metadata provenance and pre-aborted operation prove private receiver custody. */
export function workflowGoalInitialSdkPortAvailable(host: WorkflowGoalPolicyHost): boolean {
  try {
    const binding = bindings.get(host);
    if (!binding || binding.sdkRoot !== join(INITIAL_SDK_PACKAGE, "node_modules/@earendil-works/pi-ai")) return false;
    const pair = bindingCurrent(binding).initial;
    if (!pair) return false;
    slotCurrent(pair.start); slotCurrent(pair.view);
    assertInitialSdkInstalledRealmQualified(binding);
    return true;
  } catch { return false; }
}
