import { arr, digest, id, nat, obj, one, parse, positive, str, unique } from "./goal-json.js";
import { formatCostCap, wrapGoalConsentText } from "./goal-consent-summary.js";
import { goalWorkspacePathCheck } from "./goal-workspace.js";

/** Display data only. Neither this JSON nor its digest is a paid capability. */
export interface GoalPaidExecutionView {
  schema: "goal-paid-execution-view-v1";
  operationId: string;
  goalName: string;
  objective: string;
  definitionHash: string;
  candidateHash: string;
  profileHash: string;
  snapshotHash: string;
  bundleHash: string;
  imageId: string;
  inputs: Array<{ path: string; kind: "candidate" | "reference" | "host-evidence"; sha256: string; bytes: number; mode: number }>;
  profiles: Array<{ id: string; provider: string; model: string; effort: string; wireEffort: string; endpoint: string; requestShapeHash: string }>;
  cells: Array<{ id: string; task: string; structure: string; repeats: number;
    agents: Array<{ id: string; profileId: string; requests: number; tokens: number; tools: number; seconds: number }>;
    requestsPerTrial: number; tokensPerTrial: number; toolsPerTrial: number; secondsPerTrial: number }>;
  caps: { trials: number; requests: number; tokens: number; tools: number; concurrency: number;
    remainingGoalRequests: number; outputBytes: number };
  cost: { kind: "estimated-risk"; estimatedMaximumMicros: number; qualification: string; basis: string };
  unknown: "stop-without-retry";
}

export const GOAL_PAID_APPROVAL_TITLE = "Run these paid trials?";
export const GOAL_PAID_APPROVAL_RUN = "Run these trials";
export const GOAL_PAID_APPROVAL_CANCEL = "Cancel";
/** Default-deny order; initial Goal Run / Change / Cancel is unchanged. */
export const GOAL_PAID_APPROVAL_CHOICES = Object.freeze([GOAL_PAID_APPROVAL_CANCEL, GOAL_PAID_APPROVAL_RUN]);

const profile = obj({ id, provider: id, model: str, effort: str, wireEffort: str, endpoint: str, requestShapeHash: digest });
const cell = obj({ id, task: str, structure: str, repeats: positive,
  agents: arr(obj({ id, profileId: id, requests: positive, tokens: positive, tools: nat, seconds: positive }), 1, 16),
  requestsPerTrial: positive, tokensPerTrial: positive, toolsPerTrial: nat, secondsPerTrial: positive });
const check = obj({
  schema: one("goal-paid-execution-view-v1"), operationId: id, goalName: str, objective: str,
  definitionHash: digest, candidateHash: digest, profileHash: digest, snapshotHash: digest, bundleHash: digest, imageId: str,
  inputs: arr(obj({ path: str, kind: one("candidate", "reference", "host-evidence"), sha256: digest, bytes: nat, mode: nat }), 1),
  profiles: arr(profile, 1), cells: arr(cell, 1),
  caps: obj({ trials: positive, requests: positive, tokens: positive, tools: nat, concurrency: positive,
    remainingGoalRequests: positive, outputBytes: positive }),
  cost: obj({ kind: one("estimated-risk"), estimatedMaximumMicros: positive, qualification: str, basis: str }),
  unknown: one("stop-without-retry"),
});

export function parseGoalPaidExecutionView(value: unknown): GoalPaidExecutionView {
  const view = parse<GoalPaidExecutionView>(value, check);
  if (!/^sha256:[a-f0-9]{64}$/.test(view.imageId)) throw new Error("Paid view requires an exact installed image ID");
  unique(view.inputs.map(input => input.path));
  unique(view.profiles.map(item => item.id));
  unique(view.cells.map(item => item.id));
  for (const input of view.inputs) {
    goalWorkspacePathCheck(input.path);
    if (input.mode > 0o7777) throw new Error("Paid input mode is invalid");
  }
  for (const item of view.profiles) {
    const url = new URL(item.endpoint);
    // Qualification must supply the public endpoint, never authentication in a URL.
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.href !== item.endpoint)
      throw new Error("Paid endpoint must be exact HTTPS without credentials, query or fragment");
  }
  const profiles = new Set(view.profiles.map(item => item.id));
  const usedProfiles = new Set<string>();
  let trials = 0, requests = 0, tokens = 0, tools = 0;
  for (const item of view.cells) {
    unique(item.agents.map(agent => agent.id));
    for (const agent of item.agents) {
      if (!profiles.has(agent.profileId)) throw new Error("Paid cell profile is not qualified in this view");
      usedProfiles.add(agent.profileId);
      if (agent.requests > item.requestsPerTrial || agent.tokens > item.tokensPerTrial ||
          agent.tools > item.toolsPerTrial || agent.seconds > item.secondsPerTrial)
        throw new Error("Paid agent cap exceeds its shared trial cap");
    }
    if (item.repeats > 1024) throw new Error("Paid cell exceeds finite execution bounds");
    trials += item.repeats;
    requests += item.repeats * item.requestsPerTrial;
    tokens += item.repeats * item.tokensPerTrial;
    tools += item.repeats * item.toolsPerTrial;
    if (![trials, requests, tokens, tools].every(Number.isSafeInteger)) throw new Error("Paid view accounting overflow");
  }
  if (usedProfiles.size !== profiles.size) throw new Error("Paid view contains unused model qualification");
  if (trials !== view.caps.trials || requests > view.caps.requests || tokens > view.caps.tokens || tools > view.caps.tools ||
      view.caps.requests > view.caps.remainingGoalRequests || view.caps.requests > 10_000 || trials > 1024 ||
      view.caps.outputBytes > 128 * 1024 * 1024 || view.caps.concurrency > 16 || view.caps.concurrency > trials)
    throw new Error("Paid view trial/request/token/tool/shared-Goal ceilings disagree");
  return view;
}

const line = (value: string): string => value.replace(/\\/g, "\\\\").replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
  character => {
    const point = character.codePointAt(0)!;
    return point <= 0xffff ? `\\u${point.toString(16).padStart(4, "0")}` : `\\u{${point.toString(16)}}`;
  });

/** Complete readable display, not a decision. The original TUI port must bind
 * this view to its original snapshot/epoch and consume its opaque capability. */
export function formatGoalPaidExecutionApproval(value: unknown, width = 100): string {
  const view = parseGoalPaidExecutionView(value);
  width = Number.isFinite(width) ? Math.max(20, Math.min(160, Math.floor(width))) : 100;
  const lines: string[] = [];
  const paragraph = (text: string, indent = "  ") => {
    lines.push(...wrapGoalConsentText(text, width - indent.length).map(part => indent + part));
  };
  const bullet = (text: string) => {
    const parts = wrapGoalConsentText(text, width - 6);
    lines.push(...parts.map((part, index) => `${index === 0 ? "    • " : "      "}${part}`));
  };
  const heading = (text: string) => { lines.push(""); paragraph(text); };
  paragraph(line(view.goalName)); paragraph(line(view.objective));
  paragraph("This is a separate paid decision. Your original Goal, checks, scope and limits do not change.");
  heading("Exact experiment");
  for (const item of view.cells) {
    bullet(`${line(item.id)} — ${line(item.task)}; ${line(item.structure)}; ${item.repeats} trials × ${item.agents.length} agent${item.agents.length === 1 ? "" : "s"}. ` +
      `Each trial shares up to ${item.requestsPerTrial} requests, ${item.tokensPerTrial} tokens, ` +
      `${item.toolsPerTrial} tool operations, ${item.secondsPerTrial} seconds.`);
    for (const agent of item.agents)
      bullet(`Agent ${line(agent.id)} uses ${line(agent.profileId)}: up to ${agent.requests} requests, ${agent.tokens} tokens, ` +
        `${agent.tools} tool operations, ${agent.seconds} seconds, within that shared trial cap.`);
  }
  heading("Exact model and qualified wire effort");
  for (const item of view.profiles) {
    bullet(`${line(item.id)}: ${line(item.provider)}/${line(item.model)}; effort ${line(item.effort)}; will be sent as: ${line(item.wireEffort)}.`);
    bullet(`Endpoint: ${line(item.endpoint)}; qualified request shape ${item.requestShapeHash}.`);
  }
  heading("Resources and estimated spending risk");
  bullet(`Total ${view.caps.trials} trials; up to ${view.caps.requests} model requests, ${view.caps.tokens} tokens, ` +
    `${view.caps.tools} tool operations; concurrency ${view.caps.concurrency}; retained output up to ${view.caps.outputBytes} bytes.`);
  bullet(`${view.caps.remainingGoalRequests} requests remain in the shared whole-Goal allowance. Trial requests consume that same allowance; this decision cannot top it up.`);
  bullet(`Estimated maximum risk: ${formatCostCap(view.cost.estimatedMaximumMicros)}. This is NOT a guaranteed invoice cap.`);
  bullet(`Basis: ${line(view.cost.basis)}. Qualification: ${line(view.cost.qualification)}.`);
  bullet("No silent model/effort/transport fallback, automatic retry, reuse of a consumed runtime or replay of an UNKNOWN request. An uncertain outcome stops dispatch and keeps its reservations.");
  heading("Frozen inputs and execution");
  bullet(`Installed offline image: ${view.imageId}. Containers have no network, host shell, host credentials or Docker socket.`);
  for (const input of view.inputs)
    bullet(`${input.kind}: ${line(input.path)} — ${input.bytes} bytes, original mode ${input.mode.toString(8).padStart(4, "0")}, SHA-256 ${input.sha256}.`);
  heading("Commitments");
  bullet(`Original Goal: ${view.definitionHash}. Candidate: ${view.candidateHash}.`);
  bullet(`Qualified profile: ${view.profileHash}. Snapshot: ${view.snapshotHash}.`);
  bullet(`Bundle: ${view.bundleHash}. Operation: ${line(view.operationId)}.`);
  paragraph("Choosing Run these trials permits only this exact frozen experiment. Paid credentials may be retrieved only afterwards by the original host, never by a worker or container. Changed inputs, pause, cancel, ownership loss or a different epoch invalidate this decision.");
  paragraph("Cancel or Escape sends no paid request. It does not mean the Goal is complete.");
  return lines.join("\n");
}
