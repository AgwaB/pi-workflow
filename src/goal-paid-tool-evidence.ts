import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, opendirSync, readSync,
  realpathSync, renameSync, writeFileSync, type BigIntStats } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { CODE_TOOLS_B30_STORE_BYTES, CODE_TOOLS_B100_STORE_BYTES } from './goal-execution-code-tools-contract.js';
import { SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES, SCIENCE_CODE_TOOLS_RETENTION_RULE, isScienceCodeToolsProtocol, isScienceShardBinding, scienceCodeToolsRoles, scienceCodeToolsSlots,
  type ScienceCodeToolsLimits, type ScienceCodeToolsPlan, type ScienceShardBinding } from './goal-execution-science-request-plan.js';

export const GOAL_PAID_TOOL_RETENTION = SCIENCE_CODE_TOOLS_RETENTION_RULE;
const KiB = 1024, META = 32 * KiB;
// Two model events per command or final answer; two tool events per command; one cleanup per role.
const maxEvents = (scope: GoalPaidToolScope) => 4 * scienceCodeToolsSlots(scope.limits) + 3 * scope.frames.length;
const HEADER = 'header.json', SEAL = 'seal.json', TEMP = '.pending';
const HEX = /^[0-9a-f]{64}$/;
export const goalPaidToolSha256 = (v: Uint8Array | string): string => createHash('sha256').update(v).digest('hex');

/** Hash of policy text binds reader ACL, retention/deletion and backup rules. Epoch milliseconds; no automatic deletion. */
export interface GoalPaidToolRetention { readonly schema: typeof GOAL_PAID_TOOL_RETENTION; readonly policySha256: string;
  readonly expiresAtMs: number; readonly maxStoreBytes: number }
export interface GoalPaidToolCustody {
  readonly runId: string; readonly attemptId: string; readonly operationId: string; readonly generation: number;
  readonly captureSha256: string; readonly consentSha256: string; readonly profileSha256: string;
  readonly imageSha256: string; readonly toolSchemaSha256: string; readonly contextFormatSha256: string;
  readonly retention: GoalPaidToolRetention;
}
export const goalPaidToolMaxTurns = (scope: GoalPaidToolScope) => scienceCodeToolsSlots(scope.limits) + scope.frames.length;

/** Derived from a verified v2 plan and independent host custody, not from answer/tool bytes or the stored header. */
export interface GoalPaidToolScope extends GoalPaidToolCustody {
  readonly shard: ScienceShardBinding; readonly planSha256: string; readonly trialId: string;
  readonly manifestSha256: string; readonly answerSchemaSha256: string;
  readonly frames: readonly { readonly role: string; readonly toolSlots: number; readonly handoffsFrom: readonly string[] }[];
  readonly limits: ScienceCodeToolsLimits;
}
export function goalPaidToolScope(plan: ScienceCodeToolsPlan, custody: GoalPaidToolCustody): GoalPaidToolScope {
  check(plan.schema === 'science-request-plan-v2' && isScienceCodeToolsProtocol(plan) && isScienceShardBinding(plan.shard));
  const frames = scienceCodeToolsRoles(plan.structure, plan.limits).map(({ role, toolSlots, handoffsFrom }) => ({ role, toolSlots, handoffsFrom }));
  check(plan.finalRole === frames.at(-1)?.role && plan.frames.length === frames.length && frames.every((f, i) => {
    const p = plan.frames[i]!;
    return p.index === i && p.role === f.role && p.toolSlots === f.toolSlots && p.maxModelTurns === f.toolSlots + 1
      && json(p.handoffsFrom) === json(f.handoffsFrom) && json(p.limits) === json(plan.limits);
  }));
  const expected = { ...custody, shard: plan.shard, planSha256: plan.planSha256, trialId: plan.trialId,
    manifestSha256: plan.task.candidateManifestSha256, answerSchemaSha256: plan.task.answerSchemaSha256, frames, limits: plan.limits };
  validateScope(expected);
  return snapshot(expected);
}

export interface GoalPaidToolBlob { readonly sha256: string; readonly bytes: number }
export interface GoalPaidToolUsage { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number }
export interface GoalPaidToolPosition { readonly frame: number; readonly role: string; readonly turn: number; readonly requestId: string }
export interface GoalPaidToolSlot extends GoalPaidToolPosition { readonly slot: number; readonly callId: string }
export interface GoalPaidToolStream { readonly prefix: GoalPaidToolBlob; readonly observedBytesAtLeast: number;
  readonly truncated: boolean; readonly complete: boolean }
export type GoalPaidToolFormat = 'length' | 'empty-text' | 'tool-envelope' | 'tool-quota' | 'context-cap' | 'handoff-cap' | 'output-cap';
type ModelOutput =
  | { readonly kind: 'text'; readonly text: GoalPaidToolBlob }
  | { readonly kind: 'tool-call'; readonly callId: string; readonly assistant: GoalPaidToolBlob; readonly arguments: GoalPaidToolBlob }
  | { readonly kind: 'format-failure'; readonly cause: GoalPaidToolFormat; readonly response: GoalPaidToolStream | null }
  | { readonly kind: 'provider-refusal' };
type ModelEnd =
  | { readonly disposition: 'known'; readonly receipt: GoalPaidToolBlob; readonly contextSha256: string;
      readonly usage: GoalPaidToolUsage; readonly stopReason: 'stop' | 'toolUse' | 'length' | 'refusal' | 'other'; readonly output: ModelOutput }
  | { readonly disposition: 'not-dispatched'; readonly cause: 'pre-send' | 'stopped' | 'deadline' }
  | { readonly disposition: 'unknown'; readonly cause: 'transport' | 'ack' | 'usage' | 'reservation' | 'unclassified'; readonly receipt: GoalPaidToolBlob | null };
type ToolEnd =
  | { readonly disposition: 'ran'; readonly outcome: 'exit' | 'timeout' | 'timeout-or-kill' | 'output-limit' | 'oom';
      readonly exitCode: number | null; readonly signal: 'SIGKILL' | 'SIGTERM' | null; readonly elapsedMs: number;
      readonly stdout: GoalPaidToolStream; readonly stderr: GoalPaidToolStream; readonly result: GoalPaidToolBlob | null }
  | { readonly disposition: 'rejected'; readonly cause: 'invalid-command'; readonly result: GoalPaidToolBlob | null }
  | { readonly disposition: 'not-dispatched'; readonly cause: 'stopped' | 'deadline' | 'grant' | 'input-drift' }
  | { readonly disposition: 'failed' | 'uncertain'; readonly cause: 'setup' | 'input-drift' | 'cancelled' | 'exec-unconfirmed' | 'broker-uncertain' };
export type GoalPaidToolEvent =
  | ({ readonly kind: 'model-intent'; readonly context: GoalPaidToolBlob; readonly toolsEnabled: boolean } & GoalPaidToolPosition)
  | ({ readonly kind: 'model-end' } & GoalPaidToolPosition & ModelEnd)
  | ({ readonly kind: 'tool-intent'; readonly arguments: GoalPaidToolBlob; readonly command: GoalPaidToolBlob | null;
       readonly nonce: string } & GoalPaidToolSlot)
  | ({ readonly kind: 'tool-end' } & GoalPaidToolSlot & ToolEnd)
  | { readonly kind: 'role-cleanup'; readonly frame: number; readonly role: string; readonly nonce: string;
      readonly containerId: string | null; readonly disposition: 'confirmed' | 'uncertain' };
export interface GoalPaidToolBlobInput { readonly ref: GoalPaidToolBlob; readonly data: Uint8Array }
export function goalPaidToolBlob(bytes: Uint8Array): GoalPaidToolBlobInput {
  return makeBlob(bytes, 512 * KiB);
}
/** Only model-intent context may use the expanded bound; event validation also applies the sealed plan's cap. */
export function goalPaidToolContextBlob(bytes: Uint8Array): GoalPaidToolBlobInput {
  return makeBlob(bytes, SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES);
}
function makeBlob(bytes: Uint8Array, cap: number): GoalPaidToolBlobInput {
  check(bytes instanceof Uint8Array && bytes.byteLength <= cap, 'cap');
  const data = Buffer.from(bytes);
  return { ref: Object.freeze({ sha256: goalPaidToolSha256(data), bytes: data.byteLength }), data };
}
export type GoalPaidToolOutcome =
  | { readonly kind: 'complete' | 'provider-refusal' | 'unknown' | 'not-dispatched' }
  | { readonly kind: 'format-failure'; readonly cause: GoalPaidToolFormat }
  | { readonly kind: 'stopped'; readonly cause: 'pause-stop-retire' | 'deadline' | 'grant' }
  | { readonly kind: 'uncertain'; readonly cause: 'cleanup' | 'local-effect' | 'evidence-io' | 'quarantined' | 'input-drift' };
export type GoalPaidToolPendingEffect = 'model-terminal' | 'tool-terminal' | 'role-cleanup' | null;
interface Entry { readonly seq: number; readonly prevSha256: string; readonly event: GoalPaidToolEvent; readonly sha256: string }
interface SealBody { readonly scopeSha256: string; readonly headSha256: string; readonly count: number; readonly outcome: GoalPaidToolOutcome;
  readonly final: (GoalPaidToolPosition & { readonly text: GoalPaidToolBlob }) | null; readonly pendingEffect: GoalPaidToolPendingEffect }
export interface GoalPaidToolSeal extends SealBody { readonly sha256: string }
export type GoalPaidToolVerification =
  | { readonly kind: 'mismatch'; readonly reason: GoalPaidToolEvidenceError['code'] }
  | { readonly kind: 'pending'; readonly pendingEffect: GoalPaidToolPendingEffect; readonly eventCount: number; readonly headSha256: string | null }
  | { readonly kind: 'sealed'; readonly seal: GoalPaidToolSeal; readonly events: readonly GoalPaidToolEvent[];
      /** Internal custody reader; all references are from verified entries. Never pass this to UI. */
      readBlob(ref: GoalPaidToolBlob): Buffer };
export interface GoalPaidToolWriter {
  append(event: GoalPaidToolEvent, blobs?: readonly GoalPaidToolBlobInput[]): string;
  seal(outcome: GoalPaidToolOutcome): GoalPaidToolSeal;
  /** Releases local handles; never resumes writing an existing attempt. */
  close(): void;
}

export class GoalPaidToolEvidenceError extends Error {
  constructor(readonly code: 'schema' | 'state' | 'integrity' | 'custody' | 'cap' | 'io' | 'pointer') {
    super(`goal-paid-tools-v1:${code}`);
  }
}
function check(v: unknown, code: GoalPaidToolEvidenceError['code'] = 'schema'): asserts v {
  if (!v) throw new GoalPaidToolEvidenceError(code);
}
const safeError = (e: unknown) => e instanceof GoalPaidToolEvidenceError ? e : new GoalPaidToolEvidenceError('io');
const num = (v: unknown, max = Number.MAX_SAFE_INTEGER, min = 0): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const hex = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);
const nonce = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_.\/#-]{0,223}$/.test(v);
const callId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_.\/-]{0,159}$/.test(v);
const role = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z-]{0,31}$/.test(v);
function fields(v: unknown, keys: string): void {
  const parts = keys.split(' ');
  check(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === parts.length && parts.every(k => Object.hasOwn(v, k)));
}
const one = (v: unknown, ...list: readonly string[]) => typeof v === 'string' && list.includes(v);
const format = (v: unknown) => one(v, 'length', 'empty-text', 'tool-envelope', 'tool-quota', 'context-cap', 'handoff-cap', 'output-cap');

// Canonical metadata (strict JSON, keys sorted, depth and fanout bounded before encoding). No raw payload in metadata.
function json(v: unknown, depth = 0): string {
  check(depth < 12);
  if (v === null || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'string') { check(v.length <= 512); return JSON.stringify(v); }
  if (typeof v === 'number') { check(Number.isSafeInteger(v)); return JSON.stringify(v); }
  if (Array.isArray(v)) { check(v.length <= 8); return `[${[...v].map(x => json(x, depth + 1)).join(',')}]`; }
  check(v && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null));
  const keys = Object.keys(v).sort();
  check(keys.length <= 32 && keys.every(k => k.length <= 64));
  return `{${keys.map(k => `${JSON.stringify(k)}:${json((v as Record<string, unknown>)[k], depth + 1)}`).join(',')}}`;
}
function freeze<T>(v: T): T {
  if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); }
  return v;
}
function snapshot<T>(v: T): T { return freeze(JSON.parse(json(v)) as T); }
const encoded = (v: unknown) => Buffer.from(`${json(v)}\n`);
const hashJson = (v: unknown) => goalPaidToolSha256(encoded(v));
function parse<T>(bytes: Buffer): T {
  let v: T;
  try { v = JSON.parse(bytes.toString('utf8')); } catch { throw new GoalPaidToolEvidenceError('integrity'); }
  check(encoded(v).equals(bytes), 'integrity');
  return freeze(v);
}
function validateScope(v: GoalPaidToolScope): void {
  fields(v, 'runId attemptId operationId generation captureSha256 consentSha256 profileSha256 imageSha256 toolSchemaSha256 contextFormatSha256 retention shard planSha256 trialId manifestSha256 answerSchemaSha256 frames limits');
  check(id(v.runId) && id(v.attemptId) && id(v.operationId) && id(v.trialId) && num(v.generation));
  check([v.captureSha256, v.consentSha256, v.profileSha256, v.imageSha256, v.toolSchemaSha256, v.contextFormatSha256,
    v.planSha256, v.manifestSha256, v.answerSchemaSha256].every(hex));
  fields(v.shard, 'tableId tableSha256 index count repetition');
  check(isScienceShardBinding(v.shard) && v.trialId.endsWith(`#r${v.shard.repetition}`));
  fields(v.retention, 'schema policySha256 expiresAtMs maxStoreBytes');
  check(v.retention.schema === GOAL_PAID_TOOL_RETENTION && hex(v.retention.policySha256)
    && num(v.retention.expiresAtMs, Number.MAX_SAFE_INTEGER, 1)
    && num(v.retention.maxStoreBytes, v.limits?.toolBudget === 100 ? CODE_TOOLS_B100_STORE_BYTES : CODE_TOOLS_B30_STORE_BYTES, 2 * META));
  check(isScienceCodeToolsProtocol({ kind: 'code-tools-v1', resultRule: 'code-tools-trial-terminal-v1', retentionRule: GOAL_PAID_TOOL_RETENTION, limits: v.limits }));
  check(Array.isArray(v.frames) && v.frames.length >= 1 && v.frames.length <= 4);
  for (const f of v.frames) fields(f, 'role toolSlots handoffsFrom');
  check((['S0', 'M0', 'FR', 'CP'] as const).some(structure => json(scienceCodeToolsRoles(structure, v.limits)
    .map(({ role, toolSlots, handoffsFrom }) => ({ role, toolSlots, handoffsFrom }))) === json(v.frames)));
}
export function goalPaidToolRequestId(scope: GoalPaidToolScope, frame: number, turn: number): string {
  check(num(frame, 3) && scope.frames[frame] && num(turn, scope.frames[frame].toolSlots));
  return `goal-code-${hashJson(scope)}-f${frame}-t${turn}`;
}

function blob(v: GoalPaidToolBlob, cap: number, list: GoalPaidToolBlob[], min = 0): void {
  fields(v, 'sha256 bytes');
  check(hex(v.sha256) && num(v.bytes));
  check(v.bytes <= cap && v.bytes >= min, 'cap');
  list.push(v);
}
function stream(v: GoalPaidToolStream, cap: number, list: GoalPaidToolBlob[], exited?: boolean): void {
  fields(v, 'prefix observedBytesAtLeast truncated complete');
  blob(v.prefix, cap, list);
  check(num(v.observedBytesAtLeast, Number.MAX_SAFE_INTEGER, v.prefix.bytes) && v.truncated === (v.observedBytesAtLeast > v.prefix.bytes)
    && typeof v.complete === 'boolean' && (!v.complete || !v.truncated)
    && (exited === undefined || v.complete === (exited && !v.truncated)));
}
const POS = 'frame role turn requestId', SLOT = `${POS} slot callId`;
function refs(e: GoalPaidToolEvent, l: ScienceCodeToolsLimits): GoalPaidToolBlob[] {
  const list: GoalPaidToolBlob[] = [];
  check(e && num(e.frame, 3) && role(e.role));
  if (e.kind !== 'role-cleanup') check(num(e.turn, scienceCodeToolsSlots(l)) && id(e.requestId));
  if (e.kind === 'tool-intent' || e.kind === 'tool-end') check(num(e.slot, scienceCodeToolsSlots(l) - 1) && callId(e.callId));
  switch (e.kind) {
    case 'model-intent':
      fields(e, `kind ${POS} context toolsEnabled`);
      blob(e.context, l.maxContextBytes, list, 1);
      check(typeof e.toolsEnabled === 'boolean');
      break;
    case 'model-end':
      if (e.disposition === 'unknown' || e.disposition === 'not-dispatched') {
        fields(e, `kind ${POS} disposition cause${e.disposition === 'unknown' ? ' receipt' : ''}`);
        if (e.disposition === 'unknown') {
          check(one(e.cause, 'transport', 'ack', 'usage', 'reservation', 'unclassified'));
          if (e.receipt !== null) blob(e.receipt, META, list, 1);
        } else check(one(e.cause, 'pre-send', 'stopped', 'deadline'));
        break;
      }
      check(e.disposition === 'known');
      fields(e, `kind ${POS} disposition receipt contextSha256 usage stopReason output`);
      blob(e.receipt, META, list, 1);
      check(hex(e.contextSha256) && one(e.stopReason, 'stop', 'toolUse', 'length', 'refusal', 'other'));
      fields(e.usage, 'input output cacheRead cacheWrite');
      check(Object.values(e.usage).every(n => num(n)));
      check(e.output && typeof e.output === 'object');
      if (e.output.kind === 'text' || e.output.kind === 'tool-call') check(e.usage.output <= l.maxOutputTokens, 'cap');
      switch (e.output.kind) {
        case 'text':
          fields(e.output, 'kind text'); check(e.stopReason === 'stop'); blob(e.output.text, l.maxRoleOutputBytes, list, 1); break;
        case 'tool-call':
          fields(e.output, 'kind callId assistant arguments'); check(e.stopReason === 'toolUse' && callId(e.output.callId));
          blob(e.output.assistant, l.maxAssistantToolBytes, list, 1); blob(e.output.arguments, l.maxAssistantToolBytes, list, 1); break;
        case 'format-failure':
          fields(e.output, 'kind cause response'); check(format(e.output.cause) && e.stopReason !== 'refusal'
            && (e.stopReason === 'length') === (e.output.cause === 'length'));
          if (e.output.response !== null) stream(e.output.response, l.maxRoleOutputBytes, list);
          break;
        case 'provider-refusal': fields(e.output, 'kind'); check(e.stopReason === 'refusal'); break;
        default: check(false);
      }
      break;
    case 'tool-intent':
      fields(e, `kind ${SLOT} arguments command nonce`);
      check(nonce(e.nonce)); blob(e.arguments, l.maxAssistantToolBytes, list, 1);
      if (e.command !== null) blob(e.command, 64 * KiB, list);
      break;
    case 'tool-end':
      switch (e.disposition) {
        case 'ran':
          fields(e, `kind ${SLOT} disposition outcome exitCode signal elapsedMs stdout stderr result`);
          check(one(e.outcome, 'exit', 'timeout', 'timeout-or-kill', 'output-limit', 'oom') && num(e.elapsedMs, 3_600_000));
          check(e.outcome === 'exit' ? num(e.exitCode, 255) && e.signal === null
            : e.exitCode === null && (e.signal === null || one(e.signal, 'SIGKILL', 'SIGTERM')));
          stream(e.stdout, 20 * KiB, list, e.outcome === 'exit'); stream(e.stderr, 4 * KiB, list, e.outcome === 'exit');
          if (e.result !== null) blob(e.result, l.maxToolResultBytes, list, 1);
          break;
        case 'rejected':
          fields(e, `kind ${SLOT} disposition cause result`); check(e.cause === 'invalid-command');
          if (e.result !== null) blob(e.result, l.maxToolResultBytes, list, 1);
          break;
        case 'not-dispatched':
          fields(e, `kind ${SLOT} disposition cause`); check(one(e.cause, 'stopped', 'deadline', 'grant', 'input-drift')); break;
        case 'failed': case 'uncertain':
          fields(e, `kind ${SLOT} disposition cause`); check(one(e.cause, 'setup', 'input-drift', 'cancelled', 'exec-unconfirmed', 'broker-uncertain')); break;
        default: check(false);
      }
      break;
    case 'role-cleanup':
      fields(e, 'kind frame role nonce containerId disposition');
      check(nonce(e.nonce) && (e.containerId === null || hex(e.containerId)) && one(e.disposition, 'confirmed', 'uncertain'));
      break;
    default: check(false);
  }
  return list;
}

class Trace {
  frame = 0;
  turn = 0;
  phase: 'request' | 'model-terminal' | 'tool-intent' | 'tool-terminal' | 'cleanup' | 'halt' = 'request';
  intent?: Extract<GoalPaidToolEvent, { kind: 'model-intent' }>;
  tool?: Extract<ModelOutput, { kind: 'tool-call' }>;
  command: GoalPaidToolBlob | null = null;
  roleNonce?: string;
  cleanup?: 'confirmed' | 'uncertain';
  closeBeforeNext = false;
  readonly seenCalls = new Set<string>();
  readonly seenReceipts = new Set<string>();
  readonly seenNonces = new Set<string>();
  readonly texts = new Map<string, GoalPaidToolBlob>();
  final: SealBody['final'] = null;
  failure?: GoalPaidToolOutcome;

  constructor(readonly scope: GoalPaidToolScope) {}
  get pendingEffect(): GoalPaidToolPendingEffect {
    if (this.phase === 'model-terminal' || this.phase === 'tool-terminal') return this.phase;
    return this.roleNonce && this.cleanup !== 'confirmed' ? 'role-cleanup' : null;
  }
  advance(): void {
    this.frame++; this.turn = 0; this.phase = 'request'; this.roleNonce = undefined; this.cleanup = undefined; this.closeBeforeNext = false;
  }
  apply(e: GoalPaidToolEvent): void {
    const f = this.scope.frames[this.frame];
    check(f && e.frame === this.frame && e.role === f.role, 'state');
    if (e.kind === 'role-cleanup') {
      check(this.roleNonce && this.roleNonce === e.nonce && !this.cleanup, 'state');
      this.cleanup = e.disposition;
      if (this.phase === 'cleanup' && this.cleanup === 'confirmed') this.advance();
      return;
    }
    check(e.turn === this.turn && e.requestId === goalPaidToolRequestId(this.scope, this.frame, this.turn), 'state');
    if (this.cleanup === 'uncertain') check(e.kind === 'model-end' || e.kind === 'tool-end', 'state');
    switch (e.kind) {
      case 'model-intent':
        check(this.phase === 'request' && this.turn <= f.toolSlots && (!this.closeBeforeNext || this.cleanup === 'confirmed')
          && (!e.toolsEnabled || (this.turn < f.toolSlots && !this.cleanup))
          && f.handoffsFrom.every(r => { const t = this.texts.get(r); return t && t.bytes <= this.scope.limits.maxHandoffBytesPerEdge; }), 'state');
        this.intent = e; this.phase = 'model-terminal'; break;
      case 'model-end':
        check(this.phase === 'model-terminal' && this.intent, 'state');
        if (e.disposition !== 'known') {
          this.failure = { kind: e.disposition }; this.phase = 'halt'; break;
        }
        check(this.intent.context.sha256 === e.contextSha256 && !this.seenReceipts.has(e.receipt.sha256), 'integrity');
        this.seenReceipts.add(e.receipt.sha256);
        switch (e.output.kind) {
          case 'text': {
            this.texts.set(e.role, e.output.text);
            if (this.frame === this.scope.frames.length - 1) {
              const { frame, role, turn, requestId } = e;
              this.final = { frame, role, turn, requestId, text: e.output.text };
            }
            if (this.roleNonce && this.cleanup !== 'confirmed') this.phase = 'cleanup'; else this.advance();
            break;
          }
          case 'tool-call':
            check(this.intent.toolsEnabled && !this.seenCalls.has(e.output.callId), 'state');
            this.seenCalls.add(e.output.callId); this.tool = e.output; this.phase = 'tool-intent'; break;
          case 'provider-refusal': this.failure = { kind: 'provider-refusal' }; this.phase = 'halt'; break;
          case 'format-failure': this.failure = { kind: 'format-failure', cause: e.output.cause }; this.phase = 'halt'; break;
        }
        break;
      case 'tool-intent':
        check(this.phase === 'tool-intent' && !this.cleanup && e.slot === this.turn && this.tool?.callId === e.callId
          && json(e.arguments) === json(this.tool.arguments), 'state');
        if (!this.roleNonce) {
          check(!this.seenNonces.has(e.nonce), 'state'); this.seenNonces.add(e.nonce); this.roleNonce = e.nonce;
        }
        check(this.roleNonce === e.nonce, 'state');
        this.command = e.command; this.phase = 'tool-terminal'; break;
      case 'tool-end':
        check(this.phase === 'tool-terminal' && e.slot === this.turn && e.callId === this.tool?.callId, 'state');
        if (e.disposition === 'ran' || e.disposition === 'rejected') {
          check((this.command !== null) === (e.disposition === 'ran'), 'state');
          this.closeBeforeNext = e.disposition === 'ran' && e.outcome !== 'exit';
          if (e.result === null) this.phase = 'halt'; else { this.phase = 'request'; this.turn++; }
        } else {
          this.phase = 'halt';
          if (e.disposition === 'failed' || e.disposition === 'uncertain') this.failure = { kind: 'uncertain', cause: 'local-effect' };
        }
        break;
    }
  }
  seal(outcome: GoalPaidToolOutcome, scopeSha256: string, headSha256: string, count: number): GoalPaidToolSeal {
    check(outcome && typeof outcome === 'object');
    const pendingEffect = this.pendingEffect;
    switch (outcome.kind) {
      case 'complete':
        fields(outcome, 'kind'); check(!this.failure && this.frame === this.scope.frames.length && this.final && !pendingEffect, 'state'); break;
      case 'unknown':
        fields(outcome, 'kind'); check(this.failure?.kind === 'unknown', 'state'); break;
      case 'provider-refusal': case 'not-dispatched':
        fields(outcome, 'kind'); check(!pendingEffect && this.failure?.kind === outcome.kind, 'state'); break;
      case 'format-failure':
        fields(outcome, 'kind cause'); check(!pendingEffect && format(outcome.cause) && (json(this.failure ?? null) === json(outcome)
          || (!this.failure && this.phase === 'request' && this.frame < this.scope.frames.length && one(outcome.cause, 'context-cap', 'handoff-cap'))), 'state');
        break;
      case 'stopped':
        fields(outcome, 'kind cause'); check(!pendingEffect && !this.failure && this.frame < this.scope.frames.length
          && !(this.phase === 'cleanup' && this.final) && one(outcome.cause, 'pause-stop-retire', 'deadline', 'grant'), 'state'); break;
      case 'uncertain':
        fields(outcome, 'kind cause'); check(this.failure?.kind !== 'unknown' && one(outcome.cause, 'cleanup', 'local-effect', 'evidence-io', 'quarantined', 'input-drift'), 'state'); break;
      default: check(false);
    }
    const body: SealBody = { scopeSha256, headSha256, count, outcome, pendingEffect, final: outcome.kind === 'complete' ? this.final : null };
    return freeze({ ...body, sha256: hashJson(body) });
  }
}

// No writer can reopen an attempt. A file is visible by its final name only after the temporary
// file is synced. Publication is followed by directory fsync before returning permission to proceed.
const names = { blob: (sha: string) => `blob-${sha}.bin`, event: (seq: number) => `event-${String(seq).padStart(3, '0')}.json` };
const uid = BigInt(process.getuid?.() ?? -1);
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const mode = (s: BigIntStats) => s.mode & 0o7777n;
const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid;
const stable = (a: BigIntStats, b: BigIntStats) => same(a, b) && a.nlink === b.nlink && a.size === b.size
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
function validatePath(path: string): void {
  check(isAbsolute(path) && normalize(path) === path && path !== dirname(path) && !/[\x00-\x1f\x7f]/.test(path), 'custody');
}
class Custody {
  readonly fd: number;
  readonly identity: BigIntStats;
  constructor(readonly path: string) {
    validatePath(path);
    check(realpathSync(path) === path, 'custody');
    this.fd = openSync(path, flags | constants.O_DIRECTORY);
    try {
      this.identity = fstatSync(this.fd, { bigint: true });
      check(this.identity.isDirectory() && this.identity.uid === uid && mode(this.identity) === 0o700n, 'custody');
      this.current();
    } catch (e) { closeSync(this.fd); throw e; }
  }
  current(): void {
    check(realpathSync(this.path) === this.path && same(this.identity, lstatSync(this.path, { bigint: true }))
      && same(this.identity, fstatSync(this.fd, { bigint: true })), 'custody');
  }
  close(): void { closeSync(this.fd); }
  stat(name: string, cap: number): BigIntStats {
    const s = lstatSync(join(this.path, name), { bigint: true });
    check(s.isFile() && s.uid === uid && mode(s) === 0o600n && s.nlink === 1n, 'custody');
    check(s.size <= BigInt(cap), 'cap');
    return s;
  }
  read(name: string, cap: number): Buffer {
    this.current();
    const before = this.stat(name, cap);
    const fd = openSync(join(this.path, name), flags);
    try {
      check(stable(before, fstatSync(fd, { bigint: true })), 'custody');
      const bytes = Buffer.alloc(Number(before.size));
      for (let offset = 0; offset < bytes.length;) {
        const got = readSync(fd, bytes, offset, bytes.length - offset, offset);
        check(got > 0, 'integrity'); offset += got;
      }
      check(stable(before, fstatSync(fd, { bigint: true })) && stable(before, this.stat(name, cap)), 'integrity');
      this.current();
      return bytes;
    } finally { closeSync(fd); }
  }
  publish(name: string, bytes: Buffer): void {
    this.current();
    const fd = openSync(join(this.path, TEMP), flags | constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    check(this.read(TEMP, bytes.length).equals(bytes), 'integrity');
    const target = join(this.path, name);
    check(lstatSync(target, { throwIfNoEntry: false }) === undefined, 'custody');
    renameSync(join(this.path, TEMP), target); // exclusive directory, one live writer, no external writes
    fsyncSync(this.fd);
    check(this.read(name, bytes.length).equals(bytes), 'integrity');
  }
  inventory(scope: GoalPaidToolScope): Map<string, number> {
    const budget = scope.retention.maxStoreBytes, maxFiles = maxEvents(scope) * 5 + 4;
    this.current();
    const dir = opendirSync(this.path);
    const files = new Map<string, number>();
    let total = 0;
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        const { name } = entry;
        check(files.size < maxFiles, 'cap');
        const bytes = name === TEMP || /^blob-[a-f0-9]{64}\.bin$/.test(name) ? Math.max(scope.limits.maxContextBytes, 512 * KiB)
          : name === HEADER || name === SEAL || /^event-\d{3}\.json$/.test(name) ? META : 0;
        check(bytes, 'integrity');
        const size = Number(this.stat(name, bytes).size);
        total += size; check(total <= budget, 'cap');
        files.set(name, size);
      }
    } finally { dir.closeSync(); }
    this.current();
    return files;
  }
}
const headerOf = (scope: GoalPaidToolScope) => {
  const body = { schema: GOAL_PAID_TOOL_RETENTION, scope };
  return { ...body, sha256: hashJson(body) };
};
function readBlob(root: Custody, ref: GoalPaidToolBlob): Buffer {
  const b = root.read(names.blob(ref.sha256), ref.bytes);
  check(b.length === ref.bytes && goalPaidToolSha256(b) === ref.sha256, 'integrity');
  return b;
}
const utf8 = (v: Buffer) => Buffer.from(v.toString('utf8')).equals(v);
function verifyContent(event: GoalPaidToolEvent, read: (ref: GoalPaidToolBlob) => Buffer): void {
  if (event.kind === 'model-end' && event.disposition === 'known' && event.output.kind === 'text') {
    check(utf8(read(event.output.text)), 'integrity');
  } else if (event.kind === 'tool-intent' && event.command !== null) {
    const bytes = read(event.command);
    check(utf8(bytes) && !bytes.includes(0), 'integrity');
  }
}
function scan(root: Custody, scope: GoalPaidToolScope, expectedSeal?: string, cleanPrefix = false): GoalPaidToolVerification {
  const files = root.inventory(scope), trace = new Trace(scope);
  const pending = (headSha256: string | null, eventCount: number): GoalPaidToolVerification => {
    check(!expectedSeal, 'pointer');
    return { kind: 'pending', pendingEffect: trace.pendingEffect, eventCount, headSha256 };
  };
  if (!files.delete(HEADER)) {
    check(files.size === 0 || (files.size === 1 && files.has(TEMP) && files.get(TEMP)! <= META), 'integrity');
    return pending(null, 0);
  }
  const header = headerOf(scope);
  check(encoded(header).equals(root.read(HEADER, META)), 'integrity');
  const scopeSha256 = header.sha256;
  let head = scopeSha256;
  const events: GoalPaidToolEvent[] = [];
  const known = new Map<string, number>();
  for (let seq = 0; files.delete(names.event(seq)); seq++) {
    check(seq < maxEvents(scope), 'cap');
    const entry = parse<Entry>(root.read(names.event(seq), META));
    fields(entry, 'seq prevSha256 event sha256');
    check(entry.seq === seq && entry.prevSha256 === head && entry.sha256 === hashJson({ seq, prevSha256: head, event: entry.event }), 'integrity');
    for (const ref of refs(entry.event, scope.limits)) {
      const seen = known.get(ref.sha256);
      if (seen !== undefined) check(seen === ref.bytes, 'integrity');
      else {
        check(files.delete(names.blob(ref.sha256)), 'integrity');
        readBlob(root, ref); known.set(ref.sha256, ref.bytes);
      }
    }
    verifyContent(entry.event, ref => readBlob(root, ref));
    trace.apply(entry.event);
    events.push(entry.event); head = entry.sha256;
  }
  if (files.delete(SEAL)) {
    check(files.size === 0, 'integrity');
    const raw = root.read(SEAL, META);
    const stored = parse<GoalPaidToolSeal>(raw);
    const seal = trace.seal(stored.outcome, scopeSha256, head, events.length);
    check(encoded(seal).equals(raw), 'integrity');
    check(!expectedSeal || expectedSeal === seal.sha256, 'pointer');
    return Object.freeze({ kind: 'sealed' as const, seal, events: Object.freeze(events), readBlob(ref: GoalPaidToolBlob) {
      check(hex(ref.sha256) && known.get(ref.sha256) === ref.bytes, 'integrity');
      const opened = new Custody(root.path);
      try {
        check(same(opened.identity, root.identity), 'custody');
        check(opened.read(SEAL, META).equals(raw), 'integrity');
        return readBlob(opened, ref);
      } finally { opened.close(); }
    } });
  }
  // A transaction may leave at most one pending file and the unpublished event's blobs.
  check(files.size <= (cleanPrefix ? 0 : 6), 'integrity');
  for (const [name, size] of files) {
    if (name === TEMP) continue;
    const match = /^blob-([a-f0-9]{64})\.bin$/.exec(name);
    check(match, 'integrity');
    readBlob(root, { sha256: match[1]!, bytes: size });
  }
  return pending(head, events.length);
}

/** Re-read a bounded private store. A seal hash from independent settlement custody is mandatory for scoring. */
export function verifyGoalPaidToolEvidence(path: string, expected: GoalPaidToolScope, expectedSeal?: string): GoalPaidToolVerification {
  try {
    validateScope(expected);
    check(expectedSeal === undefined || hex(expectedSeal), 'pointer');
    validatePath(path);
    const parent = new Custody(dirname(path));
    try {
      const root = new Custody(path);
      try {
        const result = scan(root, expected, expectedSeal);
        parent.current();
        return result;
      } finally { root.close(); }
    } finally { parent.close(); }
  } catch (e) { return { kind: 'mismatch', reason: safeError(e).code }; }
}

/** Parent must be an existing canonical 0700 directory in host custody. The attempt directory must not exist. */
export function createGoalPaidToolEvidence(path: string, expected: GoalPaidToolScope): GoalPaidToolWriter {
  let root: Custody | undefined;
  try {
    validatePath(path);
    validateScope(expected);
    const scope = snapshot(expected), header = headerOf(scope), parent = new Custody(dirname(path));
    try { mkdirSync(path, { mode: 0o700 }); root = new Custody(path); fsyncSync(parent.fd); parent.current(); }
    finally { parent.close(); }
    const store = root, head = encoded(header);
    store.publish(HEADER, head);
    let disk = head.length, seq = 0, prevSha256 = header.sha256, closed = false, sealed = false, poisoned = false;
    const trace = new Trace(scope), stored = new Map<string, number>();
    const bound = (more: number, reserve: number) => check(disk + more + reserve <= scope.retention.maxStoreBytes, 'cap');
    return Object.freeze({
      append(event: GoalPaidToolEvent, blobs: readonly GoalPaidToolBlobInput[] = []) {
        try {
          check(!closed && !poisoned && !sealed && seq < maxEvents(scope), 'state');
          const clean = snapshot(event), references = refs(clean, scope.limits), supplied = new Map<string, Buffer>();
          check(Array.isArray(blobs) && blobs.length <= references.length);
          for (const { ref, data } of blobs) {
            check(references.some(r => r.sha256 === ref.sha256 && r.bytes === ref.bytes) && !supplied.has(ref.sha256), 'integrity');
            check(data instanceof Uint8Array && data.byteLength === ref.bytes, 'integrity');
            const copy = Buffer.from(data);
            check(goalPaidToolSha256(copy) === ref.sha256, 'integrity'); supplied.set(ref.sha256, copy);
          }
          const adds = new Map<string, Buffer>();
          const lookup = (ref: GoalPaidToolBlob) => {
            if (stored.has(ref.sha256)) {
              check(stored.get(ref.sha256) === ref.bytes, 'integrity'); return readBlob(store, ref);
            }
            const bytes = supplied.get(ref.sha256);
            check(bytes && bytes.length === ref.bytes, 'integrity'); adds.set(ref.sha256, bytes); return bytes;
          };
          references.forEach(lookup);
          verifyContent(clean, lookup);
          trace.apply(clean);
          const body = { seq, prevSha256, event: clean }, sha256 = hashJson(body), bytes = encoded({ ...body, sha256 });
          check(bytes.length <= META, 'cap');
          const more = bytes.length + [...adds.values()].reduce((sum, b) => sum + b.length, 0);
          bound(more, META);
          for (const [sha, data] of adds) { store.publish(names.blob(sha), data); stored.set(sha, data.length); }
          store.publish(names.event(seq), bytes);
          disk += more; seq++; prevSha256 = sha256;
          return sha256;
        } catch (e) { poisoned = true; throw safeError(e); }
      },
      seal(outcome: GoalPaidToolOutcome) {
        try {
          check(!closed && !poisoned && !sealed, 'state');
          const prefix = scan(store, scope, undefined, true);
          check(prefix.kind === 'pending' && prefix.eventCount === seq && prefix.headSha256 === prevSha256, 'integrity');
          const seal = trace.seal(snapshot(outcome), header.sha256, prevSha256, seq), bytes = encoded(seal);
          bound(bytes.length, 0);
          store.publish(SEAL, bytes);
          const verify = scan(store, scope, seal.sha256);
          check(verify.kind === 'sealed', 'integrity');
          sealed = true;
          return seal;
        } catch (e) { poisoned = true; throw safeError(e); }
      },
      close() { if (!closed) { closed = true; store.close(); } },
    });
  } catch (e) { root?.close(); throw safeError(e); }
}
