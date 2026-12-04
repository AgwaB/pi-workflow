// Read-only v2 host qualification. Neither reviewed data nor a capture can dispatch a request.
import { CODE_TOOLS_B30_STORE_BYTES, CODE_TOOLS_IMAGE_ID, parseGoalCodeToolsHostSpec } from './goal-execution-code-tools-contract.js';
import { codeToolsInputManifestSha256, type CodeToolsInputManifest } from './goal-execution-code-tools-docker.js';
import { goalExecutionCapturedSnapshot, goalExecutionDockerInputs, type CapturedExecutionInputs } from './goal-execution-capture.js';
import type { GoalExecutionAuthority, GoalExecutionCodeToolsRequestPlanDeclaration } from './goal-execution-policy.js';
import type { GoalCampaignNativePlanData } from './goal-execution-native-options.js';
import { compileScienceCodeToolsPlanV2, scienceCodeToolsRequestCeiling, scienceCodeToolsRoles, scienceCodeToolsSlots, type ScienceCodeToolsPlan, type ScienceRefusal } from './goal-execution-science-request-plan.js';
import { goalHash, goalJson } from './goal-json.js';

/** Profile identity for the one exact fixture wire, never a native profile hash. */
export function offlineCodeToolsProfileHash(plan: Pick<ScienceCodeToolsPlan, 'profile' | 'limits'>,
  spec: ReturnType<typeof parseGoalCodeToolsHostSpec>): string {
  return goalHash({ schema: spec.binding, profile: plan.profile, limits: plan.limits, spec });
}

export function sealWorkflowGoalCodeToolsPlan(declared: GoalExecutionCodeToolsRequestPlanDeclaration,
  files: readonly { path: string; bytes: Uint8Array }[], budget?: { cap: number; used: number; generationsUsed?: number }): ScienceCodeToolsPlan | ScienceRefusal {
  const { host: _host, goalHeadroomRequests, generationLimit, plannedGenerations, ...spec } = declared;
  const sources = [];
  for (const [path, sha256] of [[spec.task.packetPath, spec.task.packetSha256], [spec.task.answerSchemaPath, spec.task.answerSchemaSha256]] as const) {
    const file = files.find(entry => entry.path === path);
    if (!file) return Object.freeze({ ok: false, code: 'source-not-captured', detail: path });
    sources.push({ path, sha256, bytes: Uint8Array.from(file.bytes) });
  }
  return compileScienceCodeToolsPlanV2({ ...spec, sources, budget: { requestLimit: budget?.cap ?? 0,
    requestsUsed: budget?.used ?? 'UNKNOWN', generationsUsed: budget?.generationsUsed ?? 'UNKNOWN',
    goalHeadroomRequests, generationLimit, plannedGenerations } });
}

export function parseCodeToolsManifest(bytes: Uint8Array, expected: string): CodeToolsInputManifest {
  if (bytes.byteLength > 2 * 1024 * 1024) throw new Error('GOAL_CODE_TOOLS_MANIFEST_SIZE');
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as CodeToolsInputManifest;
  if (codeToolsInputManifestSha256(manifest) !== expected) throw new Error('GOAL_CODE_TOOLS_MANIFEST_DRIFT');
  return manifest;
}

export function qualifyCodeToolsDefinition(authority: GoalExecutionAuthority, plan: ScienceCodeToolsPlan, requestCap: number | undefined) {
  const decl = authority.requestPlan;
  if (!decl || !('kind' in decl) || !decl.host || !decl.shard || !plan.shard || authority.mode !== undefined || authority.outputPaths
    || authority.imageId !== CODE_TOOLS_IMAGE_ID || requestCap === undefined || requestCap !== plan.budgetCheck.limit
    || requestCap > scienceCodeToolsRequestCeiling(plan.limits) || authority.limits.campaignRequests !== requestCap
    || (plan.limits.toolBudget !== 100 && decl.host.retention.maxBytes > CODE_TOOLS_B30_STORE_BYTES)
    || authority.limits.trials !== 1 || authority.limits.jobs !== 1 || authority.limits.campaignConcurrency !== 1
    || authority.limits.memoryMiB !== 512 || authority.limits.pids !== 128 || authority.limits.scratchMiB !== 64
    || plan.limits.maxOutputTokens !== authority.limits.outputTokensPerRequest || decl.goalHeadroomRequests !== plan.budgetCheck.headroom
    || decl.resultRule !== plan.resultRule || decl.retentionRule !== plan.retentionRule
    || decl.plannedGenerations !== plan.totals.generations || decl.approvalId !== plan.approvalId || decl.structure !== plan.structure
    || ![ [decl.shard, plan.shard], [decl.profile, plan.profile], [decl.task, plan.task], [decl.limits, plan.limits] ].every(([a, b]) => goalJson(a) === goalJson(b)))
    throw new Error('GOAL_CODE_TOOLS_DEFINITION_DRIFT');
  return parseGoalCodeToolsHostSpec(decl.host);
}

export function qualifyCodeToolsNativePlan(nativePlan: GoalCampaignNativePlanData, authority: GoalExecutionAuthority,
  plan: ScienceCodeToolsPlan, manifest: CodeToolsInputManifest) {
  const d = authority.requestPlan;
  if (!d || !('kind' in d) || !d.host) throw new Error('GOAL_CODE_TOOLS_HOST_SPEC');
  const { campaign } = nativePlan.declaration, [p] = campaign.profiles, [cell] = campaign.cells;
  const need = [authority.planPath, authority.runnerPath, authority.offlineTestPath, plan.task.packetPath, plan.task.answerSchemaPath, d.host.manifestPath,
    ...manifest.files.map(f => `${d.host!.candidateRoot}/${f.path}`)];
  const candidatePrefix = `${d.host.candidateRoot}/`;
  if (need.slice(0, 6).some(path => path.startsWith(candidatePrefix)) || new Set(need).size !== need.length
    || need.some(path => !campaign.inputPaths.includes(path)) || campaign.inputPaths.some(path => path.startsWith(candidatePrefix) && !need.includes(path))
    || campaign.profiles.length !== 1 || !p || p.id !== plan.profile.id || p.provider !== plan.profile.provider || p.model !== plan.profile.model || p.effort !== plan.profile.effort
    || nativePlan.modelInputs.length !== 1 || nativePlan.modelInputs[0]?.maxTokens !== plan.limits.maxOutputTokens
    || nativePlan.declaration.sdkOptions[0]?.temperature.kind !== 'omitted'
    || campaign.cells.length !== 1 || !cell || cell.taskKind !== 'code' || cell.task !== plan.task.id || cell.structure !== plan.structure || cell.repeats !== 1
    || cell.requestsPerTrial !== plan.totals.maxModelTurns || cell.toolsPerTrial !== plan.totals.toolSlots
    || cell.tokensPerTrial !== plan.totals.maxModelTurns * (plan.limits.maxContextTokens + plan.limits.maxOutputTokens)
    || cell.agents.length !== plan.frames.length || cell.agents.some((agent, i) => agent.role !== plan.frames[i]!.role || agent.profileId !== p.id
      || agent.requests !== plan.frames[i]!.maxModelTurns || agent.tools !== plan.frames[i]!.toolSlots
      || agent.tokens !== agent.requests * (plan.limits.maxContextTokens + plan.limits.maxOutputTokens)
      || goalJson(agent.after.map(id => cell.agents.find(a => a.id === id)?.role ?? null)) !== goalJson(plan.frames[i]!.handoffsFrom))
    || campaign.protocol.concurrency !== 1)
    throw new Error('GOAL_CODE_TOOLS_NATIVE_PLAN_DRIFT');
}

export function codeToolsPlanBudgetCurrent(plan: ScienceCodeToolsPlan, used: number, limit: number): void {
  const roles = scienceCodeToolsRoles(plan.structure, plan.limits);
  const { roleFrames, toolSlots, maxModelTurns, requests } = plan.totals, check = plan.budgetCheck;
  if (roleFrames !== roles.length || roleFrames !== plan.frames.length || toolSlots !== scienceCodeToolsSlots(plan.limits) || maxModelTurns !== toolSlots + roleFrames
    || requests !== maxModelTurns || check.planned !== maxModelTurns || limit !== check.limit
    || ![used, limit, check.headroom].every(n => Number.isSafeInteger(n) && n >= 0) || limit > scienceCodeToolsRequestCeiling(plan.limits)
    || used + maxModelTurns + check.headroom > limit
    || roles.some((r, i) => { const f = plan.frames[i]!; return f.index !== i || f.role !== r.role || f.toolSlots !== r.toolSlots
      || f.maxModelTurns !== r.maxModelTurns || goalJson(f.handoffsFrom) !== goalJson(r.handoffsFrom) || goalJson(f.limits) !== goalJson(plan.limits); }))
    throw new Error('GOAL_CODE_TOOLS_BUDGET_OR_GEOMETRY');
}

export interface CodeToolsRelease { readonly operationId: string; readonly snapshotHash: string; readonly planHash: string | null }
export function codeToolsPlanFromRelease(capture: CapturedExecutionInputs, release: CodeToolsRelease): ScienceCodeToolsPlan {
  const { commitment, requestPlan } = goalExecutionDockerInputs(capture);
  const committed = commitment.codeToolsPlan, plan = requestPlan as ScienceCodeToolsPlan | undefined;
  if (!committed || commitment.requestPlan || plan?.ok !== true || plan.schema !== 'science-request-plan-v2'
    || release.operationId !== commitment.operationId || release.snapshotHash !== goalExecutionCapturedSnapshot(capture).snapshotHash
    || release.planHash !== committed.hash || plan.planSha256 !== committed.planSha256
    || plan.totals.roleFrames !== committed.roleFrames || plan.totals.maxModelTurns !== committed.maxModelTurns
    || plan.totals.toolSlots !== committed.toolSlots || plan.task.candidateManifestSha256 !== committed.candidateManifestSha256)
    throw new Error('GOAL_CODE_TOOLS_RELEASE_DRIFT');
  return plan; // Private capture already rehashed and deep-froze this plan; no DTO restore path.
}

export function codeToolsVerifyCaptureManifest(capture: CapturedExecutionInputs, plan: ScienceCodeToolsPlan,
  manifest: CodeToolsInputManifest): readonly string[] {
  const { commitment } = goalExecutionDockerInputs(capture);
  const bound = commitment.codeToolsPlan;
  if (!bound || bound.candidateManifestSha256 !== codeToolsInputManifestSha256(manifest)
    || ![[plan.task.packetPath, plan.task.packetSha256], [plan.task.answerSchemaPath, plan.task.answerSchemaSha256]].every(([path, hash]) =>
      commitment.files.some(f => f.path === path && f.sha256 === hash))) throw new Error('GOAL_CODE_TOOLS_CAPTURE_INPUT_DRIFT');
  const candidatePrefix = `${bound.spec.candidateRoot}/`, files = new Map(commitment.files.filter(f => f.path.startsWith(candidatePrefix)).map(f => [f.path, f]));
  const paths = manifest.files.map(f => {
    const path = `${candidatePrefix}${f.path}`, saved = files.get(path);
    if (!saved || saved.sha256 !== f.sha256 || saved.bytes !== f.bytes || (saved.mode & 0o111 ? 0o555 : 0o444) !== f.mode)
      throw new Error('GOAL_CODE_TOOLS_CAPTURE_INPUT_DRIFT');
    return path;
  });
  if (paths.length !== files.size) throw new Error('GOAL_CODE_TOOLS_CAPTURE_CENSUS_DRIFT');
  return paths;
}
