import { types } from "node:util";
import { goalWorkflowHash } from "./goal-json.js";
import { parseGoalCampaignPlan, type GoalCampaignPlan } from "./goal-execution-plan.js";
import type { GoalSdkHostModelInput } from "./goal-execution-sdk-host.js";

export type GoalCampaignTemperature =
  | Readonly<{ kind: "omitted" }>
  | Readonly<{ kind: "value"; value: number }>;
export interface GoalCampaignNativeOption {
  readonly profileId: string;
  readonly maxTokens: number;
  readonly temperature: GoalCampaignTemperature;
}
export interface GoalCampaignNativePlan {
  readonly schema: "goal-campaign-native-plan-v1";
  /** The existing integer-authority campaign schema is unchanged. */
  readonly campaign: GoalCampaignPlan;
  /** Exact profile order/bijection, never inferred from token ceilings/defaults. */
  readonly sdkOptions: readonly Readonly<GoalCampaignNativeOption>[];
}
export interface GoalCampaignNativePlanData {
  readonly declaration: Readonly<GoalCampaignNativePlan>;
  readonly nativePlanHash: string;
  /** Inert metadata INPUTS, not branded SDK models or effect permissions. */
  readonly modelInputs: readonly Readonly<GoalSdkHostModelInput>[];
}
function fields(value: unknown, required: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || types.isProxy(value) || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    throw new Error("Goal native option exact own DATA fields required");
  const descriptors = Object.getOwnPropertyDescriptors(value), names = Reflect.ownKeys(descriptors);
  if (names.length !== required.length || names.some(key => typeof key !== "string" || !required.includes(key)) ||
      required.some(key => !Object.hasOwn(descriptors, key) || !descriptors[key].enumerable || !("value" in descriptors[key])))
    throw new Error("Goal native option exact own DATA fields required");
  return Object.fromEntries(required.map(key => [key, descriptors[key].value]));
}
function rows(value: unknown): unknown[] {
  if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < 1 || value.length > 128)
    throw new Error("Goal native options require a bounded dense DATA array");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length !== value.length + 1)
    throw new Error("Goal native options require a bounded dense DATA array");
  const result: unknown[] = [];
  for (let index = 0; index < value.length; index++) {
    const field = descriptors[String(index)];
    if (!field || !field.enumerable || !("value" in field))
      throw new Error("Goal native options require a bounded dense DATA array");
    result.push(field.value);
  }
  return result;
}
function temperature(value: unknown): GoalCampaignTemperature {
  if (!value || typeof value !== "object" || types.isProxy(value))
    throw new Error("Goal native temperature must explicitly declare value or omission");
  const descriptor = Object.getOwnPropertyDescriptor(value, "kind");
  if (!descriptor || !("value" in descriptor))
    throw new Error("Goal native temperature must explicitly declare value or omission");
  if (descriptor.value === "omitted") {
    fields(value, ["kind"]);
    return Object.freeze({ kind: "omitted" });
  }
  const data = fields(value, ["kind", "value"]), number = data.value;
  if (data.kind !== "value" || typeof number !== "number" || !Number.isFinite(number) ||
      Object.is(number, -0) || number < 0 || number > 2)
    throw new Error("Goal native temperature requires an exact finite SDK value in [0,2]");
  return Object.freeze({ kind: "value", value: number });
}
function effort(value: string): GoalSdkHostModelInput["effort"] {
  switch (value) {
    case "off": case "minimal": case "low": case "medium": case "high": case "xhigh": case "max": return value;
    default: throw new Error("Goal native effort is not exactly declared");
  }
}
/** New explicit SDK-option DATA envelope; the original v1 campaign parser and
 * definitions remain untouched. Fractions belong ONLY to this SDK DATA domain,
 * not the original Goal's integer authority codec.
 *
 * No defaults, clamping, model substitution, registry/auth callbacks, filesystem,
 * raw-text decoding, qualification, lifetime/grant creation or effect permission.
 * A future fixed loader must read the exact original PLAN/candidate capture;
 * an object/hash alone cannot prove its source or human approval. Omission means
 * the SDK option is absent, NOT proof of an effective provider default. Actual
 * SDK metadata/wire/source qualification, whole schedule/headroom and readable
 * paid consent must still match these declared inputs before any native use. */
export function parseGoalCampaignNativePlan(value: unknown): Readonly<GoalCampaignNativePlanData> {
  const data = fields(value, ["schema", "campaign", "sdkOptions"]);
  if (data.schema !== "goal-campaign-native-plan-v1") throw new Error("Goal explicit native plan schema required");
  // Legacy parse accepts text too; the new nested campaign is object DATA only.
  const campaign = parseGoalCampaignPlan(fields(data.campaign, ["schema", "inputPaths", "profiles", "cells", "protocol"]));
  const supplied = rows(data.sdkOptions);
  if (supplied.length !== campaign.profiles.length)
    throw new Error("Goal native options must declare every profile exactly once in original order");
  const sdkOptions = supplied.map((value, index): Readonly<GoalCampaignNativeOption> => {
    const row = fields(value, ["profileId", "maxTokens", "temperature"]), maxTokens = row.maxTokens;
    if (row.profileId !== campaign.profiles[index].id)
      throw new Error("Goal native options must declare every profile exactly once in original order");
    // SDK's fixed lower bound and the model-metadata schema's universal upper
    // bound are both model-independent, so impossible values are refused here
    // rather than accepted and rejected only at capture. The selected model's
    // own ceiling is NOT known from this DATA and is never clamped or inferred.
    if (typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens) || maxTokens < 16 || maxTokens > 10_000_000)
      throw new Error("Goal native maxTokens must be explicitly declared as a safe integer from 16 to 10000000");
    return Object.freeze({ profileId: campaign.profiles[index].id, maxTokens, temperature: temperature(row.temperature) });
  });
  const declaration: GoalCampaignNativePlan = Object.freeze({ schema: "goal-campaign-native-plan-v1",
    campaign, sdkOptions: Object.freeze(sdkOptions) });
  const modelInputs = Object.freeze(campaign.profiles.map((profile, index): Readonly<GoalSdkHostModelInput> => {
    const option = sdkOptions[index];
    return Object.freeze({ id: profile.id, provider: profile.provider, model: profile.model,
      effort: effort(profile.effort), maxTokens: option.maxTokens,
      ...(option.temperature.kind === "value" ? { temperature: option.temperature.value } : {}) });
  }));
  return Object.freeze({ declaration, nativePlanHash: goalWorkflowHash(declaration), modelInputs });
}
