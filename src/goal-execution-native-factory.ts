import { digest, goalHash, goalWorkflowHash, goalJson, id, nat, obj, parse, GOAL_MAX_BYTES } from "./goal-json.js";
import { createGoalHostWorkQueue, goalHostGenerationWorkId, type GoalHostWorkQueue, type GoalHostWorkObservation } from "./goal-host-work.js";
import { createWorkflowGoalExecutionController, type WorkflowGoalExecutionController } from "./goal-execution-controller.js";
import { assertGoalExecutionCaptureBinding, goalExecutionCapturedSnapshot, goalExecutionDockerInputs } from "./goal-execution-capture.js";
const goalExecutionCapturedSnapshotHash = (snapshot: { snapshotHash: string }) => snapshot.snapshotHash;
import { goalExecutionRequestFingerprint, type GoalExecutionData, type GoalExecutionSubmission } from "./goal-execution-session.js";
import { compileGoalCampaignScheduleGeometry } from "./goal-execution-plan.js";
import type { GoalExecutionEvidenceReadBinding } from "./workflow-goal-workspace-tools.js";
import { parseGoalCampaignNativePlanText } from "./goal-execution-native-preparation.js";
import { workflowGoalOfflineExecutionProfile, runWorkflowGoalOfflineDriver, stopWorkflowGoalOfflineDriverOwned,
  readWorkflowGoalOfflineEvidence, pageWorkflowGoalOfflineEvidence, workflowGoalOfflineEvidenceRecords,
  WORKFLOW_GOAL_OFFLINE_TECHNICAL_PROFILE } from "./goal-execution-offline-driver.js";
import { createGoalNativeSocketDirectory, type GoalNativeSocketDirectory } from "./goal-native-socket-directory.js";
import { workflowGoalNativeRunPaths } from "./goal-native-run-paths.js";
import { assertGoalExecutionDriverGrantCurrent, type GoalExecutionDriverGrant } from "./goal-execution-session.js";
import type { CapturedExecutionInputs } from "./goal-execution-capture.js";
import { openWorkflowGoalNativeRequests, type WorkflowGoalNativeRequests } from "./goal-execution-native-budget.js";
import { openWorkflowGoalNativeEvidenceCatalog, type WorkflowGoalNativeEvidenceCatalog } from "./goal-native-evidence-catalog.js";
import { observeWorkflowGoalNativeSdk, type WorkflowGoalNativeSdkObservation } from "./goal-execution-sdk-observation.js";
import { openWorkflowGoalNativeDriverV3, type WorkflowGoalNativeDriver, type WorkflowGoalNativeDriverOptionsV3 } from "./goal-execution-native-driver.js";
import { prepareWorkflowGoalNativeSdkProfileV3 } from "./goal-execution-native-profile.js";
import { goalNativeSdkProfileV3Hash } from "./goal-execution-sdk-profile-v3.js";
import { loadGoalExecutionRunnerProtocol } from "./goal-execution-runner-protocol.js";
import { goalPaidExecutionProgress } from "./goal-execution-progress.js";
import { GOAL_SDK_DEFAULT_LIMITS, type GoalSdkContext } from "./goal-execution-sdk-realm.js";
import { createHash } from "node:crypto";
import { goalRequestCostBoundMicros, GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE } from "./goal-cost-bound.js";
import { captureWorkflowGoalSdkModel, describeWorkflowGoalSdkModel, workflowGoalSdkExtensionWireInputs, type GoalSdkHostModelInput } from "./goal-execution-sdk-host.js";
import { goalPaidLaneApprovalView, goalPaidLaneBindingKind, goalPaidLaneFrameExecutor, goalPaidLaneRootFrameGuard, observeGoalExtensionProvider, openGoalPaidLane,
  goalPaidExtensionLaneProfile, goalPaidExtensionLaneProfileHash, isGoalPaidExtensionLaneProfile,
  type GoalPaidLaneBinding, type GoalPaidLanePublication } from "./goal-execution-extension-paid-lane.js";
import { codeToolsPlanBudgetCurrent, codeToolsPlanFromRelease, qualifyCodeToolsDefinition } from "./goal-execution-code-tools-host.js";
import { CODE_TOOLS_LIVE_DOCKER, assertCodeToolsLaneProfileQualified, assertCodeToolsObservationQualified,
  runWorkflowGoalCodeToolsLive } from "./goal-execution-code-tools-live.js";
import { assertCodeToolsLiveSpec, codeToolsPrice, isCodeToolsLiveSpec } from "./goal-execution-code-tools-contract.js";
import { assertGoalExecutionCaptureCurrent } from "./goal-execution-capture.js";
import type { GoalExecutionCodeToolsRequestPlanDeclaration } from "./goal-execution-policy.js";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { scienceCodeToolsRequestCeiling, type ScienceCodeToolsPlan, type ScienceRequestPlan, type ScienceRefusal } from "./goal-execution-science-request-plan.js";
import { goalPaidUnknownEvidenceOf, recordGoalPaidUnknownEvidence } from "./goal-paid-unknown-evidence.js";
import { goalPaidAnswerTextOf, recordGoalPaidAnswerTexts } from "./goal-paid-answer-text.js";
import { assertWorkflowGoalHostLifetimeCurrent, assertWorkflowGoalHostPostProducerGenerationCurrent,
  settleWorkflowGoalHostPostProducerGeneration, workflowGoalHostExecutionContext, workflowGoalHostCodeToolsCampaignAuthority,
  workflowGoalHostExecutionBudgetSnapshot, workflowGoalHostRequestBudget, workflowGoalHostLifetimeSignal, readWorkflowGoalExecutionPlan, captureWorkflowGoalExecutionInputs,
  revokeWorkflowGoalHostLifetime, prepareWorkflowGoalHostPostProducerVerifierPhase,
  workflowGoalHostPostProducerPublication, workflowGoalHostPostProducerVerifierSources,
  type PreparedWorkflowGoalHostLifetime } from "./goal-workflow-runtime.js";

type OriginalSettlement = Awaited<ReturnType<typeof settleWorkflowGoalHostPostProducerGeneration>>;
type OriginalSources = OriginalSettlement["sources"];
interface Generation {
  readonly generation: number;
  readonly fingerprint: string;
  readonly operationId: string;
  sources?: OriginalSources;
  candidateHash?: string;
  inputPaths?: readonly string[];
  summary?: GoalExecutionData;
  jobSucceeded: boolean;
  succeeded: boolean;
}
export interface WorkflowGoalExecutionEvidenceSnapshot {
  readonly schema: "goal-native-offline-evidence-subject-v1";
  readonly rootRunId: string;
  readonly generation: number;
  readonly operationId: string;
  readonly candidateHash: string;
  readonly profileHash: string;
  readonly indexHash: string;
  readonly summaryHash: string;
  readonly scoreHash: string;
  readonly campaignHash: string;
  readonly publication?: NonNullable<ReturnType<typeof workflowGoalHostPostProducerPublication>>;
  readonly totalRecords: number;
  readonly requiredRecords: readonly Readonly<{ id: string; sha256: string; bytes: number }>[];
  readonly offlineOnly: true;
  readonly scientificEligibility: "not-established";
}
export interface WorkflowGoalNativeFactory {
  readonly queue: GoalHostWorkQueue;
  /** Synchronous reservation ONLY. startAfterLease is called by the engine's
   * successful physical lease-release observer, NEVER by this factory. */
  stageGeneration(input: Readonly<{ generation: number; fingerprint: string }>): GoalHostWorkObservation;
  /** Original producer observations with a separately observed post-publication
   * candidate when the fixed host wrote outputs; never JSON-derived custody. */
  sources(generation: number): OriginalSources;
  /** Small Core DATA, not a judge verdict or paid/source qualification. */
  summary(generation: number): GoalExecutionData;
  /** Host-only evidence DATA: no actor tool/read/paid permission is installed. */
  records(generation: number): ReturnType<typeof workflowGoalOfflineEvidenceRecords>;
  readEvidence(generation: number, recordId: string): Promise<string>;
  pageEvidence(generation: number, recordId: string, offset: number): ReturnType<typeof pageWorkflowGoalOfflineEvidence>;
  /** Host-only original known-job projection. A private original verifier must
   * separately bind this port; its JSON/hashes/hint grant no actor permission. */
  executionEvidence(generation: number): Readonly<{ snapshot: WorkflowGoalExecutionEvidenceSnapshot; binding: GoalExecutionEvidenceReadBinding }>;
  /** Restriction on an actual known job, never publication authority by itself. */
  assertPublicationStart(generation: number): void;
  /** Raw bounded owned retirement; must NEVER be controller.stop/queue.stop. */
  stopOwned(): Promise<void>;
}
const reservations = new WeakMap<PreparedWorkflowGoalHostLifetime, { factory?: WorkflowGoalNativeFactory; refused?: boolean }>();
// Separate one-use paid reservation owned only by the private producer below.
const paidReservations = new WeakSet<PreparedWorkflowGoalHostLifetime>();
// FW: one paid phase-A (consent-only) factory reservation per lifetime.
const paidPhaseA = new WeakSet<PreparedWorkflowGoalHostLifetime>();
const stageCheck = obj({ generation: nat, fingerprint: digest });
function fail(code: string): never { throw new Error(`GOAL_NATIVE_FACTORY_${code}`); }

/** PRIVATE ORIGINAL paid fixed-port producer (T09). NOT exported, no issuer,
 * registration or test hook. Ports exist ONLY for an original current lifetime
 * whose ORIGINAL admission declares paid execution (mode absent) with
 * request-benchmark effect (paid lane admitted by the Goal consent); ownership is the private
 * WeakMap below, never a caller DTO. Every port takes only the Core driver's
 * live input (grant/capture/operationId) and delegates to the original
 * lifetime-first constructors, which re-verify the live paid Core grant:
 *   reservation -> same Root ledger namespace (openWorkflowGoalNativeRequests)
 *   auth/wire/ACK -> original V3 driver over the ORIGINAL observation H1
 *   evidence -> original opaque catalog in the run-owned namespace.
 * Execution gates E1/E2 and the SDK import latch are unchanged and CLOSED, so
 * the installed host cannot reach this producer. One production per lifetime;
 * replay, foreign/copied lifetime or ports, and retired lifetimes are refused. */
type PaidDriverInput = Readonly<{ grant: GoalExecutionDriverGrant; capture: CapturedExecutionInputs; operationId: string }>;
interface WorkflowGoalPaidFixedPorts {
  reservation(input: PaidDriverInput): Promise<WorkflowGoalNativeRequests>;
  evidence(input: PaidDriverInput & Readonly<{ maximumRecords: number; maximumRecordBytes: number; maximumTotalBytes: number }>): Promise<WorkflowGoalNativeEvidenceCatalog>;
  observation(): Promise<WorkflowGoalNativeSdkObservation>;
  wire(input: Omit<WorkflowGoalNativeDriverOptionsV3, "lifetime" | "observation">): Promise<WorkflowGoalNativeDriver>;
}
const paidFixedPorts = new WeakMap<PreparedWorkflowGoalHostLifetime, WorkflowGoalPaidFixedPorts>();
const paidPortUses = new WeakMap<WorkflowGoalPaidFixedPorts, Set<string>>();
function exactPaidInput(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail("PAID_FIXED_PORT_EXACT_INPUT");
  const own = Reflect.ownKeys(value), d = Object.getOwnPropertyDescriptors(value);
  if (own.length !== keys.length || keys.some(key => !Object.hasOwn(d, key) || !("value" in d[key]))) fail("PAID_FIXED_PORT_EXACT_INPUT");
  return Object.fromEntries(keys.map(key => [key, d[key].value]));
}
function produceWorkflowGoalPaidFixedPorts(lifetime: PreparedWorkflowGoalHostLifetime): WorkflowGoalPaidFixedPorts {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); // FIRST, before metadata.
  if (paidReservations.has(lifetime)) fail("PAID_ORIGINAL_RESERVATION_UNAVAILABLE_NO_REOPEN");
  paidReservations.add(lifetime); // Synchronous one-use reservation BEFORE admission read.
  const context = workflowGoalHostExecutionContext(lifetime); // ORIGINAL admission only.
  if ((context.execution as { mode?: unknown }).mode !== undefined || context.execution.paidApproval !== "required" ||
      !context.allowedEffects.includes("request-benchmark")) fail("PAID_ORIGINAL_ADMISSION_REQUIRED");
  const owned = (port: string, operationId?: string) => {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    if (paidFixedPorts.get(lifetime) !== ports) fail("PAID_FIXED_PORTS_RETIRED");
    if (operationId !== undefined) {
      id(operationId); const uses = paidPortUses.get(ports)!, key = `${port}:${operationId}`;
      if (uses.has(key)) fail("PAID_FIXED_PORT_REPLAY_NO_REOPEN");
      uses.add(key);
    }
  };
  const openPaidReservation = async (grant: GoalExecutionDriverGrant, capture: CapturedExecutionInputs,
    operationId: string, evidenceRoot: string): Promise<WorkflowGoalNativeRequests> => {
    // Existing short-owned socket mechanism; joined AFTER the ledger channel.
    const directory = await createGoalNativeSocketDirectory();
    try {
      owned("reservation"); await directory.assertCurrent(); owned("reservation");
      const requests = await openWorkflowGoalNativeRequests({ lifetime, grant, capture, operationId,
        evidenceRoot, socketPath: directory.socketPath,
        attemptKey: `paid-${goalHash({ rootRunId: context.rootRunId, operationId })}` });
      let closing: Promise<void> | undefined;
      return Object.freeze({ ...requests, close() {
        closing ??= requests.close().finally(() => directory.close());
        return closing;
      } });
    } catch (error) { await directory.close(); throw error; }
  };
  const ports: WorkflowGoalPaidFixedPorts = Object.freeze({
    reservation(input: PaidDriverInput) {
      // Ownership/replay refusal is synchronous, before any await or construction.
      const { grant, capture, operationId } = exactPaidInput(input, ["grant", "capture", "operationId"]) as PaidDriverInput;
      owned("reservation", operationId);
      const paths = workflowGoalNativeRunPaths(lifetime, operationId);
      return openPaidReservation(grant, capture, operationId, paths.requestEvidenceRoot);
    },
    evidence(input: Parameters<WorkflowGoalPaidFixedPorts["evidence"]>[0]) {
      const v = exactPaidInput(input, ["grant", "capture", "operationId", "maximumRecords", "maximumRecordBytes", "maximumTotalBytes"]) as
        PaidDriverInput & { maximumRecords: number; maximumRecordBytes: number; maximumTotalBytes: number };
      owned("evidence", v.operationId);
      return openWorkflowGoalNativeEvidenceCatalog({ lifetime, grant: v.grant, capture: v.capture, operationId: v.operationId,
        root: workflowGoalNativeRunPaths(lifetime, v.operationId).catalogRoot, maximumRecords: v.maximumRecords,
        maximumRecordBytes: v.maximumRecordBytes, maximumTotalBytes: v.maximumTotalBytes });
    },
    observation() { owned("observation"); return observeWorkflowGoalNativeSdk(lifetime); },
    wire(input: Parameters<WorkflowGoalPaidFixedPorts["wire"]>[0]) {
      const v = exactPaidInput(input, ["grant", "capture", "operationId", "profile", "maximumRecordBytes", "maximumTotalBytes",
        "assertMayStartRequest", "publishCoverage"]) as Omit<WorkflowGoalNativeDriverOptionsV3, "lifetime" | "observation">;
      owned("wire", v.operationId);
      // auth -> wire -> ACK stay inside the ORIGINAL V3 driver: lifetime FIRST,
      // live paid Core grant, original observation H1, same SDK host binding.
      return observeWorkflowGoalNativeSdk(lifetime).then(observation => {
        owned("wire");
        return openWorkflowGoalNativeDriverV3({ lifetime, grant: v.grant, capture: v.capture, operationId: v.operationId,
          profile: v.profile, maximumRecordBytes: v.maximumRecordBytes, maximumTotalBytes: v.maximumTotalBytes,
          assertMayStartRequest: v.assertMayStartRequest, publishCoverage: v.publishCoverage, observation });
      });
    },
  });
  paidPortUses.set(ports, new Set()); paidFixedPorts.set(lifetime, ports);
  return ports;
}

/** Paid factory branch. Fixed ports come ONLY from the private producer above.
 * Controller/profile-V3 assembly, original paid UI (T10), runner (T13) and the
 * T17 gate qualification are not composed in this slice, so the produced ports
 * are retired at once and the factory refuses permanently for this lifetime. */
// ID: the Goal consent (Run / Change / Cancel) is the ONLY human decision. There
// is no second paid screen. The release record below is written only by THIS
// factory's own session release check (assertPaidAuthority) for THIS lifetime,
// operation, request and sealed capture, and is observed once at driver entry
// (phase B) BEFORE any fixed port, reservation, auth or wire.
type PaidRelease = Readonly<{ operationId: string; requestFingerprint: string; snapshotHash: string; planHash: string | null }>;
/** FX/ID: module-private qualification of the paid envelope (phase B, R4). Every value is
 * DERIVED from original sealed/host data only, never from a caller DTO:
 *  - imageId: the consented definition's installed image ID (context.execution,
 *    covered by definitionHash; the same ID the Docker job runner pins);
 *  - bundleHash: the sealed capture commitment's Docker input manifest digest;
 *  - endpoint: the profile-V3 binding model baseUrl (the realm validator pins it
 *    to the fixed host registry per api/provider);
 *  - requestShapeHash: digest of the SEALED request-plan frames for that profile
 *    (api, provider, model, endpoint, binding options, per-frame prompt sha/bytes);
 *  - cost: ESTIMATE upper bound = sealed frames x (maxPromptBytes as input-token
 *    bound x max catalog input price + binding maxTokens x max catalog output price).
 * Any drift (profile hash vs capture, plan digest/commitment, manifest digest,
 * definition, binding/profile mismatch, endpoint form) throws -> refusal, no reservation. */
type PaidBindingView = { id: string; model: { api?: unknown; provider?: unknown; id?: unknown; baseUrl?: unknown;
  thinkingLevelMap?: Record<string, string | null>; cost?: { input?: unknown; output?: unknown; tiers?: { input?: unknown; output?: unknown }[] } };
  options: { maxTokens?: unknown; reasoning?: unknown } };
const PAID_COST_QUALIFICATION = "estimate only: SDK model-catalog list prices, not provider usage, invoice or guaranteed cap";
function paidViewQualification(context: ReturnType<typeof workflowGoalHostExecutionContext>,
  fresh: ReturnType<typeof workflowGoalHostExecutionContext>, capture: CapturedExecutionInputs,
  nativePlan: ReturnType<typeof parseGoalCampaignNativePlanText>, profile: unknown, maximumRequests: number,
  remainingGoalRequests: number) {
  const snapshot = goalExecutionCapturedSnapshot(capture), sealed = goalExecutionDockerInputs(capture);
  // HF: the displayed whole-Goal remainder is the LIVE Root-ledger value at view time; the sealed lane
  // ceiling may never promise more than it.
  if (!Number.isSafeInteger(remainingGoalRequests) || remainingGoalRequests < 1 || !Number.isSafeInteger(maximumRequests) ||
      maximumRequests < 1 || maximumRequests > remainingGoalRequests) fail("PAID_VIEW_CEILING_EXCEEDS_REMAINING");
  if (fresh.definitionHash !== context.definitionHash || fresh.execution.imageId !== context.execution.imageId) fail("PAID_VIEW_DEFINITION_DRIFT");
  let profileHash: string;
  // HB: pinned-extension lane profile (phase-A lane-aware) or stock profile V3 (unchanged).
  try { profileHash = isGoalPaidExtensionLaneProfile(profile) ? goalPaidExtensionLaneProfileHash(profile) : goalNativeSdkProfileV3Hash(profile); }
  catch { return fail("PAID_VIEW_PROFILE_UNQUALIFIED"); }
  if (profileHash !== snapshot.profileHash || sealed.commitment.profileHash !== profileHash) fail("PAID_VIEW_PROFILE_DRIFT");
  const imageId = context.execution.imageId;
  if (typeof imageId !== "string" || !/^sha256:[a-f0-9]{64}$/.test(imageId)) fail("PAID_VIEW_IMAGE_UNQUALIFIED");
  const bundleHash = sealed.commitment.manifestSha256;
  if (typeof bundleHash !== "string" || !/^[a-f0-9]{64}$/.test(bundleHash) || sealed.expectedManifestSha256 !== bundleHash) fail("PAID_VIEW_BUNDLE_DRIFT");
  if (sealed.commitment.codeToolsPlan || (context.execution.requestPlan && "kind" in context.execution.requestPlan)) {
    const committed = sealed.commitment.codeToolsPlan;
    if (!committed || committed.definitionHash !== context.definitionHash || committed.imageId !== imageId) fail("PAID_CODE_TOOLS_VIEW_DRIFT");
    const plan = codeToolsPlanFromRelease(capture, { operationId: sealed.commitment.operationId, snapshotHash: snapshot.snapshotHash, planHash: committed.hash });
    const spec = qualifyCodeToolsDefinition(context.execution, plan, context.requestCap);
    if (goalJson(spec) !== goalJson(committed.spec) || plan.totals.maxModelTurns > maximumRequests) fail("PAID_CODE_TOOLS_VIEW_DRIFT");
    // Only the ONE qualified pinned-extension binding (exact qualification identity) under a lane profile.
    if (!isCodeToolsLiveSpec(spec) || !isGoalPaidExtensionLaneProfile(profile)) return fail("PAID_CODE_TOOLS_NO_QUALIFIED_INSTALLED_BINDING");
    assertCodeToolsLaneProfileQualified(profile, plan);
    const price = codeToolsPrice(plan, plan.structure, spec);
    return Object.freeze({ imageId, bundleHash, profiles: [], caps: { trials: 1, requests: plan.totals.maxModelTurns, tokens: 0,
      tools: plan.totals.toolSlots, concurrency: 1, remainingGoalRequests, outputBytes: context.execution.limits.outputBytes },
      cost: { kind: "estimated-risk" as const, estimatedMaximumMicros: price.trialWorstMicros, qualification: PAID_COST_QUALIFICATION,
        basis: `estimate: ${plan.totals.maxModelTurns} model turns x (${plan.limits.maxContextTokens} input tokens x ${price.inputNanoUsd} + ` +
          `${plan.limits.maxOutputTokens} output tokens x ${price.outputNanoUsd}) nano-USD` } });
  }
  const committed = sealed.commitment.requestPlan;
  if (!committed || sealed.requestPlan === undefined || sealedPlanDigest(sealed.requestPlan) !== committed.hash) fail("PAID_VIEW_PLAN_DRIFT");
  const plan = sealed.requestPlan as ScienceRequestPlan;
  if (plan.ok !== true || plan.planSha256 !== committed.planSha256 || !Array.isArray(plan.frames) || plan.frames.length < 1 ||
      plan.frames.length !== committed.requests) fail("PAID_VIEW_PLAN_DRIFT");
  const maxPromptBytes = plan.limits?.maxPromptBytes;
  if (!Number.isSafeInteger(maxPromptBytes) || maxPromptBytes < 1) fail("PAID_VIEW_PLAN_LIMITS");
  const bindings = (profile as { bindings?: readonly PaidBindingView[] }).bindings ?? [];
  const campaign = nativePlan.declaration.campaign as unknown as { profiles: readonly { id: string; provider: string; model: string; effort: string }[];
    cells: readonly { repeats: number; requestsPerTrial: number; tokensPerTrial: number; toolsPerTrial: number }[]; protocol: { concurrency: number } };
  const bindingFor = (p: { provider: string; model: string; effort: string }) => {
    const found = bindings.filter(b => b.model?.provider === p.provider && b.model?.id === p.model && (b.options?.reasoning ?? "off") === p.effort);
    if (found.length !== 1) fail("PAID_VIEW_BINDING_UNQUALIFIED");
    return found[0]!;
  };
  if (plan.frames.some(f => !campaign.profiles.some(p => p.provider === f.provider && p.model === f.model && p.effort === f.effort)))
    fail("PAID_VIEW_PLAN_PROFILE_MISMATCH");
  const profiles = campaign.profiles.map(p => {
    const binding = bindingFor(p), model = binding.model;
    if (typeof model.baseUrl !== "string" || typeof model.api !== "string") fail("PAID_VIEW_ENDPOINT_UNQUALIFIED");
    let endpoint: string;
    try { endpoint = new URL(model.baseUrl as string).href; } catch { return fail("PAID_VIEW_ENDPOINT_UNQUALIFIED"); }
    if (!endpoint.startsWith("https://") || (endpoint !== model.baseUrl && endpoint !== `${model.baseUrl}/`)) fail("PAID_VIEW_ENDPOINT_UNQUALIFIED");
    const mapped = p.effort === "off" ? "off" : model.thinkingLevelMap?.[p.effort];
    if (mapped === null) fail("PAID_VIEW_EFFORT_UNQUALIFIED");
    const wireEffort = mapped ?? p.effort;
    const frames = plan.frames.filter(f => f.provider === p.provider && f.model === p.model && f.effort === p.effort);
    const requestShapeHash = goalWorkflowHash({ schema: "goal-paid-request-shape-v1", planSha256: plan.planSha256, api: model.api,
      provider: p.provider, model: p.model, endpoint, options: binding.options, maxPromptBytes,
      frames: frames.map(f => ({ index: f.index, role: f.role, roleRequest: f.roleRequest, kind: f.prompt.kind,
        sha256: f.prompt.sha256 ?? null, bytes: f.prompt.bytes ?? null, framingId: f.prompt.framingId,
        placeholders: f.prompt.placeholders ?? [] })) });
    return { id: p.id, provider: p.provider, model: p.model, effort: p.effort, wireEffort, endpoint, requestShapeHash };
  });
  let trials = 0, requests = 0, tokens = 0, tools = 0;
  for (const cell of campaign.cells) { trials += cell.repeats; requests += cell.repeats * cell.requestsPerTrial;
    tokens += cell.repeats * cell.tokensPerTrial; tools += cell.repeats * cell.toolsPerTrial; }
  const caps = { trials, requests, tokens, tools, concurrency: campaign.protocol.concurrency,
    remainingGoalRequests, outputBytes: context.execution.limits.outputBytes };
  if (plan.frames.length > requests || plan.frames.length > maximumRequests) fail("PAID_VIEW_PLAN_EXCEEDS_CAPS");
  // IH: true per-request upper bound (goal-cost-bound.ts): prompt bytes + provider framing allowance at the
  // highest input/cache-write price, maxTokens (thinking included) at the highest output tier; unknown -> refused.
  let micros = 0, maxTokensTotal = 0;
  for (const frame of plan.frames) {
    const binding = bindingFor(frame), maxTokens = binding.options.maxTokens;
    if (typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens) || maxTokens < 1) fail("PAID_VIEW_COST_UNQUALIFIED");
    const bound = goalRequestCostBoundMicros(binding.model.cost, maxPromptBytes, maxTokens);
    if (bound === undefined) fail("PAID_VIEW_COST_UNQUALIFIED");
    micros += bound;
    maxTokensTotal += maxTokens;
  }
  const estimatedMaximumMicros = Math.ceil(micros);
  if (!Number.isSafeInteger(estimatedMaximumMicros) || estimatedMaximumMicros < 1) fail("PAID_VIEW_COST_UNQUALIFIED");
  const cost = { kind: "estimated-risk" as const, estimatedMaximumMicros, qualification: PAID_COST_QUALIFICATION,
    basis: `estimate: upper bound over ${plan.frames.length} sealed frames; input (${maxPromptBytes} prompt bytes as tokens + ${GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE} framing tokens)/frame ` +
      `x max(input x2, cacheWrite, cacheRead) $/MTok over tiers; output ${maxTokensTotal} maxTokens total (thinking included) x max output $/MTok` };
  return Object.freeze({ imageId, bundleHash, profiles, caps, cost });
}
/** FW: secret-free paid evidence control for the oracle/criteria. */
function paidSourceControl(entry: PaidGeneration): unknown {
  const result = (entry.summary as unknown as { result?: { output?: unknown; kind?: unknown; schema?: unknown } } | undefined)?.result;
  // HI: controller.result() returns the settled driver OUTPUT itself (goal-paid-summary-v1), not {kind, output}.
  const direct = result?.schema === "goal-paid-summary-v1" || result?.schema === "goal-paid-code-tools-summary-v1";
  return Object.freeze({ schema: "goal-paid-sources-v1", operationId: entry.operationId,
    phase: entry.status?.phase ?? null, outcome: direct ? "known" : result?.kind ?? null, summary: direct ? result : result?.output ?? null,
    ...(entry.lanePublication ? { extensionLane: entry.lanePublication } : {}) });
}
/** Legacy/stock Root request ceiling (owner decision EF). The explicitly sealed code-tools budget
 * selects its own bounded ceiling. Reservations are not refunded and lost ACKs stay UNKNOWN. */
const PAID_ROOT_REQUEST_LEDGER = 80;
/** HF: paid ceiling from the AUTHORITATIVE whole-Goal Root ledger (engine.budget: the same records the
 * http-send and stream-call ceiling counters reserve into, so requests already consumed by orchestration
 * roles are subtracted). Never the static seal-time cap. Exhausted/inconsistent accounting refuses. */
function paidLiveRequestCeiling(limits: Readonly<{ requestCap: number | undefined; campaignRequests: number; rootLedgerCeiling?: number }>,
  budget: Readonly<{ cap: number; used: number; remaining: number }>): Readonly<{ used: number; remaining: number; maximumRequests: number }> {
  const { requestCap, campaignRequests, rootLedgerCeiling = PAID_ROOT_REQUEST_LEDGER } = limits;
  if (!budget || !Number.isSafeInteger(requestCap) || budget.cap !== requestCap || !Number.isSafeInteger(budget.used) || budget.used < 0 ||
      budget.used > budget.cap || budget.remaining !== budget.cap - budget.used || !Number.isSafeInteger(campaignRequests))
    fail("PAID_GOAL_REQUEST_ACCOUNTING_UNKNOWN");
  const maximumRequests = Math.min(requestCap!, campaignRequests, rootLedgerCeiling, budget.remaining);
  if (maximumRequests < 1) fail("PAID_GOAL_REQUESTS_EXHAUSTED");
  return Object.freeze({ used: budget.used, remaining: budget.remaining, maximumRequests });
}
/** HF: the consent run binds the ledger count observed at staging. Any request consumed after staging
 * refuses before any paid reservation; it is never silently absorbed. */
function paidRequestsUnchangedSinceView(bound: Readonly<{ used: number }> | undefined, used: number | null): void {
  if (!bound || !Number.isSafeInteger(bound.used) || used !== bound.used) fail("PAID_GOAL_REQUESTS_CONSUMED_AFTER_VIEW");
}
const PAID_PROFILE_ID = "paid-native-v3";
/** EJ: PRIVATE paid runner frame loop (not exported, no hook). Takes ONE compiled
 * science request plan (only the labelled smoke plan in this slice) and, frame
 * by frame in plan order, calls the ORIGINAL V3 driver execute, whose kernel
 * fixes reserve -> auth -> preparePhysical/assertPhysical -> wire -> ACK ->
 * settle (no refund, no retry). Whole plan is refused BEFORE any frame when
 * the compiler refused (incl. budget UNKNOWN/exceeded), totals exceed the
 * subordinate cap, a prompt is not byte-exact, or a frame kind is unsupported.
 * The first non-known frame (throw, UNKNOWN, not-dispatched) stops the loop;
 * pause/stop/retire (mayStart throws) stops before the next frame. */
/** EK: plan source for the paid driver = ONLY the private sealed capture record.
 * The plan was compiled at sealing from the consented definition over captured
 * bytes; its digest is in the capture commitment (hence snapshotHash) and in the
 * paid release record. Absent plan, digest drift, a foreign/other-capture plan or
 * a snapshot/release mismatch is a whole-plan refusal (no frame, no reservation). */
function paidRequestPlan(capture: CapturedExecutionInputs,
  release: Readonly<{ operationId?: string; snapshotHash: string; planHash: string | null }>): ScienceRequestPlan | ScienceCodeToolsPlan | ScienceRefusal {
  const refuse = (code: string, detail: string) => Object.freeze({ ok: false as const, code, detail });
  let sealed: ReturnType<typeof goalExecutionDockerInputs>, snapshotHash: string;
  try { sealed = goalExecutionDockerInputs(capture); snapshotHash = goalExecutionCapturedSnapshot(capture).snapshotHash; }
  catch { return refuse("plan-source-unbound", "no original sealed capture"); }
  if (sealed.commitment.codeToolsPlan) {
    try { return codeToolsPlanFromRelease(capture, { ...release, operationId: release.operationId ?? "" }); }
    catch { return refuse("code-tools-release-mismatch", "v2 plan is not bound to this release"); }
  }
  const committed = sealed.commitment.requestPlan;
  if (!committed || sealed.requestPlan === undefined) return refuse("plan-source-unbound", "no request plan sealed in the consented capture");
  if (snapshotHash !== release.snapshotHash) return refuse("plan-snapshot-mismatch", "capture is not the released snapshot");
  if (release.planHash === null || release.planHash !== committed.hash) return refuse("plan-release-mismatch", "paid release does not commit to this sealed plan");
  if (sealedPlanDigest(sealed.requestPlan) !== committed.hash) return refuse("plan-sealed-digest-mismatch", "sealed plan bytes drifted");
  const plan = sealed.requestPlan as ScienceRequestPlan | ScienceRefusal;
  if (plan.ok !== true) return plan;
  if (plan.planSha256 !== committed.planSha256 || plan.label !== committed.label || plan.frames.length !== committed.requests)
    return refuse("plan-sealed-commitment-mismatch", "sealed plan differs from its commitment");
  return plan;
}
function sealedPlanDigest(value: unknown): string {
  const stable = (v: unknown): string => Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object"
    ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);
  return createHash("sha256").update(stable(value), "utf8").digest("hex");
}
/** EM-F1: the plan's declared provider/model/effort must be EXACTLY the single
 * actual SDK binding (absent reasoning = "off"), and the binding's maxTokens must
 * be explicit and within the consented per-request output cap. */
function paidPlanBinding(plan: ScienceRequestPlan | ScienceRefusal,
  bindings: readonly { id: string; model?: { provider?: unknown; id?: unknown }; options?: { reasoning?: unknown; maxTokens?: unknown } }[] | undefined,
  maxOutputTokens: number): string {
  if (!plan || plan.ok !== true) fail(`PAID_PLAN_REFUSED:${(plan as ScienceRefusal | undefined)?.code ?? "absent"}`);
  if (!bindings || bindings.length !== 1) fail("PAID_SINGLE_BINDING_REQUIRED");
  const binding = bindings[0]!, effort = binding.options?.reasoning ?? "off", maxTokens = binding.options?.maxTokens;
  if (typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > maxOutputTokens) fail("PAID_BINDING_MAX_TOKENS");
  for (const frame of plan.frames)
    if (frame.provider !== binding.model?.provider || frame.model !== binding.model?.id || frame.effort !== effort) fail("PAID_PLAN_BINDING_MISMATCH");
  return binding.id;
}
/** EM-F2: the sealed plan carries no volatile used count; immediately before
 * frame 0 the CURRENT settled count must still leave the whole plan + headroom
 * inside the sealed limit (and the current limit). */
function paidPlanBudgetCurrent(plan: ScienceRequestPlan | ScienceCodeToolsPlan, used: number, limit: number): void {
  if (plan.schema === "science-request-plan-v2") return codeToolsPlanBudgetCurrent(plan, used, limit);
  if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(limit)) fail("PAID_PLAN_BUDGET_UNKNOWN");
  const check = plan.budgetCheck;
  if (limit !== check.limit || used + check.planned + check.headroom > Math.min(limit, check.limit)) fail("PAID_PLAN_BUDGET_EXCEEDED");
}
type PaidFrameRecord = Readonly<{ index: number; role: string; requestId: string; disposition: string; receipt: unknown;
  /** EN-F5: exact bytes actually sent (after the single-pass handoff fill). */ finalSha256: string; finalBytes: number;
  /** HI: secret-free per-frame outcome (sizes/hashes/counters only, never text). */ outcome: PaidFrameOutcome }>;
type PaidFrameOutcome = Readonly<{ kind: string; stopReason: string | null; usage: Readonly<{ input: number | null; output: number | null;
  cacheRead: number | null; cacheWrite: number | null }>; textBytes: number | null; textSha256: string | null }>;
/** HI: exact loop stop code (null = all frames ran) + bounded cause (internal error code, never content). */
type PaidFrameStop = Readonly<{ code: string | null; frame: number | null; cause: string | null }>;
type PaidFrameAnswer = Readonly<{ frame: number; role: string; trialId: string; requestId: string; stopReason: string | null; text: string }>;
type PaidFrameProgress = { planned: number; attempted: number; known: number; unknown: number; stopped: string | null;
  /** IS (scientific shards only): trials sealed as pre-registered format failures / their frames never sent. */
  formatFailures?: number; skipped?: number; providerRefusals?: number };
/** IS: pre-registered sealed format outcome of one scientific trial (closed cause vocabulary, never text). */
type PaidFormatOutcome = Readonly<{ trialId: string; frame: number; cause: "length" | "known-no-text" | "provider-refusal"; skippedFrames: readonly number[] }>;
async function runWorkflowGoalPaidFrames(input: Readonly<{
  plan: ScienceRequestPlan | ScienceRefusal; maximumRequests: number; bindingId: string; deadline: number;
  execute(request: Readonly<{ id: string; bindingId: string; context: GoalSdkContext; deadline: number }>): Promise<Readonly<{ result: Readonly<{ disposition: string; sdk: unknown }>; receipt: unknown }>>;
  mayStart(): void; progress(value: Readonly<PaidFrameProgress>): void;
}>): Promise<Readonly<{ kind: "known" | "partial" | "stopped" | "unknown"; label: string; includedInResultTable: boolean; planSha256: string;
  progress: Readonly<PaidFrameProgress>; records: readonly PaidFrameRecord[]; stop: PaidFrameStop; formatOutcomes?: readonly PaidFormatOutcome[];
  /** A9: raw text of every known frame when the plan seals answerTextRetention (kept in memory for the engine's answer store;
   * never in the summary). Empty and absent retention otherwise. */
  answers: readonly PaidFrameAnswer[]; answerTextRetention?: "goal-paid-text-v1" }>> {
  const plan = input.plan;
  if (!plan || plan.ok !== true) fail(`PAID_PLAN_REFUSED:${(plan as ScienceRefusal | undefined)?.code ?? "absent"}`);
  const smoke = plan.label === "smoke-non-scientific";
  if (smoke !== (plan.scientific === false) || smoke !== (plan.includedInResultTable === false) ||
      (!smoke && plan.label !== "scientific")) fail("PAID_PLAN_LABEL");
  // IO: a scientific plan runs only as a sealed shard of a whole table (one global repetition; the
  // result is never a table row by itself: aggregation over the complete table decides any claim).
  const shard = (plan as { shard?: { tableId?: unknown; tableSha256?: unknown; index?: unknown; count?: unknown; repetition?: unknown } }).shard;
  const shardCount = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
  const shardOk = !!shard && typeof shard.tableId === "string" && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(shard.tableId) &&
    typeof shard.tableSha256 === "string" && /^[a-f0-9]{64}$/.test(shard.tableSha256) && shardCount(shard.index) &&
    shardCount(shard.count) && (shard.index as number) <= (shard.count as number) && shardCount(shard.repetition) &&
    plan.frames.every(f => f.repetition === shard.repetition && f.trialId.endsWith(`#r${shard.repetition as number}`));
  if (!smoke && !shardOk) fail("PAID_PLAN_SCIENTIFIC_SHARD_REQUIRED");
  const frames = plan.frames;
  if (frames.length !== plan.totals.requests || frames.length < 1 || frames.length > input.maximumRequests) fail("PAID_PLAN_EXCEEDS_CAP");
  frames.forEach((frame, index) => {
    if (frame.index !== index) fail("PAID_PLAN_ORDER");
    const p = frame.prompt;
    if (p.kind === "continuation") fail("PAID_PLAN_CONTINUATION_UNSUPPORTED");
    if (typeof p.text !== "string" || p.sha256 !== createHash("sha256").update(p.text, "utf8").digest("hex") ||
        p.bytes !== Buffer.byteLength(p.text, "utf8")) fail("PAID_PLAN_PROMPT_NOT_EXACT");
    if (p.kind === "handoff-template" && (p.placeholders ?? []).some(h => !frames.slice(0, index).some(f => f.trialId === frame.trialId && `{{HANDOFF:${f.role}}}` === h)))
      fail("PAID_PLAN_HANDOFF_ORDER");
  });
  const limits = (plan as { limits?: { maxPromptBytes?: unknown; maxHandoffBytesPerEdge?: unknown } }).limits;
  if (!limits || !Number.isSafeInteger(limits.maxPromptBytes) || (limits.maxPromptBytes as number) < 1 ||
      (limits.maxHandoffBytesPerEdge !== undefined && (!Number.isSafeInteger(limits.maxHandoffBytesPerEdge) || (limits.maxHandoffBytesPerEdge as number) < 0)))
    fail("PAID_PLAN_LIMITS_REQUIRED");
  const { maxPromptBytes } = limits as { maxPromptBytes: number }, maxHandoff = limits.maxHandoffBytesPerEdge as number | undefined;
  const progress: PaidFrameProgress = { planned: frames.length, attempted: 0, known: 0, unknown: 0, stopped: null,
    ...(smoke ? {} : { formatFailures: 0, skipped: 0 }) };
  const records: PaidFrameRecord[] = [], outputs = new Map<string, string>(), answers: PaidFrameAnswer[] = [];
  // IS: scientific shards seal a known frame that stopped at maxTokens ("length") or returned no text as a FORMAT
  // failure of THAT trial (pre-registered, table-level disposition 'format-failure'): its remaining frames are never
  // sent (no truncated handoff), the loop continues with the next trial. Only UNKNOWN/infrastructure stops a shard.
  const formatOutcomes = new Map<string, { trialId: string; frame: number; cause: "length" | "known-no-text" | "provider-refusal"; skippedFrames: number[] }>();
  // JX: a plan that seals the provider-refusal rule records a known frame with stopReason "refusal" as the trial outcome
  // 'provider-refusal' (costed from its usage, remaining frames of that trial unsent, the shard goes on). Without the
  // sealed rule (older plans) a refusal stays UNKNOWN exactly as before (cause WIRE_PROVIDER_REFUSAL).
  const refusalRule = (plan as { refusalOutcomeRule?: unknown }).refusalOutcomeRule === "trial-provider-refusal-v1";
  // A9: raw answer text is kept only when a scientific plan seals the retention opt-in (older/smoke plans: no text on disk).
  const retainAnswers = !smoke && (plan as { answerTextRetention?: unknown }).answerTextRetention === "goal-paid-text-v1";
  const publish = () => input.progress(Object.freeze({ ...progress }));
  publish();
  const textOf = (sdk: unknown): string | undefined => {
    const content = (sdk as { message?: { content?: unknown } } | null)?.message?.content;
    if (!Array.isArray(content)) return undefined;
    const parts = content.filter(c => c && typeof c === "object" && (c as { type?: unknown }).type === "text" && typeof (c as { text?: unknown }).text === "string");
    // A9 review T2/COMPAT-01: under the sealed answer retention an empty joined text is no text (a sealed format outcome), never an
    // empty answer or handoff. Plans without that seal keep their earlier meaning (an empty string is an output).
    if (!parts.length) return undefined;
    const joined = parts.map(c => (c as { text: string }).text).join("");
    return joined.length || !retainAnswers ? joined : undefined;
  };
  // HI: secret-free per-frame outcome (inner so the frame loop stays self-contained).
  const paidCounter = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
  const paidFrameOutcome = (kind: string, sdk: unknown, text: string | undefined): PaidFrameOutcome => {
    const message = (sdk as { message?: { stopReason?: unknown; usage?: Record<string, unknown> } } | null)?.message;
    const usage = message?.usage && typeof message.usage === "object" ? message.usage : {};
    return Object.freeze({ kind, stopReason: typeof message?.stopReason === "string" ? message.stopReason.slice(0, 40) : null,
      usage: Object.freeze({ input: paidCounter(usage.input), output: paidCounter(usage.output), cacheRead: paidCounter(usage.cacheRead), cacheWrite: paidCounter(usage.cacheWrite) }),
      textBytes: text === undefined ? null : Buffer.byteLength(text, "utf8"),
      textSha256: text === undefined ? null : createHash("sha256").update(text, "utf8").digest("hex") });
  };
  // HM-M2: bounded closed-vocabulary cause (GOAL_* code token or wire UNKNOWN reason), never free text.
  // Local (not exported): the factory export surface stays closed (no issuer/hook/test seam).
  const goalPaidFrameCause = (value: unknown): string => {
    const reason = value && typeof value === "object" && !(value instanceof Error) ? (value as { reason?: unknown }).reason : undefined;
    if (typeof reason === "string" && /^[A-Z][A-Z_]{1,63}$/.test(reason)) return `WIRE_${reason}`;
    const text = value instanceof Error ? value.message : typeof value === "string" ? value : "";
    return /\bGOAL_[A-Z0-9_]{2,80}\b/.exec(text)?.[0] ?? "UNCLASSIFIED";
  };
  let stopFrame: number | null = null, stopCause: string | null = null;
  for (const frame of frames) {
    stopFrame = frame.index;
    const sealed = smoke ? undefined : formatOutcomes.get(frame.trialId);
    if (sealed) { sealed.skippedFrames.push(frame.index); progress.skipped!++; publish(); continue; }
    try { input.mayStart(); } catch (error) {
      stopCause = String((error as Error)?.message ?? error).replace(/[^\x20-\x7e]/g, "?").slice(0, 160);
      progress.stopped = "pause-stop-retire"; publish(); break; }
    // EN-F5: one pass over the template; prior outputs are inserted verbatim and
    // never re-substituted. Per-edge and whole-prompt byte limits sealed in the
    // plan are enforced on the filled text BEFORE the attempt (no truncation).
    const holders = frame.prompt.placeholders ?? [], template = frame.prompt.text!;
    for (const holder of holders) {
      const prior = outputs.get(`${frame.trialId}\u0000${holder.slice(10, -2)}`);
      if (prior === undefined) { progress.stopped = "handoff-unavailable"; break; }
      if (maxHandoff !== undefined && Buffer.byteLength(prior, "utf8") > maxHandoff) { progress.stopped = "handoff-too-large"; break; }
    }
    if (progress.stopped) { publish(); break; }
    let text = "";
    for (let at = 0; at < template.length;) {
      const hit = holders.map(h => [h, template.indexOf(h, at)] as const).filter(([, i]) => i >= 0).sort((x, y) => x[1] - y[1])[0];
      if (!hit) { text += template.slice(at); break; }
      text += template.slice(at, hit[1]) + outputs.get(`${frame.trialId}\u0000${hit[0].slice(10, -2)}`)!; at = hit[1] + hit[0].length;
    }
    const finalBytes = Buffer.byteLength(text, "utf8"), finalSha256 = createHash("sha256").update(text, "utf8").digest("hex");
    if (finalBytes > maxPromptBytes) { progress.stopped = "prompt-too-large"; publish(); break; }
    const requestId = `${plan.planSha256.slice(0, 16)}-f${frame.index}`;
    progress.attempted++; publish();
    let disposition = "unknown", receipt: unknown = null, sdk: unknown = null, cause: string | null = null;
    try {
      const out = await input.execute(Object.freeze({ id: requestId, bindingId: input.bindingId,
        context: { messages: [{ role: "user", content: text, timestamp: 0 }] } as GoalSdkContext, deadline: input.deadline }));
      disposition = out.result.disposition; receipt = out.receipt; sdk = out.result.sdk;
    } catch (error) { disposition = "unknown"; cause = goalPaidFrameCause(error); } // UNKNOWN, no refund, no retry; HM-M2: cause kept.
    if (disposition !== "known" && cause === null) cause = goalPaidFrameCause(receipt);
    const refused = disposition === "known" && (sdk as { message?: { stopReason?: unknown } } | null)?.message?.stopReason === "refusal";
    if (refused && (smoke || !refusalRule)) { disposition = "unknown"; cause = "WIRE_PROVIDER_REFUSAL"; }
    const output = disposition === "known" && !refused ? textOf(sdk) : undefined;
    records.push(Object.freeze({ index: frame.index, role: frame.role, requestId, disposition, receipt, finalSha256, finalBytes,
      outcome: paidFrameOutcome(frame.prompt.kind, sdk, output) }));
    // A9: every known text (including a length-truncated one) is kept for the sealed post-hoc scorer.
    if (retainAnswers && output !== undefined) answers.push(Object.freeze({ frame: frame.index, role: frame.role, trialId: frame.trialId, requestId,
      stopReason: records.at(-1)!.outcome.stopReason, text: output }));
    // EN-F4: a known (settled) response is counted known like the ledger, even
    // without usable text; only non-known dispositions are UNKNOWN.
    if (disposition !== "known") { progress.unknown++; progress.stopped = `frame-${frame.index}-${disposition}`; stopCause = cause; publish(); break; }
    progress.known++;
    if (!smoke && (output === undefined || records.at(-1)!.outcome.stopReason === "length")) {
      formatOutcomes.set(frame.trialId, { trialId: frame.trialId, frame: frame.index,
        cause: refused ? "provider-refusal" : output === undefined ? "known-no-text" : "length", skippedFrames: [] });
      if (refused) progress.providerRefusals = (progress.providerRefusals ?? 0) + 1; else progress.formatFailures!++;
      publish(); continue;
    }
    if (output === undefined) { progress.stopped = `frame-${frame.index}-known-no-text`; publish(); break; }
    outputs.set(`${frame.trialId}\u0000${frame.role}`, output); publish(); // IO: trial-scoped handoffs
  }
  // EN-F4: zero attempts (pause/stop/limit before any wire) is "stopped", not UNKNOWN.
  const kind = progress.unknown > 0 ? "unknown" as const : progress.attempted === 0 ? "stopped" as const
    : progress.known + (progress.skipped ?? 0) === frames.length ? "known" as const : "partial" as const;
  const stop: PaidFrameStop = Object.freeze({ code: progress.stopped, frame: progress.stopped === null ? null : stopFrame, cause: stopCause });
  return Object.freeze({ kind, label: plan.label,
    includedInResultTable: false, planSha256: plan.planSha256, progress: Object.freeze({ ...progress }), records: Object.freeze(records), stop,
    answers: Object.freeze(answers), ...(retainAnswers ? { answerTextRetention: "goal-paid-text-v1" as const } : {}),
    ...(smoke ? {} : { formatOutcomes: Object.freeze([...formatOutcomes.values()].map(o => Object.freeze({ ...o, skippedFrames: Object.freeze([...o.skippedFrames]) }))) }) });
}
/** HA: paid lane dispatch by the SEALED binding provenance. Re-captures the binding from the
 * ORIGINAL host binding (stock provenance first, GX pinned-extension fallback; no credential/stream),
 * and returns undefined for stock (stock path unchanged). For 'pinned-extension' the description
 * must equal the sealed profile binding (authSourceHash), the observation is DESCRIBE-ONLY, the lane
 * view is recomputed from that sealed binding and the lane opens with exactly that view hash. */
type PaidSealedBinding = { id: string; authSourceHash?: unknown; observationHash?: unknown; model?: { provider?: unknown; id?: unknown };
  options?: { reasoning?: unknown; maxTokens?: unknown; temperature?: unknown } };
/** HB: ONE resolver for phase A and phase B: original host binding -> undefined (stock) or the
 * pinned-extension lane binding (describe-only observation; no credential/stream/network). */
function paidExtensionLaneBinding(lifetime: PreparedWorkflowGoalHostLifetime, input: GoalSdkHostModelInput) {
  let handle: ReturnType<typeof captureWorkflowGoalSdkModel>;
  try { handle = captureWorkflowGoalSdkModel(lifetime, input); } catch { return undefined; } // stock path decides/refuses unchanged
  const description = describeWorkflowGoalSdkModel(handle);
  if (goalPaidLaneBindingKind(description.authSource) !== "pinned-extension") return undefined;
  const wire = workflowGoalSdkExtensionWireInputs(handle);
  const observation = observeGoalExtensionProvider({ registry: wire.registry, raw: wire.raw, selection: input });
  if (goalJson(observation.provenance) !== goalJson(description.authSource)) fail("PAID_EXTENSION_BINDING_DRIFT");
  const binding: GoalPaidLaneBinding = Object.freeze({ id: input.id, kind: "pinned-extension" as const, observation, wire });
  return Object.freeze({ description, observation, binding });
}
const paidSealedInput = (binding: PaidSealedBinding) => ({ id: binding.id, provider: binding.model?.provider, model: binding.model?.id,
  effort: binding.options?.reasoning ?? "off", maxTokens: binding.options?.maxTokens,
  ...(binding.options?.temperature !== undefined ? { temperature: binding.options.temperature } : {}) }) as GoalSdkHostModelInput;
/** HB phase A: lane-aware profile. Stock-only plans -> undefined (profile V3 path unchanged).
 * Any pinned-extension binding -> lane profile (exactly one binding) whose hash commits the lane view. */
function paidExtensionPhaseA(lifetime: PreparedWorkflowGoalHostLifetime, inputs: readonly GoalSdkHostModelInput[],
  data: Readonly<{ baseProfileHash: string; scheduleHash: string; maximumRequests: number }>) {
  const resolved = inputs.map(input => paidExtensionLaneBinding(lifetime, input));
  if (resolved.every(r => r === undefined)) return undefined;
  if (resolved.length !== 1 || !resolved[0]) fail("PAID_EXTENSION_LANE_SINGLE_BINDING");
  const r = resolved[0]!;
  const view = goalPaidLaneApprovalView({ bindings: [r.binding], ceiling: data.maximumRequests });
  return goalPaidExtensionLaneProfile({ ...data, view, bindings: [{ id: r.binding.id, model: r.description.model as never,
    options: r.description.options as never, authSourceHash: r.description.authSourceHash, observation: r.observation }] });
}
/** Code-tools v2: the single native model input must resolve to the pinned-extension binding whose DESCRIBE-ONLY
 * provenance and model equal the parent qualification exactly, with the sealed effort and maxTokens. */
function paidCodeToolsLaneQualified(lifetime: PreparedWorkflowGoalHostLifetime, inputs: readonly GoalSdkHostModelInput[],
  decl: GoalExecutionCodeToolsRequestPlanDeclaration): void {
  if (!isCodeToolsLiveSpec(decl.host) || inputs.length !== 1) fail("PAID_CODE_TOOLS_NO_QUALIFIED_INSTALLED_BINDING");
  assertCodeToolsObservationQualified(paidExtensionLaneBinding(lifetime, inputs[0]!)?.observation, decl);
}
/** HA/HB phase B: stock profile V3 -> undefined (stock unchanged; a pinned-extension binding under a stock
 * profile was never consented -> refuse). Lane profile -> recompute the lane view from the CURRENT host
 * binding, require it to equal the sealed profile's lane view, open the lane with exactly that hash. */
function paidExtensionLaneFor(lifetime: PreparedWorkflowGoalHostLifetime, binding: PaidSealedBinding | undefined, ceiling: number, profile: unknown):
  Readonly<{ view: Readonly<{ text: string; viewHash: string }>; lane: ReturnType<typeof openGoalPaidLane> }> | undefined {
  if (!binding) fail("PAID_SINGLE_BINDING_REQUIRED");
  const lane = isGoalPaidExtensionLaneProfile(profile);
  const r = paidExtensionLaneBinding(lifetime, paidSealedInput(binding));
  if (!lane) { if (r) fail("PAID_EXTENSION_LANE_NOT_APPROVED"); return undefined; }
  if (!r) fail("PAID_EXTENSION_BINDING_DRIFT");
  if (r.description.authSourceHash !== binding.authSourceHash || r.observation.observationHash !== binding.observationHash ||
      ceiling !== profile.maximumRequests) fail("PAID_EXTENSION_BINDING_DRIFT");
  const view = goalPaidLaneApprovalView({ bindings: [r.binding], ceiling });
  if (view.viewHash !== profile.lane.viewHash || view.text !== profile.lane.text) fail("PAID_EXTENSION_LANE_VIEW_NOT_APPROVED");
  return Object.freeze({ view, lane: openGoalPaidLane({ bindings: [r.binding], ceiling, view, approval: Object.freeze({ viewHash: profile.lane.viewHash }) }) });
}
type PaidGeneration = { readonly generation: number; readonly fingerprint: string; readonly operationId: string;
  requestFingerprint?: string; sources?: OriginalSources; lanePublication?: GoalPaidLanePublication;
  /** HF: live Root-ledger observation sealed at staging (the paid ceiling is derived from it). */
  requestLedger?: Readonly<{ used: number; remaining: number; maximumRequests: number }>;
  status?: Awaited<ReturnType<WorkflowGoalExecutionController["execute"]>>; summary?: GoalExecutionData; settled: boolean };
/** PRIVATE paid composition (EF). Same WorkflowGoalNativeFactory shape the
 * runtime drives; paid frames run ONLY after the phase-B release gate below. Fixed
 * T09 ports -> ORIGINAL observation/profile-V3/driver-V3 (credential + auth via
 * the original SDK host binding), Root ledger (T09 reservation), T12 catalog,
 * T13 runner protocol from the sealed capture, T10 progress projection.
 * No export, option, port replacement or test hook; loopback stays refused by
 * the unchanged realm validators inside the original driver. */
function reserveWorkflowGoalPaidNativeFactory(lifetime: PreparedWorkflowGoalHostLifetime): WorkflowGoalNativeFactory {
  // FW phase A: ONE paid reservation per lifetime, admission checked against
  // the consented definition, NO fixed port/ledger/auth/wire. After the Goal
  // consent nothing is asked again: phase B (driver entry) only re-verifies that
  // the run is still inside the consented envelope, else it refuses.
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  if (paidPhaseA.has(lifetime)) fail("PAID_ORIGINAL_RESERVATION_UNAVAILABLE_NO_REOPEN");
  paidPhaseA.add(lifetime);
  const context = workflowGoalHostExecutionContext(lifetime);
  if ((context.execution as { mode?: unknown }).mode !== undefined || context.execution.paidApproval !== "required" ||
      !context.allowedEffects.includes("request-benchmark")) fail("PAID_ORIGINAL_ADMISSION_REQUIRED");
  if (context.requestCap === undefined) fail("PAID_ROOT_LEDGER_CEILING");
  const codeToolsDecl = context.execution.requestPlan && "kind" in context.execution.requestPlan
    ? context.execution.requestPlan as GoalExecutionCodeToolsRequestPlanDeclaration : undefined;
  const rootLedgerCeiling = codeToolsDecl?.limits?.toolBudget === 100 ? scienceCodeToolsRequestCeiling(codeToolsDecl.limits) : PAID_ROOT_REQUEST_LEDGER;
  const requestLimits = { requestCap: context.requestCap, campaignRequests: context.execution.limits.campaignRequests, rootLedgerCeiling };
  if (requestLimits.requestCap > rootLedgerCeiling ||
      requestLimits.campaignRequests > rootLedgerCeiling) fail("PAID_ROOT_LEDGER_CEILING");
  // Code-tools v2: only the ONE qualified live binding (parent qualification identity); fixture/other bindings stay refused.
  if (codeToolsDecl && !isCodeToolsLiveSpec(codeToolsDecl.host)) fail("PAID_CODE_TOOLS_NO_QUALIFIED_INSTALLED_BINDING");
  let release: PaidRelease | undefined, phaseBUsed = false, ports: WorkflowGoalPaidFixedPorts | undefined;
  const generations = new Map<number, PaidGeneration>();
  let closing: Promise<void> | undefined, retired = false;
  let controllerOpening: Promise<WorkflowGoalExecutionController> | undefined, rawControllerRetire: (() => Promise<void>) | undefined;
  let directoryOpening: Promise<GoalNativeSocketDirectory> | undefined;
  const opened: { close(): Promise<void> }[] = [];
  const live = () => {
    if (retired) fail("PAID_RETIRED_NO_REOPEN");
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    if (ports !== undefined && paidFixedPorts.get(lifetime) !== ports) fail("PAID_FIXED_PORTS_RETIRED");
  };
  function stopOwned(): Promise<void> {
    if (closing) return closing;
    retired = true; paidFixedPorts.delete(lifetime); // Ports refuse at once; no reopen.
    closing = Promise.resolve().then(async () => {
      let unresolved = false;
      for (const resource of opened.splice(0).reverse()) { try { await resource.close(); } catch { unresolved = true; } }
      if (rawControllerRetire) { try { await rawControllerRetire(); } catch { unresolved = true; } }
      const directory = await directoryOpening?.catch(() => { unresolved = true; return undefined; });
      if (directory) { try { await directory.close(); } catch { unresolved = true; } }
      if (unresolved) fail("PAID_OWNED_CLEANUP_UNRESOLVED");
    });
    void closing.catch(() => undefined); return closing;
  }
  const queue = createGoalHostWorkQueue({ lifetime, stopOwned });
  const paidController = async (entry: PaidGeneration, profileHash: string, profile: unknown, maximumRequests: number,
    candidateHash: string, inputPaths: readonly string[], nativePlan: ReturnType<typeof parseGoalCampaignNativePlanText>) => {
    live();
    if (controllerOpening) fail("PAID_SINGLE_OPERATION");
    directoryOpening = createGoalNativeSocketDirectory();
    const directory = await directoryOpening; live(); await directory.assertCurrent(); live();
    const paths = workflowGoalNativeRunPaths(lifetime, entry.operationId);
    controllerOpening = createWorkflowGoalExecutionController({ lifetime, ownerId: context.rootRunId,
      storeRoot: paths.controllerJournalRoot, socketPath: directory.socketPath,
      attemptKey: `paid-${goalHash({ rootRunId: context.rootRunId, profileHash })}`, maximumOperations: 1,
      profiles: [{ id: PAID_PROFILE_ID, kind: "paid", profileHash }],
      bindOwnedCleanup(cleanup) { if (rawControllerRetire) fail("CONTROLLER_OWNED_DRAIN_REPLACED"); rawControllerRetire = cleanup; },
      async captureInputs(input) {
        if (input.owner !== lifetime || input.epoch !== 0 || input.request.operationId !== entry.operationId ||
            input.request.expectedCandidateHash !== candidateHash || input.request.profileId !== PAID_PROFILE_ID) fail("PAID_CAPTURE_BINDING");
        live(); input.signal.throwIfAborted();
        const capture = await captureWorkflowGoalExecutionInputs(lifetime, { root: paths.captureRoot,
          operationId: entry.operationId, profileHash, expectedCandidateHash: candidateHash, inputPaths });
        live(); assertGoalExecutionCaptureBinding(capture, lifetime, 0, entry.operationId); return capture;
      },
      // ID: paid release = the Goal consent envelope still holds. Synchronous,
      // called by the session before "approved" and again right before launch;
      // both calls must bind the SAME operation/request/capture/plan. No UI.
      assertPaidAuthority({ request, profile: paidProfile, capture }) {
        live(); queue.assertMayStartRequest();
        if (request.operationId !== entry.operationId || request.profileId !== PAID_PROFILE_ID ||
            paidProfile.kind !== "paid" || paidProfile.profileHash !== profileHash) fail("PAID_RELEASE_BINDING");
        if (workflowGoalHostExecutionContext(lifetime).definitionHash !== context.definitionHash) fail("PAID_CONSENT_DEFINITION_DRIFT");
        // HF: nothing consumed from the whole-Goal Root ledger since staging.
        paidRequestsUnchangedSinceView(entry.requestLedger, workflowGoalHostRequestBudget(lifetime).ceilingSnapshot().used);
        assertGoalExecutionCaptureBinding(capture, lifetime, 0, entry.operationId);
        const snapshotHash = goalExecutionCapturedSnapshotHash(goalExecutionCapturedSnapshot(capture));
        const codeToolsPlan = goalExecutionDockerInputs(capture).commitment.codeToolsPlan;
        if (codeToolsDecl) workflowGoalHostCodeToolsCampaignAuthority(lifetime);
        const next: PaidRelease = Object.freeze({ operationId: request.operationId, requestFingerprint: request.requestFingerprint,
          snapshotHash,
          planHash: goalExecutionDockerInputs(capture).commitment.requestPlan?.hash ?? null,
          ...(codeToolsPlan ? { planHash: codeToolsPlan.hash } : {}) });
        if (phaseBUsed || (release !== undefined && goalJson(release) !== goalJson(next))) fail("PAID_RELEASE_REPLACED");
        release = next;
      },
      async driver({ request, capture, grant, signal }) {
        const entered = performance.now(); // EM-F3: job deadline anchored at driver entry, not after preparation.
        live(); signal.throwIfAborted();
        if (request.operationId !== entry.operationId) fail("PAID_OPERATION_BINDING");
        const operationId = request.operationId;
        // ID phase B, exactly once, BEFORE fixed ports/reservation/auth/wire. Each check
        // failing is a refusal (Core settles UNKNOWN; no retry), never a question:
        // R1 consented definition, R2 same released request/capture + live running
        // grant, R3 live Root ledger unchanged and ceiling equal, R4 sealed plan
        // inside the consented envelope (models/effort/maxTokens/endpoint/cost).
        if (phaseBUsed || ports) fail("PAID_SINGLE_OPERATION");
        phaseBUsed = true;
        const released = release;
        const snapshot = goalExecutionCapturedSnapshot(capture);
        if (!released) fail("PAID_RELEASE_REQUIRED");
        if (workflowGoalHostExecutionContext(lifetime).definitionHash !== context.definitionHash) fail("PAID_CONSENT_DEFINITION_DRIFT");
        if (released.operationId !== operationId || released.requestFingerprint !== request.requestFingerprint ||
            goalExecutionCapturedSnapshotHash(snapshot) !== released.snapshotHash) fail("PAID_RELEASE_REQUEST_MISMATCH");
        try { if (assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId, profileHash, snapshot.snapshotHash) !== "paid") throw new Error("kind"); }
        catch { fail("PAID_RELEASE_REQUIRED"); }
        const ledger = paidLiveRequestCeiling(requestLimits,
          await workflowGoalHostExecutionBudgetSnapshot(lifetime)); live();
        paidRequestsUnchangedSinceView(entry.requestLedger, ledger.used);
        if (ledger.maximumRequests !== maximumRequests) fail("PAID_GOAL_REQUESTS_CONSUMED_AFTER_VIEW");
        // Released v2 never enters the v1 ports/frame path, even if qualification fails.
        if (goalExecutionDockerInputs(capture).commitment.codeToolsPlan || (context.execution.requestPlan && "kind" in context.execution.requestPlan)) {
          const plan = paidRequestPlan(capture, released);
          if (!plan.ok || plan.schema !== "science-request-plan-v2") return fail("PAID_CODE_TOOLS_RELEASE_DRIFT");
          // Paid runs use only the default whole-body context guard (see goalCampaignContextEstimateRefusal).
          if (plan.limits.contextEstimate !== undefined) return fail("PAID_CODE_TOOLS_CONTEXT_ESTIMATE_REFUSED");
          paidPlanBudgetCurrent(plan, ledger.used, Math.min(context.requestCap!, context.execution.limits.campaignRequests));
          paidViewQualification(context, workflowGoalHostExecutionContext(lifetime), capture, nativePlan, profile, maximumRequests, ledger.remaining);
          if (!codeToolsDecl) return fail("PAID_CODE_TOOLS_RELEASE_DRIFT");
          const spec = qualifyCodeToolsDefinition(context.execution, plan, context.requestCap);
          assertCodeToolsLiveSpec(spec);
          const campaignAuthority = workflowGoalHostCodeToolsCampaignAuthority(lifetime);
          // Describe-only re-check: the CURRENT pinned provenance is still the qualified identity.
          paidCodeToolsLaneQualified(lifetime, nativePlan.modelInputs as readonly GoalSdkHostModelInput[], codeToolsDecl); live();
          const sealedBindings = (profile as { bindings?: readonly PaidSealedBinding[] }).bindings ?? [];
          if (sealedBindings.length !== 1) fail("PAID_SINGLE_BINDING_REQUIRED");
          const bindingId = sealedBindings[0]!.id;
          const extension = paidExtensionLaneFor(lifetime, sealedBindings[0], maximumRequests, profile); live();
          if (!extension) return fail("PAID_CODE_TOOLS_STOCK_BINDING_REFUSED");
          const custodyRoot = join(dirname(workflowGoalNativeRunPaths(lifetime, operationId).captureRoot), `goal-code-tools-${operationId}`);
          let summary: Awaited<ReturnType<typeof runWorkflowGoalCodeToolsLive>>;
          try {
            summary = await runWorkflowGoalCodeToolsLive({ plan, spec, capture, definition: context.execution, definitionHash: context.definitionHash,
              approvedInputs: campaignAuthority.inputs,
              operationId, runId: context.rootRunId, generation: entry.generation, custodyRoot, rootBudget: workflowGoalHostRequestBudget(lifetime),
              viewedUsed: ledger.used, deadline: entered + context.execution.limits.jobTimeoutMs - 1_000,
              signal: AbortSignal.any([signal, workflowGoalHostLifetimeSignal(lifetime)]),
              async mayStart() { live(); signal.throwIfAborted(); queue.assertMayStartRequest(); await assertGoalExecutionCaptureCurrent(capture); live(); },
              cleanupUnconfirmed: () => campaignAuthority.markCleanupUnconfirmed(),
              lane: request => extension.lane.frame({ id: request.id, bindingId, context: request.context, signal: request.signal, onPayload: body => { live(); return request.onPayload(body); } }) as never,
              docker: { dockerPath: realpathSync(CODE_TOOLS_LIVE_DOCKER), endpoint: `unix://${join(homedir(), ".docker/run/docker.sock")}` } });
          } catch (error) {
            // A refusal before the frame loop (custody, staging, Docker support, Root drift) sent nothing: a known,
            // zero-request stop, never UNKNOWN. Anything after a stream call is the runner's own sealed summary.
            entry.lanePublication = extension.lane.publish();
            if (entry.lanePublication.ledger.used !== 0) throw error;
            return { kind: "known", output: Object.freeze({ schema: "goal-paid-code-tools-summary-v1", status: "stopped",
              cause: /\bGOAL_[A-Z0-9_]{2,80}\b/.exec(String((error as Error)?.message ?? ""))?.[0] ?? "UNCLASSIFIED", planSha256: plan.planSha256,
              requests: 0, settled: 0, unknown: 0, toolSlots: 0, knownMicros: 0, heldMicros: 0, cleanupUnconfirmed: false, final: null }) as unknown as GoalExecutionData };
          }
          entry.lanePublication = extension.lane.publish();
          return summary.status === "unknown" ? { kind: "unknown" } : { kind: "known", output: summary as unknown as GoalExecutionData };
        }
        try { paidViewQualification(context, workflowGoalHostExecutionContext(lifetime), capture, nativePlan, profile, maximumRequests, ledger.remaining); }
        catch (error) { fail(`PAID_FRAME_OUTSIDE_CONSENT:${String((error as Error)?.message ?? error).replace(/^.*GOAL_NATIVE_FACTORY_/, "").slice(0, 80)}`); }
        signal.throwIfAborted();
        ports = produceWorkflowGoalPaidFixedPorts(lifetime);
        let framesProgress: Readonly<PaidFrameProgress> | undefined;
        try {
          // EG: the ORIGINAL V3 driver's transport kernel itself opens the SAME
          // Root ledger namespace (openWorkflowGoalNativeRequests) and the T12
          // catalog for this grant, and runs every request turn as
          // reserve -> auth -> preparePhysical/assertPhysical -> wire -> ACK ->
          // settle. Pre-opening ports.reservation/ports.evidence here consumed
          // the one-use grant namespace, so the driver could only refuse
          // ("namespace consumed") -> UNKNOWN. Do NOT open them separately.
          const runner = await loadGoalExecutionRunnerProtocol(capture, context.execution.runnerPath, context.execution.limits.inputBytes);
          live();
          // EM-F8/F1/F2: plan source, plan<->binding identity and current budget are
          // checked BEFORE the wire/observation/credential path is opened.
          const plan = paidRequestPlan(capture, released);
          if (plan.ok && plan.schema === "science-request-plan-v2") return fail("PAID_CODE_TOOLS_WRONG_DISPATCH");
          let bindingId: string;
          try {
            bindingId = paidPlanBinding(plan, (profile as { bindings?: Parameters<typeof paidPlanBinding>[1] }).bindings,
              context.execution.limits.outputTokensPerRequest);
            const budget = await workflowGoalHostExecutionBudgetSnapshot(lifetime); live();
            paidRequestsUnchangedSinceView(entry.requestLedger, budget.used); // HF: before any paid reservation.
            paidPlanBudgetCurrent(plan as ScienceRequestPlan, budget.used, Math.min(budget.cap, context.execution.limits.campaignRequests));
          } catch (error) {
            return { kind: "known", output: Object.freeze({ schema: "goal-paid-summary-v1", status: "paid-plan-refused", disposition: "refused",
              reason: String((error as Error)?.message ?? error).slice(0, 200), requests: 0,
              protocolHash: runner.protocolHash, maximumRequests, ledger: PAID_ROOT_REQUEST_LEDGER }) };
          }
          const paidExtensionLanePort = (id: string) => {
            const sealed = ((profile as { bindings?: readonly PaidSealedBinding[] }).bindings ?? []).find(b => b.id === id);
            const port = paidExtensionLaneFor(lifetime, sealed, maximumRequests, profile); live(); return port;
          };
          // HA: pinned-extension sealed binding -> extension paid lane (describe-only observation,
          // exact lane view, openGoalExtensionPaidWire per frame); stock keeps ports.wire unchanged.
          const extension = paidExtensionLanePort(bindingId);
          let execute: Parameters<typeof runWorkflowGoalPaidFrames>[0]["execute"];
          if (extension) {
            const laneExecute = goalPaidLaneFrameExecutor(extension.lane, bindingId);
            // HN-H3: before EVERY extension frame: live Root remaining re-check + Goal-wide Root ledger reservation.
            const reserveFrame = goalPaidLaneRootFrameGuard({ budget: workflowGoalHostRequestBudget(lifetime),
              campaign: context.execution.limits.campaignRequests, viewedUsed: entry.requestLedger?.used, maximumRequests, assertLive: live });
            execute = (async (request: Parameters<typeof laneExecute>[0]) => {
              reserveFrame(); // consumed BEFORE the call (UNKNOWN consumes; no retry)
              return laneExecute({ ...request, signal: AbortSignal.any([signal, workflowGoalHostLifetimeSignal(lifetime)]) });
            }) as never;
          }
          else {
          const transport = await ports.wire({ grant, capture, operationId, profile: profile as never,
            maximumRecordBytes: GOAL_SDK_DEFAULT_LIMITS.evidenceBytes, maximumTotalBytes: context.execution.limits.outputBytes,
            assertMayStartRequest: () => { live(); queue.assertMayStartRequest(); },
            publishCoverage: (() => undefined) as never });
          opened.push(transport as unknown as { close(): Promise<void> }); live();
          execute = request => transport.execute(request);
          }
          // EJ/EK: frame loop over the request plan sealed in THIS released capture.
          // Definitions without a plan, or any digest/release mismatch, refuse
          // the whole plan here (zero frames, zero reservations).
          let frames: Awaited<ReturnType<typeof runWorkflowGoalPaidFrames>>;
          try {
            frames = await runWorkflowGoalPaidFrames({ plan, maximumRequests, bindingId,
              deadline: entered + context.execution.limits.jobTimeoutMs - 1_000,
              execute, mayStart: () => { live(); signal.throwIfAborted(); queue.assertMayStartRequest(); },
              progress: value => { framesProgress = value; } });
          } catch (error) {
            if (framesProgress?.attempted) throw error; // never reached: loop records instead of throwing after a frame.
            return { kind: "known", output: Object.freeze({ schema: "goal-paid-summary-v1", status: "paid-plan-refused", disposition: "refused",
              reason: String((error as Error)?.message ?? error).slice(0, 200), requests: 0,
              protocolHash: runner.protocolHash, maximumRequests, ledger: PAID_ROOT_REQUEST_LEDGER }) };
          }
          if (extension) entry.lanePublication = extension.lane.publish();
          // A9: known frame texts reach the engine's answer store for every outcome (also before an UNKNOWN settles).
          if (frames.answerTextRetention) recordGoalPaidAnswerTexts(factory, entry.generation, frames.answers.map(answer =>
            goalPaidAnswerTextOf({ operationId: entry.operationId, generation: entry.generation, ...answer })));
          if (frames.kind === "unknown") {
            // JV-C1: kept BEFORE the driver returns UNKNOWN (the session settles after); the engine persists it.
            recordGoalPaidUnknownEvidence(factory, goalPaidUnknownEvidenceOf(entry.operationId, entry.generation, frames, frames.stop?.cause ?? null));
            return { kind: "unknown" };
          }
          // EN-F4/F5: zero-attempt stop and known-partial are recorded, never UNKNOWN.
          const records = frames.records.map(r => Object.freeze({ index: r.index, role: r.role, requestId: r.requestId,
            disposition: r.disposition, finalSha256: r.finalSha256, finalBytes: r.finalBytes, outcome: r.outcome }));
          if (frames.kind === "stopped") return { kind: "known", output: Object.freeze({ schema: "goal-paid-summary-v1",
            status: "paid-frames-stopped", disposition: "stopped", reason: frames.progress.stopped, stop: frames.stop, requests: 0, progress: frames.progress,
            planSha256: frames.planSha256, protocolHash: runner.protocolHash, maximumRequests, ledger: PAID_ROOT_REQUEST_LEDGER }) };
          return { kind: "known", output: Object.freeze({ schema: "goal-paid-summary-v1",
            status: frames.kind === "known" ? "paid-frames-known" : "paid-frames-partial", records, stop: frames.stop,
            label: frames.label, includedInResultTable: false, planSha256: frames.planSha256, progress: frames.progress,
            ...(frames.formatOutcomes ? { formatOutcomes: frames.formatOutcomes } : {}),
            ...(frames.answerTextRetention ? { answerTextRetention: frames.answerTextRetention } : {}),
            protocolHash: runner.protocolHash, maximumRequests, ledger: PAID_ROOT_REQUEST_LEDGER }) };
        } catch (error) { // Lost ACK/auth/credential: UNKNOWN, no refund, no retry.
          if (framesProgress?.attempted) recordGoalPaidUnknownEvidence(factory, goalPaidUnknownEvidenceOf(entry.operationId, entry.generation,
            { progress: framesProgress }, /\bGOAL_[A-Z0-9_]{2,80}\b/.exec(String((error as Error)?.message ?? ""))?.[0] ?? "UNCLASSIFIED"));
          return { kind: "unknown" };
        }
      },
    });
    void controllerOpening.catch(() => undefined);
    return controllerOpening;
  };
  const settled = (generation: number) => {
    nat(generation); const entry = generations.get(generation);
    if (!entry?.settled) fail("EXACT_SETTLED_GENERATION_REQUIRED");
    return entry;
  };
  const factory: WorkflowGoalNativeFactory = Object.freeze({
    queue,
    stageGeneration(value: Readonly<{ generation: number; fingerprint: string }>) {
      live(); const identity = parse<{ generation: number; fingerprint: string }>(value, stageCheck);
      const previous = generations.get(identity.generation);
      if (previous) {
        if (previous.fingerprint !== identity.fingerprint) { void stopOwned(); fail("GENERATION_CHANGED_NO_REPLAY"); }
        return queue.observe(goalHostGenerationWorkId(identity.generation))!;
      }
      if (generations.size >= 1) fail("PAID_SINGLE_OPERATION");
      const entry: PaidGeneration = { ...identity, operationId: `paid-${goalHash({ rootRunId: context.rootRunId,
        generation: identity.generation, fingerprint: identity.fingerprint }).slice(0, 32)}`, settled: false };
      generations.set(identity.generation, entry);
      return queue.stage({ id: goalHostGenerationWorkId(identity.generation), fingerprint: identity.fingerprint }, async signal => {
        try {
          live(); signal.throwIfAborted();
          const generationSettled = await settleWorkflowGoalHostPostProducerGeneration(lifetime, entry.generation); live();
          if (generationSettled.generation !== entry.generation || generationSettled.fingerprint !== entry.fingerprint) fail("ORIGINAL_SETTLEMENT_MISMATCH");
          const plan = await readWorkflowGoalExecutionPlan(lifetime); live();
          const nativePlan = parseGoalCampaignNativePlanText(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(plan.bytes));
          entry.sources = generationSettled.sources;
          // Profile hash is sealed in the capture the paid release binds; observation is the
          // original read-only SDK host binding (no auth/import/wire; latch unchanged).
          // HF: live whole-Goal remainder (orchestration requests already consumed are subtracted).
          entry.requestLedger = paidLiveRequestCeiling(requestLimits,
            await workflowGoalHostExecutionBudgetSnapshot(lifetime)); live();
          const maximumRequests = entry.requestLedger.maximumRequests;
          if (nativePlan.modelInputs.some(input => input.maxTokens > context.execution.limits.outputTokensPerRequest)) fail("EXPLICIT_NATIVE_PLAN_LIMIT");
          const baseProfileHash = goalHash({ definitionHash: context.definitionHash, schema: "goal-paid-base-v1" });
          const scheduleHash = goalHash(nativePlan.declaration.campaign);
          // HB: lane-aware phase A. pinned-extension provenance -> describe-only lane profile whose hash
          // commits the lane approval view; stock -> original observation + profile V3 (unchanged).
          const laneProfile = paidExtensionPhaseA(lifetime, nativePlan.modelInputs as readonly GoalSdkHostModelInput[],
            { baseProfileHash, scheduleHash, maximumRequests }); live();
          if (codeToolsDecl) {
            if (!laneProfile) fail("PAID_CODE_TOOLS_STOCK_BINDING_REFUSED");
            paidCodeToolsLaneQualified(lifetime, nativePlan.modelInputs as readonly GoalSdkHostModelInput[], codeToolsDecl); live();
          }
          const { profile, profileHash } = laneProfile ?? await (async () => {
            const observation = await observeWorkflowGoalNativeSdk(lifetime); live();
            return prepareWorkflowGoalNativeSdkProfileV3(lifetime, observation, {
              baseProfileHash, scheduleHash, maximumRequests, limits: { ...GOAL_SDK_DEFAULT_LIMITS } });
          })();
          live();
          const controller = await paidController(entry, profileHash, profile, maximumRequests, plan.candidateHash,
            Object.freeze([...nativePlan.declaration.campaign.inputPaths ?? []]), nativePlan);
          const submission: GoalExecutionSubmission = Object.freeze({ operationId: entry.operationId, profileId: PAID_PROFILE_ID,
            expectedCandidateHash: plan.candidateHash });
          entry.requestFingerprint = goalExecutionRequestFingerprint(submission);
          entry.status = await controller.execute(submission); live();
          if (entry.status.phase !== "settled") return entry.status.phase === "denied" ? "denied"
            : entry.status.error ? Object.freeze({ phase: "unknown" as const, error: `${entry.status.reason ?? "unknown"}: ${entry.status.error}` }) : "unknown";
          entry.summary = Object.freeze({ result: controller.result({ operationId: entry.operationId,
            requestFingerprint: entry.requestFingerprint! }), progress: goalPaidExecutionProgress(entry.status) }) as unknown as GoalExecutionData;
          entry.settled = true; return "known";
        } catch (error) { void stopOwned(); throw error; }
      });
    },
    // FW: producer sources of the settled generation + ONE host paid-evidence
    // source (frame records/progress; UNKNOWN/partial published as-is).
    sources(generation: number): OriginalSources {
      const entry = settled(generation);
      return Object.freeze([...(entry.sources ?? []), Object.freeze({ taskId: "$paid", control: paidSourceControl(entry),
        identity: Object.freeze({ kind: "host-paid-frames", generation, operationId: entry.operationId,
          requestFingerprint: entry.requestFingerprint ?? null }) })]) as unknown as OriginalSources;
    },
    summary(generation: number) { return settled(generation).summary!; },
    records(generation: number): ReturnType<typeof workflowGoalOfflineEvidenceRecords> { settled(generation); return fail("PAID_RECORDS_HOST_CATALOG_ONLY"); },
    readEvidence(generation: number) { settled(generation); return Promise.reject(new Error("GOAL_NATIVE_FACTORY_PAID_RECORDS_HOST_CATALOG_ONLY")); },
    pageEvidence(generation: number): ReturnType<typeof pageWorkflowGoalOfflineEvidence> { settled(generation); return fail("PAID_RECORDS_HOST_CATALOG_ONLY"); },
    executionEvidence(generation: number): ReturnType<WorkflowGoalNativeFactory["executionEvidence"]> { settled(generation); return fail("PAID_EVIDENCE_SUBJECT_UNAVAILABLE"); },
    assertPublicationStart(generation: number) { settled(generation); fail("PAID_PUBLICATION_UNAVAILABLE"); },
    stopOwned,
  });
  return factory;
}

/** ORIGINAL fixed production composition, not callback/driver injection or a
 * DATA compiler pretending to execute. No FS/SDK/Docker/settlement/long work is
 * started here or during stageGeneration. One private reservation per actual
 * original lifetime; uncertainty is consumed permanently, never retried. */
export function reserveWorkflowGoalNativeFactory(lifetime: PreparedWorkflowGoalHostLifetime): WorkflowGoalNativeFactory {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); // FIRST, before all metadata/reflection.
  // Includes explicit undefined: this is not an options/port injection API,
  // even when returning an already reserved offline factory.
  if (arguments.length !== 1) fail("ORIGINAL_LIFETIME_ONLY_NO_REPLACEMENT_PORTS");
  if (paidReservations.has(lifetime)) return reserveWorkflowGoalPaidNativeFactory(lifetime);
  const prior = reservations.get(lifetime);
  if (prior) {
    if (prior.refused || !prior.factory) fail("ORIGINAL_RESERVATION_UNAVAILABLE_NO_REOPEN");
    return prior.factory;
  }
  const reserved: { factory?: WorkflowGoalNativeFactory; refused?: boolean } = {};
  reservations.set(lifetime, reserved); // Synchronous reservation BEFORE trusted construction.
  try {
    const context = workflowGoalHostExecutionContext(lifetime);
    // In the admitted schema absence of mode is the paid declaration, never an
    // implicit offline default. Refuse before profile/queue/FS/SDK/UI creation.
    if (context.execution.mode === undefined) return reserveWorkflowGoalPaidNativeFactory(lifetime);
    if ((context.execution as { mode?: unknown }).mode !== "offline-only" ||
        !context.allowedEffects.includes("execute-offline")) fail("EXPLICIT_OFFLINE_ONLY_REQUIRED");
    const profile = workflowGoalOfflineExecutionProfile(lifetime);
    const maximumOperations = context.execution.limits.jobs;
    const generations = new Map<number, Generation>(), operations = new Map<string, Generation>();
    let directoryOpening: Promise<GoalNativeSocketDirectory> | undefined, directory: GoalNativeSocketDirectory | undefined;
    let controllerOpening: Promise<WorkflowGoalExecutionController> | undefined;
    let rawControllerRetire: (() => Promise<void>) | undefined;
    let closing: Promise<void> | undefined;
    const live = () => {
      if (closing || reserved.refused) fail("RETIRED_NO_REOPEN");
      assertWorkflowGoalHostLifetimeCurrent(lifetime);
      if (goalJson(profile) !== goalJson(workflowGoalOfflineExecutionProfile(lifetime))) fail("ORIGINAL_PROFILE_DRIFT");
    };
    const generationCurrent = (entry: Generation) => {
      live();
      if (generations.get(entry.generation) !== entry || operations.get(entry.operationId) !== entry) fail("ORIGINAL_GENERATION_IDENTITY");
      assertWorkflowGoalHostPostProducerGenerationCurrent(lifetime, entry.generation);
    };
    function stopOwned(): Promise<void> {
      if (closing) return closing;
      reserved.refused = true;
      // Publish before any resource callbacks can reenter lifetime retirement.
      // Join actual resource construction and raw-owned drains ONLY, never the
      // controller constructor, settlement, capture, driver, UI or Root promise.
      closing = Promise.resolve().then(async () => {
        let unresolved = false;
        try { await stopWorkflowGoalOfflineDriverOwned(lifetime); } catch { unresolved = true; }
        if (rawControllerRetire) { try { await rawControllerRetire(); } catch { unresolved = true; } }
        const ownedDirectory = directory ?? await directoryOpening?.catch(() => { unresolved = true; return undefined; });
        if (ownedDirectory) { try { await ownedDirectory.close(); } catch { unresolved = true; } }
        if (unresolved) fail("OWNED_CLEANUP_UNRESOLVED");
      });
      void closing.catch(() => undefined); return closing;
    }
    const queue = createGoalHostWorkQueue({ lifetime, stopOwned });
    const assertMayStartRequest = (entry: Generation) => {
      generationCurrent(entry); queue.assertMayStartRequest(); generationCurrent(entry);
    };
    const controller = async (): Promise<WorkflowGoalExecutionController> => {
      live();
      if (!controllerOpening) {
        // This function runs ONLY within staged offlease work, after actual
        // producer/request settlement and whole-plan capacity checks.
        directoryOpening ??= createGoalNativeSocketDirectory();
        directory = await directoryOpening; live(); await directory.assertCurrent(); live();
        // A second queued generation may have awaited the same directory.
        if (!controllerOpening) {
          const paths = workflowGoalNativeRunPaths(lifetime, "offline");
          controllerOpening = createWorkflowGoalExecutionController({ lifetime, ownerId: context.rootRunId,
            storeRoot: paths.controllerJournalRoot, socketPath: directory.socketPath,
            attemptKey: `offline-${goalHash({ rootRunId: context.rootRunId, profileHash: profile.profileHash })}`,
            maximumOperations, profiles: [profile],
            bindOwnedCleanup(cleanup) {
              if (rawControllerRetire) fail("CONTROLLER_OWNED_DRAIN_REPLACED");
              rawControllerRetire = cleanup;
            },
            async captureInputs(input) {
              const entry = operations.get(input.request.operationId);
              if (!entry || !entry.candidateHash || !entry.inputPaths || input.owner !== lifetime || input.epoch !== 0 ||
                  input.request.expectedCandidateHash !== entry.candidateHash || input.request.profileId !== profile.id ||
                  goalJson(input.profile) !== goalJson(profile)) fail("ORIGINAL_CAPTURE_BINDING");
              generationCurrent(entry); input.signal.throwIfAborted();
              const capture = await captureWorkflowGoalExecutionInputs(lifetime, {
                root: workflowGoalNativeRunPaths(lifetime, entry.operationId).captureRoot,
                operationId: entry.operationId, profileHash: profile.profileHash,
                expectedCandidateHash: entry.candidateHash, inputPaths: entry.inputPaths,
              });
              generationCurrent(entry); input.signal.throwIfAborted();
              assertGoalExecutionCaptureBinding(capture, lifetime, 0, entry.operationId);
              return capture;
            },
            assertOfflineAuthority(input) {
              const entry = operations.get(input.request.operationId);
              if (!entry || input.profile.kind !== "offline" || goalJson(input.profile) !== goalJson(profile)) fail("OFFLINE_PROFILE_BINDING");
              generationCurrent(entry);
              const original = workflowGoalHostExecutionContext(lifetime), snapshot = goalExecutionCapturedSnapshot(input.capture);
              assertGoalExecutionCaptureBinding(input.capture, lifetime, 0, entry.operationId);
              if ((original.execution as { mode?: unknown }).mode !== "offline-only" ||
                  !original.allowedEffects.includes("execute-offline") || snapshot.candidateHash !== entry.candidateHash ||
                  snapshot.profileHash !== profile.profileHash) fail("ORIGINAL_OFFLINE_AUTHORITY_REQUIRED");
            },
            driver(input) {
              const entry = operations.get(input.request.operationId);
              if (!entry) fail("ORIGINAL_OPERATION_UNAVAILABLE");
              generationCurrent(entry);
              // Fixed driver, lifetime FIRST; no caller can replace ports/model/
              // SDK/source proof/cleanup/authority or select a paid profile.
              return runWorkflowGoalOfflineDriver(lifetime, Object.freeze({ ...input,
                assertMayStartRequest: () => assertMayStartRequest(entry) }));
            },
            // Deliberately NO assertPaidAuthority, credential or paid profile/port.
          });
          void controllerOpening.catch(() => undefined);
        }
      }
      return controllerOpening;
    };
    const knownJobEntry = (generation: number): Generation => {
      nat(generation); const entry = generations.get(generation);
      if (!entry || !entry.jobSucceeded || !entry.sources || queue.observe(goalHostGenerationWorkId(generation))?.phase !== "settled") fail("EXACT_KNOWN_JOB_REQUIRED");
      generationCurrent(entry); return entry;
    };
    const settledEntry = (generation: number): Generation => {
      const entry = knownJobEntry(generation);
      if (!entry.succeeded || queue.observe(`verifier-sources-${generation}`)?.phase !== "settled") fail("EXACT_SETTLED_GENERATION_REQUIRED");
      return entry;
    };
    const evidenceSnapshot = (entry: Generation): WorkflowGoalExecutionEvidenceSnapshot => {
      generationCurrent(entry);
      const records = workflowGoalOfflineEvidenceRecords(lifetime, entry.operationId);
      const requiredRecords = ["summary", "index", "description", "docker"].concat(["score-output", "campaign"]).map(key => {
        const record = records.find(value => value.id === key);
        if (!record) fail("ORIGINAL_EVIDENCE_INDEX_INCOMPLETE");
        return record;
      });
      const data = entry.summary;
      if (!data || typeof data !== "object" || Array.isArray(data) || !("indexHash" in data) ||
          data.indexHash !== requiredRecords[1].sha256 || !("evidenceHash" in data) || data.evidenceHash !== requiredRecords[0].sha256 ||
          !("scoreHash" in data) || data.scoreHash !== requiredRecords[4].sha256 ||
          !("campaignHash" in data) || data.campaignHash !== requiredRecords[5].sha256)
        fail("ORIGINAL_CORE_EVIDENCE_COMMITMENT");
      const publication = workflowGoalHostPostProducerPublication(lifetime, entry.generation);
      return Object.freeze({ schema: "goal-native-offline-evidence-subject-v1", rootRunId: context.rootRunId,
        generation: entry.generation, operationId: entry.operationId, candidateHash: entry.candidateHash!, profileHash: profile.profileHash,
        indexHash: requiredRecords[1].sha256, summaryHash: requiredRecords[0].sha256,
        scoreHash: requiredRecords[4].sha256, campaignHash: requiredRecords[5].sha256, ...(publication ? { publication } : {}), totalRecords: records.length,
        requiredRecords: Object.freeze(requiredRecords), offlineOnly: true, scientificEligibility: "not-established" });
    };
    const verifierSources = (entry: Generation): GoalHostWorkObservation => {
      const identity = { id: `verifier-sources-${entry.generation}`,
        fingerprint: goalHash({ generation: entry.generation, original: entry.fingerprint, phase: "original-verifier-sources-v1" }) };
      return queue.stage(identity, async signal => {
        try {
          generationCurrent(entry); signal.throwIfAborted();
          await prepareWorkflowGoalHostPostProducerVerifierPhase(lifetime, entry.generation);
          generationCurrent(entry); signal.throwIfAborted();
          entry.sources = workflowGoalHostPostProducerVerifierSources(lifetime, entry.generation);
          entry.succeeded = true; return "known";
        } catch (error) {
          reserved.refused = true; void revokeWorkflowGoalHostLifetime(lifetime).catch(() => undefined); throw error;
        }
      });
    };
    const factory: WorkflowGoalNativeFactory = Object.freeze({
      queue,
      stageGeneration(value: Readonly<{ generation: number; fingerprint: string }>) {
        live(); const identity = parse<{ generation: number; fingerprint: string }>(value, stageCheck);
        assertWorkflowGoalHostPostProducerGenerationCurrent(lifetime, identity.generation);
        const previous = generations.get(identity.generation);
        if (previous) {
          if (previous.fingerprint !== identity.fingerprint) {
            reserved.refused = true; void revokeWorkflowGoalHostLifetime(lifetime).catch(() => undefined);
            fail("GENERATION_CHANGED_NO_REPLAY");
          }
          const sourcePhase = queue.observe(`verifier-sources-${identity.generation}`);
          if (sourcePhase) return sourcePhase;
          const job = queue.observe(goalHostGenerationWorkId(identity.generation))!;
          // Stage ONLY after the first work item is actually settled. This is
          // still a synchronous reservation under the real engine pass; the
          // existing next successful physical release starts long source work.
          return job.phase === "settled" && previous.jobSucceeded ? verifierSources(previous) : job;
        }
        if (generations.size >= maximumOperations) fail("ORIGINAL_JOB_CAPACITY");
        const operationId = `offline-generation-${identity.generation}`; id(operationId);
        const entry: Generation = { ...identity, operationId, jobSucceeded: false, succeeded: false };
        generations.set(identity.generation, entry); operations.set(operationId, entry);
        return queue.stage({ id: goalHostGenerationWorkId(identity.generation), fingerprint: identity.fingerprint }, async signal => {
          try {
            generationCurrent(entry); signal.throwIfAborted();
            const settled = await settleWorkflowGoalHostPostProducerGeneration(lifetime, entry.generation);
            generationCurrent(entry); signal.throwIfAborted();
            if (settled.generation !== entry.generation || settled.fingerprint !== entry.fingerprint || !Object.isFrozen(settled.sources)) fail("ORIGINAL_SETTLEMENT_MISMATCH");
            entry.sources = settled.sources; // SAME original observations, never a JSON reconstruction.
            const originalPlan = await readWorkflowGoalExecutionPlan(lifetime); generationCurrent(entry);
            const nativePlan = parseGoalCampaignNativePlanText(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(originalPlan.bytes));
            const budget = await workflowGoalHostExecutionBudgetSnapshot(lifetime); generationCurrent(entry);
            const geometry = compileGoalCampaignScheduleGeometry({ plan: nativePlan.declaration.campaign,
              authority: context.execution, writePaths: context.writePaths, readPaths: context.readPaths,
              remainingGoalRequests: budget.remaining, goalHeadroomRequests: WORKFLOW_GOAL_OFFLINE_TECHNICAL_PROFILE.goalHeadroomRequests });
            if (generations.size + geometry.totals.paidJobs > maximumOperations) fail("WHOLE_TABLE_OPERATION_CAPACITY");
            // Preserve all declared cells/profiles/trials/options and exact input
            // subset. Unsupported scope is refused, never clamped/downshifted.
            if (originalPlan.bytes.length > GOAL_MAX_BYTES || nativePlan.modelInputs.some(input => input.maxTokens > context.execution.limits.outputTokensPerRequest)) fail("EXPLICIT_NATIVE_PLAN_LIMIT");
            entry.candidateHash = originalPlan.candidateHash; entry.inputPaths = Object.freeze([...geometry.plan.inputPaths]);
            const finalBudget = await workflowGoalHostExecutionBudgetSnapshot(lifetime); generationCurrent(entry);
            if (goalJson(finalBudget) !== goalJson(budget)) fail("ORIGINAL_LEDGER_DRIFT_NO_RETRY");
            assertMayStartRequest(entry);
            const originalController = await controller(); generationCurrent(entry); signal.throwIfAborted();
            const submission: GoalExecutionSubmission = Object.freeze({ operationId, profileId: profile.id,
              expectedCandidateHash: originalPlan.candidateHash });
            const status = await originalController.execute(submission); generationCurrent(entry);
            if (status.phase !== "settled") return status.phase === "denied" ? "denied"
              : status.error ? Object.freeze({ phase: "unknown" as const, error: `${status.reason ?? "unknown"}: ${status.error}` }) : "unknown";
            const identity = Object.freeze({ operationId, requestFingerprint: goalExecutionRequestFingerprint(submission) });
            const summary = originalController.result(identity);
            // Core output is small integer/hash/status DATA only. It is NOT an
            // original producer source or a scientific/Goal completion verdict.
            const data = summary && typeof summary === "object" && !Array.isArray(summary) ? summary : undefined;
            if (!data || !("schema" in data) || data.schema !== "goal-offline-summary-v1" ||
                !("status" in data) || !("offlineOnly" in data) || data.offlineOnly !== true) fail("FIXED_DRIVER_SUMMARY_REQUIRED");
            entry.summary = summary;
            if (data.status !== "offline-completed") return Object.freeze({ phase: "denied" as const, error:
              `${String(data.status)}: ${"failure" in data && typeof data.failure === "string" ? data.failure : "no driver failure detail"}` });
            const records = workflowGoalOfflineEvidenceRecords(lifetime, operationId);
            if (!["summary", "index", "docker", "source", "description"].concat(["scorer-input", "score-output", "campaign"]).every(key => records.some(record => record.id === key)))
              fail("ORIGINAL_DRIVER_EVIDENCE_REQUIRED");
            generationCurrent(entry); entry.jobSucceeded = true;
            evidenceSnapshot(entry); return "known";
          } catch (error) {
            reserved.refused = true;
            void revokeWorkflowGoalHostLifetime(lifetime).catch(() => undefined);
            throw error;
          }
        });
      },
      sources(generation: number) { return settledEntry(generation).sources!; },
      summary(generation: number) { return settledEntry(generation).summary!; },
      records(generation: number) { return workflowGoalOfflineEvidenceRecords(lifetime, settledEntry(generation).operationId); },
      readEvidence(generation: number, recordId: string) { return readWorkflowGoalOfflineEvidence(lifetime, settledEntry(generation).operationId, recordId); },
      pageEvidence(generation: number, recordId: string, offset: number) { return pageWorkflowGoalOfflineEvidence(lifetime, settledEntry(generation).operationId, recordId, offset); },
      executionEvidence(generation: number) {
        // Source preparation is itself a second post-release queue item, so it
        // may inspect the original first job while no actor is yet admitted.
        const entry = knownJobEntry(generation), snapshot = evidenceSnapshot(entry), snapshotHash = goalHash(snapshot);
        const binding: GoalExecutionEvidenceReadBinding = Object.freeze({ snapshotHash,
          requiredRecords: Object.freeze(snapshot.requiredRecords.map(record => record.id)),
          async read(recordId: string, offset: number) {
            settledEntry(generation);
            if (goalHash(evidenceSnapshot(entry)) !== snapshotHash) fail("ORIGINAL_EVIDENCE_SUBJECT_CHANGED");
            const page = await pageWorkflowGoalOfflineEvidence(lifetime, entry.operationId, recordId, offset);
            settledEntry(generation);
            if (goalHash(evidenceSnapshot(entry)) !== snapshotHash) fail("ORIGINAL_EVIDENCE_SUBJECT_CHANGED");
            const record = workflowGoalOfflineEvidenceRecords(lifetime, entry.operationId).find(value => value.id === recordId);
            if (!record || record.sha256 !== page.sha256 || record.bytes !== page.totalBytes) fail("ORIGINAL_PAGE_RECORD_CHANGED");
            return Object.freeze({ schema: "goal-native-execution-evidence-read-v1", status: "ok", snapshotHash, recordId, page });
          } });
        return Object.freeze({ snapshot, binding });
      },
      assertPublicationStart(generation: number) {
        const entry = knownJobEntry(generation);
        assertMayStartRequest(entry);
      },
      stopOwned,
    });
    reserved.factory = factory; return factory;
  } catch (error) { reserved.refused = true; throw error; }
}

/** Read-only original known-job lookup, NOT factory creation or actor admission.
 * The original runtime binds the returned callback only to its private verifier
 * subject. Caller JSON/record IDs/snapshot hashes can never create this lookup. */
export function prepareWorkflowGoalNativeExecutionEvidence(lifetime: PreparedWorkflowGoalHostLifetime, generation: number) {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); nat(generation);
  const original = reservations.get(lifetime);
  if (!original?.factory || original.refused) fail("ORIGINAL_EVIDENCE_FACTORY_REQUIRED");
  return original.factory.executionEvidence(generation);
}

/** Actual original known-job/hold restriction only. No caller callback or DATA
 * can replace the private factory; the runtime still owes W/P/effect checks. */
export function assertWorkflowGoalNativePublicationStart(lifetime: PreparedWorkflowGoalHostLifetime, generation: number): void {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); nat(generation);
  const original = reservations.get(lifetime);
  if (!original?.factory || original.refused) fail("ORIGINAL_PUBLICATION_FACTORY_REQUIRED");
  original.factory.assertPublicationStart(generation);
}
