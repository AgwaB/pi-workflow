/** PURE DATA: full alternative-source commitment, not selection or authority.
 * No original observation membership, source origin/currentness, scientific SDK
 * qualification or paid permission is established. Original constructors,
 * secret classifiers, actual-proof custody and Root budget assembly are OUT OF
 * SCOPE. A synthetic regime ID never identifies an actual credential kind.
 */
import { isAbsolute, normalize } from "node:path";
import { types } from "node:util";
import { digest, frozen, goalWorkflowHash, id } from "./goal-json.js";
import {
  sdkFields,
  validateGoalSdkLimits,
  validateGoalSdkRequest,
  type GoalSdkLimits,
  type GoalSdkModel,
  type GoalSdkRequest,
  type GoalSdkSimpleOptions,
} from "./goal-execution-sdk-realm.js";
import {
  goalSdkSyntheticRegimes,
  type GoalSdkSyntheticRegimeId,
} from "./goal-execution-sdk-regimes.js";
import {
  snapshotGoalSdkSourceInstall,
  type GoalSdkSourceInstall,
} from "./goal-execution-sdk-source.js";

type EnforceSource = Extract<
  GoalSdkSourceInstall,
  { readonly mode: "enforce" }
>;
export interface GoalNativeSdkSourceVariantV3 {
  readonly id: GoalSdkSyntheticRegimeId;
  readonly source: EnforceSource;
}
export interface GoalNativeSdkBindingV3 {
  readonly id: string;
  readonly model: GoalSdkModel;
  readonly options: GoalSdkSimpleOptions;
  readonly authSourceHash: string;
  readonly sourceVariants: readonly GoalNativeSdkSourceVariantV3[];
}
export interface GoalNativeSdkProfileV3 {
  readonly schema: "goal-native-sdk-profile-v3";
  readonly sourceSelector: "pi-ai-1.5.2-adapter-predicates-v1";
  readonly baseProfileHash: string;
  readonly scheduleHash: string;
  readonly bootstrapDigest: string;
  readonly sdkRoot: string;
  /** Subordinate DATA cap only; no remaining-request or Root authority. */
  readonly maximumRequests: number;
  readonly limits: Readonly<GoalSdkLimits>;
  readonly bindings: readonly GoalNativeSdkBindingV3[];
}
const SCHEMA = "goal-native-sdk-profile-v3";
const SELECTOR = "pi-ai-1.5.2-adapter-predicates-v1";
const NODE_FIELDS = [
  "version",
  "v8",
  "modules",
  "platform",
  "arch",
  "executable",
] as const;
const SOURCE_LIMITS = [
  "maxRoots",
  "maxEntries",
  "maxFiles",
  "maxFileBytes",
  "maxTotalBytes",
  "maxDepth",
];
function invalid(): never {
  throw new Error("Goal native SDK V3 exact profile DATA required");
}
function values(value: unknown, min: number, max: number): unknown[] {
  if (
    types.isProxy(value) ||
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length < min ||
    value.length > max
  )
    invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length !== value.length + 1) invalid();
  // Check every descriptor BEFORE copying any element, including hidden slots.
  for (let i = 0; i < value.length; i++) {
    const field = descriptors[String(i)];
    if (!field || !field.enumerable || !("value" in field)) invalid();
  }
  return Array.from(
    { length: value.length },
    (_, i) => descriptors[String(i)].value,
  );
}
function scalar(value: unknown): void {
  if (
    value !== null &&
    typeof value !== "string" &&
    typeof value !== "boolean" &&
    !(typeof value === "number" && Number.isFinite(value))
  )
    invalid();
}
function scalarFields(value: unknown, required: readonly string[]) {
  const data = sdkFields(value, required);
  for (const item of Object.values(data)) scalar(item);
  return data;
}
/** Rebuild only the already bounded, schema-checked SDK JSON view from own
 * data descriptors. NEVER native-clone a caller: prototype checks cannot reveal
 * Map/Set internal slots, and structuredClone would traverse unchecked entries.
 * Numeric leaves come from checked descriptors so permitted -0 is not lost.
 * This is not another decoder/codec or an unbounded walk of caller internals.
 */
function ownCheckedRequestData(raw: unknown, checked: unknown): unknown {
  if (checked === null || typeof checked !== "object") {
    if (typeof checked === "number") {
      if (typeof raw !== "number" || !Number.isFinite(raw) || raw !== checked) invalid();
      return raw;
    }
    return checked;
  }
  if (!raw || typeof raw !== "object" || types.isProxy(raw) ||
      types.isMap(raw) || types.isSet(raw) || types.isWeakMap(raw) || types.isWeakSet(raw) ||
      types.isDate(raw) || types.isRegExp(raw) || types.isBoxedPrimitive(raw) ||
      types.isAnyArrayBuffer(raw) || types.isArrayBufferView(raw) || types.isPromise(raw) ||
      types.isNativeError(raw) || types.isArgumentsObject(raw) || types.isModuleNamespaceObject(raw) ||
      types.isKeyObject(raw) || types.isCryptoKey(raw)) invalid();
  const array = Array.isArray(checked), prototype = Object.getPrototypeOf(raw);
  if (Array.isArray(raw) !== array ||
      (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null)) invalid();
  const source = Object.getOwnPropertyDescriptors(raw);
  const expected = Object.getOwnPropertyDescriptors(checked);
  const keys = Object.keys(checked);
  if (Reflect.ownKeys(source).length !== keys.length + (array ? 1 : 0)) invalid();
  const owned: object = array ? [] : {};
  for (const key of keys) {
    const descriptor = source[key];
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) invalid();
    Object.defineProperty(owned, key, {
      value: ownCheckedRequestData(descriptor.value, expected[key].value),
      enumerable: true, configurable: true, writable: true,
    });
  }
  return owned;
}

/** Finite SOURCE DTO paths only, NOT another JSON codec. Preflight the entire
 * source graph before the existing snapshot's Node metadata check/copy. Keep
 * large catalogs outside both small Goal JSON and the SDK request-frame codec.
 * Semantic validation/digests remain solely the dedicated source validator's.
 */
function preflightSource(value: unknown): void {
  const source = sdkFields(value, [
    "catalog",
    "entryParentURL",
    "mode",
    "proof",
  ]);
  if (source.mode !== "enforce" || typeof source.entryParentURL !== "string")
    invalid();
  const catalog = sdkFields(source.catalog, [
    "schema",
    "node",
    "limits",
    "packages",
    "files",
    "digest",
  ]);
  scalar(catalog.schema);
  scalar(catalog.digest);
  scalarFields(catalog.node, NODE_FIELDS);
  scalarFields(catalog.limits, SOURCE_LIMITS);
  for (const row of values(catalog.packages, 1, 256))
    scalarFields(row, ["path", "name", "version"]);
  for (const row of values(catalog.files, 1, 20_000))
    scalarFields(row, ["path", "kind", "sha256", "bytes"]);
  const proof = sdkFields(source.proof, [
    "schema",
    "catalogDigest",
    "node",
    "entryParentURL",
    "resolutions",
    "loads",
    "digest",
  ]);
  for (const key of ["schema", "catalogDigest", "entryParentURL", "digest"])
    scalar(proof[key]);
  scalarFields(proof.node, NODE_FIELDS);
  for (const row of values(proof.resolutions, 1, 50_000)) {
    const resolution = sdkFields(
      row,
      ["specifier", "parentURL", "conditions", "attributes", "url"],
      ["missing"],
    );
    for (const key of ["specifier", "parentURL", "url"])
      scalar(resolution[key]);
    if (Object.hasOwn(resolution, "missing")) scalar(resolution.missing);
    for (const condition of values(resolution.conditions, 0, 32))
      scalar(condition);
    // The sole variable-key SOURCE leaf is a bounded string attributes map.
    const attributes = resolution.attributes;
    if (
      !attributes ||
      typeof attributes !== "object" ||
      types.isProxy(attributes) ||
      Array.isArray(attributes)
    )
      invalid();
    const prototype = Object.getPrototypeOf(attributes);
    if (prototype !== Object.prototype && prototype !== null) invalid();
    const keys = Reflect.ownKeys(attributes);
    if (keys.length > 16 || keys.some((key) => typeof key !== "string"))
      invalid();
    const fields = sdkFields(attributes, keys as string[]);
    if (Object.values(fields).some((item) => typeof item !== "string"))
      invalid();
  }
  for (const row of values(proof.loads, 1, 50_000))
    scalarFields(row, ["url", "format", "sha256", "bytes"]);
}

/** Own/freeze the complete raw V3 profile BEFORE projecting its identity. The
 * wrapper is not a raw profile; snapshot.profile can be validated again.
 * Source metadata consistency is not source-origin authentication. Existing
 * source validation checks Node metadata, never reads cataloged package bytes.
 */
export function snapshotGoalNativeSdkProfileV3(value: unknown): Readonly<{
  profile: Readonly<GoalNativeSdkProfileV3>;
  profileHash: string;
}> {
  const data = sdkFields(value, [
    "schema",
    "sourceSelector",
    "baseProfileHash",
    "scheduleHash",
    "bootstrapDigest",
    "sdkRoot",
    "maximumRequests",
    "limits",
    "bindings",
  ]);
  if (data.schema !== SCHEMA || data.sourceSelector !== SELECTOR) invalid();
  digest(data.baseProfileHash);
  digest(data.scheduleHash);
  digest(data.bootstrapDigest);
  const sdkRoot = data.sdkRoot,
    maximumRequests = data.maximumRequests;
  if (
    typeof sdkRoot !== "string" ||
    !isAbsolute(sdkRoot) ||
    normalize(sdkRoot) !== sdkRoot ||
    sdkRoot.endsWith("/") ||
    typeof maximumRequests !== "number" ||
    !Number.isSafeInteger(maximumRequests) ||
    maximumRequests < 1 ||
    maximumRequests > 10000
  )
    invalid();
  const limits = validateGoalSdkLimits(data.limits),
    seen = new Set<string>();
  const prepared = values(data.bindings, 1, 128).map((value) => {
    const binding = sdkFields(value, [
      "id",
      "model",
      "options",
      "authSourceHash",
      "sourceVariants",
    ]);
    if (typeof binding.id !== "string") invalid();
    id(binding.id);
    digest(binding.authSourceHash);
    if (seen.has(binding.id)) invalid();
    seen.add(binding.id);
    const template = {
      model: binding.model,
      options: binding.options,
      context: { messages: [] },
    };
    // Copy along the validator's bounded ordinary DTO, never raw internal slots.
    // Only checked numeric leaves are restored, retaining fractions/signed zero.
    const checked = validateGoalSdkRequest(template);
    const request = ownCheckedRequestData(template, checked) as GoalSdkRequest;
    const { api, provider, baseUrl } = request.model;
    const expected = goalSdkSyntheticRegimes({
      api,
      provider,
      baseUrl,
    }).regimes;
    const rows = values(
      binding.sourceVariants,
      expected.length,
      expected.length,
    );
    const sourceVariants = rows.map((row, index) => {
      const variant = sdkFields(row, ["id", "source"]);
      if (variant.id !== expected[index].id) invalid();
      preflightSource(variant.source);
      return { id: expected[index].id, source: variant.source };
    });
    return {
      id: binding.id,
      model: request.model,
      options: request.options,
      authSourceHash: binding.authSourceHash as string,
      sourceVariants,
    };
  });
  // Every caller descriptor graph was checked before source snapshots. Require
  // ONE common catalog/Node/bootstrap namespace across ALL bindings/alternatives.
  let common: EnforceSource | undefined;
  const bindings = prepared.map((binding): GoalNativeSdkBindingV3 => {
    const sourceVariants = binding.sourceVariants.map(
      (variant): GoalNativeSdkSourceVariantV3 => {
        const source = snapshotGoalSdkSourceInstall(variant.source);
        if (
          source.mode !== "enforce" ||
          !source.catalog.packages.some((p) => p.path === sdkRoot)
        )
          invalid();
        const reference = common;
        if (
          reference &&
          (source.catalog.digest !== reference.catalog.digest ||
            source.entryParentURL !== reference.entryParentURL ||
            NODE_FIELDS.some(
              (key) => source.catalog.node[key] !== reference.catalog.node[key],
            ))
        )
          invalid();
        common ??= source;
        return Object.freeze({ id: variant.id, source });
      },
    );
    return Object.freeze({
      ...binding,
      model: frozen(binding.model),
      options: frozen(binding.options),
      sourceVariants: Object.freeze(sourceVariants),
    });
  });
  const profile: Readonly<GoalNativeSdkProfileV3> = Object.freeze({
    schema: SCHEMA,
    sourceSelector: SELECTOR,
    baseProfileHash: data.baseProfileHash as string,
    scheduleHash: data.scheduleHash as string,
    bootstrapDigest: data.bootstrapDigest as string,
    sdkRoot,
    maximumRequests,
    limits: Object.freeze(limits),
    bindings: Object.freeze(bindings),
  });
  const profileHash = goalWorkflowHash({
    ...profile,
    bindings: profile.bindings.map((binding) => ({
      id: binding.id,
      model: binding.model,
      options: binding.options,
      authSourceHash: binding.authSourceHash,
      sourceVariants: binding.sourceVariants.map((variant) => ({
        id: variant.id,
        sourceCatalog: variant.source.catalog.digest,
        sourceProof: variant.source.proof.digest,
        entryParentURL: variant.source.entryParentURL,
      })),
    })),
  });
  return Object.freeze({ profile, profileHash });
}
/** Hash ALL alternatives, never a selected subprofile or recursive base hash. */
export function goalNativeSdkProfileV3Hash(value: unknown): string {
  return snapshotGoalNativeSdkProfileV3(value).profileHash;
}
