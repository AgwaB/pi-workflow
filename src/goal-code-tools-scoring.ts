// Offline, DATA-only handoff to a separately qualified 07h bridge. No Docker, subprocess, network,
// legacy-run mutation, extractor/scorer implementation or model code execution in this module.
import { goalPaidToolMaxTurns, goalPaidToolSha256, verifyGoalPaidToolEvidence, type GoalPaidToolBlob, type GoalPaidToolEvent,
  type GoalPaidToolOutcome, type GoalPaidToolPosition, type GoalPaidToolScope, type GoalPaidToolUsage } from './goal-paid-tool-evidence.js';

export const GOAL_CODE_TOOLS_07H_REFERENCE = Object.freeze({
  root: 'reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1',
  extractor: 'answer_format.py:extract_final_text', validator: 'run.py:validate_answer',
  adapter: 'scoring.py:score_answer', scorer: 'runtime/scorer/score.py:run', contract: 'single-json-fence-v1',
});
const hex = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const count = (n: unknown, max: number, min = 0): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
const sameBlob = (a: GoalPaidToolBlob, b: GoalPaidToolBlob) => a.bytes === b.bytes && a.sha256 === b.sha256;
const sameUsage = (a: GoalPaidToolUsage, b: GoalPaidToolUsage) => a.input === b.input && a.output === b.output
  && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;

type Known = Extract<Extract<GoalPaidToolEvent, { kind: 'model-end' }>, { disposition: 'known' }>;
type ToolCall = Extract<Known['output'], { kind: 'tool-call' }>;
type ToolIntent = Extract<GoalPaidToolEvent, { kind: 'tool-intent' }>;
type ToolEnd = Extract<GoalPaidToolEvent, { kind: 'tool-end' }>;
type Cleanup = Extract<GoalPaidToolEvent, { kind: 'role-cleanup' }>;
/** Independent settled paid ledger projection, NOT copied from goal-paid-tools-v1. */
export interface GoalCodeToolsLedgerReceipt extends GoalPaidToolPosition {
  readonly contextSha256: string; readonly receipt: GoalPaidToolBlob; readonly usage: GoalPaidToolUsage;
  readonly response: GoalPaidToolBlob; readonly callId: string | null; readonly stopReason: 'stop' | 'toolUse';
}
export interface GoalCodeToolsEvidencePointer {
  /** Independently resolved and verified against the attempt's sealed run/shard/capture/plan/consent. */
  readonly path: string; readonly scope: GoalPaidToolScope; readonly sealSha256: string;
  readonly final: GoalPaidToolPosition & { readonly text: GoalPaidToolBlob } | null;
  readonly receipts: readonly GoalCodeToolsLedgerReceipt[];
  readonly cleanup: readonly Cleanup[];
}
export interface GoalCodeToolsTranscriptCheck {
  readonly contextFormatSha256: string;
  /** Re-materialize/inspect the approved, exact provider-facing serialization and compare EVERY byte.
   * Prompt derives from the independently sealed plan, the supplied bytes are data only. */
  checkContext(input: GoalPaidToolPosition & { readonly scope: GoalPaidToolScope; readonly actual: Uint8Array;
    readonly toolsEnabled: boolean; readonly handoffs: readonly { readonly role: string; readonly text: Uint8Array }[];
    readonly history: readonly { readonly callId: string; readonly assistant: Uint8Array; readonly result: Uint8Array }[] }): boolean;
  /** Validate the allowed assistant envelope/arguments/command and expected exact result framing;
   * e.g. never let a toolResult name a foreign callId or say a prefix is complete. Must not execute anything. */
  checkTool(input: { readonly scope: GoalPaidToolScope; readonly intent: ToolIntent; readonly terminal: ToolEnd;
    readonly assistant: Uint8Array; readonly arguments: Uint8Array; readonly command: Uint8Array | null;
    readonly result: Uint8Array; readonly stdout: Uint8Array | null; readonly stderr: Uint8Array | null }): boolean;
}

export type GoalCodeToolsCollection =
  | { readonly status: 'evidence-mismatch' }
  | { readonly status: 'unscored'; readonly outcome: Exclude<GoalPaidToolOutcome['kind'], 'complete'> }
  | { readonly status: 'collected'; readonly text: string; readonly finalSha256: string; readonly scope: GoalPaidToolScope;
      readonly modelTurns: number; readonly toolSlots: number };
const MISMATCH = Object.freeze({ status: 'evidence-mismatch' as const });
const samePosition = (a: GoalPaidToolPosition, b: GoalPaidToolPosition) => a.frame === b.frame && a.role === b.role && a.turn === b.turn && a.requestId === b.requestId;

/** Internal custody only. The collected text is not a public report, and never a request source. */
export function collectGoalCodeToolsAnswer(pointer: GoalCodeToolsEvidencePointer, codec: GoalCodeToolsTranscriptCheck): GoalCodeToolsCollection {
  try {
    if (!hex(pointer.sealSha256) || codec.contextFormatSha256 !== pointer.scope.contextFormatSha256) return MISMATCH;
    const checked = verifyGoalPaidToolEvidence(pointer.path, pointer.scope, pointer.sealSha256);
    if (checked.kind !== 'sealed') return MISMATCH; // An independent pointer must never reference pending evidence.
    const { seal, events, readBlob } = checked;
    if (seal.outcome.kind !== 'complete') return pointer.final === null ? { status: 'unscored', outcome: seal.outcome.kind } : MISMATCH;
    if (!pointer.final || !seal.final || !samePosition(pointer.final, seal.final) || !sameBlob(pointer.final.text, seal.final.text)
      || !Array.isArray(pointer.receipts) || pointer.receipts.length > goalPaidToolMaxTurns(pointer.scope) || !Array.isArray(pointer.cleanup) || pointer.cleanup.length > 4) return MISMATCH;
    const texts = new Map<string, GoalPaidToolBlob>();
    const history: { callId: string; assistant: GoalPaidToolBlob; result: GoalPaidToolBlob }[] = [];
    let inFrame = -1, receiptAt = 0, cleanupAt = 0, tools = 0;
    let tool: ToolCall | undefined, intent: ToolIntent | undefined;
    for (const e of events) {
      if (e.frame !== inFrame) { inFrame = e.frame; history.length = 0; }
      switch (e.kind) {
        case 'model-intent': {
          const { frame, role, turn, requestId, toolsEnabled } = e;
          const handoffs = pointer.scope.frames[frame]!.handoffsFrom.map(role => ({ role, text: readBlob(texts.get(role)!) }));
          if (codec.checkContext({ frame, role, turn, requestId, toolsEnabled, scope: pointer.scope, actual: readBlob(e.context), handoffs,
            history: history.map(x => ({ callId: x.callId, assistant: readBlob(x.assistant), result: readBlob(x.result) })) }) !== true) return MISMATCH;
          break;
        }
        case 'model-end': {
          if (e.disposition !== 'known' || (e.output.kind !== 'text' && e.output.kind !== 'tool-call')) return MISMATCH;
          const expected = pointer.receipts[receiptAt++];
          if (!expected || !samePosition(expected, e) || expected.contextSha256 !== e.contextSha256 || !sameBlob(expected.receipt, e.receipt)
            || !sameUsage(expected.usage, e.usage) || expected.stopReason !== e.stopReason
            || expected.callId !== (e.output.kind === 'tool-call' ? e.output.callId : null)
            || !sameBlob(expected.response, e.output.kind === 'text' ? e.output.text : e.output.assistant)) return MISMATCH;
          if (e.output.kind === 'text') texts.set(e.role, e.output.text); else tool = e.output;
          break;
        }
        case 'tool-intent': intent = e; break;
        case 'tool-end': {
          if (!tool || !intent || (e.disposition !== 'ran' && e.disposition !== 'rejected') || !e.result) return MISMATCH;
          if (codec.checkTool({ scope: pointer.scope, intent, terminal: e, assistant: readBlob(tool.assistant), arguments: readBlob(intent.arguments),
            command: intent.command ? readBlob(intent.command) : null, result: readBlob(e.result),
            stdout: e.disposition === 'ran' ? readBlob(e.stdout.prefix) : null, stderr: e.disposition === 'ran' ? readBlob(e.stderr.prefix) : null }) !== true) return MISMATCH;
          history.push({ callId: e.callId, assistant: tool.assistant, result: e.result });
          intent = tool = undefined; tools++;
          break;
        }
        case 'role-cleanup': {
          const expected = pointer.cleanup[cleanupAt++];
          if (!expected || expected.kind !== 'role-cleanup' || e.frame !== expected.frame || e.role !== expected.role || e.nonce !== expected.nonce
            || e.containerId !== expected.containerId || e.disposition !== expected.disposition || e.disposition !== 'confirmed') return MISMATCH;
          break;
        }
      }
    }
    if (receiptAt !== pointer.receipts.length || cleanupAt !== pointer.cleanup.length) return MISMATCH;
    // Recheck the complete store after external codec calls before yielding the final bytes.
    if (verifyGoalPaidToolEvidence(pointer.path, pointer.scope, pointer.sealSha256).kind !== 'sealed') return MISMATCH;
    return { status: 'collected', text: readBlob(seal.final.text).toString('utf8'), finalSha256: seal.final.text.sha256,
      scope: pointer.scope, modelTurns: receiptAt, toolSlots: tools };
  } catch { return MISMATCH; }
}

/** These digests refer to independently sealed offline assets. No model-controlled paths or image tags. */
export interface GoalCodeToolsScoringPlan {
  readonly schema: 'goal-code-tools-07h-scoring-v1';
  readonly packetPlanSha256: string; readonly manifestSha256: string; readonly answerSchemaSha256: string;
  /** Bundle includes the exact extractor, validator, scoring.py, score.py and launch-gated bridge. */
  readonly bridgeSha256: string; readonly buildSha256: string; readonly imageSha256: string; readonly rulesSha256: string;
  readonly maxAnswerBytes: number; readonly maxFindings: number; readonly maxReproBytes: number;
  readonly maxExecutions: number; readonly maxWallMs: number; readonly timeoutSeconds: number;
  readonly approvals: readonly { readonly reproSha256: string; readonly decision: 'approved-nonsecurity' | 'out-of-scope' }[];
  readonly finalSha256: string;
}
const planKeys = 'schema packetPlanSha256 manifestSha256 answerSchemaSha256 bridgeSha256 buildSha256 imageSha256 rulesSha256 maxAnswerBytes maxFindings maxReproBytes maxExecutions maxWallMs timeoutSeconds approvals finalSha256'.split(' ');
const exactKeys = (v: object, keys: readonly string[]) => v && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
export function goalCodeToolsScoringPlanSha256(p: GoalCodeToolsScoringPlan): string {
  if (!exactKeys(p, planKeys) || p.schema !== 'goal-code-tools-07h-scoring-v1' || ![p.packetPlanSha256, p.manifestSha256, p.answerSchemaSha256,
    p.bridgeSha256, p.buildSha256, p.imageSha256, p.rulesSha256, p.finalSha256].every(hex)
    || !count(p.maxAnswerBytes, 512 * 1024, 1) || !count(p.maxFindings, 25) || !count(p.maxReproBytes, 16_384, 1)
    || !count(p.maxExecutions, 25 * 3 * 128) || !count(p.maxWallMs, 24 * 60 * 60 * 1000, 1) || !count(p.timeoutSeconds, 20, 1)
    || !Array.isArray(p.approvals) || p.approvals.length > p.maxFindings) throw new Error('07h-scoring-plan');
  let last = '';
  const approvals = p.approvals.map(a => {
    if (!exactKeys(a, ['reproSha256', 'decision']) || !hex(a.reproSha256) || a.reproSha256 <= last
      || !['approved-nonsecurity', 'out-of-scope'].includes(a.decision)) throw new Error('07h-scoring-plan');
    last = a.reproSha256;
    return [a.reproSha256, a.decision];
  });
  return goalPaidToolSha256(JSON.stringify([p.schema, p.packetPlanSha256, p.manifestSha256, p.answerSchemaSha256,
    p.bridgeSha256, p.buildSha256, p.imageSha256, p.rulesSha256, p.finalSha256, p.maxAnswerBytes, p.maxFindings,
    p.maxReproBytes, p.maxExecutions, p.maxWallMs, p.timeoutSeconds, approvals]));
}
export interface GoalCodeTools07hBridge {
  readonly bridgeSha256: string;
  /** Reuse the pinned official extractor AND strict 07h validator. No repair, execution, or paid judge. */
  extract(input: { readonly raw: string; readonly schemaSha256: string }): Promise<{
    readonly valid: boolean; readonly strictRaw: boolean; readonly payload: string | null }>;
  /** Conservative upper bound of planned launches including all controls, majority votes, retries (zero), etc.
   * No execution at sizing time. Omit/NaN on uncertainty so the adapter fails closed. */
  maximumExecutions(input: { readonly buildSha256: string; readonly rulesSha256: string; readonly findings: number; readonly runs: 3 }): number;
  scoreAnswer(input: Readonly<{ readonly payload: string; readonly payloadSha256: string;
    readonly approvedReproSha256: readonly string[]; readonly buildSha256: string; readonly imageSha256: string; readonly rulesSha256: string;
    readonly maxReproBytes: number; readonly maxExecutions: number; readonly maxWallMs: number; readonly timeoutSeconds: number;
    readonly runs: 3; readonly jobs: 1 }>): Promise<{ readonly resultSha256: string; readonly executionCount: number;
      readonly primary: number; readonly precision: number | null }>;
}
export type GoalCodeToolsScore =
  | Exclude<GoalCodeToolsCollection, { status: 'collected' }>
  | { readonly status: 'approval-mismatch' | 'scoring-infra' | 'scoring-cap' }
  | { readonly status: 'answer-invalid' | 'review-pending' | 'out-of-scope'; readonly finalSha256: string; readonly strictRaw: boolean }
  | { readonly status: 'scored'; readonly finalSha256: string; readonly strictRaw: boolean; readonly resultSha256: string;
      readonly primary: number; readonly precision: number | null; readonly executionCount: number };

/** Admit only a complete trace and a separately pinned post-hoc plan. The bridge must enforce digest/launch/
 * wall limits independently inside the isolated scheduler; this skeleton has no in-process fallback. */
export async function scoreGoalCodeToolsAnswer(pointer: GoalCodeToolsEvidencePointer, codec: GoalCodeToolsTranscriptCheck,
  scoringPlan: GoalCodeToolsScoringPlan, expectedScoringPlanSha256: string, bridge: GoalCodeTools07hBridge): Promise<GoalCodeToolsScore> {
  const answer = collectGoalCodeToolsAnswer(pointer, codec);
  if (answer.status !== 'collected') return answer;
  const { finalSha256 } = answer;
  let plan: GoalCodeToolsScoringPlan;
  try {
    if (!Array.isArray(scoringPlan.approvals) || scoringPlan.approvals.length > 25) return { status: 'approval-mismatch' };
    plan = { ...scoringPlan, approvals: [...scoringPlan.approvals].map(a => ({ ...a })) };
    if (!hex(expectedScoringPlanSha256) || goalCodeToolsScoringPlanSha256(plan) !== expectedScoringPlanSha256
      || plan.bridgeSha256 !== bridge.bridgeSha256 || plan.packetPlanSha256 !== answer.scope.planSha256
      || plan.manifestSha256 !== answer.scope.manifestSha256 || plan.answerSchemaSha256 !== answer.scope.answerSchemaSha256
      || plan.finalSha256 !== finalSha256) return { status: 'approval-mismatch' };
  } catch { return { status: 'approval-mismatch' }; }
  if (Buffer.byteLength(answer.text) > plan.maxAnswerBytes) return { status: 'scoring-cap' };
  try {
    const { valid, strictRaw, payload } = await bridge.extract({ raw: answer.text, schemaSha256: plan.answerSchemaSha256 });
    if (typeof strictRaw !== 'boolean' || typeof valid !== 'boolean') return { status: 'scoring-infra' };
    const summary = { finalSha256, strictRaw };
    if (!valid) return { status: 'answer-invalid', ...summary };
    if (typeof payload !== 'string' || Buffer.from(payload).toString('utf8') !== payload) return { status: 'scoring-infra' };
    if (Buffer.byteLength(payload) > plan.maxAnswerBytes) return { status: 'scoring-cap' };
    // Only the approval boundary is parsed here. Quality/validity stay with the official bridge/strict validator.
    const findings: unknown = JSON.parse(payload)?.findings;
    if (!Array.isArray(findings)) return { status: 'scoring-infra' };
    if (findings.length > plan.maxFindings) return { status: 'scoring-cap' };
    const digests = new Set<string>();
    for (const f of findings) {
      if (!f || typeof f.repro !== 'string' || Buffer.from(f.repro).toString('utf8') !== f.repro) return { status: 'scoring-infra' };
      if (!Buffer.byteLength(f.repro) || Buffer.byteLength(f.repro) > plan.maxReproBytes) return { status: 'scoring-cap' };
      digests.add(goalPaidToolSha256(f.repro));
    }
    const decisions = new Map(plan.approvals.map(a => [a.reproSha256, a.decision]));
    if ([...digests].some(d => decisions.get(d) === 'out-of-scope')) return { status: 'out-of-scope', ...summary };
    if ([...digests].some(d => decisions.get(d) !== 'approved-nonsecurity')) return { status: 'review-pending', ...summary };
    const { buildSha256, imageSha256, rulesSha256, maxReproBytes, maxExecutions, maxWallMs, timeoutSeconds } = plan;
    const worst = bridge.maximumExecutions({ buildSha256, rulesSha256, findings: findings.length, runs: 3 });
    if (!count(worst, Number.MAX_SAFE_INTEGER, 3 * findings.length)) return { status: 'scoring-infra' };
    if (worst > maxExecutions || worst * timeoutSeconds * 1000 > maxWallMs) return { status: 'scoring-cap' };
    const { resultSha256, executionCount, primary, precision } = await bridge.scoreAnswer(Object.freeze({ payload,
      payloadSha256: goalPaidToolSha256(payload), approvedReproSha256: Object.freeze([...digests].sort()),
      buildSha256, imageSha256, rulesSha256, maxReproBytes, maxExecutions: worst, maxWallMs, timeoutSeconds, runs: 3, jobs: 1 }));
    const ratio = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
    if (!hex(resultSha256) || !count(executionCount, worst) || !ratio(primary) || (precision !== null && !ratio(precision))) return { status: 'scoring-infra' };
    return { status: 'scored', ...summary, resultSha256, executionCount, primary, precision };
  } catch { return { status: 'scoring-infra' }; }
}

/** Summaries only. Missingness and invalid-as-zero vs valid-only denominators are separate. No ranking on partial data. */
export function summarizeGoalCodeToolsScores(rows: readonly GoalCodeToolsScore[]) {
  const statuses: Record<string, number> = {};
  let scored = 0, invalid = 0, sum = 0;
  for (const row of rows) {
    const key = row.status === 'unscored' ? row.outcome : row.status;
    statuses[key] = (statuses[key] ?? 0) + 1;
    if (row.status === 'scored') { sum += row.primary; scored++; }
    else if (row.status === 'answer-invalid') invalid++;
  }
  return { total: rows.length, statuses, scoredDenominator: scored, invalidAsZeroDenominator: scored + invalid,
    scoredMean: scored ? sum / scored : null, invalidAsZeroMean: scored + invalid ? sum / (scored + invalid) : null,
    headlineEligible: rows.length > 0 && scored > 0 && scored + invalid === rows.length };
}