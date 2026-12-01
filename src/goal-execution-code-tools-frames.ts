// Host-only V2 runner. No SDK, credentials or provider transport is installed here.
import { CODE_TOOLS_OFFLINE_BINDING, CODE_TOOLS_SLOT_MS, CODE_TOOLS_TOOL, CODE_TOOLS_TURN_MS, codeToolsPrice, codeToolsSha256,
  type GoalCodeToolsHostSpec } from './goal-execution-code-tools-contract.js';
import { codeToolsPlanBudgetCurrent } from './goal-execution-code-tools-host.js';
import { runSealedCodeTool, type CodeToolsDockerRole, type CodeToolsExecResult, type CodeToolsCleanup } from './goal-execution-code-tools-docker.js';
import { goalJson } from './goal-json.js';
import type { ScienceCodeToolsPlan } from './goal-execution-science-request-plan.js';

export type CodeToolsUsage = Readonly<{ input: number; output: number; cacheRead: number; cacheWrite: number }>;
type Usage = CodeToolsUsage;
interface TurnKey { readonly id: string; readonly contextSha256: string; readonly frame: number; readonly turn: number }
interface TurnIntent extends TurnKey { readonly bytes: number; readonly boundMicros: number }
interface Held extends TurnKey { readonly reservation: string }
interface PaidReceipt extends Held { readonly usage: Usage; readonly micros: number }
export interface CodeToolsLedger {
  snapshot(): { readonly limit: number; readonly used: number };
  /** Exactly one Root reservation or throw. A thrown reservation is ambiguous, never retried/refunded. */
  reserve(turn: TurnIntent): Promise<Held>;
  /** Return the original Root receipt bound to the reservation/usage or throw. */
  settle(hold: Held, usage: Usage, micros: number): Promise<PaidReceipt>;
}
export interface CodeToolsEvent {
  readonly type: 'model-intent' | 'model-terminal' | 'model-output-rejected' | 'tool-intent' | 'tool-terminal' | 'role-cleanup' | 'role-answer' | 'trial-terminal';
  readonly frame: number; readonly turn: number; readonly data: unknown;
}
export interface CodeToolsEvidencePort {
  /** Resolve only AFTER owned durable commit. Reject on cap, disk failure or custody loss. No replay. */
  append(event: CodeToolsEvent): Promise<void>;
}
export interface CodeToolsFixturePlan {
  readonly planSha256: string; readonly profile: ScienceCodeToolsPlan['profile']; readonly spec: GoalCodeToolsHostSpec;
}
interface WireRequest extends TurnKey { readonly wire: string; readonly signal: AbortSignal }
interface FixtureWireResult extends TurnKey { readonly status: 'known' | 'unknown'; readonly usage?: unknown; readonly message?: unknown }
const brand: unique symbol = Symbol('offline code-tool binding');
export interface OfflineCodeToolsBinding { readonly [brand]: true }
const bindings = new WeakMap<OfflineCodeToolsBinding, { seal: string; model: (request: WireRequest) => Promise<FixtureWireResult> }>();
const bindingSeal = (p: CodeToolsFixturePlan) => goalJson({ planSha256: p.planSha256, profile: p.profile, spec: p.spec });
/** Only the detached offline composition takes this port; the native factory has no registration mechanism. */
export function createOfflineCodeToolsBinding(p: CodeToolsFixturePlan, model: (request: WireRequest) => Promise<FixtureWireResult>): OfflineCodeToolsBinding {
  if (p.spec.binding !== CODE_TOOLS_OFFLINE_BINDING || p.profile.effort !== 'off' || typeof model !== 'function')
    throw new Error('GOAL_CODE_TOOLS_FIXTURE_BINDING_REQUIRED');
  const handle: OfflineCodeToolsBinding = Object.freeze({ [brand]: true as const });
  bindings.set(handle, { seal: bindingSeal(p), model });
  return handle;
}
export function assertOfflineCodeToolsBinding(binding: OfflineCodeToolsBinding, p: CodeToolsFixturePlan): void {
  if (bindings.get(binding)?.seal !== bindingSeal(p)) throw new Error('GOAL_CODE_TOOLS_FIXTURE_BINDING_DRIFT');
}

const byteLength = (s: string) => Buffer.byteLength(s, 'utf8');
const utf8 = (s: unknown): s is string => typeof s === 'string' && Buffer.from(s, 'utf8').toString('utf8') === s;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> => record(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const nat = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0);
const callId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const keyMatches = (a: TurnKey, b: TurnKey) => a.id === b.id && a.contextSha256 === b.contextSha256 && a.frame === b.frame && a.turn === b.turn;
const normalizeUsage = (v: unknown): Usage | undefined => exact(v, ['input', 'output', 'cacheRead', 'cacheWrite'])
  && nat(v.input) && nat(v.output) && nat(v.cacheRead) && nat(v.cacheWrite)
  ? { input: v.input, output: v.output, cacheRead: v.cacheRead, cacheWrite: v.cacheWrite } : undefined;
const timestamp = (frame: number, turn: number) => frame * 100 + turn * 2 + 1;

function rolePrompt(plan: ScienceCodeToolsPlan, frame: ScienceCodeToolsPlan['frames'][number], answers: Map<string, string>) {
  const { text, sha256, bytes, placeholders } = frame.prompt;
  if (!utf8(text) || codeToolsSha256(text) !== sha256 || byteLength(text) !== bytes) throw new Error('prompt-drift');
  let end = text.length;
  const tails: string[] = [];
  // Only the compiler-added suffix is substituted, not markers embedded in the public packet or an answer.
  for (let i = frame.handoffsFrom.length - 1; i >= 0; i--) {
    const from = frame.handoffsFrom[i]!, marker = `{{HANDOFF:${from}}}`;
    const label = `\n\nAnswer from ${from}:\n`, tail = label + marker, answer = answers.get(from);
    if (placeholders?.[i] !== marker || !text.slice(end - tail.length, end).endsWith(tail) || answer === undefined) throw new Error('prompt-drift');
    if (byteLength(answer) > plan.limits.maxHandoffBytesPerEdge) throw new Error('handoff-limit');
    tails.unshift(label + answer); end -= tail.length;
  }
  const prompt = text.slice(0, end) + tails.join('');
  if (byteLength(prompt) > plan.limits.maxInitialContextBytes) throw new Error('context-limit');
  return { role: 'user', content: prompt, timestamp: timestamp(frame.index, 0) };
}

interface ToolReply { role: 'toolResult'; toolCallId: string; toolName: 'sandbox_exec'; isError: boolean; timestamp: number; content: { type: 'text'; text: string }[] }
function toolReply(id: string, tick: number, result: CodeToolsExecResult, limit: number): ToolReply | undefined {
  if (result.kind !== 'ran' && (result.kind !== 'rejected' || result.reason !== 'invalid-command')) return;
  const make = (n: number): ToolReply => {
    const payload = result.kind === 'ran' ? { outcome: result.outcome, exitCode: result.exitCode,
      truncated: result.stdout.truncated || result.stderr.truncated || n < result.stdout.prefix.length + result.stderr.prefix.length,
      stdout: result.stdout.prefix.subarray(0, Math.min(n, result.stdout.prefix.length)).toString('utf8'),
      stderr: result.stderr.prefix.subarray(0, Math.max(0, n - result.stdout.prefix.length)).toString('utf8') } : { outcome: 'tool-denied' };
    return { role: 'toolResult', toolCallId: id, toolName: 'sandbox_exec', timestamp: tick,
      isError: result.kind !== 'ran' || result.outcome !== 'exit' || result.exitCode !== 0, content: [{ type: 'text', text: JSON.stringify(payload) }] };
  };
  let min = 0, max = result.kind === 'ran' ? result.stdout.prefix.length + result.stderr.prefix.length : 0;
  let best: ToolReply | undefined;
  while (min <= max) {
    const n = Math.floor((min + max) / 2), value = make(n);
    // Includes message punctuation, escaping, and the separator in the enclosing array.
    if (byteLength(JSON.stringify(value)) + 1 <= limit) { best = value; min = n + 1; }
    else max = n - 1;
  }
  return best;
}

function serialize(plan: ScienceCodeToolsPlan, messages: readonly unknown[], enabled: boolean) {
  // This is the exact offline physical request representation, not a claim about a provider's wire.
  return JSON.stringify({ model: plan.profile.model, maxTokens: plan.limits.maxOutputTokens, reasoning: 'off',
    toolChoice: enabled ? 'auto' : 'none', ...(enabled ? { tools: [CODE_TOOLS_TOOL] } : {}), messages });
}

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
  readonly scope: string; readonly maximumRequests: number; readonly viewedUsed: number; readonly deadline: number; readonly signal: AbortSignal;
  readonly ledger: CodeToolsLedger; readonly evidence: CodeToolsEvidencePort;
  /** Live grant/source/cost checks; both before intent and immediately before the corresponding effect. */
  mayStart(): void | Promise<void>;
  openRole(frame: ScienceCodeToolsPlan['frames'][number]): CodeToolsDockerRole;
}
const consumed = new WeakSet<OfflineCodeToolsBinding>();

/** Shared released-v2 dispatch branch. No fallback to v1 or implicit SDK port. */
export async function runReleasedWorkflowGoalCodeTools(plan: ScienceCodeToolsPlan, port?: Omit<CodeToolsRunnerInput, 'plan'>) {
  if (!port) throw new Error('GOAL_CODE_TOOLS_NO_QUALIFIED_INSTALLED_BINDING');
  return runWorkflowGoalPaidCodeToolFrames({ ...port, plan });
}

export async function runWorkflowGoalPaidCodeToolFrames(input: CodeToolsRunnerInput): Promise<CodeToolsSummary> {
  const { plan, binding, ledger, spec, evidence } = input, l = plan.limits, price = codeToolsPrice(plan, plan.structure, spec);
  assertOfflineCodeToolsBinding(binding, { planSha256: plan.planSha256, profile: plan.profile, spec });
  if (consumed.has(binding)) throw new Error('GOAL_CODE_TOOLS_NO_REPLAY');
  consumed.add(binding);
  const model = bindings.get(binding)!.model, initial = ledger.snapshot();
  codeToolsPlanBudgetCurrent(plan, initial.used, initial.limit);
  if (input.viewedUsed !== initial.used || input.maximumRequests < plan.totals.maxModelTurns)
    throw new Error('GOAL_CODE_TOOLS_ROOT_DRIFT');
  let requests = 0, settled = 0, unknown = 0, toolSlots = 0, knownMicros = 0, heldMicros = 0;
  let frameIndex = 0, turn = 0, pending: 'model' | 'tool' | null = null;
  let status: Status = 'known', cause: string | null = null, final: CodeToolsSummary['final'] = null;
  let cleanupUnconfirmed = false, evidenceBytes = 0;
  const answers = new Map<string, string>(), ids = new Set<string>();
  const append = async (type: CodeToolsEvent['type'], data: unknown) => {
    const event = { type, frame: frameIndex, turn, data };
    // This bounds the event payload, not the host journal overhead, which the evidence port must cap independently.
    evidenceBytes += byteLength(JSON.stringify(event)) + 1;
    if (evidenceBytes > spec.retention.maxBytes) throw new Error('evidence-cap');
    await evidence.append(event);
  };
  const stop = (s: Status, c: string): false => { status = s; cause = c; return false; };
  const check = async () => {
    if (input.signal.aborted || performance.now() >= input.deadline) return stop(requests ? 'known-partial' : 'stopped', 'cancelled-or-deadline');
    try { await input.mayStart(); }
    catch { return stop(requests ? 'known-partial' : 'not-dispatched', 'grant-or-source-not-current'); }
    if (input.signal.aborted || performance.now() >= input.deadline) return stop(requests ? 'known-partial' : 'stopped', 'cancelled-or-deadline');
    const snap = ledger.snapshot();
    return snap.limit === initial.limit && snap.used === initial.used + requests && snap.used + plan.budgetCheck.headroom <= snap.limit
      || stop('infrastructure-failure', 'root-ledger-drift');
  };
  const abandon = async (kind: 'model-terminal' | 'tool-terminal') => append(kind, { disposition: 'not-dispatched', cause });
  async function role(frame: ScienceCodeToolsPlan['frames'][number]) {
    let first: unknown;
    try { first = rolePrompt(plan, frame, answers); }
    catch (err) {
      const c = (err as Error).message;
      return stop(c === 'prompt-drift' ? 'infrastructure-failure' : 'format-failure', c);
    }
    const history = [first];
    let slot = 0, roleClosed = false;
    let sandbox: CodeToolsDockerRole | undefined;
    try {
      for (turn = 0; turn < frame.maxModelTurns; turn++) {
        if (!await check()) return false;
        const tools = slot < frame.toolSlots && !roleClosed;
        const wire = serialize(plan, history, tools), bytes = byteLength(wire), reserve = l.framingReserveBytes;
        if (bytes + reserve > l.maxContextBytes || bytes + reserve > l.maxContextTokens)
          return stop(turn === 0 && !frame.handoffsFrom.length ? 'infrastructure-failure' : 'format-failure', 'context-limit');
        if (requests >= input.maximumRequests || requests >= plan.totals.maxModelTurns || initial.used + requests + 1 + plan.budgetCheck.headroom > initial.limit)
          return stop('infrastructure-failure', 'root-ledger-cap');
        const key = { id: `ct-${codeToolsSha256(JSON.stringify([input.scope, plan.planSha256, frame.index, turn]))}`, contextSha256: codeToolsSha256(wire), frame: frame.index, turn };
        const intent = { ...key, bytes, boundMicros: price.turnWorstMicros };
        await append('model-intent', { ...intent, wire });
        if (!await check()) { await abandon('model-terminal'); return false; }
        pending = 'model'; requests++; heldMicros += price.turnWorstMicros;
        const hold = await ledger.reserve(intent);
        if (!keyMatches(hold, key) || !callId(hold.reservation)) throw new Error('reservation-mismatch');
        const after = ledger.snapshot();
        if (after.limit !== initial.limit || after.used !== initial.used + requests || !await check()) throw new Error('post-reservation-stop');
        const signal = timedSignal(input.signal, input.deadline, CODE_TOOLS_TURN_MS);
        const reply = await abortable(signal, () => model({ ...key, wire, signal }));
        const usage = normalizeUsage(reply?.usage);
        if (!reply || !keyMatches(reply, key) || reply.status !== 'known' || !usage) throw new Error('wire-unknown');
        const inTokens = usage.input + usage.cacheRead + usage.cacheWrite;
        const micros = Math.ceil((inTokens * price.inputNanoUsd + usage.output * price.outputNanoUsd) / 1000);
        if (!nat(inTokens) || !nat(micros) || inTokens > l.maxContextTokens || usage.output > l.maxOutputTokens) throw new Error('usage-unqualified');
        const receipt = await ledger.settle(hold, usage, micros);
        if (!keyMatches(receipt, key) || receipt.reservation !== hold.reservation || receipt.micros !== micros ||
          goalJson(normalizeUsage(receipt.usage) ?? null) !== goalJson(usage)) throw new Error('receipt-mismatch');
        pending = null; settled++; heldMicros -= price.turnWorstMicros; knownMicros += micros;
        // Settle before interpreting untrusted message fields. Never store/echo unknown provider/private fields.
        await append('model-terminal', { disposition: 'known', receipt });
        const msg = reply.message;
        if (!exact(msg, ['role', 'stopReason', 'content']) || msg.role !== 'assistant' || !Array.isArray(msg.content))
          return stop('format-failure', 'assistant-envelope');
        if (msg.stopReason === 'refusal' && msg.content.length === 0) return stop('provider-refusal', 'provider-refusal');
        if (msg.stopReason === 'length') return stop('format-failure', 'length');
        const texts: string[] = [], calls: Record<string, unknown>[] = [];
        // Stop early on oversized or unsupported terminal blocks. This binding does not round trip thinking.
        if (msg.content.length > 256) return stop('format-failure', 'assistant-envelope');
        let textBytes = 0;
        for (const b of msg.content) {
          if (exact(b, ['type', 'text']) && b.type === 'text' && utf8(b.text)) {
            textBytes += byteLength(b.text);
            if (textBytes > l.maxRoleOutputBytes) return stop('format-failure', 'role-output-limit');
            texts.push(b.text);
          } else if (exact(b, ['type', 'id', 'name', 'arguments']) && b.type === 'toolCall') calls.push(b);
          else return stop('format-failure', 'assistant-envelope');
        }
        if (msg.stopReason === 'stop' && calls.length === 0) {
          const text = texts.join('');
          if (!text.trim()) return stop('format-failure', 'known-no-text');
          const proof = { sha256: codeToolsSha256(text), bytes: byteLength(text) };
          await append('role-answer', { ...proof, text });
          answers.set(frame.role, text);
          if (frame.role === plan.finalRole) final = proof;
          return true;
        }
        if (calls.length > 1) {
          await append('model-output-rejected', { cause: 'tool-batch', callIds: calls.map(c => callId(c.id) ? c.id : null) });
          return stop('format-failure', 'tool-batch');
        }
        if (msg.stopReason !== 'toolUse' || calls.length !== 1) return stop('format-failure', 'tool-envelope');
        if (!tools) return stop('format-failure', 'tools-disabled');
        const call = calls[0]!, id = call.id;
        if (call.name !== 'sandbox_exec' || !callId(id) || ids.has(id)) return stop('format-failure', 'tool-envelope');
        // Exact command args, or a single fixed denial. Never serialize arbitrary invalid nested model data.
        const args = call.arguments;
        const command = exact(args, ['command']) && utf8(args.command) && !args.command.includes('\0') && byteLength(args.command) <= 65_536 ? args.command : undefined;
        const assistant = { role: 'assistant', stopReason: 'toolUse', timestamp: timestamp(frame.index, turn) + 1,
          content: msg.content.map(b => b === call ? { type: 'toolCall', id, name: 'sandbox_exec', arguments: command === undefined ? {} : { command } }
            : { type: 'text', text: b.text }) };
        if (byteLength(JSON.stringify(assistant)) + 1 > l.maxAssistantToolBytes) return stop('format-failure', 'assistant-tool-limit');
        if (toolSlots >= plan.totals.toolSlots) return stop('format-failure', 'tool-slot-limit');
        if (!await check()) return false;
        slot++; toolSlots++; ids.add(id);
        await append('tool-intent', { id, slot, command: command ?? null, assistant, requestId: key.id });
        if (!await check()) { await abandon('tool-terminal'); return false; }
        pending = 'tool';
        let result: CodeToolsExecResult;
        if (command === undefined) result = { kind: 'rejected', reason: 'invalid-command' };
        else {
          sandbox ??= input.openRole(frame);
          result = await runSealedCodeTool(sandbox, command, timedSignal(input.signal, input.deadline, CODE_TOOLS_SLOT_MS));
        }
        if (result.kind === 'ran' && result.cleanup !== 'role-open') roleClosed = true;
        const tool = toolReply(id, timestamp(frame.index, turn) + 2, result, l.maxToolResultBytes);
        await append('tool-terminal', { id, slot, result, tool: tool ?? null });
        pending = null;
        if (result.kind === 'uncertain') return stop('local-uncertain', 'tool-cleanup-unconfirmed');
        if (result.kind === 'failed') return result.reason === 'cancelled' && (input.signal.aborted || performance.now() >= input.deadline)
          ? stop('known-partial', 'cancelled-or-deadline') : stop('infrastructure-failure', `tool-${result.reason}`);
        if (!tool) return stop(result.kind === 'ran' || result.reason === 'invalid-command' ? 'format-failure' : 'infrastructure-failure', 'tool-result-limit-or-rejection');
        history.push(assistant, tool);
      }
      return stop('format-failure', 'model-turn-limit');
    } finally {
      if (sandbox) {
        let cleanup: CodeToolsCleanup | undefined;
        try { cleanup = await sandbox.close(); } catch { /* not confirmed */ }
        if (cleanup?.kind !== 'confirmed') { cleanupUnconfirmed = true; stop('local-uncertain', 'tool-cleanup-unconfirmed'); }
        await append('role-cleanup', cleanup ?? { kind: 'uncertain' });
      }
    }
  }
  try {
    for (const frame of plan.frames) {
      frameIndex = frame.index; turn = 0;
      if (!await role(frame) || status !== 'known') break;
    }
  } catch {
    if ((pending as string | null) === 'model') {
      unknown++; stop('unknown', 'model-reservation-or-settlement-unconfirmed');
      try { await append('model-terminal', { disposition: 'unknown', cause, heldMicros }); } catch { /* intent remains; never retry */ }
    } else if (status !== ('local-uncertain' as Status)) stop('local-uncertain', 'local-effect-or-evidence-unconfirmed');
  }
  const summary = (): CodeToolsSummary => Object.freeze({ schema: 'goal-paid-code-tools-summary-v1', planSha256: plan.planSha256,
    status, cause, requests, settled, unknown, toolSlots, knownMicros, heldMicros, cleanupUnconfirmed, final: status === 'known' ? final : null });
  try { await append('trial-terminal', summary()); }
  catch { if (status !== ('unknown' as Status)) stop('local-uncertain', 'terminal-evidence-unconfirmed'); }
  return summary();
}
