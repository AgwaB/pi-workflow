import { createHash } from "node:crypto";
import { types } from "node:util";
import { encodeGoalNativeEvidenceData, type GoalNativeEvidenceData } from "./goal-native-evidence-codec.js";
import { goalHash, id } from "./goal-json.js";
import { parseGoalCampaignPlan, type GoalCampaignPlan } from "./goal-execution-plan.js";

/** Closed finite DATA, NOT an original capture/receipt, scorer execution,
 * lifetime, approval, actor permission or scientific qualification. */
export interface GoalNativeScoreRecord {
  readonly id: string; readonly sha256: string; readonly bytes: number; readonly text: string;
}
export interface GoalNativeScoreRequest {
  readonly requestId: string; readonly trialId: string; readonly agentId: string; readonly profileId: string;
  readonly record: GoalNativeScoreRecord; readonly records: readonly GoalNativeScoreRecord[];
}
export interface GoalNativeScoreInput {
  readonly schema: "goal-native-score-input-v1";
  readonly offlineOnly: true; readonly scientificEligibility: "not-established";
  readonly operationId: string; readonly candidateHash: string; readonly captureHash: string;
  readonly profileHash: string; readonly planHash: string; readonly nativePlanHash: string; readonly protocolHash: string;
  readonly scorerPath: string; readonly scorerSha256: string;
  readonly formatFailure: "zero" | "unscored";
  readonly plan: GoalCampaignPlan;
  readonly modelInputs: readonly Readonly<Record<string, unknown>>[];
  readonly requests: readonly GoalNativeScoreRequest[];
}
export interface GoalNativeTrialScore {
  readonly id: string;
  readonly outcome: "scored" | "format-failed";
  readonly primary: number | null; readonly secondary: number | null;
  readonly agents: readonly Readonly<{ id: string; profileId: string; requestIds: readonly string[] }>[];
  readonly details: unknown;
}
export interface GoalNativeScoreOutput {
  readonly schema: "goal-native-score-data-v1";
  readonly inputSha256: string;
  readonly primaryScore: string; readonly secondaryScore: string;
  readonly formatFailure: "zero" | "unscored";
  readonly trials: readonly GoalNativeTrialScore[];
}
export interface GoalNativeScoreInputData extends GoalNativeEvidenceData {
  readonly data: GoalNativeScoreInput;
}
const MAX_BYTES = 64 * 1024 * 1024;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
function bad(why: string): never { throw new Error(`GOAL_NATIVE_SCORE_${why}`); }
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) && value.length === 64;
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
function limit(value: number): void { if (!integer(value) || value < 1 || value > MAX_BYTES) bad("TEXT_BOUND"); }
function inputEnvelope(value: GoalNativeScoreInputData): GoalNativeScoreInputData {
  if (!value || typeof value !== "object" || types.isProxy(value) || Object.getPrototypeOf(value) !== Object.prototype) bad("INPUT_ENVELOPE");
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = ["data", "text", "bytes", "sha256"];
  if (Reflect.ownKeys(descriptors).length !== keys.length || keys.some(key => !Object.hasOwn(descriptors, key) ||
      !("value" in descriptors[key]) || !descriptors[key].enumerable)) bad("INPUT_ENVELOPE");
  return Object.fromEntries(keys.map(key => [key, descriptors[key].value])) as unknown as GoalNativeScoreInputData;
}
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  // Only parsed owned JSON reaches this helper, never an uninspected caller.
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) bad("FIELDS");
  return value as Record<string, unknown>;
}
function array(value: unknown, maximum = 4096): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) bad("ARRAY");
  return value;
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}

/** Bounded finite JSON text: duplicates/escaped aliases are rejected before
 * JSON.parse. Whitespace/number spelling is DATA; numeric -0 is preserved.
 * No string coercion, authority-codec widening, reviver or caller hooks. */
export function parseGoalNativeScoreDataText(text: unknown, maximumBytes: number): unknown {
  if (!integer(maximumBytes) || maximumBytes < 1 || maximumBytes > MAX_BYTES || typeof text !== "string" ||
      Buffer.byteLength(text, "utf8") > maximumBytes || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text)) bad("TEXT_BOUND");
  let at = 0, nodes = 0;
  const ws = () => { while (at < text.length && /[\t\n\r ]/.test(text[at])) at++; };
  const string = (): string => {
    const start = at++;
    while (at < text.length) {
      const char = text[at++];
      if (char === "\\") at++;
      else if (char === '"') { const value: unknown = JSON.parse(text.slice(start, at)); if (typeof value !== "string") bad("STRING"); return value; }
    }
    return bad("JSON");
  };
  const visit = (depth: number): void => {
    if (++nodes > 262144 || depth > 64) bad("COMPLEXITY");
    ws(); const char = text[at];
    if (char === '"') { string(); return; }
    if (char === "{" || char === "[") {
      at++; const end = char === "{" ? "}" : "]", keys = new Set<string>(); ws();
      if (text[at] === end) { at++; return; }
      for (;;) {
        ws();
        if (char === "{") {
          if (text[at] !== '"') bad("JSON");
          const key = string();
          if (keys.has(key)) bad("DUPLICATE_KEY");
          keys.add(key); ws(); if (text[at++] !== ":") bad("JSON");
        }
        visit(depth + 1); ws();
        if (text[at] === end) { at++; return; }
        if (text[at++] !== ",") bad("JSON");
      }
    }
    const start = at;
    while (at < text.length && !/[\s,}\]]/.test(text[at])) at++;
    if (at === start) bad("JSON");
    const value: unknown = JSON.parse(text.slice(start, at));
    if (value !== null && typeof value !== "boolean" && !(typeof value === "number" && Number.isFinite(value))) bad("FINITE_DATA");
  };
  visit(0); ws(); if (at !== text.length) bad("JSON");
  const value: unknown = JSON.parse(text);
  encodeGoalNativeEvidenceData(value, maximumBytes); // Also validates decoded Unicode and finite leaves.
  return value;
}
function record(value: unknown, maximumBytes: number): GoalNativeScoreRecord {
  const data = fields(value, ["id", "sha256", "bytes", "text"]);
  if (typeof data.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(data.id) ||
      /[^A-Za-z0-9_.:-]/.test(data.id) || !hash(data.sha256) || !integer(data.bytes) || typeof data.text !== "string" ||
      data.bytes !== Buffer.byteLength(data.text, "utf8") || data.sha256 !== sha(data.text)) bad("RECORD_COMMITMENT");
  parseGoalNativeScoreDataText(data.text, maximumBytes);
  return data as unknown as GoalNativeScoreRecord;
}
function trials(plan: GoalCampaignPlan) {
  const expanded = new Map<string, typeof plan.cells[number]>();
  for (const cell of plan.cells) for (let n = 1; n <= cell.repeats; n++) expanded.set(`${cell.id}-r${n}`, cell);
  return plan.protocol.trialOrder.map(trialId => {
    const cell = expanded.get(trialId);
    if (!cell) return bad("TRIAL");
    return { id: trialId, cell };
  });
}

/** Pure admission-order DATA only, not permission or plan validation. Request
 * counts remain maxima: starting a dependent closes its predecessor to further
 * requests, without requiring the predecessor to consume every reserved call.
 * The fixed driver checks the SAME rule before reserving a new SDK request. */
export function assertGoalNativeAgentRequestOrder(value: unknown): void {
  const data = fields(JSON.parse(encodeGoalNativeEvidenceData(value, MAX_BYTES).text), ["agents", "requests"]);
  const agents = array(data.agents, 16).map(value => {
    const agent = fields(value, ["id", "after"]); id(agent.id);
    const after = array(agent.after, 16); for (const parent of after) id(parent);
    if (new Set(after).size !== after.length || after.includes(agent.id)) bad("AGENT_DEPENDENCY");
    return { id: agent.id as string, after: after as string[] };
  });
  const names = new Set(agents.map(agent => agent.id));
  if (!agents.length || names.size !== agents.length || agents.some(agent => agent.after.some(parent => !names.has(parent))))
    bad("AGENT_DEPENDENCY");
  const started = new Set<string>(), closed = new Set<string>();
  for (const request of array(data.requests)) {
    id(request); const agent = agents.find(agent => agent.id === request);
    if (!agent || closed.has(agent.id) || agent.after.some(parent => !started.has(parent))) bad("AGENT_DEPENDENCY");
    for (const parent of agent.after) closed.add(parent);
    started.add(agent.id);
  }
}

/** Pure DATA ownership/whole-table integrity only. Even a perfectly matching
 * input can never mint a Goal, store receipt or actual scorer execution. */
export function encodeGoalNativeScoreInput(value: unknown, maximumBytes: number): GoalNativeScoreInputData {
  limit(maximumBytes);
  const encoded = encodeGoalNativeEvidenceData(value, maximumBytes);
  const data = fields(parseGoalNativeScoreDataText(encoded.text, maximumBytes), ["schema", "offlineOnly", "scientificEligibility",
    "operationId", "candidateHash", "captureHash", "profileHash", "planHash", "nativePlanHash", "protocolHash",
    "scorerPath", "scorerSha256", "formatFailure", "plan", "modelInputs", "requests"]);
  if (data.schema !== "goal-native-score-input-v1" || data.offlineOnly !== true || data.scientificEligibility !== "not-established" ||
      !["candidateHash", "captureHash", "profileHash", "planHash", "nativePlanHash", "protocolHash", "scorerSha256"].every(key => hash(data[key])) ||
      !["zero", "unscored"].includes(data.formatFailure as string)) bad("INPUT_BINDING");
  id(data.operationId);
  const plan = parseGoalCampaignPlan(data.plan);
  if (goalHash(plan) !== data.planHash || data.scorerPath !== plan.protocol.scorerPath || data.formatFailure !== plan.protocol.formatFailure) bad("PLAN_BINDING");
  const inputs = array(data.modelInputs, 128);
  if (inputs.length !== plan.profiles.length) bad("PROFILE_CENSUS");
  for (let i = 0; i < inputs.length; i++) {
    const value = inputs[i], profile = plan.profiles[i];
    const input = fields(value, ["id", "provider", "model", "effort", "maxTokens",
      ...(value && typeof value === "object" && Object.hasOwn(value, "temperature") ? ["temperature"] : [])]);
    if (input.id !== profile.id || input.provider !== profile.provider || input.model !== profile.model || input.effort !== profile.effort ||
        !integer(input.maxTokens) || input.maxTokens < 16 || input.maxTokens > 10000000 ||
        (Object.hasOwn(input, "temperature") && (typeof input.temperature !== "number" || !Number.isFinite(input.temperature) ||
          Object.is(input.temperature, -0) || input.temperature < 0 || input.temperature > 2))) bad("PROFILE_CENSUS");
  }
  const requests = array(data.requests), seen = new Set<string>(), recordIds = new Set<string>();
  const expectedTrials = trials(plan), byTrial = new Map(expectedTrials.map(trial => [trial.id, trial]));
  for (const value of requests) {
    const request = fields(value, ["requestId", "trialId", "agentId", "profileId", "record", "records"]);
    for (const key of ["requestId", "trialId", "agentId", "profileId"]) id(request[key]);
    if (seen.has(request.requestId as string)) bad("DUPLICATE_REQUEST"); seen.add(request.requestId as string);
    const trial = byTrial.get(request.trialId as string), agent = trial?.cell.agents.find(agent => agent.id === request.agentId);
    if (!agent || agent.profileId !== request.profileId) bad("REQUEST_MEMBERSHIP");
    const logical = record(request.record, maximumBytes);
    if (logical.id !== request.requestId || recordIds.has(logical.id)) bad("REQUEST_RECORD_ID");
    recordIds.add(logical.id);
    const payload = parseGoalNativeScoreDataText(logical.text, maximumBytes) as Record<string, unknown>;
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.schema !== "goal-offline-sdk-request-v1" ||
        payload.requestId !== request.requestId || payload.trialId !== request.trialId || payload.agentId !== request.agentId ||
        payload.profileId !== request.profileId || payload.outcome !== "completed" || payload.syntheticOnly !== true ||
        payload.scientificEligibility !== "not-established") bad("ORIGINAL_LOGICAL_DATA_BINDING");
    const variants = array(request.records), expected = array(payload.records);
    if (!variants.length || variants.length !== expected.length) bad("VARIANT_CENSUS");
    const variantIds = new Set<string>();
    for (let i = 0; i < variants.length; i++) {
      const actual = record(variants[i], maximumBytes), view = fields(expected[i], ["id", "sha256", "bytes"]);
      if (actual.id !== view.id || actual.sha256 !== view.sha256 || actual.bytes !== view.bytes || variantIds.has(actual.id) || recordIds.has(actual.id)) bad("VARIANT_COMMITMENT");
      variantIds.add(actual.id); recordIds.add(actual.id);
    }
  }
  let previousTrial = -1;
  for (const request of requests as unknown as GoalNativeScoreRequest[]) {
    const index = plan.protocol.trialOrder.indexOf(request.trialId);
    if (index < previousTrial) bad("TRIAL_ORDER"); previousTrial = index;
  }
  for (const trial of expectedTrials) {
    const selected = (requests as unknown as GoalNativeScoreRequest[]).filter(request => request.trialId === trial.id);
    if (selected.length > trial.cell.requestsPerTrial) bad("TRIAL_REQUEST_CAP");
    assertGoalNativeAgentRequestOrder({ agents: trial.cell.agents.map(agent => ({ id: agent.id, after: agent.after })),
      requests: selected.map(request => request.agentId) });
    for (const agent of trial.cell.agents) {
      const count = selected.filter(request => request.agentId === agent.id).length;
      if (count < 1 || count > agent.requests) bad("WHOLE_TABLE_AGENT_COVERAGE");
    }
  }
  return Object.freeze({ ...encoded, data: freeze(data as unknown as GoalNativeScoreInput) });
}

/** Actual execution is checked by the caller's private Docker result reader.
 * This checks every frozen trial/agent/request against owned input DATA only.
 * No formula/range/aggregation is chosen: valid finite score values are retained. */
export function validateGoalNativeScoreOutput(text: unknown, input: GoalNativeScoreInputData, maximumBytes: number): GoalNativeScoreOutput {
  // Own/revalidate even this DATA argument before inspecting it. No callback or receipt authority.
  limit(maximumBytes);
  const envelope = inputEnvelope(input);
  if (!integer(envelope.bytes) || envelope.bytes < 1 || envelope.bytes > MAX_BYTES || !hash(envelope.sha256) ||
      typeof envelope.text !== "string" || Buffer.byteLength(envelope.text, "utf8") !== envelope.bytes) bad("INPUT_ENVELOPE");
  const owned = encodeGoalNativeScoreInput(envelope.data, envelope.bytes);
  if (owned.sha256 !== envelope.sha256 || owned.bytes !== envelope.bytes || owned.text !== envelope.text) bad("INPUT_CHANGED");
  const data = fields(parseGoalNativeScoreDataText(text, maximumBytes), ["schema", "inputSha256", "primaryScore", "secondaryScore", "formatFailure", "trials"]);
  const plan = owned.data.plan;
  if (data.schema !== "goal-native-score-data-v1" || data.inputSha256 !== owned.sha256 ||
      data.primaryScore !== plan.protocol.primaryScore || data.secondaryScore !== plan.protocol.secondaryScore || data.formatFailure !== owned.data.formatFailure) bad("OUTPUT_BINDING");
  const results = array(data.trials), expected = trials(plan);
  if (results.length !== expected.length) bad("WHOLE_TABLE_TRIAL_COVERAGE");
  for (let i = 0; i < results.length; i++) {
    const row = fields(results[i], ["id", "outcome", "primary", "secondary", "agents", "details"]), trial = expected[i];
    if (row.id !== trial.id || !["scored", "format-failed"].includes(row.outcome as string)) bad("TRIAL_RESULT_BINDING");
    const values = [row.primary, row.secondary];
    if (row.outcome === "scored") {
      if (values.some(value => typeof value !== "number" || !Number.isFinite(value))) bad("FINITE_SCORE");
    } else if (owned.data.formatFailure === "zero" ? values.some(value => value !== 0 || Object.is(value, -0)) : values.some(value => value !== null)) bad("DECLARED_FORMAT_POLICY");
    const agents = array(row.agents, 16);
    if (agents.length !== trial.cell.agents.length) bad("WHOLE_TABLE_AGENT_COVERAGE");
    for (let j = 0; j < agents.length; j++) {
      const agent = fields(agents[j], ["id", "profileId", "requestIds"]), declared = trial.cell.agents[j];
      const actual = owned.data.requests.filter(request => request.trialId === trial.id && request.agentId === declared.id).map(request => request.requestId);
      const ids = array(agent.requestIds);
      if (agent.id !== declared.id || agent.profileId !== declared.profileId || ids.length !== actual.length || ids.some((id, k) => id !== actual[k])) bad("ORIGINAL_REQUEST_RESULT_COVERAGE");
    }
  }
  return freeze(data as unknown as GoalNativeScoreOutput);
}
