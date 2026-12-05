// Live host composition for model-specific qualifications of the one pinned sign-in extension.
// The paid stream call is the caller's opened pinned-extension lane (v1 wire, ledger,
// receipts); this module adds no SDK, credential, network or retry path of its own.
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync, fsyncSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { goalExecutionCapturedSnapshot, goalExecutionDockerInputs, readGoalExecutionCapturedFile,
  type CapturedExecutionInputs } from './goal-execution-capture.js';
import { codeToolsCommandSeconds, CODE_TOOLS_CONTROL_MS, CODE_TOOLS_QUALIFIED_ANTHROPIC, assertCodeToolsLiveSpec, codeToolsInline, codeToolsProvenanceQualified,
  codeToolsSha256, codeToolsQualificationFor, isCodeToolsLiveSpec,
  type GoalCodeToolsHostSpec } from './goal-execution-code-tools-contract.js';
import { createCodeToolsDockerBroker, materializeCodeToolsInput, type CodeToolsDockerOptions } from './goal-execution-code-tools-docker.js';
import { CODE_TOOLS_LIVE_CONTEXT_FORMAT_SHA256, CODE_TOOLS_INLINE_CONTEXT_FORMAT_SHA256, byteLength, codeToolsInputEstimate, codeToolsLiveContextFormat, exact, liveExpand, permitted, type Disclosure, type LiveEnvelope } from './goal-execution-code-tools-codec.js';
import { refineProbeToolSurface } from './goal-execution-code-tools-anthropic.js';
import { createLiveCodeToolsBinding, runReleasedWorkflowGoalCodeTools, type CodeToolsSummary, type FixtureWireResult,
  type WireRequest } from './goal-execution-code-tools-frames.js';
import { createOfflineCodeToolsSettlement, type CodeToolsRoot } from './goal-execution-code-tools-settlement.js';
import { createGoalPaidToolEvidence, goalPaidToolScope, GOAL_PAID_TOOL_RETENTION, type GoalPaidToolCustody,
  type GoalPaidToolScope } from './goal-paid-tool-evidence.js';
import { SCIENCE_CODE_TOOLS_SONNET_WINDOW, SCIENCE_CODE_TOOLS_USAGE_DELTA, SCIENCE_CODE_TOOLS_USAGE_DELTA_V2, type ScienceCodeToolsPlan } from './goal-execution-science-request-plan.js';
import { codeToolsBodyBaseline, codeToolsBodyGuardTokens, codeToolsUsageDelta, type CodeToolsBodyBaseline } from './goal-execution-code-tools-guard.js';
import { codeToolsPlanBudgetCurrent, codeToolsVerifyCaptureManifest, parseCodeToolsManifest, qualifyCodeToolsNativePlan } from './goal-execution-code-tools-host.js';
import { parseGoalCampaignNativePlan } from './goal-execution-native-options.js';
import type { GoalExecutionAuthority } from './goal-execution-policy.js';
import { assertCodeToolsInputPin, type CodeToolsCampaignInputs } from './goal-code-tools-campaign-authority.js';
import { CODE_TOOLS_QUALIFICATION_PINS } from './goal-code-tools-qualification-pins.js';
import { goalJson, goalWorkflowInput } from './goal-json.js';

export const CODE_TOOLS_LIVE_ENVELOPE: LiveEnvelope = codeToolsLiveEnvelope(CODE_TOOLS_QUALIFIED_ANTHROPIC.model);
export function codeToolsLiveEnvelope(model: string): LiveEnvelope {
  const q = codeToolsQualificationFor(model);
  if (!q) throw new Error('GOAL_CODE_TOOLS_LIVE_BINDING_NOT_QUALIFIED');
  return Object.freeze({ api: q.api, provider: q.providerId, model: q.model });
}
export const CODE_TOOLS_LIVE_DOCKER = '/opt/homebrew/bin/docker' as const;
/** Host policy text bound into the evidence scope (reader ACL / retention / disposal). */
export const CODE_TOOLS_LIVE_RETENTION_POLICY = 'goal-paid-tools-v1 live pilot: run-private files (0700/0600) under the Goal run directory '
  + 'of the owner workspace; readers: the owner and the offline scoring bridge on this host; no backup, upload or automatic deletion; '
  + 'the owner deletes the run directory after review or at expiry.';
export const CODE_TOOLS_LIVE_RETENTION_POLICY_SHA256 = codeToolsSha256(CODE_TOOLS_LIVE_RETENTION_POLICY);
export const CODE_TOOLS_LIVE_CUSTODY_SCHEMA = 'goal-code-tools-live-custody-v1' as const;

/** Conservative secret screen for source, context, responses and tool output (not provider-grade DLP). A hit stops
 * the trial as quarantined; nothing is printed. */
const CREDENTIAL_SHAPES = [/sk-ant-[A-Za-z0-9_-]{8,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/, /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/, /\bsk-(?:proj-)?[A-Za-z0-9]{32,}/];
export const codeToolsLiveDisclosure: Disclosure = (_kind, bytes) => {
  const text = Buffer.from(bytes).toString('latin1');
  return !CREDENTIAL_SHAPES.some(rx => rx.test(text));
};

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (code: string): never => { throw new Error(`GOAL_CODE_TOOLS_LIVE_${code}`); };

/** The pinned converter's body for ONE turn: exact model/effort/max_tokens and adaptive thinking, paired
 * tool_use/tool_result ids, then the qualified tool surface (single sandbox_exec, no parallel use) or none. */
export function codeToolsLivePayload(body: unknown, plan: Pick<ScienceCodeToolsPlan, 'profile' | 'limits'>, toolsEnabled: boolean, inputTokens?: number,
  baseline?: CodeToolsBodyBaseline) {
  if (plan.limits.contextEstimate === SCIENCE_CODE_TOOLS_USAGE_DELTA) return fail('CONTEXT_ESTIMATE_RETIRED');
  if (!plain(body) || body.model !== plan.profile.model || body.max_tokens !== plan.limits.maxOutputTokens || body.stream !== true
    || !exact(body.output_config, ['effort']) || body.output_config.effort !== plan.profile.effort
    || !plain(body.thinking) || body.thinking.type !== 'adaptive' || !Array.isArray(body.messages)) return fail('PAYLOAD');
  const uses: string[] = [], results: string[] = [];
  for (const m of body.messages) {
    if (!plain(m) || !Array.isArray(m.content)) continue;
    for (const block of m.content) {
      if (!plain(block)) continue;
      if (block.type === 'tool_use') { if (m.role !== 'assistant' || block.name !== 'sandbox_exec') return fail('PAYLOAD_USE'); uses.push(String(block.id)); }
      if (block.type === 'tool_result') { if (m.role !== 'user') return fail('PAYLOAD_RESULT'); results.push(String(block.tool_use_id)); }
    }
  }
  if (goalJson(uses) !== goalJson(results) || new Set(uses).size !== uses.length) return fail('PAYLOAD_PAIRS');
  const payload = refineProbeToolSurface(body, toolsEnabled);
  if (codeToolsInline(plan.limits)) assertLiveCodeToolsInput(payload, plan.limits, codeToolsBodyGuardTokens(plan.limits, payload, baseline), inputTokens);
  return payload;
}

/** tokens: the figure for this exact value (the SDK context before the lane, or one refined provider body in the hook). Default
 * plans: the whole value counted 1 byte = 1 token plus the framing reserve. usage-delta-v2: the provider body is bounded by
 * codeToolsBodyGuardTokens, and the frame's own figure must ALSO be within the cap. */
function assertLiveCodeToolsInput(context: unknown, l: ScienceCodeToolsPlan['limits'], tokens: number | undefined, frameTokens?: number) {
  const checked = codeToolsUsageDelta(l) ? [tokens, frameTokens] : [tokens];
  if (l.maxContextTokens + l.maxOutputTokens > SCIENCE_CODE_TOOLS_SONNET_WINDOW
    || byteLength(JSON.stringify(context)) + l.framingReserveBytes > l.maxContextBytes
    || checked.some(t => typeof t !== 'number' || !Number.isSafeInteger(t) || t < 0 || t > l.maxContextTokens)) fail('CONTEXT_CAP');
}

export type CodeToolsLaneCall = (input: { readonly id: string; readonly context: unknown; readonly signal: AbortSignal;
  readonly onPayload: (body: unknown) => unknown }) => Promise<{ readonly status: 'completed' | 'UNKNOWN'; readonly message?: unknown;
    readonly record: { readonly usage?: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number } } }>;

/** One model turn through the opened lane. Anything but one completed stream call with at least one observed body is UNKNOWN.
 * The pinned sign-in extension rebuilds the body once per account it tries inside ONE stream call (quota/429 fallback to its
 * other OAuth accounts), so several observed bodies are normal (qualification: 3 per turn; pilot turn 0: 2). Every body is still
 * checked by the payload hook, and, as in the approved v1 lane, counting is per SDK stream call (provider-internal retries
 * are not visible; the consent says so). */
export function codeToolsLiveModel(plan: Pick<ScienceCodeToolsPlan, 'profile' | 'limits'>, lane: CodeToolsLaneCall) {
  // usage-delta-v2: the previous known call's provider body, valid only for the next turn of the same role frame.
  let last: { readonly frame: number; readonly turn: number; readonly baseline: CodeToolsBodyBaseline } | undefined;
  return async (request: WireRequest, hidden: Parameters<typeof liveExpand>[1]): Promise<FixtureWireResult> => {
    if (plan.limits.contextEstimate === SCIENCE_CODE_TOOLS_USAGE_DELTA) return fail('CONTEXT_ESTIMATE_RETIRED');
    const key = { id: request.id, contextSha256: request.contextSha256, frame: request.frame, turn: request.turn };
    if (codeToolsSha256(request.wire) !== request.contextSha256) return fail('CONTEXT_DIGEST');
    const enabled = (JSON.parse(request.wire) as { toolChoice?: unknown }).toolChoice === 'auto';
    const context = liveExpand(request.wire, hidden);
    if (codeToolsInline(plan.limits)) assertLiveCodeToolsInput(context, plan.limits,
      codeToolsUsageDelta(plan.limits) ? request.inputTokens : codeToolsInputEstimate(context) + plan.limits.framingReserveBytes, request.inputTokens);
    const prior = last && last.frame === request.frame && last.turn + 1 === request.turn ? last.baseline : undefined;
    last = undefined;
    let bodies = 0;
    const sent: unknown[] = [];
    const out = await lane({ id: request.id, context, signal: request.signal,
      onPayload: body => {
        request.signal.throwIfAborted();
        const checked = codeToolsLivePayload(body, plan, enabled, request.inputTokens, prior);
        bodies++;
        if (plan.limits.contextEstimate === SCIENCE_CODE_TOOLS_USAGE_DELTA_V2) sent.push(structuredClone(checked));
        return checked;
      } });
    const u = out.record?.usage;
    if (out.status !== 'completed' || bodies < 1 || !u) return { ...key, status: 'unknown' };
    const baseline = plan.limits.contextEstimate === SCIENCE_CODE_TOOLS_USAGE_DELTA_V2
      ? codeToolsBodyBaseline(sent, u.input + u.cacheRead + u.cacheWrite + u.output) : undefined;
    if (baseline) last = { frame: request.frame, turn: request.turn, baseline };
    return { ...key, status: 'known', usage: { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite }, message: out.message };
  };
}

/** Gate (pure): the describe-only observation of the ONE native model input is the qualified pin/identity/model with the
 * sealed effort and maxTokens, and the sealed host spec is the qualified live binding. Throws otherwise. */
export function assertCodeToolsObservationQualified(observation: unknown, decl: { readonly host?: unknown;
  readonly profile: { readonly provider: string; readonly model: string; readonly effort: string };
  readonly limits: { readonly maxOutputTokens: number; readonly maxContextTokens?: number; readonly maxToolResultBytes?: number } }): void {
  const o = observation as { provenance?: unknown; dto?: { model?: { id?: unknown; provider?: unknown; contextWindow?: unknown; maxTokens?: unknown }; options?: { reasoning?: unknown; maxTokens?: unknown } } } | undefined;
  if (!isCodeToolsLiveSpec(decl.host) || !o || !codeToolsProvenanceQualified(o.provenance, o.dto?.model?.id)
    || decl.host.qualification.model !== decl.profile.model || decl.host.qualification.providerId !== decl.profile.provider
    || o.dto?.model?.provider !== decl.profile.provider || o.dto?.model?.id !== decl.profile.model
    || o.dto?.options?.reasoning !== decl.profile.effort || o.dto?.options?.maxTokens !== decl.limits.maxOutputTokens
    || (decl.limits.maxToolResultBytes !== undefined && codeToolsInline({ maxToolResultBytes: decl.limits.maxToolResultBytes })
      && (typeof o.dto.model.contextWindow !== 'number' || typeof o.dto.model.maxTokens !== 'number' || decl.limits.maxContextTokens === undefined
        || decl.limits.maxContextTokens + decl.limits.maxOutputTokens > Math.min(o.dto.model.contextWindow, SCIENCE_CODE_TOOLS_SONNET_WINDOW)
        || decl.limits.maxOutputTokens > o.dto.model.maxTokens)))
    throw new Error('GOAL_NATIVE_FACTORY_PAID_CODE_TOOLS_QUALIFICATION_MISMATCH');
}
/** Gate (pure): the sealed lane profile has exactly one binding with the plan's provider/model/effort/maxTokens. */
export function assertCodeToolsLaneProfileQualified(profile: unknown, plan: Pick<ScienceCodeToolsPlan, 'profile' | 'limits'>): void {
  const p = profile as { schema?: unknown; bindings?: readonly { model?: { provider?: unknown; id?: unknown }; options?: { reasoning?: unknown; maxTokens?: unknown } }[] };
  const b = p?.bindings?.[0];
  if (p?.schema !== 'goal-paid-extension-lane-profile-v1' || p.bindings?.length !== 1 || b?.model?.provider !== plan.profile.provider
    || b?.model?.id !== plan.profile.model || b?.options?.reasoning !== plan.profile.effort || b?.options?.maxTokens !== plan.limits.maxOutputTokens)
    throw new Error('GOAL_NATIVE_FACTORY_PAID_CODE_TOOLS_BINDING_MISMATCH');
}

export function bindLiveCodeToolsEvidenceScope(plan: ScienceCodeToolsPlan, custody: Omit<GoalPaidToolCustody, 'contextFormatSha256'>): GoalPaidToolScope {
  return goalPaidToolScope(plan, { ...custody, contextFormatSha256: codeToolsLiveContextFormat(plan) });
}

function privateDir(path: string) {
  const s = lstatSync(path);
  if (realpathSync(path) !== path || !s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o7777) !== 0o700)
    fail('CUSTODY');
}
function writeExclusive(path: string, bytes: Buffer) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
  chmodSync(path, 0o600);
}

export interface CodeToolsLiveCustodyRecord {
  readonly schema: typeof CODE_TOOLS_LIVE_CUSTODY_SCHEMA; readonly custody: Omit<GoalPaidToolCustody, 'contextFormatSha256'>;
  readonly planSha256: string; readonly shard: ScienceCodeToolsPlan['shard']; readonly contextFormatSha256: string;
  readonly qualificationSha256: string;
}
/** Scoring-side reader: the custody record is host DATA; the bridge recompiles the plan from the sealed shard files
 * and requires the Root-side scope fingerprint written before the first effect to match. */
export function readCodeToolsLiveCustody(root: string): CodeToolsLiveCustodyRecord {
  privateDir(root);
  const path = join(root, 'custody.json'), s = lstatSync(path);
  if (!s.isFile() || s.nlink !== 1 || (s.mode & 0o7777) !== 0o600 || s.size > 32_768) fail('CUSTODY_RECORD');
  const record = JSON.parse(readFileSync(path, 'utf8')) as CodeToolsLiveCustodyRecord;
  if (record.schema !== CODE_TOOLS_LIVE_CUSTODY_SCHEMA || ![CODE_TOOLS_LIVE_CONTEXT_FORMAT_SHA256, CODE_TOOLS_INLINE_CONTEXT_FORMAT_SHA256].includes(record.contextFormatSha256)
    || !Object.values(CODE_TOOLS_QUALIFICATION_PINS).some(pin => pin.sha256 === record.qualificationSha256)) fail('CUSTODY_RECORD');
  return record;
}

export interface CodeToolsLiveInput {
  readonly plan: ScienceCodeToolsPlan; readonly spec: GoalCodeToolsHostSpec; readonly capture: CapturedExecutionInputs;
  readonly definition: GoalExecutionAuthority; readonly definitionHash: string; readonly operationId: string; readonly runId: string;
  readonly approvedInputs: CodeToolsCampaignInputs;
  readonly generation: number;
  /** Fresh absolute path under the Goal run directory (created here, 0700). */
  readonly custodyRoot: string;
  readonly rootBudget: CodeToolsRoot; readonly viewedUsed: number; readonly deadline: number; readonly signal: AbortSignal;
  mayStart(): void | Promise<void>;
  cleanupUnconfirmed?(): Promise<void>;
  readonly lane: CodeToolsLaneCall;
  readonly docker: Omit<CodeToolsDockerOptions, 'commandSeconds' | 'controlTimeoutMs' | 'stateRoot'>;
  readonly disclose?: Disclosure;
  /** Owner retention window in days (≤ the sealed retainDays). */
  readonly retainDays?: number;
}
const failedEndpoints = new Set<string>();

/** Paid v2 trial for the qualified binding. The caller has already verified the release, the grant, the lane view
 * (pinned provenance == qualification) and the current Root budget; everything is re-checked here before effects. */
export async function runWorkflowGoalCodeToolsLive(input: CodeToolsLiveInput): Promise<CodeToolsSummary> {
  const { plan, capture, definition, spec } = input;
  assertCodeToolsLiveSpec(spec);
  if (plan.limits.contextEstimate === SCIENCE_CODE_TOOLS_USAGE_DELTA) fail('CONTEXT_ESTIMATE_RETIRED');
  if (failedEndpoints.has(input.docker.endpoint)) fail('DOCKER_FENCED');
  const envelope = codeToolsLiveEnvelope(spec.qualification!.model);
  const committed = goalExecutionDockerInputs(capture).commitment, snapshot = goalExecutionCapturedSnapshot(capture);
  if (!committed.codeToolsPlan || committed.codeToolsPlan.planSha256 !== plan.planSha256 || goalJson(committed.codeToolsPlan.spec) !== goalJson(spec)
    || committed.codeToolsPlan.definitionHash !== input.definitionHash || plan.profile.provider !== envelope.provider
    || plan.profile.model !== envelope.model || !plan.shard) fail('PLAN_BINDING');
  const disclose = input.disclose ?? codeToolsLiveDisclosure;
  const live = async () => {
    input.signal.throwIfAborted();
    if (performance.now() >= input.deadline) fail('DEADLINE');
    await input.mayStart();
    input.signal.throwIfAborted();
  };
  await live();
  const initial = input.rootBudget.ceilingSnapshot();
  if (initial.limit === undefined || initial.used !== input.viewedUsed) fail('ROOT_DRIFT');
  codeToolsPlanBudgetCurrent(plan, initial.used, initial.limit!);
  const manifestBytes = await readGoalExecutionCapturedFile(capture, spec.manifestPath, 2 * 1024 * 1024);
  const nativeBytes = await readGoalExecutionCapturedFile(capture, definition.planPath, 256 * 1024);
  assertCodeToolsInputPin(input.approvedInputs.nativePlan, definition.planPath, nativeBytes);
  const oracleBytes = await readGoalExecutionCapturedFile(capture, definition.offlineTestPath, 256 * 1024);
  assertCodeToolsInputPin(input.approvedInputs.oracle, definition.offlineTestPath, oracleBytes);
  for (const pin of input.approvedInputs.oracleData) {
    const bytes = pin.path === spec.manifestPath ? manifestBytes : await readGoalExecutionCapturedFile(capture, pin.path, 2 * 1024 * 1024);
    assertCodeToolsInputPin(pin, pin.path, bytes);
  }
  const manifest = parseCodeToolsManifest(manifestBytes, plan.task.candidateManifestSha256);
  qualifyCodeToolsNativePlan(parseGoalCampaignNativePlan(goalWorkflowInput(new TextDecoder('utf-8', { fatal: true }).decode(nativeBytes))),
    definition, plan, manifest);
  const paths = codeToolsVerifyCaptureManifest(capture, plan, manifest), files = [];
  for (let i = 0; i < paths.length; i++) files.push({ path: manifest.files[i]!.path,
    bytes: await readGoalExecutionCapturedFile(capture, paths[i]!, Math.max(1, manifest.files[i]!.bytes)) });
  if (files.some(file => !permitted(disclose, 'source', file.bytes))) fail('SOURCE_QUARANTINED');
  await live();
  // Custody: <run>/goal-code-tools-<op>/{custody.json, docker/, attempt/{evidence,root}}; exclusive, private.
  privateParent(dirname(input.custodyRoot));
  mkdirSync(input.custodyRoot, { mode: 0o700 });
  chmodSync(input.custodyRoot, 0o700);
  privateDir(input.custodyRoot);
  const stateRoot = join(input.custodyRoot, 'docker'), attemptPath = join(input.custodyRoot, 'attempt');
  mkdirSync(stateRoot, { mode: 0o700 }); chmodSync(stateRoot, 0o700);
  const days = Math.min(input.retainDays ?? spec.retention.retainDays, spec.retention.retainDays);
  const custody = { runId: input.runId, attemptId: input.operationId, generation: input.generation, operationId: input.operationId,
    captureSha256: snapshot.snapshotHash, consentSha256: input.definitionHash, profileSha256: snapshot.profileHash,
    imageSha256: definition.imageId.slice('sha256:'.length), toolSchemaSha256: spec.toolSha256,
    retention: { schema: GOAL_PAID_TOOL_RETENTION, expiresAtMs: Date.now() + days * 86_400_000,
      policySha256: CODE_TOOLS_LIVE_RETENTION_POLICY_SHA256, maxStoreBytes: spec.retention.maxBytes } } as const;
  const scope = bindLiveCodeToolsEvidenceScope(plan, custody);
  const record: CodeToolsLiveCustodyRecord = { schema: CODE_TOOLS_LIVE_CUSTODY_SCHEMA, custody, planSha256: plan.planSha256, shard: plan.shard,
    contextFormatSha256: codeToolsLiveContextFormat(plan), qualificationSha256: spec.qualification!.sha256 };
  writeExclusive(join(input.custodyRoot, 'custody.json'), Buffer.from(JSON.stringify(record, null, 1) + '\n'));
  const staged = await materializeCodeToolsInput(stateRoot, manifest, plan.task.candidateManifestSha256, files);
  const broker = await createCodeToolsDockerBroker({ ...input.docker, stateRoot, toolBudget: plan.limits.toolBudget, commandSeconds: codeToolsCommandSeconds(plan.limits), controlTimeoutMs: CODE_TOOLS_CONTROL_MS });
  await live();
  if (!(await broker.supportCheckCodeTools()).ok) fail('DOCKER_SUPPORT');
  const ledger = await createOfflineCodeToolsSettlement(attemptPath, scope, input.rootBudget);
  const evidence = createGoalPaidToolEvidence(join(attemptPath, 'evidence'), scope);
  const binding = createLiveCodeToolsBinding({ planSha256: plan.planSha256, profile: plan.profile, spec }, envelope,
    codeToolsLiveModel(plan, input.lane));
  let summary: CodeToolsSummary;
  try {
    summary = await runReleasedWorkflowGoalCodeTools(plan, { spec, binding, scope, viewedUsed: input.viewedUsed, deadline: input.deadline,
      signal: input.signal, ledger, evidence, disclose, mayStart: live,
      openRole: frame => broker.openRole({ trialId: plan.trialId, actor: frame.role, toolSlots: frame.toolSlots,
        input: staged, manifestSha256: plan.task.candidateManifestSha256 }) });
  } finally { evidence.close(); }
  if (summary.cleanupUnconfirmed) {
    failedEndpoints.add(input.docker.endpoint);
    await input.cleanupUnconfirmed?.();
  }
  return summary;
}
function privateParent(path: string) {
  const s = lstatSync(path);
  if (realpathSync(path) !== path || !s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o022) !== 0) fail('CUSTODY_PARENT');
}
