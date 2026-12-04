import { types } from "node:util";
import { frozen, goalWorkflowHash } from "./goal-json.js";
import { GOAL_PROVIDER_EXTENSION_POLICY } from "./goal-provider-extension.js";

/** GY: model/options DTO for models served by an OWNER-PINNED provider extension (custom api).
 * Validated against the extension-registered model definition. Never clamps; refuses instead. */
export interface GoalExtensionModelDto {
  readonly model: Readonly<Record<string, unknown>>;
  readonly options: Readonly<{ maxTokens: number; reasoning?: string; temperature?: number; maxRetries: 0 }>;
  readonly dtoHash: string;
}
const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** Fields compared between the raw model and the provider's registered definition. */
const DEFINITION_FIELDS = ["provider", "api", "maxTokens", "contextWindow", "reasoning", "thinkingLevelMap"] as const;

function refuse(reason: string): never { throw new Error(`GOAL_EXTENSION_${reason}`); }
function own(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object" || types.isProxy(value)) refuse("MODEL_DATA_REQUIRED");
  const d = Object.getOwnPropertyDescriptor(value, key);
  if (d && !("value" in d)) refuse("MODEL_DATA_REQUIRED"); // never invoke getters
  return d?.value;
}
const positive = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] &&
    (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]);
}

/** Registered definition = own-data entry with the same id in provider.getModels() (pi-ai Provider contract). */
export function goalExtensionRegisteredDefinition(provider: unknown, modelId: string): Readonly<Record<string, unknown>> {
  const getModels = own(provider, "getModels");
  if (typeof getModels !== "function") refuse("MODEL_DEFINITION_UNAVAILABLE");
  let list: unknown;
  try { list = getModels.call(provider); } catch { refuse("MODEL_DEFINITION_UNAVAILABLE"); }
  if (!Array.isArray(list) || list.length > 4096) refuse("MODEL_DEFINITION_UNAVAILABLE");
  const hits = list.filter((item) => own(item, "id") === modelId);
  if (hits.length !== 1) refuse("MODEL_DEFINITION_UNAVAILABLE");
  return hits[0] as Record<string, unknown>;
}

export function assertGoalExtensionDefinitionMatches(raw: unknown, definition: unknown): void {
  for (const key of DEFINITION_FIELDS)
    if (!same(own(raw, key), own(definition, key))) refuse("MODEL_DEFINITION_MISMATCH");
}
/** Prototype-chain method lookup that never invokes getters (ModelRegistry methods live on the prototype). */
function method(value: unknown, key: string): (...a: unknown[]) => unknown {
  if (!value || typeof value !== "object" || types.isProxy(value)) refuse("MODEL_DEFINITION_UNAVAILABLE");
  for (let o: object | null = value as object; o; o = Object.getPrototypeOf(o)) {
    const d = Object.getOwnPropertyDescriptor(o, key);
    if (d) { if (!("value" in d) || typeof d.value !== "function") break; return d.value; }
  }
  refuse("MODEL_DEFINITION_UNAVAILABLE");
}
/** HD: SDK-COMPOSED runtime definition = own-data entry with the same id in registry.getProvider(providerId).getModels()
 * (pi-coding-agent ModelRegistry -> composeModelProvider: built-in + models.json + extension + modelOverrides). This is
 * the model object shape the SDK hands to the provider's streamSimple, so it is the reference for definition fields. */
export function goalExtensionComposedDefinition(registry: unknown, providerId: string, modelId: string): Readonly<Record<string, unknown>> {
  let composed: unknown;
  try { composed = method(registry, "getProvider").call(registry, providerId); } catch { refuse("MODEL_DEFINITION_UNAVAILABLE"); }
  return goalExtensionRegisteredDefinition(composed, modelId);
}
/** HD: identity (provider/api) must match the PINNED registered provider's own definition; every definition
 * field must match the SDK-composed runtime definition for the same registry (owner models.json layers included). */
export function assertGoalExtensionRuntimeDefinition(raw: unknown, registry: unknown, provider: unknown, modelId: string): void {
  const registered = goalExtensionRegisteredDefinition(provider, modelId);
  for (const key of ["provider", "api"] as const)
    if (!same(own(raw, key), own(registered, key))) refuse("MODEL_DEFINITION_MISMATCH");
  const providerId = own(raw, "provider");
  if (typeof providerId !== "string") refuse("MODEL_ID_REQUIRED");
  assertGoalExtensionDefinitionMatches(raw, goalExtensionComposedDefinition(registry, providerId, modelId));
}

/** selection: {model, provider, effort, maxTokens, temperature?}. provider (optional) = the
 * extension-registered provider object; when given, the registered definition must match. */
export function validateGoalExtensionModelDto(raw: unknown, selection: unknown, provider?: unknown, registry?: unknown): GoalExtensionModelDto {
  const api = own(raw, "api"), id = own(raw, "id"), providerId = own(raw, "provider");
  if (typeof api !== "string" || !GOAL_PROVIDER_EXTENSION_POLICY.some((item) => item.api === api)) refuse("API_UNPINNED");
  if (typeof id !== "string" || typeof providerId !== "string" || !id || !providerId) refuse("MODEL_ID_REQUIRED");
  const limit = own(raw, "maxTokens"), window = own(raw, "contextWindow");
  if (!positive(limit) || !positive(window)) refuse("MODEL_LIMITS_REQUIRED");
  if (own(selection, "model") !== id || own(selection, "provider") !== providerId) refuse("SELECTION_MISMATCH");
  if (provider !== undefined) {
    if (registry !== undefined) assertGoalExtensionRuntimeDefinition(raw, registry, provider, id);
    else assertGoalExtensionDefinitionMatches(raw, goalExtensionRegisteredDefinition(provider, id));
  }
  const maxTokens = own(selection, "maxTokens");
  if (!positive(maxTokens) || (maxTokens as number) > (limit as number)) refuse("MAXTOKENS_OUT_OF_LIMIT");
  const effort = own(selection, "effort");
  if (typeof effort !== "string" || !EFFORTS.includes(effort)) refuse("UNSUPPORTED_EFFORT_NO_CLAMP");
  const reasoning = own(raw, "reasoning"), map = own(raw, "thinkingLevelMap");
  const mapped = map === undefined ? undefined : own(map, effort);
  if (reasoning === false ? effort !== "off"
    : reasoning !== true || mapped === null || (["xhigh", "max"].includes(effort) && mapped === undefined))
    refuse("UNSUPPORTED_EFFORT_NO_CLAMP");
  const temperature = own(selection, "temperature");
  if (temperature !== undefined && (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < 0 || temperature > 2))
    refuse("UNSUPPORTED_TEMPERATURE");
  const model: Record<string, unknown> = {};
  for (const key of ["id", "name", "api", "provider", "baseUrl", "reasoning", "input", "cost", "contextWindow", "maxTokens", "thinkingLevelMap"]) {
    const value = own(raw, key);
    if (value !== undefined) model[key] = typeof value === "object" && value !== null ? JSON.parse(JSON.stringify(value)) : value;
  }
  const options = { maxTokens: maxTokens as number, ...(effort !== "off" ? { reasoning: effort } : {}),
    ...(temperature !== undefined ? { temperature: temperature as number } : {}), maxRetries: 0 as const };
  return frozen({ model, options, dtoHash: goalWorkflowHash({ schema: "goal-extension-dto/v1", model, options }) });
}
