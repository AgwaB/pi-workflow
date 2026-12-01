// Detached, offline-only host composition. No native/stock/extension binding can enter this path.
import { goalCampaignBinding, readGoalCampaignPlan, type GoalCampaignTerms } from './goal-campaign.js';
import { assertGoalExecutionCaptureBinding, assertGoalExecutionCaptureCurrent, goalExecutionCapturedSnapshot,
  goalExecutionDockerInputs, readGoalExecutionCapturedFile, type CapturedExecutionInputs } from './goal-execution-capture.js';
import { CODE_TOOLS_COMMAND_SECONDS, CODE_TOOLS_CONTROL_MS, codeToolsSha256 } from './goal-execution-code-tools-contract.js';
import { createCodeToolsDockerBroker, materializeCodeToolsInput, type CodeToolsDockerOptions } from './goal-execution-code-tools-docker.js';
import { assertOfflineCodeToolsBinding, runReleasedWorkflowGoalCodeTools, type CodeToolsRunnerInput } from './goal-execution-code-tools-frames.js';
import { codeToolsPlanBudgetCurrent, codeToolsPlanFromRelease, codeToolsVerifyCaptureManifest, offlineCodeToolsProfileHash, parseCodeToolsManifest,
  qualifyCodeToolsDefinition, qualifyCodeToolsNativePlan, type CodeToolsRelease } from './goal-execution-code-tools-host.js';
import { goalJson, goalWorkflowInput } from './goal-json.js';
import { parseGoalCampaignNativePlan } from './goal-execution-native-options.js';
import type { GoalExecutionAuthority } from './goal-execution-policy.js';

interface OfflineInput extends Pick<CodeToolsRunnerInput, 'binding' | 'ledger' | 'evidence' | 'signal' | 'viewedUsed' | 'mayStart'> {
  readonly capture: CapturedExecutionInputs; readonly owner: object; readonly release: CodeToolsRelease;
  readonly definition: GoalExecutionAuthority; readonly consent: { readonly planPath: string; readonly terms: GoalCampaignTerms; readonly bindingSha256: string };
  readonly profileHash: string; readonly deadline: number;
  readonly docker: Omit<CodeToolsDockerOptions, 'commandSeconds' | 'controlTimeoutMs'>;
}
const launched = new WeakSet<CapturedExecutionInputs>();
// An unresolved owned object fences that local executor in this process. The
// production recovery/administrative reset belongs to the durable custody layer.
const failedLocalEndpoints = new Set<string>();
const failedMockExecutors = new WeakSet<NonNullable<CodeToolsDockerOptions['spawn']>>();

export async function runWorkflowGoalCodeToolsOffline(input: OfflineInput) {
  const { capture, owner, release, definition, consent } = input;
  const { endpoint, spawn } = input.docker;
  const dockerFenced = () => spawn ? failedMockExecutors.has(spawn) : failedLocalEndpoints.has(endpoint);
  if (dockerFenced()) throw new Error('GOAL_CODE_TOOLS_DOCKER_FENCED');
  assertGoalExecutionCaptureBinding(capture, owner, 0, release.operationId);
  if (launched.has(capture)) throw new Error('GOAL_CODE_TOOLS_NO_REPLAY');
  launched.add(capture);
  const plan = codeToolsPlanFromRelease(capture, release), committed = goalExecutionDockerInputs(capture).commitment;
  const snapshot = goalExecutionCapturedSnapshot(capture);
  const reviewed = await readGoalCampaignPlan(consent.planPath), shard = reviewed.shards[plan.shard!.index - 1], bound = shard?.codeTools;
  if (!reviewed.codeTools || goalCampaignBinding(reviewed, consent.terms).bindingSha256 !== consent.bindingSha256
    || reviewed.tableId !== plan.shard?.tableId || reviewed.tableSha256 !== plan.shard?.tableSha256 || reviewed.runs !== plan.shard.count
    || !bound || shard.planSha256 !== plan.planSha256 || bound.definitionHash !== committed.codeToolsPlan?.definitionHash
    || bound.imageId !== committed.codeToolsPlan.imageId || snapshot.profileHash !== input.profileHash
    || definition.limits.jobTimeoutMs !== bound.jobTimeoutMs) throw new Error('GOAL_CODE_TOOLS_OFFLINE_CONSENT_DRIFT');
  const spec = qualifyCodeToolsDefinition(definition, plan, reviewed.perRunCeiling);
  if (offlineCodeToolsProfileHash(plan, spec) !== snapshot.profileHash
    || goalJson(spec) !== goalJson(committed.codeToolsPlan.spec) || goalJson(spec) !== goalJson(bound.host))
    throw new Error('GOAL_CODE_TOOLS_HOST_DRIFT');
  assertOfflineCodeToolsBinding(input.binding, { planSha256: plan.planSha256, profile: plan.profile, spec });
  const initial = input.ledger.snapshot();
  codeToolsPlanBudgetCurrent(plan, initial.used, initial.limit);
  if (initial.used !== input.viewedUsed) throw new Error('GOAL_CODE_TOOLS_ROOT_DRIFT');
  const deadline = Math.min(input.deadline, performance.now() + bound.jobTimeoutMs);
  const live = async () => {
    input.signal.throwIfAborted();
    if (dockerFenced()) throw new Error('GOAL_CODE_TOOLS_DOCKER_FENCED');
    if (performance.now() >= deadline) throw new Error('GOAL_CODE_TOOLS_DEADLINE');
    await input.mayStart();
    await assertGoalExecutionCaptureCurrent(capture);
    input.signal.throwIfAborted();
    if (performance.now() >= deadline) throw new Error('GOAL_CODE_TOOLS_DEADLINE');
  };
  await live();
  const manifestBytes = await readGoalExecutionCapturedFile(capture, spec.manifestPath, 2 * 1024 * 1024);
  const nativeBytes = await readGoalExecutionCapturedFile(capture, definition.planPath, 256 * 1024);
  if (codeToolsSha256(manifestBytes) !== bound.manifestSha256 || codeToolsSha256(nativeBytes) !== shard.nativePlanSha256)
    throw new Error('GOAL_CODE_TOOLS_REVIEWED_FILES_DRIFT');
  const manifest = parseCodeToolsManifest(manifestBytes, plan.task.candidateManifestSha256);
  const native = parseGoalCampaignNativePlan(goalWorkflowInput(new TextDecoder('utf-8', { fatal: true }).decode(nativeBytes)));
  qualifyCodeToolsNativePlan(native, definition, plan, manifest);
  const paths = codeToolsVerifyCaptureManifest(capture, plan, manifest), files = [];
  for (let i = 0; i < paths.length; i++) files.push({ path: manifest.files[i]!.path,
    bytes: await readGoalExecutionCapturedFile(capture, paths[i]!, Math.max(1, manifest.files[i]!.bytes)) });
  await live();
  const staged = await materializeCodeToolsInput(input.docker.stateRoot, manifest, plan.task.candidateManifestSha256, files);
  const broker = await createCodeToolsDockerBroker({ ...input.docker, commandSeconds: CODE_TOOLS_COMMAND_SECONDS, controlTimeoutMs: CODE_TOOLS_CONTROL_MS });
  await live();
  if (!(await broker.supportCheckCodeTools()).ok) throw new Error('GOAL_CODE_TOOLS_DOCKER_SUPPORT');
  const summary = await runReleasedWorkflowGoalCodeTools(plan, { spec, binding: input.binding, scope: goalJson({ snapshot, release, consent: consent.bindingSha256 }),
    maximumRequests: plan.totals.maxModelTurns, viewedUsed: input.viewedUsed, deadline, signal: input.signal, ledger: input.ledger,
    evidence: input.evidence, mayStart: live,
    openRole: frame => broker.openRole({ trialId: plan.trialId, actor: frame.role, toolSlots: frame.toolSlots,
      input: staged, manifestSha256: plan.task.candidateManifestSha256 }) });
  if (summary.cleanupUnconfirmed) {
    if (spawn) failedMockExecutors.add(spawn);
    else failedLocalEndpoints.add(endpoint);
  }
  return summary;
}
