import { arr, digest, frozen, goalHash, goalJson, id, nat, obj, one, parse, positive, str, unique } from "./goal-json.js";
import { goalWorkspacePathCheck } from "./goal-workspace.js";
import type { GoalExecutionAuthority } from "./goal-execution-policy.js";

/** Closed schedule DATA, never execution/approval authority. Only a fixed original
 * host may match these declarations to actual SDK qualifications and captures. */
export interface GoalCampaignProfile {
  readonly id: string; readonly provider: string; readonly model: string; readonly effort: string;
}
export interface GoalCampaignAgent {
  readonly id: string; readonly role: string; readonly profileId: string; readonly after: readonly string[];
  readonly requests: number; readonly tokens: number; readonly tools: number; readonly seconds: number;
}
export interface GoalCampaignCell {
  readonly id: string; readonly task: string; readonly taskKind: "code" | "research";
  readonly structure: "S0" | "M0" | "FR" | "CP"; readonly repeats: number;
  readonly agents: readonly GoalCampaignAgent[];
  readonly requestsPerTrial: number; readonly tokensPerTrial: number;
  readonly toolsPerTrial: number; readonly secondsPerTrial: number;
}
export interface GoalCampaignPlan {
  readonly schema: "goal-campaign-plan-v1";
  readonly inputPaths: readonly string[];
  readonly profiles: readonly GoalCampaignProfile[];
  readonly cells: readonly GoalCampaignCell[];
  readonly protocol: {
    readonly seed: string; readonly trialOrder: readonly string[]; readonly trialsPerJob: number;
    readonly concurrency: number; readonly scorerPath: string;
    readonly primaryScore: string; readonly secondaryScore: string; readonly formatFailure: string;
    readonly infrastructureFailure: string; readonly dataDisclosure: string;
    readonly tokenAccounting: "input-output-cache";
    readonly unknown: "stop-without-retry"; readonly replay: "forbidden";
  };
}
export interface GoalCampaignQualification extends GoalCampaignProfile {
  readonly api: "anthropic-messages" | "openai-responses" | "openai-codex-responses" | "google-generative-ai";
  readonly endpoint: string; readonly wireEffort: string;
  readonly requestShapeHash: string; readonly sdkIdentityHash: string;
}
export interface GoalCampaignTrial {
  readonly id: string; readonly cellId: string; readonly repetition: number;
}
export interface GoalCampaignSchedule {
  readonly plan: GoalCampaignPlan; readonly planHash: string; readonly scheduleHash: string;
  readonly qualifications: readonly GoalCampaignQualification[];
  readonly trials: readonly GoalCampaignTrial[];
  readonly jobs: readonly Readonly<{ id: string; trialIds: readonly string[]; maximumSeconds: number }>[];
  readonly totals: Readonly<{ trials: number; requests: number; tokens: number; tools: number; seconds: number;
    minimumRequests: number; offlineJobs: 1; paidJobs: number; goalHeadroomRequests: number }>;
}
const effort = one("off", "minimal", "low", "medium", "high", "xhigh", "max");
const profileCheck = { id, provider: id, model: str, effort };
const agentCheck = obj({ id, role: id, profileId: id, after: arr(id, 0, 16),
  requests: positive, tokens: positive, tools: nat, seconds: positive });
const planCheck = obj({ schema: one("goal-campaign-plan-v1"), inputPaths: arr(goalWorkspacePathCheck, 1, 1024),
  profiles: arr(obj(profileCheck), 1, 128), cells: arr(obj({ id, task: id, taskKind: one("code", "research"),
    structure: one("S0", "M0", "FR", "CP"), repeats: positive, agents: arr(agentCheck, 1, 16),
    requestsPerTrial: positive, tokensPerTrial: positive, toolsPerTrial: nat, secondsPerTrial: positive }), 1, 1024),
  protocol: obj({ seed: str, trialOrder: arr(id, 1, 1024), trialsPerJob: positive, concurrency: positive,
    scorerPath: goalWorkspacePathCheck, primaryScore: str, secondaryScore: str, formatFailure: str,
    infrastructureFailure: str, dataDisclosure: str, tokenAccounting: one("input-output-cache"),
    unknown: one("stop-without-retry"), replay: one("forbidden") }),
});
const qualificationCheck = arr(obj({ ...profileCheck, api: one("anthropic-messages", "openai-responses",
  "openai-codex-responses", "google-generative-ai"), endpoint: str, wireEffort: str,
  requestShapeHash: digest, sdkIdentityHash: digest }), 1, 128);

/** Every row, repetition, per-agent cap and ordering is explicit. Scientific
 * validity/Goal coverage are judged independently, not inferred from this parse. */
export function parseGoalCampaignPlan(value: unknown): GoalCampaignPlan {
  const plan = frozen(parse<GoalCampaignPlan>(value, planCheck));
  unique([...plan.inputPaths]); unique(plan.profiles.map(profile => profile.id)); unique(plan.cells.map(cell => cell.id));
  unique([...plan.protocol.trialOrder]);
  const profiles = new Set(plan.profiles.map(profile => profile.id)), used = new Set<string>();
  const expectedTrials = new Set<string>();
  for (const cell of plan.cells) {
    if (cell.repeats > 1024 || cell.requestsPerTrial > 10000)
      throw new Error("Campaign cell exceeds finite execution bounds");
    const agents = new Map(cell.agents.map(agent => [agent.id, agent])); unique(cell.agents.map(agent => agent.id));
    const minimumAgents = { S0: 1, M0: 3, FR: 4, CP: 2 }[cell.structure];
    if (cell.agents.length < minimumAgents || (cell.structure === "S0" && cell.agents.length !== 1) ||
        cell.requestsPerTrial < cell.agents.length)
      throw new Error("Campaign structure lacks its declared independent agent requests");
    for (const agent of cell.agents) {
      if (!profiles.has(agent.profileId)) throw new Error("Campaign agent refers to an undeclared profile");
      used.add(agent.profileId); unique([...agent.after]);
      if (agent.after.some(parent => parent === agent.id || !agents.has(parent)))
        throw new Error("Campaign agent dependency is missing or self-referential");
      if (agent.requests > cell.requestsPerTrial || agent.tokens > cell.tokensPerTrial ||
          agent.tools > cell.toolsPerTrial || agent.seconds > cell.secondsPerTrial)
        throw new Error("Campaign agent cap exceeds its shared trial cap");
    }
    const visiting = new Set<string>(), visited = new Set<string>();
    const visit = (name: string): void => {
      if (visiting.has(name)) throw new Error("Campaign agent graph is cyclic");
      if (visited.has(name)) return;
      visiting.add(name); for (const parent of agents.get(name)!.after) visit(parent);
      visiting.delete(name); visited.add(name);
    };
    for (const agent of cell.agents) visit(agent.id);
    for (let repeat = 1; repeat <= cell.repeats; repeat++) {
      const trial = `${cell.id}-r${repeat}`; id(trial);
      if (expectedTrials.has(trial)) throw new Error("Campaign expanded trial collision");
      expectedTrials.add(trial);
      if (expectedTrials.size > 1024) throw new Error("Campaign trial count exceeds finite bounds");
    }
  }
  if (used.size !== profiles.size) throw new Error("Campaign includes unused profile declarations");
  if (plan.protocol.trialOrder.length !== expectedTrials.size || plan.protocol.trialOrder.some(id => !expectedTrials.has(id)))
    throw new Error("Campaign order must enumerate every agreed trial exactly once");
  if (!plan.inputPaths.includes(plan.protocol.scorerPath)) throw new Error("Campaign scorer is not a frozen input");
  return plan;
}

type ScheduleGeometryInput = Readonly<{
  plan: unknown; authority: GoalExecutionAuthority;
  writePaths: readonly string[]; readPaths: readonly string[];
  remainingGoalRequests: number; goalHeadroomRequests: number;
}>;
type ScheduleGeometry = Pick<GoalCampaignSchedule, "plan" | "planHash" | "trials" | "jobs" | "totals">;

// Keep the two mechanical phases separate so legacy qualification validation
// retains its original position/error ordering. Neither phase qualifies a wire.
function checkScheduleGeometryScope(plan: GoalCampaignPlan, input: ScheduleGeometryInput): GoalExecutionAuthority {
  nat(input.remainingGoalRequests); nat(input.goalHeadroomRequests);
  if (input.remainingGoalRequests < input.goalHeadroomRequests)
    throw new Error("Original Goal has insufficient request headroom");
  const authority = input.authority;
  const allowed = new Set([...input.writePaths, ...input.readPaths]);
  if (plan.inputPaths.some(path => !allowed.has(path))) throw new Error("Campaign input is outside original W/R scope");
  for (const path of [authority.planPath, authority.runnerPath, authority.offlineTestPath, plan.protocol.scorerPath])
    if (!plan.inputPaths.includes(path)) throw new Error("Campaign must freeze its plan, runner, offline test and scorer");
  if (!input.writePaths.includes(plan.protocol.scorerPath)) throw new Error("Campaign scorer must be an admitted candidate path");
  // The current typed bridge is deliberately sequential. Refuse, never rewrite
  // a proposed parallel regime or compare it as though it ran concurrently.
  if (plan.protocol.concurrency !== 1 || plan.protocol.concurrency > authority.limits.campaignConcurrency)
    throw new Error("Campaign concurrent dispatch is not qualified by this sequential native bridge");
  return authority;
}

/** Owned whole-table geometry DATA ONLY. No qualification/approval/actual-wire
 * claim. Explicit original authority/scope/remaining/headroom are caller DATA;
 * original custody and settled-ledger currentness belong to the fixed producer. */
export function compileGoalCampaignScheduleGeometry(input: ScheduleGeometryInput): ScheduleGeometry {
  // New public DATA boundary only: own through the unchanged integer codec
  // before reading caller properties. The legacy entry still uses its original
  // private validation order and never passes through this additional boundary.
  const owned: ScheduleGeometryInput = JSON.parse(goalJson(input));
  const fields = ["plan", "authority", "writePaths", "readPaths", "remainingGoalRequests", "goalHeadroomRequests"];
  if (!owned || typeof owned !== "object" || Array.isArray(owned) ||
      Object.keys(owned).length !== fields.length || fields.some(key => !Object.hasOwn(owned, key)))
    throw new Error("Campaign geometry requires exact owned input DATA");
  const plan = parseGoalCampaignPlan(owned.plan);
  const authority = checkScheduleGeometryScope(plan, owned);
  const geometry = finishScheduleGeometry(plan, owned, authority);
  goalJson(geometry); // Validate BEFORE recursively freezing any returned data.
  return frozen(geometry);
}

/** Mechanical whole-table compilation. Does not qualify an SDK from JSON or
 * establish human consent. No cell is dropped or silently downshifted to fit. */
export function compileGoalCampaignSchedule(input: Readonly<{
  plan: unknown; authority: GoalExecutionAuthority;
  writePaths: readonly string[]; readPaths: readonly string[];
  qualifications: readonly GoalCampaignQualification[];
  remainingGoalRequests: number; goalHeadroomRequests: number;
}>): GoalCampaignSchedule {
  const plan = parseGoalCampaignPlan(input.plan);
  const qualifications = frozen(parse<GoalCampaignQualification[]>(input.qualifications, qualificationCheck));
  unique(qualifications.map(profile => profile.id));
  const authority = checkScheduleGeometryScope(plan, input);
  const qualified = new Map(qualifications.map(profile => [profile.id, profile]));
  const bound = plan.profiles.map(profile => {
    const actual = qualified.get(profile.id);
    if (!actual || actual.provider !== profile.provider || actual.model !== profile.model || actual.effort !== profile.effort)
      throw new Error(`Campaign model/effort is not exactly qualified: ${profile.id}`);
    const url = new URL(actual.endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.href !== actual.endpoint)
      throw new Error("Campaign public endpoint must be exact credential-free HTTPS");
    return actual;
  });
  const { planHash, trials, jobs, totals } = finishScheduleGeometry(plan, input, authority);
  return frozen({ plan, planHash, qualifications: bound, trials, jobs, totals,
    scheduleHash: goalHash({ planHash, qualifications: bound, trials, jobs, totals }) });
}

function finishScheduleGeometry(plan: GoalCampaignPlan, input: ScheduleGeometryInput, authority: GoalExecutionAuthority): ScheduleGeometry {
  let requests = 0, minimumRequests = 0, tokens = 0, tools = 0, seconds = 0;
  const expanded = new Map<string, GoalCampaignTrial>(), cells = new Map(plan.cells.map(cell => [cell.id, cell]));
  for (const cell of plan.cells) {
    requests += cell.repeats * cell.requestsPerTrial; minimumRequests += cell.repeats * cell.agents.length;
    tokens += cell.repeats * cell.tokensPerTrial; tools += cell.repeats * cell.toolsPerTrial;
    seconds += cell.repeats * cell.secondsPerTrial;
    if (![requests, minimumRequests, tokens, tools, seconds].every(Number.isSafeInteger))
      throw new Error("Campaign whole-table accounting overflow");
    for (let repetition = 1; repetition <= cell.repeats; repetition++) {
      const id = `${cell.id}-r${repetition}`; expanded.set(id, Object.freeze({ id, cellId: cell.id, repetition }));
    }
  }
  const trials = plan.protocol.trialOrder.map(id => expanded.get(id)!);
  if (trials.length > authority.limits.trials || requests > authority.limits.campaignRequests)
    throw new Error("Campaign whole agreed table exceeds original trial/request authority");
  if (requests + input.goalHeadroomRequests > input.remainingGoalRequests)
    throw new Error(`Campaign needs ${requests} requests plus ${input.goalHeadroomRequests} Goal headroom; only ${input.remainingGoalRequests} remain. Fresh exact human scope/limit consent is required; no cells removed.`);
  const jobs: Array<{ id: string; trialIds: string[]; maximumSeconds: number }> = [];
  for (let offset = 0; offset < trials.length; offset += plan.protocol.trialsPerJob) {
    const members = trials.slice(offset, offset + plan.protocol.trialsPerJob);
    const maximumSeconds = members.reduce((sum, trial) => sum + cells.get(trial.cellId)!.secondsPerTrial, 0);
    if (!Number.isSafeInteger(maximumSeconds) || maximumSeconds * 1000 > authority.limits.jobTimeoutMs)
      throw new Error("Campaign frozen job chunk exceeds original per-job time authority");
    jobs.push({ id: `paid-job-${jobs.length + 1}`, trialIds: members.map(trial => trial.id), maximumSeconds });
  }
  if (jobs.length + 1 > authority.limits.jobs) throw new Error("Campaign jobs plus mandatory offline qualification exceed authority");
  const totals = { trials: trials.length, requests, tokens, tools, seconds, minimumRequests,
    offlineJobs: 1 as const, paidJobs: jobs.length, goalHeadroomRequests: input.goalHeadroomRequests };
  const planHash = goalHash(plan);
  // Legacy callers must evaluate scheduleHash before any deep freeze. Its
  // original strict descriptor validation refuses changing hostile inputs
  // without traversing or freezing caller-owned values in the totals.
  return { plan, planHash, trials, jobs, totals };
}
