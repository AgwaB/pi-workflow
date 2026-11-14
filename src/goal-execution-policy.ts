import { cloneGoalWorkflowData } from "./goal-json.js";
import { goalWorkspacePathCheck } from "./goal-workspace.js";

/** Authored ceilings and a request for a later, exact paid decision; never a paid grant. */
export interface GoalExecutionAuthority {
  profile: "campaign-python-v1";
  imageId: string;
  planPath: string;
  runnerPath: string;
  offlineTestPath: string;
  paidApproval: "required";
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
    imageId: { type: "string", pattern: "^sha256:[a-f0-9]{64}$", description: "Exact already-installed local image ID. No pull or mutable tag." },
    planPath: { type: "string" },
    runnerPath: { type: "string" },
    offlineTestPath: { type: "string" },
    paidApproval: { type: "string", const: "required", description: "Only asks for a later exact user decision; never grants a paid send." },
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
  const data = record(cloneGoalWorkflowData(value), FIELDS, "Goal execution");
  if (data.profile !== GOAL_EXECUTION_PROFILE) throw new Error("Goal execution profile is unsupported");
  if (typeof data.imageId !== "string" || !/^sha256:[a-f0-9]{64}$/.test(data.imageId))
    throw new Error("Goal execution requires an exact locally installed image ID");
  if (data.paidApproval !== "required") throw new Error("Goal execution requires a separate exact human paid approval");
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
  const limits = record(data.limits, Object.keys(LIMITS), "Goal execution limits");
  for (const [key, bounds] of Object.entries(LIMITS)) {
    const number = limits[key];
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < bounds[0] || number > bounds[1])
      throw new Error(`Goal execution ${key} must be an integer from ${bounds[0]} through ${bounds[1]}`);
  }
  const result: GoalExecutionAuthority = {
    profile: GOAL_EXECUTION_PROFILE,
    imageId: data.imageId,
    planPath: data.planPath as string,
    runnerPath: data.runnerPath as string,
    offlineTestPath: data.offlineTestPath as string,
    paidApproval: "required",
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
