import { goalWorkflowInput } from "./goal-json.js";
import { parseGoalCampaignNativePlan, type GoalCampaignNativePlanData } from "./goal-execution-native-options.js";
import { GOAL_SDK_CREDENTIAL_EFFECTS, captureWorkflowGoalSdkModel, describeWorkflowGoalSdkModel,
  type GoalSdkHostModel, type GoalSdkHostModelDescription, type GoalSdkHostModelInput } from "./goal-execution-sdk-host.js";
import { assertWorkflowGoalHostLifetimeCurrent, assertWorkflowGoalHostLifetimeSourcesCurrent,
  readWorkflowGoalExecutionPlan, workflowGoalHostExecutionBudgetSnapshot, workflowGoalHostExecutionContext,
  type PreparedWorkflowGoalHostLifetime } from "./goal-workflow-runtime.js";

export interface WorkflowGoalNativeModelPreparation {
  readonly rootRunId: string;
  readonly candidateHash: string;
  readonly nativePlan: Readonly<GoalCampaignNativePlanData>;
  /** Original-ledger OBSERVATION only; must be rechecked before compilation/use. */
  readonly budget: Awaited<ReturnType<typeof workflowGoalHostExecutionBudgetSnapshot>>;
  /** Process-local opaque ORIGINAL SDK handles; never serialize/reconstruct. */
  readonly models: readonly Readonly<{
    input: Readonly<GoalSdkHostModelInput>;
    handle: GoalSdkHostModel;
    metadata: Readonly<GoalSdkHostModelDescription>;
  }>[];
}
/** Existing bounded finite workflow DATA text decoder: duplicate/depth/byte and
 * lossless JSON checks stay in goalWorkflowInput. The enclosed campaign still
 * passes the UNCHANGED integer-authority campaign parser. No eval/defaults. */
export function parseGoalCampaignNativePlanText(text: unknown): Readonly<GoalCampaignNativePlanData> {
  if (typeof text !== "string") throw new Error("Goal explicit native plan requires primitive JSON text");
  return parseGoalCampaignNativePlan(goalWorkflowInput(text));
}

/** INACTIVE preparation slice, not a factory, source/wire qualification or
 * producer-drain/physical-lease-release certificate. The fixed original caller
 * must first prove those barriers and run this outside authenticated handlers
 * and scheduler leases. Only the original admitted PLAN path is read; no caller
 * paths, SDK root, registry, options, callbacks, budget or model replacements.
 *
 * Requires the actual original lifetime. SDK capture/describe use cached model
 * and source metadata ONLY, never the active credential resolver. No worker,
 * fake/paid transport, Docker, controller, initial/paid UI or publication starts.
 * Each selected model must preserve declared options; mismatches refuse the
 * WHOLE preparation. Opaque handles/hashes/snapshots grant no request effects.
 * Later actual SDK wire/source proof, whole-table feasibility/headroom, capture
 * CAS, independent verification and the Goal consent envelope remain required.
 * No cleanup path may join this outer promise as proof of owned effect cleanup. */
export async function prepareWorkflowGoalNativeModels(
  lifetime: PreparedWorkflowGoalHostLifetime,
): Promise<Readonly<WorkflowGoalNativeModelPreparation>> {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); // Before any input/SDK/filesystem work.
  const context = workflowGoalHostExecutionContext(lifetime);
  await assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime);
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const observed = await readWorkflowGoalExecutionPlan(lifetime);
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const nativePlan = parseGoalCampaignNativePlanText(new TextDecoder("utf-8", { fatal: true }).decode(observed.bytes));
  const models: Array<Readonly<{ input: Readonly<GoalSdkHostModelInput>; handle: GoalSdkHostModel;
    metadata: Readonly<GoalSdkHostModelDescription> }>> = [];
  let sdkRoot: string | undefined;
  for (const input of nativePlan.modelInputs) {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    const handle = captureWorkflowGoalSdkModel(lifetime, input), metadata = describeWorkflowGoalSdkModel(handle);
    if (metadata.bindingId !== input.id || metadata.model.provider !== input.provider || metadata.model.id !== input.model ||
        metadata.options.maxTokens !== input.maxTokens || (metadata.options.reasoning ?? "off") !== input.effort ||
        Object.hasOwn(metadata.options, "temperature") !== Object.hasOwn(input, "temperature") ||
        !Object.is(metadata.options.temperature, input.temperature) || metadata.credentialEffects !== GOAL_SDK_CREDENTIAL_EFFECTS ||
        (sdkRoot !== undefined && sdkRoot !== metadata.sdkRoot))
      throw new Error("Goal original SDK metadata differs from explicit native plan; no fallback or clamping");
    sdkRoot = metadata.sdkRoot;
    models.push(Object.freeze({ input, handle, metadata }));
  }
  await assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime);
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const budget = await workflowGoalHostExecutionBudgetSnapshot(lifetime);
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  return Object.freeze({ rootRunId: context.rootRunId, candidateHash: observed.candidateHash,
    nativePlan, budget, models: Object.freeze(models) });
}
