// Host-only V2 runner. No SDK, credentials or provider transport is installed here.
import { CODE_TOOLS_OFFLINE_BINDING, assertCodeToolsLiveSpec, codeToolsInline, codeToolsPrice, codeToolsSlotMs, codeToolsTurnMs,
  type GoalCodeToolsHostSpec } from './goal-execution-code-tools-contract.js';
import { byteLength, classify, data, exact, codeToolsInputEstimate, liveExpand, liveNormalize, liveSerialize, nat, permitted, rolePrompt, serialize, timestamp, toolReply,
  type Classified, type Disclosure, type HiddenThinking, type LiveEnvelope } from './goal-execution-code-tools-codec.js';
import { codeToolsPlanBudgetCurrent } from './goal-execution-code-tools-host.js';
import { codeToolsGuardTokens, type CodeToolsKnownContext } from './goal-execution-code-tools-guard.js';
import { runSealedCodeTool, type CodeToolsDockerRole, type CodeToolsExecResult, type CodeToolsCleanup } from './goal-execution-code-tools-docker.js';
import { goalJson } from './goal-json.js';
import type { ScienceCodeToolsPlan } from './goal-execution-science-request-plan.js';
import { goalPaidToolContextBlob, goalPaidToolRequestId, type GoalPaidToolBlobInput, type GoalPaidToolEvent, type GoalPaidToolOutcome,
  type GoalPaidToolPosition, type GoalPaidToolScope, type GoalPaidToolUsage, type GoalPaidToolWriter } from './goal-paid-tool-evidence.js';
import { CodeToolsReservationRefused, type CodeToolsSettlement } from './goal-execution-code-tools-settlement.js';
import type { GoalCodeToolsEvidencePointer } from './goal-code-tools-scoring.js';

type Usage = GoalPaidToolUsage;
type ModelEnd = Extract<Extract<GoalPaidToolEvent, { kind: 'model-end' }>, { disposition: 'known' }>;
type Cleanup = Extract<GoalPaidToolEvent, { kind: 'role-cleanup' }>;
interface TurnKey { readonly id: string; readonly contextSha256: string; readonly frame: number; readonly turn: number }
export interface CodeToolsFixturePlan {
  readonly planSha256: string; readonly profile: ScienceCodeToolsPlan['profile']; readonly spec: GoalCodeToolsHostSpec;
}
/** inputTokens: present only for usage-delta plans; the frame figure checked before this dispatch (the v2 lane hook also
 * bounds every provider body itself). */
export interface WireRequest extends TurnKey { readonly wire: string; readonly signal: AbortSignal; readonly inputTokens?: number }
export interface FixtureWireResult extends TurnKey { readonly status: 'known' | 'unknown'; readonly usage?: unknown; readonly message?: unknown }
const brand: unique symbol = Symbol('offline code-tool binding');
export interface OfflineCodeToolsBinding { readonly [brand]: true }
interface BindingRecord {
  seal: string; model: (request: WireRequest) => Promise<FixtureWireResult>;
  /** Live pinned binding only: provider envelope and the in-memory hidden thinking store. */
  live?: { envelope: LiveEnvelope; hidden: HiddenThinking };
}
const bindings = new WeakMap<OfflineCodeToolsBinding, BindingRecord>();
const bindingSeal = (p: CodeToolsFixturePlan) => goalJson({ planSha256: p.planSha256, profile: p.profile, spec: p.spec });
export function createOfflineCodeToolsBinding(p: CodeToolsFixturePlan, model: (request: WireRequest) => Promise<FixtureWireResult>): OfflineCodeToolsBinding {
  if (p.spec.binding !== CODE_TOOLS_OFFLINE_BINDING || p.profile.effort !== 'off' || typeof model !== 'function')
    throw new Error('GOAL_CODE_TOOLS_FIXTURE_BINDING_REQUIRED');
  const handle: OfflineCodeToolsBinding = Object.freeze({ [brand]: true as const });
  bindings.set(handle, { seal: bindingSeal(p), model });
  return handle;
}
/** The qualified live binding: `model` receives the evidence-form wire and must expand it with `hidden`
 * (liveExpand) before the ONE stream call. Only the allowlisted qualified spec is admitted. */
export function createLiveCodeToolsBinding(p: CodeToolsFixturePlan, envelope: LiveEnvelope,
  model: (request: WireRequest, hidden: HiddenThinking) => Promise<FixtureWireResult>): OfflineCodeToolsBinding {
  assertCodeToolsLiveSpec(p.spec);
  if (typeof model !== 'function' || p.profile.provider !== p.spec.qualification!.providerId || p.profile.model !== p.spec.qualification!.model
    || envelope.provider !== p.spec.qualification!.providerId || envelope.api !== p.spec.qualification!.api || envelope.model !== p.spec.qualification!.model)
    throw new Error('GOAL_CODE_TOOLS_LIVE_BINDING_REQUIRED');
  const handle: OfflineCodeToolsBinding = Object.freeze({ [brand]: true as const });
  const hidden: HiddenThinking = new Map();
  bindings.set(handle, { seal: bindingSeal(p), model: request => model(request, hidden), live: { envelope: Object.freeze({ ...envelope }), hidden } });
  return handle;
}
export function assertOfflineCodeToolsBinding(binding: OfflineCodeToolsBinding, p: CodeToolsFixturePlan): void {
  if (bindings.get(binding)?.seal !== bindingSeal(p)) throw new Error('GOAL_CODE_TOOLS_FIXTURE_BINDING_DRIFT');
}
const keyMatches = (a: TurnKey, b: TurnKey) => a.id === b.id && a.contextSha256 === b.contextSha256 && a.frame === b.frame && a.turn === b.turn;
const normalizeUsage = (v: unknown): Usage | undefined => exact(v, ['input', 'output', 'cacheRead', 'cacheWrite'])
  && nat(v.input) && nat(v.output) && nat(v.cacheRead) && nat(v.cacheWrite)
  ? { input: v.input, output: v.output, cacheRead: v.cacheRead, cacheWrite: v.cacheWrite } : undefined;
function timedSignal(parent: AbortSignal, deadline: number, maximum: number) {
  return AbortSignal.any([parent, AbortSignal.timeout(Math.max(1, Math.min(maximum, Math.ceil(deadline - performance.now()))))]);
}
async function abortable<T>(signal: AbortSignal, send: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  const abort = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('turn-aborted')); signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([abort, send()]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

type Status = 'known' | 'format-failure' | 'provider-refusal' | 'not-dispatched' | 'stopped' | 'known-partial' | 'unknown' | 'infrastructure-failure' | 'local-uncertain';
export interface CodeToolsSummary {
  readonly schema: 'goal-paid-code-tools-summary-v1'; readonly status: Status; readonly cause: string | null;
  readonly planSha256: string; readonly requests: number; readonly settled: number; readonly unknown: number; readonly toolSlots: number;
  readonly knownMicros: number; readonly heldMicros: number; readonly cleanupUnconfirmed: boolean; readonly final: { readonly bytes: number; readonly sha256: string } | null;
}
export interface CodeToolsRunnerInput {
  readonly plan: ScienceCodeToolsPlan; readonly spec: GoalCodeToolsHostSpec; readonly binding: OfflineCodeToolsBinding;
  readonly scope: GoalPaidToolScope; readonly viewedUsed: number; readonly deadline: number; readonly signal: AbortSignal;
  readonly ledger: CodeToolsSettlement; readonly evidence: GoalPaidToolWriter; readonly disclose: Disclosure;
  mayStart(): void | Promise<void>;
  openRole(frame: ScienceCodeToolsPlan['frames'][number]): CodeToolsDockerRole;
}
const consumed = new WeakSet<OfflineCodeToolsBinding>();

/** No fallback to v1 or implicit SDK port. The detached composition owns the writer lifetime. */
export async function runReleasedWorkflowGoalCodeTools(plan: ScienceCodeToolsPlan, port?: Omit<CodeToolsRunnerInput, 'plan'>) {
  if (!port) throw new Error('GOAL_CODE_TOOLS_NO_QUALIFIED_INSTALLED_BINDING');
  return runWorkflowGoalPaidCodeToolFrames({ ...port, plan });
}

export async function runWorkflowGoalPaidCodeToolFrames(input: CodeToolsRunnerInput): Promise<CodeToolsSummary> {
  const { plan, binding, ledger, spec, evidence, scope } = input, l = plan.limits, price = codeToolsPrice(plan, plan.structure, spec);
  assertOfflineCodeToolsBinding(binding, { planSha256: plan.planSha256, profile: plan.profile, spec });
  if (consumed.has(binding)) throw new Error('GOAL_CODE_TOOLS_NO_REPLAY');
  consumed.add(binding);
  const record = bindings.get(binding)!, model = record.model, initial = ledger.snapshot(), live = record.live;
  const wireOf = (messages: readonly unknown[], enabled: boolean) => live ? liveSerialize(plan, messages, enabled) : serialize(plan, messages, enabled);
  const classifyReply = (message: unknown, tick: number, enabled: boolean, cap: boolean): Classified => live
    ? classify(liveNormalize(message, live.envelope, live.hidden), tick, enabled, ids, l, cap, input.disclose, live.envelope)
    : classify(message, tick, enabled, ids, l, cap, input.disclose);
  const turnMs = codeToolsTurnMs(spec);
  codeToolsPlanBudgetCurrent(plan, initial.used, initial.limit);
  if (input.viewedUsed !== initial.used || scope.planSha256 !== plan.planSha256) throw new Error('GOAL_CODE_TOOLS_ROOT_OR_SCOPE_DRIFT');
  let requests = 0, settled = 0, unknown = 0, toolSlots = 0, knownMicros = 0, heldMicros = 0;
  let status: Status = 'known', cause: string | null = null;
  const terminal: { final: GoalCodeToolsEvidencePointer['final'] } = { final: null };
  let outcome: GoalPaidToolOutcome = { kind: 'complete' }, cleanupUnconfirmed = false, poisoned = false;
  const answers = new Map<string, string>(), ids = new Set<string>(), blobs = new Set<string>(), cleanupRecords: Cleanup[] = [];
  const append = (event: GoalPaidToolEvent, ...payloads: (GoalPaidToolBlobInput | undefined)[]) => {
    if (poisoned) throw new Error('GOAL_CODE_TOOLS_EVIDENCE_POISONED');
    const fresh = new Map<string, GoalPaidToolBlobInput>();
    for (const p of payloads) if (p && !blobs.has(p.ref.sha256)) fresh.set(p.ref.sha256, p);
    try { evidence.append(event, [...fresh.values()]); }
    catch (error) { poisoned = true; throw error; }
    for (const sha of fresh.keys()) blobs.add(sha);
  };
  const stop = (s: Status, c: string, o: GoalPaidToolOutcome): false => { status = s; cause = c; outcome = o; return false; };
  const local = (c: string, why: Extract<GoalPaidToolOutcome, { kind: 'uncertain' }>['cause'] = 'local-effect') =>
    stop('local-uncertain', c, { kind: 'uncertain', cause: why });
  const cancelled = () => input.signal.aborted || performance.now() >= input.deadline;
  const check = async () => {
    if (cancelled()) return stop(requests ? 'known-partial' : 'stopped', 'cancelled-or-deadline', { kind: 'stopped', cause: 'deadline' });
    try { await input.mayStart(); }
    catch { return stop(requests ? 'known-partial' : 'stopped', 'grant-or-source-not-current', { kind: 'stopped', cause: 'grant' }); }
    if (cancelled()) return stop(requests ? 'known-partial' : 'stopped', 'cancelled-or-deadline', { kind: 'stopped', cause: 'deadline' });
    const snap = ledger.snapshot();
    try { ledger.assertStable(); }
    catch { return stop('infrastructure-failure', 'root-ledger-drift', { kind: 'uncertain', cause: 'local-effect' }); }
    return snap.limit === initial.limit && snap.used === initial.used + requests && snap.used + plan.budgetCheck.headroom <= snap.limit
      || stop('infrastructure-failure', 'root-ledger-drift', { kind: 'uncertain', cause: 'local-effect' });
  };

  async function role(frame: ScienceCodeToolsPlan['frames'][number]) {
    let first: unknown;
    try { first = rolePrompt(plan, frame, answers); }
    catch (err) {
      const c = (err as Error).message;
      return c === 'prompt-drift' ? local('prompt-drift', 'input-drift')
        : stop('format-failure', c, { kind: 'format-failure', cause: c === 'handoff-limit' ? 'handoff-cap' : 'context-cap' });
    }
    const history = [first];
    let known: CodeToolsKnownContext | undefined;
    let closed = false, nonceRecorded = false;
    let sandbox: CodeToolsDockerRole | undefined;
    const close = async () => {
      if (!sandbox || closed) return !cleanupUnconfirmed;
      closed = true;
      let proof: CodeToolsCleanup | undefined;
      try { proof = await sandbox.close(); } catch { /* no proof */ }
      const matches = proof && proof.nonce === sandbox.nonce && proof.actor === frame.role && proof.trialId === plan.trialId;
      const disposition = matches && proof?.kind === 'confirmed' ? 'confirmed' : 'uncertain';
      if (disposition === 'uncertain') {
        cleanupUnconfirmed = true;
        if (status !== 'unknown') local('tool-cleanup-unconfirmed', 'cleanup');
      }
      if (nonceRecorded) {
        const event = { kind: 'role-cleanup', frame: frame.index, role: frame.role, nonce: sandbox.nonce,
          containerId: matches ? proof?.containerId ?? null : null, disposition } as const;
        cleanupRecords.push(event); // from the broker, not the journal
        if (!poisoned) append(event);
      }
      return disposition === 'confirmed';
    };
    try {
      for (let turn = 0; turn < frame.maxModelTurns; turn++) {
        if (!await check()) return false;
        const toolsEnabled = turn < frame.toolSlots && !closed;
        const wire = wireOf(history, toolsEnabled), reserve = l.framingReserveBytes;
        const inputSize = codeToolsInline(l) ? codeToolsInputEstimate(live ? liveExpand(wire, live.hidden) : JSON.parse(wire)) : byteLength(wire);
        const guardTokens = codeToolsInline(l) ? codeToolsGuardTokens(l, inputSize, known) : inputSize + reserve;
        if (byteLength(wire) + reserve > l.maxContextBytes || guardTokens > l.maxContextTokens)
          return stop('format-failure', 'context-limit', { kind: 'format-failure', cause: 'context-cap' });
        if (!permitted(input.disclose, 'context', Buffer.from(wire))) return local('context-quarantined', 'quarantined');
        if (requests >= plan.totals.maxModelTurns || initial.used + requests + 1 + plan.budgetCheck.headroom > initial.limit)
          return local('root-ledger-cap');
        const context = goalPaidToolContextBlob(Buffer.from(wire)), position: GoalPaidToolPosition = { frame: frame.index, role: frame.role, turn, requestId: goalPaidToolRequestId(scope, frame.index, turn) };
        const key = { id: position.requestId, contextSha256: context.ref.sha256, frame: position.frame, turn };
        append({ kind: 'model-intent', ...position, context: context.ref, toolsEnabled }, context);
        const abandon = () => {
          append({ kind: 'model-end', ...position, disposition: 'not-dispatched', cause: cancelled() ? 'deadline' : 'pre-send' });
          outcome = { kind: 'not-dispatched' };
          return false;
        };
        if (!await check()) return abandon();
        const markUnknown = async (why: 'reservation' | 'transport' | 'ack' | 'usage') => {
          unknown++; stop('unknown', 'model-reservation-or-settlement-unconfirmed', { kind: 'unknown' });
          let receipt: GoalPaidToolBlobInput | undefined;
          try { receipt = await ledger.unknown(); } catch { /* unresolved hold remains fenced */ }
          append({ kind: 'model-end', ...position, disposition: 'unknown', cause: why, receipt: receipt?.ref ?? null }, receipt);
          return false;
        };
        let hold;
        try { hold = await ledger.reserve({ ...position, contextSha256: key.contextSha256, boundMicros: price.turnWorstMicros }); }
        catch (error) {
          if (error instanceof CodeToolsReservationRefused) {
            stop(requests ? 'known-partial' : 'not-dispatched', 'root-reservation-refused', { kind: 'not-dispatched' });
            return abandon();
          }
          if (ledger.snapshot().used === initial.used + requests + 1) { requests++; heldMicros += price.turnWorstMicros; }
          return await markUnknown('reservation');
        }
        requests++; heldMicros += price.turnWorstMicros;
        if (!await check()) {
          await ledger.notDispatched(hold);
          heldMicros -= price.turnWorstMicros;
          return abandon();
        }
        let reply: FixtureWireResult;
        try {
          const signal = timedSignal(input.signal, input.deadline, turnMs);
          reply = await abortable(signal, () => model({ ...key, wire, signal, ...(l.contextEstimate ? { inputTokens: guardTokens } : {}) }));
        } catch { return await markUnknown('transport'); }
        if (!reply || !keyMatches(reply, key) || reply.status !== 'known') return await markUnknown('ack');
        const usage = normalizeUsage(reply.usage);
        if (!usage) return await markUnknown('usage');
        const inTokens = BigInt(usage.input) + BigInt(usage.cacheRead) + BigInt(usage.cacheWrite);
        const total = (inTokens * BigInt(price.inputNanoUsd) + BigInt(usage.output) * BigInt(price.outputNanoUsd) + 999n) / 1000n;
        const micros = total <= BigInt(Number.MAX_SAFE_INTEGER - knownMicros) ? Number(total) : null;
        let classified: Classified;
        try { classified = classifyReply(reply.message, timestamp(frame.index, turn) + 1, toolsEnabled,
          micros === null || inTokens > BigInt(l.maxContextTokens) || usage.output > l.maxOutputTokens); }
        catch { classified = { kind: 'format-failure', stopReason: 'other', format: 'tool-envelope', cause: 'assistant-envelope', response: null }; }
        const text = classified.kind === 'text' ? data(classified.text) : undefined;
        const assistant = classified.kind === 'tool-call' ? data(classified.assistant) : undefined;
        const args = classified.kind === 'tool-call' ? data(classified.arguments) : undefined;
        const raw = classified.kind === 'format-failure' ? classified.response : null;
        const prefix = raw ? data(raw.subarray(0, l.maxRoleOutputBytes)) : undefined;
        const output: ModelEnd['output'] = classified.kind === 'text' ? { kind: 'text', text: text!.ref }
          : classified.kind === 'tool-call' ? { kind: 'tool-call', callId: classified.id, assistant: assistant!.ref, arguments: args!.ref }
          : classified.kind === 'provider-refusal' ? { kind: 'provider-refusal' } : { kind: 'format-failure', cause: classified.format,
            response: prefix && raw ? { prefix: prefix.ref, observedBytesAtLeast: raw.length, truncated: raw.length > prefix.ref.bytes, complete: raw.length === prefix.ref.bytes } : null };
        const receipt = await ledger.settle(hold, usage, micros, { response: (text ?? assistant ?? prefix)?.ref ?? null,
          stopReason: classified.stopReason, callId: classified.kind === 'tool-call' ? classified.id : null });
        settled++; heldMicros -= price.turnWorstMicros; knownMicros += micros ?? 0;
        known = { tokens: Number(inTokens) + usage.output, bytesEstimate: inputSize };
        append({ kind: 'model-end', ...position, disposition: 'known', contextSha256: key.contextSha256, usage,
          stopReason: classified.stopReason, receipt: receipt.ref, output }, receipt, text, assistant, args, prefix);
        if (classified.kind === 'format-failure') return classified.cause === 'response-quarantined'
          ? local('response-quarantined', 'quarantined')
          : stop('format-failure', classified.cause, { kind: 'format-failure', cause: classified.format });
        if (classified.kind === 'provider-refusal') return stop('provider-refusal', 'provider-refusal', { kind: 'provider-refusal' });
        if (classified.kind === 'text') {
          answers.set(frame.role, classified.text);
          if (frame.role === plan.finalRole) terminal.final = { ...position, text: text!.ref };
          return true;
        }
        if (!await check()) return false;
        if (toolSlots >= plan.totals.toolSlots) return local('tool-slot-limit');
        sandbox ??= input.openRole(frame); // allocation is only in-memory
        const slot = { ...position, slot: turn, callId: classified.id };
        const command = classified.command === undefined ? undefined : data(classified.command);
        append({ kind: 'tool-intent', ...slot, arguments: args!.ref, command: command?.ref ?? null, nonce: sandbox.nonce }, command);
        nonceRecorded = true; toolSlots++; ids.add(classified.id);
        if (!await check()) {
          append({ kind: 'tool-end', ...slot, disposition: 'not-dispatched', cause: cancelled() ? 'deadline' : 'grant' });
          return false;
        }
        const before = performance.now();
        const result: CodeToolsExecResult = classified.command === undefined ? { kind: 'rejected', reason: 'invalid-command' }
          : await runSealedCodeTool(sandbox, classified.command, timedSignal(input.signal, input.deadline, codeToolsSlotMs(l)));
        const elapsedMs = Math.max(0, Math.ceil(performance.now() - before));
        if (result.kind === 'failed' || result.kind === 'uncertain') {
          append({ kind: 'tool-end', ...slot, disposition: result.kind, cause: result.reason });
          if (result.kind === 'uncertain') return local('tool-cleanup-unconfirmed', 'cleanup');
          return stop('infrastructure-failure', `tool-${result.reason}`, { kind: 'uncertain', cause: result.reason === 'input-drift' ? 'input-drift' : 'local-effect' });
        }
        if (result.kind === 'rejected' && result.reason !== 'invalid-command') {
          append({ kind: 'tool-end', ...slot, disposition: 'failed', cause: 'broker-uncertain' });
          return stop('infrastructure-failure', 'tool-broker-contract', { kind: 'uncertain', cause: 'local-effect' });
        }
        if (result.kind === 'ran' && (!permitted(input.disclose, 'tool-output', result.stdout.prefix) || !permitted(input.disclose, 'tool-output', result.stderr.prefix))) {
          append({ kind: 'tool-end', ...slot, disposition: 'uncertain', cause: 'exec-unconfirmed' });
          return local('tool-output-quarantined', 'quarantined');
        }
        const tool = toolReply(slot.callId, timestamp(frame.index, turn) + 2, result, l.maxToolResultBytes), toolBytes = tool ? data(JSON.stringify(tool)) : undefined;
        if (result.kind === 'ran') {
          const stdout = data(result.stdout.prefix), stderr = data(result.stderr.prefix);
          const proof = (p: typeof stdout, s: typeof result.stdout) => ({ prefix: p.ref, observedBytesAtLeast: s.observedBytesAtLeast,
            truncated: s.truncated, complete: s.sha256 === p.ref.sha256 });
          append({ kind: 'tool-end', ...slot, disposition: 'ran', outcome: result.outcome, exitCode: result.exitCode, signal: null, elapsedMs,
            stdout: proof(stdout, result.stdout), stderr: proof(stderr, result.stderr), result: toolBytes?.ref ?? null }, stdout, stderr, toolBytes);
          if (result.outcome !== 'exit' && !await close()) return false;
        } else {
          append({ kind: 'tool-end', ...slot, disposition: 'rejected', cause: 'invalid-command', result: toolBytes?.ref ?? null }, toolBytes);
        }
        if (!tool) return local('tool-result-limit');
        history.push(JSON.parse(classified.assistant), tool);
      }
      return local('model-turn-limit');
    } finally { await close(); }
  }
  try {
    for (const frame of plan.frames) if (!await role(frame) || status !== 'known') break;
  } catch {
    if (status !== ('unknown' as Status)) local('local-effect-or-evidence-unconfirmed', poisoned ? 'evidence-io' : 'local-effect');
  }
  let sealSha256: string | null = null;
  if (!poisoned) {
    try { sealSha256 = evidence.seal(outcome).sha256; }
    catch { if (status !== ('unknown' as Status)) local('terminal-evidence-unconfirmed', 'evidence-io'); }
  }
  try { await ledger.finish(sealSha256, outcome.kind === 'complete' && sealSha256 ? terminal.final : null, cleanupRecords); }
  catch { if (status !== ('unknown' as Status)) local('root-publication-unconfirmed'); }
  return Object.freeze({ schema: 'goal-paid-code-tools-summary-v1', planSha256: plan.planSha256, status, cause, requests, settled, unknown,
    toolSlots, knownMicros, heldMicros, cleanupUnconfirmed, final: status === ('known' as Status) ? terminal.final?.text ?? null : null });
}
