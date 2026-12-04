import { cloneGoalWorkflowData } from "./goal-json.js";
import { parseGoalCodeToolsHostSpec, type GoalCodeToolsHostSpec } from "./goal-execution-code-tools-contract.js";
import { goalWorkspacePathCheck } from "./goal-workspace.js";
import { isScienceCodeToolsApproval, isScienceCodeToolsProfile, isScienceCodeToolsProtocol, isScienceCodeToolsStructure,
  isScienceCodeToolsTask, isScienceShardBinding, scienceCodeToolsContextFits, scienceCodeToolsRoles,
  SCIENCE_CODE_TOOLS_B100_JOB_MS, type ScienceCodeToolsCompileInput } from "./goal-execution-science-request-plan.js";

/** Authored ceilings for restricted execution. Paid requests are covered by the Goal consent only within
 * this envelope; the field `paidApproval: "required"` is kept for saved-definition compatibility. */
export interface GoalExecutionAuthority {
  profile: "campaign-python-v1";
  /** Explicit integration-only lane: no paid profile, credential or approval port. */
  mode?: "offline-only";
  imageId: string;
  planPath: string;
  runnerPath: string;
  offlineTestPath: string;
  /** Explicit W-only publication subset; absence supplies no output mapping. */
  outputPaths?: readonly string[];
  paidApproval: "required";
  /** EK: optional consent-bound request-plan DECLARATION (data only). It is part of
   * the Goal definition (definitionHash) and is compiled ONLY at sealing time from
   * the captured, sha-pinned source bytes; it never grants a paid send. */
  requestPlan?: GoalExecutionRequestPlanDeclaration;
  limits: {
    jobs: number;
    jobTimeoutMs: number;
    memoryMiB: number;
    pids: number;
    scratchMiB: number;
    inputBytes: number;
    outputBytes: number;
    campaignRequests: number;
    outputTokensPerRequest: number;
    campaignConcurrency: number;
    trials: number;
  };
}

export type GoalExecutionRequestPlanDeclaration = GoalExecutionTextRequestPlanDeclaration | GoalExecutionCodeToolsRequestPlanDeclaration;
export interface GoalExecutionCodeToolsRequestPlanDeclaration extends Omit<ScienceCodeToolsCompileInput, 'sources' | 'budget'> {
  readonly goalHeadroomRequests: number;
  readonly generationLimit: number;
  readonly plannedGenerations: number;
  /** Absent on stage-1 DATA declarations; required by every host execution/consent guard. */
  readonly host?: GoalCodeToolsHostSpec;
}

export interface GoalExecutionTextRequestPlanDeclaration {
  mode: "smoke" | "scientific";
  approvalId: string;
  seed: number;
  maxPromptBytes: number;
  maxHandoffBytesPerEdge?: number;
  /** JX: optional sealed handoff framing ('neutral-v2') and provider-refusal trial rule (scientific only). */
  handoffFraming?: "neutral-v2";
  refusalOutcomeRule?: "trial-provider-refusal-v1";
  /** A9: optional sealed answer-text retention (scientific only). */
  answerTextRetention?: "goal-paid-text-v1";
  /** IO: optional scientific shard binding (one global repetition of one profile). */
  shard?: { tableId: string; tableSha256: string; index: number; count: number; repetition: number };
  repetitions: number;
  structures: readonly string[];
  profiles: readonly { id: string; provider: string; model: string; effort: string }[];
  tasks: readonly ({ id: string; kind: "code-packet"; packetPath: string } | { id: string; kind: "file-bundle"; paths: readonly string[] })[];
  sources: readonly { path: string; sha256: string }[];
  goalHeadroomRequests: number;
  generationLimit: number;
  plannedGenerations: number;
}

export const GOAL_EXECUTION_PROFILE = "campaign-python-v1" as const;
const FIELDS = ["profile", "imageId", "planPath", "runnerPath", "offlineTestPath", "paidApproval", "limits"];
const LIMITS: Readonly<Record<keyof GoalExecutionAuthority["limits"], readonly [number, number]>> = {
  jobs: [1, 100],
  jobTimeoutMs: [1_000, 3_600_000],
  memoryMiB: [128, 8_192],
  pids: [8, 512],
  scratchMiB: [8, 1_024],
  inputBytes: [1, 512 * 1024 * 1024],
  outputBytes: [1, 128 * 1024 * 1024],
  campaignRequests: [1, 10_000],
  outputTokensPerRequest: [1, 131_072],
  campaignConcurrency: [1, 16],
  trials: [1, 1_024],
};

export const GOAL_EXECUTION_TOOL_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  properties: {
    profile: { type: "string", const: GOAL_EXECUTION_PROFILE },
    mode: { type: "string", const: "offline-only", description: "Offline Docker and synthetic SDK responses only. Never permits paid trials or credential access." },
    imageId: { type: "string", pattern: "^sha256:[a-f0-9]{64}$", description: "Exact already-installed local image ID. No pull or mutable tag." },
    planPath: { type: "string" },
    runnerPath: { type: "string" },
    offlineTestPath: { type: "string" },
    outputPaths: { type: "array", minItems: 1, maxItems: 4096, uniqueItems: true, items: { type: "string" },
      description: "Exact ordered original writable output paths. No inferred filenames, reference/protected paths or default outputs." },
    paidApproval: { type: "string", const: "required", description: "Must be \"required\": paid requests run only after the Goal consent, within its request ceiling and listed models/settings." },
    requestPlan: { type: "object", description: "Optional paid request-plan declaration (smoke or scientific). Compiled only at sealing time from sha-pinned captured sources; covered by the Goal consent and sealed into the capture. Not allowed with offline-only." },
    limits: {
      type: "object", additionalProperties: false,
      properties: Object.fromEntries(Object.entries(LIMITS).map(([key, [minimum, maximum]]) =>
        [key, { type: "integer", minimum, maximum }])),
      required: Object.keys(LIMITS),
    },
  },
  required: FIELDS,
} as const;

function record(value: unknown, fields: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== fields.length || fields.some(key => !Object.hasOwn(result, key)) ||
      Object.keys(result).some(key => !fields.includes(key)))
    throw new Error(`${label} must contain exactly ${fields.join(", ")}`);
  return result;
}

/** JSON validation only. Host profile/daemon/image/driver qualification and genuine
 * human approval are independent, mandatory gates before any execution effect. */
export function parseGoalExecutionAuthority(value: unknown, allowedPaths: readonly string[]): GoalExecutionAuthority {
  const owned = cloneGoalWorkflowData(value);
  const hasMode = !!owned && typeof owned === "object" && !Array.isArray(owned) && Object.hasOwn(owned, "mode");
  const hasOutputs = !!owned && typeof owned === "object" && !Array.isArray(owned) && Object.hasOwn(owned, "outputPaths");
  const hasPlan = !!owned && typeof owned === "object" && !Array.isArray(owned) && Object.hasOwn(owned, "requestPlan");
  const data = record(owned, [...FIELDS, ...(hasMode ? ["mode"] : []), ...(hasOutputs ? ["outputPaths"] : []),
    ...(hasPlan ? ["requestPlan"] : [])], "Goal execution");
  if (hasPlan && hasMode) throw new Error("Goal execution request plan is paid-only and not allowed with offline-only");
  if (hasMode && data.mode !== "offline-only")
    throw new Error("Goal execution mode must be explicit offline-only or absent");
  if (data.profile !== GOAL_EXECUTION_PROFILE) throw new Error("Goal execution profile is unsupported");
  if (typeof data.imageId !== "string" || !/^sha256:[a-f0-9]{64}$/.test(data.imageId))
    throw new Error("Goal execution requires an exact locally installed image ID");
  if (data.paidApproval !== "required") throw new Error("Goal execution requires paidApproval \"required\" (paid requests need the Goal consent)");
  const paths = ["planPath", "runnerPath", "offlineTestPath"] as const;
  for (const key of paths) {
    goalWorkspacePathCheck(data[key]);
    if (!allowedPaths.includes(data[key] as string))
      throw new Error(`Goal execution ${key} must be an exact admitted candidate path`);
  }
  if (new Set(paths.map(key => data[key])).size !== paths.length)
    throw new Error("Goal execution plan, runner and offline test must be distinct files");
  if (!(data.runnerPath as string).endsWith(".py") || !(data.offlineTestPath as string).endsWith(".py"))
    throw new Error("Goal execution supports only the fixed isolated Python profile");
  if (hasOutputs) {
    if (!Array.isArray(data.outputPaths) || !data.outputPaths.length || data.outputPaths.length > allowedPaths.length)
      throw new Error("Goal execution explicit output paths required");
    for (const path of data.outputPaths) {
      goalWorkspacePathCheck(path);
      if (!allowedPaths.includes(path as string) || paths.some(key => data[key] === path))
        throw new Error("Goal execution output must be an exact admitted W path, not its plan/runner/offline input");
    }
    const folded = (data.outputPaths as string[]).map(path => path.toLowerCase());
    if (new Set(folded).size !== folded.length || folded.some(path => folded.some(other => path !== other && path.startsWith(`${other}/`))))
      throw new Error("Goal execution duplicate or colliding output paths");
  }
  const requestPlan = hasPlan ? parseRequestPlanDeclaration(data.requestPlan, allowedPaths) : undefined;
  const b100 = requestPlan && 'kind' in requestPlan && requestPlan.limits.toolBudget === 100;
  const limits = record(data.limits, Object.keys(LIMITS), "Goal execution limits");
  for (const [key, bounds] of Object.entries(LIMITS)) {
    const number = limits[key];
    const maximum = key === 'jobTimeoutMs' && b100 ? SCIENCE_CODE_TOOLS_B100_JOB_MS : bounds[1];
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < bounds[0] || number > maximum)
      throw new Error(`Goal execution ${key} must be an integer from ${bounds[0]} through ${maximum}`);
  }
  const result: GoalExecutionAuthority = {
    profile: GOAL_EXECUTION_PROFILE,
    ...(hasMode ? { mode: "offline-only" as const } : {}),
    imageId: data.imageId,
    planPath: data.planPath as string,
    runnerPath: data.runnerPath as string,
    offlineTestPath: data.offlineTestPath as string,
    ...(hasOutputs ? { outputPaths: Object.freeze([...(data.outputPaths as string[])]) } : {}),
    paidApproval: "required",
    ...(requestPlan ? { requestPlan } : {}),
    limits: {
      jobs: limits.jobs as number,
      jobTimeoutMs: limits.jobTimeoutMs as number,
      memoryMiB: limits.memoryMiB as number,
      pids: limits.pids as number,
      scratchMiB: limits.scratchMiB as number,
      inputBytes: limits.inputBytes as number,
      outputBytes: limits.outputBytes as number,
      campaignRequests: limits.campaignRequests as number,
      outputTokensPerRequest: limits.outputTokensPerRequest as number,
      campaignConcurrency: limits.campaignConcurrency as number,
      trials: limits.trials as number,
    },
  };
  return Object.freeze({ ...result, limits: Object.freeze(result.limits) });
}

const PLAN_FIELDS = ["mode", "approvalId", "seed", "maxPromptBytes", "repetitions", "structures", "profiles", "tasks",
  "sources", "goalHeadroomRequests", "generationLimit", "plannedGenerations"];
const safeId = (value: unknown, label: string): string => {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(value)) throw new Error(`Goal execution request plan ${label} id invalid`);
  return value;
};
const count = (value: unknown, label: string, minimum = 0): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > 16_777_216)
    throw new Error(`Goal execution request plan ${label} must be an integer`);
  return value;
};
const text = (value: unknown, label: string): string => {
  // EM-F9: these values are shown verbatim in the consent summary; no newline/control/space forgery.
  if (typeof value !== "string" || !/^[A-Za-z0-9:._/-]{1,200}$/.test(value)) throw new Error(`Goal execution request plan ${label} invalid`);
  return value;
};
/** Shape validation only. Sources must be exact admitted W paths with pinned sha256;
 * the actual compile (and any refusal) happens at sealing time over captured bytes. */
function parseRequestPlanDeclaration(value: unknown, allowedPaths: readonly string[]): GoalExecutionRequestPlanDeclaration {
  if (value && typeof value === "object" && Object.hasOwn(value, "kind")) return parseCodeToolsRequestPlanDeclaration(value, allowedPaths);
  const optional = !!value && typeof value === "object" && Object.hasOwn(value, "maxHandoffBytesPerEdge");
  const sharded = !!value && typeof value === "object" && Object.hasOwn(value, "shard");
  const framed = !!value && typeof value === "object" && Object.hasOwn(value, "handoffFraming");
  const refusal = !!value && typeof value === "object" && Object.hasOwn(value, "refusalOutcomeRule");
  const retention = !!value && typeof value === "object" && Object.hasOwn(value, "answerTextRetention");
  const data = record(value, [...PLAN_FIELDS, ...(optional ? ["maxHandoffBytesPerEdge"] : []), ...(sharded ? ["shard"] : []),
    ...(framed ? ["handoffFraming"] : []), ...(refusal ? ["refusalOutcomeRule"] : []), ...(retention ? ["answerTextRetention"] : [])], "Goal execution request plan");
  if (framed && data.handoffFraming !== "neutral-v2") throw new Error("Goal execution request plan handoffFraming must be neutral-v2");
  if (refusal && (data.refusalOutcomeRule !== "trial-provider-refusal-v1" || data.mode !== "scientific"))
    throw new Error("Goal execution request plan refusalOutcomeRule must be trial-provider-refusal-v1 on a scientific plan");
  if (retention && (data.answerTextRetention !== "goal-paid-text-v1" || data.mode !== "scientific"))
    throw new Error("Goal execution request plan answerTextRetention must be goal-paid-text-v1 on a scientific plan");
  if (data.mode !== "smoke" && data.mode !== "scientific") throw new Error("Goal execution request plan mode must be smoke or scientific");
  const approvalId = text(data.approvalId, "approvalId");
  if ((data.mode === "smoke") !== approvalId.startsWith("smoke:")) throw new Error("Goal execution smoke plans need a separate smoke: approval id");
  const list = (v: unknown, label: string, max: number): unknown[] => {
    if (!Array.isArray(v) || !v.length || v.length > max) throw new Error(`Goal execution request plan ${label} must be a non-empty list`);
    return v;
  };
  const structures = list(data.structures, "structures", 4).map(s => {
    if (!["S0", "M0", "FR", "CP"].includes(s as string)) throw new Error("Goal execution request plan structure invalid");
    return s as string;
  });
  const profiles = list(data.profiles, "profiles", 64).map(v => {
    const p = record(v, ["id", "provider", "model", "effort"], "Goal execution request plan profile");
    return Object.freeze({ id: safeId(p.id, "profile"), provider: text(p.provider, "provider"), model: text(p.model, "model"), effort: text(p.effort, "effort") });
  });
  const sources = list(data.sources, "sources", 1024).map(v => {
    const s = record(v, ["path", "sha256"], "Goal execution request plan source");
    goalWorkspacePathCheck(s.path);
    if (!allowedPaths.includes(s.path as string)) throw new Error("Goal execution request plan source must be an exact admitted candidate path");
    if (typeof s.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(s.sha256)) throw new Error("Goal execution request plan source sha256 required");
    return Object.freeze({ path: s.path as string, sha256: s.sha256 });
  });
  const declared = new Set(sources.map(s => s.path));
  if (declared.size !== sources.length) throw new Error("Goal execution request plan duplicate source");
  const tasks = list(data.tasks, "tasks", 256).map(v => {
    const kind = (v as { kind?: unknown } | null)?.kind;
    if (kind === "code-packet") {
      const t = record(v, ["id", "kind", "packetPath"], "Goal execution request plan task");
      if (!declared.has(t.packetPath as string)) throw new Error("Goal execution request plan task path must be a declared source");
      return Object.freeze({ id: safeId(t.id, "task"), kind: "code-packet" as const, packetPath: t.packetPath as string });
    }
    if (kind === "file-bundle") {
      const t = record(v, ["id", "kind", "paths"], "Goal execution request plan task");
      const paths = list(t.paths, "task paths", 1024).map(path => {
        if (!declared.has(path as string)) throw new Error("Goal execution request plan task path must be a declared source");
        return path as string;
      });
      return Object.freeze({ id: safeId(t.id, "task"), kind: "file-bundle" as const, paths: Object.freeze(paths) });
    }
    throw new Error("Goal execution request plan task kind invalid");
  });
  let shard: GoalExecutionTextRequestPlanDeclaration["shard"];
  if (sharded) {
    // IO: shard binding is scientific-only, one repetition, and bound to a sealed table digest.
    const s = record(data.shard, ["tableId", "tableSha256", "index", "count", "repetition"], "Goal execution request plan shard");
    if (data.mode !== "scientific") throw new Error("Goal execution request plan shard requires mode scientific");
    if (typeof s.tableSha256 !== "string" || !/^[a-f0-9]{64}$/.test(s.tableSha256)) throw new Error("Goal execution request plan shard tableSha256 required");
    const index = count(s.index, "shard index", 1), total = count(s.count, "shard count", 1);
    if (index > total) throw new Error("Goal execution request plan shard index exceeds count");
    shard = Object.freeze({ tableId: safeId(s.tableId, "shard table"), tableSha256: s.tableSha256, index, count: total,
      repetition: count(s.repetition, "shard repetition", 1) });
    if (data.repetitions !== 1) throw new Error("Goal execution request plan shard requires repetitions 1");
  }
  return Object.freeze({ mode: data.mode, approvalId, seed: count(data.seed, "seed"), maxPromptBytes: count(data.maxPromptBytes, "maxPromptBytes", 1),
    ...(optional ? { maxHandoffBytesPerEdge: count(data.maxHandoffBytesPerEdge, "maxHandoffBytesPerEdge") } : {}),
    ...(shard ? { shard } : {}),
    ...(framed ? { handoffFraming: "neutral-v2" as const } : {}), ...(refusal ? { refusalOutcomeRule: "trial-provider-refusal-v1" as const } : {}),
    ...(retention ? { answerTextRetention: "goal-paid-text-v1" as const } : {}),
    repetitions: count(data.repetitions, "repetitions", 1), structures: Object.freeze(structures), profiles: Object.freeze(profiles),
    tasks: Object.freeze(tasks), sources: Object.freeze(sources), goalHeadroomRequests: count(data.goalHeadroomRequests, "goalHeadroomRequests"),
    generationLimit: count(data.generationLimit, "generationLimit", 1), plannedGenerations: count(data.plannedGenerations, "plannedGenerations", 1) });
}

function parseCodeToolsRequestPlanDeclaration(value: object, allowedPaths: readonly string[]): GoalExecutionCodeToolsRequestPlanDeclaration {
  const data = record(value, ["kind", "approvalId", "structure", "profile", "task", "limits", "resultRule", "retentionRule",
    "goalHeadroomRequests", "generationLimit", "plannedGenerations", ...(Object.hasOwn(value, "shard") ? ["shard"] : []),
    ...(Object.hasOwn(value, "host") ? ["host"] : [])], "Goal code tools request plan");
  if (!isScienceCodeToolsProtocol(data) || !isScienceCodeToolsApproval(data.approvalId)
    || !isScienceCodeToolsStructure(data.structure) || !isScienceCodeToolsProfile(data.profile) || !isScienceCodeToolsTask(data.task))
    throw new Error("Goal code tools request plan requires the v2 kind, task and schema pins, profile, structure, limits, rules and approval");
  const { kind, approvalId, structure, profile, task, limits, resultRule, retentionRule } = data;
  if (scienceCodeToolsRoles(structure, limits).some(role => !scienceCodeToolsContextFits(limits, role.toolSlots)))
    throw new Error("Goal code tools request plan context allowance is too small for its role slots");
  for (const path of [task.packetPath, task.answerSchemaPath]) {
    goalWorkspacePathCheck(path);
    if (!allowedPaths.includes(path)) throw new Error("Goal code tools request plan source must be an exact admitted candidate path");
  }
  let shard: GoalExecutionCodeToolsRequestPlanDeclaration["shard"];
  if (Object.hasOwn(data, "shard")) {
    const binding = record(data.shard, ["tableId", "tableSha256", "index", "count", "repetition"], "Goal code tools request plan shard");
    if (!isScienceShardBinding(binding)) throw new Error("Goal code tools request plan shard invalid");
    shard = Object.freeze(binding);
  }
  const host = Object.hasOwn(data, "host") ? parseGoalCodeToolsHostSpec(data.host) : undefined;
  if (host) {
    goalWorkspacePathCheck(host.manifestPath); goalWorkspacePathCheck(host.candidateRoot);
    if (!allowedPaths.includes(host.manifestPath) ||
      [task.packetPath, task.answerSchemaPath].some(path => path === host.manifestPath || path.startsWith(`${host.candidateRoot}/`)))
      throw new Error("Goal code tools manifest, packet/schema and candidate root must be distinct admitted inputs");
  }
  return Object.freeze({ kind, approvalId, structure, profile: Object.freeze(profile), task: Object.freeze(task), limits: Object.freeze(limits),
    resultRule, retentionRule, ...(shard ? { shard } : {}), ...(host ? { host } : {}), goalHeadroomRequests: count(data.goalHeadroomRequests, "goalHeadroomRequests"),
    generationLimit: count(data.generationLimit, "generationLimit", 1), plannedGenerations: count(data.plannedGenerations, "plannedGenerations", 1) });
}
