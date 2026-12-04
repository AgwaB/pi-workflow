/** INACTIVE original-observation -> complete H3 DATA assembly ONLY.
 * Call OFF-LEASE, outside authenticated handlers, schedulers and physical guards.
 * Source/metadata waits are neither atomic nor OS-bounded. No cleanup hook may
 * join this outer/currentness promise or Root drain. No effects are started here.
 *
 * Caller base/schedule commitments, maximumRequests and limits are subordinate
 * DATA, NOT proof of full schedule, whole-Goal headroom, remaining budget, Core
 * capture, scientific validity, eligibility or effect/paid authority. The future
 * fixed factory must separately derive and authenticate all those obligations,
 * producer/request drain, original ledger accounting and the Goal consent envelope.
 * Original Goal4 remains OPEN; neither admission refusal gate is changed.
 */
import { types } from "node:util";
import {
  GOAL_SDK_CREDENTIAL_EFFECTS,
  describeWorkflowGoalSdkModel,
  type GoalSdkHostModel,
} from "./goal-execution-sdk-host.js";
import {
  assertWorkflowGoalNativeSdkObservationCurrent,
  describeWorkflowGoalNativeSdkObservation,
  workflowGoalNativeSdkObservationModel,
  type WorkflowGoalNativeSdkObservation,
} from "./goal-execution-sdk-observation.js";
import { snapshotGoalNativeSdkProfileV3 } from "./goal-execution-sdk-profile-v3.js";
import type { GoalSdkLimits } from "./goal-execution-sdk-realm.js";
import {
  assertWorkflowGoalHostLifetimeCurrent,
  type PreparedWorkflowGoalHostLifetime,
} from "./goal-workflow-runtime.js";

/** Exact caller DATA only. No defaults, callbacks, paths, models or authority. */
export interface WorkflowGoalNativeSdkProfileV3Options {
  readonly baseProfileHash: string;
  readonly scheduleHash: string;
  readonly maximumRequests: number;
  readonly limits: Readonly<GoalSdkLimits>;
}
function invalid(): never {
  throw new Error(
    "Goal native SDK profile requires exact original observation/options DATA",
  );
}
/** Guard ONLY the two record boundaries, never traverse native internal slots.
 * A changed prototype cannot turn a Map/Set/etc into an ordinary DATA record.
 * Limits descriptors/leaves/schema/bounds are read ONLY by the V3 snapshot. */
function ordinaryRecord(value: unknown): asserts value is object {
  if (
    !value ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    Array.isArray(value) ||
    types.isMap(value) ||
    types.isSet(value) ||
    types.isWeakMap(value) ||
    types.isWeakSet(value) ||
    types.isDate(value) ||
    types.isRegExp(value) ||
    types.isBoxedPrimitive(value) ||
    types.isAnyArrayBuffer(value) ||
    types.isArrayBufferView(value) ||
    types.isPromise(value) ||
    types.isNativeError(value) ||
    types.isArgumentsObject(value) ||
    types.isModuleNamespaceObject(value) ||
    types.isKeyObject(value) ||
    types.isCryptoKey(value) ||
    types.isMapIterator(value) ||
    types.isSetIterator(value) ||
    types.isGeneratorObject(value)
  )
    invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid();
}
function profileOptions(value: unknown): Record<string, PropertyDescriptor> {
  ordinaryRecord(value);
  const fields = ["baseProfileHash", "scheduleHash", "maximumRequests", "limits"];
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(descriptors).length !== fields.length ||
    fields.some(
      (key) =>
        !Object.hasOwn(descriptors, key) ||
        !descriptors[key].enumerable ||
        !("value" in descriptors[key]),
    )
  )
    invalid();
  ordinaryRecord(descriptors.limits.value); // No limit field reads or defaults.
  return descriptors;
}

/** Requires the SAME private issued observation and its already retained H1s.
 * Returns ONLY the existing owned {profile, profileHash} DATA snapshot, never a
 * new opaque permission/certificate, origin proof or currentness token. Original
 * actualCredentialKind stays unresolved-not-observed; no actual auth lookup,
 * classification, alternative selection, SDK identity or wire qualification.
 */
export async function prepareWorkflowGoalNativeSdkProfileV3(
  lifetime: PreparedWorkflowGoalHostLifetime,
  observation: WorkflowGoalNativeSdkObservation,
  data: WorkflowGoalNativeSdkProfileV3Options,
): Promise<ReturnType<typeof snapshotGoalNativeSdkProfileV3>> {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); // FIRST, before either caller input.
  await assertWorkflowGoalNativeSdkObservationCurrent(lifetime, observation);
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const observed = describeWorkflowGoalNativeSdkObservation(lifetime, observation);
  const descriptors = profileOptions(data);
  if (observed.models.length !== observed.nativePlan.modelInputs.length)
    invalid();
  const retained: GoalSdkHostModel[] = [];
  const checkModel = (index: number, model: GoalSdkHostModel) => {
    const row = observed.models[index], input = observed.nativePlan.modelInputs[index];
    const metadata = describeWorkflowGoalSdkModel(model); // Direct ORIGINAL H1 description.
    // These are the issuer's original immutable references, not reconstructed
    // metadata hashes. Explicit comparisons also pin PLAN order/options/auth.
    if (
      !input ||
      row.input !== input ||
      metadata !== row.metadata ||
      metadata.model !== row.metadata.model ||
      metadata.options !== row.metadata.options ||
      metadata.authSource !== row.metadata.authSource ||
      metadata.authSourceHash !== row.metadata.authSourceHash ||
      metadata.metadataHash !== row.metadata.metadataHash ||
      metadata.bindingId !== input.id ||
      metadata.sdkRoot !== observed.sdkRoot ||
      metadata.credentialEffects !== GOAL_SDK_CREDENTIAL_EFFECTS ||
      metadata.model.provider !== input.provider ||
      metadata.model.id !== input.model ||
      !Object.is(metadata.options.maxTokens, input.maxTokens) ||
      (metadata.options.reasoning === undefined
        ? input.effort !== "off"
        : metadata.options.reasoning !== input.effort) ||
      Object.hasOwn(metadata.options, "temperature") !== Object.hasOwn(input, "temperature") ||
      !Object.is(metadata.options.temperature, input.temperature) ||
      row.actualCredentialKind !== "unresolved-not-observed"
    )
      invalid();
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    return metadata;
  };
  const bindings = observed.models.map((row, index) => {
    const model = workflowGoalNativeSdkObservationModel(lifetime, observation, row.input.id);
    const metadata = checkModel(index, model);
    retained.push(model); // Keep the SAME original reference across the next await.
    return {
      id: row.input.id,
      model: metadata.model,
      options: metadata.options,
      authSourceHash: metadata.authSourceHash,
      sourceVariants: row.regimes.map((regime) => ({
        id: regime.syntheticCredentialRegime,
        source: regime.sourceEnforceInstall,
      })), // ALL alternatives, in original order; no selected variant/V2 projection.
    };
  });
  // The existing bounded validator alone validates/owns/freezes all nine fields
  // and computes full H3. No raw clone/container walk or additional JSON codec.
  // Caller commitments/caps pass unchanged; no budget/headroom derivation here.
  const full = snapshotGoalNativeSdkProfileV3({
    schema: "goal-native-sdk-profile-v3",
    sourceSelector: "pi-ai-1.5.2-adapter-predicates-v1",
    baseProfileHash: descriptors.baseProfileHash.value,
    scheduleHash: descriptors.scheduleHash.value,
    bootstrapDigest: observed.bootstrapDigest,
    sdkRoot: observed.sdkRoot,
    maximumRequests: descriptors.maximumRequests.value,
    limits: descriptors.limits.value,
    bindings,
  });
  const recheck = () => {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    if (describeWorkflowGoalNativeSdkObservation(lifetime, observation) !== observed) invalid();
    for (const [index, model] of retained.entries()) {
      const row = observed.models[index];
      if (workflowGoalNativeSdkObservationModel(lifetime, observation, row.input.id) !== model) invalid();
      checkModel(index, model); // Re-describe retained H1, never a new preparation.
    }
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    if (describeWorkflowGoalNativeSdkObservation(lifetime, observation) !== observed) invalid();
  };
  recheck();
  // Constructor-only/off-lease restriction. Cleanup must NEVER join this wait.
  await assertWorkflowGoalNativeSdkObservationCurrent(lifetime, observation);
  recheck(); // After the awaited restriction and immediately before returning DATA.
  return full;
}
