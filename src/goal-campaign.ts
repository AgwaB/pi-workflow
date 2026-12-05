// IU: batch (campaign) consent for a sealed science shard plan (SHARD-PLAN science-shard-plan-v1).
// ONE human consent binds the table digest, the ordered shard list digest (every definition / native plan / oracle hash,
// seeds and order), the stop line, the per-run request ceiling, the pin identity and the launch facts. The runtime then
// starts each shard as a NORMAL Goal run (its own ceiling and every existing safety check) without asking again.
// Any drift refuses that run and stops the campaign (never asks); UNKNOWN / infrastructure stops it (no retry); the
// stop line is checked before every next run (the in-flight run finishes, bounded by its own ceiling). The ledger is
// durable (atomic + fsync, consent created exclusively) and survives restart: an in-flight run that cannot be
// observed is UNKNOWN, never re-run. No model, network or credential here.
// IX hardening (parallel-iw-review M1-M4, L1-L5): the per-run confirm compares the COMPLETE consent-relevant preview
// (request, sealed definition, profile roles, profile proposal, no child workflows / reference manifest / recovery,
// sign-in identity) with the sealed shard envelope; a campaign only auto-consents runs in the process where a person
// chose Run (create or the resume dialog), never from records on disk alone; the ledger this module wrote is held
// module-private and any outside change (or a reopened ledger that disagrees with the authoritative run records)
// stops the campaign ("tampered"); the stop line and per-run ceiling come from the consent only.
// IZ (parallel-iy-smoke ROOT-CAUSE, parallel-iy-review N1-N7): the per-run confirm expects the request exactly as the runtime
// builds it (goalInvocationRequest of the sealed definition and the shard task); a continuation retires the campaign it
// continues permanently (retired.json, checked under the step lock, and a journal entry); a shard index is claimed
// exclusively per TABLE before its run starts, so no campaign of the same table ever starts it again; every claim and run
// status is also appended to a chain-hashed per-table journal in a second place (.pi/workflow-campaign-journal), and a
// reopened ledger must contain everything the journal says (ledger ⊇ journal) or the campaign stops ("tampered").
// Residual: a same-user writer that deletes BOTH the campaign folder and the journal (or truncates the journal tail) is
// not detected here; the run records of the Goal runs themselves stay the evidence of what was paid.
// JK (a2 s003 ROOT-CAUSE: the root planner's first request was refused by the sign-in extension's routing before any paid
// frame of the trial): ONE sealed exception, pre-registered in the binding and shown on the consent. A run whose own records
// show it failed in Goal setup before its paid lane started (goalCampaignOrchestrationOnlyFailure) is journaled
// "infra-failed", charged at one run's worst orchestration cost toward the stop line, and the SAME shard starts once more in a fresh Goal run
// (its own claim and run-consent record). At most perShard restarts per shard and perCampaign per campaign; any other
// UNKNOWN still stops the campaign. A binding without the rule (older consents) never restarts anything.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, realpath, unlink } from "node:fs/promises";
import { assertCodeToolsOwnerApproval, registerCodeToolsCampaignConfirm, type CodeToolsCampaignInputs } from "./goal-code-tools-campaign-authority.js";
import { basename, dirname, join, resolve, sep } from "node:path";
import { compileScienceCodeToolsShardPlanV2, verifyScienceCodeToolsShardTableV2, verifyScienceShardTable, type ScienceShardTable } from "./goal-execution-science-shard-table.js";
import { GOAL_CONSENT_CANCEL, GOAL_CONSENT_CHANGE, GOAL_CONSENT_RUN, formatCostCap, wrapGoalConsentText } from "./goal-consent-summary.js";
import { acquireGoalCampaignMutationLease, acquireRunFileLease, isWorkflowRunLaunchMetadata, isWorkflowRunLeaseLive, readRunRecord, readWorkflowLaunchCommandArtifact, syncFileAndDirectory, workflowRunDir, writeJsonAtomicDurable, writeJsonExclusive } from "./store.js";
import { goalInvocationRequest } from "./goal-workflow-generated-template.js";
import { goalAdmissionPreviewRunId } from "./goal-admission-preview-identity.js";
import { goalRunHasNonKILineage, interruptedGoalSetupOnly } from "./goal-campaign-interrupted-proof.js";
import { commitGoalRecoveryWinner, readGoalRecoveryWinner } from "./goal-recovery-winner.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from "./execution-profile.js";
import { describeGoalProviderProvenance, resolveGoalProviderExtension } from "./goal-provider-extension.js";
import { parseGoalWorkflowSpec } from "./goal-workflow-schema.js";
import { findPrestartWorkflow, hasPrestartVoid, PrestartProofError, provePrestartWorkflow, readPrestartMetadata, voidPrestartWorkflow } from "./goal-campaign-prestart.js";
import { goalWorkspacePathCheck, parseGoalReferenceManifest } from "./goal-workspace.js";
import { codeToolsPrice, codeToolsConsentLines, isCodeToolsLiveSpec, verifyCodeToolsQualificationDocument, type GoalCodeToolsHostSpec } from "./goal-execution-code-tools-contract.js";

/** Code-tools v2 admission: every shard must seal the ONE parent-qualified live binding (exact qualification
 * identity). The offline fixture binding, any other pin/model or a mismatched qualification stays refused. */
export function goalCampaignCodeToolsQualified(shards: readonly GoalCampaignShard[]): boolean {
	return shards.length > 0 && shards.every((s) => !!s.codeTools && isCodeToolsLiveSpec(s.codeTools.host));
}
import { parseCodeToolsManifest, qualifyCodeToolsDefinition, qualifyCodeToolsNativePlan } from "./goal-execution-code-tools-host.js";
import { goalHash, goalWorkflowInput } from "./goal-json.js";
import { CODE_TOOLS_QUALIFICATION_PINS, isCodeToolsAnthropicModel } from './goal-code-tools-qualification-pins.js';
import { parseGoalCampaignNativePlan } from "./goal-execution-native-options.js";
import { SCIENCE_CODE_TOOLS_WATCHDOG_GRACE_MS, SCIENCE_CODE_TOOLS_B100_STOP_LINE_USD, SCIENCE_CODE_TOOLS_B100_RERUN_STOP_LINE_USD, SCIENCE_CODE_TOOLS_USAGE_DELTA, SCIENCE_CODE_TOOLS_USAGE_DELTA_V2, scienceCodeToolsRequestCeiling,
	type ScienceCodeToolsProtocol, type ScienceStructure } from "./goal-execution-science-request-plan.js";

export const GOAL_CAMPAIGN_TITLE = "Run this campaign?";
export const GOAL_CAMPAIGN_STOP_LINE_TITLE = "Stop line";
export const GOAL_CAMPAIGN_ACTIONS = [GOAL_CONSENT_RUN, GOAL_CONSENT_CHANGE, GOAL_CONSENT_CANCEL] as const;

export interface GoalCampaignShard {
	readonly index: number; readonly repetition: number; readonly seed: number; readonly approvalId: string;
	readonly profileId: string; readonly provider: string; readonly model: string; readonly effort: string; readonly taskId: string; readonly structure: string;
	readonly paidFrames?: number; readonly planSha256: string;
	readonly codeTools?: { readonly roleFrames: number; readonly toolSlots: number; readonly maxModelTurns: number;
		readonly host: GoalCodeToolsHostSpec; readonly definitionHash: string; readonly imageId: string; readonly manifestSha256: string;
		readonly price: ReturnType<typeof codeToolsPrice>; readonly jobTimeoutMs: number; readonly inputs: CodeToolsCampaignInputs };
	readonly definitionPath: string; readonly definitionSha256: string; readonly nativePlanSha256: string; readonly oracleSha256: string;
}
export interface GoalCampaignCost {
	readonly sha256: string; readonly expectedMicros: number; readonly worstMicros: number; readonly maxRunWorstMicros: number;
	readonly expectedHours: number; readonly worstHours: number;
	/** JK: the estimate's worst orchestration (non-paid Goal work) cost of one run. */
	readonly orchestrationWorstRunMicros: number;
}
interface GoalCampaignCodeTools extends ScienceCodeToolsProtocol {
	readonly roleFrames: number; readonly toolSlots: number; readonly maxModelTurns: number;
	readonly tableWorstMicros: number; readonly maxRunWorstMicros: number;
	readonly expected?: { readonly lowMicros: number; readonly highMicros: number; readonly basis: string; readonly sha256: string };
}
export interface GoalCampaignPlan {
	readonly planPath: string; readonly tableId: string; readonly tableSha256: string; readonly shardListSha256: string;
	readonly runs: number; readonly perRunCeiling: number; readonly paidRequests: number;
	readonly models: readonly string[]; readonly efforts: readonly string[]; readonly tasks: readonly string[];
	readonly structures: readonly string[]; readonly repetitions: number;
	readonly shards: readonly GoalCampaignShard[]; readonly cost: GoalCampaignCost | null;
	/** Work models named by the sealed definitions' default execution profiles (covered by each definition sha). */
	readonly roleModels: readonly string[];
	readonly roleModelEfforts?: readonly string[];
	readonly codeTools?: GoalCampaignCodeTools;
	/** JL: sealed campaign concurrency (plan parameters.campaignConcurrency; 1 = one run at a time, the default). */
	readonly concurrency?: number;
	/** JX: the table's sealed provider-refusal rule (covered by tableSha256); absent = a refusal is UNKNOWN. */
	readonly refusalOutcomeRule?: "trial-provider-refusal-v1";
	/** A9: the table's sealed answer-text retention (covered by tableSha256); absent = no model text on disk. */
	readonly answerTextRetention?: "goal-paid-text-v1";
}
export interface GoalCampaignTerms {
	readonly stopLineMicros: number; readonly perRunCeiling: number; readonly pin: string; readonly launchFactsSha256: string;
	/** Sign-in identity (provider extension package, version, manifest identity, entry, dependencies, provenance) or "none". */
	readonly signIn?: string;
	readonly approvalSha256?: string;
	/** JK: the sealed infra-restart rule (goalCampaignInfraRestartRule of the plan); absent = no restart ever. */
	readonly infraRestart?: GoalCampaignInfraRestartRule;
	/** JV-C4: the sealed unknown-trial allowance (goalCampaignUnknownTrialRule of the plan); absent = any UNKNOWN stops. */
	readonly unknownTrials?: GoalCampaignUnknownTrialRule;
	/** JP: this campaign is worker k of n separate Pi processes over a sealed disjoint partition of the table. */
	readonly partition?: GoalCampaignPartition;
	/** KP: this continuation records the stopping run of a table stop as an unknown-trial cell under the sealed K rule. */
	readonly reclassified?: GoalCampaignReclassification;
	readonly preStartRelease?: GoalCampaignPreStartRelease;
	/** The interrupted-before-paid table stop bound into this continuation's identity. */
	readonly interruptedReleaseStopSeq?: number;
	/** KB/KF: distinguish repeated releases without changing the sealed restart rule. */
	readonly restartReleaseStopSeq?: number;
	/** LD: this continuation runs under the corrected unknown-trial bound rule (bound-rule amendment; absent = KQ). */
	readonly unknownBound?: GoalCampaignUnknownBoundRule;
}
/** LD: the unknown-trial bound rule a continuation consented to (only the corrected v2 rule is ever sealed). */
export interface GoalCampaignUnknownBoundRule { readonly schema: "goal-campaign-unknown-bound-v2"; readonly requests: "billed-attempts"; readonly cap: "sealed-run-bound" }
/** KP (a8 run 93): a table stop caused by an UNKNOWN whose cost was then left unbounded (a code defect, fixed in KP) is
 * released by recording that run as an unknown-trial cell under the SAME sealed unknown-trial rule, at its bounded cost
 * (known Goal work + known paid requests + the per-run request ceiling's worst case). Part of the continuation's consent. */
export interface GoalCampaignReclassification {
	readonly schema: "goal-campaign-unknown-trial-reclassification-v1"; readonly stopSeq: number; readonly index: number;
	readonly goalRunId: string; readonly settledCostMicros: number;
}
/** KS: identifies the single voided attempt and makes the successor consent distinct. */
export interface GoalCampaignPreStartRelease {
	readonly schema: "goal-campaign-prestart-release-v1";
	readonly stopSeq: number; readonly index: number; readonly attempt: number;
	readonly consentSha256: string | null; readonly orphanRunId: string | null;
}
/** JP (parent decision: PROCESS-level parallelism). Worker k of n owns the shards whose sealed order position i (0-based,
 * i = index - 1) satisfies i mod n == k - 1. Every worker runs its own campaign with in-process concurrency 1; the stop line,
 * the table stop and the infra-restart cap are shared through the per-table journal. */
export interface GoalCampaignPartition { readonly schema: "goal-campaign-partition-v1"; readonly worker: number; readonly workers: number }
export const GOAL_CAMPAIGN_MAX_WORKERS = 8;
/** JP: whether a shard (1-based sealed index) belongs to the partition (no partition = every shard). */
export function goalCampaignOwns(partition: Pick<GoalCampaignPartition, "worker" | "workers"> | undefined, index: number): boolean {
	return !partition || (index - 1) % partition.workers === partition.worker - 1;
}
/** JP: a validated partition, or the refusal. */
export function goalCampaignPartition(worker: unknown, workers: unknown): GoalCampaignPartition {
	if (!Number.isSafeInteger(workers) || (workers as number) < 2 || (workers as number) > GOAL_CAMPAIGN_MAX_WORKERS
		|| !Number.isSafeInteger(worker) || (worker as number) < 1 || (worker as number) > (workers as number))
		return refuse(`worker must be k/n with 1 <= k <= n and 2 <= n <= ${GOAL_CAMPAIGN_MAX_WORKERS}`);
	return { schema: "goal-campaign-partition-v1", worker: worker as number, workers: workers as number };
}
/** JK: the one pre-registered restart rule for a run that failed in Goal setup before any paid frame of its trial. */
export interface GoalCampaignInfraRestartRule {
	/** v2 (JV-C3): also restarts a run whose every failed paid frame is provably unbilled (goal-paid-unknown evidence). */
	readonly schema: "goal-campaign-infra-restart-v1" | "goal-campaign-infra-restart-v2" | "goal-campaign-infra-restart-v3" | "goal-campaign-infra-restart-v4";
	readonly perShard: number; readonly perCampaign: number;
	/** Charged toward the stop line for each infra-failed run (its orchestration cost is not known; no paid frame was sent):
	 * the estimate's worst orchestration cost of one run. */
	readonly chargeMicros: number;
	/** KB (v3, parent decision A): wait before the k-th restart of a trial (1st, 2nd, 3rd); durable in the ledger + journal. */
	readonly backoffMs?: readonly number[];
	/** KF (v4, parent decision 2026-11-22): a Goal request that provably never left the process (its receipt's observed
	 * sentCount is 0) is re-issued in place after these waits; a run whose every failed Goal request is such an unsent one
	 * is restartable like an orchestration-only failure. Part of the rule set (and so of its hash). */
	readonly unsentPreSendRetry?: Readonly<{ backoffMs: readonly number[] }>;
}
export const GOAL_CAMPAIGN_INFRA_RESTARTS_PER_SHARD = 1;
/** KB (a5 s016: three orchestration-only failures within 34 s, extension sticky-routing quota snapshot not yet current): v3 waits
 * 60 s / 300 s / 900 s before the 1st / 2nd / 3rd restart of a trial; 3 per trial; the table cap stays the v2 one (360 -> 18). */
export const GOAL_CAMPAIGN_INFRA_RESTARTS_V3_PER_SHARD = 3;
export const GOAL_CAMPAIGN_INFRA_RESTART_V3_BACKOFF_MS: readonly number[] = [60_000, 300_000, 900_000];
const v2plus = (rule: GoalCampaignInfraRestartRule | undefined) =>
	rule?.schema === "goal-campaign-infra-restart-v2" || rule?.schema === "goal-campaign-infra-restart-v3" || rule?.schema === "goal-campaign-infra-restart-v4";
/** KF: v3 and v4 share the per-trial cap and the durable restart backoff. */
const v3plus = (rule: GoalCampaignInfraRestartRule | undefined): rule is GoalCampaignInfraRestartRule =>
	rule?.schema === "goal-campaign-infra-restart-v3" || rule?.schema === "goal-campaign-infra-restart-v4";
const v4 = (rule: GoalCampaignInfraRestartRule | undefined) => rule?.schema === "goal-campaign-infra-restart-v4";
/** KF: the request-level re-issue waits sealed in v4 (the same constants the request facade uses). */
export const GOAL_CAMPAIGN_UNSENT_RETRY_BACKOFF_MS: readonly number[] = [30_000, 120_000, 300_000, 600_000];
export const GOAL_CAMPAIGN_INFRA_RESTARTS_PER_CAMPAIGN = 10;
/** JV-C3: v2 caps: 2 per shard; per table max(10, 5% of the runs) (360 runs -> 18). */
export const GOAL_CAMPAIGN_INFRA_RESTARTS_V2_PER_SHARD = 2;
export const goalCampaignInfraRestartsV2PerCampaign = (runs: number) => Math.max(10, Math.ceil(runs * 5 / 100));
/** JV-C4 (owner decision 2026-11-22): up to 2% of the runs (360 -> 7) may end UNKNOWN in their paid stage and are recorded
 * as empty "unknown-trial" cells, costed at their bound; the table goes on. One more UNKNOWN stops the table. */
export interface GoalCampaignUnknownTrialRule { readonly schema: "goal-campaign-unknown-trials-v1" | "goal-campaign-unknown-trials-v2"; readonly max: number }
export const goalCampaignUnknownTrialMax = (runs: number) => Math.floor(runs * 2 / 100);
/** LA (owner decision 2026-11-25, a8): the amended allowance K = 5% of the runs, rounded up (360 -> 18). Reached ONLY by a
 * journaled rules-amendment of a paused table on a continuation consent (never sealed by a new campaign). */
export const goalCampaignUnknownTrialMaxV2 = (runs: number) => Math.ceil(runs * 5 / 100);
export const GOAL_CAMPAIGN_UNKNOWN_TRIALS_V2_REASON = "owner decision 2026-11-25";
export interface GoalCampaignInfraRestart {
	readonly goalRunId?: string; readonly startedAt?: number; readonly endedAt: number; readonly chargedMicros: number;
	readonly preStartStopSeq?: number;
	/** KB (v3): the next attempt of this trial starts no earlier than this (endedAt + the sealed backoff). */
	readonly notBefore?: number;
}
export interface GoalCampaignBinding {
	readonly schema: "goal-campaign-binding-v1"; readonly tableSha256: string; readonly shardListSha256: string; readonly runs: number;
	readonly perRunCeiling: number; readonly stopLineMicros: number; readonly pin: string; readonly launchFactsSha256: string;
	readonly costSha256: string | null;
	readonly codeTools?: GoalCampaignCodeTools;
	readonly approvalSha256?: string;
	readonly signIn?: string;
	readonly infraRestart?: GoalCampaignInfraRestartRule;
	/** JV-C4: sealed unknown-trial allowance; absent = every UNKNOWN stops (older consents). */
	readonly unknownTrials?: GoalCampaignUnknownTrialRule;
	/** JL: up to this many Goal runs at once (present only when > 1; absent = one at a time, as every older consent). */
	readonly concurrency?: number;
	/** JL: worst-case cost bound of ONE run still going (the estimate's most expensive run at its worst), counted for every
	 * in-flight run in the stop-line check before each start. Present exactly when concurrency is. */
	readonly inFlightBoundMicros?: number;
	/** JP: worker k of n (sealed disjoint partition); with it, inFlightBoundMicros is present (the shared stop-line bound). */
	readonly partition?: GoalCampaignPartition;
	/** KP: see GoalCampaignTerms.reclassified. */
	readonly reclassified?: GoalCampaignReclassification;
	readonly preStartRelease?: GoalCampaignPreStartRelease;
	readonly interruptedReleaseStopSeq?: number;
	readonly restartReleaseStopSeq?: number;
	/** LD: see GoalCampaignTerms.unknownBound. */
	readonly unknownBound?: GoalCampaignUnknownBoundRule;
}
export const GOAL_CAMPAIGN_MAX_CONCURRENCY = 8;
export type GoalCampaignRunStatus = "pending" | "starting" | "running" | "paused" | "achieved" | "not-achieved" | "format-failure"
	| "unknown" | "infrastructure" | "refused-drift" | "interrupted"
	/** JK: journal / step only (never a ledger run status): the run failed in Goal setup before its paid lane; shard restarts. */
	| "infra-failed"
	/** JV-C4: an UNKNOWN run admitted under the sealed unknown-trial allowance: an empty cell, costed at its bound; not stopping. */
	| "unknown-trial";
export interface GoalCampaignRunEntry {
	readonly index: number; status: GoalCampaignRunStatus; goalRunId?: string; requests?: number; settledCostMicros?: number;
	startedAt?: number; endedAt?: number;
	/** Partition admission generation; absent on legacy starting records (which remain ambiguous). */
	admission?: { readonly id: string; readonly held: "running" | "paused" };
	/** JK: earlier Goal runs of this shard that were infra-failed under the sealed rule (oldest first). */
	restarts?: GoalCampaignInfraRestart[];
}
export type GoalCampaignState = "running" | "paused" | "stopped" | "complete";
export type GoalCampaignStopReason = "drift" | "unknown" | "infrastructure" | "stop-line" | "cancelled" | "interrupted" | "tampered"
	/** IZ-N1: a continuation consent replaced this campaign; only its successor may go on. */
	| "superseded"
	/** IZ-N1: the next shard was already started by another campaign of the same table; it never starts again. */
	| "already-run"
	/** JP: another worker of this table stopped (UNKNOWN, drift, tamper, ...) and wrote a table stop: no new run starts. */
	| "table-stopped" | "cleanup-unconfirmed";
export interface GoalCampaignLedger {
	readonly schema: "goal-campaign-ledger-v1"; readonly campaignId: string; readonly bindingSha256: string;
	readonly stopLineMicros: number; readonly perRunCeiling: number; readonly expectedRunMs: number | null;
	state: GoalCampaignState; stopReason?: GoalCampaignStopReason; settledCostMicros: number; updatedAt: number;
	/** IZ: why a run could not start (the launch refusal text), so a stop is never silent. */
	stopDetail?: string;
	/** JL: the consented concurrency (present only when > 1; display only, the binding is authoritative). */
	readonly concurrency?: number;
	/** JP: the consented partition (display + decision; verified equal to the binding's on every reopen). */
	readonly partition?: GoalCampaignPartition;
	readonly runs: GoalCampaignRunEntry[];
}
export interface GoalCampaignControl { readonly pause: boolean; readonly cancel: boolean }
export interface GoalCampaignConsentRecord {
	readonly schema: "goal-campaign-consent-v1"; readonly campaignId: string; readonly binding: GoalCampaignBinding;
	readonly bindingSha256: string; readonly consentedAt: number; readonly planPath: string;
	/** IU: a new consent after drift continues this earlier campaign's ledger (same table and shard list only). */
	readonly continues?: string;
	/** LF: cannot run until the predecessor's fork transaction commits. */
	readonly partitionFork?: true;
	/** A continuation child is inert until its source's publication commits. */
	readonly continuationPublication?: true;
}
export type GoalCampaignDecision =
	| { readonly kind: "start"; readonly index: number }
	| { readonly kind: "observe"; readonly index: number }
	| { readonly kind: "resume-run"; readonly index: number }
	| { readonly kind: "paused" }
	/** KB (v3): every startable run of this worker waits for its infra-restart backoff (nothing else to start now). */
	| { readonly kind: "waiting"; readonly index: number; readonly until: number; readonly settlement?: true; readonly publication?: true; readonly publicationCampaignId?: string; readonly liveRun?: true }
	| { readonly kind: "needs-consent"; readonly reason: "drift" }
	| { readonly kind: "stopped"; readonly reason: GoalCampaignStopReason }
	| { readonly kind: "complete" };
export type GoalCampaignStepResult = GoalCampaignDecision | { readonly kind: "ran"; readonly index: number; readonly status: GoalCampaignRunStatus };
export interface GoalCampaignRunOutcome {
	readonly status: "achieved" | "not-achieved" | "format-failure" | "unknown" | "infrastructure" | "interrupted";
	readonly requests: number | null; readonly settledCostMicros: number | null;
	readonly cleanupUnconfirmed?: true;
	/** JK: the Goal run's own records show it failed in Goal setup before its paid lane started (no paid frame sent). */
	readonly orchestrationOnly?: boolean;
	/** KI: the recovery inventory cannot yet rule out a separate successor. */
	readonly interruptedProofRetry?: true;
	/** JV-C3: the run's goal-paid-unknown evidence shows every failed paid frame provably unbilled (v2 restart rule only). */
	readonly paidUnbilled?: boolean;
	/** JV-C3: cost of the run's paid frames that are known (charged on top of the v2 restart charge). */
	readonly knownPaidMicros?: number;
	/** KF: the run's only failure is Goal requests that provably never left the process (every Goal-stage request receipt
	 * has observed sentCount 0; no paid lane state); v4 rule only. */
	readonly unsentOnly?: boolean;
	/** LA: the run record still says running, but no supervisor holds it (no live lease), no task of it has a live process,
	 * and this Pi process did not admit it (e.g. after a reboot): it can never finish; it is UNKNOWN (bounded by KQ). */
	readonly orphaned?: true;
	/** LD: the bound the same records give under the superseded KQ rule (every observed send at the worst price, uncapped);
	 * only a cell RECORDED under that rule may still carry it (verify), until the bound-rule amendment re-bounds it. */
	readonly legacyBoundMicros?: number;
}
export type GoalCampaignRunObservation = GoalCampaignRunOutcome | { readonly status: "running" } | null;
/** Runtime adapter: each start is a normal Goal run (exclusive launch, pin re-verify, live ceiling, UNKNOWN/no retry). */
export interface GoalCampaignRunPort {
	/** Binding digest recomputed NOW from the plan files, the pin and the launch facts. */
	currentBindingSha256(): Promise<string>;
	start(shard: GoalCampaignShard, authority: { readonly campaignId: string; readonly bindingSha256: string; readonly index: number;
		readonly attempt?: number; readonly signal?: AbortSignal }): Promise<string>;
	/** v2: validate only AFTER durably attaching the ID returned by start. */
	validateStarted?(shard: GoalCampaignShard, goalRunId: string): Promise<void>;
	/** v2: cancel a newly handed-off run if durable cancel won the starting race. */
	cancel?(goalRunId: string): Promise<void>;
	wait(goalRunId: string): Promise<GoalCampaignRunOutcome>;
	/** After restart: the run's outcome, a live run to be observed again, or null when unreadable. */
	observe(goalRunId: string): Promise<GoalCampaignRunObservation>;
	/** For a serial run reattached by observation, enforce the same cancellation/deadline as wait. */
	checkObservedLiveRun?(goalRunId: string): Promise<GoalCampaignRunOutcome | undefined>;
	/** KB: wait up to ms during an infra-restart backoff (throws GoalCampaignDetachedError when the session ends). */
	idle?(ms: number): Promise<void>;
	/** Existing same-ID resume; the host must route permission publication and task reset through the gate before scheduling. */
	resumeInPlace(goalRunId: string, commitReset: (reset: () => Promise<void>) => Promise<void>): Promise<boolean>;
}
export interface GoalCampaignStore {
	readonly dir: string; readonly campaignId: string; readonly consent: GoalCampaignConsentRecord; readonly shards: readonly GoalCampaignShard[];
	readLedger(): Promise<GoalCampaignLedger>;
	writeLedger(ledger: GoalCampaignLedger): Promise<void>;
	readControl(): Promise<GoalCampaignControl>;
	requestControl(action: "pause" | "cancel" | "resume"): Promise<GoalCampaignControlReport>;
}

interface GoalCampaignControlReport {
	readonly inventoryUnreadable?: true;
	readonly successionUnreadable?: true;
	readonly going: readonly string[];
	readonly approvedStarting: readonly number[];
	readonly releaseHeld: boolean;
}

const HEX = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/u;
const CAMPAIGN_ID = /^campaign-[a-z0-9.-]{1,64}-[0-9a-f]{12}$/u;
const cwdOf = (store: GoalCampaignStore): string => dirname(dirname(dirname(store.dir)));
const sha = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown, min = 0): value is number => Number.isSafeInteger(value) && (value as number) >= min;
const refuse = (detail: string): never => { throw new Error(`Campaign refused: ${detail}`); };
/** Paid campaigns run only the default (whole-body) context guard. usage-delta-v1 is retired (its lane hook trusted the frame
 * figure); usage-delta-v2 bounds each provider body but is not a verified provider-token count (review r2), so it is refused
 * for paid starts until such a count exists. Read-only verification and status stay available. */
export function goalCampaignContextEstimateRefusal(limits?: { readonly contextEstimate?: string }): string | null {
	const estimate = limits?.contextEstimate;
	if (estimate === undefined) return null;
	return estimate === SCIENCE_CODE_TOOLS_USAGE_DELTA ? "context estimate usage-delta-v1 is retired: its lane hook did not bound the provider body"
		: estimate === SCIENCE_CODE_TOOLS_USAGE_DELTA_V2 ? "context estimate usage-delta-v2 is not a verified provider-token bound; paid campaigns refuse it"
		: `unknown context estimate ${JSON.stringify(estimate).slice(0, 40)}`;
}
const usd = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.ceil(value * 1_000_000) : refuse("cost estimate invalid"));

function canonical(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	const object = value as Record<string, unknown>;
	return `{${Object.keys(object).filter((key) => object[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
}

/** A plan-relative path that stays inside the plan directory. */
function inside(root: string, path: unknown): string {
	if (typeof path !== "string" || !path || path.includes("\0") || path.startsWith("/")) return refuse("shard path invalid");
	const full = resolve(root, path);
	if (!full.startsWith(root + sep)) refuse("shard path escapes the plan directory");
	return full;
}

/** IX-L5: the same containment after symlinks are resolved (a link out of the plan directory is refused, not only hashed). */
async function insideReal(root: string, path: unknown): Promise<string> {
	const full = inside(root, path);
	const [realRoot, realFull] = await Promise.all([realpath(root), realpath(full)]);
	if (!realFull.startsWith(realRoot + sep)) refuse("shard path escapes the plan directory (symlink)");
	return full;
}

async function pinnedFile(root: string, ref: unknown, what: string): Promise<{ path: string; sha256: string; bytes: Buffer }> {
	if (!isRecord(ref) || typeof ref.sha256 !== "string" || !HEX.test(ref.sha256)) return refuse(`${what} pin missing`);
	const bytes = await readFile(await insideReal(root, ref.path));
	const actual = sha(bytes);
	if (actual !== ref.sha256) refuse(`${what} sha256 drift`);
	return { path: String(ref.path), sha256: actual, bytes };
}

/** Work models of a sealed definition's default execution profile (lenient: a non-JSON definition names none). */
function definitionRoleModels(bytes: Buffer): string[] {
	try {
		const spec: unknown = JSON.parse(bytes.toString("utf8"));
		if (!isRecord(spec) || typeof spec.defaultExecutionProfile !== "string" || !isRecord(spec.executionProfiles)) return [];
		const profile = spec.executionProfiles[spec.defaultExecutionProfile];
		return isRecord(profile) ? Object.values(profile).filter(isRecord).map((slot) => slot.model).filter((m): m is string => typeof m === "string") : [];
	} catch { return []; }
}

/** A9: the answer-text retention a sealed shard definition declares (null = none or not a Goal definition). */
function definitionAnswerRetention(bytes: Buffer): string | null {
	try {
		const spec: unknown = JSON.parse(bytes.toString("utf8"));
		const plan = isRecord(spec) && isRecord(spec.goal) && isRecord(spec.goal.authority) && isRecord(spec.goal.authority.execution)
			? spec.goal.authority.execution.requestPlan : undefined;
		return isRecord(plan) && Object.hasOwn(plan, "kind") ? "non-legacy-request-plan"
			: isRecord(plan) && typeof plan.answerTextRetention === "string" ? plan.answerTextRetention : null;
	} catch { return null; }
}

/** Reads and re-verifies a sealed shard plan: table digest, table/plan shard agreement in sealed order, every pinned file. */
export async function readGoalCampaignPlan(planPath: string): Promise<GoalCampaignPlan> {
	const path = resolve(planPath), root = dirname(path);
	const raw: unknown = JSON.parse(await readFile(path, "utf8"));
	if (isRecord(raw) && raw.schema === "science-shard-plan-v2") return readGoalCampaignCodeToolsPlan(path, root, raw);
	if (!isRecord(raw) || raw.schema !== "science-shard-plan-v1" || !isRecord(raw.table) || !Array.isArray(raw.shards)) return refuse("not a science shard plan");
	// The generator stores the sealed table without its shard list plus `tableShards` (parallel-it gen-shard-plan.mjs:145-151).
	const table = (raw.table.shards === undefined && Array.isArray(raw.tableShards) ? { ...raw.table, shards: raw.tableShards } : raw.table) as unknown as ScienceShardTable;
	if (table.ok !== true || table.schema !== "science-shard-table-v1" || !Array.isArray(table.shards) || !verifyScienceShardTable(table)
		|| raw.tableSha256 !== table.tableSha256) return refuse("table digest mismatch");
	if (table.runUnit !== "trial" || !SAFE_ID.test(table.tableId)) refuse("table must be a sealed trial-unit table");
	if (raw.shards.length !== table.shards.length) refuse("shard count differs from the table");
	const shards: GoalCampaignShard[] = [];
	const roleModels = new Set<string>();
	for (let i = 0; i < table.shards.length; i++) {
		const sealed = table.shards[i]!, entry = raw.shards[i];
		if (!isRecord(entry) || entry.index !== sealed.index || sealed.index !== i + 1) refuse(`shard ${i + 1} order/index drift`);
		const s = entry as Record<string, unknown>, profile = isRecord(s.profile) ? s.profile : {};
		const tableProfile = table.profiles.find((p) => p.id === sealed.profileId);
		if (s.repetition !== sealed.repetition || s.seed !== sealed.seed || s.approvalId !== sealed.approvalId || profile.id !== sealed.profileId
			|| !tableProfile || profile.model !== tableProfile.model || profile.effort !== tableProfile.effort
			|| s.paidFrames !== sealed.plannedPaidRequests || s.taskId !== sealed.taskId || s.structure !== sealed.structure
			|| typeof s.planSha256 !== "string" || !HEX.test(s.planSha256)) refuse(`shard ${sealed.index} differs from the sealed table`);
		const definition = await pinnedFile(root, s.goalDefinition, `shard ${sealed.index} definition`);
		const nativePlan = await pinnedFile(root, s.nativePlan, `shard ${sealed.index} native plan`);
		const oracle = await pinnedFile(root, s.oracleTest, `shard ${sealed.index} oracle test`);
		for (const model of definitionRoleModels(definition.bytes)) roleModels.add(model);
		// A9 review T3: the consent shows the TABLE's answer retention; every shard must seal the same value in its request plan.
		if (definitionAnswerRetention(definition.bytes) !== (table.answerTextRetention ?? null))
			refuse(`shard ${sealed.index} answer retention differs from the table`);
		shards.push({ index: sealed.index, repetition: sealed.repetition, seed: sealed.seed, approvalId: sealed.approvalId,
			profileId: sealed.profileId, provider: tableProfile!.provider, model: tableProfile!.model, effort: tableProfile!.effort, taskId: sealed.taskId!, structure: sealed.structure!,
			paidFrames: sealed.plannedPaidRequests, planSha256: s.planSha256 as string,
			definitionPath: definition.path, definitionSha256: definition.sha256, nativePlanSha256: nativePlan.sha256, oracleSha256: oracle.sha256 });
	}
	const perRunCeiling = table.perRunRequestCeiling;
	if (isRecord(raw.parameters) && raw.parameters.perRunRequestCeiling !== perRunCeiling) refuse("per-run ceiling differs from the table");
	// JL: the sealed campaign concurrency (absent = 1, one run at a time).
	const concurrencyRaw: unknown = isRecord(raw.parameters) && raw.parameters.campaignConcurrency !== undefined ? raw.parameters.campaignConcurrency : 1;
	// JP (parent decision): in-process concurrency above 1 is DISABLED (host main-thread stalls, parallel-jo). Parallel science
	// campaigns run as separate Pi processes over a sealed partition (--worker k/n); a plan may only seal concurrency 1.
	const concurrency = concurrencyRaw === 1 ? 1 : 0;
	if (concurrency === 0) refuse("in-process campaign concurrency above 1 is disabled; run separate Pi processes with --worker k/n instead");
	const shardListSha256 = sha(canonical(shards.map((s) => [s.index, s.repetition, s.seed, s.approvalId, s.profileId, s.model, s.effort,
		s.taskId, s.structure, s.paidFrames, s.planSha256, s.definitionSha256, s.nativePlanSha256, s.oracleSha256])));
	return { planPath: path, tableId: table.tableId, tableSha256: table.tableSha256, shardListSha256, runs: shards.length, perRunCeiling,
		paidRequests: table.totals.paidRequests, models: [...new Set(table.profiles.map((p) => p.model))],
		efforts: [...new Set(table.profiles.map((p) => p.effort))], tasks: [...table.taskIds], structures: [...table.structures],
		repetitions: table.repetitions, shards, cost: await readCost(join(root, "COST-ESTIMATE.json"), shards), roleModels: [...roleModels].sort(),
		...(concurrency > 1 ? { concurrency } : {}),
		...(table.refusalOutcomeRule === "trial-provider-refusal-v1" ? { refusalOutcomeRule: table.refusalOutcomeRule } : {}),
		...(table.answerTextRetention === "goal-paid-text-v1" ? { answerTextRetention: table.answerTextRetention } : {}) };
}

/** Consumed v2 plans are still readable for evidence scoring, not executable under earlier approval records. */
export async function readGoalCampaignCodeToolsScoringPlan(planPath: string): Promise<GoalCampaignPlan> {
	const path = resolve(planPath), raw: unknown = JSON.parse(await readFile(path, 'utf8'));
	if (!isRecord(raw) || raw.schema !== 'science-shard-plan-v2') return refuse('not a code-tools plan');
	return readGoalCampaignCodeToolsPlan(path, dirname(path), raw, true);
}

async function readGoalCampaignCodeToolsPlan(path: string, root: string, raw: Record<string, unknown>, historicalScoring = false): Promise<GoalCampaignPlan> {
	const table = raw.table;
	if (!verifyScienceCodeToolsShardTableV2(table) || raw.tableSha256 !== table.tableSha256 || table.perRunRequestCeiling > scienceCodeToolsRequestCeiling(table.limits)
		|| !Array.isArray(raw.shards) || raw.shards.length !== table.shards.length || (raw.parameters !== undefined &&
			(!isRecord(raw.parameters) || raw.parameters.perRunRequestCeiling !== table.perRunRequestCeiling || (raw.parameters.campaignConcurrency ?? 1) !== 1)))
		return refuse("code-tools table digest, count or ceilings differ");
	const qualifications = new Map<string, string>();
	for (const { model } of table.profiles) {
		if (qualifications.has(model) || (raw.qualifications === undefined && raw.qualification === undefined)) continue;
		const pin = isCodeToolsAnthropicModel(model) ? CODE_TOOLS_QUALIFICATION_PINS[model] : undefined;
		if (!pin || !isCodeToolsAnthropicModel(model)) return refuse(`code-tools qualification not reviewed/allowlisted: ${model}`);
		const ref = isRecord(raw.qualifications) ? raw.qualifications[model] : raw.qualification;
		if (!isRecord(ref) || ref.path !== basename(pin.path) || ref.sha256 !== pin.sha256) return refuse(`code-tools qualification pin differs: ${model}`);
		const copy = await pinnedFile(root, ref, `code-tools qualification ${model}`);
		if (await realpath(inside(root, copy.path)) !== inside(root, copy.path)) return refuse('code-tools qualification path alias');
		qualifications.set(model, verifyCodeToolsQualificationDocument(copy.bytes, model).sha256);
	}
	const shards: GoalCampaignShard[] = [], roleModels = new Set<string>(), roleModelEfforts = new Set<string>();
	let tableWorstMicros = 0, maxRunWorstMicros = 0;
	for (const sealed of table.shards) {
		const entry: unknown = raw.shards[sealed.index - 1];
		if (!isRecord(entry) || entry.index !== sealed.index || entry.repetition !== sealed.repetition || entry.seed !== sealed.seed
			|| entry.approvalId !== sealed.approvalId || entry.profileId !== sealed.profileId || entry.taskId !== sealed.taskId
			|| entry.structure !== sealed.structure || entry.maxModelTurns !== sealed.maxModelTurns || entry.toolSlots !== sealed.toolSlots
			|| entry.roleFrames !== sealed.roleFrames || Object.hasOwn(entry, "paidFrames")) return refuse("code-tools shard fields differ from the table");
		const def = await pinnedFile(root, entry.goalDefinition, "code-tools definition");
		const native = await pinnedFile(root, entry.nativePlan, "code-tools native plan");
		const oracle = await pinnedFile(root, entry.oracleTest, "code-tools oracle");
		const pack = await pinnedFile(root, entry.packet, "code-tools packet");
		const schema = await pinnedFile(root, entry.answerSchema, "code-tools answer schema");
		const manifestFile = await pinnedFile(root, entry.candidateManifest, "code-tools candidate manifest");
		const runner = historicalScoring && entry.nativeRunner === undefined ? undefined
			: await pinnedFile(root, entry.nativeRunner, "code-tools native runner");
		for (const file of [def, native, oracle, pack, schema, manifestFile, runner]) {
			if (!file) continue;
			goalWorkspacePathCheck(file.path);
			if (await realpath(inside(root, file.path)) !== inside(root, file.path)) return refuse('code-tools input path alias');
		}
		const definition = parseGoalWorkflowSpec(goalWorkflowInput(def.bytes.toString("utf8")));
		const authority = definition.goal.authority.execution, decl = authority?.requestPlan;
		if (!authority || !decl || !("kind" in decl) || !decl.host || !definition.goal.authority.allowedEffects.includes("request-benchmark")
			|| decl.goalHeadroomRequests !== table.orchestrationReserve) return refuse("code-tools definition binding missing");
		const task = table.tasks.find(t => t.id === sealed.taskId)!;
		const verifier = definition.goal.criteria[0]?.verifier;
		const config = verifier?.kind === 'deterministic' && isRecord(verifier.config) ? verifier.config : null;
		if (authority.planPath !== native.path || authority.offlineTestPath !== oracle.path || (runner && authority.runnerPath !== runner.path)
			|| task.packetPath !== pack.path || task.answerSchemaPath !== schema.path || decl.host.manifestPath !== manifestFile.path
			|| (isCodeToolsLiveSpec(decl.host) && (definition.goal.criteria.length !== 1 || verifier?.kind !== 'deterministic' || verifier.target !== 'candidate'
				|| verifier.producerId !== 'command-exit-v1' || config?.cwd !== undefined
				|| canonical(config?.argv ?? null) !== canonical(['/usr/bin/python3', '-I', '-S', oracle.path]))))
			// r4 S1: the oracle runs in isolated mode (-I: no script directory, cwd or user site on sys.path; -S: no site),
			// so no unpinned module in the verifier copy can shadow the standard library it imports.
			return refuse('code-tools definition plan, oracle or verifier argv input path differs from shard pins');
		const pin = ({ path, sha256 }: { path: string; sha256: string }) => Object.freeze({ path, sha256 });
		const inputs = Object.freeze({ nativePlan: pin(native), oracle: pin(oracle), oracleData: Object.freeze([...(runner ? [runner] : []), pack, schema, manifestFile].map(pin)) });
		const compiled = compileScienceCodeToolsShardPlanV2(table, sealed.index, [
			{ path: task.packetPath, bytes: pack.bytes, sha256: pack.sha256 }, { path: task.answerSchemaPath, bytes: schema.bytes, sha256: schema.sha256 },
		], { requestLimit: table.perRunRequestCeiling, requestsUsed: 0, generationsUsed: 0, generationLimit: decl.generationLimit,
			goalHeadroomRequests: decl.goalHeadroomRequests, plannedGenerations: decl.plannedGenerations });
		if (!compiled.ok || compiled.planSha256 !== entry.planSha256) return refuse("code-tools shard plan digest differs");
		const host = qualifyCodeToolsDefinition(authority, compiled, definition.goal.limits?.requests ?? undefined);
		if (isCodeToolsLiveSpec(host) && (host.qualification.model !== compiled.profile.model || host.qualification.sha256 !== qualifications.get(compiled.profile.model)))
			return refuse('code-tools shard qualification does not match its model and document');
		const manifest = parseCodeToolsManifest(manifestFile.bytes, task.candidateManifestSha256);
		const nativePlan = parseGoalCampaignNativePlan(goalWorkflowInput(native.bytes.toString("utf8")));
		qualifyCodeToolsNativePlan(nativePlan, authority, compiled, manifest);
		// Inputs may be W (allowedPaths) or read-only R (referencePaths), as the execution plan's W/R scope check allows.
		// The large candidate tree must be R: writable scope is observed byte-for-byte and is bounded by the Goal JSON limit.
		const admittedInputs = new Set([...definition.goal.authority.allowedPaths, ...(definition.goal.authority.referencePaths ?? [])]);
		if (nativePlan.declaration.campaign.inputPaths.some(p => !admittedInputs.has(p)))
			return refuse("code-tools native input outside admitted scope");
		const price = codeToolsPrice(compiled, compiled.structure, host);
		tableWorstMicros += price.runWorstMicros; maxRunWorstMicros = Math.max(maxRunWorstMicros, price.runWorstMicros);
		if (!Number.isSafeInteger(tableWorstMicros)) return refuse("code-tools price overflow");
		for (const model of definitionRoleModels(def.bytes)) roleModels.add(model);
		for (const slot of Object.values(definition.executionProfiles?.[definition.defaultExecutionProfile ?? ''] ?? {}))
			if (slot.model) roleModelEfforts.add(`${slot.model} (${slot.thinking ?? 'default'})`);
		const { provider, model, effort } = compiled.profile;
		shards.push({ index: sealed.index, repetition: sealed.repetition, seed: sealed.seed, approvalId: sealed.approvalId,
			profileId: sealed.profileId, provider, model, effort, taskId: task.id, structure: sealed.structure, planSha256: compiled.planSha256,
			definitionPath: def.path, definitionSha256: def.sha256, nativePlanSha256: native.sha256, oracleSha256: oracle.sha256,
			codeTools: { roleFrames: sealed.roleFrames, toolSlots: sealed.toolSlots, maxModelTurns: sealed.maxModelTurns,
				host, definitionHash: goalHash(definition), imageId: authority.imageId, manifestSha256: manifestFile.sha256, price, jobTimeoutMs: authority.limits.jobTimeoutMs, inputs } });
	}
	const { kind, limits, resultRule, retentionRule } = table, { roleFrames, toolSlots, maxModelTurns } = table.totals;
	let expected: GoalCampaignCodeTools['expected'];
	if (raw.costEstimate !== undefined) {
		const file = await pinnedFile(root, raw.costEstimate, 'code-tools cost scenario');
		const scenario: unknown = JSON.parse(file.bytes.toString('utf8'));
		if (file.path !== 'COST-ESTIMATE.json' || !isRecord(scenario) || scenario.runs !== shards.length || !isRecord(scenario.expected)
			|| typeof scenario.expected.basis !== 'string' || scenario.expected.basis.length > 640) return refuse('code-tools cost scenario invalid');
		const lowMicros = usd(scenario.expected.lowUsd), highMicros = usd(scenario.expected.totalUsd);
		if (highMicros < lowMicros) return refuse('code-tools cost scenario order');
		expected = { lowMicros, highMicros, basis: scenario.expected.basis, sha256: file.sha256 };
	}
	const shardListSha256 = codeToolsShardListSha256(shards, expected);
	return { planPath: path, tableId: table.tableId, tableSha256: table.tableSha256, shardListSha256, runs: shards.length,
		perRunCeiling: table.perRunRequestCeiling, paidRequests: maxModelTurns, models: [...new Set(table.profiles.map(p => p.model))],
		efforts: [...new Set(table.profiles.map(p => p.effort))], tasks: table.tasks.map(t => t.id), structures: [...table.structures],
		repetitions: table.repetitions, shards, cost: null, roleModels: [...roleModels].sort(), roleModelEfforts: [...roleModelEfforts].sort(),
		codeTools: { kind, limits, resultRule, retentionRule, roleFrames, toolSlots, maxModelTurns, tableWorstMicros, maxRunWorstMicros, ...(expected ? { expected } : {}) } };
}

function codeToolsShardListSha256(shards: readonly GoalCampaignShard[], expected?: GoalCampaignCodeTools['expected']): string {
	return sha(canonical({ schema: 'code-tools-shard-pins-v2', shards, expected }));
}

export function assertGoalCampaignCodeToolsApproval(plan: GoalCampaignPlan, workspace: string): string {
	if (!plan.codeTools || !goalCampaignCodeToolsQualified(plan.shards)) return refuse("code-tools paid campaigns are disabled");
	if (codeToolsShardListSha256(plan.shards, plan.codeTools.expected) !== plan.shardListSha256) return refuse("code-tools shard-list digest differs");
	return assertCodeToolsOwnerApproval(plan, workspace);
}

function formatGoalCampaignCodeToolsConsent(plan: GoalCampaignPlan, bindingSha256: string, terms: GoalCampaignTerms, width: number): string {
	const v2 = plan.codeTools!, seen = new Set<string>(), live = goalCampaignCodeToolsQualified(plan.shards);
	const lines = [live ? "Run this code-tools campaign (paid, qualified binding)" : "Review this code-tools campaign (offline only)",
		`Table ${plan.tableId}; ${plan.runs} serial trials; ${plan.perRunCeiling} Root requests per trial including Goal work.`,
		`Table SHA-256: ${plan.tableSha256}; shard list SHA-256: ${plan.shardListSha256}.`,
		`Owner approval record SHA-256: ${terms.approvalSha256 ?? 'not supplied (review only)'}.`,
		`Session pin: ${terms.pin}; sign-in: ${terms.signIn ?? 'not recorded'}; launch facts SHA-256: ${terms.launchFactsSha256}.`,
		`Goal work models and effort: ${plan.roleModelEfforts?.join(', ') || 'not declared'}.`,
		`${v2.roleFrames} role frames, at most ${v2.maxModelTurns} model turns and ${v2.toolSlots} tool slots across the table.`,
		'Costs are scenario estimates, not quotes, invoices or payment caps.',
		...(v2.expected ? [`Expected scenario ${formatCostCap(v2.expected.lowMicros)}–${formatCostCap(v2.expected.highMicros)}. ${v2.expected.basis}`] : []),
		`Worst scenario ${formatCostCap(v2.tableWorstMicros)} across the table; largest shard scenario ${formatCostCap(v2.maxRunWorstMicros)} including Goal work.`,
		`Stop line ${formatCostCap(terms.stopLineMicros)} gates only the next shard, not in-flight spend.`];
	for (const s of plan.shards) {
		const c = s.codeTools!, key = canonical([s.profileId, s.taskId, s.structure, c.host, c.jobTimeoutMs]);
		if (seen.has(key)) continue;
		seen.add(key);
		lines.push("", `${s.taskId} / ${s.structure} / ${s.provider}/${s.model} (${s.effort}), deadline ${c.jobTimeoutMs} ms.`,
			...(v2.limits.toolBudget === 100 ? [`Campaign watchdog: ${c.jobTimeoutMs + SCIENCE_CODE_TOOLS_WATCHDOG_GRACE_MS} ms per shard (includes Goal work and cleanup margin). Neither deadline guarantees all turns can run.`] : []),
			...codeToolsConsentLines({ ...v2, structure: s.structure as ScienceStructure }, c.host));
	}
	lines.push("", live ? `Binding ${bindingSha256.slice(0, 12)}; serial. No campaign/harness retry or restart. An UNKNOWN or unconfirmed cleanup stops the campaign.\nTransport-internal retries are not counted in the SDK stream-call ceiling.`
		: `Binding ${bindingSha256.slice(0, 12)}; paid execution is disabled. This review does not start any run.`);
	return lines.flatMap(line => wrapGoalConsentText(line, width)).join("\n");
}

/** IX-M1: the sign-in identity a set of models needs: the provider-extension pin (package, version, manifest identity,
 * entry, dependencies) and its provenance line, "none" for stock providers, or the refusal. Never reads credentials. */
export function goalCampaignSignIn(models: readonly string[]): string {
	try {
		const pin = resolveGoalProviderExtension([...new Set(models)].sort());
		if (!pin) return "none";
		return `${pin.packageName}@${pin.version} (identity ${pin.manifestSha256.slice(0, 12)}; entry ${pin.entry}; ` +
			`dependencies ${sha(canonical(pin.dependencies ?? null)).slice(0, 12)}; ${describeGoalProviderProvenance([...new Set(models)].sort()) ?? "no provenance"})`;
	} catch (error) {
		return `refused: ${error instanceof Error ? error.message : String(error)}`;
	}
}

/** Every model a campaign run may use: the sealed work models and each shard's paid trial model. */
export function goalCampaignModels(plan: GoalCampaignPlan, pin: string): string[] {
	return [...new Set([...plan.roleModels, ...plan.shards.map((s) => `${s.provider}/${s.model}`), ...(pin.includes("/") ? [pin] : [])])].sort();
}

/** Optional sibling COST-ESTIMATE.json, sealed by sha. Max overshoot = the most expensive single run at its worst. */
async function readCost(path: string, shards: readonly GoalCampaignShard[]): Promise<GoalCampaignCost | null> {
	let bytes: Buffer;
	try { bytes = await readFile(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
	const c: unknown = JSON.parse(bytes.toString("utf8"));
	if (!isRecord(c) || c.schema !== "science-cost-estimate-v1" || c.runs !== shards.length || !isRecord(c.paid) || !isRecord(c.paid.byModel)
		|| !isRecord(c.orchestration) || !isRecord(c.total) || !isRecord(c.time)) return refuse("cost estimate does not match the plan");
	const byModel = c.paid.byModel, orchestrationPerRun = usd(c.orchestration.worstUsd) / shards.length;
	let maxRunWorstMicros = 0;
	for (const shard of shards) {
		const model = byModel[shard.model];
		if (!isRecord(model) || !count(model.paidFrames, 1)) return refuse(`cost estimate lacks ${shard.model}`);
		maxRunWorstMicros = Math.max(maxRunWorstMicros, Math.ceil(shard.paidFrames! * usd(model.consentBoundUsd) / model.paidFrames + orchestrationPerRun));
	}
	const hours = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : refuse("cost time invalid"));
	return { sha256: sha(bytes), expectedMicros: usd(c.total.expectedUsd), worstMicros: usd(c.total.realisticWorstUsd), maxRunWorstMicros,
		expectedHours: hours(c.time.expectedSerialHours), worstHours: hours(c.time.worstSerialHours),
		orchestrationWorstRunMicros: Math.ceil(orchestrationPerRun) };
}

export function goalCampaignBinding(plan: GoalCampaignPlan, terms: GoalCampaignTerms): { binding: GoalCampaignBinding; bindingSha256: string } {
	if (!count(terms.stopLineMicros, 1) || !count(terms.perRunCeiling, 1) || terms.perRunCeiling !== plan.perRunCeiling)
		refuse("stop line / per-run ceiling invalid or different from the plan");
	if (typeof terms.pin !== "string" || !terms.pin.trim() || !HEX.test(terms.launchFactsSha256)) refuse("pin identity / launch facts missing");
	if (plan.codeTools && (terms.infraRestart || terms.unknownTrials || terms.partition || terms.reclassified || terms.unknownBound))
		refuse("code-tools campaigns forbid retry, UNKNOWN continuation and partitions");
	if (plan.codeTools && plan.tableId === 'code-main-07h-01' && terms.stopLineMicros > 60_000_000)
		refuse('the owner-approved main stop line cannot exceed $60');
	if (plan.codeTools && plan.tableId === 'code-main-07h-b100-01' && terms.stopLineMicros > SCIENCE_CODE_TOOLS_B100_STOP_LINE_USD * 1e6)
		refuse(`the B100 main stop line cannot exceed $${SCIENCE_CODE_TOOLS_B100_STOP_LINE_USD}`);
	if (plan.codeTools && plan.tableId === 'code-main-07h-b100-02' && terms.stopLineMicros > SCIENCE_CODE_TOOLS_B100_RERUN_STOP_LINE_USD * 1e6)
		refuse(`the B100 rerun stop line cannot exceed $${SCIENCE_CODE_TOOLS_B100_RERUN_STOP_LINE_USD}`);
	const binding: GoalCampaignBinding = { schema: "goal-campaign-binding-v1", tableSha256: plan.tableSha256, shardListSha256: plan.shardListSha256,
		runs: plan.runs, perRunCeiling: terms.perRunCeiling, stopLineMicros: terms.stopLineMicros, pin: terms.pin,
		launchFactsSha256: terms.launchFactsSha256, costSha256: plan.cost?.sha256 ?? null,
		...(plan.codeTools ? { codeTools: plan.codeTools, ...(terms.approvalSha256 ? { approvalSha256: terms.approvalSha256 } : {}) } : {}),
		...(terms.signIn !== undefined ? { signIn: terms.signIn } : {}),
		...(terms.infraRestart !== undefined ? { infraRestart: sealedInfraRestart(plan, terms.infraRestart) } : {}),
		...(terms.unknownTrials !== undefined ? { unknownTrials: sealedUnknownTrials(plan, terms.unknownTrials) } : {}),
		...goalCampaignConcurrencyBinding(plan), ...goalCampaignPartitionBinding(plan, terms),
		...(terms.reclassified !== undefined ? { reclassified: sealedReclassification(terms) } : {}),
		...(terms.preStartRelease !== undefined ? { preStartRelease: sealedPreStartRelease(terms.preStartRelease, plan.runs) } : {}),
		...(terms.interruptedReleaseStopSeq !== undefined ? { interruptedReleaseStopSeq: terms.interruptedReleaseStopSeq } : {}),
		...(terms.restartReleaseStopSeq !== undefined ? { restartReleaseStopSeq: terms.restartReleaseStopSeq } : {}),
		...(terms.unknownBound !== undefined ? { unknownBound: sealedUnknownBound(terms.unknownBound) } : {}) };
	if (terms.signIn !== undefined && (typeof terms.signIn !== "string" || !terms.signIn)) refuse("sign-in identity invalid");
	if (terms.restartReleaseStopSeq !== undefined && (!count(terms.restartReleaseStopSeq) || !v3plus(binding.infraRestart)))
		return refuse("invalid restart release stop reference");
	if (terms.interruptedReleaseStopSeq !== undefined && (!count(terms.interruptedReleaseStopSeq) || !v4(binding.infraRestart)))
		refuse("an interrupted release needs a valid stop sequence and sealed v4 restart rule");
	return { binding, bindingSha256: sha(canonical(binding)) };
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const cents = (micros: number) => Math.ceil(micros / 10_000) * 10_000;

/** JL: the sealed concurrency of a plan as binding fields: nothing for 1; for N > 1 the concurrency and the in-flight
 * worst-case bound of one run. N > 1 needs a cost estimate (an in-flight run that cannot be bounded is never started). */
function goalCampaignConcurrencyBinding(plan: GoalCampaignPlan): { concurrency?: number; inFlightBoundMicros?: number } {
	const concurrency = plan.concurrency ?? 1;
	if (concurrency <= 1) return {};
	if (!plan.cost) return refuse("campaign concurrency above 1 needs a cost estimate (each run going must be bounded)");
	return { concurrency, inFlightBoundMicros: cents(plan.cost.maxRunWorstMicros) };
}
/** JP: a worker partition as binding fields; the shared stop line needs each run's worst-case bound (a cost estimate). */
function goalCampaignPartitionBinding(plan: GoalCampaignPlan, terms: GoalCampaignTerms): { partition?: GoalCampaignPartition; inFlightBoundMicros?: number } {
	if (terms.partition === undefined) return {};
	const partition = goalCampaignPartition(terms.partition?.worker, terms.partition?.workers);
	if (canonical(partition) !== canonical(terms.partition)) refuse("worker partition invalid");
	if ((plan.concurrency ?? 1) !== 1) refuse("a worker partition runs one run at a time");
	if (!plan.cost) return refuse("a worker partition needs a cost estimate (the shared stop line bounds every run going)");
	if (goalCampaignPartitionRuns(plan.runs, partition) < 1) refuse("this worker's partition has no run");
	return { partition, inFlightBoundMicros: cents(plan.cost.maxRunWorstMicros) };
}
/** JP: how many of `runs` sealed shards a partition owns. */
export function goalCampaignPartitionRuns(runs: number, partition: Pick<GoalCampaignPartition, "worker" | "workers"> | undefined): number {
	let owned = 0;
	for (let index = 1; index <= runs; index++) if (goalCampaignOwns(partition, index)) owned++;
	return owned;
}
/** JL: the consented concurrency of a campaign (1 for every older consent). */
export function goalCampaignConcurrency(binding: Pick<GoalCampaignBinding, "concurrency">): number {
	return count(binding.concurrency, 2) ? binding.concurrency : 1;
}

/** JK: the sealed infra-restart rule of a plan, or null when the plan has no cost estimate (no charge can be fixed). */
export function goalCampaignInfraRestartRule(plan: GoalCampaignPlan): GoalCampaignInfraRestartRule | null {
	if (!plan.cost) return null;
	return { schema: "goal-campaign-infra-restart-v1", perShard: GOAL_CAMPAIGN_INFRA_RESTARTS_PER_SHARD,
		perCampaign: GOAL_CAMPAIGN_INFRA_RESTARTS_PER_CAMPAIGN, chargeMicros: cents(plan.cost.orchestrationWorstRunMicros) };
}
/** JV-C3: the v2 restart rule of a plan (null without a cost estimate). Same charge as v1 (one run's worst orchestration);
 * a v2 restart also charges the run's known paid frames. */
export function goalCampaignInfraRestartRuleV2(plan: GoalCampaignPlan): GoalCampaignInfraRestartRule | null {
	const v1 = goalCampaignInfraRestartRule(plan);
	return v1 && { ...v1, schema: "goal-campaign-infra-restart-v2", perShard: GOAL_CAMPAIGN_INFRA_RESTARTS_V2_PER_SHARD,
		perCampaign: goalCampaignInfraRestartsV2PerCampaign(plan.runs) };
}
/** KB (parent decision A): the v3 restart rule: v2 coverage, 3 per trial, the v2 table cap, a durable backoff before each restart. */
export function goalCampaignInfraRestartRuleV3(plan: GoalCampaignPlan): GoalCampaignInfraRestartRule | null {
	const v2 = goalCampaignInfraRestartRuleV2(plan);
	return v2 && { ...v2, schema: "goal-campaign-infra-restart-v3", perShard: GOAL_CAMPAIGN_INFRA_RESTARTS_V3_PER_SHARD,
		backoffMs: [...GOAL_CAMPAIGN_INFRA_RESTART_V3_BACKOFF_MS] };
}
/** KF: the v4 rule: v3 plus the unsent pre-send re-issue rule (request level) and unsent-only runs as restartable. */
export function goalCampaignInfraRestartRuleV4(plan: GoalCampaignPlan): GoalCampaignInfraRestartRule | null {
	const v3 = goalCampaignInfraRestartRuleV3(plan);
	return v3 && { ...v3, schema: "goal-campaign-infra-restart-v4", unsentPreSendRetry: { backoffMs: [...GOAL_CAMPAIGN_UNSENT_RETRY_BACKOFF_MS] } };
}
/** KB: the digest of a sealed restart rule (rules-amendment old -> new). */
export function goalCampaignRuleSha256(rule: unknown): string { return sha(canonical(rule ?? null)); }
/** JV-C4: the sealed unknown-trial allowance of a plan, or null when it would allow none (or no cost estimate bounds it). */
export function goalCampaignUnknownTrialRule(plan: GoalCampaignPlan): GoalCampaignUnknownTrialRule | null {
	const max = goalCampaignUnknownTrialMax(plan.runs);
	return plan.cost && max >= 1 ? { schema: "goal-campaign-unknown-trials-v1", max } : null;
}
/** LA: the amended (v2) allowance of a plan, or null when the plan has no v1 allowance. */
export function goalCampaignUnknownTrialRuleV2(plan: GoalCampaignPlan): GoalCampaignUnknownTrialRule | null {
	const v1 = goalCampaignUnknownTrialRule(plan);
	return v1 && { schema: "goal-campaign-unknown-trials-v2", max: Math.max(v1.max, goalCampaignUnknownTrialMaxV2(plan.runs)) };
}
function sealedUnknownTrials(plan: GoalCampaignPlan, given: unknown): GoalCampaignUnknownTrialRule {
	const rule = isRecord(given) && given.schema === "goal-campaign-unknown-trials-v2" ? goalCampaignUnknownTrialRuleV2(plan) : goalCampaignUnknownTrialRule(plan);
	if (!rule || canonical(given) !== canonical(rule)) return refuse("unknown-trial rule differs from the sealed rule of this plan");
	return rule;
}
function sealedReclassification(terms: GoalCampaignTerms): GoalCampaignReclassification {
	const r = terms.reclassified as unknown;
	if (!isRecord(r) || r.schema !== "goal-campaign-unknown-trial-reclassification-v1" || !terms.unknownTrials || !count(r.stopSeq)
		|| !count(r.index, 1) || typeof r.goalRunId !== "string" || !SAFE_TASK_ID.test(r.goalRunId) || !count(r.settledCostMicros)
		|| Object.keys(r).length !== 5) return refuse("unknown-trial reclassification invalid (it needs the sealed unknown-trial rule)");
	return { schema: "goal-campaign-unknown-trial-reclassification-v1", stopSeq: r.stopSeq as number, index: r.index as number,
		goalRunId: r.goalRunId, settledCostMicros: r.settledCostMicros as number };
}
function sealedPreStartRelease(r: GoalCampaignPreStartRelease, runs: number): GoalCampaignPreStartRelease {
	if (!isRecord(r) || r.schema !== "goal-campaign-prestart-release-v1" || !count(r.stopSeq) || !count(r.index, 1) || r.index > runs
		|| !count(r.attempt) || !(r.consentSha256 === null || typeof r.consentSha256 === "string" && HEX.test(r.consentSha256))
		|| !(r.orphanRunId === null || typeof r.orphanRunId === "string" && SAFE_TASK_ID.test(r.orphanRunId) && r.consentSha256 !== null)
		|| Object.keys(r).length !== 6) return refuse("pre-start release identity is invalid");
	return r;
}
function sealedInfraRestart(plan: GoalCampaignPlan, given: unknown): GoalCampaignInfraRestartRule {
	const rule = isRecord(given) && given.schema === "goal-campaign-infra-restart-v4" ? goalCampaignInfraRestartRuleV4(plan)
		: isRecord(given) && given.schema === "goal-campaign-infra-restart-v3" ? goalCampaignInfraRestartRuleV3(plan)
		: isRecord(given) && given.schema === "goal-campaign-infra-restart-v2" ? goalCampaignInfraRestartRuleV2(plan) : goalCampaignInfraRestartRule(plan);
	if (!rule || canonical(given) !== canonical(rule)) return refuse("infra-restart rule differs from the sealed rule of this plan");
	// KB: the v3 backoff is decided by the sequential step (one run at a time per worker); in-process concurrency keeps v2.
	if (v3plus(rule) && (plan.concurrency ?? 1) > 1) return refuse("infra-restart v3 needs one run at a time per worker");
	return rule;
}
const n = (value: number) => value.toLocaleString("en-US");
/** Wraps one logical line; continuation lines align under the text (after "• " for bullets). */
function indentWrap(line: string, width: number): string[] {
	if (!line) return [""];
	const lead = /^(\s*(?:• )?)/u.exec(line)![1]!, hang = " ".repeat(lead.length);
	return wrapGoalConsentText(line.slice(lead.length), Math.max(20, width - lead.length)).map((part, i) => `${i ? hang : lead}${part}`);
}
const hoursText = (h: number) => (h >= 48 ? `about ${Math.round(h / 24)} days (${Math.round(h)} h)` : `about ${Math.round(h)} h`);

/** The one consent screen (plain, short; same words and buttons as the Goal consent). */
export function formatGoalCampaignConsent(plan: GoalCampaignPlan, terms: GoalCampaignTerms, width = 100,
	prior: GoalCampaignTablePrior | null = null): string {
	const { binding, bindingSha256 } = goalCampaignBinding(plan, terms);
	if (plan.codeTools) return formatGoalCampaignCodeToolsConsent(plan, bindingSha256, terms, width);
	const cost = plan.cost;
	const overshoot = cost?.maxRunWorstMicros ?? null;
	const parallel = plan.concurrency ?? 1;
	// JP: worker k of n separate Pi processes (each one run at a time) over a sealed disjoint partition; shared stop line.
	const part = terms.partition;
	const ownRuns = part ? goalCampaignPartitionRuns(plan.runs, part) : plan.runs;
	// IZ-N2: what earlier campaigns of this table already started and paid, from the per-table journal (not the ledgers).
	const priorLines = !prior ? [] : !prior.journalOk
		? ["    • The journal of earlier campaigns on this table is damaged: their cost is unknown and this campaign stops before its first run."]
		: prior.started > 0
			? [`    • Earlier campaigns on this table (${prior.campaigns.join(", ")}) already started ${prior.started} run${prior.started === 1 ? "" : "s"}; ` +
				`settled cost ${formatCostCap(prior.settledCostMicros)}${prior.unknownRuns ? `, ${prior.unknownRuns} with unknown cost` : ""} (from the campaign journal). ` +
				"A run already started never starts again; this campaign stops if it reaches one."]
			: [];
	const lines = [
		GOAL_CAMPAIGN_TITLE,
		part ? `  Worker ${part.worker} of ${part.workers}, ${ownRuns} runs: the trials at sealed positions i (0-based) with i mod ${part.workers} = ` +
				`${part.worker - 1} of the ${plan.runs}-run table, one after another in this Pi; ${part.workers - 1} other Pi processes run the other ` +
				`partitions at the same time. Shared stop line across all ${part.workers} workers; timings are measured with ${part.workers} parallel workers. ` +
				"You confirm once; Pi does not ask again."
		: parallel > 1
			? `  ${plan.runs} Goal runs in a fixed sealed order, up to ${parallel} runs at once; timings are measured under concurrency ${parallel}. ` +
				"You confirm once; Pi does not ask again."
			: `  ${plan.runs} Goal runs, one after another, in a fixed sealed order${terms.infraRestart ? " (of first attempts)" : ""}. You confirm once; Pi does not ask again.`,
		"",
		"  What runs",
		`    • Table ${plan.tableId} (sha ${plan.tableSha256.slice(0, 12)}): ${plan.models.length} models × ${plan.efforts.length} efforts, ` +
			`${plan.tasks.length} tasks (${plan.tasks.join(", ")}), ${plan.structures.length} structures (${plan.structures.join(", ")}), ` +
			`${plan.repetitions} repetitions.`,
		`    • Each run is one trial and a normal Goal: up to ${terms.perRunCeiling} requests, with all usual Goal safety checks.`,
		terms.infraRestart && !part && parallel <= 1
			// A9 review C1-LIMIT: both planned counts exclude restarts; a restarted trial is a new Goal run with its own ceiling. Shown
			// only for one serial unpartitioned process: across partitioned workers the table restart cap is not reserved atomically.
			? `    • ${n(plan.paidRequests)} paid requests planned (at most ${n(plan.runs * terms.perRunCeiling)} requests including Goal work), ` +
				`both without restarts. With restarts at most ${n(plan.runs + terms.infraRestart.perCampaign)} runs (up to ` +
				`${terms.infraRestart.perShard + 1} per trial), each with its own ${terms.perRunCeiling}-request ceiling: at most ` +
				`${n((plan.runs + terms.infraRestart.perCampaign) * terms.perRunCeiling)} requests, counted as request-budget slots (one per model call in ` +
				"the paid lane; a reserved call that never sent still uses its slot)."
			: `    • ${n(plan.paidRequests)} paid requests in total (at most ${n(plan.runs * terms.perRunCeiling)} requests including Goal work).`,
		`    • Models: ${plan.models.join(", ")}. Session model: ${terms.pin}.`,
		`    • Sign-in: ${terms.signIn === undefined || terms.signIn === "none" ? "the provider's own (no provider extension)" : terms.signIn}.`,
		"",
		"  Cost",
		cost ? `    • Expected about ${formatCostCap(cost.expectedMicros)}; realistic worst case about ${formatCostCap(cost.worstMicros)}${terms.infraRestart ? " (both without restarts)" : ""}.`
			: "    • No cost estimate was found next to the plan.",
		...priorLines,
		`  ${GOAL_CAMPAIGN_STOP_LINE_TITLE}: ${formatCostCap(terms.stopLineMicros)}`,
		part ? `    • Shared by all ${part.workers} workers of this table. Before every run start, the settled cost of the WHOLE table ` +
				`(every worker, from the table's campaign journal, including Goal work) plus one run's worst case (about ` +
				`${formatCostCap(binding.inFlightBoundMicros ?? 0)}) for each run still going in ANY worker is checked. Once it reaches the stop line, no ` +
				"worker starts a next run. Runs already going finish, each limited by its own request ceiling."
		: parallel > 1
			? `    • Before every run start, settled cost so far (including Goal work) plus one run's worst case (about ${formatCostCap(cents(overshoot ?? 0))}) ` +
				"for each run still going is checked. Once it reaches the stop line, no next run starts. Runs already going finish, each limited by its own request ceiling."
			: "    • Settled cost so far (including Goal work) is checked before every run. Once it reaches the stop line, " +
				"no next run starts. A run already going finishes, limited by its own request ceiling.",
		overshoot === null ? "    • Max overshoot: unknown (no cost estimate)."
			: part ? `    • Max overshoot (estimated from the cost estimate, not enforced in dollars; only the request ceiling is): ` +
					`${part.workers} workers with one run going each, ${part.workers} × about ${formatCostCap(cents(overshoot))} = about ` +
					`${formatCostCap(part.workers * cents(overshoot))}. Total about ${formatCostCap(terms.stopLineMicros + part.workers * cents(overshoot))}.`
			: parallel > 1
				? `    • Max overshoot (estimated from the cost estimate, not enforced in dollars; only the request ceiling is): ` +
					`${parallel} runs going at once, ${parallel} × about ${formatCostCap(cents(overshoot))} = about ${formatCostCap(parallel * cents(overshoot))}. ` +
					`Total about ${formatCostCap(terms.stopLineMicros + parallel * cents(overshoot))}.`
				: `    • Max overshoot (estimated from the cost estimate, not enforced in dollars; only the request ceiling is): ` +
					`one run, about ${formatCostCap(cents(overshoot))}. Total about ${formatCostCap(terms.stopLineMicros + cents(overshoot))} for a run that ends ` +
					"normally. The ledger counts a run that ends UNKNOWN at its known cost plus conservative reservations (its unknown paid requests and " +
					"unsettled Goal work, or a larger fallback when its records are incomplete), so the settled total can be higher; a run whose cost " +
					"cannot be bounded stops the campaign.",
		"",
		"  Stops the whole campaign (no retry)",
		terms.infraRestart || terms.unknownTrials
			? "    • A run ends UNKNOWN (unless the restart or unknown-trial rules below apply; they are checked in that order), an infrastructure " +
				"failure, or the plan, pin, sign-in or launch setup changed."
			: "    • A run ends UNKNOWN, an infrastructure failure, or the plan, pin, sign-in or launch setup changed.",
		...(part ? [`    • Any of these in ANY of the ${part.workers} workers stops every worker from starting a new run (a table stop in the ` +
			"table's journal, checked before every start); runs already going finish."] : []),
		...(terms.infraRestart ? [`    • One fixed exception: a run whose own records show it failed while Goal was setting up, before any paid request ` +
			`of its trial was sent, is recorded as "infra-failed, no paid data" and counted at one run's worst Goal-work cost ` +
			`(about ${formatCostCap(terms.infraRestart.chargeMicros)}) toward the stop line; that same trial then starts once more ` +
			`in a fresh Goal run. At most ${terms.infraRestart.perShard} restart per trial and ${terms.infraRestart.perCampaign} ` +
			`per ${part ? `table (counted across all ${part.workers} workers)` : "campaign"}; ${`a ${ordinal(terms.infraRestart.perShard + 1)} such failure of the same trial`}${terms.unknownTrials
				// A9 review C2-STOP: the order is restart eligibility -> (no restart) bounded unknown-trial cell under K -> otherwise stop.
				? " cannot start again; such a run, like any other UNKNOWN that is not restarted, then follows the unknown-trial rule below"
				: ", or any other UNKNOWN, stops the campaign"}.`] : []),
		...(v3plus(terms.infraRestart) ? [`    • Infra-restart ${v4(terms.infraRestart) ? "v4" : "v3"}: before each such restart Pi waits ` +
			`${(terms.infraRestart.backoffMs ?? []).map((ms, i) => `${Math.round(ms / 60_000) >= 1 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`} before the ${ordinal(i + 1)}`).join(", ")}; ` +
			`${part ? "the other workers go on meanwhile, and this worker starts its other trials while one waits" : "other trials start meanwhile"}. ` +
			"The wait is recorded in the campaign records and the table journal, so it survives a Pi restart."] : []),
		...(v4(terms.infraRestart) ? [`    • Unsent re-issue (v4): a Goal work request (not a paid trial request) that is rejected before it leaves the process (0 observed sends; e.g. ` +
			`the sign-in extension is still waiting for quota data) is not UNKNOWN: it stays counted against the request ceiling and the same ` +
			`request is re-issued up to ${(terms.infraRestart!.unsentPreSendRetry?.backoffMs ?? []).length} more times, after ${(terms.infraRestart!.unsentPreSendRetry?.backoffMs ?? []).map((ms) => `${Math.round(ms / 1000)} s`).join(" / ")} ` +
			`(${(terms.infraRestart!.unsentPreSendRetry?.backoffMs ?? []).length + 1} tries in all); if the last is still refused it is UNKNOWN as before. Whether the whole trial ` +
			"then restarts under the rule above is judged from the run's own receipts (no paid-lane trace, and every failed request unsent). " +
			"A request with any observed send keeps the UNKNOWN rule and is never re-sent."] : []),
		...(v2plus(terms.infraRestart) ? [`    • The same exception also covers a run whose own local records ` +
			`show that every paid request that failed either threw before any event, or got no response event or byte and then ended ` +
			`with an error carrying all-zero usage or with no end event after only a local start (a normal end, or an error end ` +
			`without usage, does not count). This is a local judgement from Pi's records, not a confirmation from the provider; every ` +
			`earlier known paid request must be priceable and a restart must remain. It is counted at the same Goal-work cost plus its known paid requests. ` +
			`The WHOLE trial then starts again in a fresh Goal run, so its earlier roles are called (and paid) again. Under this rule a ` +
			`trial may start again up to ${terms.infraRestart!.perShard} times. A paid request that ended UNKNOWN is never re-sent by itself.`] : []),
		...(terms.unknownTrials ? [`    • Up to ${terms.unknownTrials.max} trials that end UNKNOWN without a restart, at a cost Pi can bound, are recorded as empty ` +
			`cells; the next such trial after ${terms.unknownTrials.max} stops the table, and an UNKNOWN whose cost cannot be bounded stops it at once. Each is counted toward the stop line ` +
			`at its known cost plus conservative reservations (see the stop line). The results report how many ended unknown per ` +
			`model, and note that these empty cells may not be missing at random (MNAR).`] : []),
		"    • An answer cut off by length or with no text counts as a format failure for that trial; the campaign goes on " +
			"(when that run's cost is known; unknown cost stops it).",
		...(plan.refusalOutcomeRule ? ["    • A request the provider definitely refuses (stop reason \"refusal\") counts as a provider refusal for that " +
			"trial: a known outcome, not unknown. It is charged at its reported usage, the rest of that trial is not sent, and the " +
			"campaign goes on (when that run's cost is known). The results report provider refusals per model. Anything less certain stays unknown."] : []),
		"    • The campaign records were changed outside Pi, or do not match the runs' own records.",
		...(plan.answerTextRetention ? ["", "  Answers kept on this Mac",
			"    • The full text of every paid answer of a settled trial (every role, including non-empty length-cut answers; answers that " +
			"finished before an UNKNOWN are kept on a best-effort basis) is saved next to that run's " +
			"records (.pi/workflows/<run>/tasks/<task>/goal-paid-text/) so the sealed scorer can grade it after the table. " +
			"Receipts stay text-free and the saved files are not uploaded. The answers themselves are still sent as designed: an " +
			"answer is sent on as input to the later roles that use it in the sealed structure, and if a shard's integrity check fails, " +
			"a replanning request to the orchestration model may include them."] : []),
		"",
		"  Time",
		cost && part ? `    • This worker: expected ${hoursText(cost.expectedHours * ownRuns / plan.runs)} for its ${ownRuns} runs (the table: ` +
				`${hoursText(cost.expectedHours)} one at a time, ${hoursText(cost.expectedHours / part.workers)} with ${part.workers} workers); ` +
				`measured with ${part.workers} parallel workers.`
		: cost ? `    • Expected ${hoursText(cost.expectedHours)}; worst ${hoursText(cost.worstHours)}${parallel > 1
			? ` one at a time; with up to ${parallel} at once ${hoursText(cost.expectedHours / parallel)} expected` : ""}${terms.infraRestart ? " (without restarts or their waits)" : ""}.` : "    • Unknown.",
		"",
		"  What is not claimed",
		`    • No conclusion unless all ${plan.runs} runs finish. A partial table is only an inventory.`,
		"",
		"  While it runs",
		...(parallel > 1 ? ["    • Any UNKNOWN, infrastructure failure, setup change or records changed outside Pi: no next run starts; " +
			"runs already going finish (each limited by its own request ceiling), then the campaign stops. pause: no next run starts; " +
			"runs already going finish, then it is paused."] : []),
		`    • ${parallel > 1 ? "" : "pause: no next run starts; the run going finishes (limited by its own request ceiling), then it is paused. "}resume: Pi shows the progress and asks Run / Cancel; ` +
			"it continues with the next run under this same consent only if nothing changed; otherwise you are asked for a new " +
			"consent or the resume is refused. A run paused in the middle may also ask its own Goal resume question.",
		`    • ${CAMPAIGN_CANCEL_TERMS}`,
		"    • Pi stays usable while the campaign runs: use /workflow goal campaign pause|resume|cancel <campaign-id> or /workflow goal status " +
			"in this same session at any time. " +
			"If Pi quits, the campaign is paused.",
		"    • If Pi quits while a run is going, resume first reads that run's records: a finished result continues; a run whose records " +
			"show it was orphaned (no supervisor) at a bounded cost may become an empty cell under the unknown-trial rule; if its records " +
			"cannot be read at all, the campaign stops as UNKNOWN. That run is never started again. Resuming always asks Run / Cancel again.",
		`    • /workflow goal status shows runs done, cost so far against the stop line, ${parallel > 1 ? "every run going" : "the current run"} and time left.`,
		"",
		`  Consent ${bindingSha256.slice(0, 12)} covers the table, all ${plan.runs} run definitions and their order, the stop line, ` +
			`the per-run ceiling, ${parallel > 1 ? `the concurrency (up to ${parallel} runs at once), ` : ""}${part ? `the partition (worker ${part.worker} of ${part.workers}, one run at a time), ` : ""}the sign-in and the launch setup.`,
		"",
		`  ${GOAL_CAMPAIGN_ACTIONS.join(" / ")}`,
	];
	return lines.flatMap((line) => indentWrap(line, width)).join("\n");
}

const CAMPAIGN_CANCEL_TERMS = "cancel: blocks further run approvals, including in-place resumes. An already approved run without a Goal run ID " +
	"may still start or dispatch requests within its existing request ceiling. Once the Goal run ID is known, Pi requests a stop.";

const TERMINAL: ReadonlySet<GoalCampaignRunStatus> = new Set(["achieved", "not-achieved", "format-failure", "unknown", "infrastructure", "refused-drift", "interrupted", "unknown-trial"]);
const STOPPING: Partial<Record<GoalCampaignRunStatus, GoalCampaignStopReason>> = {
	unknown: "unknown", infrastructure: "infrastructure", "refused-drift": "drift", interrupted: "interrupted",
};

/** Pure: what the campaign may do next. Drift never asks; it stops (while running) or needs a new consent (on resume). */
export function decideGoalCampaignStep(ledger: GoalCampaignLedger, liveBindingSha256: string | null, control: GoalCampaignControl,
	now: number = Date.now()): GoalCampaignDecision {
	if (ledger.state === "stopped") return { kind: "stopped", reason: ledger.stopReason ?? "unknown" };
	if (ledger.state === "complete") return { kind: "complete" };
	for (const run of ledger.runs) {
		const reason = STOPPING[run.status];
		if (reason) return { kind: "stopped", reason };
	}
	const open = ledger.runs.find((run) => run.status === "starting" || run.status === "running");
	if (open) return { kind: "observe", index: open.index };
	if (control.cancel) return { kind: "stopped", reason: "cancelled" };
	if (control.pause) return { kind: "paused" };
	const held = ledger.runs.find((run) => run.status === "paused");
	if (liveBindingSha256 !== ledger.bindingSha256)
		return ledger.state === "paused" ? { kind: "needs-consent", reason: "drift" } : { kind: "stopped", reason: "drift" };
	if (held) return { kind: "resume-run", index: held.index };
	// Partitions use the current shared journal, not a local snapshot of inherited/re-bounded charges.
	if (!ledger.partition && ledger.settledCostMicros >= ledger.stopLineMicros) return { kind: "stopped", reason: "stop-line" };
	// JP: a worker starts only the shards of its sealed partition; the others belong to the other workers.
	// KB (v3): a restarted trial waits for its sealed backoff; the next startable trial of this worker goes first meanwhile.
	const owned = ledger.runs.filter((run) => run.status === "pending" && goalCampaignOwns(ledger.partition, run.index));
	const next = owned.find((run) => goalCampaignNotBefore(run) <= now);
	if (next) return { kind: "start", index: next.index };
	const waiting = owned.sort((a, b) => goalCampaignNotBefore(a) - goalCampaignNotBefore(b))[0];
	return waiting ? { kind: "waiting", index: waiting.index, until: goalCampaignNotBefore(waiting) } : { kind: "complete" };
}

/**
 * IX-M4: a finished run settles when its cost is known. The ordinary status read reports requests only for an achieved
 * run (store.ts requests:null otherwise); the run's own request ceiling was enforced by the runtime, so a not-achieved /
 * format-failure run with known cost settles and the campaign goes on. A reported count above the ceiling is UNKNOWN.
 * An interrupted (paused) run is held, not settled: its cost is counted once, when it finally ends.
 */
function settle(ledger: GoalCampaignLedger, run: GoalCampaignRunEntry, outcome: GoalCampaignRunOutcome | null, now: number, ceiling: number,
	trialRoom = false): void {
	run.endedAt = now;
	const requestsOk = outcome !== null && (outcome.requests === null ? outcome.status !== "achieved" : count(outcome.requests) && outcome.requests <= ceiling);
	if (outcome && outcome.status === "interrupted" && requestsOk) { run.status = "paused"; return; }
	const known = outcome !== null && outcome.status !== "unknown" && outcome.status !== "interrupted" && requestsOk && count(outcome.settledCostMicros);
	if (outcome && count(outcome.requests)) run.requests = outcome.requests;
	if (outcome && count(outcome.settledCostMicros)) {
		run.settledCostMicros = outcome.settledCostMicros;
		ledger.settledCostMicros += outcome.settledCostMicros;
	}
	run.status = !known ? "unknown" : outcome.status;
	// JV-C4: an UNKNOWN run (not interrupted) whose cost is bounded becomes an empty unknown-trial cell while the sealed
	// allowance has room; the table goes on. An UNKNOWN without a bounded cost, or beyond the allowance, stays UNKNOWN (stops).
	if (trialRoom && run.status === "unknown" && outcome?.status === "unknown" && count(run.settledCostMicros)) run.status = "unknown-trial";
}

/** JV-C4: unknown-trial cells already recorded (table-wide through the journal with a worker partition, else this ledger). */
export function goalCampaignUnknownTrialCount(entries: readonly { readonly type: string; readonly status?: string; readonly index?: number }[]): number {
	return new Set(entries.filter((entry) => (entry.type === "run" || entry.type === "table-stop-release") && entry.status === "unknown-trial")
		.map((entry) => entry.index)).size;
}
async function reserveUnknownTrial(store: GoalCampaignStore, ledger: GoalCampaignLedger, run: GoalCampaignRunEntry,
	outcome: GoalCampaignRunOutcome | null): Promise<boolean> {
	const rule = store.consent.binding.unknownTrials;
	if (!rule || outcome?.status !== "unknown" || !count(outcome.settledCostMicros)) return false;
	if (!store.consent.binding.partition) return ledger.runs.filter((entry) => entry.status === "unknown-trial").length < rule.max;
	return typeof run.goalRunId === "string" && await reserveTableSlot(store, "unknown-trial", rule.max, run.goalRunId);
}

/** JK: the sealed rule admits a restart of this run's shard: the consent has the rule, the run's own records show an
 * orchestration-only failure (UNKNOWN before its paid lane started), no cancel, and both caps still have room. */
async function reserveInfraRestart(store: GoalCampaignStore, ledger: GoalCampaignLedger, run: GoalCampaignRunEntry,
	outcome: GoalCampaignRunOutcome | null, cancelled: boolean): Promise<boolean> {
	const binding = store.consent.binding, rule = binding.infraRestart;
	if (!rule || cancelled || !outcome || outcome.status !== "unknown" || typeof run.goalRunId !== "string") return false;
	// JV-C3: v2 also admits a run whose every failed paid frame is provably unbilled (its goal-paid-unknown evidence).
	if (outcome.orchestrationOnly !== true && !(v2plus(rule) && outcome.paidUnbilled === true) && !(v4(rule) && outcome.unsentOnly === true)) return false;
	if (attemptOf(run) >= rule.perShard) return false;
	// JP: with a worker partition the campaign cap is counted TABLE-WIDE (every worker's infra-failed runs in the journal).
	if (binding.partition !== undefined) return await reserveTableSlot(store, "restart", rule.perCampaign, run.goalRunId);
	return ledger.runs.reduce((total, entry) => total + attemptOf(entry), 0) < rule.perCampaign;
}

/** JK: records the run as infra-failed (charged at the sealed cost), puts its shard back to pending, then journals it. */
async function recordInfraFailed(store: GoalCampaignStore, ledger: GoalCampaignLedger, run: GoalCampaignRunEntry, now: () => number,
	outcome: GoalCampaignRunOutcome | null, intent?: SettlementFence): Promise<void> {
	const rule = store.consent.binding.infraRestart!;
	// JV-C3: a v2 restart of a run with unbilled failed frames also charges its known paid frames.
	const charge = rule.chargeMicros + (v2plus(rule) && count(outcome?.knownPaidMicros) ? outcome!.knownPaidMicros! : 0);
	const endedAt = intent?.entry.at ?? now();
	// KB (v3): the backoff before this restart (1st, 2nd, 3rd) is fixed now and kept durably (ledger first, then the journal).
	const wait = v3plus(rule) ? rule.backoffMs?.[attemptOf(run)] : undefined;
	const failed: GoalCampaignInfraRestart = { goalRunId: run.goalRunId!, ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
		endedAt, chargedMicros: charge, ...(count(wait) ? { notBefore: endedAt + wait } : {}) };
	run.restarts = [...(run.restarts ?? []), failed];
	ledger.settledCostMicros += charge;
	run.status = "pending";
	delete run.goalRunId; delete run.startedAt; delete run.endedAt; delete run.requests; delete run.settledCostMicros;
	await writeSettlement(store, ledger, restartJournalBody(store, run.index, failed), now(), intent);
}

function restartJournalBody(store: GoalCampaignStore, index: number, failed: GoalCampaignInfraRestart): GoalCampaignJournalBody {
	return { type: "run", campaignId: store.campaignId, index, status: "infra-failed", goalRunId: failed.goalRunId,
		settledCostMicros: failed.chargedMicros, ...(failed.notBefore !== undefined ? { notBefore: failed.notBefore } : {}) };
}
/** KB: the earliest start time of a pending trial (its last infra restart's sealed backoff; 0 = now). */
export function goalCampaignNotBefore(run: Pick<GoalCampaignRunEntry, "restarts">): number {
	const last = run.restarts?.at(-1)?.notBefore;
	return count(last) ? last : 0;
}

function finish(ledger: GoalCampaignLedger, decision: GoalCampaignDecision): void {
	if (decision.kind === "stopped") { ledger.state = "stopped"; ledger.stopReason = decision.reason; }
	else if (decision.kind === "complete") ledger.state = "complete";
	else if (decision.kind === "paused" || decision.kind === "needs-consent") ledger.state = "paused";
}

// IX: module-private campaign state. Nothing outside this module can mint it; records on disk alone never auto-consent.
/** Stores a person consented to IN THIS PROCESS (Run on the campaign consent, or Run on the resume dialog). */
const liveConsent = new WeakSet<GoalCampaignStore>();
/** Canonical JSON of the ledger this module last wrote or verified for a store (IX-M3: any outside change is tampering). */
const trustedLedger = new WeakMap<GoalCampaignStore, string>();
const verifiedRunObservers = new WeakMap<GoalCampaignStore, Pick<GoalCampaignRunPort, "observe">>();
/** KD: stores whose ledger verifyGoalCampaignLedger re-derived in full IN THIS PROCESS (and no stop was written since). */
const reverified = new WeakSet<GoalCampaignStore>();
/** Shard index + attempt (JK) whose campaign confirm said yes in this process (IX-M2 / L4). */
const confirmedRuns = new WeakMap<GoalCampaignStore, Set<string>>();
const runKey = (index: number, attempt: number) => `${index}:${attempt}`;
/** JK: attempt 0 keeps the original record names; a restart of the shard has its own exclusive claim and run-consent record. */
const runConsentName = (index: number, attempt: number) => attempt === 0 ? `${index}.consent.json` : `${index}.r${attempt}.consent.json`;
const claimName = (index: number, attempt: number) => attempt === 0 ? `${index}.claim.json` : `${index}.restart-${attempt}.claim.json`;
function attemptOf(run: GoalCampaignRunEntry | undefined): number { return run?.restarts?.length ?? 0; }
/** A9 review RUN-01: the ledger shard a Goal run belongs to, found by its CURRENT run id or by a restarted (earlier) attempt's id.
 * A run id claimed by more than one shard is ambiguous (undefined), never guessed. */
export function goalCampaignLedgerIndexOfRun(runs: readonly Pick<GoalCampaignRunEntry, "index" | "goalRunId" | "restarts">[], goalRunId: string): number | undefined {
	const hits = runs.filter((run) => run.goalRunId === goalRunId || (run.restarts ?? []).some((restart) => restart.goalRunId === goalRunId));
	return hits.length === 1 ? hits[0]!.index : undefined;
}
/** One step at a time per store object (IX-L3, in-process); the ledger CAS covers other writers. */
const stepLocks = new WeakMap<GoalCampaignStore, Promise<unknown>>();
/** Separate reopened stores also queue for the same short mutation lease within this Pi. */
const mutationLocks = new Map<string, Promise<unknown>>();
/** Per-process MAC key for run-consent records (IX-M2): a record not produced by this module in this process never verifies. */
const RUN_RECORD_KEY = randomBytes(32);
class GoalCampaignTamperError extends Error {}
const tamper = (detail: string): never => { throw new GoalCampaignTamperError(`Campaign stopped: ${detail}`); };

/** Fail closed: the campaign is stopped as "tampered" from the last trusted ledger (or the read one), written unconditionally. */
async function stopTampered(store: GoalCampaignStore, fallback: GoalCampaignLedger | null, now: () => number): Promise<GoalCampaignStepResult> {
	return await stopWith(store, fallback, now, "tampered", true);
}

async function stopWith<R extends "tampered" | "superseded" | "cleanup-unconfirmed">(store: GoalCampaignStore,
	fallback: GoalCampaignLedger | null, now: () => number, reason: R, tableVerdict = false): Promise<{ readonly kind: "stopped"; readonly reason: R }> {
	reverified.delete(store);
	const trusted = trustedLedger.get(store);
	let ledger = (trusted ? JSON.parse(trusted) : fallback) as GoalCampaignLedger | null;
	if (!ledger && reason === "superseded") { try { ledger = await readRawLedger(store); } catch { ledger = null; } }
	const stop = { kind: "stopped", reason } as const;
	// A denied resume must not finish a partial retirement by rewriting its source.
	if (reason === "superseded" && (await retiredBy(store) !== null || await readContinuationIntent(store)
		|| (await readTableForkIntent(journalDirOf(store)).catch(() => null))?.campaignId === store.campaignId)) return stop;
	if (tableVerdict && store.consent.binding.partition) {
		const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
		// A verified broken chain already blocks admission, but repairing it must not unmask a local-only table verdict.
		// An I/O error throws instead of producing a verdict. In either case, there is no local write without a durable veto.
		if (!journal.ok) return stop;
		await recordTableStop(store, reason, now());
	}
	if (!ledger) return stop;
	if (ledger.state === "stopped" && ledger.stopReason === reason) { trustedLedger.set(store, canonical(ledger)); return stop; }
	ledger.state = "stopped"; ledger.stopReason = reason; ledger.updatedAt = now();
	await writeJsonAtomicDurable(join(store.dir, "ledger.json"), ledger);
	trustedLedger.set(store, canonical(ledger));
	return stop;
}

// IZ-N2: the per-table run journal, a second record kept outside the campaign folder. Append-only: entry <seq> is created
// exclusively (link(2) commit, never replaced) and carries the sha of entry <seq-1>, so an edited, removed or reordered
// entry breaks the chain. Run results are acknowledged AFTER the ledger write (ledger ⊇ journal). Admission vetoes,
// settlement fences and publication intents precede the affected writes; they are not acknowledgments of ledger state.
export interface GoalCampaignJournalEntry {
	readonly schema: "goal-campaign-journal-v1"; readonly tableSha256: string; readonly seq: number; readonly prevSha256: string;
	readonly at: number; readonly type: "claim" | "claim-denied" | "release" | "run" | "settling" | "publishing" | "retire" | "fork" | "table-stop" | "rules-amendment" | "table-stop-release" | "prestart-void";
	readonly campaignId: string; readonly index?: number;
	/** Partition settlement fence, keyed by the exact run attempt. Terminal entries acknowledge its sequence. */
	readonly attempt?: number; readonly settlementSeq?: number; readonly settlementIndex?: number;
	/** Claim CAS identity (denials have no index and never affect existing run accounting). */
	readonly admissionId?: string; readonly deniedIndex?: number;
	readonly releaseForStopSeq?: number;
	readonly preStart?: GoalCampaignPreStartRelease;
	/** LF: atomic commit with the complete ordered set of successors. */
	readonly fork?: GoalCampaignForkMarker;
	/** KB: an infra-failed (or released) run's sealed backoff end. */
	readonly notBefore?: number;
	/** KB rules-amendment: the restart rule before and after (canonical digests and bodies) and why. */
	readonly fromRuleSha256?: string; readonly toRuleSha256?: string; readonly fromRule?: unknown; readonly toRule?: unknown; readonly note?: string;
	/** LA-S (owner decision 2026-11-25): the unknown-trial amendment may also raise the shared stop line of the table (old/new). */
	readonly fromStopLineMicros?: number; readonly toStopLineMicros?: number;
	/** LD bound-rule amendment: every unknown-trial cell re-bounded (old/new bound). */
	readonly rebounds?: readonly GoalCampaignRebound[];
	/** KB table-stop-release: the table-stop entry it releases and the rules-amendment entry (seq + its canonical sha). */
	readonly stopSeq?: number; readonly amendmentSeq?: number; readonly amendmentSha256?: string;
	readonly status?: GoalCampaignRunStatus; readonly goalRunId?: string; readonly settledCostMicros?: number; readonly successor?: string;
	readonly publicationSha256?: string; readonly publicationIndex?: number;
	/** JP: on a worker's claim (= its START entry): the worst-case bound of that run while it is going; cleared by its final run
	 * entry (= SETTLE), an infra-failed entry or a release. */
	readonly boundMicros?: number;
	/** JP: on a table-stop entry: why the worker stopped (every worker refuses new starts after it). */
	readonly reason?: GoalCampaignStopReason; readonly detail?: string;
	readonly stopBeforeLedgerSha256?: string; readonly stopIndex?: number;
}
type GoalCampaignJournalBody = Omit<GoalCampaignJournalEntry, "schema" | "tableSha256" | "seq" | "prevSha256" | "at">;
const JOURNAL_ENTRY = /^[0-9]{8}\.json$/u;
const journalEntryPath = (dir: string, seq: number): string => join(dir, "entries", `${String(seq).padStart(8, "0")}.json`);
/** KP: a table-stop-release that records its stopping run as an unknown-trial cell (not a restart): for the run views it is
 * that run's final entry (status unknown-trial, bounded cost). */
const reclassifies = (entry: GoalCampaignJournalEntry): boolean => entry.type === "table-stop-release" && entry.status === "unknown-trial";
const asRunEntry = (entry: GoalCampaignJournalEntry): GoalCampaignJournalEntry => reclassifies(entry) ? { ...entry, type: "run" } : entry;
const journalGenesis = (tableSha256: string) => sha(`goal-campaign-journal-v1:${tableSha256}`);
/** <project>/.pi/workflow-campaign-journal/table-<sha> for a campaign folder <project>/.pi/workflow-campaigns/<id>. */
const journalDirOf = (store: GoalCampaignStore) => journalDir(dirname(dirname(store.dir)), store.consent.binding.tableSha256);
const codeToolsCleanupPath = (store: GoalCampaignStore) => join(journalDirOf(store), 'cleanup-unconfirmed.json');
function codeToolsCleanupFenced(store: GoalCampaignStore): boolean {
	if (!store.consent.binding.codeTools) return false;
	try { lstatSync(codeToolsCleanupPath(store)); return true; }
	catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}
async function recordCodeToolsCleanupFence(store: GoalCampaignStore, index: number) {
	if (!store.consent.binding.codeTools) return;
	const path = codeToolsCleanupPath(store);
	// Deliberately not a Goal run lease write: cleanup can fail while the run's own lease is being revoked.
	let fd: number;
	try { fd = openSync(path, 'wx', 0o600); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return; throw error; }
	try { writeFileSync(fd, JSON.stringify({ schema: 'goal-code-tools-cleanup-stop-v1', campaignId: store.campaignId, index })); fsyncSync(fd); }
	finally { closeSync(fd); }
	await syncFileAndDirectory(path);
}
// Keyed by directory because the cancel command opens its own store handle. A durable read also covers other sessions.
const codeToolsStarts = new Map<string, AbortController>();
const codeToolsApprovedPlans = new WeakMap<GoalCampaignStore, GoalCampaignPlan>();
const codeToolsCancelPath = (dir: string) => join(dir, 'code-tools-cancel.json');
function codeToolsCancelFenced(dir: string): boolean {
	try { lstatSync(codeToolsCancelPath(dir)); return true; }
	catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}
function assertCodeToolsControlCurrent(store: GoalCampaignStore, existingRun = false) {
	if (!existingRun && codeToolsCleanupFenced(store)) return refuse('code-tools cleanup unconfirmed');
	codeToolsStarts.get(store.dir)?.signal.throwIfAborted();
	if (codeToolsCancelFenced(store.dir)) return refuse('code-tools campaign cancelled');
	try {
		const data: unknown = JSON.parse(readFileSync(join(store.dir, 'control.json'), 'utf8'));
		if (!isRecord(data) || data.cancel !== false) return refuse('code-tools campaign cancelled');
	} catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
function journalDir(piDir: string, tableSha256: string): string {
	if (!HEX.test(tableSha256)) refuse("table digest invalid");
	return join(piDir, "workflow-campaign-journal", `table-${tableSha256}`);
}

/** The whole journal, verified: contiguous sequence from 0, schema, table and hash chain. Missing journal = empty.
 * A failed read (including a missing listed entry) is retryable, not proof that the contents are damaged. */
async function readJournal(dir: string, tableSha256: string, ownershipScan = false): Promise<{ readonly ok: boolean; readonly entries: readonly GoalCampaignJournalEntry[] }> {
	let names: string[];
	try { names = (await readdir(join(dir, "entries"))).filter((name) => !name.startsWith(".")).sort(); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, entries: [] }; throw error; }
	const entries: GoalCampaignJournalEntry[] = [];
	let prev = journalGenesis(tableSha256);
	for (let i = 0; i < names.length; i++) {
		if (!JOURNAL_ENTRY.test(names[i]!) || Number(names[i]!.slice(0, 8)) !== i) return { ok: false, entries };
		let entry: unknown;
		const text = await readFile(join(dir, "entries", names[i]!), "utf8").catch(error => {
			if (ownershipScan) return null; // Still use exact IDs in the verified prefix as vetoes.
			throw error;
		});
		if (text === null) return { ok: false, entries };
		try { entry = JSON.parse(text); } catch { return { ok: false, entries }; }
		if (!isRecord(entry) || entry.schema !== "goal-campaign-journal-v1" || entry.tableSha256 !== tableSha256 || entry.seq !== i
			|| entry.prevSha256 !== prev || typeof entry.campaignId !== "string") return { ok: false, entries };
		entries.push(entry as unknown as GoalCampaignJournalEntry);
		prev = sha(canonical(entry));
	}
	return { ok: true, entries };
}

async function appendJournal(store: GoalCampaignStore, body: GoalCampaignJournalBody, now: number,
	/** a9r (engine review R3): decided on EVERY attempt's fresh read, so two writers racing for one fact write it once. */
	skipIf?: (entries: readonly GoalCampaignJournalEntry[]) => boolean,
	beforeLink?: () => Promise<void>): Promise<GoalCampaignJournalEntry | null> {
	const dir = journalDirOf(store), tableSha256 = store.consent.binding.tableSha256;
	for (let attempt = 0; attempt < 64; attempt++) {
		const journal = await readJournal(dir, tableSha256);
		if (!journal.ok) tamper("the campaign journal of this table was changed outside Pi");
		if (skipIf?.(journal.entries)) return null;
		const last = journal.entries.at(-1);
		const entry: GoalCampaignJournalEntry = { schema: "goal-campaign-journal-v1", tableSha256, seq: journal.entries.length,
			prevSha256: last ? sha(canonical(last)) : journalGenesis(tableSha256), at: now, ...body };
		const file = journalEntryPath(dir, entry.seq);
		// a9r (engine review F6): the caller gets the entry IT wrote (never "the last entry" read again later)
		if (await writeJsonExclusive(file, entry, undefined, campaignCommitFence(beforeLink))) { await syncFileAndDirectory(file); return entry; }
	}
	throw new Error("The campaign journal could not be appended; retry the campaign step");
}

const claimPath = (store: GoalCampaignStore, index: number, attempt: number) => join(journalDirOf(store), "shards", claimName(index, attempt));

const campaignResumeGates = new WeakMap<object, { cwd: string; runId: string }>();
export function isGoalCampaignResumeGate(cwd: string, runId: string, gate: object): boolean {
	const bound = campaignResumeGates.get(gate);
	return bound?.cwd === resolve(cwd) && bound.runId === runId;
}

export class GoalCampaignShardCommandError extends Error {}

/** Negative authority only: these records can refuse a general Goal mutation, never authorize one.
 * The per-run consent can name the exact ID even if launch did not return to the runner. Older
 * consents lack that field; the journal/ledger and the captured launch + exclusive claim bridge it.
 * Do not classify by Goal name, definition fingerprint, or shard request alone. */
export async function assertNotGoalCampaignShard(cwd: string, runId: string): Promise<void> {
	const piDir = join(resolve(cwd), ".pi");
	const dirs = async (root: string) => await readdir(root, { withFileTypes: true }).catch(error => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	});
	const journalEntries: GoalCampaignJournalEntry[] = [];
	const owners = new Set<string>();
	let damagedInventory = false, damagedLegacy = false;
	const damaged = () => { damagedInventory = true; return []; };
	const campaignDirs = await dirs(join(piDir, "workflow-campaigns")).catch(damaged);
	for (const table of await dirs(join(piDir, "workflow-campaign-journal")).catch(damaged)) {
		const digest = table.name.slice(6);
		if (!table.name.startsWith("table-") || !HEX.test(digest)) continue;
		if (!table.isDirectory()) { damagedInventory = true; continue; }
		const journal = await readJournal(journalDir(piDir, digest), digest, true).catch(() => ({ ok: false, entries: [] }));
		damagedInventory ||= !journal.ok;
		journalEntries.push(...journal.entries);
		for (const entry of journal.entries) {
			if (entry.goalRunId === runId && CAMPAIGN_ID.test(entry.campaignId)) owners.add(entry.campaignId);
		}
	}
	const needsRun = !owners.size && (campaignDirs.length > 0 || damagedInventory);
	const run = needsRun ? await readRunRecord(cwd, runId).catch(() => undefined) : undefined;
	// Legacy shard ownership is matched by digest and takes precedence over an ordinary launch.
	const launch = run?.launch;
	const legacyDigest = launch?.command?.state === "captured" ? launch.command.sha256 : undefined;
	for (const dirent of campaignDirs) {
		const id = dirent.name;
		if (!CAMPAIGN_ID.test(id) || owners.has(id)) continue;
		if (!dirent.isDirectory()) { damagedInventory = true; continue; }
		const dir = campaignDir(cwd, id);
		const matchesLaunch = (index: string | number) => legacyDigest === sha(`/workflow goal campaign ${id} run ${index}`);
		for (const file of await dirs(join(dir, "runs")).catch(damaged)) {
			const index = /^([1-9][0-9]*)(?:\.r[1-9][0-9]*)?\.consent\.json$/u.exec(file.name)?.[1];
			if (index === undefined) continue;
			const record = await readPrestartMetadata(join(dir, "runs", file.name)).catch(() => null);
			if (!record || record.schema !== "goal-campaign-run-consent-v1" || record.campaignId !== id || !count(record.index, 1)) {
				damagedInventory = true;
				damagedLegacy ||= matchesLaunch(index);
				continue;
			}
			if (record.goalRunId === runId) { owners.add(id); break; }
			if (record.goalRunId !== undefined || !matchesLaunch(record.index)) continue;
			try {
				const consent = await readConsentRecord(dir, id);
				const attempt = record.attempt ?? 0;
				if (!count(attempt) || record.campaignBindingSha256 !== consent.bindingSha256) { damagedLegacy = true; continue; }
				const claim = await readPrestartMetadata(claimPath(storeFor(dir, consent, []), record.index, attempt));
				if (journalEntries.some(entry => entry.campaignId === id && entry.index === record.index &&
					(entry.attempt ?? 0) === attempt && entry.goalRunId && entry.goalRunId !== runId)) continue;
				if (claim?.schema === "goal-campaign-shard-claim-v1" && claim.campaignId === id && claim.index === record.index &&
					claim.tableSha256 === consent.binding.tableSha256 && (claim.attempt ?? 0) === attempt) {
					owners.add(id); break;
				}
				damagedLegacy = true;
			} catch { damagedLegacy = true; }
		}
	}
	if (!owners.size) {
		if ((needsRun && !run) || damagedLegacy) return refuse("campaign records are unreadable; cannot rule out campaign ownership");
		if (damagedInventory) {
			// Distinguish ordinary slash runs from campaign launches only after artifact verification.
			// Saved Goals historically captured `/workflow run …`; only the kind is used here.
			const ordinaryLaunch = run?.schemaVersion === 1 && isWorkflowRunLaunchMetadata(launch) &&
				(launch.source.kind !== "slash-command" || launch.source.action !== "run" || legacyDigest === sha("/workflow goal") ||
					/^\/workflow\s+(?:goal\s+)?run\s+\S/u.test(await readWorkflowLaunchCommandArtifact(cwd, run).catch(() => "")));
			if (!ordinaryLaunch && !await goalRunHasNonKILineage(cwd, runId))
				return refuse("campaign records are unreadable; cannot rule out campaign ownership");
		}
		return;
	}
	// A carried paused run may not yet have its own journal entry in the successor. Follow
	// committed lineage only, and only when the successor ledger carries the exact same ID.
	let owner = [...owners].at(-1)!;
	for (const entry of journalEntries) {
		if (!owners.has(entry.campaignId)) continue;
		const successors = entry.type === "retire" && entry.successor ? [entry.successor]
			: entry.type === "fork" && isForkMarker(entry.fork, entry.campaignId) ? entry.fork.successors : [];
		for (const id of successors) {
			const dir = campaignDir(cwd, id);
			const consent = await readOptionalJson(join(dir, "consent.json"));
			if (!consent) continue;
			const successor = await readConsentRecord(dir, id);
			if (successor.continues !== entry.campaignId || successor.binding.tableSha256 !== entry.tableSha256) continue;
			const ledger = await readRawLedger(storeFor(dir, successor, []));
			// Fork ledgers share the same snapshot; only the shard's worker owns the row.
			if (ledger.runs.some(row => row.goalRunId === runId && goalCampaignOwns(successor.binding.partition, row.index))) {
				owners.add(id); owner = id;
			}
		}
	}
	throw new GoalCampaignShardCommandError(`Goal ${runId} is a shard of campaign ${owner}; use /workflow goal campaign resume ${owner} or /workflow goal campaign continue ${owner}.`);
}

/** IZ-N1: a shard index is started at most once per table, by whichever campaign claims it first (exclusive create). */
async function claimShard(store: GoalCampaignStore, index: number, now: number, attempt = 0, admissionId?: string): Promise<boolean> {
	const file = claimPath(store, index, attempt);
	const created = await writeJsonExclusive(file, { schema: "goal-campaign-shard-claim-v1", tableSha256: store.consent.binding.tableSha256,
		index, campaignId: store.campaignId, claimedAt: now, ...(attempt ? { attempt } : {}), ...(admissionId ? { admissionId } : {}) });
	if (created) await syncFileAndDirectory(file);
	return created;
}

/** IZ-N1: the campaign that continues this one, or null. A damaged marker still retires (fail closed). */
async function retiredBy(store: GoalCampaignStore): Promise<string | null> {
	try {
		const marker: unknown = JSON.parse(await readFile(join(store.dir, "retired.json"), "utf8"));
		if (isRecord(marker) && typeof marker.successor === "string") return marker.successor;
		return isForkMarker(marker, store.campaignId) ? marker.successors.join(", ") : "an unreadable successor";
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "an unreadable successor";
	}
}

/** IZ-N1: the campaign that replaced this one (from its marker or the journal), or null when it is still the active one. */
export async function goalCampaignSuccessor(store: GoalCampaignStore): Promise<string | null> {
	const marker = await retiredBy(store);
	if (marker !== null) return marker;
	const continuation = await readContinuationIntent(store);
	if (continuation) return continuation.consent.campaignId;
	if (!store.consent.binding.partition) {
		const intent = await readTableForkIntent(journalDirOf(store));
		if (intent?.campaignId === store.campaignId) return intent.successors.join(", ");
	}
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	const retirement = journal.entries.find((entry) => (entry.type === "retire" || entry.type === "fork") && entry.campaignId === store.campaignId);
	if (retirement?.type === "fork") return isForkMarker(retirement.fork, store.campaignId) ? retirement.fork.successors.join(", ") : "an unreadable successor";
	return retirement?.successor ?? null;
}

/** Campaign ids of this campaign and every campaign it continues (its lineage). */
function lineageOf(store: GoalCampaignStore, chain: readonly GoalCampaignConsentRecord[]): Set<string> {
	return new Set([store.campaignId, ...chain.map((consent) => consent.campaignId)]);
}

async function consentChain(store: GoalCampaignStore): Promise<GoalCampaignConsentRecord[]> {
	const chain: GoalCampaignConsentRecord[] = [];
	let consent = store.consent;
	for (let depth = 0; consent.continues && depth < 32; depth++) {
		consent = await readConsentRecord(campaignDir(dirname(dirname(dirname(store.dir))), consent.continues), consent.continues);
		chain.push(consent);
	}
	return chain;
}

export interface GoalCampaignTablePrior {
	readonly journalOk: boolean; readonly campaigns: readonly string[]; readonly started: number;
	readonly settledCostMicros: number; readonly unknownRuns: number;
}

/** IZ-N2: what campaigns of a table already started and settled, from the journal alone (shown on any new consent). */
export async function readGoalCampaignTablePrior(cwd: string, tableSha256: string): Promise<GoalCampaignTablePrior> {
	const journal = await readJournal(journalDir(join(resolve(cwd), ".pi"), tableSha256), tableSha256);
	const last = new Map<number, GoalCampaignJournalEntry>(), campaigns = new Set<string>();
	let settledCostMicros = 0, unknownRuns = 0;
	for (const raw of journal.entries) {
		const entry = asRunEntry(raw);
		if (entry.type === "retire" || !count(entry.index, 1)) continue;
			if (entry.type === "settling") continue;
		if (entry.type === "release") { last.delete(entry.index); continue; }
		// JK: an infra-failed run is charged its sealed cost; its shard is then started again (a new claim follows).
		// KB: a table-stop-release turns the stopping (orchestration-only) run into an infra-failed restart.
		if ((entry.type === "run" && entry.status === "infra-failed") || entry.type === "table-stop-release") {
			if (count(entry.settledCostMicros)) settledCostMicros += entry.settledCostMicros; else unknownRuns++;
			last.delete(entry.index); campaigns.add(entry.campaignId); continue;
		}
		last.set(entry.index, entry); campaigns.add(entry.campaignId);
	}
	for (const entry of last.values()) {
		if (entry.type === "run" && count(entry.settledCostMicros)) settledCostMicros += entry.settledCostMicros;
		else if (entry.type !== "run" || entry.status !== "paused") unknownRuns++;
	}
	return { journalOk: journal.ok, campaigns: [...campaigns].sort(), started: last.size, settledCostMicros, unknownRuns };
}

/** JP: the table-wide view of every worker (campaign) of a table, from the journal alone: settled cost (final runs and
 * infra-failed charges), every run still going with its start bound, the table stop, restarts and runs done. */
export interface GoalCampaignTableView {
	readonly journalOk: boolean; readonly settledCostMicros: number; readonly unknownCostRuns: number;
	readonly inFlight: readonly { readonly index: number; readonly campaignId: string; readonly boundMicros: number }[];
	readonly inFlightBoundMicros: number; readonly done: number; readonly restarts: number;
	readonly tableStop: { readonly campaignId: string; readonly reason: string; readonly detail?: string; readonly seq?: number } | null;
	readonly campaigns: readonly string[];
	readonly pendingSettlements?: readonly number[];
	readonly pendingPublications?: readonly number[];
	/** Current table cost of each final unknown-trial cell, including a sibling's LD re-bound. */
	readonly unknownTrialCosts?: ReadonlyMap<number, { readonly goalRunId?: string; readonly settledCostMicros: number }>;
	/** KB: sanctioned rules amendments recorded in the journal (oldest first). */
	readonly amendments?: readonly GoalCampaignTableAmendment[];
}
function pendingSettlements(entries: readonly GoalCampaignJournalEntry[]): GoalCampaignJournalEntry[] {
	const pending = new Map<number, GoalCampaignJournalEntry>();
	for (const e of entries) {
		if (e.type === "settling") pending.set(e.seq, e);
		else if (e.type === "run" && e.settlementSeq !== undefined) {
			const intent = pending.get(e.settlementSeq);
			if (intent && e.campaignId === intent.campaignId && e.index === intent.settlementIndex && e.goalRunId === intent.goalRunId
				&& e.attempt === intent.attempt) pending.delete(intent.seq);
		}
	}
	return [...pending.values()];
}

const unfinishedPublication = (entries: readonly GoalCampaignJournalEntry[], store: GoalCampaignStore) =>
	pendingPublications(entries).find(entry => entry.campaignId !== store.campaignId);
const publicationRecovery = (entry: GoalCampaignJournalEntry) =>
	`the continuation on ${entry.campaignId} has not committed; retry /workflow goal campaign continue ${entry.campaignId} first`;

/** Check before choosing a paused-worker continuation route (including workers still carrying older rules). */
export async function goalCampaignOtherPublicationBlocker(store: GoalCampaignStore): Promise<string | null> {
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	if (!journal.ok) return "the campaign journal of this table is damaged";
	const pending = unfinishedPublication(journal.entries, store);
	return pending ? publicationRecovery(pending) : null;
}

function pendingPublications(entries: readonly GoalCampaignJournalEntry[]): GoalCampaignJournalEntry[] {
	const pending = new Map<string, GoalCampaignJournalEntry>();
	for (const entry of entries) {
		if (entry.type === "publishing") pending.set(entry.campaignId, entry);
		// Restart releases of pre-start and interrupted attempts also fence admission until publication commits.
		else if (entry.type === "table-stop-release" && (entry.preStart || interruptedRelease(entries, entry)))
			pending.set(entry.campaignId, { ...entry, publicationIndex: entry.index });
		else if (entry.type === "retire") {
			const fence = pending.get(entry.campaignId);
			if (fence && (fence.type === "table-stop-release" ? entry.publicationSha256 !== undefined : fence.publicationSha256 === entry.publicationSha256))
				pending.delete(entry.campaignId);
		}
	}
	return [...pending.values()];
}

/** A partition's terminal run is itself a stop anchor. An explicit stop describes the same fact and supplies its usual
 * public sequence when available. A release may name either sequence, even if it precedes the stop annotation. */
function tableStops(entries: readonly GoalCampaignJournalEntry[], derive: boolean, deriveInterrupted = false) {
	const stops = new Map<number, GoalCampaignJournalEntry>();
	const implicit = new Map<string, number>();
	for (const e of entries) {
		if ((derive || (deriveInterrupted && e.status === "interrupted")) && e.type === "run" && e.status && JOURNAL_FINAL.has(e.status) && STOPPING[e.status]) {
			stops.set(e.seq, { ...e, reason: STOPPING[e.status] });
			implicit.set(e.campaignId, e.seq);
		} else if (e.type === "table-stop" && e.stopSeq === undefined) {
			const prior = implicit.get(e.campaignId);
			if (prior !== undefined && stops.get(prior)?.reason === e.reason) stops.delete(prior);
			stops.set(e.seq, e);
		} else if (e.type === "table-stop" && e.stopSeq !== undefined) {
			const anchor = stops.get(e.stopSeq);
			if (anchor?.type === "run" && anchor.campaignId === e.campaignId && anchor.reason === e.reason) stops.set(e.stopSeq, e);
		}
	}
	const released = new Set(entries.filter((e) => e.type === "table-stop-release").map((e) => e.stopSeq));
	return { stops: [...stops.values()], active: [...stops.values()].filter((e) => !released.has(e.seq) && (e.stopSeq === undefined || !released.has(e.stopSeq))) };
}

/** An interrupted release uses the KB journal format. Its existing stop reference identifies the kind. */
function interruptedRelease(entries: readonly GoalCampaignJournalEntry[], release: GoalCampaignJournalEntry): boolean {
	const stop = entries[release.stopSeq ?? -1];
	return release.type === "table-stop-release" && !release.preStart && !reclassifies(release) && !!stop && stop.campaignId === release.campaignId
		&& ((stop.type === "run" && stop.status === "interrupted") || (stop.type === "table-stop" && stop.reason === "interrupted"));
}

/** An ordinary recovery must not run the same interrupted Goal after KI reserved its replacement. */
export async function assertGoalCampaignInterruptionNotReleased(cwd: string, runId: string): Promise<void> {
	if (await goalRunHasNonKILineage(cwd, runId)) return;
	const root = join(resolve(cwd), ".pi", "workflow-campaign-journal");
	const tables = await readdir(root, { withFileTypes: true }).catch(error => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	});
	for (const table of tables) {
		const digest = table.name.slice(6);
		if (!table.name.startsWith("table-") || !HEX.test(digest)) continue;
		if (!table.isDirectory()) return refuse("the campaign journal inventory is unreadable; try recovery again after checking it");
		const journal = await readJournal(join(root, table.name), digest);
		if (!journal.ok) return refuse("a campaign journal is damaged; cannot rule out an interrupted restart");
		const release = journal.entries.find(e => e.goalRunId === runId && interruptedRelease(journal.entries, e));
		if (!release) continue;
		const sourceDir = campaignDir(cwd, release.campaignId);
		const source = storeFor(sourceDir, await readConsentRecord(sourceDir, release.campaignId), []);
		const intent = await readContinuationIntent(source);
		const commit = intent?.kind === "KB" && intent.causeSeq === release.seq && intent.causeSha256 === sha(canonical(release))
			? journal.entries.find(e => e.type === "retire" && e.seq > release.seq && e.campaignId === release.campaignId
				&& e.successor === intent.consent.campaignId && e.publicationSha256 === sha(canonical(intent))) : undefined;
		if (commit?.successor) {
			await syncFileAndDirectory(journalEntryPath(join(root, table.name), commit.seq));
			return refuse(`Goal run ${runId} was released for a campaign restart; resume campaign successor ${commit.successor} with /workflow goal campaign resume ${commit.successor}`);
		}
		if ((await source.readControl()).cancel)
			return refuse(`Goal run ${runId} was released for campaign ${release.campaignId}, but its restart was cancelled and stays on hold`);
		return refuse(`Goal run ${runId} has a pending campaign restart; retry /workflow goal campaign continue ${release.campaignId}`);
	}
	const winner = await readGoalRecoveryWinner(cwd, runId);
	if (winner?.kind === "campaign")
		return refuse(`Goal run ${runId} has a pending campaign restart; check /workflow goal campaign continue ${winner.campaignId}`);
}

const isRestartJournalEntry = (entry: GoalCampaignJournalEntry) => count(entry.index, 1) &&
	((entry.type === "run" && entry.status === "infra-failed") || (entry.type === "table-stop-release" && !reclassifies(entry)));
const restartHistory = (entries: readonly GoalCampaignJournalEntry[], index: number, before: number) =>
	entries.slice(0, before).filter(entry => entry.index === index && isRestartJournalEntry(entry));

function goalCampaignTableViewOf(journalOk: boolean, entries: readonly GoalCampaignJournalEntry[], fallbackBoundMicros: number): GoalCampaignTableView {
	const last = new Map<number, GoalCampaignJournalEntry>(), bounds = new Map<number, number>(), campaigns = new Set<string>();
	let settledCostMicros = 0, unknownCostRuns = 0, restarts = 0;
	const { stops, active } = tableStops(entries, true);
	const stop = active[0];
	const tableStop = stop ? { campaignId: stop.campaignId, reason: String(stop.reason ?? "unknown"), ...(stop.detail ? { detail: stop.detail } : {}), seq: stop.seq } : null;
	const amendments: GoalCampaignTableAmendment[] = [];
	for (const entry of entries) {
		if (entry.type === "table-stop" || entry.type === "settling") continue;
		if (entry.type === "rules-amendment") {
			amendments.push({ seq: entry.seq, at: entry.at, fromRuleSha256: String(entry.fromRuleSha256), toRuleSha256: String(entry.toRuleSha256),
				fromRule: entry.fromRule, toRule: entry.toRule, note: String(entry.note ?? ""), releasedStopSeq: null,
				...(count(entry.fromStopLineMicros, 1) && count(entry.toStopLineMicros, 1)
					? { fromStopLineMicros: entry.fromStopLineMicros, toStopLineMicros: entry.toStopLineMicros } : {}) });
			continue;
		}
		if (entry.type === "table-stop-release" && stops.some((s) => s.seq === entry.stopSeq || (s.stopSeq !== undefined && s.stopSeq === entry.stopSeq))) {
			const amendment = amendments.find((a) => a.seq === entry.amendmentSeq);
			if (amendment) amendment.releasedStopSeq = entry.stopSeq ?? null;
		}
		if (entry.type === "retire" || !count(entry.index, 1)) continue;
		campaigns.add(entry.campaignId);
		if (reclassifies(entry)) { last.set(entry.index, asRunEntry(entry)); bounds.delete(entry.index); continue; }
		if (entry.type === "release") { last.delete(entry.index); bounds.delete(entry.index); continue; }
		if (entry.type === "claim") bounds.set(entry.index, count(entry.boundMicros) ? entry.boundMicros : fallbackBoundMicros);
		if (isRestartJournalEntry(entry)) {
			restarts++;
			if (count(entry.settledCostMicros)) settledCostMicros += entry.settledCostMicros; else unknownCostRuns++;
			last.delete(entry.index); bounds.delete(entry.index); continue;
		}
		last.set(entry.index, entry);
	}
	const inFlight: { index: number; campaignId: string; boundMicros: number }[] = [];
	const unknownTrialCosts = new Map<number, { goalRunId?: string; settledCostMicros: number }>();
	let done = 0;
	for (const [index, entry] of last) {
		if (entry.type === "run" && entry.status && JOURNAL_FINAL.has(entry.status)) {
			done++;
			if (count(entry.settledCostMicros)) {
				settledCostMicros += entry.settledCostMicros;
				if (entry.status === "unknown-trial") unknownTrialCosts.set(index, { goalRunId: entry.goalRunId, settledCostMicros: entry.settledCostMicros });
			} else unknownCostRuns++;
		} else inFlight.push({ index, campaignId: entry.campaignId, boundMicros: bounds.get(index) ?? fallbackBoundMicros });
	}
	inFlight.sort((a, b) => a.index - b.index);
	return { journalOk, settledCostMicros, unknownCostRuns, inFlight, inFlightBoundMicros: inFlight.reduce((sum, run) => sum + run.boundMicros, 0),
		done, restarts, tableStop, campaigns: [...campaigns].sort(), amendments, unknownTrialCosts,
		pendingSettlements: pendingSettlements(entries).map((e) => e.settlementIndex!),
		pendingPublications: pendingPublications(entries).map((e) => e.publicationIndex!) };
}
/** KB: a sanctioned rules amendment of a table (journal), and the table stop it released. */
export interface GoalCampaignTableAmendment {
	readonly seq: number; readonly at: number; readonly fromRuleSha256: string; readonly toRuleSha256: string;
	readonly fromRule: unknown; readonly toRule: unknown; readonly note: string; releasedStopSeq: number | null;
	readonly fromStopLineMicros?: number; readonly toStopLineMicros?: number;
}
/** JP: the table-wide view of a table's journal (read-only). */
export async function readGoalCampaignTableView(cwd: string, tableSha256: string, fallbackBoundMicros: number): Promise<GoalCampaignTableView> {
	const journal = await readJournal(journalDir(join(resolve(cwd), ".pi"), tableSha256), tableSha256);
	return goalCampaignTableViewOf(journal.ok, journal.entries, fallbackBoundMicros);
}
/** JP: stop reasons of one worker that stop every worker of the table (no new start anywhere). */
const TABLE_STOPPING: ReadonlySet<GoalCampaignStopReason> = new Set(["unknown", "infrastructure", "drift", "tampered", "interrupted", "already-run"]);
/** The authoritative pre-ledger veto for a partition stop not represented by its terminal run. */
async function recordTableStop(store: GoalCampaignStore, reason: GoalCampaignStopReason, now: number, detail?: string,
	transition?: { readonly ledger: GoalCampaignLedger; readonly index?: number }): Promise<void> {
	const existing = (entries: readonly GoalCampaignJournalEntry[]) => tableStops(entries, true).active.find((e) =>
		e.campaignId === store.campaignId && e.reason === reason);
	const written = await appendJournal(store, { type: "table-stop", campaignId: store.campaignId, reason,
		...(detail ? { detail: detail.slice(0, 300) } : {}), ...(transition ? {
			stopBeforeLedgerSha256: ledgerDigest(transition.ledger), stopIndex: transition.index,
		} : {}) }, now, (entries) => !!existing(entries));
	if (!written) {
		const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
		const stop = journal.ok && existing(journal.entries);
		if (!stop) return tamper("the table stop changed");
		await syncFileAndDirectory(journalEntryPath(journalDirOf(store), stop.seq));
	}
}

/** Legacy UNKNOWN backfill and optional description of an already authoritative stop. Never the partition veto. */
async function propagateTableStop(store: GoalCampaignStore, result: GoalCampaignStepResult, now: () => number): Promise<void> {
	if (result.kind !== "stopped" || !TABLE_STOPPING.has(result.reason)) return;
	// a9r (2026-11-30): a ONE-worker campaign (no partition) records only an UNKNOWN stop: the one stop the sanctioned KP
	// release (goalCampaignTableStopReleaseCheck: started UNKNOWN -> unknown-trial cell under the sealed K) can continue.
	if (store.consent.binding.partition === undefined && result.reason !== "unknown") return;
	// Partition tamper either already has an authoritative veto or was read-only against a broken chain.
	if (store.consent.binding.partition && result.reason === "tampered") return;
	try {
		const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
		if (journal.ok && journal.entries.some((entry) => entry.type === "table-stop" && entry.campaignId === store.campaignId)) return;
		// The pending fence already blocks admission. Never write an independent stop ahead of its recoverable terminal anchor.
		if (store.consent.binding.partition && pendingSettlements(journal.entries).some((e) => e.campaignId === store.campaignId)) return;
		let detail: string | undefined;
		try { detail = (await readRawLedger(store)).stopDetail; } catch { detail = undefined; }
		const anchor = store.consent.binding.partition && tableStops(journal.entries, true).stops.filter((e) =>
			e.type === "run" && e.campaignId === store.campaignId && e.reason === result.reason).at(-1);
		await appendJournal(store, { type: "table-stop", campaignId: store.campaignId, reason: result.reason,
			...(anchor ? { stopSeq: anchor.seq } : {}), ...(detail ? { detail: detail.slice(0, 300) } : {}) }, now(),
			(entries) => entries.some((entry) => entry.type === "table-stop" && entry.campaignId === store.campaignId));
	} catch { /* fail closed elsewhere: the other workers verify the journal before every start */ }
}

/** a9r (2026-11-30): a Goal run this campaign ALREADY finalized as UNKNOWN (the JD deadline cancel of a stuck run leaves its
 * record "interrupted") reads UNKNOWN, never "interrupted": it is never resumed in place, and its cost is bounded like any
 * started UNKNOWN (KP). Every other outcome is returned unchanged. */
export function goalCampaignFinalizedUnknownOutcome(outcome: GoalCampaignRunOutcome, entries: readonly GoalCampaignJournalEntry[],
	goalRunId: string): GoalCampaignRunOutcome {
	if (outcome.status !== "interrupted") return outcome;
	// engine review R1: bound to the VERIFIED journal's last word on this Goal run (never to the ledger under verification)
	const final = entries.map(asRunEntry).filter((entry) => entry.type === "run" && entry.goalRunId === goalRunId).at(-1);
	return final && (final.status === "unknown" || final.status === "unknown-trial") ? { ...outcome, status: "unknown" } : outcome;
}
/** The table journal entries of a campaign (hash chain verified); [] when the journal is damaged (nothing is reclassified). */
export async function goalCampaignTableJournal(store: GoalCampaignStore): Promise<readonly GoalCampaignJournalEntry[]> {
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	return journal.ok ? journal.entries : [];
}
/** a9r (engine review R5): one run's worst case for an unknown paid cost: the consented in-flight bound, else the plan's worst run
 * ONLY from the very cost estimate the consent bound (same digest); null when neither is available (never 0). */
export function goalCampaignConsentedRunWorstMicros(binding: Pick<GoalCampaignBinding, "inFlightBoundMicros" | "costSha256"> & { readonly codeTools?: { readonly maxRunWorstMicros: number } },
	plan: Pick<GoalCampaignPlan, "cost"> | null | undefined): number | null {
	if (count(binding.inFlightBoundMicros, 1)) return binding.inFlightBoundMicros;
	// Code-tools v2: the consent binding itself seals the worst run (turn bound x max turns + Goal work).
	if (binding.codeTools && count(binding.codeTools.maxRunWorstMicros, 1)) return binding.codeTools.maxRunWorstMicros;
	const cost = plan?.cost;
	return cost && binding.costSha256 !== null && cost.sha256 === binding.costSha256 && count(cost.maxRunWorstMicros, 1) ? cost.maxRunWorstMicros : null;
}

/** a9r (2026-11-30): a one-worker campaign stopped by an UNKNOWN run before the fix above wrote no table stop, so the KP
 * release could never apply to it ("this table has no table stop"). Records that same table stop now, exactly as the
 * stopping step would have (idempotent; journal append only; ledger, consent and runs unchanged). Called by the person's
 * `continue` after the ledger is verified and before the release check, which still decides everything else. */
export async function goalCampaignRecordUnpartitionedUnknownStop(store: GoalCampaignStore, now: () => number = Date.now): Promise<void> {
	if (store.consent.binding.partition !== undefined) return;
	await withStepLock(store, async () => {
		const ledger = await store.readLedger();
		if (ledger.state !== "stopped") return;
		if (ledger.stopReason !== "unknown") {
			// engine review F5: a transient failure while verifying may have marked the stopped campaign "tampered". Only when the
			// ledger was then re-verified IN FULL in this process (KD) AND the journal's last word of this campaign is the started run
			// that ended UNKNOWN without a cost (the original stop) is that same UNKNOWN stop recorded. Any other stop is left alone.
			if (ledger.stopReason !== "tampered" || !(reverified.has(store) && trustedLedger.get(store) === canonical(ledger))) return;
			const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
			const last = journal.ok ? journal.entries.filter((entry) => entry.campaignId === store.campaignId).at(-1) : undefined;
			if (!last || last.type !== "run" || last.status !== "unknown" || last.settledCostMicros !== undefined || typeof last.goalRunId !== "string"
				|| !ledger.runs.some((run) => run.index === last.index && run.status === "unknown" && run.goalRunId === last.goalRunId)) return;
		}
		await propagateTableStop(store, { kind: "stopped", reason: "unknown" }, now);
	});
}

const JOURNAL_FINAL: ReadonlySet<GoalCampaignRunStatus> = new Set(["achieved", "not-achieved", "format-failure", "unknown", "infrastructure", "interrupted", "unknown-trial"]);

/** IZ-N2: ledger ⊇ journal for this campaign's lineage. Returns the first difference, or null. */
function journalDifference(ledger: GoalCampaignLedger, entries: readonly GoalCampaignJournalEntry[], lineage: ReadonlySet<string>): string | null {
	const last = new Map<number, GoalCampaignJournalEntry>();
	const failed: GoalCampaignJournalEntry[] = [];
	// a9r (engine review R4): shards whose last journal word is an unknown-trial release (KP), written before its successor campaign.
	const releasedCells = new Set<number>();
	for (const raw of entries) {
		const entry = asRunEntry(raw);
		if (!lineage.has(entry.campaignId) || entry.type === "retire" || entry.type === "settling" || !count(entry.index, 1)) continue;
		// engine review F2: only a release written by THIS ledger's campaign while it is still stopped by that UNKNOWN (no successor yet)
		if (reclassifies(raw) && raw.campaignId === ledger.campaignId && ledger.state === "stopped"
			&& (ledger.stopReason === "unknown" || ledger.stopReason === "table-stopped")) releasedCells.add(entry.index!);
		else releasedCells.delete(entry.index!);
		const ownReleasedUnknown = entry.type === "table-stop-release" && entry.campaignId === ledger.campaignId && ledger.state === "stopped"
			&& ledger.runs[entry.index - 1]?.status === (interruptedRelease(entries, entry) ? "interrupted" : "unknown")
			&& ledger.runs[entry.index - 1]?.goalRunId === (entry.preStart ? undefined : entry.goalRunId)
			&& ledger.runs[entry.index - 1]?.settledCostMicros === undefined;
		if ((entry.type === "run" && entry.status === "infra-failed") || (entry.type === "table-stop-release" && !ownReleasedUnknown)) failed.push(entry);
		if (entry.type === "release" || entry.type === "table-stop-release") last.delete(entry.index); else last.set(entry.index, entry);
	}
	// JK: every infra-failed run the journal records is in the ledger's restarts of that shard, with the same charge.
	// KB: and the same backoff end (a removed or moved wait is a difference).
	for (const entry of failed) {
		const run = ledger.runs[entry.index! - 1];
		if (!run?.restarts?.some((r) => r.goalRunId === entry.goalRunId && r.preStartStopSeq === entry.preStart?.stopSeq && r.chargedMicros === entry.settledCostMicros
			&& (r.notBefore ?? null) === (entry.notBefore ?? null)))
			return `run ${entry.index} infra restart differs from the journal`;
	}
	for (const [index, entry] of last) {
		const run = ledger.runs[index - 1];
		if (!run) return `the journal names run ${index}, which the ledger lacks`;
		if (entry.type === "run" && entry.status === "infra-failed") continue;
		// JK: a crash after the ledger recorded the restart but before its journal entry: the journal's last word on this
		// shard is the restarted (failed) Goal run, which the ledger already holds among its restarts.
		if (entry.type === "run" && entry.goalRunId !== undefined && run.goalRunId !== entry.goalRunId
			&& run.restarts?.some((r) => r.goalRunId === entry.goalRunId)) continue;
		if (run.status === "pending" || run.status === "refused-drift") return `run ${index} was started (journal) but the ledger says ${run.status}`;
		if (entry.type !== "run") continue;
		if (entry.goalRunId !== undefined && run.goalRunId !== entry.goalRunId) return `run ${index} has a different Goal run than the journal`;
		// a9r (engine review R4): the stopping campaign's ledger still holds the released run as its UNKNOWN without a cost when the
		// KP release was journaled but its successor was not created (a write failed in between); the release check completes it.
		if (releasedCells.has(index) && run.status === "unknown" && run.settledCostMicros === undefined && run.goalRunId === entry.goalRunId) continue;
		if (entry.status && JOURNAL_FINAL.has(entry.status)
			&& (run.status !== entry.status || run.settledCostMicros !== entry.settledCostMicros)) return `run ${index} differs from the journal`;
	}
	return null;
}

/** Journal a run's state AFTER the ledger that holds it was written. */
async function journalRun(store: GoalCampaignStore, run: GoalCampaignRunEntry, now: number): Promise<void> {
	await appendJournal(store, runJournalBody(store, run), now);
}

function runJournalBody(store: GoalCampaignStore, run: GoalCampaignRunEntry): GoalCampaignJournalBody {
	return { type: "run", campaignId: store.campaignId, index: run.index, status: run.status,
		...(run.goalRunId !== undefined ? { goalRunId: run.goalRunId } : {}),
		...(run.settledCostMicros !== undefined ? { settledCostMicros: run.settledCostMicros } : {}) };
}

interface SettlementFence { readonly entry: GoalCampaignJournalEntry; readonly beforeSha256: string }
const ledgerDigest = (ledger: GoalCampaignLedger): string => sha(canonical(ledger));

async function beginSettlement(store: GoalCampaignStore, run: GoalCampaignRunEntry, at: number): Promise<SettlementFence | undefined> {
	if (!store.consent.binding.partition) return;
	const beforeSha256 = ledgerDigest(await store.readLedger());
	const body = { type: "settling" as const, campaignId: store.campaignId, settlementIndex: run.index, goalRunId: run.goalRunId, attempt: attemptOf(run) };
	const matches = (e: GoalCampaignJournalEntry) => e.campaignId === body.campaignId && e.settlementIndex === body.settlementIndex
		&& e.goalRunId === body.goalRunId && e.attempt === body.attempt;
	const intent = await appendJournal(store, body, at, (entries) => pendingSettlements(entries).some(matches));
	if (intent) return { entry: intent, beforeSha256 };
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	const entry = journal.ok && pendingSettlements(journal.entries).find(matches);
	return entry ? { entry, beforeSha256 } : tamper("the settlement fence changed");
}

const settlementPath = (store: GoalCampaignStore, seq: number) => join(journalDirOf(store), "settlements", `${seq}.json`);

async function completeSettlement(store: GoalCampaignStore, intent: GoalCampaignJournalEntry, body: GoalCampaignJournalBody, now: number): Promise<void> {
	await appendJournal(store, { ...body, settlementSeq: intent.seq, attempt: intent.attempt }, now,
		(entries) => !pendingSettlements(entries).some((e) => e.seq === intent.seq));
}

interface StagedSettlement {
	readonly schema: "goal-campaign-settlement-v2";
	readonly fenceSha256: string;
	readonly beforeSha256: string;
	readonly after: GoalCampaignLedger;
	readonly terminal: GoalCampaignJournalBody;
}

async function settlementStop(store: GoalCampaignStore, ledger: GoalCampaignLedger, body: GoalCampaignJournalBody): Promise<void> {
	const reason = ledger.state === "stopped" ? ledger.stopReason : undefined;
	if (reason && TABLE_STOPPING.has(reason) && (!body.status || STOPPING[body.status] !== reason))
		await recordTableStop(store, reason, ledger.updatedAt, ledger.stopDetail);
}

async function writeSettlement(store: GoalCampaignStore, ledger: GoalCampaignLedger, body: GoalCampaignJournalBody,
	now: number, fence?: SettlementFence): Promise<void> {
	ledger.updatedAt = now;
	if (fence) {
		const path = settlementPath(store, fence.entry.seq);
		const staged: StagedSettlement = { schema: "goal-campaign-settlement-v2", fenceSha256: sha(canonical(fence.entry)),
			beforeSha256: fence.beforeSha256, after: ledger, terminal: body };
		const prior = await readOptionalJson(path);
		// The r1 staging format held only the body. Keep accepting an exact retry of that older format.
		await publishMatchingFile(path, prior !== null && canonical(prior) === canonical(body) ? body : staged, "settlement");
		await syncFileAndDirectory(dirname(path));
		await settlementStop(store, ledger, body);
	}
	await store.writeLedger(ledger);
	if (fence) await completeSettlement(store, fence.entry, body, now);
	else await appendJournal(store, body, now);
}

function settlementBody(owner: GoalCampaignStore, intent: GoalCampaignJournalEntry, ledger: GoalCampaignLedger): GoalCampaignJournalBody | null {
	const run = ledger.runs[intent.settlementIndex! - 1];
	if (!run || run.index !== intent.settlementIndex) return null;
	const failed = run.restarts?.[intent.attempt!];
	if (failed && failed.goalRunId === intent.goalRunId) return restartJournalBody(owner, run.index, failed);
	if (attemptOf(run) === intent.attempt && run.goalRunId === intent.goalRunId && (JOURNAL_FINAL.has(run.status) || run.status === "paused"))
		return runJournalBody(owner, run);
	return null;
}

/** Under the current worker's mutation lock. Siblings may acknowledge a matching durable ledger, never write it. */
async function recoverSettlements(store: GoalCampaignStore, journal: readonly GoalCampaignJournalEntry[], now: number): Promise<GoalCampaignStepResult | undefined> {
	let ownResult: GoalCampaignStepResult | undefined;
	for (const intent of pendingSettlements(journal)) {
		const index = intent.settlementIndex, attempt = intent.attempt;
		if (!count(index, 1) || !count(attempt)) continue;
		const own = intent.campaignId === store.campaignId;
		let owner: GoalCampaignStore, raw: unknown, current: GoalCampaignLedger;
		const path = settlementPath(store, intent.seq);
		try {
			const dir = campaignDir(cwdOf(store), intent.campaignId);
			const consent = own ? store.consent : await readConsentRecord(dir, intent.campaignId);
			if (consent.binding.tableSha256 !== store.consent.binding.tableSha256 || !consent.binding.partition
				|| !goalCampaignOwns(consent.binding.partition, index)) continue;
			owner = own ? store : storeFor(dir, consent, store.shards);
			raw = JSON.parse(await readFile(path, "utf8"));
			current = await readRawLedger(owner);
			if (intent.goalRunId !== undefined && !await runRecordIn(owner, index, attempt)) continue;
		} catch (error) {
			if (own && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			continue;
		}
		let final = current;
		let body: GoalCampaignJournalBody | null;
		if (isRecord(raw) && raw.schema === "goal-campaign-settlement-v2") {
			const staged = raw as unknown as StagedSettlement;
			final = staged.after;
			body = settlementBody(owner, intent, final);
			if (staged.fenceSha256 !== sha(canonical(intent)) || final.campaignId !== owner.campaignId
				|| final.bindingSha256 !== owner.consent.bindingSha256 || !body || canonical(body) !== canonical(staged.terminal)) {
				if (own) refuse("the staged run settlement differs from its fence");
				continue;
			}
			const currentSha = ledgerDigest(current), afterSha = ledgerDigest(final);
			if (own) {
				const trusted = trustedLedger.get(store);
				if (trusted !== undefined && sha(trusted) !== currentSha && sha(trusted) !== staged.beforeSha256)
					refuse("the staged run settlement differs from the trusted ledger");
			}
			if (currentSha !== afterSha) {
				if (!own) continue;
				const run = current.runs[index - 1];
				if (currentSha !== staged.beforeSha256 || !run || attemptOf(run) !== attempt || run.goalRunId !== intent.goalRunId
					|| (run.status !== "running" && run.status !== "starting" && run.status !== "paused"))
					return refuse("the staged run settlement's ledger precondition changed");
				await syncFileAndDirectory(path);
				await syncFileAndDirectory(dirname(path));
				await settlementStop(owner, final, body);
				await owner.writeLedger(final);
			}
		} else {
			// r1 body-only staging can still be acknowledged against an already written ledger.
			body = settlementBody(owner, intent, current);
			if (!body || canonical(raw) !== canonical(body)) continue;
			await settlementStop(owner, final, body);
		}
		// Sync before admitting from an atomic rename which another process may still be making durable.
		await syncFileAndDirectory(join(owner.dir, "ledger.json"));
		await completeSettlement(store, intent, body, now);
		if (own) {
			if (trustedLedger.has(store)) trustedLedger.set(store, canonical(final));
			ownResult = final.state === "stopped" ? { kind: "stopped", reason: final.stopReason ?? "unknown" }
				: final.state === "paused" ? { kind: "paused" } : { kind: "ran", index, status: body.status! };
		}
	}
	return ownResult;
}

async function readRawLedger(store: GoalCampaignStore): Promise<GoalCampaignLedger> {
	const ledger: unknown = JSON.parse(await readFile(join(store.dir, "ledger.json"), "utf8"));
	if (!isRecord(ledger) || ledger.schema !== "goal-campaign-ledger-v1" || ledger.campaignId !== store.consent.campaignId
		|| ledger.bindingSha256 !== store.consent.bindingSha256 || !Array.isArray(ledger.runs) || ledger.runs.length !== store.consent.binding.runs)
		return refuse("campaign ledger does not match its consent");
	return ledger as unknown as GoalCampaignLedger;
}

/** A run-consent record of `index` in this campaign or a campaign it continues (consent chain re-verified).
 * IZ-N4: this restart-time check is structural only; the per-process MAC cannot be checked after a restart (the key is
 * gone). A planted record therefore is NOT refused here; what makes a reopened ledger trustworthy is the cross-check
 * with each run's own Goal run record (observe) and with the per-table journal (ledger ⊇ journal). */
async function runRecordIn(store: GoalCampaignStore, index: number, attempt = 0): Promise<boolean> {
	let dir = store.dir, consent: GoalCampaignConsentRecord = store.consent;
	for (let depth = 0; depth < 32; depth++) {
		try {
			const record: unknown = JSON.parse(await readFile(join(dir, "runs", runConsentName(index, attempt)), "utf8"));
			if (isRecord(record) && record.schema === "goal-campaign-run-consent-v1" && record.campaignId === consent.campaignId
				&& record.campaignBindingSha256 === consent.bindingSha256 && record.index === index
				&& (record.attempt ?? 0) === attempt) return true;
		} catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false; }
		if (!consent.continues) return false;
		dir = campaignDir(dirname(dirname(dirname(dir))), consent.continues);
		consent = await readConsentRecord(dir, consent.continues);
	}
	return false;
}

const NEEDS_RECORD: ReadonlySet<GoalCampaignRunStatus> = new Set(["achieved", "not-achieved", "format-failure", "paused", "unknown-trial"]);
const SETTLED: ReadonlySet<GoalCampaignRunStatus> = new Set(["achieved", "not-achieved", "format-failure"]);

/**
 * IX-M3: a ledger this process did not write (reopened after restart, or for resume) is re-derived before use: the stop line
 * and per-run ceiling must be the consented ones; a run counted as done must have its campaign run-consent record and its
 * authoritative Goal run status must give the same status and cost; a not-started run must have no record; the settled
 * total must be the sum of the runs. Any mismatch stops the campaign (\"tampered\"); nothing is repaired.
 * IZ: a campaign a continuation replaced stops as "superseded"; the ledger must contain every claim and run status the
 * per-table journal recorded for this campaign and the campaigns it continues (a broken journal chain is tampering too).
 */
export async function verifyGoalCampaignLedger(store: GoalCampaignStore, port: Pick<GoalCampaignRunPort, "observe">,
	now: () => number = Date.now): Promise<{ readonly kind: "verified"; readonly ledger: GoalCampaignLedger }
		| { readonly kind: "stopped"; readonly reason: "tampered" | "superseded" }
		| { readonly kind: "retry"; readonly reason: string }> {
	await assertPartitionForkCommitted(store);
	if (await goalCampaignSuccessor(store) !== null) return await stopWith(store, null, now, "superseded");
	return await withPartitionMutation(store, async () => {
		if (await goalCampaignSuccessor(store) !== null) return await stopWith(store, null, now, "superseded");
		await recoverPartitionTransitions(store, now());
		return await verifyLedgerRecords(store, port, now);
	});
}

async function observeRun(port: Pick<GoalCampaignRunPort, "observe">, id: string): Promise<GoalCampaignRunObservation> {
	try { return await port.observe(id); } catch { return null; }
}

async function verifyLedgerRecords(store: GoalCampaignStore, port: Pick<GoalCampaignRunPort, "observe">, now: () => number, markTampered = true, tableVerdict = false):
	ReturnType<typeof verifyGoalCampaignLedger> {
	const ledger = await readRawLedger(store);
	const binding = store.consent.binding;
	let problem: string | null = null;
	let lineage: Set<string> | null = null;
	const journal = await readJournal(journalDirOf(store), binding.tableSha256);
	if (!journal.ok) {
		if (binding.partition) return { kind: "stopped", reason: "tampered" }; // no durable veto can be appended
		problem = "the campaign journal of this table was changed outside Pi";
	}
	else {
		try { lineage = lineageOf(store, await consentChain(store)); } catch { problem = "an earlier campaign's consent record is damaged"; }
		if (lineage) problem = journalDifference(ledger, journal.entries, lineage);
	}
	if (ledger.stopLineMicros !== binding.stopLineMicros || ledger.perRunCeiling !== binding.perRunCeiling) problem = "stop line or ceiling differs from the consent";
	if (canonical(ledger.partition ?? null) !== canonical(binding.partition ?? null)) problem = "worker partition differs from the consent";
	let sum = 0, restartsTotal = 0;
	for (let i = 0; !problem && i < ledger.runs.length; i++) {
		const run = ledger.runs[i]!;
		if (!isRecord(run) || run.index !== i + 1) { problem = `run ${i + 1} entry damaged`; break; }
		// JK: restarts only under the sealed rule of this consent, within its caps, each with its consent record, its sealed
		// charge, and a Goal run whose own records still show the orchestration-only failure.
		if (run.restarts !== undefined) {
			const rule = binding.infraRestart;
			if (!rule || !Array.isArray(run.restarts) || run.restarts.length < 1 || run.restarts.length > rule.perShard) { problem = `run ${run.index} restarts outside the consented rule`; break; }
			for (let j = 0; !problem && j < run.restarts.length; j++) {
				const restart = run.restarts[j]!;
				const v2 = v2plus(rule);
				// KB (v3): a recorded wait is exactly the sealed backoff of that restart (restarts recorded under v2 have none).
				const waitOk = restart.notBefore === undefined || (v3plus(rule) && count(restart.endedAt)
					&& restart.notBefore === restart.endedAt + (rule.backoffMs?.[j] ?? Number.NaN));
				if (isRecord(restart) && restart.preStartStopSeq !== undefined) {
					if (!v4(rule) || !waitOk || !lineage || !await verifyPreStartRestart(store, journal.entries, lineage, run.index, j, restart))
						problem = `run ${run.index} pre-start restart ${j + 1} differs from its void or release`;
					restartsTotal++;
					continue;
				}
				if (!isRecord(restart) || typeof restart.goalRunId !== "string" || !waitOk
					|| !(v2 ? count(restart.chargedMicros) && restart.chargedMicros >= rule.chargeMicros : restart.chargedMicros === rule.chargeMicros)
					|| !await runRecordIn(store, run.index, j)) { problem = `run ${run.index} restart ${j + 1} damaged`; break; }
				const observed = await observeRun(port, restart.goalRunId);
				const release = journal.entries.find((entry) => entry.type === "table-stop-release" && !reclassifies(entry) && !entry.preStart
					&& entry.index === run.index && entry.goalRunId === restart.goalRunId);
				const interrupt = release && interruptedRelease(journal.entries, release);
				const releaseMatches = !release || (lineage?.has(release.campaignId) && restart.endedAt === release.at
					&& restart.notBefore === release.notBefore && restart.chargedMicros === release.settledCostMicros
					&& restartHistory(journal.entries, run.index, release.seq).length === j
					&& restart.notBefore === release.at + (rule.backoffMs?.[j] ?? Number.NaN));
				if (releaseMatches && interrupt && v4(rule) && observed?.status === "interrupted" && observed.interruptedProofRetry)
					return { kind: "retry", reason: "workflow inventory is not yet readable for an interrupted restart; try again" };
				const matches = releaseMatches && (interrupt ? v4(rule) && beforePaidInterrupt(observed) && restart.chargedMicros === rule.chargeMicros
					: observed?.status === "unknown" && (observed.orchestrationOnly === true || (v2 && observed.paidUnbilled === true) || (v4(rule) && observed.unsentOnly === true)));
				if (!matches) problem = `run ${run.index} restart ${j + 1} differs from its Goal run record`;
				sum += restart.chargedMicros; restartsTotal++;
			}
			if (problem) break;
			if (restartsTotal > rule.perCampaign) { problem = "more restarts than the consented rule allows"; break; }
		}
		const recorded = await runRecordIn(store, run.index, attemptOf(run));
		if ((run.status === "pending" || run.status === "refused-drift") && recorded) problem = `run ${run.index} has a consent record but is marked ${run.status}`;
		else if (NEEDS_RECORD.has(run.status) && (!recorded || typeof run.goalRunId !== "string")) problem = `run ${run.index} is marked ${run.status} without its campaign consent`;
		else if (run.status === "unknown-trial") {
			// JV-C4: only under the sealed allowance, within its max, and the Goal run still reads UNKNOWN at the same bounded cost.
			const observed = await observeRun(port, run.goalRunId!);
			if (!binding.unknownTrials || ledger.runs.filter((entry) => entry.status === "unknown-trial").length > binding.unknownTrials.max
				|| !observed || observed.status !== "unknown" || (observed.settledCostMicros !== run.settledCostMicros
					// LD: a cell recorded under the superseded KQ bound rule still reads exactly that bound (until re-bounded).
					&& !(binding.unknownBound === undefined && count(observed.legacyBoundMicros) && observed.legacyBoundMicros === run.settledCostMicros)))
				problem = `run ${run.index} unknown-trial differs from the consented rule or its Goal run record`;
		}
		else if (SETTLED.has(run.status)) {
			const observed = await observeRun(port, run.goalRunId!);
			if (!observed || observed.status === "running" || observed.status !== run.status || observed.settledCostMicros !== run.settledCostMicros)
				problem = `run ${run.index} differs from its Goal run record`;
		}
		if (run.settledCostMicros !== undefined) {
			if (!count(run.settledCostMicros)) problem = `run ${run.index} cost damaged`;
			else sum += run.settledCostMicros;
		}
	}
	if (!problem && ledger.settledCostMicros !== sum) problem = "settled cost differs from the runs";
	if (problem) return markTampered ? await stopWith(store, ledger, now, "tampered", tableVerdict) : { kind: "stopped", reason: "tampered" };
	trustedLedger.set(store, canonical(ledger));
	reverified.add(store);
	verifiedRunObservers.set(store, port);
	return { kind: "verified", ledger };
}

/** C3: reserve a table ordinal BEFORE writing a cell/restart. Journal-only history occupies initial ordinals;
 * entries with a reservation already occupy their slot (never add the journal count to the slot count).
 * Every contender for an ordinal uses the same exclusive link; a crash may burn room but never manufactures it. */
async function reserveTableSlot(store: GoalCampaignStore, kind: "unknown-trial" | "restart", max: number, goalRunId: string,
	beforeLink?: () => Promise<void>): Promise<boolean> {
	const dir = journalDirOf(store), tableSha256 = store.consent.binding.tableSha256;
	const journal = await readJournal(dir, tableSha256);
	if (!journal.ok) return tamper("the campaign journal of this table was changed outside Pi");
	const used = kind === "unknown-trial" ? goalCampaignUnknownTrialCount(journal.entries)
		: journal.entries.filter((e) => (e.type === "run" && e.status === "infra-failed") || (e.type === "table-stop-release" && !reclassifies(e))).length;
	for (let n = 1; n <= max; n++) {
		const file = join(dir, "slots", `${kind}-${n}.json`);
		if (n > used && await writeJsonExclusive(file, { schema: "goal-campaign-table-slot-v1", tableSha256, kind, n, goalRunId },
			undefined, campaignCommitFence(beforeLink))) {
			await syncFileAndDirectory(file);
			await syncFileAndDirectory(dirname(file));
			return true;
		}
		// A reservation belongs to the run (including a retry of a sanctioned release), not to the caller.
		try {
			const slot: unknown = JSON.parse(await readFile(file, "utf8"));
			if (!isRecord(slot) || slot.schema !== "goal-campaign-table-slot-v1" || slot.tableSha256 !== tableSha256 || slot.kind !== kind
				|| slot.n !== n || typeof slot.goalRunId !== "string") return tamper("table quota slot damaged");
			if (slot.goalRunId === goalRunId) {
				await syncFileAndDirectory(file);
				await syncFileAndDirectory(dirname(file));
				return true;
			}
		} catch (error) { if (n > used || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
	}
	return false;
}

type AdmissionBlock = { reason: GoalCampaignStopReason; detail: string } | { settlementIndex: number }
	| { publicationIndex: number; publicationCampaignId: string };
function sharedStartBlock(store: GoalCampaignStore, ledger: GoalCampaignLedger, entries: readonly GoalCampaignJournalEntry[]): AdmissionBlock | null {
	const view = goalCampaignTableViewOf(true, entries, store.consent.binding.inFlightBoundMicros ?? Number.MAX_SAFE_INTEGER);
	if (view.tableStop) return { reason: "table-stopped", detail: `${view.tableStop.campaignId} stopped (${view.tableStop.reason})` +
		`${view.tableStop.detail ? `: ${view.tableStop.detail}` : ""}; no worker of this table starts a new run` };
	if (view.unknownCostRuns > 0) return { reason: "table-stopped", detail: `${view.unknownCostRuns} run(s) of this table have unknown cost` };
	const settlementIndex = view.pendingSettlements?.[0];
	if (settlementIndex !== undefined) return { settlementIndex };
	const publicationIndex = view.pendingPublications?.[0];
	if (publicationIndex !== undefined) return { publicationIndex, publicationCampaignId: pendingPublications(entries)[0]!.campaignId };
	const total = view.settledCostMicros + view.inFlightBoundMicros;
	if (total >= ledger.stopLineMicros) return { reason: "stop-line", detail: `table-wide settled ${formatCostCap(view.settledCostMicros)} + ` +
		`${view.inFlight.length} run(s) going in all workers (bound ${formatCostCap(view.inFlightBoundMicros)}) reached the shared stop line ` +
		`${formatCostCap(ledger.stopLineMicros)}` };
	return null;
}

async function sharedStartCheck(store: GoalCampaignStore, ledger: GoalCampaignLedger): Promise<AdmissionBlock | null> {
	if (!store.consent.binding.partition) return null;
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	if (!journal.ok) tamper("the campaign journal of this table was changed outside Pi");
	return sharedStartBlock(store, ledger, journal.entries);
}

async function blockedStart(store: GoalCampaignStore, ledger: GoalCampaignLedger, block: AdmissionBlock, now: number): Promise<GoalCampaignStepResult> {
	if ("settlementIndex" in block) return { kind: "waiting", index: block.settlementIndex, until: now + 250, settlement: true };
	if ("publicationIndex" in block) return { kind: "waiting", index: block.publicationIndex, until: now + 250,
		publication: true, publicationCampaignId: block.publicationCampaignId };
	const stop = { kind: "stopped", reason: block.reason } as const;
	finish(ledger, stop); ledger.stopDetail = block.detail; ledger.updatedAt = now; await store.writeLedger(ledger);
	return stop;
}

/** One durable campaign step. The ledger is written BEFORE a run starts (a crash then reads as UNKNOWN, never a retry). */
export async function stepGoalCampaign(store: GoalCampaignStore, port: GoalCampaignRunPort, now: () => number = Date.now): Promise<GoalCampaignStepResult> {
	if ((store.consent.binding.codeTools || store.shards.some(s => s.codeTools)) && !goalCampaignCodeToolsQualified(store.shards))
		return refuse("code-tools paid campaigns are disabled");
	const estimateRefusal = goalCampaignContextEstimateRefusal(store.consent.binding.codeTools?.limits);
	if (estimateRefusal) return refuse(estimateRefusal);
	return await withStepLock(store, async (releaseMutation) => {
		// IZ (review N8): a tamper found while writing (CAS, journal) stops the campaign instead of escaping as a command error.
		let result: GoalCampaignStepResult;
		try { result = await stepLocked(store, port, now, releaseMutation); }
		catch (error) { if (error instanceof GoalCampaignTamperError) result = await stopTampered(store, null, now); else throw error; }
		// JP: UNKNOWN / drift / tamper / ... in this worker stops every worker of the table from starting new runs.
		await propagateTableStop(store, result, now);
		return result;
	});
}

// Control must remain writable during observation (which can wait on a run), but not during
// continuation publication. Both operations use this same cross-process mutation lease.
const campaignPublication = new AsyncLocalStorage<() => Promise<void>>();
const campaignSourceMutation = new AsyncLocalStorage<{ store: GoalCampaignStore; assertOwner: () => Promise<void> }>();
function campaignCommitFence(extra?: () => Promise<void>): (() => Promise<void>) | undefined {
	const owner = campaignPublication.getStore();
	return owner && extra ? async () => { await owner(); await extra(); } : owner ?? extra;
}

async function withCampaignControlLease<T>(store: GoalCampaignStore, work: () => Promise<T>, sourceOwner?: () => Promise<void>): Promise<T> {
	const lease = await acquireGoalCampaignMutationLease(cwdOf(store), store.campaignId, store.dir, 2_000, "campaign-publication");
	if (!lease) return refuse(`campaign ${store.campaignId} is publishing or recording control; this request was not applied, retry`);
	const fence = sourceOwner ? async () => { await sourceOwner(); await lease.assertOwner(); } : lease.assertOwner;
	try { await fence(); return await campaignPublication.run(fence, work); }
	finally { await lease.release(); }
}

async function withContinuationCommit<T>(store: GoalCampaignStore, work: () => Promise<T>): Promise<T> {
	const mutation = campaignSourceMutation.getStore();
	if (mutation?.store !== store) return refuse("continuation source mutation lease unavailable");
	return await withCampaignControlLease(store, async () => {
		if ((await store.readControl()).cancel) return refuse(`campaign ${store.campaignId} was cancelled; continuation was not applied`);
		return await work();
	}, mutation.assertOwner);
}

async function withStepLock<T>(store: GoalCampaignStore, fn: (releaseMutation: () => Promise<void>) => Promise<T>): Promise<T> {
	const previous = stepLocks.get(store) ?? Promise.resolve();
	let release!: () => void;
	const mine = new Promise<void>((resolve) => { release = resolve; });
	stepLocks.set(store, previous.then(() => mine, () => mine));
	await previous.catch(() => undefined);
	try {
		const key = await realpath(store.dir);
		const earlier = mutationLocks.get(key) ?? Promise.resolve();
		let unblock!: () => void;
		const held = earlier.then(() => new Promise<void>((resolve) => { unblock = resolve; }));
		mutationLocks.set(key, held);
		await earlier;
		let unlock: (() => Promise<void>) | undefined;
		let unlocking: Promise<void> | undefined;
		const releaseMutation = () => unlocking ??= (async () => {
			try { await unlock?.(); } finally { unblock(); if (mutationLocks.get(key) === held) mutationLocks.delete(key); }
		})();
		try {
			// LF: another process cannot start the paused source, continue it, or snapshot it at the same time.
			const lease = await acquireGoalCampaignMutationLease(cwdOf(store), store.campaignId, store.dir);
			if (!lease) return refuse(`campaign ${store.campaignId} is being changed by another Pi; retry when it is idle`);
			unlock = lease.release;
			return await campaignSourceMutation.run({ store, assertOwner: lease.assertOwner }, () => fn(releaseMutation));
		} finally { await releaseMutation(); }
	} finally { release(); }
}

/** Close a never-admitted generation with a journal CAS. An admitted generation is UNKNOWN unless the explicit
 * pre-confirmation release exists; neither an absent Goal run id nor an absent claim file proves a launch was unsent. */
async function recoverUnapprovedClaim(store: GoalCampaignStore, ledger: GoalCampaignLedger, run: GoalCampaignRunEntry, now: number): Promise<void> {
	const generation = run.admission!;
	const attempt = attemptOf(run), index = run.index;
	if (!/^[a-f0-9]{32}$/u.test(generation.id) || (generation.held !== "paused" && generation.held !== "running"))
		return tamper("the claim admission generation is damaged");
	const same = (e: GoalCampaignJournalEntry) => e.campaignId === store.campaignId && e.attempt === attempt && e.admissionId === generation.id;
	const ownClaim = (e: GoalCampaignJournalEntry) => e.type === "claim" && e.index === index && same(e);
	const ownDenial = (e: GoalCampaignJournalEntry) => e.type === "claim-denied" && e.deniedIndex === index && same(e);
	const written = await appendJournal(store, { type: "claim-denied", campaignId: store.campaignId, deniedIndex: index,
		attempt, admissionId: generation.id }, now, (entries) => entries.some((e) => ownClaim(e) || ownDenial(e)));
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	if (!journal.ok) return tamper("the claim admission journal is damaged");
	const claim = journal.entries.find(ownClaim);
	const denial = written ?? journal.entries.find(ownDenial);
	const release = claim && journal.entries.find((e) => e.seq > claim.seq && e.type === "release" && e.index === index && same(e));
	const proof = claim ? release : denial;
	if (!proof) return; // the port may already have been called
	if (await runRecordIn(store, index, attempt)) return tamper("a denied or released claim has a run consent record");
	await syncFileAndDirectory(journalEntryPath(journalDirOf(store), proof.seq));
	const path = claimPath(store, index, attempt);
	try {
		const raw: unknown = JSON.parse(await readFile(path, "utf8"));
		if (isRecord(raw) && raw.admissionId === generation.id) {
			if (raw.campaignId !== store.campaignId || raw.tableSha256 !== store.consent.binding.tableSha256
				|| raw.index !== index || (raw.attempt ?? 0) !== attempt) return tamper("the denied claim file does not match its generation");
			await unlink(path);
		}
	} catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
	await syncFileAndDirectory(dirname(path)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
	run.status = "pending"; delete run.startedAt; delete run.admission;
	if (release?.reason === "cancelled") finish(ledger, { kind: "stopped", reason: "cancelled" });
	else ledger.state = release ? "paused" : generation.held;
	ledger.updatedAt = now; await store.writeLedger(ledger);
}

const withPartitionMutation = <T>(store: GoalCampaignStore, work: () => Promise<T>) =>
	store.consent.binding.partition ? withStepLock(store, work) : work();

/** Repair already authorized writes without authorizing or observing a new run. All callers re-read the journal/ledger. */
async function recoverPartitionTransitions(store: GoalCampaignStore, now: number): Promise<GoalCampaignStepResult | undefined> {
	if (!store.consent.binding.partition) return;
	const wasTrusted = trustedLedger.has(store);
	try { return await replayPartitionTransitions(store, now); }
	finally {
		// Replaying one authorized transaction does not verify the other historical runs of a reopened ledger.
		if (!wasTrusted) trustedLedger.delete(store);
	}
}

async function replayPartitionTransitions(store: GoalCampaignStore, now: number): Promise<GoalCampaignStepResult | undefined> {
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	if (!journal.ok) return; // the ordinary verified/step checks handle the damaged journal
	const result = await recoverSettlements(store, journal.entries, now);
	const ledger = await readRawLedger(store);
	const stop = tableStops(journal.entries, true).active.find((e) => e.type === "table-stop" && e.campaignId === store.campaignId
		&& (e.reason === "drift" || e.reason === "already-run") && e.stopBeforeLedgerSha256 === ledgerDigest(ledger));
	if (stop) {
		await store.readLedger();
		await syncFileAndDirectory(journalEntryPath(journalDirOf(store), stop.seq));
		const decision = { kind: "stopped", reason: stop.reason! } as const;
		const run = stop.stopIndex === undefined ? undefined : ledger.runs[stop.stopIndex - 1];
		if (run && stop.reason === "drift") { run.status = "refused-drift"; run.endedAt = stop.at; }
		if (run && stop.reason === "already-run") { run.status = "pending"; delete run.startedAt; delete run.admission; }
		finish(ledger, decision);
		ledger.stopDetail = stop.detail; ledger.updatedAt = stop.at;
		await store.writeLedger(ledger);
		return decision;
	}
	const run = ledger.runs.find((r) => r.status === "starting" && r.admission);
	if (run) { await store.readLedger(); await recoverUnapprovedClaim(store, ledger, run, now); }
	return result;
}

/** Shared by both runners. Read control at the actual reset boundary, not before the host's resume checks.
 * Publish the existing ID as running before the engine can publish permission or reset tasks. A crash at
 * this point is observation-only on reopen; no new format, claim or run consent is needed. */
async function resumeCampaignRun(store: GoalCampaignStore, port: GoalCampaignRunPort, ledger: GoalCampaignLedger,
	run: GoalCampaignRunEntry, now: () => number): Promise<"resumed" | "unavailable" | "paused" | "cancelled"> {
	const mutation = campaignSourceMutation.getStore();
	if (mutation?.store !== store) return refuse("campaign resume mutation lease unavailable");
	if (!run.goalRunId) return "unavailable";
	let attempted = false, committed = false;
	let blocked: "paused" | "cancelled" | undefined;
	const commitReset = async (reset: () => Promise<void>) => {
		if (attempted) return refuse("campaign resume permission was already checked");
		attempted = true;
		await withCampaignControlLease(store, async () => {
			const control = await store.readControl();
			if (control.cancel || control.pause) {
				blocked = control.cancel ? "cancelled" : "paused";
				return refuse(`campaign ${blocked}; Goal resume was not applied`);
			}
			ledger.state = "running";
			run.status = "running"; ledger.updatedAt = now();
			await store.writeLedger(ledger);
			await journalRun(store, run, now());
			await campaignCommitFence()!();
			await reset();
			committed = true;
		}, mutation.assertOwner);
	};
	campaignResumeGates.set(commitReset, { cwd: resolve(cwdOf(store)), runId: run.goalRunId });
	const result = await (async () => {
		try { return await port.resumeInPlace(run.goalRunId!, commitReset); }
		catch (error) {
			if (attempted && !blocked) throw error;
			return false;
		} finally { campaignResumeGates.delete(commitReset); }
	})();
	if (blocked) return blocked;
	if (committed) return "resumed"; // The Goal may already have settled or been stopped by the time the host returns.
	if (result || attempted) return refuse("Goal resume did not complete its campaign publication");
	return "unavailable";
}

async function stepLocked(store: GoalCampaignStore, port: GoalCampaignRunPort, now: () => number,
	releaseMutation: () => Promise<void>): Promise<GoalCampaignStepResult> {
	await assertPartitionForkCommitted(store);
	// IZ-N1: a campaign a continuation replaced never steps again (checked under the step lock, before anything else).
	if (await goalCampaignSuccessor(store) !== null) return await stopWith(store, null, now, "superseded");
	const recovered = await recoverPartitionTransitions(store, now());
	if (!trustedLedger.has(store)) {
		const verified = await verifyLedgerRecords(store, port, now, true, true);
		if (verified.kind === "retry") return refuse(verified.reason);
		if (verified.kind === "stopped") return verified;
	}
	if (recovered) return recovered;
	let ledger: GoalCampaignLedger;
	try { ledger = await store.readLedger(); }
	catch (error) { if (error instanceof GoalCampaignTamperError) return await stopTampered(store, null, now); throw error; }
	const ceiling = store.consent.binding.perRunCeiling;
	if (ledger.stopLineMicros !== store.consent.binding.stopLineMicros || ledger.perRunCeiling !== ceiling) return await stopTampered(store, null, now);
	const control = await store.readControl();
	// Account for a cancelled open v2 row before checking live setup or resuming, including detached ledgers.
	const cancelledOpen = store.consent.binding.codeTools && control.cancel
		? ledger.runs.find(r => r.status === 'starting' || r.status === 'running' || r.status === 'paused') : undefined;
	let live: string | null = null;
	if (!cancelledOpen && (ledger.state === "running" || ledger.state === "paused")) {
		try { live = await port.currentBindingSha256(); } catch { live = null; }
	}
	let decision = cancelledOpen ? { kind: "observe", index: cancelledOpen.index } as const : decideGoalCampaignStep(ledger, live, control, now());
	const held = ledger.runs.find((run) => run.status === "paused");
	if (held && store.consent.binding.partition && decision.kind !== "observe") {
		const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
		if (!journal.ok) return stopTampered(store, ledger, now);
		// A failed staging write after an in-place resume refusal can also leave a fence on a held run.
		if (pendingSettlements(journal.entries).some((e) => e.campaignId === store.campaignId && e.settlementIndex === held.index
			&& e.goalRunId === held.goalRunId && e.attempt === attemptOf(held))) decision = { kind: "observe", index: held.index };
	}
	if (!liveConsent.has(store) && (decision.kind === "start" || decision.kind === "resume-run")) {
		if (store.consent.continues) return refuse("campaign successor needs Run consent on resume in this process");
		if (store.consent.binding.codeTools) return refuse("code-tools campaign needs Run consent on resume in this process");
	}
	// KB (v3): nothing startable yet (a restarted trial waits for its backoff): the ledger is unchanged; the runner waits.
	if (decision.kind === "waiting") return decision;
	const run = "index" in decision ? ledger.runs[decision.index - 1]! : undefined;
	if (decision.kind === "observe" && run) {
		// Restart (or a lost wait): only the recorded Goal run may be observed; nothing is started again.
		if (cancelledOpen && run.goalRunId) await port.cancel?.(run.goalRunId).catch(() => undefined);
		let outcome = run.goalRunId ? await observeRun(port, run.goalRunId) : null;
		if (outcome?.status === "running") {
			outcome = await port.checkObservedLiveRun?.(run.goalRunId!) ?? outcome;
			if (outcome.status === "running") return { kind: "waiting", index: run.index, until: now() + 250, liveRun: true };
		}
		const latestControl = await store.readControl();
		const intent = await beginSettlement(store, run, now());
		delete run.admission;
		if (await reserveInfraRestart(store, ledger, run, outcome, latestControl.cancel)) {
			await recordInfraFailed(store, ledger, run, now, outcome, intent);
			return { kind: "ran", index: run.index, status: "infra-failed" };
		}
		await settleOwnedRun(store, ledger, run, outcome, now(), await reserveUnknownTrial(store, ledger, run, outcome));
		const after = codeToolsCleanupFenced(store) ? { kind: "stopped", reason: "cleanup-unconfirmed" } as const
			: cancelledOpen ? { kind: "stopped", reason: "cancelled" } as const
			: decideGoalCampaignStep(ledger, live ?? ledger.bindingSha256, latestControl, now());
		if (after.kind === "stopped" || after.kind === "paused") finish(ledger, after);
		else if (run.status === "paused") ledger.state = "paused";
		await writeSettlement(store, ledger, runJournalBody(store, run), now(), intent);
		return after.kind === "stopped" || after.kind === "paused" ? after
			: run.status === "paused" ? { kind: "paused" } : { kind: "ran", index: run.index, status: run.status };
	}
	if (decision.kind === "resume-run" && run) {
		const resumed = await resumeCampaignRun(store, port, ledger, run, now);
		if (resumed === "cancelled" || resumed === "paused") {
			const result = resumed === "cancelled" ? { kind: "stopped", reason: "cancelled" } as const : { kind: "paused" } as const;
			finish(ledger, result); ledger.updatedAt = now(); await store.writeLedger(ledger);
			return result;
		}
		if (resumed === "unavailable") {
			const intent = await beginSettlement(store, run, now());
			run.status = "interrupted"; run.endedAt = now();
			const stop = { kind: "stopped", reason: "interrupted" } as const;
			finish(ledger, stop);
			await writeSettlement(store, ledger, runJournalBody(store, run), now(), intent);
			return stop;
		}
		if (!store.consent.binding.partition) await releaseMutation(); // serial: allow observation of the durable running entry
		return await waitRun(store, port, ledger, run, now);
	}
	if (decision.kind === "start" && run) {
		if (codeToolsCleanupFenced(store)) return await stopWith(store, ledger, now, 'cleanup-unconfirmed');
		if (store.consent.binding.codeTools) {
			const current = await readGoalCampaignPlan(store.consent.planPath);
			if (assertGoalCampaignCodeToolsApproval(current, dirname(current.planPath)) !== store.consent.binding.approvalSha256)
				return refuse('code-tools approval record changed since consent');
			if (current.tableSha256 !== store.consent.binding.tableSha256 || current.shardListSha256 !== store.consent.binding.shardListSha256
				|| dirname(current.planPath) !== dirname(dirname(dirname(store.dir))) || canonical(current.shards) !== canonical(store.shards))
				return refuse('code-tools approved plan differs');
			codeToolsApprovedPlans.set(store, current);
		}
		// JP: before EVERY start of a worker: a table stop by any worker, then the SHARED stop line: table-wide settled cost
		// (every worker, from the per-table journal) + the start bound of every run still going in ANY worker.
		const partitionStop = await sharedStartCheck(store, ledger);
		if (partitionStop) return await blockedStart(store, ledger, partitionStop, now());
		const partition = store.consent.binding.partition;
		const admissionId = partition ? randomBytes(16).toString("hex") : undefined;
		if (admissionId) run.admission = { id: admissionId, held: ledger.state === "paused" ? "paused" : "running" };
		if (ledger.state === "paused") ledger.state = "running";
		run.status = "starting"; run.startedAt = now(); ledger.updatedAt = now();
		await store.writeLedger(ledger);
		const shard = store.shards[decision.index - 1]!;
		const attempt = attemptOf(run);
		// IZ-N1: the table-wide exclusive claim comes AFTER the ledger says starting (a crash here reads as UNKNOWN) and
		// BEFORE the run can start. A shard any campaign of this table already claimed is never started again.
		// JK: a restart under the sealed rule claims its own attempt exclusively (never a second claim of the same attempt).
		if (!await claimShard(store, shard.index, now(), attempt, admissionId)) {
			const detail = `run ${shard.index} was already started by a campaign of this table`;
			if (partition) await recordTableStop(store, "already-run", now(), detail, { ledger, index: run.index });
			run.status = "pending"; delete run.startedAt; delete run.admission;
			const stop = { kind: "stopped", reason: "already-run" } as const;
			finish(ledger, stop); ledger.stopDetail = detail;
			ledger.updatedAt = now(); await store.writeLedger(ledger);
			return stop;
		}
		let denied: AdmissionBlock | null = null;
		// The journal link is the admission point. Re-read the stop and budget on every CAS retry, not just before the claim file.
		const admitted = await appendJournal(store, { type: "claim", campaignId: store.campaignId, index: shard.index,
			...(partition ? { boundMicros: store.consent.binding.inFlightBoundMicros, attempt, admissionId } : {}) }, now(), partition ? (entries) => {
			denied = sharedStartBlock(store, ledger, entries);
			if (!denied && entries.some((e) => e.type === "claim-denied" && e.campaignId === store.campaignId
				&& e.deniedIndex === shard.index && e.attempt === attempt && e.admissionId === admissionId))
				return tamper("this claim generation was already denied");
			return denied !== null;
		} : undefined);
		if (!admitted) {
			await recoverUnapprovedClaim(store, ledger, run, now());
			return await blockedStart(store, ledger, denied!, now());
		}
		let goalRunId: string;
		const controller = shard.codeTools ? new AbortController() : undefined;
		if (controller) codeToolsStarts.set(store.dir, controller);
		try {
			if (controller) assertCodeToolsControlCurrent(store);
			goalRunId = await port.start(shard, { campaignId: store.campaignId, bindingSha256: ledger.bindingSha256, index: shard.index,
				...(attempt ? { attempt } : {}), ...(controller ? { signal: controller.signal } : {}) });
		} catch (error) {
			if (controller) codeToolsStarts.delete(store.dir);
			// IX-L4: the campaign confirm never said yes and a pause/cancel arrived in the starting window: the runtime created
			// no run (a declined consent creates none), so the shard is not started; the campaign pauses (or is cancelled).
			const held = await store.readControl();
			if (!confirmedRuns.get(store)?.has(runKey(shard.index, attempt)) && (held.pause || held.cancel)) {
				// Unlike a denied CAS, this claim WAS published. Only the existing explicit no-confirmation path may release it.
				await appendJournal(store, { type: "release", campaignId: store.campaignId, index: shard.index,
					...(admissionId ? { attempt, admissionId, ...(held.cancel ? { reason: "cancelled" as const } : {}) } : {}) }, now());
				if (admissionId) {
					await recoverUnapprovedClaim(store, ledger, run, now());
					return held.cancel ? { kind: "stopped", reason: "cancelled" } : { kind: "paused" };
				}
				run.status = "pending"; delete run.startedAt; delete run.endedAt;
				const result = held.cancel ? { kind: "stopped", reason: "cancelled" } as const : { kind: "paused" } as const;
				finish(ledger, result); ledger.updatedAt = now(); await store.writeLedger(ledger);
				await unlink(join(journalDirOf(store), "shards", claimName(shard.index, attempt))).catch(() => undefined);
				return result;
			}
			// The normal Goal launch refused or failed: whether anything was sent is not known here. IZ: the refusal is kept.
			const intent = await beginSettlement(store, run, now());
			delete run.admission;
			await settleOwnedRun(store, ledger, run, null, now());
			const stop = { kind: "stopped", reason: "unknown" } as const;
			finish(ledger, stop); ledger.stopDetail = `run ${shard.index} did not start: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`;
			await writeSettlement(store, ledger, runJournalBody(store, run), now(), intent);
			return stop;
		}
		// The durable "starting" entry already excludes this source from a fork. Release before publishing
		// "running" so an independently reopened store can observe it as soon as it sees the Goal run id.
		// V2 keeps the writer lease through validation and settlement; durable control uses a separate lease.
		if (!partition && !controller) await releaseMutation();
		delete run.admission;
		run.goalRunId = goalRunId; run.status = "running"; ledger.updatedAt = now();
		try {
			await store.writeLedger(ledger);
			// Cancel may have seen a starting ledger with no id. Now either the command sees the id or this recheck does.
			const cancelled = (await store.readControl()).cancel || controller?.signal.aborted;
			if (cancelled) await port.cancel?.(goalRunId).catch(() => undefined);
			await journalRun(store, run, now());
			if (controller && !cancelled) {
				try { await port.validateStarted?.(shard, goalRunId); }
				catch {
					controller.abort();
					await port.cancel?.(goalRunId).catch(() => undefined);
					const outcome = await observeCodeToolsUnknown(port, goalRunId);
					const intent = await beginSettlement(store, run, now());
					await settleOwnedRun(store, ledger, run, outcome, now());
					const stop = { kind: 'stopped', reason: codeToolsCleanupFenced(store) ? 'cleanup-unconfirmed' : 'unknown' } as const;
					finish(ledger, stop); ledger.stopDetail = `run ${shard.index} failed post-start consent validation`;
					await writeSettlement(store, ledger, runJournalBody(store, run), now(), intent);
					return stop;
				}
			}
			return await waitRun(store, port, ledger, run, now);
		} finally { if (controller) codeToolsStarts.delete(store.dir); }
	}
	// A binding that cannot be recomputed (a pinned file changed or vanished) is drift too.
	const at = now();
	const drift = decision.kind === "stopped" && decision.reason === "drift" && live !== ledger.bindingSha256 && ledger.state === "running";
	const next = drift ? ledger.runs.find((entry) => entry.status === "pending" && goalCampaignOwns(ledger.partition, entry.index)) : undefined;
	if (store.consent.binding.partition && decision.kind === "stopped" && TABLE_STOPPING.has(decision.reason))
		await recordTableStop(store, decision.reason, at, ledger.stopDetail, drift ? { ledger, index: next?.index } : undefined);
	if (next) { next.status = "refused-drift"; next.endedAt = at; }
	finish(ledger, decision);
	ledger.updatedAt = now(); await store.writeLedger(ledger);
	return decision;
}

/**
 * Thrown by a port's wait when the runner detaches (Pi session shutdown/replacement or exhausted observation retries).
 * The run is NOT settled: the ledger keeps it as running and the campaign is held as paused, so
 * `resume` first observes that run's own record (finished -> settled, interrupted -> resumes in place, unreadable ->
 * UNKNOWN as before) and the person chooses Run / Cancel again.
 */
export class GoalCampaignDetachedError extends Error {
	constructor(reason = "campaign runner stopped by its Pi session") { super(reason); this.name = "GoalCampaignDetachedError"; }
}

/** One v2 settlement rule for blocked, UNKNOWN, orphan, unreadable/lost wait and invalid observations.
 * The observed subtotal is already Goal + known paid usage; the sealed price is a whole-run fallback, not an addend. */
export function goalCampaignCodeToolsSettlement(shard: GoalCampaignShard, outcome: GoalCampaignRunOutcome | null, ceiling: number): GoalCampaignRunOutcome | null {
	if (!shard.codeTools) return outcome;
	const observed = count(outcome?.settledCostMicros) ? outcome!.settledCostMicros! : 0;
	if (outcome && outcome.status !== 'unknown' && outcome.status !== 'interrupted' && count(outcome.settledCostMicros)
		&& (outcome.requests === null ? outcome.status !== 'achieved' : count(outcome.requests) && outcome.requests <= ceiling)) return outcome;
	return { ...outcome, status: 'unknown', requests: outcome?.requests ?? null,
		settledCostMicros: Math.max(shard.codeTools.price.runWorstMicros, observed) };
}

async function settleOwnedRun(store: GoalCampaignStore, ledger: GoalCampaignLedger, run: GoalCampaignRunEntry,
	outcome: GoalCampaignRunOutcome | null, now: number, trialRoom = false) {
	if (outcome?.cleanupUnconfirmed) await recordCodeToolsCleanupFence(store, run.index);
	settle(ledger, run, goalCampaignCodeToolsSettlement(store.shards[run.index - 1]!, outcome, store.consent.binding.perRunCeiling),
		now, store.consent.binding.perRunCeiling, trialRoom);
}

async function observeCodeToolsUnknown(port: Pick<GoalCampaignRunPort, 'observe'>, id: string): Promise<GoalCampaignRunOutcome | null> {
	try { const observed = await port.observe(id); return observed && observed.status !== "running" ? { ...observed, status: "unknown" } : null; }
	catch { return null; }
}

async function waitRun(store: GoalCampaignStore, port: GoalCampaignRunPort, ledger: GoalCampaignLedger, run: GoalCampaignRunEntry,
	now: () => number): Promise<GoalCampaignStepResult> {
	let outcome: GoalCampaignRunOutcome | null;
	try { outcome = await port.wait(run.goalRunId!); }
	catch (error) {
		if (error instanceof GoalCampaignDetachedError && !(store.consent.binding.codeTools && (await store.readControl()).cancel)) {
			ledger.state = "paused"; ledger.updatedAt = now(); await store.writeLedger(ledger);
			return { kind: "paused" };
		}
		outcome = null;
		if (store.shards[run.index - 1]?.codeTools) {
			outcome = await observeCodeToolsUnknown(port, run.goalRunId!);
		}
	}
	// A partition's stopping run keeps its table-stop reason even when cancel also forbids a next start.
	const cancelled = (await store.readControl()).cancel;
	// JK: the sealed infra-restart rule (orchestration-only failure, no paid frame) puts the same shard back for one fresh run.
	const intent = await beginSettlement(store, run, now());
	if (await reserveInfraRestart(store, ledger, run, outcome, cancelled)) {
		await recordInfraFailed(store, ledger, run, now, outcome, intent);
		return { kind: "ran", index: run.index, status: "infra-failed" };
	}
	await settleOwnedRun(store, ledger, run, outcome, now(), await reserveUnknownTrial(store, ledger, run, outcome));
	const reason = codeToolsCleanupFenced(store) ? "cleanup-unconfirmed"
		: (store.consent.binding.partition ? STOPPING[run.status] : undefined) ?? (cancelled ? "cancelled" : STOPPING[run.status]);
	if (reason) finish(ledger, { kind: "stopped", reason });
	else if (run.status === "paused") ledger.state = "paused";
	await writeSettlement(store, ledger, runJournalBody(store, run), now(), intent);
	if (reason) return { kind: "stopped", reason };
	if (run.status === "paused") return { kind: "paused" };
	return { kind: "ran", index: run.index, status: run.status };
}
/** `/workflow goal status` campaign line: progress, cost vs stop line, current run, time left. */
export function formatGoalCampaignStatus(ledger: GoalCampaignLedger, _now?: number): string {
	// JP: a worker counts the runs of its own partition (the table-wide line is added by readGoalCampaignStatusLines).
	const own = ledger.runs.filter((run) => goalCampaignOwns(ledger.partition, run.index));
	const done = own.filter((run) => TERMINAL.has(run.status) && run.status !== "refused-drift").length;
	// JL: every run going (one line part each; the same text as before when one run is going).
	const going = ledger.runs.filter((run) => run.status === "starting" || run.status === "running" || run.status === "paused");
	const timed = ledger.runs.filter((run) => TERMINAL.has(run.status) && run.startedAt !== undefined && run.endedAt !== undefined);
	const perRun = timed.length ? timed.reduce((sum, run) => sum + (run.endedAt! - run.startedAt!), 0) / timed.length : ledger.expectedRunMs;
	const left = own.filter((run) => !TERMINAL.has(run.status)).length;
	// JL: run times are measured under the consented concurrency; up to N runs go at once.
	const parallel = ledger.concurrency !== undefined && count(ledger.concurrency, 2) ? ledger.concurrency : 1;
	const eta = ledger.state === "running" || ledger.state === "paused"
		? (perRun === null ? "time left unknown" : `about ${Math.max(1, Math.round(perRun * left / parallel / 3_600_000))} h left`) : "";
	const state = ledger.state === "stopped" ? `stopped (${ledger.stopReason ?? "unknown"}${ledger.stopDetail ? `: ${ledger.stopDetail}` : ""})` : ledger.state;
	const restarts = ledger.runs.reduce((total, run) => total + attemptOf(run), 0);
	const who = ledger.partition ? ` (worker ${ledger.partition.worker} of ${ledger.partition.workers})` : "";
	return [`Campaign ${ledger.campaignId}${who}: ${state}. ${done}/${own.length} runs`,
		...(restarts ? [`${restarts} failed run${restarts === 1 ? "" : "s"} restarted`] : []),
		// KB (v3): a restarted trial still in its sealed backoff.
		...ledger.runs.filter((run) => run.status === "pending" && goalCampaignNotBefore(run) > (_now ?? Date.now()))
			.map((run) => `run ${run.index} waits for its infra-restart backoff until ${new Date(goalCampaignNotBefore(run)).toISOString()}`),
		`${formatCostCap(ledger.settledCostMicros)} of stop line ${formatCostCap(ledger.stopLineMicros)}`,
		going.length ? going.map((run) => `run ${run.index} ${run.status}${run.goalRunId ? ` (${run.goalRunId})` : ""}`).join(", ")
			+ (going.length > 1 ? ` (${going.length} going at once)` : "") : "no run going",
		...(eta ? [eta] : [])].join(" · ");
}

function campaignDir(cwd: string, campaignId: string): string {
	if (!CAMPAIGN_ID.test(campaignId)) refuse("campaign id invalid");
	return join(resolve(cwd), ".pi", "workflow-campaigns", campaignId);
}

/** A consent record whose binding digest verifies AND whose campaign id ends with that digest (IX-M2). */
async function readConsentRecord(dir: string, campaignId: string): Promise<GoalCampaignConsentRecord> {
	const consent: unknown = JSON.parse(await readFile(join(dir, "consent.json"), "utf8"));
	if (!isRecord(consent) || consent.schema !== "goal-campaign-consent-v1" || consent.campaignId !== campaignId || !isRecord(consent.binding)
		|| typeof consent.bindingSha256 !== "string" || sha(canonical(consent.binding)) !== consent.bindingSha256
		|| !campaignId.endsWith(`-${consent.bindingSha256.slice(0, 12)}`)) return refuse("campaign consent record damaged");
	return consent as unknown as GoalCampaignConsentRecord;
}

function storeFor(dir: string, consent: GoalCampaignConsentRecord, shards: readonly GoalCampaignShard[]): GoalCampaignStore {
	const ledgerPath = join(dir, "ledger.json"), controlPath = join(dir, "control.json");
	const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));
	const store: GoalCampaignStore = {
		dir, campaignId: consent.campaignId, consent, shards,
		async readLedger() {
			const ledger = await readRawLedger(store);
			// IX-M3: once this module wrote or verified the ledger, any other change to it is tampering.
			const trusted = trustedLedger.get(store);
			if (trusted !== undefined && canonical(ledger) !== trusted) tamper("the campaign ledger was changed outside this campaign");
			return ledger;
		},
		async writeLedger(ledger) {
			// IX-L3: compare-and-swap against the ledger this store last wrote/verified (a second writer is refused).
			const trusted = trustedLedger.get(store);
			if (trusted !== undefined) {
				let current: string | null = null;
				try { current = canonical(JSON.parse(await readFile(ledgerPath, "utf8"))); } catch { current = null; }
				if (current !== trusted) tamper("the campaign ledger was changed by another writer");
			}
			const next = canonical(ledger);
			try { await writeJsonAtomicDurable(ledgerPath, ledger, undefined, campaignCommitFence()); }
			catch (error) {
				// A sync error after the rename does not turn our own write into a foreign overwrite. The
				// staged transaction still syncs its ledger again before acknowledging it to the table.
				if (await readRawLedger(store).then((current) => canonical(current) === next, () => false)) trustedLedger.set(store, next);
				throw error;
			}
			trustedLedger.set(store, next);
		},
		async readControl() {
			const cancelFenced = () => !!consent.binding.codeTools && codeToolsCancelFenced(dir);
			try {
				const control = await readJson(controlPath);
				return { pause: isRecord(control) && control.pause === true, cancel: cancelFenced() || (isRecord(control) && control.cancel === true) };
			} catch (error) {
				return { pause: (error as NodeJS.ErrnoException).code !== 'ENOENT', cancel: cancelFenced() };
			}
		},
		async requestControl(action) {
			return await withCampaignControlLease(store, async () => {
				const cancelV2 = action === "cancel" && !!consent.binding.codeTools;
				if (cancelV2) {
					// Fence this exact campaign before reading succession or inventory. Resume cannot clear this marker.
					const marker = codeToolsCancelPath(dir);
					await writeJsonExclusive(marker, { schema: "goal-code-tools-cancel-v1" }, undefined, campaignCommitFence());
					await syncFileAndDirectory(marker);
					codeToolsStarts.get(dir)?.abort();
				}
				let releaseHeld = false;
				let successionUnreadable: true | undefined;
				if (action === "cancel") {
					let guidance: string | undefined;
					try {
						const successor = await goalCampaignSuccessor(store);
						if (successor !== null) guidance = `has a continuation to ${successor}; cancel the successor(s) instead`;
						else {
							const journal = await readJournal(journalDirOf(store), consent.binding.tableSha256);
							const release = journal.entries.find(e => e.type === "table-stop-release" && e.campaignId === store.campaignId);
							if (release && !interruptedRelease(journal.entries, release))
								guidance = "already recorded a restart release; finish its continuation and cancel the successor";
							// A KI release without an intent has no child to cancel. Keep the release on hold, but veto publication.
							releaseHeld = !!release;
							if (cancelV2 && !journal.ok) successionUnreadable = true;
						}
					} catch (error) {
						if (!cancelV2) throw error;
						successionUnreadable = true;
					}
					if (guidance) return refuse(`${cancelV2 ? "cancel was recorded for this campaign only" : "cancel was not applied"}: campaign ${store.campaignId} ${guidance}`);
				}
				if (!cancelV2) {
					const current = await store.readControl();
					await writeJsonAtomicDurable(controlPath, action === "cancel" ? { pause: current.pause, cancel: true }
						: { pause: action === "pause", cancel: current.cancel }, undefined, campaignCommitFence());
				}
				// A raw snapshot is reporting only: cancellation does not depend on it.
				try {
					const ledger = await readRawLedger(store);
					const going = ledger.runs.flatMap(run => run.goalRunId && (run.status === "running"
						|| (action === "cancel" && (run.status === "starting" || run.status === "paused"))) ? [run.goalRunId] : []);
					const approvedStarting: number[] = [];
					for (const run of ledger.runs) {
						if (run.status === "starting" && !run.goalRunId && await readOptionalJson(join(store.dir, "runs", runConsentName(run.index, attemptOf(run)))))
							approvedStarting.push(run.index);
					}
					return { going, approvedStarting, releaseHeld, ...(successionUnreadable && { successionUnreadable }) };
				} catch { return { going: [], approvedStarting: [], releaseHeld, inventoryUnreadable: true, ...(successionUnreadable && { successionUnreadable }) }; }
			});
		},
	};
	return store;
}

/** After the person chose Run: the consent record is created exclusively (never overwritten), then the ledger. */
export async function createGoalCampaign(cwd: string, plan: GoalCampaignPlan, terms: GoalCampaignTerms, now: number,
	previous?: GoalCampaignStore): Promise<GoalCampaignStore> {
	// IZ-N1: a continuation is created under the earlier campaign's step lock, so it cannot step while it is retired.
	if (!previous) return await createLocked(cwd, plan, terms, now);
	return await withStepLock(previous, () => withContinuationCommit(previous, async () =>
		await retryContinuation(previous, plan, terms, "ordinary") ?? await createLocked(cwd, plan, terms, now, previous)));
}

async function createLocked(...args: Parameters<typeof publishCampaign>): Promise<GoalCampaignStore> {
	const [cwd, plan, terms] = args;
	if ((plan.codeTools || plan.shards.some(s => s.codeTools)) && !goalCampaignCodeToolsQualified(plan.shards))
		return refuse("code-tools paid campaigns are disabled");
	const estimateRefusal = goalCampaignContextEstimateRefusal(plan.codeTools?.limits);
	if (estimateRefusal) return refuse(estimateRefusal);
	// Authenticate the caller's DTO before using it to compute or reserve a campaign ID.
	if (plan.codeTools) assertGoalCampaignCodeToolsApproval(plan, await realpath(cwd));
	const dir = journalDir(join(resolve(cwd), ".pi"), plan.tableSha256);
	return await withTableCreationLease(cwd, dir, async () => {
		const intent = await readTableForkIntent(dir);
		const id = `campaign-${plan.tableId}-${goalCampaignBinding(plan, terms).bindingSha256.slice(0, 12)}`;
		if (intent?.successors.includes(id)) return refuse(`worker campaign ${id} is reserved by a partition fork`);
		await assertNoContinuationReservation(dir, id);
		return await publishCampaign(...args);
	});
}

async function publishCampaign(cwd: string, plan: GoalCampaignPlan, terms: GoalCampaignTerms, now: number,
	previous?: GoalCampaignStore, release?: { readonly goalRunId?: string; readonly preStart?: GoalCampaignPreStartRelease; readonly interruptedBeforePaid?: true; readonly index: number; readonly at: number;
		readonly chargedMicros: number; readonly notBefore: number; readonly clearedTamperVerdict?: true; readonly unknownTrial?: true },
	/** LA: runs still marked running whose Goal run was proven orphaned in this process (under the step lock); carried as
	 * running, so the continuation's first step settles each from its own records (UNKNOWN, bounded). */
	carryOrphans?: ReadonlySet<string>,
	/** LD: unknown-trial cells re-bounded under the corrected bound rule (journaled rules-amendment): carried at the new cost. */
	rebounds?: readonly GoalCampaignRebound[],
	publication?: { readonly kind: ContinuationKind; readonly cause: GoalCampaignJournalEntry }): Promise<GoalCampaignStore> {
	if (plan.codeTools) {
		// Re-derive from pinned files at the effect boundary, not just from the caller's in-memory DTO.
		const current = await readGoalCampaignPlan(plan.planPath);
		if (assertGoalCampaignCodeToolsApproval(current, await realpath(cwd)) !== terms.approvalSha256)
			return refuse('code-tools approval record changed since consent');
		if (canonical(plan) !== canonical(current) || dirname(current.planPath) !== await realpath(cwd))
			return refuse('code-tools approved workspace or plan differs');
	}
	const { binding, bindingSha256 } = goalCampaignBinding(plan, terms);
	let carried: GoalCampaignLedger | undefined;
	let source: GoalCampaignLedger | undefined;
	if (previous) {
		await assertPartitionForkCommitted(previous);
		const successor = await goalCampaignSuccessor(previous);
		if (successor !== null) refuse(`campaign ${previous.campaignId} was already continued by ${successor}; resume its successor(s) instead`);
		// Only a campaign paused by drift (or stopped by drift) continues, on the SAME table and shard list. Runs that ended
		// UNKNOWN / infrastructure / interrupted are final: the campaign stays stopped; nothing is re-run.
		// IX-M3: the carried ledger must be one this module wrote or re-derived (verifyGoalCampaignLedger), never raw disk.
		if (!trustedLedger.has(previous)) refuse("the earlier campaign's records must be verified before it continues");
		carried = source = await previous.readLedger();
		if (previous.consent.binding.tableSha256 !== binding.tableSha256 || previous.consent.binding.shardListSha256 !== binding.shardListSha256)
			refuse("a different table or shard list is a new campaign, not a continuation");
		if (canonical(previous.consent.binding.partition ?? null) !== canonical(binding.partition ?? null))
			refuse("a different worker partition is a new campaign, not a continuation");
		// KB: a sanctioned table-stop release (checked by continueGoalCampaignAfterTableStop) also continues a campaign stopped
		// by that UNKNOWN (or by the table stop it wrote); only the released run may be UNKNOWN, and it becomes a restart.
		const held = carried.state === "paused" || (carried.state === "stopped" && carried.stopReason === "drift")
			|| (release !== undefined && carried.state === "stopped" && (carried.stopReason === "unknown" || carried.stopReason === "table-stopped"
				|| (release.interruptedBeforePaid && carried.stopReason === "interrupted")))
			// KD: a "tampered" mark the release check set aside (full re-verification in this process; see goalCampaignTableStopReleaseCheck).
			|| (release?.clearedTamperVerdict === true && carried.state === "stopped" && carried.stopReason === "tampered" && reverified.has(previous));
		const isReleasedRun = (run: GoalCampaignRunEntry) => release && run.index === release.index &&
			run.status === (release.interruptedBeforePaid ? "interrupted" : "unknown") &&
			run.goalRunId === (release.preStart ? undefined : release.goalRunId) && run.settledCostMicros === undefined;
		if (!held || carried.runs.some((run) => (run.status === "unknown" && !isReleasedRun(run))
			|| run.status === "infrastructure" || (run.status === "interrupted" && !isReleasedRun(run)) || run.status === "starting"
			|| (run.status === "running" && !(carryOrphans && typeof run.goalRunId === "string" && carryOrphans.has(run.goalRunId)))))
			refuse("only a campaign held by a setup change can continue under a new consent");
		if (rebounds?.length) {
			carried = { ...carried, runs: carried.runs.map((run) => ({ ...run })) };
			for (const r of rebounds) {
				const run = carried.runs[r.index - 1];
				if (!run || run.status !== "unknown-trial" || run.goalRunId !== r.goalRunId || run.settledCostMicros !== r.fromMicros) refuse(`run ${r.index} re-bound differs from the ledger`);
				run.settledCostMicros = r.toMicros; carried.settledCostMicros += r.toMicros - r.fromMicros;
			}
		}
		if (release) {
			carried = { ...carried, runs: carried.runs.map((run) => ({ ...run })) };
			const run = carried.runs[release.index - 1];
			if (run && run.status === "unknown" && run.goalRunId === release.goalRunId && release.unknownTrial) {
				// KP: the stopping run becomes its unknown-trial cell at its bounded cost (the sealed K rule), not a restart.
				run.status = "unknown-trial"; run.settledCostMicros = release.chargedMicros; run.endedAt ??= release.at;
				carried.settledCostMicros += release.chargedMicros;
			} else if (run && isReleasedRun(run)) {
				run.restarts = [...(run.restarts ?? []), { ...(release.goalRunId !== undefined ? { goalRunId: release.goalRunId } : {}),
					...(release.preStart ? { preStartStopSeq: release.preStart.stopSeq } : {}), ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
					endedAt: release.at, chargedMicros: release.chargedMicros, notBefore: release.notBefore }];
				run.status = "pending";
				delete run.goalRunId; delete run.startedAt; delete run.endedAt; delete run.requests; delete run.settledCostMicros;
				carried.settledCostMicros += release.chargedMicros;
			}
		}
	}
	const campaignId = `campaign-${plan.tableId}-${bindingSha256.slice(0, 12)}`;
	const dir = campaignDir(cwd, campaignId);
	const consent: GoalCampaignConsentRecord = { schema: "goal-campaign-consent-v1", campaignId, binding, bindingSha256, consentedAt: now,
		planPath: plan.planPath, ...(previous ? { continues: previous.campaignId } : {}), ...(previous ? { continuationPublication: true as const } : {}) };
	const ledger: GoalCampaignLedger = { schema: "goal-campaign-ledger-v1", campaignId, bindingSha256, stopLineMicros: terms.stopLineMicros,
		perRunCeiling: terms.perRunCeiling, expectedRunMs: plan.cost ? Math.round(plan.cost.expectedHours * 3_600_000 / plan.runs) : null,
		state: "running", settledCostMicros: carried?.settledCostMicros ?? 0, updatedAt: now,
		...(binding.concurrency !== undefined ? { concurrency: binding.concurrency } : {}),
		...(binding.partition !== undefined ? { partition: binding.partition } : {}),
		runs: plan.shards.map((shard) => initialContinuationCell(shard.index, carried?.runs[shard.index - 1])) };
	if (previous && source) {
		// An empty child directory is not consent or an active worker. Resolve unwritable paths before reserving the source.
		await mkdir(dir, { recursive: true });
		await assertNewContinuationId(cwd, campaignId, previous);
		const intent: ContinuationIntent = { schema: "goal-campaign-continuation-v1",
			...(publication ? { kind: publication.kind, causeSeq: publication.cause.seq, causeSha256: sha(canonical(publication.cause)) }
				: { kind: "ordinary" as const }), consent, ledger,
			beforeSha256: ledgerDigest(source), retired: { ...source, state: "stopped", stopReason: "superseded", updatedAt: now },
			rebounds: rebounds ?? [] };
		if (intent.kind === "ordinary") {
			const journal = await readJournal(journalDirOf(previous), binding.tableSha256);
			const marker = await readOptionalJson(join(previous.dir, "retired.json"));
			if (!journal.ok || marker || journal.entries.some(e => e.campaignId === campaignId)
				|| !await ordinaryRetirementEvidence(previous, storeFor(dir, consent, plan.shards), source, ledger,
					journal.entries, verifiedRunObservers.get(previous)))
				return refuse("ordinary continuation retirement evidence differs");
		}
		await publishMatchingFile(continuationIntentPath(previous), intent, "continuation intent");
		await syncFileAndDirectory(continuationDir(journalDirOf(previous)));
		return await finishContinuation(previous, intent, true);
	}
	if (!await writeJsonExclusive(join(dir, "consent.json"), consent)) refuse(`campaign ${campaignId} already exists; open it instead`);
	await writeJsonAtomicDurable(join(dir, "ledger.json"), ledger);
	const store = storeFor(dir, consent, plan.shards);
	trustedLedger.set(store, canonical(ledger));
	liveConsent.add(store); // the person chose Run on this consent in this process
	return store;
}

type ContinuationKind = "LA" | "LD" | "KP" | "KB" | "KS";
type ContinuationIntent = ({ readonly kind: "ordinary" } | {
	readonly kind: ContinuationKind;
	readonly causeSeq: number;
	readonly causeSha256: string;
}) & {
	readonly schema: "goal-campaign-continuation-v1";
	readonly consent: GoalCampaignConsentRecord;
	readonly ledger: GoalCampaignLedger;
	readonly beforeSha256: string;
	readonly retired: GoalCampaignLedger;
	readonly rebounds: readonly GoalCampaignRebound[];
};
const continuationDir = (dir: string) => join(dir, "continuations");
const continuationIntentPath = (store: GoalCampaignStore) => join(continuationDir(journalDirOf(store)), `${store.campaignId}.json`);

async function assertNoContinuationReservation(dir: string, id: string): Promise<void> {
	const folder = continuationDir(dir);
	const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const raw = await readOptionalJson(join(folder, name));
		if (!isRecord(raw) || raw.schema !== "goal-campaign-continuation-v1" || !isRecord(raw.consent))
			return refuse("the table's continuation reservation is damaged");
		if (raw.consent.campaignId === id) return refuse(`campaign ${id} is reserved by a continuation`);
	}
}

async function readContinuationIntent(store: GoalCampaignStore): Promise<ContinuationIntent | null> {
	const raw = await readOptionalJson(continuationIntentPath(store));
	if (raw === null) return null;
	if (!isRecord(raw) || raw.schema !== "goal-campaign-continuation-v1" || !isRecord(raw.consent) || !isRecord(raw.ledger)
		|| !isRecord(raw.retired) || !Array.isArray(raw.rebounds)
		|| typeof raw.beforeSha256 !== "string" || !HEX.test(raw.beforeSha256)
		|| (raw.kind === "ordinary" ? (raw.rebounds.length !== 0 || raw.causeSeq !== undefined || raw.causeSha256 !== undefined)
			: (!count(raw.causeSeq) || typeof raw.causeSha256 !== "string" || !HEX.test(raw.causeSha256)
				|| (raw.kind !== "LA" && raw.kind !== "LD" && raw.kind !== "KP" && raw.kind !== "KB" && raw.kind !== "KS")))
		|| raw.consent.continues !== store.campaignId || raw.consent.continuationPublication !== true
		|| typeof raw.consent.campaignId !== "string" || !CAMPAIGN_ID.test(raw.consent.campaignId)
		|| raw.consent.campaignId === store.campaignId || !isRecord(raw.consent.binding)
		|| raw.consent.bindingSha256 !== sha(canonical(raw.consent.binding))
		|| raw.consent.binding.tableSha256 !== store.consent.binding.tableSha256
		|| raw.ledger.campaignId !== raw.consent.campaignId || raw.ledger.bindingSha256 !== raw.consent.bindingSha256
		|| raw.retired.campaignId !== store.campaignId || raw.retired.bindingSha256 !== store.consent.bindingSha256)
		return refuse("the continuation publication intent is damaged");
	return raw as unknown as ContinuationIntent;
}

async function readOptionalJson(path: string): Promise<unknown> {
	try {
		const raw: unknown = JSON.parse(await readFile(path, "utf8"));
		return raw ?? refuse(`invalid record: ${path}`);
	} catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

async function assertNewContinuationId(cwd: string, id: string, previous: GoalCampaignStore, legacyKP = false): Promise<void> {
	if (id === previous.campaignId) return refuse("the continuation would have the same campaign ID; no release was recorded by this request");
	const dir = campaignDir(cwd, id);
	try {
		if (await readOptionalJson(join(dir, "consent.json")) || await readOptionalJson(join(dir, "ledger.json")))
			return refuse(`campaign ${id} already exists; no release was recorded by this request`);
	} catch (error) {
		// Legacy serial KP can record the release even if the destination is not yet writable. The source must
		// still be verifiable and the release rechecked on retry until a publication intent is actually recorded.
		if (!legacyKP || (error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
	}
}

/** The intent is durable Run consent, not a new entitlement to start. A recovered child still needs resume consent. */
async function finishContinuation(previous: GoalCampaignStore, intent: ContinuationIntent, giveLiveConsent = false): Promise<GoalCampaignStore> {
	const journalDir = journalDirOf(previous);
	const journal = await readJournal(journalDir, previous.consent.binding.tableSha256);
	if (!journal.ok) return refuse("the continuation journal is damaged");
	if (intent.kind !== "ordinary") {
		const cause = journal.entries[intent.causeSeq];
		if (!cause || sha(canonical(cause)) !== intent.causeSha256
			|| cause.type !== (intent.kind === "LA" || intent.kind === "LD" ? "rules-amendment" : "table-stop-release")
			|| (interruptedRelease(journal.entries, cause) && (intent.kind !== "KB" || intent.consent.binding.interruptedReleaseStopSeq !== cause.stopSeq
				|| !v4(intent.consent.binding.infraRestart)))
			|| (intent.kind === "KB" && intent.consent.binding.restartReleaseStopSeq !== undefined
				&& intent.consent.binding.restartReleaseStopSeq !== cause.stopSeq)
			|| (intent.kind === "KS" && (!cause.preStart || canonical(intent.consent.binding.preStartRelease ?? null) !== canonical(cause.preStart)
				|| !await checkPreStartVoid(previous, journal.entries, cause.campaignId, cause.preStart))))
			return refuse("the winning continuation amendment or release changed");
		await syncFileAndDirectory(journalEntryPath(journalDir, cause.seq));
	}
	await syncFileAndDirectory(continuationIntentPath(previous));
	await syncFileAndDirectory(continuationDir(journalDir));
	const { consent, ledger } = intent, id = consent.campaignId, dir = campaignDir(cwdOf(previous), id);
	const child = storeFor(dir, consent, previous.shards);
	const retirement = (e: GoalCampaignJournalEntry) => (e.type === "retire" || e.type === "fork") && e.campaignId === previous.campaignId;
	const commit = journal.entries.find(retirement);
	if (commit) {
		if (commit.type !== "retire" || commit.successor !== id || commit.publicationSha256 !== sha(canonical(intent))
			|| canonical(await readConsentRecord(dir, id)) !== canonical(consent)) return refuse("the continuation commit differs from its intent");
		await syncFileAndDirectory(journalEntryPath(journalDir, commit.seq));
		return child; // Never reset or trust an already advanced ledger from the intent.
	}
	if (intent.kind === "ordinary" && journal.entries.some(e => e.campaignId === id))
		return refuse("ordinary continuation has journal activity before its retirement commit");
	const publicationSha256 = sha(canonical(intent));
	const source = await readRawLedger(previous), sourceSha = ledgerDigest(source), retiredSha = ledgerDigest(intent.retired);
	if (sourceSha !== intent.beforeSha256 && sourceSha !== retiredSha) return refuse("the source ledger changed after continuation intent");
	const marker = join(previous.dir, "retired.json");
	const markerBody = { schema: "goal-campaign-retired-v1", campaignId: previous.campaignId, successor: id, retiredAt: consent.consentedAt };
	if (intent.kind === "ordinary") {
		const existing = await readOptionalJson(marker);
		if (existing && canonical(existing) !== canonical(markerBody)) return refuse("ordinary continuation retirement evidence differs");
		if ((sourceSha !== retiredSha && canonical(supersededLedger(source, consent.consentedAt)) !== canonical(intent.retired))
			|| !await ordinaryRetirementEvidence(previous, child, source, ledger, journal.entries))
			return refuse("ordinary continuation retirement evidence differs");
	}
	await publishMatchingFile(join(dir, "consent.json"), consent, "continuation consent");
	await publishMatchingFile(join(dir, "ledger.json"), ledger, "continuation ledger");
	await syncFileAndDirectory(dirname(dir));
	if (intent.kind !== "ordinary") await publishMatchingFile(marker, markerBody, "continuation retirement");
	if (sourceSha !== retiredSha) await previous.writeLedger(intent.retired);
	else { await syncFileAndDirectory(join(previous.dir, "ledger.json")); trustedLedger.set(previous, canonical(intent.retired)); }
	if (intent.kind === "ordinary") await publishMatchingFile(marker, markerBody, "continuation retirement");
	// LD may publish several table costs. Competing claim CASes cannot admit from a partial re-bound.
	if (intent.rebounds.length && previous.consent.binding.partition) {
		const fence = await appendJournal(previous, { type: "publishing", campaignId: previous.campaignId, successor: id,
			publicationSha256, publicationIndex: intent.rebounds[0]!.index }, consent.consentedAt,
			(entries) => entries.some((e) => e.type === "publishing" && e.campaignId === previous.campaignId && e.publicationSha256 === publicationSha256));
		if (!fence) {
			const recorded = await readJournal(journalDir, previous.consent.binding.tableSha256);
			const existing = recorded.ok && pendingPublications(recorded.entries).find((e) => e.campaignId === previous.campaignId && e.publicationSha256 === publicationSha256);
			if (!existing) return refuse("continuation publication fence changed");
			await syncFileAndDirectory(journalEntryPath(journalDir, existing.seq));
		}
	}
	for (const rebound of intent.rebounds) {
		const body = runJournalBody(child, ledger.runs[rebound.index - 1]!);
		await appendJournal(child, body, consent.consentedAt, (entries) => entries.some((e) => e.campaignId === id && e.type === "run"
			&& e.index === body.index && e.status === body.status && e.goalRunId === body.goalRunId && e.settledCostMicros === body.settledCostMicros));
	}
	await appendJournal(previous, { type: "retire", campaignId: previous.campaignId, successor: id, publicationSha256 },
		consent.consentedAt, (entries) => {
			const recorded = entries.find(retirement);
			if (recorded && (recorded.type !== "retire" || recorded.successor !== id || recorded.publicationSha256 !== publicationSha256))
				return refuse("the continuation commit differs from its intent");
			if (!recorded && intent.kind === "ordinary" && entries.some(e => e.campaignId === id))
				return refuse("ordinary continuation has journal activity before its retirement commit");
			return !!recorded;
		});
	if (giveLiveConsent) { trustedLedger.set(child, canonical(ledger)); liveConsent.add(child); }
	committedForkWorkers.add(child);
	return child;
}

async function retryContinuation(previous: GoalCampaignStore, plan: GoalCampaignPlan, terms: GoalCampaignTerms, kind: ContinuationIntent["kind"] | "release"):
	Promise<GoalCampaignStore | null> {
	const intent = await readContinuationIntent(previous);
	if (!intent) return null;
	if (kind === "ordinary" || !previous.consent.binding.partition) {
		const journal = await readJournal(journalDirOf(previous), previous.consent.binding.tableSha256);
		if (journal.entries.some((e) => e.type === "retire" && e.campaignId === previous.campaignId))
			return refuse(`campaign ${previous.campaignId} was already continued by ${intent.consent.campaignId}; resume its successor instead`);
	}
	if (!(intent.kind === kind || (kind === "release" && (intent.kind === "KP" || intent.kind === "KB" || intent.kind === "KS")))
		|| intent.consent.bindingSha256 !== goalCampaignBinding(plan, terms).bindingSha256 || intent.consent.planPath !== plan.planPath)
		return refuse("retry continuation with the already consented binding and amendment");
	return kind === "ordinary" ? await finishContinuation(previous, intent)
		: await withContinuationCommit(previous, () => finishContinuation(previous, intent));
}

/** CLI retry after an interrupted publication. Does not ask again or start the successor. */
export async function recoverGoalCampaignContinuation(store: GoalCampaignStore, stopLineMicros?: number): Promise<GoalCampaignStore | null> {
	if (!await readContinuationIntent(store)) return null;
	return await withStepLock(store, async () => {
		const intent = await readContinuationIntent(store);
		if (intent && stopLineMicros !== undefined && (intent.kind !== "LA" || intent.consent.binding.stopLineMicros !== stopLineMicros))
			return refuse("retry continuation with the already consented stop line");
		return intent ? await withContinuationCommit(store, () => finishContinuation(store, intent)) : null;
	});
}

interface GoalCampaignForkMarker {
	readonly schema: "goal-campaign-retired-v2";
	readonly campaignId: string;
	readonly bindingSha256: string;
	readonly successors: readonly string[];
	readonly snapshotSha256: string;
	readonly retiredAt: number;
}

function isForkMarker(raw: unknown, campaignId: string): raw is GoalCampaignForkMarker {
	return isRecord(raw) && raw.schema === "goal-campaign-retired-v2" && raw.campaignId === campaignId
		&& Array.isArray(raw.successors) && raw.successors.length >= 2 && raw.successors.length <= GOAL_CAMPAIGN_MAX_WORKERS
		&& new Set(raw.successors).size === raw.successors.length && raw.successors.every((id) => typeof id === "string" && CAMPAIGN_ID.test(id))
		&& typeof raw.bindingSha256 === "string" && HEX.test(raw.bindingSha256)
		&& typeof raw.snapshotSha256 === "string" && HEX.test(raw.snapshotSha256) && count(raw.retiredAt);
}

const tableForkIntentPath = (dir: string) => join(dir, "partition-fork-intent.json");
async function readTableForkIntent(dir: string): Promise<GoalCampaignForkMarker | null> {
	try {
		const raw: unknown = JSON.parse(await readFile(tableForkIntentPath(dir), "utf8"));
		if (!isRecord(raw) || typeof raw.campaignId !== "string" || !isForkMarker(raw, raw.campaignId)) return refuse("partition fork reservation damaged");
		return raw;
	} catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

async function withTableCreationLease<T>(cwd: string, dir: string, work: () => Promise<T>): Promise<T> {
	const lease = await acquireGoalCampaignMutationLease(cwd, "table-creation", dir, 2_000);
	if (!lease) return refuse("this table is creating campaigns in another operation; try again");
	try { return await work(); } finally { await lease.release(); }
}

async function readForkMarker(dir: string, campaignId: string): Promise<GoalCampaignForkMarker | null> {
	try {
		const raw: unknown = JSON.parse(await readFile(join(dir, "retired.json"), "utf8"));
		return isForkMarker(raw, campaignId) ? raw : null;
	} catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

const committedForkWorkers = new WeakSet<GoalCampaignStore>();

function supersededLedger(source: GoalCampaignLedger, at: number): GoalCampaignLedger {
	return { ...source, state: "stopped", stopReason: "superseded", updatedAt: at };
}

function initialContinuationCell(index: number, old?: GoalCampaignRunEntry): GoalCampaignRunEntry {
	return old && old.status !== "refused-drift" && (old.status !== "pending" || old.restarts !== undefined)
		? { ...old } : { index, status: "pending" };
}

async function ordinaryRetirementEvidence(source: GoalCampaignStore, child: GoalCampaignStore, prior: GoalCampaignLedger,
	initial: GoalCampaignLedger, entries: readonly GoalCampaignJournalEntry[],
	observePartial?: Pick<GoalCampaignRunPort, "observe">): Promise<boolean> {
	const prev = source.consent.binding, b = child.consent.binding;
	const { campaignId: id, consentedAt: at, bindingSha256 } = child.consent;
	const plan = await readGoalCampaignPlan(child.consent.planPath);
	if (!count(at) || prev.tableSha256 !== b.tableSha256 || prev.shardListSha256 !== b.shardListSha256
		|| canonical(prev.partition ?? null) !== canonical(b.partition ?? null)
		|| id !== `campaign-${plan.tableId}-${bindingSha256.slice(0, 12)}` || goalCampaignBinding(plan, b).bindingSha256 !== bindingSha256
		|| !(prior.state === "paused" || (prior.state === "stopped" && (prior.stopReason === "drift"
			|| (prior.stopReason === "superseded" && prior.updatedAt === at))))
		|| prior.stopLineMicros !== prev.stopLineMicros || prior.perRunCeiling !== prev.perRunCeiling
		|| canonical(prior.partition ?? null) !== canonical(prev.partition ?? null) || prior.runs.length !== plan.runs
		|| prior.runs.some((r, i) => r.index !== i + 1 || ["starting", "running", "unknown", "infrastructure", "interrupted"].includes(r.status))
		|| canonical(initial) !== canonical({ schema: "goal-campaign-ledger-v1", campaignId: id, bindingSha256,
			stopLineMicros: b.stopLineMicros, perRunCeiling: b.perRunCeiling,
			expectedRunMs: plan.cost ? Math.round(plan.cost.expectedHours * 3_600_000 / plan.runs) : null,
			state: "running", settledCostMicros: prior.settledCostMicros, updatedAt: at,
			concurrency: b.concurrency, partition: b.partition, runs: prior.runs.map(r => initialContinuationCell(r.index, r)) })) return false;
	const chain = [source.consent, ...await consentChain(source)];
	const lineage = lineageOf(source, chain);
	if (journalDifference(prior, entries, lineage)) return false;
	const repairs: { run: GoalCampaignRunEntry; relevant: readonly GoalCampaignJournalEntry[] }[] = [];
	const evidenceFor = (journal: readonly GoalCampaignJournalEntry[], index: number) => journal.filter(e => e.index === index
		&& (e.type === "claim" || e.type === "release" || e.type === "run" || e.type === "table-stop-release"));
	for (const run of prior.runs.filter(r => r.status === "paused")) {
		const index = run.index, attempt = attemptOf(run);
		const relevant = evidenceFor(entries, index);
		const claim = relevant.filter(e => e.type === "claim" || e.type === "release").at(-1);
		const terminal = relevant.at(-1);
		const original = chain.find(c => c.campaignId === claim?.campaignId);
		if (!goalCampaignOwns(b.partition, index) || !original || !claim || claim.type !== "claim" || (claim.attempt ?? attempt) !== attempt
			|| terminal?.type !== "run" || (terminal.status !== "paused" && terminal.status !== "running") || terminal.goalRunId !== run.goalRunId
			|| !lineage.has(terminal.campaignId) || (terminal.attempt ?? attempt) !== attempt || !count(run.startedAt)) return false;
		const file = await readPrestartMetadata(claimPath(source, index, attempt));
		if (!file || file.schema !== "goal-campaign-shard-claim-v1" || file.tableSha256 !== b.tableSha256 || file.index !== index
			|| file.campaignId !== original.campaignId || (file.attempt ?? 0) !== attempt || file.admissionId !== claim.admissionId
			|| !count(file.claimedAt) || file.claimedAt < run.startedAt || file.claimedAt > claim.at || terminal.seq <= claim.seq) return false;
		const record = await readPrestartMetadata(join(campaignDir(cwdOf(child), original.campaignId), "runs", runConsentName(index, attempt)));
		if (!record || record.schema !== "goal-campaign-run-consent-v1" || record.campaignId !== original.campaignId
			|| record.campaignBindingSha256 !== original.bindingSha256 || record.index !== index || (record.attempt ?? 0) !== attempt) return false;
		if (terminal.status === "running") {
			// Serial (non-partitioned) settlement writes the ledger before its terminal
			// journal link. Only repair this exact transition, never an unproved pause.
			if (!observePartial || prev.partition || goalCampaignConcurrency(prev) !== 1 || terminal.campaignId !== source.campaignId
				|| !run.goalRunId || !count(run.endedAt) || run.endedAt < terminal.at || run.endedAt > prior.updatedAt
				|| run.settledCostMicros !== undefined || terminal.settledCostMicros !== undefined
				|| record.consentRecordSha256 !== sha(canonical(original))) return false;
			const observed = await observeRun(observePartial, run.goalRunId);
			if (observed?.status !== "interrupted" || observed.interruptedProofRetry
				|| (observed.requests !== null && (!count(observed.requests) || observed.requests > prev.perRunCeiling))) return false;
			repairs.push({ run, relevant });
		}
	}
	for (const { run, relevant } of repairs) {
		const body = runJournalBody(source, run);
		await appendJournal(source, body, run.endedAt!, fresh => {
			const latest = evidenceFor(fresh, run.index);
			if (canonical(latest) === canonical(relevant)) return false;
			const { schema: _schema, tableSha256: _table, seq: _seq, prevSha256: _prev, at, ...record } = latest.at(-1)!;
			if (at === run.endedAt && canonical(record) === canonical(body)
				&& canonical(latest.slice(0, -1)) === canonical(relevant)) return true;
			return refuse("ordinary continuation retirement evidence changed during settlement repair");
		});
	}
	return true;
}

async function assertOrdinaryRetireCommitted(child: GoalCampaignStore, parent: string): Promise<void> {
	const id = child.campaignId, b = child.consent.binding, journalDir = journalDirOf(child);
	const denied = () => refuse(`ordinary continuation from ${parent} has not committed or its retirement evidence differs`);
	if (id === parent) return denied();
	const isRetirement = (e: GoalCampaignJournalEntry) => e.campaignId === parent && (e.type === "retire" || e.type === "fork");
	const commits = (entries: readonly GoalCampaignJournalEntry[]) => entries.filter(isRetirement);
	const checkCommit = async (entries: readonly GoalCampaignJournalEntry[]) => {
		const records = commits(entries), commit = records[0];
		if (!commit) return false;
		if (records.length !== 1 || commit.type !== "retire" || commit.successor !== id || commit.publicationSha256 !== undefined
			|| entries.slice(0, commit.seq).some(e => e.campaignId === id)) return denied();
		await syncFileAndDirectory(journalEntryPath(journalDir, commit.seq));
		return true;
	};
	const initial = await readJournal(journalDir, b.tableSha256);
	if (!initial.ok) return denied();
	if (await checkCommit(initial.entries)) return;

	const dir = campaignDir(cwdOf(child), parent), consent = await readConsentRecord(dir, parent);
	const source = storeFor(dir, consent, child.shards);
	const prev = consent.binding;
	if (prev.tableSha256 !== b.tableSha256 || prev.shardListSha256 !== b.shardListSha256
		|| canonical(prev.partition ?? null) !== canonical(b.partition ?? null)) return denied();
	await withStepLock(source, () => withContinuationCommit(source, async () => {
		const journal = await readJournal(journalDir, b.tableSha256);
		if (!journal.ok) return denied();
		if (await checkCommit(journal.entries)) return;
		if (journal.entries.some(e => e.campaignId === id)) return denied();
		const at = child.consent.consentedAt, marker = join(dir, "retired.json");
		if (!count(at) || canonical(await readOptionalJson(marker)) !== canonical({ schema: "goal-campaign-retired-v1",
			campaignId: parent, successor: id, retiredAt: at }) || await readContinuationIntent(source)) return denied();
		const retired = await readRawLedger(source), ledger = await readRawLedger(child);
		if (canonical(await readConsentRecord(child.dir, id)) !== canonical(child.consent)
			|| !await ordinaryRetirementEvidence(source, child, retired, ledger, journal.entries)) return denied();
		const alreadySuperseded = retired.state === "stopped" && retired.stopReason === "superseded";
		await syncFileAndDirectory(marker);
		await syncFileAndDirectory(join(child.dir, "consent.json"));
		await syncFileAndDirectory(join(child.dir, "ledger.json"));
		if (!alreadySuperseded) {
			trustedLedger.set(source, canonical(retired));
			await source.writeLedger(supersededLedger(retired, at));
		} else await syncFileAndDirectory(join(dir, "ledger.json"));
		await appendJournal(source, { type: "retire", campaignId: parent, successor: id }, at, entries => {
			if (entries.some(e => e.campaignId === id)) return denied();
			return commits(entries).length !== 0;
		});
		const recorded = await readJournal(journalDir, b.tableSha256);
		if (!recorded.ok || !await checkCommit(recorded.entries)) return denied();
	}));
}

async function assertPartitionForkCommitted(store: GoalCampaignStore): Promise<void> {
	if (store.consent.continues && !store.consent.partitionFork && !store.consent.continuationPublication && !committedForkWorkers.has(store)) {
		await assertOrdinaryRetireCommitted(store, store.consent.continues);
		committedForkWorkers.add(store);
	}
	if (store.consent.continuationPublication && !committedForkWorkers.has(store)) {
		const parent = store.consent.continues ?? refuse("continuation source missing");
		const dir = campaignDir(cwdOf(store), parent);
		const source = storeFor(dir, await readConsentRecord(dir, parent), store.shards);
		const denied = () => refuse(`continuation from ${parent} has not committed; retry continue on its source`);
		const intent = await readContinuationIntent(source);
		if (!intent || canonical(intent.consent) !== canonical(store.consent)) return denied();
		const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
		if (!journal.ok) return denied();
		const commit = journal.entries.find((e) => (e.type === "retire" || e.type === "fork") && e.campaignId === parent);
		if (commit) {
			if (commit.type !== "retire" || commit.successor !== store.campaignId || commit.publicationSha256 !== sha(canonical(intent))) return denied();
			await syncFileAndDirectory(journalEntryPath(journalDirOf(store), commit.seq));
		} else if (intent.kind === "ordinary") {
			await withStepLock(source, () => withContinuationCommit(source, () => finishContinuation(source, intent)));
		} else return denied();
		committedForkWorkers.add(store);
	}
	if (!store.consent.partitionFork || committedForkWorkers.has(store)) return;
	const parent = store.consent.continues!, part = store.consent.binding.partition;
	if (!part || !parent) return refuse("partition fork worker consent damaged");
	const dir = campaignDir(cwdOf(store), parent), marker = await readForkMarker(dir, parent);
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	const commit = journal.entries.find((entry) => entry.type === "fork" && entry.campaignId === parent);
	if (!marker || !journal.ok || !commit || canonical(commit.fork) !== canonical(marker)
		|| marker.successors.length !== part.workers || marker.successors[part.worker - 1] !== store.campaignId)
		return refuse(`partition fork from ${parent} has not committed; retry continue on the source with the same --workers`);
	// The journal link is visible before fsync, including to a different Pi process opening this worker.
	await syncFileAndDirectory(journalEntryPath(journalDirOf(store), commit.seq));
	committedForkWorkers.add(store);
}

const forkSnapshot = (ledger: GoalCampaignLedger): string => sha(canonical({ runs: ledger.runs, settledCostMicros: ledger.settledCostMicros,
	expectedRunMs: ledger.expectedRunMs }));

const forkCostBases = new WeakMap<GoalCampaignStore, Promise<{ binding: GoalCampaignBinding; ids: Set<string> } | null>>();
/** An inherited run was not admitted under the worker's rounded in-flight bound. Price/verify it at the source's bound. */
export async function goalCampaignRunCostBinding(store: GoalCampaignStore, goalRunId: string): Promise<GoalCampaignBinding> {
	const b = store.consent.binding;
	if (!b.partition) return b;
	let basis = forkCostBases.get(store);
	if (!basis) {
		basis = (async () => {
			const chain = [store.consent, ...await consentChain(store)];
			const fork = chain.findIndex((consent) => consent.partitionFork === true);
			if (fork < 0) return null;
			const source = chain[fork + 1] ?? refuse("partition fork source consent missing");
			const parent = storeFor(campaignDir(cwdOf(store), source.campaignId), source, store.shards);
			const ledger = await readRawLedger(parent);
			return { binding: source.binding, ids: new Set(ledger.runs.flatMap((run) =>
				[...(run.goalRunId ? [run.goalRunId] : []), ...(run.restarts ?? []).flatMap((restart) => restart.goalRunId ? [restart.goalRunId] : [])])) };
		})();
		forkCostBases.set(store, basis);
	}
	const inherited = await basis;
	return inherited?.ids.has(goalRunId) ? inherited.binding : b;
}

async function partitionForkPlan(store: GoalCampaignStore, workers: number, port: Pick<GoalCampaignRunPort, "observe">, now: () => number) {
	goalCampaignPartition(1, workers);
	const b = store.consent.binding;
	if (b.partition || goalCampaignConcurrency(b) !== 1) return refuse("partition fork requires an unpartitioned, one-run-at-a-time source");
	const plan = await readGoalCampaignPlan(store.consent.planPath);
	// A KP release is a historical event, not another reclassification in each worker's new consent.
	const { reclassified: _historical, preStartRelease: _preStart, interruptedReleaseStopSeq: _interrupt, restartReleaseStopSeq: _restart, ...base } = b;
	const bindings = Array.from({ length: workers }, (_, i) => {
		const terms = { ...base, partition: goalCampaignPartition(i + 1, workers) };
		const next = goalCampaignBinding(plan, terms);
		if (canonical(next.binding) !== canonical({ ...base, ...goalCampaignPartitionBinding(plan, terms) }))
			return refuse("the source's sealed plan, cost or rules have changed");
		return { ...next, partition: terms.partition, campaignId: `campaign-${plan.tableId}-${next.bindingSha256.slice(0, 12)}` };
	});
	const successors = bindings.map((worker) => worker.campaignId);
	const retired = await readForkMarker(store.dir, store.campaignId);
	const reservation = await readTableForkIntent(journalDirOf(store));
	if (reservation && reservation.campaignId !== store.campaignId) return refuse("this table already has a different partition fork");
	if (reservation && retired && canonical(reservation) !== canonical(retired)) return refuse("partition fork reservation differs from source intent");
	const marker = retired ?? reservation;
	const journal = await readJournal(journalDirOf(store), b.tableSha256);
	if (!journal.ok) return refuse("the campaign journal of this table is damaged");
	const commit = journal.entries.find((entry) => entry.type === "fork" && entry.campaignId === store.campaignId);
	if (marker) {
		if (marker.bindingSha256 !== store.consent.bindingSha256 || canonical(marker.successors) !== canonical(successors))
			return refuse(`a partition fork is already recorded for ${marker.successors.length} workers; retry with that count`);
		if (commit) {
			if (canonical(commit.fork) !== canonical(marker)) return refuse("partition fork marker differs from its journal commit");
			return { plan, bindings, marker, ledger: null, commit };
		}
	} else if (commit || await goalCampaignSuccessor(store) !== null) return refuse("the source campaign was already continued");
	const verified = await verifyLedgerRecords(store, port, now, false);
	if (verified.kind !== "verified") return refuse(`the source ledger cannot fork: ${verified.reason}`);
	const ledger = verified.ledger;
	if (!(ledger.state === "paused" || (marker && ledger.state === "stopped" && ledger.stopReason === "superseded"))
		|| ledger.runs.some((run) => run.status !== "pending" && run.status !== "unknown-trial" && !SETTLED.has(run.status)))
		return refuse("partition fork requires a paused source with no unresolved run");
	if (!marker && (await store.readControl()).cancel) return refuse("the source campaign was cancelled");
	const lineage = lineageOf(store, await consentChain(store));
	const view = goalCampaignTableViewOf(true, journal.entries, 0);
	if (view.tableStop || view.inFlight.length || view.unknownCostRuns || view.campaigns.some((id) => !lineage.has(id))
		|| view.done !== ledger.runs.filter((run) => run.status !== "pending").length
		|| view.restarts !== ledger.runs.reduce((sum, run) => sum + attemptOf(run), 0)
		|| goalCampaignUnknownTrialCount(journal.entries) !== ledger.runs.filter((run) => run.status === "unknown-trial").length
		|| view.settledCostMicros !== ledger.settledCostMicros)
		return refuse("the table journal is not a fully settled account of the source lineage");
	if (marker && marker.snapshotSha256 !== forkSnapshot(ledger)) return refuse("the source ledger changed after partition fork intent");
	// Refuse a collision with a pre-existing JP campaign before retiring H. A collision during publication also fails closed.
	if (!marker) for (const id of successors) {
		await assertNoContinuationReservation(journalDirOf(store), id);
		try { await readFile(join(campaignDir(cwdOf(store), id), "consent.json")); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
		return refuse(`worker campaign ${id} already exists`);
	}
	return { plan, bindings, ledger, commit: null, marker: marker ?? { schema: "goal-campaign-retired-v2" as const,
		campaignId: store.campaignId, bindingSha256: store.consent.bindingSha256, successors, snapshotSha256: forkSnapshot(ledger), retiredAt: now() } };
}

export async function formatGoalCampaignPartitionFork(store: GoalCampaignStore, workers: number, port: Pick<GoalCampaignRunPort, "observe">,
	width = 100): Promise<string> {
	const { bindings, ledger } = await withStepLock(store, () => partitionForkPlan(store, workers, port, Date.now));
	const b = store.consent.binding, bound = bindings[0]!.binding.inFlightBoundMicros!;
	return [
		`  Fork ${store.campaignId} into ${workers} disjoint workers (one run per separate Pi process). The source is permanently retired.`,
		...bindings.map(({ partition, campaignId }) => `    • Worker ${partition.worker}/${workers}: ${campaignId}; shard positions ${partition.worker}, ${partition.worker + workers}, … (stride ${workers}).`),
		`    • Shared stop line ${formatCostCap(b.stopLineMicros)}; in-flight bound ${formatCostCap(bound)} per worker, ${formatCostCap(workers * bound)} total. ` +
			`These are estimates, not hard cost caps. The enforced cap is each run's ${b.perRunCeiling}-request ceiling.`,
		`    • The unknown-trial and restart rules are unchanged: ${b.unknownTrials ? `K = ${b.unknownTrials.max} per table` : "no unknown-trial cells"}; ` +
			`${b.infraRestart ? `up to ${b.infraRestart.perShard} restarts per shard and ${b.infraRestart.perCampaign} across the table (sealed backoff unchanged)` : "no restarts"}.`,
		...(ledger ? [`    • Every worker inherits the completed runs, empty cells, and ${formatCostCap(ledger.settledCostMicros)} settled cost; counted only once for the table.`] : []),
		"    • Timing metrics are not comparable with the earlier serial segment because workers run concurrently.",
		"    • This consent creates workers only. Each needs its own Run consent on resume; nothing starts here.",
	].flatMap((line) => indentWrap(line, width)).join("\n");
}

async function publishMatchingFile(path: string, body: unknown, label = "partition fork"): Promise<void> {
	if (!await writeJsonExclusive(path, body, undefined, campaignCommitFence()) && canonical(JSON.parse(await readFile(path, "utf8"))) !== canonical(body))
		return refuse(`existing ${label} file differs: ${path}`);
	await syncFileAndDirectory(path);
}

/** LF: after fork consent. The intent fences the source first; the journal commit enables all workers at once. */
export async function forkGoalCampaign(store: GoalCampaignStore, workers: number, port: Pick<GoalCampaignRunPort, "observe">,
	now: () => number = Date.now): Promise<readonly string[]> {
	return await withStepLock(store, () => withTableCreationLease(cwdOf(store), journalDirOf(store), async () => {
		const { plan, bindings, marker, ledger, commit } = await partitionForkPlan(store, workers, port, now);
		if (commit) {
			await syncFileAndDirectory(journalEntryPath(journalDirOf(store), commit.seq));
			return marker.successors;
		}
		if (!ledger) return refuse("partition fork has no source ledger");
		return await withContinuationCommit(store, async () => {
		// Reserve the IDs on the table before worker files; this intent also fences the source if publication stops here.
		await publishMatchingFile(tableForkIntentPath(journalDirOf(store)), marker);
		await syncFileAndDirectory(journalDirOf(store));
		await publishMatchingFile(join(store.dir, "retired.json"), marker);
		await syncFileAndDirectory(store.dir);
		for (const worker of bindings) {
			const { binding, bindingSha256, campaignId, partition } = worker, dir = campaignDir(cwdOf(store), campaignId);
			const consent: GoalCampaignConsentRecord = { schema: "goal-campaign-consent-v1", campaignId, binding, bindingSha256,
				consentedAt: marker.retiredAt, planPath: plan.planPath, continues: store.campaignId, partitionFork: true };
			const child: GoalCampaignLedger = { schema: "goal-campaign-ledger-v1", campaignId, bindingSha256, partition,
				stopLineMicros: ledger.stopLineMicros, perRunCeiling: ledger.perRunCeiling, expectedRunMs: ledger.expectedRunMs,
				state: "paused", settledCostMicros: ledger.settledCostMicros, updatedAt: marker.retiredAt, runs: ledger.runs };
			await publishMatchingFile(join(dir, "consent.json"), consent);
			await publishMatchingFile(join(dir, "ledger.json"), child);
			await syncFileAndDirectory(dir);
		}
		await store.writeLedger({ ...ledger, state: "stopped", stopReason: "superseded", updatedAt: marker.retiredAt });
		const entryDir = join(journalDirOf(store), "entries");
		// Ensure both directory links exist durably even when the source had not started a run.
		await mkdir(entryDir, { recursive: true });
		await syncFileAndDirectory(journalDirOf(store));
		await syncFileAndDirectory(entryDir);
		await appendJournal(store, { type: "fork", campaignId: store.campaignId, fork: marker }, marker.retiredAt);
		return marker.successors;
		});
	}));
}

/** Cancel does not load the plan or status: authenticate the local directory and existing consent, then fence first. */
export async function requestGoalCampaignCancel(cwd: string, campaignId: string): Promise<GoalCampaignStore> {
	return (await requestGoalCampaignCancelWithReport(cwd, campaignId)).store;
}

export async function requestGoalCampaignCancelWithReport(cwd: string, campaignId: string) {
	const dir = campaignDir(await realpath(cwd), campaignId), recordPath = join(dir, 'consent.json');
	const info = await lstat(recordPath);
	if (await realpath(dir) !== dir || !info.isFile() || info.nlink !== 1) return refuse('campaign cancel identity differs');
	const store = storeFor(dir, await readConsentRecord(dir, campaignId), []);
	return { store, report: await store.requestControl('cancel') };
}

/** Reopens a campaign after restart. The plan is re-read and must still match the consented digests. The reopened store
 * never auto-consents a run until a person chooses Run on its resume dialog (confirmGoalCampaignResume). */
export async function openGoalCampaign(cwd: string, campaignId: string): Promise<GoalCampaignStore> {
	const dir = campaignDir(cwd, campaignId);
	const record = await readConsentRecord(dir, campaignId);
	const plan = await readGoalCampaignPlan(record.planPath);
	if (plan.tableSha256 !== record.binding.tableSha256 || plan.shardListSha256 !== record.binding.shardListSha256)
		refuse("plan changed since consent; a new consent is needed");
	return storeFor(dir, record, plan.shards);
}

/** IX-M2: the resume dialog text: what was consented, progress and cost re-derived from the runs, the stop line. */
export function formatGoalCampaignResume(store: GoalCampaignStore, ledger: GoalCampaignLedger, width = 100): string {
	const b = store.consent.binding;
	const own = ledger.runs.filter((run) => goalCampaignOwns(b.partition, run.index));
	const done = own.filter((run) => TERMINAL.has(run.status) && run.status !== "refused-drift").length;
	const opens = own.filter((run) => run.status === "starting" || run.status === "running");
	const open = opens[0];
	const next = own.find((run) => run.status === "paused") ?? own.find((run) => run.status === "pending");
	const lines = [
		`  Campaign ${store.campaignId} (consent ${store.consent.bindingSha256.slice(0, 12)}, given ${new Date(store.consent.consentedAt).toISOString()}).`,
		...(b.codeTools ? [`    • Paid code-tools campaign. Run resumes under owner approval ${b.approvalSha256} and the existing request ceilings.`] : []),
		`    • ${done}/${own.length} runs done${b.partition ? ` (worker ${b.partition.worker}/${b.partition.workers})` : ""}. ` +
			`Settled cost ${formatCostCap(ledger.settledCostMicros)}${b.partition && store.consent.continues ? " in this ledger (includes inherited cost)" : ""} of ${b.partition ? "shared " : ""}stop line ${formatCostCap(b.stopLineMicros)} ` +
			"(re-checked against the runs' own records and the campaign journal).",
		// IZ (review L-N5): a run that was going when Pi stopped is read first, and its fate is said plainly.
		...(opens.length > 1 ? [`    • Runs ${opens.map((run) => run.index).join(", ")} were going when Pi stopped. Their results are read first; if one cannot be read, ` +
			"no next run starts, the campaign stops as UNKNOWN and that run is never started again."]
			: open ? [`    • Run ${open.index} was going when Pi stopped. Its result is read first; if it cannot be read, the campaign stops ` +
			"as UNKNOWN and that run is never started again."] : []),
		...(goalCampaignConcurrency(b) > 1 ? [`    • Up to ${goalCampaignConcurrency(b)} runs at once (consented).`] : []),
		`    • ${next ? `${open ? "Then" : "Next"}: run ${next.index}${next.status === "paused" ? " (resumes in place)" : ""}.` : "No run left."} ` +
			`Each run up to ${b.perRunCeiling} requests. Session model ${b.pin}. Sign-in: ${b.signIn ?? "not recorded"}.`,
		"    • Runs go on without asking again only while the plan, pin, sign-in and launch setup are unchanged.",
		`    • ${CAMPAIGN_CANCEL_TERMS}`,
	];
	return lines.flatMap((line) => indentWrap(line, width)).join("\n");
}

/**
 * IX-M2: resume of a campaign this process did not create: the ledger is re-derived first (verifyGoalCampaignLedger), then
 * the person sees the resume dialog. Only Run marks the store as consented in this process; anything else leaves it inert.
 */
export async function confirmGoalCampaignResume(store: GoalCampaignStore, port: Pick<GoalCampaignRunPort, "observe">,
	ask: (text: string) => Promise<boolean>, now: () => number = Date.now): Promise<"resumed" | "declined" | "tampered" | "superseded" | "over" | "retry"> {
	// R2-03/R3-01: a refused context estimate is reported at entry, before ledger observation, any dialog or control write.
	const estimateRefusal = goalCampaignContextEstimateRefusal(store.consent.binding.codeTools?.limits);
	if (estimateRefusal) return refuse(estimateRefusal);
	const verified = await withPartitionMutation(store, async () => {
		await assertPartitionForkCommitted(store);
		if (await goalCampaignSuccessor(store) !== null) return await stopWith(store, null, now, "superseded");
		await recoverPartitionTransitions(store, now());
		return trustedLedger.has(store) ? { kind: "verified" as const, ledger: await store.readLedger() } : await verifyLedgerRecords(store, port, now);
	});
	if (verified.kind === "retry") return "retry";
	if (verified.kind === "stopped") return verified.reason;
	// IZ (review L-N6): nothing to ask for a campaign that is over (complete, or stopped for a reason other than a setup change).
	if (verified.ledger.state === "complete" || (verified.ledger.state === "stopped" && verified.ledger.stopReason !== "drift")) return "over";
	if (!await ask(formatGoalCampaignResume(store, verified.ledger))) return "declined";
	liveConsent.add(store);
	return "resumed";
}

/** IX-L1: what `resume` must do now: continue under this consent, ask for a NEW consent (setup changed while held by a
 * pause or a drift stop), or report that the campaign is over. Pure. */
export function goalCampaignResumeKind(ledger: GoalCampaignLedger, liveBindingSha256: string | null): "continue" | "new-consent" | "stopped" | "complete" {
	if (ledger.state === "complete") return "complete";
	if (ledger.state !== "stopped" && ledger.runs.some((run) => run.status === "starting" || run.status === "running")) return "continue";
	const held = ledger.state === "paused" || (ledger.state === "stopped" && ledger.stopReason === "drift");
	if (held && liveBindingSha256 !== ledger.bindingSha256) return "new-consent";
	if (ledger.state === "stopped") return "stopped";
	return "continue";
}

/** JP: the table-wide status line of a partitioned table (every worker). */
export function formatGoalCampaignTableStatus(view: GoalCampaignTableView, binding: Pick<GoalCampaignBinding, "runs" | "stopLineMicros" | "partition" | "tableSha256">): string {
	if (!view.journalOk) return `Table ${binding.tableSha256.slice(0, 12)} (all workers): the campaign journal is damaged; every worker stops before its next run.`;
	return [`Table ${binding.tableSha256.slice(0, 12)} (all ${binding.partition?.workers ?? 1} workers): ${view.done}/${binding.runs} runs done`,
		`${formatCostCap(view.settledCostMicros)} settled + ${view.inFlight.length} going (bound ${formatCostCap(view.inFlightBoundMicros)}) of shared stop line ${formatCostCap(binding.stopLineMicros)}`,
		...(view.inFlight.length ? [view.inFlight.map((run) => `run ${run.index}`).join(", ") + " going"] : []),
		...(view.pendingSettlements?.length ? [`ADMISSION BLOCKED: settlement pending for run(s) ${view.pendingSettlements.join(", ")}`] : []),
		...(view.pendingPublications?.length ? [`ADMISSION BLOCKED: bound amendment publication pending; retry continue on its source`] : []),
		...(view.restarts ? [`${view.restarts} infra-failed restart${view.restarts === 1 ? "" : "s"} table-wide`] : []),
		...(view.tableStop ? [`TABLE STOPPED by ${view.tableStop.campaignId} (${view.tableStop.reason}): no worker starts a new run`] : [])].join(" · ");
}

/** Status lines of every campaign in this project (read-only; a damaged record is reported, never repaired). */
export async function readGoalCampaignStatusLines(cwd: string): Promise<string[]> {
	const root = join(resolve(cwd), ".pi", "workflow-campaigns");
	let names: string[];
	try { names = (await readdir(root)).filter((name) => name.startsWith("campaign-")).sort(); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
	const lines: string[] = [], tables = new Set<string>();
	for (const name of names) {
		try {
			const dir = campaignDir(cwd, name);
			const consent = await readConsentRecord(dir, name);
			const ledger = await readRawLedger(storeFor(dir, consent, []));
			// JP: a worker's status shows the table-wide progress of ALL workers (from the per-table journal) first.
			const b = consent.binding;
			if (b.partition !== undefined && !tables.has(b.tableSha256)) {
				tables.add(b.tableSha256);
				lines.push(formatGoalCampaignTableStatus(await readGoalCampaignTableView(cwd, b.tableSha256, b.inFlightBoundMicros ?? 0), b));
			}
			lines.push(formatGoalCampaignStatus(ledger));
		} catch (error) {
			lines.push(`Campaign ${name}: records could not be verified (${error instanceof Error ? error.message : String(error)}).`);
		}
	}
	return lines;
}

/** The fixed request (task) a campaign submits for a shard run (derived only from sealed plan fields; covered by the shard list digest). */
export function goalCampaignShardRequest(tableId: string, shard: GoalCampaignShard): string {
	return `Science shard ${shard.approvalId} of table ${tableId}: run trial ${shard.index} (seed ${shard.seed}) exactly as the sealed definition says.`;
}

/** IZ: the request the runtime puts in the preview of a campaign-started shard run: the Goal invocation request of the
 * sealed definition with the shard request as its task (the same function the runtime uses). */
export function goalCampaignInvocationRequest(sealed: ReturnType<typeof parseGoalWorkflowSpec>, tableId: string, shard: GoalCampaignShard): string {
	return goalInvocationRequest(sealed, goalCampaignShardRequest(tableId, shard));
}

/** The binding digest NOW: the plan is re-read and re-verified (every pinned file), then bound with the live pin and launch facts. */
export async function goalCampaignBindingNow(planPath: string, terms: GoalCampaignTerms): Promise<string> {
	return goalCampaignBinding(await readGoalCampaignPlan(planPath), terms).bindingSha256;
}

const runRecordMac = (body: Record<string, unknown>): string => createHmac("sha256", RUN_RECORD_KEY).update(canonical(body)).digest("hex");

/** IU: module-private producer of the record "campaign consent satisfies this run's consent". Exclusive create: at most
 * one per shard index per campaign, never overwritten. Nothing outside this module can write it. IX-M2: the record is
 * chained to the campaign consent record digest and carries a per-process MAC (module-private key). */
async function recordCampaignRunConsent(store: GoalCampaignStore, shard: GoalCampaignShard, definitionFingerprint: string,
	request: string, previewSha256: string, now: number, attempt = 0, goalRunId?: string): Promise<boolean> {
	const body = { schema: "goal-campaign-run-consent-v1", provenance: "campaign-consent", campaignId: store.campaignId,
		campaignBindingSha256: store.consent.bindingSha256, consentRecordSha256: sha(canonical(store.consent)), index: shard.index,
		approvalId: shard.approvalId, definitionSha256: shard.definitionSha256, definitionFingerprint, requestSha256: sha(request),
		previewSha256, confirmedAt: now, ...(attempt ? { attempt } : {}), ...(goalRunId ? { goalRunId } : {}) };
	const file = join(store.dir, "runs", runConsentName(shard.index, attempt));
	if (!await writeJsonExclusive(file, { ...body, mac: runRecordMac(body) }, undefined, campaignCommitFence())) return false;
	await syncFileAndDirectory(file);
	let confirmed = confirmedRuns.get(store);
	if (!confirmed) confirmedRuns.set(store, confirmed = new Set());
	confirmed.add(runKey(shard.index, attempt));
	return true;
}

const PREVIEW_KEYS: ReadonlySet<string> = new Set(["executionFoundation", "request", "definition", "profile", "profileProposal", "workflows",
	"remainingDepth", "exclusions", "generationLimit"]);

/** IX-M1: the sealed shard envelope a preview must match beyond request and definition. Returns false on any difference. */
function previewMatchesEnvelope(store: GoalCampaignStore, shard: GoalCampaignShard, view: Record<string, unknown>,
	sealed: ReturnType<typeof parseGoalWorkflowSpec>, fingerprint: string, signInOf: (models: readonly string[]) => string): boolean {
	// Every key is known; no reference manifest, recovery or anything unsealed; no child workflows.
	if (Object.keys(view).some((key) => !PREVIEW_KEYS.has(key))) return false;
	if (view.executionFoundation !== "workflow-engine" || !Array.isArray(view.workflows) || view.workflows.length !== 0) return false;
	if (view.remainingDepth !== undefined && !count(view.remainingDepth)) return false;
	if (view.exclusions !== undefined && (!Array.isArray(view.exclusions) || view.exclusions.some((e) => typeof e !== "string"))) return false;
	const generations = sealed.goal.limits?.generations;
	if (view.generationLimit !== undefined && (!count(view.generationLimit, 1) || (count(generations, 1) && view.generationLimit > generations))) return false;
	// Profile: exactly the sealed definition's default execution profile, role by role.
	const named = sealed.defaultExecutionProfile, mapping = named ? sealed.executionProfiles?.[named] : undefined;
	if (!mapping) return false;
	const expected = new Map<string, { model: string; thinking: string }>();
	for (const slot of collectWorkflowProfileStageSlots(sealed as unknown as Parameters<typeof collectWorkflowProfileStageSlots>[0])) {
		const runtime = (mapping as Record<string, { model?: unknown; thinking?: unknown } | undefined>)[slot.id];
		if (!runtime || typeof runtime.model !== "string" || typeof runtime.thinking !== "string" || !slot.profileRole) return false;
		const prior = expected.get(slot.profileRole);
		if (prior && (prior.model !== runtime.model || prior.thinking !== runtime.thinking)) return false;
		expected.set(slot.profileRole, { model: runtime.model, thinking: runtime.thinking });
	}
	const profile = view.profile;
	if (!isRecord(profile) || profile.templateFingerprint !== fingerprint || !Array.isArray(profile.roles) || profile.roles.length !== expected.size) return false;
	const models: string[] = [];
	for (const role of profile.roles) {
		const want = isRecord(role) && typeof role.role === "string" ? expected.get(role.role) : undefined;
		if (!want || !isRecord(role) || role.model !== want.model || role.thinking !== want.thinking) return false;
		models.push(want.model);
	}
	// Profile proposal: the first capture, no exceptions, based on the consented session model.
	const proposal = view.profileProposal;
	if (!isRecord(proposal) || proposal.captureRevision !== 1 || proposal.previousCaptureHash !== null || !Array.isArray(proposal.exceptions)
		|| proposal.exceptions.length !== 0 || !isRecord(proposal.initialBase)
		|| (proposal.initialBase.model !== undefined && proposal.initialBase.model !== store.consent.binding.pin)) return false;
	// Sign-in: the identity these models need is the consented one (or none for a stock provider).
	const signIn = signInOf([...models, `${shard.provider}/${shard.model}`]);
	if (signIn.startsWith("refused")) return false;
	return signIn === (store.consent.binding.signIn ?? "none") || signIn === "none";
}

/**
 * IU: the per-run consent of ONE campaign shard. The runtime calls it in place of the consent screen at the exact F1
 * place (goal-workflow-runtime.ts:9292-9296, `boundConfirm.call(initialHost, preview)`), so every other check of a normal
 * Goal run stays as it is. It answers yes only once, and only when ALL hold at that moment:
 * a person consented to this campaign in this process (create, or Run on the resume dialog) and the ledger is the one this
 * module wrote; the COMPLETE preview matches the sealed shard envelope (request, definition bytes and fingerprint, request
 * limit within the consented ceiling, profile roles = the sealed default execution profile, first profile capture based on
 * the consented session model, no child workflows / recovery / unknown fields, only the exact pinned code-tools reference
 * manifest when applicable, the consented sign-in
 * identity); the live binding (plan, pin, sign-in, launch facts) equals the consented one; the ledger has exactly this shard
 * `starting` in a running campaign with no pause/cancel; and the run-consent record was newly created. Anything else is no.
 * The export is inert without the module-private consent state (IX-L5).
 */
export function goalCampaignRunConfirm(store: GoalCampaignStore, shard: GoalCampaignShard, tableId: string,
	liveBindingSha256: () => Promise<string>, now: () => number = Date.now,
	signInOf: (models: readonly string[]) => string = goalCampaignSignIn): (preview: object) => Promise<boolean> {
	let used = false, confirmed = false;
	const confirm = async (preview: object): Promise<boolean> => {
		if (used) return false;
		used = true;
		try {
			if (!liveConsent.has(store) || !trustedLedger.has(store)) return false;
			await assertPartitionForkCommitted(store);
			const view = preview as { request?: unknown; definition?: unknown };
			if (!isRecord(preview)) return false;
			const goalRunId = goalAdmissionPreviewRunId(preview);
			const bytes = await readFile(await insideReal(dirname(store.consent.planPath), shard.definitionPath));
			if (sha(bytes) !== shard.definitionSha256) return false;
			const sealed = parseGoalWorkflowSpec(JSON.parse(bytes.toString("utf8")));
			// Campaigns have no human-review runner action. A human rejection can open a new planner.
			if (sealed.goal.criteria.some(criterion => criterion.verifier.kind === "human")) return false;
			if (goalRunId !== undefined && !SAFE_TASK_ID.test(goalRunId)) return false;
			// IZ (parallel-iy-smoke ROOT-CAUSE): the runtime shows the request the Goal policy is invoked with,
			// goalInvocationRequest(definition, task) (goal-workflow-runtime.ts goalPolicyRequest), where the task is the shard
			// request the campaign submits. The expected value is derived through that same function from the SEALED definition.
			const request = goalCampaignInvocationRequest(sealed, tableId, shard);
			if (view.request !== request) return false;
			const shown = parseGoalWorkflowSpec(JSON.parse(JSON.stringify(view.definition)));
			const fingerprint = workflowDefinitionFingerprint(sealed);
			if (workflowDefinitionFingerprint(shown) !== fingerprint) return false;
			const limit = shown.goal.limits?.requests;
			if (!count(limit, 1) || limit > store.consent.binding.perRunCeiling) return false;
			// Code-tools v2 only: the preview may carry a reference manifest, and it must be EXACTLY the sealed candidate tree
			// (the definition's referencePaths), every digest/size equal to the consent-pinned candidate manifest. Anything else is no.
			let envelopeView = preview as Record<string, unknown>;
			if (Object.hasOwn(preview, "referenceManifest")) {
				const tools = shard.codeTools;
				if (!tools || !isCodeToolsLiveSpec(tools.host)) return false;
				const references = parseGoalReferenceManifest((preview as Record<string, unknown>).referenceManifest);
				const manifestBytes = await readFile(await insideReal(dirname(store.consent.planPath), tools.host.manifestPath));
				if (sha(manifestBytes) !== tools.manifestSha256) return false;
				const listed: unknown = JSON.parse(manifestBytes.toString("utf8"));
				const files = isRecord(listed) && Array.isArray(listed.files) ? listed.files : [];
				const pinned = new Map<string, { sha256: unknown; bytes: unknown; mode: unknown }>();
				for (const file of files) if (isRecord(file) && typeof file.path === "string")
					pinned.set(`${tools.host.candidateRoot}/${file.path}`, { sha256: file.sha256, bytes: file.bytes, mode: file.mode });
				const shown = references.files.map((file) => file.path).sort();
				const declared = [...(sealed.goal.authority.referencePaths ?? [])].sort();
				if (shown.length !== pinned.size || shown.length !== declared.length || shown.some((path, i) => path !== declared[i])) return false;
				for (const file of references.files) {
					const want = pinned.get(file.path);
					// Same mode rule as the capture check (codeToolsVerifyCaptureManifest): the executable bit maps to 0555/0444.
					if (!want || want.sha256 !== file.sha256 || want.bytes !== file.bytes
						|| ((file.mode & 0o111) ? 0o555 : 0o444) !== want.mode) return false;
				}
				const { referenceManifest: _references, ...rest } = preview as Record<string, unknown>;
				envelopeView = rest;
			} else if (sealed.goal.authority.referencePaths?.length) return false;
			if (!previewMatchesEnvelope(store, shard, envelopeView, sealed, fingerprint, signInOf)) return false;
			if (await liveBindingSha256() !== store.consent.bindingSha256) return false;
			const mutation = campaignSourceMutation.getStore();
			return await withCampaignControlLease(store, async () => {
				const ledger = await store.readLedger();
				const run = ledger.runs[shard.index - 1];
				// Starts are serial; up to N-1 other shards can already be running.
				const others = ledger.runs.filter(entry => entry !== run && (entry.status === "starting" || entry.status === "running"));
				if (ledger.state !== "running" || run?.status !== "starting" || others.some(entry => entry.status === "starting")
					|| others.length >= goalCampaignConcurrency(store.consent.binding)) return false;
				const attempt = attemptOf(run);
				const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
				if (!journal.ok || journal.entries.some(e => e.type === "prestart-void" && e.campaignId === store.campaignId &&
					e.preStart?.index === shard.index && e.preStart.attempt === attempt)) return false;
				const control = await store.readControl();
				if (control.pause || control.cancel) return false;
				if (shard.codeTools) assertCodeToolsControlCurrent(store);
				confirmed = await recordCampaignRunConsent(store, shard, fingerprint, request, sha(canonical(JSON.parse(JSON.stringify(preview)))), now(), attempt, goalRunId);
				if (shard.codeTools) assertCodeToolsControlCurrent(store);
				return confirmed;
			}, mutation?.store === store ? mutation.assertOwner : undefined);
		} catch {
			confirmed = false;
			return false;
		}
	};
	if (shard.codeTools && store.consent.binding.codeTools && liveConsent.has(store) && store.shards[shard.index - 1] === shard && codeToolsStarts.has(store.dir)) {
		const workspace = dirname(store.consent.planPath);
		registerCodeToolsCampaignConfirm(confirm, { workspace, definitionHash: shard.codeTools.definitionHash, inputs: shard.codeTools.inputs,
			check(requireConfirmed) {
				if (!liveConsent.has(store) || (requireConfirmed && !confirmed)) return refuse('code-tools run consent is missing');
				const approved = codeToolsApprovedPlans.get(store);
				if (!approved || approved.tableId !== tableId || approved.tableSha256 !== store.consent.binding.tableSha256
					|| approved.shardListSha256 !== store.consent.binding.shardListSha256) return refuse('code-tools run approval is missing');
				if (assertCodeToolsOwnerApproval(approved, workspace) !== store.consent.binding.approvalSha256)
					return refuse('code-tools approval record changed since consent');
				assertCodeToolsControlCurrent(store, requireConfirmed);
			},
			markCleanupUnconfirmed: () => recordCodeToolsCleanupFence(store, shard.index) });
	}
	return confirm;
}

/** IU: whether the campaign confirm of this shard really said yes (its record exists, bound to this campaign and shard).
 * The launcher checks it after start, so a run the runtime refused or failed before consent is never counted as a trial.
 * IX-M2: only a yes given in this process counts, and the record's MAC (module-private key) and consent chain must verify,
 * so a planted or forged runs/<i>.consent.json is never accepted. */
export async function goalCampaignRunConsented(store: GoalCampaignStore, shard: GoalCampaignShard): Promise<boolean> {
	try {
		// JK: the attempt is the ledger's (restarts of this shard so far); a restart has its own record.
		const attempt = attemptOf((await store.readLedger()).runs[shard.index - 1]);
		if (!confirmedRuns.get(store)?.has(runKey(shard.index, attempt))) return false;
		const record: unknown = JSON.parse(await readFile(join(store.dir, "runs", runConsentName(shard.index, attempt)), "utf8"));
		if (!isRecord(record) || typeof record.mac !== "string") return false;
		const { mac, ...body } = record;
		const expected = Buffer.from(runRecordMac(body), "hex"), given = Buffer.from(mac, "hex");
		return expected.length === given.length && timingSafeEqual(expected, given)
			&& record.schema === "goal-campaign-run-consent-v1" && record.provenance === "campaign-consent"
			&& record.campaignId === store.campaignId && record.campaignBindingSha256 === store.consent.bindingSha256
			&& record.consentRecordSha256 === sha(canonical(store.consent))
			&& record.index === shard.index && record.definitionSha256 === shard.definitionSha256 && (record.attempt ?? 0) === attempt;
	} catch { return false; }
}
/** Runner: steps until the campaign completes, stops, pauses or needs a new consent. One run at a time, or (JL) up to the
 * consented concurrency N at once (runGoalCampaignConcurrent). */
export async function runGoalCampaign(store: GoalCampaignStore, port: GoalCampaignRunPort, now: () => number = Date.now,
	onStep?: (step: GoalCampaignStepResult) => void): Promise<GoalCampaignStepResult> {
	if (goalCampaignConcurrency(store.consent.binding) > 1) return await runGoalCampaignConcurrent(store, port, now, onStep);
	let announced: string | null = null;
	for (;;) {
		const step = await stepGoalCampaign(store, port, now);
		if (step.kind === "waiting") {
			// KB (v3): wait in short slices (pause / cancel / a Pi restart are seen at the next step); the wait itself is durable.
			const key = step.settlement ? `settlement:${step.index}` : step.publication ? `publication:${step.index}`
				: step.liveRun ? `live:${step.index}` : `${step.index}:${step.until}`;
			if (announced !== key) { announced = key; onStep?.(step); }
			const ms = Math.max(1, Math.min(GOAL_CAMPAIGN_IDLE_SLICE_MS, step.until - now()));
			try { await (port.idle ? port.idle(ms) : new Promise<void>((resolve) => setTimeout(resolve, ms))); }
			catch (error) {
				if (!(error instanceof GoalCampaignDetachedError)) throw error;
				return await withStepLock(store, async () => {
					const ledger = await store.readLedger();
					if (ledger.state === "running") { ledger.state = "paused"; ledger.updatedAt = now(); await store.writeLedger(ledger); }
					return { kind: "paused" } as const;
				});
			}
			continue;
		}
		onStep?.(step);
		if (step.kind !== "ran") return step;
	}
}
export const GOAL_CAMPAIGN_IDLE_SLICE_MS = 5_000;

export function formatGoalCampaignWait(campaignId: string, step: Extract<GoalCampaignStepResult, { kind: "waiting" }>): string {
	const prefix = `Campaign ${campaignId}: `;
	if (step.settlement) return `${prefix}no new run can start while table settlement for run ${step.index} is incomplete.`;
	if (step.publication) return `${prefix}table continuation publication is incomplete; retry /workflow goal campaign continue` +
		`${step.publicationCampaignId ? ` ${step.publicationCampaignId}` : ""} on the source worker.`;
	if (step.liveRun) return `${prefix}run ${step.index} is still running; waiting for that same run to finish.`;
	return `${prefix}run ${step.index} waits for its infra-restart backoff until ${new Date(step.until).toISOString()} (nothing else of this worker to start).`;
}

/** KB (parent decision B): can this worker's campaign continue the SAME table after its table stop? Only when the stop was
 * caused by a run whose own records show an orchestration-only failure (UNKNOWN in Goal setup, no paid lane started, no paid
 * frame sent); never for a paid-stage UNKNOWN (even provably unbilled), drift, tamper, interruption or a damaged journal. */
export interface GoalCampaignTableStopReleasePlan {
	readonly stopSeq: number; readonly stopCampaignId: string; readonly index: number; readonly goalRunId: string;
	/** For KS, goalRunId is informational (empty if no orphan was published); the proof is authoritative. */
	readonly preStart?: GoalCampaignPreStartRelease;
	/** Restarts this trial already had (journal), so the released one is restart number priorRestarts + 1. */
	readonly priorRestarts: number;
	/** Another worker already wrote the release (and the amendment) for this stop. */
	readonly alreadyReleased: boolean; readonly amendmentSeq?: number;
	/** KD: this campaign's ledger said "tampered" (a verdict an earlier Pi check wrote itself, not a recorded fact) and its
	 * records re-derived in full in this process under the current code; the table stop in the journal is the stop that counts. */
	readonly clearedTamperVerdict?: true;
	/** KF: the stopping run's only failure is Goal requests that provably never left the process (sentCount 0); released
	 * only into the v4 rule set. */
	readonly unsentOnly?: true;
	/** A finalized interrupted run whose own records show no paid lane ever began. */
	readonly interruptedBeforePaid?: { readonly tableRestart: number };
	/** KP: the stopping run ended UNKNOWN in a started run whose cost is now bounded (its own records); under the SAME sealed
	 * unknown-trial rule (room left table-wide) it is recorded as an unknown-trial cell at that cost, not restarted. */
	readonly unknownTrial?: { readonly settledCostMicros: number; readonly cellNumber: number; readonly max: number };
}
export async function goalCampaignTableStopReleaseCheck(...args: Parameters<typeof tableStopReleaseCheck>): ReturnType<typeof tableStopReleaseCheck> {
	return await withPartitionMutation(args[0], () => tableStopReleaseCheck(...args));
}

async function tableStopReleaseCheck(store: GoalCampaignStore, port: Pick<GoalCampaignRunPort, "observe">):
	Promise<{ readonly ok: true; readonly plan: GoalCampaignTableStopReleasePlan } | { readonly ok: false; readonly reason: string }> {
	const no = (reason: string) => ({ ok: false as const, reason });
	if (!trustedLedger.has(store)) return no("the campaign's records must be verified first");
	await assertPartitionForkCommitted(store);
	if (await goalCampaignSuccessor(store) !== null) return no("the campaign was already continued");
	await recoverPartitionTransitions(store, Date.now());
	const ledger = await store.readLedger();
	// KD (a5, 2026-11-22): "tampered" in a ledger is only ever written by this module (stopWith) as its fail-closed verdict;
	// it is not a recorded fact and it carries no journal entry. A reopen check that could not price paid runs (host model
	// registry not yet recorded) wrote it over a5 worker 2's "unknown". Such a verdict is set aside ONLY when the ledger on
	// disk is exactly the one verifyGoalCampaignLedger re-derived in full in this process (journal chain, journal ⊆ ledger,
	// every run's own Goal run record, costs, consent records) and the journal's table stop is the orchestration-only
	// UNKNOWN stop checked below (a tamper detected while running writes a "tampered" table stop and stays refused).
	const tamperVerdict = ledger.state === "stopped" && ledger.stopReason === "tampered";
	if (tamperVerdict && !(reverified.has(store) && trustedLedger.get(store) === canonical(ledger)))
		return no("campaign is stopped (tampered) and its records were not re-verified in full in this Pi session");
	const eligibleInterrupt = v4(store.consent.binding.infraRestart);
	const pausedSibling = ledger.state === "paused" && !!ledger.partition && eligibleInterrupt;
	if (!pausedSibling && (ledger.state !== "stopped" || (ledger.stopReason !== "unknown" && ledger.stopReason !== "table-stopped" && !tamperVerdict
		&& !(eligibleInterrupt && ledger.stopReason === "interrupted"))))
		return no(`campaign is ${ledger.state}${ledger.stopReason ? ` (${ledger.stopReason})` : ""}; only a table stop by an UNKNOWN run can be released`);
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	if (!journal.ok) return no("the campaign journal of this table is damaged");
	if (pendingSettlements(journal.entries).length) return no("the table has an unfinished run settlement");
	const partition = store.consent.binding.partition;
	const { stops, active } = tableStops(journal.entries, partition !== undefined, eligibleInterrupt);
	const releases = journal.entries.filter((entry) => entry.type === "table-stop-release");
	// A release may outlive a failed publication. Recover the source's own uncarried run, not a later sibling stop.
	const ownReleases = releases.filter(e => {
		if (e.campaignId !== store.campaignId || !count(e.index, 1)) return false;
		const cell = ledger.runs[e.index - 1];
		if (!cell || cell.settledCostMicros !== undefined) return false;
		if (e.preStart) {
			const proof = e.preStart;
			return cell.status === "unknown" && cell.goalRunId === undefined && proof.index === e.index
				&& attemptOf(cell) === proof.attempt && proof.stopSeq === e.stopSeq && e.goalRunId === (proof.orphanRunId ?? undefined)
				&& journal.entries.slice(0, e.seq).some(v => v.type === "prestart-void" && v.campaignId === e.campaignId
					&& canonical(v.preStart) === canonical(proof));
		}
		return typeof e.goalRunId === "string" && cell.goalRunId === e.goalRunId
			&& cell.status === (interruptedRelease(journal.entries, e) ? "interrupted" : "unknown");
	});
	if (ownReleases.length > 1) return no("the source has competing releases for its stopping attempt");
	const ownRelease = ownReleases[0];
	if (!ownRelease && active.length > 1) return no(`${active.length} table stops are open; only one orchestration-only stop can be released`);
	const stop = ownRelease ? stops.find((e) => e.campaignId === store.campaignId && (e.seq === ownRelease.stopSeq
		|| (e.stopSeq !== undefined && e.stopSeq === ownRelease.stopSeq))) : active[0] ?? stops.at(-1);
	if (!stop) return no(ownRelease ? "the source's release has no matching table stop" : "this table has no table stop");
	const released = releases.find((release) => release.stopSeq === stop.seq || (stop.stopSeq !== undefined && release.stopSeq === stop.stopSeq));
	const stopSeq = released?.stopSeq ?? stop.seq;
	const anchorSeq = stop.stopSeq ?? stop.seq;
	if (stop.reason === "interrupted" && eligibleInterrupt)
		return await interruptedReleaseCheck(store, port, ledger, journal.entries, stop, released);
	if (pausedSibling || stop.reason !== "unknown") return no(`the table stop was caused by ${stop.reason ?? "an unknown reason"}; only an orchestration-only UNKNOWN can be released`);
	// The stopping run: the one run of the table whose last journal word is UNKNOWN without a cost (from the stopping worker).
	const last = new Map<number, GoalCampaignJournalEntry>();
	for (const raw of journal.entries.slice(0, stop.seq + (stop.type === "run" ? 1 : 0))) {
		const entry = asRunEntry(raw);
		if (!count(entry.index, 1) || entry.type === "retire" || entry.type === "settling") continue;
		if (entry.type === "release" || entry.type === "table-stop-release" || (entry.type === "run" && entry.status === "infra-failed"))
			last.delete(entry.index); else last.set(entry.index, entry);
	}
	const unknown = [...last.values()].filter((entry) => entry.type === "run" && entry.status === "unknown");
	if (unknown.length !== 1 || unknown[0]!.campaignId !== stop.campaignId)
		return no(`${unknown.length} UNKNOWN run(s) before the table stop; exactly one, of the stopping worker, can be released`);
	const run = unknown[0]!;
	if (run.settledCostMicros !== undefined) return no(`run ${run.index} has a bounded cost (a paid-stage UNKNOWN), not an orchestration-only failure`);
	// KD: a set-aside tamper verdict on the stopping worker needs its own ledger to show that same UNKNOWN run (as "unknown" would).
	if (tamperVerdict && stop.campaignId === store.campaignId
		&& !ledger.runs.some((entry) => entry.index === run.index && entry.status === "unknown" && entry.goalRunId === run.goalRunId))
		return no(`campaign is stopped (tampered) and its ledger does not show the stopping run ${run.index} as UNKNOWN`);
	if (journal.entries.slice(anchorSeq + 1).some((entry) => entry.type === "claim" && !released))
		return no("a run was started after the table stop");
	const owner = stop.campaignId === store.campaignId;
	if (run.goalRunId === undefined) return await preStartReleaseCheck(store, ledger, journal.entries, run, stop, stopSeq, released);
	if (typeof run.goalRunId !== "string") return no("invalid Goal run ID in the table stop");
	const forkLineage = partition && (store.consent.partitionFork || (await consentChain(store)).some((consent) => consent.partitionFork));
	if (!owner && !released && forkLineage) return no("only the stopping worker can first release this stop; wait for its recorded release");
	const observation = owner || !released || !reclassifies(released) ? await observeRun(port, run.goalRunId!) : null;
	const observed = observation?.status === "unknown" ? observation : null;
	// KF: or its only failure is Goal requests that provably never left the process (every receipt sentCount 0).
	const unsentOnly = observed?.unsentOnly === true && observed.orchestrationOnly !== true;
	// KP (a8 run 93): a release already written as an unknown-trial cell, or a started run that is not restartable but whose
	// UNKNOWN now has a bounded cost: recorded as an unknown-trial cell under the sealed K rule while it has room.
	const rule = store.consent.binding.unknownTrials;
	const priorTrials = goalCampaignUnknownTrialCount(journal.entries.slice(0, stop.seq));
	if (released && reclassifies(released)) {
		if (!rule || !count(released.settledCostMicros)) return no("the release of this table stop is an unknown-trial cell, but this campaign has no unknown-trial rule");
		// a9r (engine review F1): the stopping worker completing its OWN journaled release (successor not yet created) re-checks what
		// the first release required: the run's campaign run-consent record and its own records still reading the same bounded UNKNOWN.
		if (released.goalRunId !== run.goalRunId || released.index !== run.index || released.campaignId !== stop.campaignId
			|| (owner && (!await runRecordIn(store, run.index!, attemptOf(ledger.runs[run.index! - 1]))
			|| observed?.status !== "unknown" || observed.settledCostMicros !== released.settledCostMicros)))
			return no(`run ${run.index}'s journaled unknown-trial release no longer matches its consent record or its own records`);
		return { ok: true, plan: { stopSeq, stopCampaignId: stop.campaignId, index: run.index!, goalRunId: run.goalRunId!, priorRestarts: 0,
			alreadyReleased: true, ...(released.amendmentSeq !== undefined ? { amendmentSeq: released.amendmentSeq } : {}),
			...(tamperVerdict ? { clearedTamperVerdict: true as const } : {}),
			unknownTrial: { settledCostMicros: released.settledCostMicros, cellNumber: priorTrials + 1, max: rule.max } } };
	}
	if (observed && observed.status === "unknown" && observed.orchestrationOnly !== true && !unsentOnly && count(observed.settledCostMicros)
		&& !released && rule) {
		if (priorTrials >= rule.max) return no(`the sealed unknown-trial rule has no room (${priorTrials}/${rule.max} used); run ${run.index} stops the table`);
		// a9r (engine review R2): an unknown-trial cell needs the started run's own campaign run-consent record (the stopping worker's
		// lineage, the attempt the ledger records), checked BEFORE any release is written.
		if (!owner) return no("only the stopping worker can write the first unknown-trial release");
		const ownRun = ledger.runs[run.index! - 1];
		if (!ownRun || ownRun.goalRunId !== run.goalRunId || ownRun.status !== "unknown"
			|| !await runRecordIn(store, run.index!, attemptOf(ownRun)))
			return no(`run ${run.index} has no campaign run-consent record matching its attempt; it cannot become an unknown-trial cell`);
		if (ledger.runs.some((entry) => entry.status === "starting" || entry.status === "running" || entry.status === "infrastructure" || entry.status === "interrupted"
			|| (entry.status === "unknown" && entry.goalRunId !== run.goalRunId))) return no("this campaign has another run that is open or UNKNOWN");
		return { ok: true, plan: { stopSeq, stopCampaignId: stop.campaignId, index: run.index!, goalRunId: run.goalRunId!, priorRestarts: 0,
			alreadyReleased: false, ...(tamperVerdict ? { clearedTamperVerdict: true as const } : {}),
			unknownTrial: { settledCostMicros: observed.settledCostMicros, cellNumber: priorTrials + 1, max: rule.max } } };
	}
	// a9r (engine review R4): a one-worker campaign's stop is released only as an unknown-trial cell (KP above); a restart release
	// (KB/KF) of a one-worker table is refused BEFORE any journal write (its successor binding could equal the stopped one).
	if (store.consent.binding.partition === undefined)
		return no(`run ${run.index} cannot be recorded as an unknown-trial cell; a one-worker campaign is not restarted after a table stop`);
	if (!observed || observed.status !== "unknown" || (observed.orchestrationOnly !== true && !unsentOnly) || observed.paidUnbilled === true || count(observed.knownPaidMicros, 1))
		return no(`run ${run.index} (${run.goalRunId}) does not show an orchestration-only failure or provably unsent paid requests in its own records (a paid frame may have been sent)`);
	const priorRestarts = restartHistory(journal.entries, run.index!, run.seq).length;
	if (!owner && !released) return no("only the stopping worker can verify its restart attempt and first release this stop");
	if (owner) {
		const own = ledger.runs[run.index! - 1];
		if (!goalCampaignOwns(partition, run.index!) || (await store.readControl()).cancel
			|| !own || own.status !== "unknown" || own.goalRunId !== run.goalRunId || own.settledCostMicros !== undefined
			|| attemptOf(own) !== priorRestarts || (run.attempt !== undefined && run.attempt !== priorRestarts)
			|| !await runRecordIn(store, run.index!, priorRestarts))
			return no("the stopping worker's ledger or run consent does not match the restart attempt");
	}
	// This worker's own ledger: nothing else open or unknown.
	if (ledger.runs.some((entry) => entry.status === "starting" || entry.status === "running" || entry.status === "infrastructure" || entry.status === "interrupted"
		|| (entry.status === "unknown" && entry.goalRunId !== run.goalRunId))) return no("this campaign has another run that is open or UNKNOWN");
	return { ok: true, plan: { stopSeq, stopCampaignId: stop.campaignId, index: run.index!, goalRunId: run.goalRunId!, priorRestarts,
		alreadyReleased: released !== undefined, ...(released?.amendmentSeq !== undefined ? { amendmentSeq: released.amendmentSeq } : {}),
		...(tamperVerdict ? { clearedTamperVerdict: true as const } : {}), ...(unsentOnly ? { unsentOnly: true as const } : {}) } };
}

const beforePaidInterrupt = (outcome: GoalCampaignRunObservation): boolean => outcome?.status === "interrupted"
	&& outcome.orchestrationOnly === true && outcome.unsentOnly !== true && outcome.paidUnbilled !== true && !count(outcome.knownPaidMicros, 1);
const interruptedRestartCap = (rule: GoalCampaignInfraRestartRule) => Math.min(rule.perCampaign, GOAL_CAMPAIGN_INFRA_RESTARTS_PER_CAMPAIGN);

async function interruptedReleaseCheck(store: GoalCampaignStore, port: Pick<GoalCampaignRunPort, "observe">, ledger: GoalCampaignLedger,
	entries: readonly GoalCampaignJournalEntry[], stop: GoalCampaignJournalEntry, released: GoalCampaignJournalEntry | undefined): ReturnType<typeof tableStopReleaseCheck> {
	const no = (reason: string) => ({ ok: false as const, reason });
	const b = store.consent.binding, rule = b.infraRestart!;
	const owner = stop.campaignId === store.campaignId, anchor = stop.stopSeq ?? stop.seq;
	const stopSeq = released?.stopSeq ?? stop.seq;
	if (b.interruptedReleaseStopSeq === stopSeq) return no("this worker already adopted the interrupted release");
	// Older partitions have an explicit stop without a run reference. Derive its one terminal run from the preceding journal.
	const candidates = new Map<number, GoalCampaignJournalEntry>();
	for (const e of entries.slice(0, anchor + 1)) {
		if (e.campaignId !== stop.campaignId || !count(e.index, 1)) continue;
		if (e.type === "run" || e.type === "claim" || e.type === "release" || e.type === "table-stop-release") candidates.set(e.index, e);
	}
	const interrupted = [...candidates.values()].filter(e => e.type === "run" && e.status === "interrupted");
	const run = interrupted[0], index = run?.index, id = run?.goalRunId;
	if (interrupted.length !== 1 || !count(index, 1) || typeof id !== "string" || !SAFE_TASK_ID.test(id) || run?.settledCostMicros !== undefined
		|| (entries[anchor]?.type === "run" && run?.seq !== anchor)) return no("the table stop has no unambiguous interrupted Goal run without a settled cost");
	if ((await store.readControl()).cancel) return no("this campaign was cancelled");
	if (!owner && !released) return no("only the stopping worker can prove and release this interruption");
	if (!owner && (pendingPublications(entries).some(e => e.campaignId === stop.campaignId)
		|| !entries.some(e => e.seq > released!.seq && e.type === "retire" && e.campaignId === stop.campaignId && e.publicationSha256)))
		return no("the stopping worker has not committed its continuation; retry there first");
	if (!released && entries.slice(anchor + 1).some(e => e.type === "claim")) return no("a run was started after the table stop");
	const priorRestarts = restartHistory(entries, index, run.seq).length;
	if (priorRestarts >= rule.perShard) return no("the shard restart cap is used up");
	const view = goalCampaignTableViewOf(true, entries, 0);
	if (!released && view.restarts >= interruptedRestartCap(rule)) return no("the table restart cap is used up");
	if (ledger.runs.some(e => ["starting", "running", "infrastructure", "unknown"].includes(e.status) ||
		(e.status === "interrupted" && (!owner || e.index !== index)) || (owner && e.status === "paused")))
		return no("this campaign has another run that is open, interrupted or UNKNOWN");
	if (owner) {
		const own = ledger.runs[index - 1];
		if (ledger.state !== "stopped" || !goalCampaignOwns(b.partition, index) || !own || own.status !== "interrupted" || own.goalRunId !== id
			|| own.settledCostMicros !== undefined || attemptOf(own) !== priorRestarts || (run.attempt !== undefined && run.attempt !== priorRestarts)
			|| !await runRecordIn(store, index, priorRestarts)) return no("the stopping worker's ledger or run consent does not match the interrupted attempt");
		if (!b.partition && !released && ledger.runs.reduce((n, e) => n + (e.restarts?.length ?? 0), 0) !== view.restarts)
			return no("the ledger and journal restart counts differ; repair the journal first");
		const observed = await observeRun(port, id);
		if (observed?.status === "interrupted" && observed.interruptedProofRetry)
			return no("workflow inventory is not yet readable for an interrupted restart; try again");
		if (!beforePaidInterrupt(observed))
			return no(`run ${index} (${id}) does not prove it was interrupted before the paid lane started (a paid frame may have been sent)`);
	} else if (goalCampaignOwns(b.partition, index)) return no("the stopped shard does not belong to the stopping partition");
	const amendment = released && entries[released.amendmentSeq ?? -1];
	if (released && (!interruptedRelease(entries, released) || released.index !== index || released.goalRunId !== id
		|| released.settledCostMicros !== rule.chargeMicros || released.notBefore !== released.at + (rule.backoffMs?.[priorRestarts] ?? Number.NaN)
		|| !amendment || amendment.type !== "rules-amendment" || amendment.releaseForStopSeq !== stopSeq || amendment.campaignId !== stop.campaignId
		|| released.amendmentSha256 !== sha(canonical(amendment)) || canonical(amendment.fromRule) !== canonical(rule) || canonical(amendment.toRule) !== canonical(rule)))
		return no("the recorded interrupted release differs from the sealed v4 rule or the terminal run");
	return { ok: true, plan: { stopSeq, stopCampaignId: stop.campaignId, index, goalRunId: id, priorRestarts,
		interruptedBeforePaid: { tableRestart: 1 + (released ? goalCampaignTableViewOf(true, entries.slice(0, released.seq), 0).restarts : view.restarts) },
		alreadyReleased: released !== undefined,
		...(released?.amendmentSeq !== undefined ? { amendmentSeq: released.amendmentSeq } : {}),
		...(ledger.stopReason === "tampered" ? { clearedTamperVerdict: true as const } : {}) } };
}

function preStartMarker(store: GoalCampaignStore, campaignId: string, proof: GoalCampaignPreStartRelease): Record<string, unknown> {
	return { ...proof, schema: "goal-campaign-prestart-void-v1", campaignId, tableSha256: store.consent.binding.tableSha256 };
}

async function checkPreStartVoid(store: GoalCampaignStore, entries: readonly GoalCampaignJournalEntry[], campaignId: string,
	proof: GoalCampaignPreStartRelease): Promise<boolean> {
	try {
		sealedPreStartRelease(proof, store.shards.length);
		return entries.some(e => e.type === "prestart-void" && e.campaignId === campaignId && canonical(e.preStart ?? null) === canonical(proof)) &&
			(proof.orphanRunId === null || await hasPrestartVoid(cwdOf(store), proof.orphanRunId, preStartMarker(store, campaignId, proof)));
	} catch { return false; }
}

async function verifyPreStartRestart(store: GoalCampaignStore, entries: readonly GoalCampaignJournalEntry[], lineage: ReadonlySet<string>,
	index: number, attempt: number, restart: GoalCampaignInfraRestart): Promise<boolean> {
	const release = entries.find(e => e.type === "table-stop-release" && e.stopSeq === restart.preStartStopSeq && e.preStart);
	return !!release?.preStart && lineage.has(release.campaignId) && release.index === index && release.preStart.index === index && release.preStart.attempt === attempt &&
		restart.goalRunId === (release.preStart.orphanRunId ?? undefined) && release.goalRunId === restart.goalRunId && restart.chargedMicros === 0 &&
		release.settledCostMicros === 0 && restart.endedAt === release.at && restart.notBefore !== undefined && restart.notBefore === release.notBefore &&
		await checkPreStartVoid(store, entries, release.campaignId, release.preStart);
}

async function preStartReleaseCheck(store: GoalCampaignStore, ledger: GoalCampaignLedger, entries: readonly GoalCampaignJournalEntry[],
	run: GoalCampaignJournalEntry, stop: GoalCampaignJournalEntry, stopSeq: number, released: GoalCampaignJournalEntry | undefined): ReturnType<typeof tableStopReleaseCheck> {
	const no = (reason: string) => ({ ok: false as const, reason });
	const index = run.index!, b = store.consent.binding, rule = b.infraRestart;
	const owner = store.campaignId === stop.campaignId;
	if (!rule || !v4(rule)) return no("a pre-start restart needs the already sealed infra-restart v4 rule");
	if (ledger.runs.some(e => ["starting", "running", "paused", "infrastructure", "interrupted"].includes(e.status) ||
		(e.status === "unknown" && (!owner || e.index !== index)))) return no("this worker has another open or UNKNOWN run");
	if ((!owner && !released) || (released && !released.preStart)) return no("only the stopping worker can prove and release this pre-start stop");
	const knownVoid = entries.find(e => e.type === "prestart-void" && e.campaignId === stop.campaignId && e.preStart?.stopSeq === stopSeq);
	let proof: GoalCampaignPreStartRelease;
	try {
		if (!owner) {
			proof = released!.preStart!;
			if (pendingPublications(entries).some(e => e.campaignId === stop.campaignId))
				return no("the stopping worker has not committed its continuation; retry there first");
		} else {
			const own = ledger.runs[index - 1], shard = store.shards[index - 1];
			if (!shard || !own || own.status !== "unknown" || own.goalRunId !== undefined || own.settledCostMicros !== undefined ||
				!goalCampaignOwns(b.partition, index) || (await store.readControl()).cancel)
				return no("the stopping worker's own ledger does not show an uncancelled pre-start UNKNOWN");
			const attempt = attemptOf(own);
			const history = restartHistory(entries, index, run.seq);
			if (history.length !== attempt || (run.attempt !== undefined && run.attempt !== attempt)) return no("the attempt number differs from the table restart history");
			const claim = await readPrestartMetadata(claimPath(store, index, attempt));
			const journalClaim = entries.slice(0, run.seq).reverse().find(e => e.type === "claim" && e.campaignId === store.campaignId && e.index === index);
			if (!claim || !journalClaim || claim.schema !== "goal-campaign-shard-claim-v1" || claim.tableSha256 !== b.tableSha256 ||
				claim.campaignId !== store.campaignId || claim.index !== index || (claim.attempt ?? 0) !== attempt || !count(claim.claimedAt) ||
				(journalClaim.attempt !== undefined && journalClaim.attempt !== attempt) || journalClaim.admissionId !== claim.admissionId ||
				entries.slice(journalClaim.seq + 1, run.seq).some(e => e.index === index && (e.type === "run" || e.type === "release" || e.type === "claim")))
				return no("the failed start has no unambiguous table claim for this attempt");
			const plan = await readGoalCampaignPlan(store.consent.planPath);
			const definitionPath = await insideReal(dirname(plan.planPath), shard.definitionPath);
			const bytes = await readFile(definitionPath);
			if (plan.tableSha256 !== b.tableSha256 || plan.shardListSha256 !== b.shardListSha256 || sha(bytes) !== shard.definitionSha256)
				return no("the campaign's sealed plan or shard definition changed");
			const definition = parseGoalWorkflowSpec(JSON.parse(bytes.toString("utf8")));
			const definitionFingerprint = workflowDefinitionFingerprint(definition);
			const submittedTask = goalCampaignShardRequest(plan.tableId, shard);
			const requestSha256 = sha(goalInvocationRequest(definition, submittedTask));
			const consent = await readPrestartMetadata(join(store.dir, "runs", runConsentName(index, attempt)));
			if (consent && (consent.schema !== "goal-campaign-run-consent-v1" || consent.provenance !== "campaign-consent" ||
				consent.campaignId !== store.campaignId || consent.campaignBindingSha256 !== store.consent.bindingSha256 ||
				consent.consentRecordSha256 !== sha(canonical(store.consent)) || consent.index !== index || (consent.attempt ?? 0) !== attempt ||
				consent.approvalId !== shard.approvalId || consent.definitionSha256 !== shard.definitionSha256 ||
				consent.definitionFingerprint !== definitionFingerprint || consent.requestSha256 !== requestSha256 ||
				!count(consent.confirmedAt) || consent.confirmedAt < claim.claimedAt || consent.confirmedAt > run.at ||
				typeof consent.previewSha256 !== "string" || !HEX.test(consent.previewSha256) || typeof consent.mac !== "string" || !HEX.test(consent.mac)))
				return no("the campaign run-consent record does not match the sealed claim and invocation");
			const earlierRuns = new Set(history.flatMap(e => e.goalRunId ? [e.goalRunId] : []));
			const since = typeof consent?.confirmedAt === "number" ? consent.confirmedAt : claim.claimedAt;
			const orphan = await findPrestartWorkflow(cwdOf(store), { definitionPath, definitionFingerprint, submittedTask, requestSha256, since, earlierRuns });
			// r4 KS-ZERO-INVENTORY: after a recorded run consent, the absence of a matching workflow (pruned, never published or moved)
			// does not prove that nothing was sent; only the single pristine orphan (or no consent at all) proves a pre-start failure.
			if (!orphan && consent) return no("a campaign run-consent record exists but no matching workflow run was found; that the attempt sent nothing cannot be proven");
			if (orphan) {
				if (!consent) return no("a matching workflow run exists without its campaign run-consent record");
				if (!SAFE_TASK_ID.test(orphan)) return no("the matching workflow run ID is unsafe");
				await provePrestartWorkflow(cwdOf(store), orphan);
			}
			proof = { schema: "goal-campaign-prestart-release-v1", stopSeq, index, attempt, consentSha256: consent ? sha(canonical(consent)) : null,
				orphanRunId: orphan ?? null };
		}
		if (proof.index !== index || proof.stopSeq !== stopSeq || proof.attempt !== restartHistory(entries, index, run.seq).length || (knownVoid && canonical(knownVoid.preStart) !== canonical(proof)) ||
			(released && (canonical(released.preStart) !== canonical(proof) || released.index !== index || released.campaignId !== stop.campaignId ||
				released.goalRunId !== (proof.orphanRunId ?? undefined) || released.settledCostMicros !== 0 ||
				released.notBefore !== released.at + (rule.backoffMs?.[proof.attempt] ?? 0))) ||
			((knownVoid || released) && !await checkPreStartVoid(store, entries, stop.campaignId, proof)))
			return no("the recorded pre-start void or release differs from the proof");
	} catch (error) {
		return no(`cannot prove a pre-start failure from the complete workflow inventory and its task/supervisor records${error instanceof PrestartProofError ? `: ${error.message}` : ""}`);
	}
	if (proof.attempt >= rule.perShard) return no("the shard restart cap is used up");
	const view = goalCampaignTableViewOf(true, entries, 0);
	if (!released && view.restarts >= rule.perCampaign) return no("the table restart cap is used up");
	// r4 KS-RESTART-ACCOUNTING: a one-worker ledger can be ahead of the journal (ledger written first); the first release needs both
	// counts equal and below the table cap, so a restart the journal lost is never re-spent.
	if (!released && b.partition === undefined) {
		const ledgerRestarts = ledger.runs.reduce((n, e) => n + (Array.isArray(e.restarts) ? e.restarts.length : 0), 0);
		if (ledgerRestarts !== view.restarts) return no(`the ledger records ${ledgerRestarts} restart(s) but the table journal ${view.restarts}; repair the journal first`);
		if (ledgerRestarts >= rule.perCampaign) return no("the table restart cap is used up");
	}
	return { ok: true, plan: { stopSeq, stopCampaignId: stop.campaignId, index, goalRunId: proof.orphanRunId ?? "", priorRestarts: proof.attempt,
		alreadyReleased: released !== undefined, preStart: proof, ...(ledger.stopReason === "tampered" ? { clearedTamperVerdict: true as const } : {}) } };
}

async function continuePreStart(cwd: string, plan: GoalCampaignPlan, terms: GoalCampaignTerms, now: number, previous: GoalCampaignStore,
	release: GoalCampaignTableStopReleasePlan, proof: GoalCampaignPreStartRelease): Promise<GoalCampaignStore> {
	const b = previous.consent.binding, rule = b.infraRestart!;
	const { binding, bindingSha256 } = goalCampaignBinding(plan, terms);
	if (resolve(cwd) !== resolve(cwdOf(previous)) || binding.tableSha256 !== b.tableSha256 || binding.shardListSha256 !== b.shardListSha256 ||
		canonical(binding.partition ?? null) !== canonical(b.partition ?? null) || canonical(binding.infraRestart) !== canonical(rule) ||
		canonical(binding.unknownTrials ?? null) !== canonical(b.unknownTrials ?? null) || canonical(binding.unknownBound ?? null) !== canonical(b.unknownBound ?? null) ||
		binding.stopLineMicros !== b.stopLineMicros || terms.reclassified !== undefined || terms.interruptedReleaseStopSeq !== undefined ||
		terms.restartReleaseStopSeq !== undefined || canonical(terms.preStartRelease ?? null) !== canonical(proof))
		return refuse("pre-start continuation must consent to this void and keep the sealed rules, table, worker and stop line");
	const id = `campaign-${plan.tableId}-${bindingSha256.slice(0, 12)}`;
	await assertNewContinuationId(cwd, id, previous);
	let journal = await readJournal(journalDirOf(previous), b.tableSha256);
	if (!journal.ok) return refuse("campaign journal is damaged");
	const isVoid = (e: GoalCampaignJournalEntry) => e.type === "prestart-void" && e.preStart?.stopSeq === proof.stopSeq;
	const isRelease = (e: GoalCampaignJournalEntry) => e.type === "table-stop-release" && e.stopSeq === proof.stopSeq;
	if (!release.alreadyReleased) {
		if (previous.campaignId !== release.stopCampaignId) return refuse("only the stopping worker can void the failed attempt");
		if (proof.orphanRunId)
			await voidPrestartWorkflow(cwd, proof.orphanRunId, preStartMarker(previous, previous.campaignId, proof));
		await appendJournal(previous, { type: "prestart-void", campaignId: previous.campaignId, preStart: proof }, now, entries => entries.some(isVoid));
		journal = await readJournal(journalDirOf(previous), b.tableSha256);
		const voidEntry = journal.entries.find(isVoid);
		if (!journal.ok || !voidEntry || !await checkPreStartVoid(previous, journal.entries, previous.campaignId, proof))
			return refuse("the pre-start void was not recorded");
		await syncFileAndDirectory(journalEntryPath(journalDirOf(previous), voidEntry.seq));
		if (b.partition && !await reserveTableSlot(previous, "restart", rule.perCampaign, `prestart:${proof.stopSeq}`))
			return refuse("the table's restart cap is used up");
		await appendJournal(previous, { type: "table-stop-release", campaignId: previous.campaignId, index: proof.index,
			...(proof.orphanRunId ? { goalRunId: proof.orphanRunId } : {}), preStart: proof, settledCostMicros: 0,
			notBefore: now + (rule.backoffMs?.[proof.attempt] ?? 0), stopSeq: proof.stopSeq }, now, entries => entries.some(isRelease));
	}
	const recorded = await readJournal(journalDirOf(previous), b.tableSha256);
	const entry = recorded.entries.find(isRelease);
	if (!recorded.ok || !entry || canonical(entry.preStart ?? null) !== canonical(proof) || entry.settledCostMicros !== 0 ||
		entry.notBefore !== entry.at + (rule.backoffMs?.[proof.attempt] ?? 0) ||
		!await checkPreStartVoid(previous, recorded.entries, release.stopCampaignId, proof))
		return refuse("the recorded pre-start release differs from the consent");
	return await createLocked(cwd, plan, terms, now, previous, { goalRunId: proof.orphanRunId ?? undefined, preStart: proof, index: proof.index,
		at: entry.at, chargedMicros: 0, notBefore: entry.notBefore, clearedTamperVerdict: release.clearedTamperVerdict },
		undefined, undefined, { kind: "KS", cause: entry });
}

/** KB: the continuation consent header (shown above the full consent of the amended rules). */
export function formatGoalCampaignContinuation(store: GoalCampaignStore, ledger: GoalCampaignLedger, view: GoalCampaignTableView,
	release: GoalCampaignTableStopReleasePlan, toRule: GoalCampaignInfraRestartRule, width = 100): string {
	if (release.unknownTrial) return formatUnknownTrialContinuation(store, ledger, view, release, release.unknownTrial, width);
	if (release.preStart) {
		const proof = release.preStart;
		const tableRestarts = view.restarts + (release.alreadyReleased ? 0 : 1);
		return ["Continue this table after its stop?",
			`  Shard ${proof.index}, attempt ${proof.attempt}: failed before task start (journal stop ${proof.stopSeq}). Cost $0; no unknown-trial cell used.`,
			proof.orphanRunId ? `  Orphan workflow run ${proof.orphanRunId} is permanently voided before retry and cannot run or resume.`
				: "  The workflow inventory shows no run created for the failed start; that attempt is permanently voided.",
			`  Under the unchanged sealed v4 rule: shard ${proof.index} restart ${proof.attempt + 1}/${toRule.perShard}; table restart ${tableRestarts}/${toRule.perCampaign}.`,
			`  This shard's next attempt waits for the sealed backoff (${(toRule.backoffMs?.[proof.attempt] ?? 0) / 1000} s).`,
			"  Choosing Run continues the campaign immediately; another shard may start first.", ""]
			.flatMap(line => indentWrap(line, width)).join("\n");
	}
	if (release.interruptedBeforePaid) {
		const tableRestarts = release.interruptedBeforePaid.tableRestart;
		return ["Continue this table after its stop?",
			`  Shard ${release.index} (${release.goalRunId}) was interrupted before the paid lane started (journal stop ${release.stopSeq}); no paid data.`,
			`  Goal-work worst charge: ${formatCostCap(toRule.chargeMicros)} toward the stop line; no unknown-trial cell (K) used.`,
			`  Unchanged sealed v4 rule: shard restart ${release.priorRestarts + 1}/${toRule.perShard}; table restart ${tableRestarts}/${interruptedRestartCap(toRule)}.`,
			`  Only the stopping worker retries this shard in a fresh Goal run, after the sealed ${Math.round((toRule.backoffMs?.[release.priorRestarts] ?? 0) / 1000)} s backoff.`,
			"  Choosing Run continues the campaign immediately; another shard may start immediately, without this backoff.", ""]
			.flatMap(line => indentWrap(line, width)).join("\n");
	}
	const b = store.consent.binding, from = b.infraRestart;
	const own = ledger.runs.filter((run) => goalCampaignOwns(ledger.partition, run.index));
	const ownDone = own.filter((run) => TERMINAL.has(run.status) && run.status !== "refused-drift" && run.status !== "unknown").length;
	const wait = toRule.backoffMs?.[release.priorRestarts];
	// The released run is not a finished trial: it becomes an infra-failed restart (the journal view counts it as UNKNOWN until then).
	const done = view.done - (release.alreadyReleased ? 0 : 1);
	const ruleName = (rule: GoalCampaignInfraRestartRule | undefined) => rule ? rule.schema.replace("goal-campaign-", "") : "no restart rule";
	const lines = [
		"Continue this table after its stop?",
		`  Table ${b.tableSha256.slice(0, 12)}: ${done}/${b.runs} runs done table-wide; this worker (${store.campaignId}) ${ownDone}/${own.length} done.`,
		`  Cost so far: ${formatCostCap(view.settledCostMicros)} settled table-wide (campaign journal), stop line ${formatCostCap(b.stopLineMicros)}.`,
		`  Stopped by ${release.stopCampaignId} (journal entry ${release.stopSeq}): run ${release.index} (${release.goalRunId}) ` + (release.unsentOnly
			? "failed because its paid request was rejected inside Pi before it left the process (every Goal request receipt of the run records " +
				"0 observed sends; nothing was sent, so nothing can be billed twice)."
			: "failed while Goal was setting up, before any paid request was sent (its own records; no paid frame)."),
		...(v4(toRule) ? [`  Unsent re-issue (v4): a paid request rejected before it leaves the process (0 observed sends) is not UNKNOWN; it stays ` +
			`counted against the request ceiling and the same request is sent again after ${(toRule.unsentPreSendRetry?.backoffMs ?? []).map((ms) => `${Math.round(ms / 1000)} s`).join(" / ")}; ` +
			"after the 4th it is UNKNOWN as before. A request with any observed send keeps the UNKNOWN rule (never re-sent)."] : []),
		`  Rule amendment: ${ruleName(from)} (sha ${goalCampaignRuleSha256(from).slice(0, 12)}) -> ${ruleName(toRule)} (sha ${goalCampaignRuleSha256(toRule).slice(0, 12)}): ` +
			`at most ${toRule.perShard} restarts per trial (was ${from?.perShard ?? 0}), ${toRule.perCampaign} per table (unchanged), and a wait of ` +
			`${(toRule.backoffMs ?? []).map((ms) => `${Math.round(ms / 1000)} s`).join(" / ")} before the 1st / 2nd / 3rd restart. It is recorded in the table ` +
			`journal (hash-chained) with the old and new rule digests, the reason and the time${release.alreadyReleased ? " (already recorded by another worker)" : ""}.`,
		...(release.clearedTamperVerdict ? [`  This campaign's records were marked "tampered" by an earlier Pi check that could not price its paid runs ` +
			"(no host model prices yet); they now re-verify in full against every run's own records and the table journal, so that mark is set aside."] : []),
		`  All ${done} trials already recorded keep their data; the results report which runs ran under which rule.`,
		`  Run ${release.index}${goalCampaignOwns(ledger.partition, release.index) ? "" : ` (${release.stopCampaignId}'s trial; it starts in that worker's continuation)`} starts again under the new rule (restart ${release.priorRestarts + 1} of ${toRule.perShard}, counted toward the ` +
			`table's ${toRule.perCampaign}; ${view.restarts + (release.alreadyReleased ? 0 : 1)} used)${count(wait) ? `, not before ${Math.round(wait / 1000)} s after you choose Run` : ""}.`,
		`  Remaining: ${own.filter((run) => !TERMINAL.has(run.status) || run.goalRunId === release.goalRunId).length} runs of this worker, ` +
			`${b.runs - done} table-wide.`,
		"",
	];
	return lines.flatMap((line) => indentWrap(line, width)).join("\n");
}

function formatUnknownTrialContinuation(store: GoalCampaignStore, ledger: GoalCampaignLedger, view: GoalCampaignTableView,
	release: GoalCampaignTableStopReleasePlan, trial: NonNullable<GoalCampaignTableStopReleasePlan["unknownTrial"]>, width: number): string {
	const b = store.consent.binding;
	const own = ledger.runs.filter((run) => goalCampaignOwns(ledger.partition, run.index));
	const ownDone = own.filter((run) => TERMINAL.has(run.status) && run.status !== "refused-drift" && run.status !== "unknown").length
		+ (goalCampaignOwns(ledger.partition, release.index) && !release.alreadyReleased ? 1 : 0);
	// The view counts the stopping run as done (its UNKNOWN journal entry); it stays done as the unknown-trial cell.
	const settled = view.settledCostMicros + (release.alreadyReleased ? 0 : trial.settledCostMicros);
	const lines = [
		"Continue this table after its stop?",
		`  Table ${b.tableSha256.slice(0, 12)}: ${view.done}/${b.runs} runs done table-wide; this worker (${store.campaignId}) ${ownDone}/${own.length} done.`,
		`  Stopped by ${release.stopCampaignId} (journal entry ${release.stopSeq}): run ${release.index} (${release.goalRunId}) ended UNKNOWN after it ` +
			"started, and its cost was left unbounded by a defect in Pi (fixed): such a run must be counted at a bounded cost and, under " +
			"the sealed unknown-trial rule, recorded as an empty cell.",
		`  Unknown-trial ${trial.cellNumber}/${trial.max}: run ${release.index} is recorded as an empty cell (unknown-trial) under the SAME sealed rule ` +
			`(up to ${trial.max}; the ${ordinal(trial.max + 1)} stops the table). Nothing is restarted and no rule changes.`,
		`  Its bounded cost ${formatCostCap(trial.settledCostMicros)} = its known Goal work + a conservative upper bound of its paid work whose ` +
			"outcome is not known, from what its own records show: either the consented worst case of one run (cost estimate), or its " +
			"known paid requests + the worst case of every request its request ledger actually opened whose outcome is not known (if that ledger is " +
			`unreadable, every request of its ${b.perRunCeiling}-request ceiling not settled as known), each at the highest catalogue price ` +
			"of one request. It is not what was billed. It counts toward the stop line.",
		`  Cost so far with it: ${formatCostCap(settled)} settled table-wide (campaign journal), stop line ${formatCostCap(b.stopLineMicros)}.`,
		`  The journal records this (hash-chained): a rules-amendment entry with the unchanged rule digest and the code-fix reason, then the ` +
			`release${release.alreadyReleased ? " (already recorded by another worker)" : ""}.`,
		...(release.clearedTamperVerdict ? ["  This campaign's \"tampered\" mark (an earlier Pi check) is set aside after full re-verification."] : []),
		`  Remaining: ${own.filter((run) => !TERMINAL.has(run.status) && run.goalRunId !== release.goalRunId).length} runs of this worker, ` +
			`${b.runs - view.done} table-wide.`,
		"",
	];
	return lines.flatMap((line) => indentWrap(line, width)).join("\n");
}

/** KB (parent decision B): after Run on the continuation consent: the journal gets the rules-amendment and the
 * table-stop-release (once per table; hash-chained), then this worker's campaign is continued under the new consent
 * (old ledger carried; the released run becomes an infra-failed restart of its trial under the new rule). */
export async function continueGoalCampaignAfterTableStop(cwd: string, plan: GoalCampaignPlan, terms: GoalCampaignTerms, now: number,
	previous: GoalCampaignStore, port: Pick<GoalCampaignRunPort, "observe">, note: string): Promise<GoalCampaignStore> {
	// a9r (engine review F6): every table-stop release of ONE table in this process runs one at a time (stores opened separately have
	// separate step locks); the release check below is repeated inside, so a second caller sees the first one's release.
	return await withTableReleaseLock(previous.consent.binding.tableSha256, () => withStepLock(previous, async () => {
		const retry = await retryContinuation(previous, plan, terms, "release");
		if (retry) return retry;
		const check = await tableStopReleaseCheck(previous, port);
		if (!check.ok) return refuse(`table stop cannot be released: ${check.reason}`);
		const { preStart, unknownTrial } = check.plan;
		if (preStart) return await withContinuationCommit(previous, () => continuePreStart(cwd, plan, terms, now, previous, check.plan, preStart));
		if (unknownTrial) return await withContinuationCommit(previous, () => continueAsUnknownTrial(cwd, plan, terms, now, previous, check.plan, unknownTrial, note));
		if (terms.reclassified !== undefined) return refuse("this table stop is not released as an unknown-trial cell");
		const toRule = terms.infraRestart;
		if (!v3plus(toRule)) return refuse("a table-stop release continues under infra-restart v3 or v4 only");
		if (check.plan.unsentOnly && !v4(toRule)) return refuse("a stop by provably unsent paid requests is released only into infra-restart v4");
		const { binding, bindingSha256 } = goalCampaignBinding(plan, terms);
		if (binding.tableSha256 !== previous.consent.binding.tableSha256 || binding.shardListSha256 !== previous.consent.binding.shardListSha256
			|| canonical(binding.partition ?? null) !== canonical(previous.consent.binding.partition ?? null))
			return refuse("the restart release must continue the same table and worker partition");
		const interrupted = check.plan.interruptedBeforePaid;
		const b = previous.consent.binding;
		if (!interrupted && (binding.interruptedReleaseStopSeq !== undefined || binding.preStartRelease !== undefined
			|| ((canonical(binding.infraRestart) === canonical(b.infraRestart ?? null) || binding.restartReleaseStopSeq !== undefined)
				&& binding.restartReleaseStopSeq !== check.plan.stopSeq)))
			return refuse("a same-rule restart continuation must bind this table stop, not reuse the same campaign ID or a prior release");
		if (interrupted && (resolve(cwd) !== resolve(cwdOf(previous)) || binding.interruptedReleaseStopSeq !== check.plan.stopSeq
			|| canonical(binding.infraRestart) !== canonical(b.infraRestart) || canonical(binding.unknownTrials ?? null) !== canonical(b.unknownTrials ?? null)
			|| canonical(binding.unknownBound ?? null) !== canonical(b.unknownBound ?? null) || binding.stopLineMicros !== b.stopLineMicros
			|| binding.costSha256 !== b.costSha256 || binding.preStartRelease !== undefined || binding.restartReleaseStopSeq !== undefined))
			return refuse("an interrupted release must bind this stop and keep the sealed v4 rules, estimate and stop line");
		const publish = (assertRecoveryOwner?: () => Promise<void>) => withContinuationCommit(previous, async () => {
			await assertRecoveryOwner?.();
			const release = check.plan, { index, priorRestarts } = release;
			const successor = `campaign-${plan.tableId}-${bindingSha256.slice(0, 12)}`;
			await assertNewContinuationId(cwd, successor, previous);
			const rule = binding.infraRestart!, cap = interrupted ? interruptedRestartCap(rule) : rule.perCampaign;
			if (priorRestarts >= rule.perShard) return refuse(`run ${index} already had ${priorRestarts} restarts; the new rule allows ${rule.perShard}`);
			const view = goalCampaignTableViewOf(true, (await readJournal(journalDirOf(previous), binding.tableSha256)).entries, 0);
			if (view.restarts >= cap && !release.alreadyReleased) return refuse("the table's restart cap is used up");
			const ordinalAt = (entries: readonly GoalCampaignJournalEntry[], before: number) => restartHistory(entries, index, before).length;
			if (!release.alreadyReleased) {
				if (interrupted) {
					if (!assertRecoveryOwner) return refuse("interrupted restart recovery lease unavailable");
					await commitGoalRecoveryWinner(cwd, release.goalRunId, { kind: "campaign", campaignId: release.stopCampaignId,
						stopSeq: release.stopSeq }, campaignCommitFence(assertRecoveryOwner)!);
				}
				if (binding.partition && !await reserveTableSlot(previous, "restart", cap, release.goalRunId, assertRecoveryOwner))
					return refuse("the table's restart cap is used up");
				const amendment = await recordReleaseAmendment(previous, release.stopSeq, b.infraRestart ?? null, rule, note, now, assertRecoveryOwner);
				await appendJournal(previous, { type: "table-stop-release", campaignId: release.stopCampaignId, index,
					goalRunId: release.goalRunId, settledCostMicros: rule.chargeMicros, notBefore: now + (rule.backoffMs?.[priorRestarts] ?? 0),
					stopSeq: release.stopSeq, amendmentSeq: amendment.seq, amendmentSha256: sha(canonical(amendment)) }, now,
					(entries) => {
						if (entries.some(e => e.type === "table-stop-release" && e.stopSeq === release.stopSeq)) return true;
						const active = tableStops(entries, !!binding.partition, !!interrupted).active;
						if (pendingSettlements(entries).length || pendingPublications(entries).length || active.length !== 1
							|| !active.some(s => s.seq === release.stopSeq || s.stopSeq === release.stopSeq)
							|| ordinalAt(entries, entries.length) !== priorRestarts || goalCampaignTableViewOf(true, entries, 0).restarts >= cap)
							return refuse("the table stop, restart quota or settlement/publication fence changed; retry the release");
						return false;
					}, assertRecoveryOwner);
			}
			const recorded = await readJournal(journalDirOf(previous), binding.tableSha256);
			const entry = recorded.entries.find((e) => e.type === "table-stop-release" && e.stopSeq === release.stopSeq);
			const amendment = entry && recorded.entries[entry.amendmentSeq!];
			if (!recorded.ok || !entry || reclassifies(entry) || (interrupted && !interruptedRelease(recorded.entries, entry))
				|| entry.goalRunId !== release.goalRunId || entry.settledCostMicros !== rule.chargeMicros
				|| !amendment || entry.amendmentSha256 !== sha(canonical(amendment)) || canonical(amendment.toRule) !== canonical(rule)
				|| ordinalAt(recorded.entries, entry.seq) !== priorRestarts || entry.notBefore !== entry.at + (rule.backoffMs?.[priorRestarts] ?? 0))
				return refuse("the recorded table-stop release differs from the consent");
			return await createLocked(cwd, plan, terms, now, previous, { goalRunId: release.goalRunId, index, at: entry.at,
				chargedMicros: rule.chargeMicros, notBefore: entry.notBefore, ...(interrupted ? { interruptedBeforePaid: true as const } : {}),
				...(release.clearedTamperVerdict ? { clearedTamperVerdict: true as const } : {}) }, undefined, undefined, { kind: "KB", cause: entry });
		});
		if (!interrupted || check.plan.alreadyReleased) return await publish();
		// Ordinary recovery holds this same lease through its launch. Recheck the
		// original inside the lease: an ordinary successor might have won since the preview.
		const lease = await acquireRunFileLease(cwd, check.plan.goalRunId, "goal-recovery", 0);
		if (!lease) return refuse("ordinary Goal recovery is in progress; try again after it finishes");
		try {
			if (!beforePaidInterrupt(await observeRun(port, check.plan.goalRunId)))
				return refuse("the interrupted run no longer proves a pre-paid restart; check its recovery inventory and try again");
			return await publish(lease.assertOwner);
		} finally { await lease.release(); }
	}));
}
const tableReleaseLocks = new Map<string, Promise<unknown>>();
async function withTableReleaseLock<T>(tableSha256: string, work: () => Promise<T>): Promise<T> {
	const before = tableReleaseLocks.get(tableSha256) ?? Promise.resolve();
	const mine = before.catch(() => undefined).then(work);
	tableReleaseLocks.set(tableSha256, mine);
	try { return await mine; } finally { if (tableReleaseLocks.get(tableSha256) === mine) tableReleaseLocks.delete(tableSha256); }
}

async function recordReleaseAmendment(store: GoalCampaignStore, stopSeq: number, from: unknown, to: unknown, note: string, now: number,
	beforeLink?: () => Promise<void>) {
	let winner: GoalCampaignJournalEntry | undefined;
	const written = await appendJournal(store, { type: "rules-amendment", campaignId: store.campaignId, releaseForStopSeq: stopSeq,
		fromRuleSha256: goalCampaignRuleSha256(from), toRuleSha256: goalCampaignRuleSha256(to), fromRule: from, toRule: to, note: note.slice(0, 500) }, now,
		(entries) => !!(winner = entries.find((e) => e.type === "rules-amendment" && e.releaseForStopSeq === stopSeq)), beforeLink);
	const entry = written ?? winner;
	if (!entry || canonical(entry.fromRule) !== canonical(from) || canonical(entry.toRule) !== canonical(to))
		return refuse("the recorded release amendment differs from the consent");
	await syncFileAndDirectory(journalEntryPath(journalDirOf(store), entry.seq));
	return entry;
}

/** KP: the unknown-trial release: same sealed rules (infra-restart and unknown-trial unchanged), the continuation consent
 * carries the reclassification; the journal gets a rules-amendment (unchanged rule digest, code-fix reason) and the
 * table-stop-release recording the run as an unknown-trial cell at its bounded cost (once per table). Under the step lock. */
async function continueAsUnknownTrial(cwd: string, plan: GoalCampaignPlan, terms: GoalCampaignTerms, now: number, previous: GoalCampaignStore,
	release: GoalCampaignTableStopReleasePlan, trial: NonNullable<GoalCampaignTableStopReleasePlan["unknownTrial"]>, note: string): Promise<GoalCampaignStore> {
	const b = previous.consent.binding;
	const expected: GoalCampaignReclassification = { schema: "goal-campaign-unknown-trial-reclassification-v1", stopSeq: release.stopSeq,
		index: release.index, goalRunId: release.goalRunId, settledCostMicros: trial.settledCostMicros };
	if (canonical(terms.reclassified ?? null) !== canonical(expected)) return refuse("the continuation consent does not carry this unknown-trial reclassification");
	if (canonical(terms.infraRestart ?? null) !== canonical(b.infraRestart ?? null) || canonical(terms.unknownTrials ?? null) !== canonical(b.unknownTrials ?? null))
		return refuse("an unknown-trial release keeps the sealed rules unchanged");
	const { binding, bindingSha256 } = goalCampaignBinding(plan, terms);
	if (binding.tableSha256 !== b.tableSha256 || binding.shardListSha256 !== b.shardListSha256
		|| canonical(binding.partition ?? null) !== canonical(b.partition ?? null)) return refuse("the release must continue the same table and worker partition");
	await assertNewContinuationId(cwd, `campaign-${plan.tableId}-${bindingSha256.slice(0, 12)}`, previous, !binding.partition);
	if (!release.alreadyReleased) {
		if (previous.campaignId !== release.stopCampaignId) return refuse("only the stopping worker can write the first unknown-trial release");
		const rule = b.unknownTrials!;
		if (binding.partition && !await reserveTableSlot(previous, "unknown-trial", rule.max, release.goalRunId))
			return refuse("the table's unknown-trial allowance is used up");
		const amendment = await recordReleaseAmendment(previous, release.stopSeq, rule, rule, note, now);
		await appendJournal(previous, { type: "table-stop-release", campaignId: release.stopCampaignId, index: release.index,
			goalRunId: release.goalRunId, status: "unknown-trial", settledCostMicros: trial.settledCostMicros,
			stopSeq: release.stopSeq, amendmentSeq: amendment.seq, amendmentSha256: sha(canonical(amendment)) }, now,
			(entries) => entries.some((e) => e.type === "table-stop-release" && e.stopSeq === release.stopSeq));
	}
	const recorded = await readJournal(journalDirOf(previous), binding.tableSha256);
	const entry = recorded.entries.find((e) => e.type === "table-stop-release" && e.stopSeq === release.stopSeq);
	if (!recorded.ok || !entry || !reclassifies(entry) || entry.goalRunId !== release.goalRunId || entry.settledCostMicros !== trial.settledCostMicros)
		return refuse("the recorded table-stop release differs from the consent");
	const releaseAt = entry.at;
	return await createLocked(cwd, plan, terms, now, previous, { goalRunId: release.goalRunId, index: release.index, at: releaseAt,
		chargedMicros: trial.settledCostMicros, notBefore: releaseAt, unknownTrial: true,
		...(release.clearedTamperVerdict ? { clearedTamperVerdict: true as const } : {}) }, undefined, undefined, { kind: "KP", cause: entry });
}

/** LA (a8 runs 238/249 after the 10:55 reboot): whether a Goal run whose record still says running is ORPHANED: this Pi
 * process has no watcher for it, no supervisor holds it (no live lease: lock reclaimable, heartbeat stale or its pid gone) and
 * no task of it that is marked running has a live process. Such a run can never finish by itself. Conservative: any doubt
 * (a local watcher, a live or unreadable lease, a live task pid) is NOT orphaned. */
export async function goalCampaignRunOrphaned(cwd: string, runId: string, run: { readonly status?: unknown; readonly tasks?: unknown },
	hasLocalWatcher: boolean): Promise<boolean> {
	if (run.status !== "running" || hasLocalWatcher) return false;
	if (await isWorkflowRunLeaseLive(cwd, runId)) return false;
	for (const task of Array.isArray(run.tasks) ? run.tasks : []) {
		if (!isRecord(task) || (task.status !== "running" && task.status !== "starting")) continue;
		for (const key of ["pid", "childPid", "processId"]) {
			const pid = task[key];
			if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && processAlive(pid)) return false;
		}
	}
	return true;
}
function processAlive(pid: number): boolean {
	try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/** LA (owner decision 2026-11-25): continuation of a PAUSED worker under the amended unknown-trial allowance (v1 K -> v2 K).
 * Only that rule changes. Every run this worker still has open must be orphaned and bounded (its first step settles it as
 * UNKNOWN at the KQ bound -> an unknown-trial cell); runs going in other workers are shown (orphaned ones counted). */
export interface GoalCampaignUnknownTrialAmendmentPlan {
	readonly fromRule: GoalCampaignUnknownTrialRule; readonly toRule: GoalCampaignUnknownTrialRule;
	/** Unknown-trial cells already recorded table-wide (journal) and their run indexes. */
	readonly recorded: number; readonly recordedIndexes: readonly number[];
	/** Runs still marked running whose Goal run is orphaned (own = this worker's; settled by its continuation). */
	readonly orphans: readonly { readonly index: number; readonly goalRunId: string; readonly campaignId: string; readonly own: boolean;
		readonly settledCostMicros: number | null }[];
	/** Runs going in other workers with a live supervisor (not counted). */
	readonly going: readonly number[];
	readonly alreadyAmended: boolean; readonly amendmentSeq?: number;
	/** LA-S: the shared stop line the recorded amendment raised the table to (absent = unchanged by it). */
	readonly amendedStopLineMicros?: number;
}
export async function goalCampaignUnknownTrialAmendmentCheck(...args: Parameters<typeof unknownTrialAmendmentCheck>): ReturnType<typeof unknownTrialAmendmentCheck> {
	return await withPartitionMutation(args[0], () => unknownTrialAmendmentCheck(...args));
}

async function unknownTrialAmendmentCheck(store: GoalCampaignStore, plan: GoalCampaignPlan,
	port: Pick<GoalCampaignRunPort, "observe">): Promise<{ readonly ok: true; readonly plan: GoalCampaignUnknownTrialAmendmentPlan } | { readonly ok: false; readonly reason: string }> {
	const no = (reason: string) => ({ ok: false as const, reason });
	await assertPartitionForkCommitted(store);
	if (await goalCampaignSuccessor(store) !== null) return no("the campaign was already continued");
	await recoverPartitionTransitions(store, Date.now());
	if (!trustedLedger.has(store)) return no("the campaign's records must be verified first");
	const ledger = await store.readLedger();
	if (ledger.state !== "paused") return no(`campaign is ${ledger.state}; the unknown-trial amendment continues a paused campaign only`);
	const fromRule = store.consent.binding.unknownTrials;
	if (!fromRule || fromRule.schema !== "goal-campaign-unknown-trials-v1") return no("this campaign has no v1 unknown-trial rule to amend");
	const toRule = goalCampaignUnknownTrialRuleV2(plan);
	if (!toRule || toRule.max <= fromRule.max) return no("the amended unknown-trial rule would not raise K");
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	if (!journal.ok) return no("the campaign journal of this table is damaged");
	const view = goalCampaignTableViewOf(true, journal.entries, 0);
	const publication = unfinishedPublication(journal.entries, store);
	if (publication) return no(publicationRecovery(publication));
	if (view.pendingSettlements?.length) return no("the table has an unfinished run settlement");
	if (view.tableStop) return no(`the table is stopped (journal entry ${view.tableStop.seq}, ${view.tableStop.reason})`);
	if (ledger.runs.some((run) => run.status === "unknown" || run.status === "infrastructure" || run.status === "interrupted" || run.status === "starting"))
		return no("this campaign has a run that is UNKNOWN, interrupted or starting");
	const last = new Map<number, GoalCampaignJournalEntry>();
	for (const raw of journal.entries) {
		const entry = asRunEntry(raw);
		if (entry.type === "retire" || entry.type === "settling" || !count(entry.index, 1)) continue;
		if (entry.type === "release" || entry.type === "table-stop-release" || (entry.type === "run" && entry.status === "infra-failed")) { last.delete(entry.index); continue; }
		last.set(entry.index, entry);
	}
	const recordedIndexes = [...last.values()].filter((entry) => entry.type === "run" && entry.status === "unknown-trial").map((entry) => entry.index!).sort((a, b) => a - b);
	const recorded = goalCampaignUnknownTrialCount(journal.entries);
	const lineage = lineageOf(store, await consentChain(store));
	const observeOrphan = async (goalRunId: string) => {
		const observed = await observeRun(port, goalRunId);
		return observed && observed.status === "unknown" && observed.orphaned === true ? observed : null;
	};
	const orphans: GoalCampaignUnknownTrialAmendmentPlan["orphans"][number][] = [];
	for (const run of ledger.runs.filter((entry) => entry.status === "running")) {
		const observed = typeof run.goalRunId === "string" ? await observeOrphan(run.goalRunId) : null;
		if (!observed || !count(observed.settledCostMicros))
			return no(`run ${run.index} is still going or its cost cannot be bounded (it is not an orphaned run)`);
		orphans.push({ index: run.index, goalRunId: run.goalRunId!, campaignId: store.campaignId, own: true, settledCostMicros: observed.settledCostMicros });
	}
	const going: number[] = [];
	for (const [index, entry] of last) {
		if (lineage.has(entry.campaignId) || entry.type !== "run" || entry.status !== "running" || typeof entry.goalRunId !== "string") continue;
		const observed = await observeOrphan(entry.goalRunId);
		if (observed) orphans.push({ index, goalRunId: entry.goalRunId, campaignId: entry.campaignId, own: false,
			settledCostMicros: count(observed.settledCostMicros) ? observed.settledCostMicros : null });
		else going.push(index);
	}
	orphans.sort((a, b) => a.index - b.index);
	if (recorded + orphans.length > toRule.max)
		return no(`${recorded} unknown-trial cells recorded + ${orphans.length} orphaned runs exceed the amended K ${toRule.max}`);
	const amendment = unknownTrialAmendment(journal.entries, fromRule, toRule);
	return { ok: true, plan: { fromRule, toRule, recorded, recordedIndexes, orphans, going: going.sort((a, b) => a - b),
		alreadyAmended: amendment !== undefined, ...(amendment ? { amendmentSeq: amendment.seq } : {}),
		...(amendment && count(amendment.toStopLineMicros, 1) ? { amendedStopLineMicros: amendment.toStopLineMicros } : {}) } };
}

function unknownTrialAmendment(entries: readonly GoalCampaignJournalEntry[], from: GoalCampaignUnknownTrialRule, to: GoalCampaignUnknownTrialRule) {
	const fromSha = goalCampaignRuleSha256(from), toSha = goalCampaignRuleSha256(to);
	return entries.find((entry) => entry.type === "rules-amendment" && entry.fromRuleSha256 === fromSha && entry.toRuleSha256 === toSha);
}

/** LA: the continuation consent header of the unknown-trial amendment (shown above the full consent with K amended). */
export function formatGoalCampaignUnknownTrialAmendment(store: GoalCampaignStore, ledger: GoalCampaignLedger, view: GoalCampaignTableView,
	amendment: GoalCampaignUnknownTrialAmendmentPlan, width = 100, stopLineMicros?: number): string {
	const b = store.consent.binding, { fromRule, toRule } = amendment;
	// LA-S: the same amendment may raise the shared stop line of the table (owner decision); shown old -> new.
	const raised = stopLineMicros !== undefined && stopLineMicros !== b.stopLineMicros;
	const own = ledger.runs.filter((run) => goalCampaignOwns(ledger.partition, run.index));
	const ownDone = own.filter((run) => TERMINAL.has(run.status) && run.status !== "refused-drift" && run.status !== "unknown").length;
	const used = amendment.recorded + amendment.orphans.length;
	const ownOrphans = amendment.orphans.filter((orphan) => orphan.own);
	const lines = [
		"Continue this table under an amended unknown-trial allowance?",
		`  Table ${b.tableSha256.slice(0, 12)}: ${view.done}/${b.runs} runs done table-wide; this worker (${store.campaignId}) ${ownDone}/${own.length} done.`,
		`  Cost so far: ${formatCostCap(view.settledCostMicros)} settled table-wide (campaign journal), stop line ${formatCostCap(b.stopLineMicros)}` +
			(raised ? ` -> ${formatCostCap(stopLineMicros!)} (${GOAL_CAMPAIGN_UNKNOWN_TRIALS_V2_REASON}; shared by every worker of this table): no next run starts ` +
				"anywhere once the settled table-wide cost (plus the bound of every going run) reaches it." : "."),
		`  Rule amendment (${GOAL_CAMPAIGN_UNKNOWN_TRIALS_V2_REASON}): unknown-trial allowance K ${fromRule.max} -> K ${toRule.max} ` +
			`(${fromRule.schema.replace("goal-campaign-", "")} sha ${goalCampaignRuleSha256(fromRule).slice(0, 12)} -> ` +
			`${toRule.schema.replace("goal-campaign-", "")} sha ${goalCampaignRuleSha256(toRule).slice(0, 12)}): up to ${toRule.max} trials may end ` +
			`unknown (empty cells, each counted at its bounded cost); the ${ordinal(toRule.max + 1)} stops the table. ${raised ? "Besides the stop line above, no other rule changes" : "No other rule changes"}. ` +
			`It is recorded in the table journal (hash-chained) with the old and new rule digests${raised ? " and stop lines" : ""}, the reason and the time` +
			`${amendment.alreadyAmended ? ` (already recorded, journal entry ${amendment.amendmentSeq})` : ""}.`,
		`  Unknown-trial used: ${amendment.recorded} recorded${amendment.recordedIndexes.length ? ` (runs ${amendment.recordedIndexes.join(", ")})` : ""}` +
			(amendment.orphans.length ? ` + ${amendment.orphans.length} run(s) that were going when Pi stopped and can never finish (no live Goal ` +
				`supervisor, no running task process): ${amendment.orphans.map((orphan) => `run ${orphan.index} (${orphan.goalRunId}` +
					`${orphan.own ? "" : `, ${orphan.campaignId}`}${orphan.settledCostMicros !== null ? `, bounded ${formatCostCap(orphan.settledCostMicros)}` : ""})`).join(", ")}` : "") +
			` = ${used}/${toRule.max}.`,
		...(ownOrphans.length ? [`  This worker first settles ${ownOrphans.map((orphan) => `run ${orphan.index}`).join(", ")} from its own records as UNKNOWN at ` +
			"its bounded cost (known Goal work + known paid requests + the worst case of every request its request ledger opened whose outcome " +
			"is not known) and records it as an unknown-trial cell; it is never started again."] : []),
		...(amendment.going.length ? [`  Still going in other workers (live supervisor, not counted): runs ${amendment.going.join(", ")}.`] : []),
		`  Remaining: ${own.filter((run) => !TERMINAL.has(run.status) && run.status !== "running").length} runs of this worker, ` +
			`${b.runs - view.done - amendment.orphans.length} table-wide.`,
		"",
	];
	return lines.flatMap((line) => indentWrap(line, width)).join("\n");
}

/** LA: after Run on the amendment consent: under the step lock the check is repeated; the journal gets the rules-amendment
 * (once per table), then this worker continues under the new consent (only the unknown-trial rule differs), carrying its
 * orphaned runs as running so its first step settles them (UNKNOWN, KQ bound -> unknown-trial under the amended K). */
export async function continueGoalCampaignWithUnknownTrialAmendment(cwd: string, plan: GoalCampaignPlan, terms: GoalCampaignTerms, now: number,
	previous: GoalCampaignStore, port: Pick<GoalCampaignRunPort, "observe">, note: string): Promise<GoalCampaignStore> {
	return await withStepLock(previous, async () => {
		const retry = await retryContinuation(previous, plan, terms, "LA");
		if (retry) return retry;
		const check = await unknownTrialAmendmentCheck(previous, plan, port);
		if (!check.ok) return refuse(`unknown-trial amendment refused: ${check.reason}`);
		const b = previous.consent.binding;
		if (canonical(terms.unknownTrials ?? null) !== canonical(check.plan.toRule)) return refuse("the consent does not carry the amended unknown-trial rule");
		if (terms.reclassified !== undefined || canonical(terms.infraRestart ?? null) !== canonical(b.infraRestart ?? null)
			|| canonical(terms.partition ?? null) !== canonical(b.partition ?? null) || terms.perRunCeiling !== b.perRunCeiling)
			return refuse("the unknown-trial amendment changes no other rule");
		// LA-S (owner decision 2026-11-25): the same amendment may raise the shared stop line, once per table (journaled);
		// a worker continuing after the table amendment must carry exactly the stop line it recorded.
		if (!count(terms.stopLineMicros, 1) || terms.stopLineMicros < b.stopLineMicros) return refuse("the stop line may only be raised");
		const { binding, bindingSha256 } = goalCampaignBinding(plan, terms);
		await assertNewContinuationId(cwd, `campaign-${plan.tableId}-${bindingSha256.slice(0, 12)}`, previous);
		if (binding.tableSha256 !== b.tableSha256 || binding.shardListSha256 !== b.shardListSha256)
			return refuse("the unknown-trial amendment must continue the same table and shard list");
		const { fromRule, toRule } = check.plan;
		return await withContinuationCommit(previous, async () => {
		let winner: GoalCampaignJournalEntry | undefined;
		const written = await appendJournal(previous, { type: "rules-amendment", campaignId: previous.campaignId,
			fromRuleSha256: goalCampaignRuleSha256(fromRule), toRuleSha256: goalCampaignRuleSha256(toRule), fromRule, toRule, note: note.slice(0, 500),
			...(b.partition || terms.stopLineMicros !== b.stopLineMicros ? { fromStopLineMicros: b.stopLineMicros, toStopLineMicros: terms.stopLineMicros } : {}) }, now,
			(entries) => {
				const publication = unfinishedPublication(entries, previous);
				if (publication) return refuse(publicationRecovery(publication));
				winner = unknownTrialAmendment(entries, fromRule, toRule);
				return winner !== undefined || tableStops(entries, true).active.length > 0 || pendingSettlements(entries).length > 0;
			});
		winner = written ?? winner;
		if (!winner) return refuse("the table stopped or has an unfinished settlement; the amendment was not recorded");
		const sharedLine = winner.toStopLineMicros ?? b.stopLineMicros;
		if (terms.stopLineMicros !== sharedLine || canonical(winner.toRule) !== canonical(terms.unknownTrials))
			return refuse(`the shared stop line differs from the table amendment, or K differs (journal entry ${winner.seq}: ${formatCostCap(sharedLine)})`);
		return await createLocked(cwd, plan, terms, now, previous, undefined,
			new Set(check.plan.orphans.filter((orphan) => orphan.own).map((orphan) => orphan.goalRunId)), undefined, { kind: "LA", cause: winner });
		});
	});
}

function sealedUnknownBound(given: unknown): GoalCampaignUnknownBoundRule {
	if (canonical(given) !== canonical(GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD)) return refuse("unknown-trial bound rule differs from the corrected rule");
	return GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD;
}
/** LD (parent decision after a8 run 240): the corrected unknown-trial bound rule. An opened request counts by its billed
 * request attempts (one per stream call), and the bound is min(the ledger bound, the run's sealed per-run bound). */
export const GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_KQ = Object.freeze({ schema: "goal-campaign-unknown-bound-v1", requests: "observed-sends", cap: "none" });
export const GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD: GoalCampaignUnknownBoundRule = Object.freeze({ schema: "goal-campaign-unknown-bound-v2", requests: "billed-attempts", cap: "sealed-run-bound" });
export const GOAL_CAMPAIGN_UNKNOWN_BOUND_REASON = "parent decision after a8 run 240 (2026-11-25): an unknown-trial cell is bounded by its billed " +
	"request attempts (one per stream call, not transport events) and never above the run's sealed per-run bound";
/** LD: one unknown-trial cell re-bounded by the bound-rule amendment (old = recorded under KQ, new = the corrected rule). */
export interface GoalCampaignRebound { readonly index: number; readonly goalRunId: string; readonly fromMicros: number; readonly toMicros: number }
/** LD: continuation of a PAUSED worker that re-bounds this worker's recorded unknown-trial cells under the corrected bound rule.
 * A cell is re-bounded only when its recorded cost is exactly the superseded KQ bound of its own Goal run records and the
 * corrected bound differs. No other rule changes. */
export async function goalCampaignBoundAmendmentCheck(...args: Parameters<typeof boundAmendmentCheck>): ReturnType<typeof boundAmendmentCheck> {
	return await withPartitionMutation(args[0], () => boundAmendmentCheck(...args));
}

async function boundAmendmentCheck(store: GoalCampaignStore, port: Pick<GoalCampaignRunPort, "observe">):
	Promise<{ readonly ok: true; readonly rebounds: readonly GoalCampaignRebound[]; readonly alreadyAmended: boolean; readonly amendmentSeq?: number }
		| { readonly ok: false; readonly reason: string }> {
	const no = (reason: string) => ({ ok: false as const, reason });
	await assertPartitionForkCommitted(store);
	if (await goalCampaignSuccessor(store) !== null) return no("the campaign was already continued");
	await recoverPartitionTransitions(store, Date.now());
	if (!trustedLedger.has(store)) return no("the campaign's records must be verified first");
	const ledger = await store.readLedger();
	if (ledger.state !== "paused") return no(`campaign is ${ledger.state}; the bound-rule amendment continues a paused campaign only`);
	if (!store.consent.binding.unknownTrials) return no("this campaign has no unknown-trial rule");
	if (store.consent.binding.unknownBound !== undefined) return no("this campaign already runs under the corrected unknown-trial bound rule");
	if (ledger.runs.some((run) => run.status === "unknown" || run.status === "infrastructure" || run.status === "interrupted"
		|| run.status === "starting" || run.status === "running"))
		return no("this campaign has a run that is going, UNKNOWN, interrupted or starting (pause lets runs in flight finish first)");
	const journal = await readJournal(journalDirOf(store), store.consent.binding.tableSha256);
	if (!journal.ok) return no("the campaign journal of this table is damaged");
	const view = goalCampaignTableViewOf(true, journal.entries, 0);
	const publication = unfinishedPublication(journal.entries, store);
	if (publication) return no(publicationRecovery(publication));
	if (view.pendingSettlements?.length) return no("the table has an unfinished run settlement");
	if (view.tableStop) return no(`the table is stopped (journal entry ${view.tableStop.seq}, ${view.tableStop.reason})`);
	const rebounds: GoalCampaignRebound[] = [];
	for (const run of ledger.runs) {
		if (run.status !== "unknown-trial" || typeof run.goalRunId !== "string" || !count(run.settledCostMicros)) continue;
		const observed = await observeRun(port, run.goalRunId);
		if (!observed || observed.status !== "unknown" || !count(observed.settledCostMicros)) return no(`run ${run.index} cannot be re-bounded from its Goal run records`);
		if (observed.settledCostMicros === run.settledCostMicros) continue;
		if (observed.legacyBoundMicros !== run.settledCostMicros) return no(`run ${run.index} was not recorded at its KQ bound`);
		rebounds.push({ index: run.index, goalRunId: run.goalRunId, fromMicros: run.settledCostMicros, toMicros: observed.settledCostMicros });
	}
	const amendment = journal.entries.find((entry) => entry.type === "rules-amendment" && entry.campaignId === store.campaignId
		&& entry.toRuleSha256 === goalCampaignRuleSha256(GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD));
	return { ok: true, rebounds, alreadyAmended: amendment !== undefined, ...(amendment ? { amendmentSeq: amendment.seq } : {}) };
}
/** LD: the continuation consent header of the bound-rule amendment: every re-bounded cell old -> new and the corrected
 * settled cost (this worker's ledger and the table-wide journal view). */
export function formatGoalCampaignBoundAmendment(store: GoalCampaignStore, ledger: GoalCampaignLedger, view: GoalCampaignTableView,
	rebounds: readonly GoalCampaignRebound[], width = 100): string {
	const b = store.consent.binding;
	const delta = rebounds.reduce((sum, r) => sum + r.toMicros - r.fromMicros, 0);
	const tableDelta = rebounds.reduce((sum, r) => {
		const cell = view.unknownTrialCosts?.get(r.index);
		return sum + (cell?.goalRunId === r.goalRunId ? r.toMicros - cell.settledCostMicros : 0);
	}, 0);
	const lines = [
		"Continue this table with its unknown-trial cells re-bounded under the corrected bound rule?",
		`  Rule amendment (${GOAL_CAMPAIGN_UNKNOWN_BOUND_REASON}): unknown-trial bound ${GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_KQ.schema.replace("goal-campaign-", "")} ` +
			`(sha ${goalCampaignRuleSha256(GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_KQ).slice(0, 12)}: every observed transport send at the worst price) -> ` +
			`${GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD.schema.replace("goal-campaign-", "")} (sha ${goalCampaignRuleSha256(GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD).slice(0, 12)}: ` +
			`one billed attempt per opened request at the worst price, capped at the run's sealed bound ${formatCostCap(b.inFlightBoundMicros ?? 0)}). ` +
			"No other rule changes. It is recorded in the table journal (hash-chained) with every cell's old and new bound, the reason and the time.",
		...(rebounds.length ? rebounds.map((r) => `  Re-bound: run ${r.index} (${r.goalRunId}) ${formatCostCap(r.fromMicros)} -> ${formatCostCap(r.toMicros)}.`)
			: ["  Re-bound: none of this worker's unknown-trial cells changes."]),
		`  Corrected settled cost: this worker ${formatCostCap(ledger.settledCostMicros)} -> ${formatCostCap(ledger.settledCostMicros + delta)}; ` +
			`table-wide ${formatCostCap(view.settledCostMicros)} -> ${formatCostCap(view.settledCostMicros + tableDelta)} of stop line ${formatCostCap(b.stopLineMicros)} ` +
			"(cells of other workers are re-bounded by their own continuation).",
		"",
	];
	return lines.flatMap((line) => indentWrap(line, width)).join("\n");
}
/** LD: after Run on the bound-amendment consent: under the step lock the check is repeated; the journal gets the
 * rules-amendment (old/new bound per cell, reason); the worker continues under the SAME rules with the cells carried at
 * their corrected bound, each journaled again (run entry) at its new cost. */
export async function continueGoalCampaignWithBoundAmendment(cwd: string, plan: GoalCampaignPlan, terms: GoalCampaignTerms, now: number,
	previous: GoalCampaignStore, port: Pick<GoalCampaignRunPort, "observe">, note: string): Promise<GoalCampaignStore> {
	return await withStepLock(previous, async () => {
		const retry = await retryContinuation(previous, plan, terms, "LD");
		if (retry) return retry;
		const check = await boundAmendmentCheck(previous, port);
		if (!check.ok) return refuse(`bound-rule amendment refused: ${check.reason}`);
		const b = previous.consent.binding;
		if (canonical(terms.unknownTrials ?? null) !== canonical(b.unknownTrials ?? null) || terms.reclassified !== undefined
			|| canonical(terms.infraRestart ?? null) !== canonical(b.infraRestart ?? null) || canonical(terms.partition ?? null) !== canonical(b.partition ?? null)
			|| terms.perRunCeiling !== b.perRunCeiling || terms.stopLineMicros !== b.stopLineMicros)
			return refuse("the bound-rule amendment changes no other rule");
		if (canonical(terms.unknownBound ?? null) !== canonical(GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD)) return refuse("the consent does not carry the corrected unknown-trial bound rule");
		const { binding, bindingSha256 } = goalCampaignBinding(plan, terms);
		if (binding.tableSha256 !== b.tableSha256 || binding.shardListSha256 !== b.shardListSha256)
			return refuse("the bound-rule amendment must continue the same table and shard list");
		await assertNewContinuationId(cwd, `campaign-${plan.tableId}-${bindingSha256.slice(0, 12)}`, previous);
		const toRuleSha256 = goalCampaignRuleSha256(GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD);
		return await withContinuationCommit(previous, async () => {
		let winner: GoalCampaignJournalEntry | undefined;
		const written = await appendJournal(previous, { type: "rules-amendment", campaignId: previous.campaignId,
			fromRuleSha256: goalCampaignRuleSha256(GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_KQ), toRuleSha256,
			fromRule: GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_KQ, toRule: GOAL_CAMPAIGN_UNKNOWN_BOUND_RULE_LD, note: note.slice(0, 500),
			rebounds: check.rebounds }, now, (entries) => {
			const publication = unfinishedPublication(entries, previous);
			if (publication) return refuse(publicationRecovery(publication));
			winner = entries.find((e) => e.type === "rules-amendment" && e.campaignId === previous.campaignId && e.toRuleSha256 === toRuleSha256);
			return !!winner || tableStops(entries, true).active.length > 0 || pendingSettlements(entries).length > 0;
		});
		winner = written ?? winner;
		if (!winner || canonical(winner.rebounds ?? []) !== canonical(check.rebounds)) return refuse("the recorded bound amendment differs from the consent or the table stopped");
		return await createLocked(cwd, plan, terms, now, previous, undefined, undefined, check.rebounds, { kind: "LD", cause: winner });
		});
	});
}

/** KB (decision C): which rule set each started run of a table ran under (from the journal): claims before the first
 * amendment ran under its fromRule, later ones under its toRule (and so on for later amendments). */
export async function readGoalCampaignTableRuleReport(cwd: string, tableSha256: string): Promise<{
	readonly journalOk: boolean; readonly ruleSets: readonly { readonly sha256: string; readonly rule: unknown; readonly sinceSeq: number }[];
	readonly amendments: readonly GoalCampaignTableAmendment[];
	readonly runs: readonly { readonly seq: number; readonly index: number; readonly campaignId: string; readonly ruleSha256: string }[] }> {
	const journal = await readJournal(journalDir(join(resolve(cwd), ".pi"), tableSha256), tableSha256);
	const view = goalCampaignTableViewOf(journal.ok, journal.entries, 0);
	const amendments = view.amendments ?? [];
	const first = amendments[0];
	const ruleSets = first ? [{ sha256: first.fromRuleSha256, rule: first.fromRule, sinceSeq: 0 },
		...amendments.map((a) => ({ sha256: a.toRuleSha256, rule: a.toRule, sinceSeq: a.seq }))] : [];
	const ruleAt = (seq: number) => [...ruleSets].reverse().find((set) => set.sinceSeq <= seq)?.sha256 ?? "sealed-at-consent";
	const runs = journal.entries.filter((entry) => entry.type === "claim" && count(entry.index, 1))
		.map((entry) => ({ seq: entry.seq, index: entry.index!, campaignId: entry.campaignId, ruleSha256: ruleAt(entry.seq) }));
	return { journalOk: journal.ok, ruleSets, amendments, runs };
}
export function formatGoalCampaignTableRuleReport(report: Awaited<ReturnType<typeof readGoalCampaignTableRuleReport>>): string {
	if (!report.amendments.length) return "Rules: no amendment; every run ran under the rules sealed at consent.";
	const lines = ["Rules amendments (sanctioned, recorded in the table journal):"];
	for (const a of report.amendments) lines.push(`  - journal ${a.seq} at ${new Date(a.at).toISOString()}: ${canonical(a.fromRule)} (sha ${a.fromRuleSha256.slice(0, 12)}) -> ` +
		`${canonical(a.toRule)} (sha ${a.toRuleSha256.slice(0, 12)})` +
		`${a.toStopLineMicros !== undefined ? `; stop line ${formatCostCap(a.fromStopLineMicros!)} -> ${formatCostCap(a.toStopLineMicros)}` : ""}; released table stop ${a.releasedStopSeq ?? "none"}; reason: ${a.note}`);
	for (const set of report.ruleSets) {
		const runs = report.runs.filter((run) => run.ruleSha256 === set.sha256);
		lines.push(`  - rule ${set.sha256.slice(0, 12)}: ${runs.length} run start(s): ${runs.map((run) => run.index).join(", ") || "none"}`);
	}
	return lines.join("\n");
}


// JL (owner decision: the science campaign runs in parallel). With a consented concurrency N (> 1) the runner keeps at most
// N Goal runs in flight, started one at a time in the sealed order (the next unstarted shard whenever a slot frees). Every
// ledger change happens under the same step lock and the ledger CAS as the sequential runner; the per-shard claim and the
// journal stay exclusive per run. Before EVERY start the stop line is checked against the settled cost plus one run's
// worst-case bound for each run still in flight. An UNKNOWN, infrastructure, drift or tamper in any run, a pause, or a run
// this runner started that ends held: no new start; runs already in flight finish (each bounded by its own ceiling), then
// the campaign stops (or pauses). Cancel stops no new start here; the extension cancels every run in flight. A run in
// flight that this runner does not track (restart, a lost wait) is only observed, never started again, exactly as before.
type ConcurrentTick =
	| { readonly kind: "track"; readonly index: number; readonly goalRunId: string }
	| { readonly kind: "progress"; readonly step?: GoalCampaignStepResult; readonly detach?: boolean }
	| { readonly kind: "idle" }
	| { readonly kind: "final"; readonly result: GoalCampaignStepResult };
interface ConcurrentView {
	readonly tracked: ReadonlySet<number>; readonly mine: ReadonlySet<number>; readonly detached: boolean;
	readonly limit: number; readonly boundMicros: number;
}

async function runGoalCampaignConcurrent(store: GoalCampaignStore, port: GoalCampaignRunPort, now: () => number,
	onStep?: (step: GoalCampaignStepResult) => void): Promise<GoalCampaignStepResult> {
	const limit = goalCampaignConcurrency(store.consent.binding);
	const bound = store.consent.binding.inFlightBoundMicros;
	const boundMicros = count(bound, 1) ? bound : Number.MAX_SAFE_INTEGER;
	const inFlight = new Map<number, Promise<void>>();
	/** Shards this runner started or resumed: one of them ending held pauses the campaign (as the sequential runner does). */
	const mine = new Set<number>();
	let detached = false, failure: unknown = null;
	const locked = <T>(fn: () => Promise<T>, onTamper: () => Promise<T>) => withStepLock(store, async () => {
		try { return await fn(); }
		catch (error) { if (error instanceof GoalCampaignTamperError) return await onTamper(); throw error; }
	});
	const track = (index: number, goalRunId: string) => {
		const done = (async () => {
			let outcome: GoalCampaignRunOutcome | null = null;
			try { outcome = await port.wait(goalRunId); }
			catch (error) {
				// JD: the Pi session that owns the runner ended: the run is left to its own record (campaign held paused).
				if (error instanceof GoalCampaignDetachedError) { detached = true; return; }
				outcome = null;
			}
			try {
				const step = await locked(() => settleConcurrentLocked(store, index, goalRunId, outcome, now),
					async () => { await stopTampered(store, null, now); return null; });
				if (step) onStep?.(step);
			} catch (error) { failure ??= error; }
		})().finally(() => { inFlight.delete(index); });
		inFlight.set(index, done);
	};
	for (;;) {
		if (failure) { await Promise.allSettled(inFlight.values()); throw failure; }
		// The view is taken under the step lock (a run settled meanwhile is seen as settled, see inFlight below).
		const tick = await locked<ConcurrentTick>(() => tickConcurrentLocked(store, port, now,
			{ tracked: new Set(inFlight.keys()), mine, detached, limit, boundMicros }),
			async () => ({ kind: "final", result: await stopTampered(store, null, now) }));
		if (tick.kind === "track") { mine.add(tick.index); track(tick.index, tick.goalRunId); continue; }
		if (tick.kind === "progress") { if (tick.detach) detached = true; if (tick.step) onStep?.(tick.step); continue; }
		if (tick.kind === "final") {
			// A tamper / superseded stop can come while runs are in flight: they finish (bounded by their own ceilings).
			await Promise.allSettled(inFlight.values());
			if (failure) throw failure;
			onStep?.(tick.result);
			return tick.result;
		}
		// Idle: wait for a run in flight to end (its wait may already have ended after the tick; then decide again at once).
		if (inFlight.size > 0) await Promise.race(inFlight.values());
	}
}

/** JL: one decision of the concurrent runner under the step lock: observe an untracked run, start / resume one run, wait, or end. */
async function tickConcurrentLocked(store: GoalCampaignStore, port: GoalCampaignRunPort, now: () => number, view: ConcurrentView): Promise<ConcurrentTick> {
	await assertPartitionForkCommitted(store);
	if (store.consent.continues && !liveConsent.has(store)) return refuse("campaign successor needs Run consent on resume in this process");
	if (await goalCampaignSuccessor(store) !== null) return { kind: "final", result: await stopWith(store, null, now, "superseded") };
	if (!trustedLedger.has(store)) {
		const verified = await verifyGoalCampaignLedger(store, port, now);
		if (verified.kind === "retry") return refuse(verified.reason);
		if (verified.kind === "stopped") return { kind: "final", result: verified };
	}
	const ledger = await store.readLedger();
	const ceiling = store.consent.binding.perRunCeiling;
	if (ledger.stopLineMicros !== store.consent.binding.stopLineMicros || ledger.perRunCeiling !== ceiling)
		return { kind: "final", result: await stopTampered(store, null, now) };
	// Runs in flight = runs this runner tracks that the ledger still holds as going (a tracked run whose settle already
	// committed under the lock no longer counts; its wait promise ends right after).
	const inFlight = ledger.runs.filter((run) => (run.status === "starting" || run.status === "running") && view.tracked.has(run.index)).length;
	if (ledger.state === "stopped" || ledger.state === "complete")
		return inFlight > 0 ? { kind: "idle" } : { kind: "final", result: decideGoalCampaignStep(ledger, null, { pause: false, cancel: false }) };
	const control = await store.readControl();
	if (view.detached) {
		if (inFlight > 0) return { kind: "idle" };
		ledger.state = "paused"; ledger.updatedAt = now(); await store.writeLedger(ledger);
		return { kind: "final", result: { kind: "paused" } };
	}
	// Restart / a lost wait: a run in flight this runner does not track is only observed (never started again).
	const orphan = ledger.runs.find((run) => (run.status === "starting" || run.status === "running") && !view.tracked.has(run.index));
	if (orphan) {
		const outcome = orphan.goalRunId ? await observeRun(port, orphan.goalRunId) : null;
		if (outcome?.status === "running") return { kind: "track", index: orphan.index, goalRunId: orphan.goalRunId! };
		if (await reserveInfraRestart(store, ledger, orphan, outcome, control.cancel)) {
			await recordInfraFailed(store, ledger, orphan, now, outcome);
			return { kind: "progress", step: { kind: "ran", index: orphan.index, status: "infra-failed" } };
		}
		settle(ledger, orphan, outcome, now(), ceiling, await reserveUnknownTrial(store, ledger, orphan, outcome));
		ledger.updatedAt = now(); await store.writeLedger(ledger);
		await journalRun(store, orphan, now());
		return { kind: "progress", ...(orphan.status === "paused" ? {} : { step: { kind: "ran", index: orphan.index, status: orphan.status } as const }) };
	}
	let live: string | null = null;
	try { live = await port.currentBindingSha256(); } catch { live = null; }
	if (inFlight > 0) {
		const stopping = ledger.runs.some((run) => STOPPING[run.status] !== undefined);
		const heldMine = ledger.runs.some((run) => run.status === "paused" && view.mine.has(run.index));
		if (stopping || control.cancel || control.pause || heldMine || live !== ledger.bindingSha256) return { kind: "idle" };
		if (inFlight >= view.limit) return { kind: "idle" };
		// The stop line, before EVERY start: settled cost plus the worst-case bound of each run still in flight.
		if (ledger.settledCostMicros + inFlight * view.boundMicros >= ledger.stopLineMicros) return { kind: "idle" };
		const held = ledger.runs.find((run) => run.status === "paused");
		if (held) return await resumeConcurrent(store, port, ledger, held, now);
		const next = ledger.runs.find((run) => run.status === "pending");
		return next ? await startConcurrent(store, port, ledger, next, now) : { kind: "idle" };
	}
	// Nothing in flight: the sequential decision. A cancel wins over a run's own UNKNOWN (as in the sequential wait).
	let decision = decideGoalCampaignStep(ledger, live, control);
	if (control.cancel) decision = { kind: "stopped", reason: "cancelled" };
	if (decision.kind === "resume-run") {
		const held = ledger.runs[decision.index - 1]!;
		if (view.mine.has(held.index)) decision = { kind: "paused" };
		else return await resumeConcurrent(store, port, ledger, held, now);
	}
	if (decision.kind === "start") return await startConcurrent(store, port, ledger, ledger.runs[decision.index - 1]!, now);
	if (decision.kind === "observe") return { kind: "final", result: { kind: "stopped", reason: "unknown" } }; // unreachable: orphans above
	if (decision.kind === "stopped" && decision.reason === "drift" && live !== ledger.bindingSha256 && ledger.state === "running") {
		const next = ledger.runs.find((entry) => entry.status === "pending");
		if (next) { next.status = "refused-drift"; next.endedAt = now(); }
	}
	finish(ledger, decision);
	ledger.updatedAt = now(); await store.writeLedger(ledger);
	return { kind: "final", result: decision };
}

/** JL: resume in place a run held when this runner began (as the sequential resume-run), then track it. */
async function resumeConcurrent(store: GoalCampaignStore, port: GoalCampaignRunPort, ledger: GoalCampaignLedger, run: GoalCampaignRunEntry,
	now: () => number): Promise<ConcurrentTick> {
	const resumed = await resumeCampaignRun(store, port, ledger, run, now);
	if (resumed === "resumed") return { kind: "track", index: run.index, goalRunId: run.goalRunId! };
	if (resumed !== "unavailable") return { kind: "progress" }; // Re-read control and drain any other in-flight runs.
	ledger.state = "running";
	run.status = "interrupted"; run.endedAt = now();
	ledger.updatedAt = now(); await store.writeLedger(ledger);
	await journalRun(store, run, now());
	return { kind: "progress", step: { kind: "ran", index: run.index, status: "interrupted" } };
}

/** JL: the sequential start (ledger "starting" first, exclusive claim, journal, normal Goal launch) without waiting for the run. */
async function startConcurrent(store: GoalCampaignStore, port: GoalCampaignRunPort, ledger: GoalCampaignLedger, run: GoalCampaignRunEntry,
	now: () => number): Promise<ConcurrentTick> {
	if (ledger.state === "paused") ledger.state = "running";
	run.status = "starting"; run.startedAt = now(); ledger.updatedAt = now();
	await store.writeLedger(ledger);
	const shard = store.shards[run.index - 1]!;
	const attempt = attemptOf(run);
	if (!await claimShard(store, shard.index, now(), attempt)) {
		run.status = "pending"; delete run.startedAt;
		// As the sequential start: the campaign stops (no new start); runs already in flight still finish and settle.
		finish(ledger, { kind: "stopped", reason: "already-run" });
		ledger.stopDetail = `run ${shard.index} was already started by a campaign of this table`;
		ledger.updatedAt = now(); await store.writeLedger(ledger);
		return { kind: "progress" };
	}
	await appendJournal(store, { type: "claim", campaignId: store.campaignId, index: shard.index }, now());
	let goalRunId: string;
	try {
		goalRunId = await port.start(shard, { campaignId: store.campaignId, bindingSha256: ledger.bindingSha256, index: shard.index,
			...(attempt ? { attempt } : {}) });
	} catch (error) {
		const held = await store.readControl();
		const detach = error instanceof GoalCampaignDetachedError;
		if (!confirmedRuns.get(store)?.has(runKey(shard.index, attempt)) && (held.pause || held.cancel || detach)) {
			await appendJournal(store, { type: "release", campaignId: store.campaignId, index: shard.index }, now());
			run.status = "pending"; delete run.startedAt; delete run.endedAt;
			ledger.updatedAt = now(); await store.writeLedger(ledger);
			await unlink(join(journalDirOf(store), "shards", claimName(shard.index, attempt))).catch(() => undefined);
			return { kind: "progress", ...(detach ? { detach: true } : {}) };
		}
		settle(ledger, run, null, now(), store.consent.binding.perRunCeiling);
		ledger.stopDetail = `run ${shard.index} did not start: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`;
		ledger.updatedAt = now(); await store.writeLedger(ledger);
		await journalRun(store, run, now());
		return { kind: "progress", step: { kind: "ran", index: run.index, status: run.status } };
	}
	run.goalRunId = goalRunId; run.status = "running"; ledger.updatedAt = now();
	await store.writeLedger(ledger);
	await journalRun(store, run, now());
	return { kind: "track", index: run.index, goalRunId };
}

/** JL: a tracked run finished: settle it (or the sealed infra restart) under the step lock. The campaign state is decided by
 * the next tick (no new start after a stopping status; the campaign ends once nothing is in flight). */
async function settleConcurrentLocked(store: GoalCampaignStore, index: number, goalRunId: string, outcome: GoalCampaignRunOutcome | null,
	now: () => number): Promise<GoalCampaignStepResult | null> {
	const ledger = await store.readLedger();
	const run = ledger.runs[index - 1];
	if (!run || run.status !== "running" || run.goalRunId !== goalRunId) return null;
	const control = await store.readControl();
	if (await reserveInfraRestart(store, ledger, run, outcome, control.cancel)) {
		await recordInfraFailed(store, ledger, run, now, outcome);
		return { kind: "ran", index, status: "infra-failed" };
	}
	settle(ledger, run, outcome, now(), store.consent.binding.perRunCeiling, await reserveUnknownTrial(store, ledger, run, outcome));
	ledger.updatedAt = now(); await store.writeLedger(ledger);
	await journalRun(store, run, now());
	const status = (run as GoalCampaignRunEntry).status as GoalCampaignRunStatus;
	return status === "paused" ? null : { kind: "ran", index, status };
}

/** Settled outcome of one normal Goal run from its ordinary status read (goal-workflow-commands.ts:493 / :785, :952-958).
 * Only a finished run with known requests and cost settles; waiting for a person, still running or unverifiable is UNKNOWN. */
export function goalCampaignOutcomeFromStatus(data: { readonly runStatus: string; readonly policies: readonly {
	readonly state: string; readonly statusDetail?: string | null; readonly usage: { readonly requests: number | null; readonly costMicros: number | null };
	readonly criteria: readonly { readonly verdict: string }[] }[] }): GoalCampaignRunOutcome {
	const policy = data.policies.length === 1 ? data.policies[0]! : undefined;
	const requests = policy && count(policy.usage.requests) ? policy.usage.requests : null;
	const settledCostMicros = policy && count(policy.usage.costMicros) ? policy.usage.costMicros : null;
	const unknown = { status: "unknown", requests, settledCostMicros } as const;
	if (!policy) return unknown;
	if (data.runStatus === "interrupted") return { status: "interrupted", requests, settledCostMicros };
	if (policy.state === "engine:achieved")
		return policy.criteria.some((c) => c.verdict !== "met") ? unknown : { status: "achieved", requests, settledCostMicros };
	if (data.runStatus === "failed" || data.runStatus === "completed") {
		if (policy.criteria.some((c) => c.verdict === "UNKNOWN")) return unknown;
		// A trial format failure (goal-execution-science-shard-table.ts:35-37) ends that run not achieved and the campaign goes on;
		// its table-level disposition is read from the run's evidence when the table is scored, not here.
		return { status: "not-achieved", requests, settledCostMicros };
	}
	return unknown;
}

/** JT: list-price cost (micros) of one paid frame from its recorded usage, with the host catalogue price of the shard's model
 * (the same registry the consent bound uses, goal-consent-summary.ts:57). Same rule as the SDK's calculateCost (tier chosen by
 * input + cacheRead + cacheWrite above inputTokensAbove); a receipt does not say whether a cache write was the one-hour kind
 * (2x input), so unless `cacheWrite1h` is recorded every write is priced at the dearer of the two. undefined when unknown. */
export function goalCampaignPaidFrameCostMicros(cost: unknown, usage: unknown): number | undefined {
	if (!isRecord(cost) || !isRecord(usage)) return undefined;
	const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
	const input = n(usage.input), output = n(usage.output), read = n(usage.cacheRead), write = n(usage.cacheWrite);
	if (input === undefined || output === undefined || read === undefined || write === undefined) return undefined;
	const long = usage.cacheWrite1h === undefined ? undefined : n(usage.cacheWrite1h);
	if (usage.cacheWrite1h !== undefined && (long === undefined || long > write)) return undefined;
	if (cost.tiers !== undefined && !Array.isArray(cost.tiers)) return undefined;
	let rates: Record<string, unknown> = cost, threshold = -1;
	for (const tier of (cost.tiers as unknown[] | undefined) ?? []) {
		if (!isRecord(tier) || n(tier.inputTokensAbove) === undefined) return undefined;
		const above = tier.inputTokensAbove as number;
		if (input + read + write > above && above > threshold) { rates = tier; threshold = above; }
	}
	const rIn = n(rates.input), rOut = n(rates.output), rRead = n(rates.cacheRead), rWrite = n(rates.cacheWrite);
	if (rIn === undefined || rOut === undefined || rRead === undefined || rWrite === undefined) return undefined;
	const writeCost = long === undefined ? write * Math.max(rWrite, 2 * rIn) : (write - long) * rWrite + long * 2 * rIn;
	return Math.ceil(input * rIn + output * rOut + read * rRead + writeCost);
}

/** JT: paid-frame cost of one finished Goal run from its own durable paid receipts (engine.ts persistWorkflowGoalPaidSources:
 * tasks/<task>/goal-paid/<digest>.json). Per paid operation the latest generation counts; every SDK stream call in the lane
 * ledger is priced (the per-frame summary is a cross-check; the larger counts). known is false when a receipt is unreadable,
 * not settled/known, a frame has no usage, the price is unknown, or a run with paid frames has no receipt (unless the run's own
 * records show an orchestration-only failure). */
export async function goalCampaignRunPaidCost(cwd: string, goalRunId: string, cost: unknown, paidFrames: number,
	orchestrationOnly = false): Promise<{ readonly known: boolean; readonly micros: number; readonly frames: number }> {
	const unknown = { known: false, micros: 0, frames: 0 } as const;
	if (!SAFE_TASK_ID.test(goalRunId)) return unknown;
	const tasksDir = join(resolve(cwd), ".pi", "workflows", goalRunId, "tasks");
	const ops = new Map<string, { generation: number; control: Record<string, unknown> }>();
	let taskNames: string[];
	try { taskNames = await readdir(tasksDir); } catch { return unknown; }
	for (const task of taskNames) {
		if (!SAFE_TASK_ID.test(task)) continue;
		let names: string[];
		try { names = await readdir(join(tasksDir, task, "goal-paid")); } catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ENOTDIR") continue;
			return unknown;
		}
		for (const name of names.filter((x) => x.endsWith(".json"))) {
			let receipt: unknown;
			try { receipt = JSON.parse(await readFile(join(tasksDir, task, "goal-paid", name), "utf8")); } catch { return unknown; }
			if (!isRecord(receipt) || receipt.schema !== "goal-paid-sources-receipt-v1" || !Array.isArray(receipt.sources)) return unknown;
			const generation = count(receipt.generation) ? receipt.generation : 0;
			for (const source of receipt.sources) {
				if (!isRecord(source) || !isRecord(source.control)) return unknown;
				const id = isRecord(source.identity) && typeof source.identity.operationId === "string" ? source.identity.operationId : `${task}/${name}`;
				const prev = ops.get(id);
				if (!prev || generation >= prev.generation) ops.set(id, { generation, control: source.control });
			}
		}
	}
	if (ops.size === 0) return paidFrames === 0 || orchestrationOnly ? { known: true, micros: 0, frames: 0 } : unknown;
	let micros = 0, frames = 0, known = true;
	for (const { control } of ops.values()) {
		if (control.phase !== "settled" || control.outcome !== "known") known = false;
		const lane = isRecord(control.extensionLane) && isRecord(control.extensionLane.ledger) && Array.isArray(control.extensionLane.ledger.records)
			? control.extensionLane.ledger.records as unknown[] : [];
		const summary = isRecord(control.summary) && Array.isArray(control.summary.records) ? control.summary.records as unknown[] : [];
		let laneMicros = 0, summaryMicros = 0;
		for (const record of lane) {
			const price = isRecord(record) ? goalCampaignPaidFrameCostMicros(cost, record.usage) : undefined;
			if (price === undefined) known = false; else laneMicros += price;
		}
		for (const record of summary) {
			if (!isRecord(record)) { known = false; continue; }
			const usage = isRecord(record.outcome) ? record.outcome.usage : undefined;
			if (usage === undefined && record.disposition === "skipped") continue;
			const price = goalCampaignPaidFrameCostMicros(cost, usage);
			if (price === undefined) known = false; else summaryMicros += price;
		}
		// Code-tools v2: a zero-request stop (nothing sent, empty lane ledger) is a known zero paid cost.
		const codeToolsZero = isRecord(control.summary) && control.summary.schema === "goal-paid-code-tools-summary-v1" && control.summary.requests === 0
			&& isRecord(control.extensionLane) && isRecord(control.extensionLane.ledger) && control.extensionLane.ledger.used === 0;
		if (lane.length === 0 && summary.length === 0 && !codeToolsZero) known = false;
		micros += Math.max(laneMicros, summaryMicros); frames += Math.max(lane.length, summary.length);
	}
	return { known, micros, frames };
}

/** JT: the settled cost of a run includes its paid frames (the consent's stop line and "one run's worst case" cover them,
 * readCost maxRunWorstMicros). A paid cost that is not known counts at the run's worst case. An unknown orchestration cost
 * stays unknown (the run is UNKNOWN and the campaign stops, as before). */
export function goalCampaignOutcomeWithPaidCost(outcome: GoalCampaignRunOutcome,
	paid: { readonly known: boolean; readonly micros: number }, runWorstMicros: number): GoalCampaignRunOutcome {
	if (!count(outcome.settledCostMicros)) return outcome;
	const seen = count(paid.micros) ? paid.micros : 0;
	const add = paid.known ? seen : Math.max(count(runWorstMicros) ? runWorstMicros : 0, seen);
	return { ...outcome, settledCostMicros: outcome.settledCostMicros + add };
}

/** JV-C1/C5: what a run's durable goal-paid-unknown evidence (engine.ts persistWorkflowGoalPaidUnknownEvidence) shows:
 * the priced cost of its known frames, how many frames failed, and whether every failed frame is provably unbilled
 * (goalExtensionWireFrameUnbilled, recorded per frame as `unbilled`). readable=false when any receipt is damaged. */
export interface GoalCampaignPaidUnknownEvidence {
	readonly found: boolean; readonly readable: boolean; readonly knownFrames: number; readonly knownFrameMicros: number;
	readonly unpricedFrames: number; readonly failedFrames: number; readonly failedFramesUnbilled: boolean;
}
export async function goalCampaignRunPaidUnknownEvidence(cwd: string, goalRunId: string, cost: unknown): Promise<GoalCampaignPaidUnknownEvidence> {
	const none = { found: false, readable: true, knownFrames: 0, knownFrameMicros: 0, unpricedFrames: 0, failedFrames: 0, failedFramesUnbilled: false };
	const damaged = { ...none, readable: false };
	if (!SAFE_TASK_ID.test(goalRunId)) return damaged;
	const tasksDir = join(resolve(cwd), ".pi", "workflows", goalRunId, "tasks");
	let taskNames: string[];
	try { taskNames = await readdir(tasksDir); } catch { return damaged; }
	let found = false, knownFrames = 0, knownFrameMicros = 0, unpricedFrames = 0, failedFrames = 0, allUnbilled = true;
	for (const task of taskNames) {
		if (!SAFE_TASK_ID.test(task)) continue;
		let names: string[];
		try { names = await readdir(join(tasksDir, task, "goal-paid-unknown")); } catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ENOTDIR") continue;
			return damaged;
		}
		for (const name of names.filter((x) => x.endsWith(".json"))) {
			let receipt: unknown;
			try { receipt = JSON.parse(await readFile(join(tasksDir, task, "goal-paid-unknown", name), "utf8")); } catch { return damaged; }
			if (!isRecord(receipt) || receipt.schema !== "goal-paid-unknown-evidence-v1" || !Array.isArray(receipt.frames)) return damaged;
			found = true;
			for (const frame of receipt.frames) {
				if (!isRecord(frame)) return damaged;
				if (frame.disposition === "known") {
					const price = goalCampaignPaidFrameCostMicros(cost, frame.usage);
					if (price === undefined) unpricedFrames++; else { knownFrames++; knownFrameMicros += price; }
				} else {
					failedFrames++;
					if (frame.unbilled !== true) allUnbilled = false;
				}
			}
		}
	}
	return { found, readable: true, knownFrames, knownFrameMicros, unpricedFrames, failedFrames, failedFramesUnbilled: found && failedFrames > 0 && allUnbilled };
}

/** JV-C5: the outcome of a run that ended UNKNOWN in its paid stage. Still UNKNOWN, but its cost toward the stop line is
 * bounded: known orchestration (else one run's worst orchestration) + its known paid frames + the worst case of its unknown
 * frames (one run's worst case, the consent's in-flight bound). Only when every failed frame is provably unbilled and every
 * known frame is priced is the unknown part zero; that run is also restartable under the v2 rule (paidUnbilled). */
export function goalCampaignUnknownRunOutcome(input: { readonly orchestrationMicros: number | null; readonly orchestrationWorstMicros: number;
	readonly evidence: GoalCampaignPaidUnknownEvidence; readonly runWorstMicros: number }): GoalCampaignRunOutcome {
	const e = input.evidence;
	const orchestration = count(input.orchestrationMicros) ? input.orchestrationMicros : count(input.orchestrationWorstMicros) ? input.orchestrationWorstMicros : null;
	const worst = count(input.runWorstMicros) ? input.runWorstMicros : null;
	if (orchestration === null || worst === null || !e.readable) return { status: "unknown", requests: null, settledCostMicros: null };
	const unbilled = e.found && e.failedFramesUnbilled && e.unpricedFrames === 0;
	const settledCostMicros = orchestration + e.knownFrameMicros + (unbilled ? 0 : worst);
	return { status: "unknown", requests: null, settledCostMicros,
		...(unbilled ? { paidUnbilled: true, knownPaidMicros: e.knownFrameMicros } : {}) };
}

/** KP: the highest list price (micros) one request can cost with any of these host catalogue models: the whole context
 * window as input at the dearest input rate (input, cache write, or a one-hour cache write = 2x input; the dearest tier)
 * plus maxTokens of output at the dearest output rate. undefined when a model's price, context window or maxTokens is unknown. */
export function goalCampaignRequestWorstMicros(models: readonly unknown[]): number | undefined {
	const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
	let worst: number | undefined;
	for (const model of models) {
		if (!isRecord(model) || !isRecord(model.cost)) return undefined;
		const window = n(model.contextWindow), out = n(model.maxTokens);
		if (window === undefined || out === undefined || window < 1 || out < 1) return undefined;
		if (model.cost.tiers !== undefined && !Array.isArray(model.cost.tiers)) return undefined;
		let rIn = 0, rOut = 0;
		for (const rates of [model.cost, ...((model.cost.tiers as unknown[] | undefined) ?? [])]) {
			if (!isRecord(rates)) return undefined;
			const i = n(rates.input), o = n(rates.output), w = n(rates.cacheWrite);
			if (i === undefined || o === undefined || w === undefined) return undefined;
			rIn = Math.max(rIn, i, w, 2 * i); rOut = Math.max(rOut, o);
		}
		const price = Math.ceil(window * rIn + out * rOut);
		worst = Math.max(worst ?? 0, price);
	}
	return worst;
}

/** KP (a8 run 93) + KQ (parent decision): the bounded cost of a STARTED campaign run that ended UNKNOWN on any engine path
 * (failed, blocked, not-checked) without a known cost. Read from the finished run's own records only.
 * KQ: = its known settled usage (the run's Goal work + its known paid frames) + every request its request-ceiling ledger
 * actually opened whose outcome is not known, each at the highest catalogue price of one request (goalCampaignRequestWorstMicros).
 * The ledger is durable: one receipt per reserved request (tasks/<task>/artifacts/request-reservations), written before any
 * send; a request never opened has no receipt and was provably never billed, so it is not counted. An open (not settled)
 * receipt counts each of its observed physical sends (at least one; an observed sentCount of 0 is provably unsent); a
 * settled receipt of a task whose usage is not known counts too. Paid-lane frames come from the run's paid receipts
 * (goal-paid: known cost) or its goal-paid-unknown evidence (known frames priced, failed/unpriced frames at the worst price).
 * Fail-safe: when that ledger is unavailable or unreadable (a damaged receipt or folder, paid-lane state without readable
 * paid records, both kinds of paid record, or no paid price) the KP full bound is used: every request of the per-run
 * ceiling not settled as known at the worst price. null when the run is not finished, its run record is unreadable, or no
 * worst price is known (the run stays UNKNOWN and stops). */
export async function goalCampaignStartedUnknownBoundMicros(cwd: string, goalRunId: string, input: {
	readonly perRunCeiling: number; readonly requestWorstMicros: number | undefined; readonly knownPaidMicros?: number;
	/** KQ: the host catalogue cost of the run's paid model (prices its paid frames); absent -> paid-lane state is unreadable. */
	readonly paidCost?: unknown;
	/** LA: the run is ORPHANED (goalCampaignRunOrphaned): it is bounded although its record still says running; its paid lane
	 * is bounded by the shard's sealed paid-frame count (the paid wire's own request ceiling) minus its frames already known. */
	readonly orphanPaidFrames?: number;
	/** LD: the run's sealed per-run bound (its claim bound = the consent's in-flight bound, else the plan's worst run). */
	readonly runBoundMicros?: number; readonly legacyKq?: true }): Promise<number | null> {
	return (await goalCampaignStartedUnknownBound(cwd, goalRunId, input))?.micros ?? null;
}
/** KQ: goalCampaignStartedUnknownBoundMicros with its basis (ledger = the run's own opened requests; full = KP fail-safe). */
export async function goalCampaignStartedUnknownBound(cwd: string, goalRunId: string, input: {
	readonly perRunCeiling: number; readonly requestWorstMicros: number | undefined; readonly knownPaidMicros?: number; readonly paidCost?: unknown;
	readonly orphanPaidFrames?: number; readonly runBoundMicros?: number;
	/** LD: compute the superseded KQ rule (each observed send counted, no per-run cap) -- for cells recorded under it. */
	readonly legacyKq?: true }):
	Promise<{ readonly micros: number; readonly basis: "ledger" | "full"; readonly unknownRequests: number; readonly knownMicros: number;
		/** LD: the ledger bound was above the run's sealed per-run bound and was capped to it (ledgerMicros = uncapped). */
		readonly capped?: true; readonly ledgerMicros?: number } | null> {
	if (!SAFE_TASK_ID.test(goalRunId) || !count(input.perRunCeiling, 1) || !count(input.requestWorstMicros, 1)) return null;
	const worst = input.requestWorstMicros;
	try {
		const dir = workflowRunDir(cwd, goalRunId);
		const run: unknown = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		if (!isRecord(run) || run.runId !== goalRunId || !Array.isArray(run.tasks)) return null;
		const orphan = count(input.orphanPaidFrames);
		if ((run.status === "running" || run.status === "pending" || run.status === "starting") && !(orphan && run.status === "running")) return null;
		const usd = isRecord(run.usage) ? run.usage.costUsd : undefined;
		// LA: a run that never finished has no run-level usage rollup: its finished tasks' own known costs are its known Goal work
		// (a task without known usage keeps its requests unknown below).
		const taskUsd = orphan && usd === undefined ? (run.tasks as unknown[]).reduce<number>((sum, task) => {
			const v = isRecord(task) && isRecord(task.usage) ? task.usage.costUsd : undefined;
			return sum + (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
		}, 0) : undefined;
		const orchestration = typeof usd === "number" && Number.isFinite(usd) && usd >= 0 ? Math.ceil(usd * 1_000_000)
			: taskUsd !== undefined ? Math.ceil(taskUsd * 1_000_000) : 0;
		const callerPaid = count(input.knownPaidMicros) ? input.knownPaidMicros : 0;
		// KP full-bound tallies (unreadable receipts count as open with one send) and KQ ledger tallies.
		let settled = 0, open = 0, openSends = 0, readable = true, unknownRequests = 0, paidState = false, paidReceipts = false, paidEvidence = false;
		for (const task of run.tasks as unknown[]) {
			if (!isRecord(task) || typeof task.taskId !== "string" || !SAFE_TASK_ID.test(task.taskId)) return null;
			const taskDir = join(dir, "tasks", task.taskId);
			let entries: string[] = [];
			try { entries = await readdir(taskDir); }
			catch (error) { const code = (error as NodeJS.ErrnoException).code; if (code !== "ENOENT" && code !== "ENOTDIR") readable = false; }
			if (entries.includes("goal-paid")) { paidState = true; paidReceipts = true; }
			if (entries.includes("goal-paid-unknown")) { paidState = true; paidEvidence = true; }
			const taskCostUsd = isRecord(task.usage) ? task.usage.costUsd : undefined;
			const usageKnown = typeof taskCostUsd === "number" && Number.isFinite(taskCostUsd) && taskCostUsd >= 0 && task.goalRequestUsageIncomplete !== true;
			let names: string[];
			try { names = await readdir(join(taskDir, "artifacts", "request-reservations")); }
			catch (error) { const code = (error as NodeJS.ErrnoException).code; if (code === "ENOENT" || code === "ENOTDIR") continue; readable = false; continue; }
			for (const name of names) {
				if (!name.endsWith(".json")) continue;
				let receipt: unknown;
				try { receipt = JSON.parse(await readFile(join(taskDir, "artifacts", "request-reservations", name), "utf8")); }
				catch { receipt = null; }
				const r: Record<string, unknown> = isRecord(receipt) ? receipt : {};
				const valid = r.schema === "goal-request-reservation-v1"
					&& ["reserved", "released", "settling", "settled", "unknown"].includes(r.phase as string);
				if (!valid) readable = false;
				const sends = count(r.sentCount, 1) ? r.sentCount as number : 1;
				// LD (a8 run 240, parent decision): an opened request is counted by its BILLED request attempts, not by transport
				// events. One receipt = one reserved stream call, sent with maxRetries 0 (workflow-goal-workspace-tools.ts facade),
				// so it is at most one billed model-endpoint send. sentCount is the transport observer's count of EVERY outbound
				// event in the call's async context (goal-request-transport-observer.ts:26: undici:request:create,
				// http.client.request.start and net.client.socket = request + its socket, the provider extension's quota GETs to
				// /api/oauth/usage, a rejected-401 credential retry): evidence that something left the process (KF uses its 0),
				// not a count of billed requests. A receipt that records billedSendCount (>= 1) counts that many.
				const billed = input.legacyKq ? sends : count(r.billedSendCount, 1) ? r.billedSendCount as number : 1;
				if (valid && r.phase === "settled" && r.unsent === undefined) {
					settled++;
					if (!usageKnown) unknownRequests += billed; // settled, but its cost is not in the known usage
				} else {
					open++; openSends += sends;
					// an observed sentCount of exactly 0 never left the process (KF); every other open request is unknown
					if (!(valid && r.sentCount === 0)) unknownRequests += billed;
				}
			}
		}
		if ((await readdir(dir)).some((name) => name.startsWith("goal-native-"))) paidState = true;
		const full = () => ({ micros: orchestration + callerPaid + (Math.max(0, input.perRunCeiling - settled - open) + openSends) * worst,
			basis: "full" as const, unknownRequests: Math.max(0, input.perRunCeiling - settled - open) + openSends, knownMicros: orchestration + callerPaid });
		if (!readable) return full();
		let paidKnown = 0;
		if (paidState && orphan && !paidEvidence) {
			// LA: an orphaned paid lane: every frame of its sealed ceiling not known from a durable paid receipt may have been sent.
			let knownFrames = 0;
			if (paidReceipts) {
				if (input.paidCost === undefined) return full();
				const p = await goalCampaignRunPaidCost(cwd, goalRunId, input.paidCost, 1);
				if (!p.known) return full();
				paidKnown = p.micros; knownFrames = p.frames;
			}
			unknownRequests += Math.max(0, input.orphanPaidFrames! - knownFrames);
		} else if (paidState) {
			if (input.paidCost === undefined || paidReceipts === paidEvidence) return full(); // no price, no paid record, or both kinds
			if (paidEvidence) {
				const e = await goalCampaignRunPaidUnknownEvidence(cwd, goalRunId, input.paidCost);
				if (!e.found || !e.readable) return full();
				paidKnown = e.knownFrameMicros;
				unknownRequests += (e.failedFramesUnbilled ? 0 : e.failedFrames) + e.unpricedFrames;
			} else {
				const p = await goalCampaignRunPaidCost(cwd, goalRunId, input.paidCost, 1);
				if (!p.known) return full();
				paidKnown = p.micros;
			}
		}
		const knownMicros = orchestration + Math.max(callerPaid, paidKnown);
		const ledgerMicros = knownMicros + unknownRequests * worst;
		// LD (parent decision): the unknown-trial bound = min(the KQ ledger bound, the run's sealed per-run bound) -- the bound
		// its claim was admitted under (the in-flight guard). Never below the run's own known cost.
		const cap = !input.legacyKq && count(input.runBoundMicros, 1) ? Math.max(knownMicros, input.runBoundMicros) : undefined;
		if (cap !== undefined && ledgerMicros > cap)
			return { micros: cap, basis: "ledger", unknownRequests, knownMicros, capped: true, ledgerMicros };
		return { micros: ledgerMicros, basis: "ledger", unknownRequests, knownMicros };
	} catch { return null; }
}
/** LD: a run's sealed per-run bound: the bound its claim was admitted under (the consent's in-flight bound), else the
 * plan's worst run (its paid frames at the consent bound + its orchestration). undefined when neither is sealed. */
export function goalCampaignSealedRunBoundMicros(binding: { readonly inFlightBoundMicros?: number; readonly costSha256?: string | null },
	plan: { readonly cost?: { readonly maxRunWorstMicros: number; readonly sha256?: string } | null } | null | undefined): number | undefined {
	if (count(binding.inFlightBoundMicros, 1)) return binding.inFlightBoundMicros;
	// a9r (engine review F4): only from the very cost estimate the consent bound (same digest); else no cap is sealed
	if (binding.costSha256 !== undefined && (binding.costSha256 === null || plan?.cost?.sha256 !== binding.costSha256)) return undefined;
	const worst = plan?.cost?.maxRunWorstMicros;
	return count(worst, 1) ? worst : undefined;
}
/** KP: an UNKNOWN outcome without a cost gets the bounded cost (goalCampaignStartedUnknownBoundMicros); anything else as is. */
export function goalCampaignBoundedUnknownOutcome(outcome: GoalCampaignRunOutcome, boundMicros: number | null, legacyBoundMicros?: number | null): GoalCampaignRunOutcome {
	if (outcome.status !== "unknown" || count(outcome.settledCostMicros) || !count(boundMicros)) return outcome;
	return { ...outcome, settledCostMicros: boundMicros, ...(count(legacyBoundMicros) && legacyBoundMicros !== boundMicros ? { legacyBoundMicros } : {}) };
}

/** IU conversation-first entry: a `/workflow goal <request>` that names a sealed science shard plan file (inside the
 * project) becomes the campaign consent flow; a stop line written in the request ("stop line $1,000") is carried over.
 * Returns null when no such plan is named (the ordinary Goal drafting goes on). */
export async function goalCampaignPlanReference(cwd: string, request: string): Promise<{ planPath: string; stopLineUsd: number | null } | null> {
	const root = resolve(cwd);
	for (const word of request.split(/\s+/u)) {
		const token = word.replace(/^["'`(]+|["'`),.;:]+$/gu, "");
		if (!token.endsWith(".json") || token.includes("\0")) continue;
		const full = resolve(root, token);
		if (!full.startsWith(root + sep)) continue;
		try {
			const raw: unknown = JSON.parse(await readFile(full, "utf8"));
			if (!isRecord(raw) || raw.schema !== "science-shard-plan-v1") continue;
		} catch { continue; }
		const stop = /stop[- ]line\D{0,12}\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)/iu.exec(request);
		const stopLineUsd = stop ? Number(stop[1]!.replace(/,/gu, "")) : null;
		return { planPath: full, stopLineUsd: stopLineUsd !== null && Number.isFinite(stopLineUsd) && stopLineUsd > 0 ? stopLineUsd : null };
	}
	return null;
}

const SAFE_TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
/**
 * KF (a5 s018, parent decision): whether a FINISHED Goal run's only failure is Goal requests that provably never left the
 * process: the run failed; it holds no paid-lane state (no goal-native-* folder, no goal-paid receipt in any task); every
 * root-planner request receipt is settled (orchestration, known); every Goal-stage task failed or was skipped and every one
 * of its request receipts is a stream-call receipt with an observed sentCount of exactly 0 (settled as
 * "pre-send-rejection", or UNKNOWN after the last re-issue); and at least one such receipt exists. Structural only (receipt
 * fields, never error text). A receipt without sentCount (older code) or with any observed send is false.
 */
export async function goalCampaignUnsentOnlyFailure(cwd: string, runId: string): Promise<boolean> {
	try {
		const dir = workflowRunDir(cwd, runId);
		const run: unknown = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		if (!isRecord(run) || run.runId !== runId || run.status !== "failed" || !Array.isArray(run.tasks) || run.tasks.length === 0) return false;
		if ((await readdir(dir)).some((name) => name.startsWith("goal-native-"))) return false;
		let unsent = 0, failedGoalStage = 0;
		for (const task of run.tasks as unknown[]) {
			if (!isRecord(task) || typeof task.taskId !== "string" || !SAFE_TASK_ID.test(task.taskId)) return false;
			const root = task.stageId === "goal.$rootPlanner";
			if (!root) {
				if (task.status === "failed") failedGoalStage++;
				else if (task.status !== "skipped") return false;
			}
			let names: string[];
			try { names = await readdir(join(dir, "tasks", task.taskId)); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; return false; }
			if (names.includes("goal-paid")) return false;
			const receiptDir = join(dir, "tasks", task.taskId, "artifacts", "request-reservations");
			let receipts: string[];
			try { receipts = await readdir(receiptDir); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; return false; }
			for (const name of receipts) {
				if (!/^[a-f0-9]{64}\.json$/u.test(name)) return false;
				const receipt: unknown = JSON.parse(await readFile(join(receiptDir, name), "utf8"));
				if (!isRecord(receipt) || receipt.schema !== "goal-request-reservation-v1") return false;
				if (root) { if (receipt.phase !== "settled" || receipt.unsent !== undefined) return false; continue; }
				if (receipt.countingLevel !== "stream-call" || receipt.sentCount !== 0) return false;
				if (!((receipt.phase === "settled" && receipt.unsent === "pre-send-rejection") || (receipt.phase === "unknown" && receipt.unsent === undefined))) return false;
				unsent++;
			}
		}
		return unsent >= 1 && failedGoalStage >= 1;
	} catch {
		return false;
	}
}

/**
 * JK (a2 s003): whether a FINISHED Goal run's own records show an orchestration-only failure: the run failed, the only
 * tasks that ran are root-planner tasks (at least one failed), every Goal task was skipped after that dependency failure
 * (never launched), and the run holds no paid-lane state at all (no goal-native-* or dynamic folder, no goal-paid receipt
 * in any task). The paid frames of a trial are sent only inside its Goal task, so none of them was sent by this run.
 * The interrupted case separately proves either the root planner or the first result producer stopped before native handoff.
 * Anything unreadable or unexpected is false.
 */
export async function goalCampaignOrchestrationOnlyFailure(cwd: string, runId: string): Promise<boolean> {
	return await goalCampaignOrchestrationFailureProof(cwd, runId) === true;
}

export async function goalCampaignOrchestrationFailureProof(cwd: string, runId: string): Promise<boolean | "retry"> {
	try {
		if (!SAFE_TASK_ID.test(runId)) return false;
		const dir = workflowRunDir(cwd, runId), path = join(dir, "run.json");
		if (!(await lstat(dir)).isDirectory() || !(await lstat(path)).isFile()) return false;
		const run: unknown = JSON.parse(await readFile(path, "utf8"));
		if (!isRecord(run) || run.runId !== runId || !Array.isArray(run.tasks) || run.tasks.length === 0) return false;
		if (run.status === "interrupted") return await interruptedGoalSetupOnly(cwd, runId);
		if (run.status !== "failed") return false;
		let goalTasks = 0, failedRoot = 0;
		const taskIds: string[] = [];
		for (const task of run.tasks as unknown[]) {
			if (!isRecord(task) || typeof task.taskId !== "string" || !SAFE_TASK_ID.test(task.taskId)) return false;
			taskIds.push(task.taskId);
			if (task.kind === "goal") {
				goalTasks++;
				if (task.status !== "skipped" || task.statusDetail !== "skipped_after_dependency_failure") return false;
				continue;
			}
			if (task.stageId !== "goal.$rootPlanner") return false;
			if (task.status === "failed") failedRoot++;
			else if (task.status !== "skipped") return false;
		}
		if (goalTasks === 0 || failedRoot === 0) return false;
		if ((await readdir(dir)).some((name) => name.startsWith("goal-native-") || name === "dynamic")) return false;
		for (const taskId of taskIds) {
			let names: string[];
			try { names = await readdir(join(dir, "tasks", taskId)); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; return false; }
			if (names.includes("goal-paid")) return false;
		}
		return true;
	} catch {
		return false;
	}
}
