// Exact wire for the detached synthetic binding, never an installed provider.
import { readFileSync } from 'node:fs';
import { CODE_TOOLS_COMMAND_BYTES, CODE_TOOLS_TOOL, CODE_TOOLS_TOOL_SHA256, codeToolsInline, codeToolsSha256 } from './goal-execution-code-tools-contract.js';
import { SCIENCE_CODE_TOOLS_USAGE_DELTA, SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS, type ScienceCodeToolsPlan } from './goal-execution-science-request-plan.js';
import type { GoalCodeToolsTranscriptCheck } from './goal-code-tools-scoring.js';
import type { CodeToolsExecResult, CodeToolsStream } from './goal-execution-code-tools-docker.js';
import { goalPaidToolBlob, type GoalPaidToolFormat, type GoalPaidToolEvent } from './goal-paid-tool-evidence.js';

export const byteLength = (s: string) => Buffer.byteLength(s, 'utf8');
export const utf8 = (s: unknown): s is string => typeof s === 'string' && Buffer.from(s, 'utf8').toString('utf8') === s;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
export const exact = (v: unknown, keys: string[]): v is Record<string, unknown> => record(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
export const nat = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0);
const callId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(s);
export const timestamp = (frame: number, turn: number) => frame * 100 + turn * 2 + 1;
export const data = (s: string | Uint8Array) => goalPaidToolBlob(typeof s === 'string' ? Buffer.from(s) : s);
const commandFrom = (args: unknown) => exact(args, ['command']) && utf8(args.command) && !args.command.includes('\0')
  && byteLength(args.command) <= CODE_TOOLS_COMMAND_BYTES ? args.command : undefined;

export function rolePrompt(plan: ScienceCodeToolsPlan, frame: ScienceCodeToolsPlan['frames'][number], answers: Map<string, string>) {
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
export function toolReply(id: string, tick: number, result: CodeToolsExecResult, limit: number): ToolReply | undefined {
  if (result.kind !== 'ran' && (result.kind !== 'rejected' || result.reason !== 'invalid-command')) return;
  if (codeToolsInline({ maxToolResultBytes: limit })) {
    // Do not charge for nested JSON escaping in the model's text. Retain both full stream prefixes plus explicit markers.
    const display = (s: CodeToolsStream) => s.prefix.toString('utf8') + (s.truncated ? `\n[truncated at ${s.prefix.length} bytes; read in smaller ranges]` : '');
    const text = result.kind === 'ran' ? `${result.outcome}; exit code: ${result.exitCode ?? 'unknown'}\n--- stdout ---\n${display(result.stdout)}\n--- stderr ---\n${display(result.stderr)}` : 'invalid command';
    const reply: ToolReply = { role: 'toolResult', toolCallId: id, toolName: 'sandbox_exec', timestamp: tick,
      isError: result.kind !== 'ran' || result.outcome !== 'exit' || result.exitCode !== 0, content: [{ type: 'text', text }] };
    // 6x for JSON controls, plus at most 1 KiB of framing. No second truncation should be reachable.
    return byteLength(JSON.stringify(reply)) + 1 <= limit ? reply : undefined;
  }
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
    if (byteLength(JSON.stringify(value)) + 1 <= limit) { best = value; min = n + 1; }
    else max = n - 1;
  }
  return best;
}
export function serialize(plan: ScienceCodeToolsPlan, messages: readonly unknown[], enabled: boolean) {
  return JSON.stringify({ model: plan.profile.model, maxTokens: plan.limits.maxOutputTokens, reasoning: 'off',
    toolChoice: enabled ? 'auto' : 'none', ...(enabled ? { tools: [CODE_TOOLS_TOOL] } : {}), messages });
}

type ModelEnd = Extract<Extract<GoalPaidToolEvent, { kind: 'model-end' }>, { disposition: 'known' }>;
export type Classified = { stopReason: ModelEnd['stopReason'] } & (
  { kind: 'text'; text: string } | { kind: 'tool-call'; id: string; assistant: string; arguments: string; command: string | undefined }
  | { kind: 'provider-refusal' } | { kind: 'format-failure'; format: GoalPaidToolFormat; cause: string; response: Buffer | null });
export type Disclosure = (kind: 'source' | 'context' | 'response' | 'tool-output', bytes: Uint8Array) => boolean;
export function permitted(check: Disclosure, kind: Parameters<Disclosure>[0], bytes: Uint8Array): boolean {
  try { return check(kind, Buffer.from(bytes)) === true; } catch { return false; }
}

/** Live (pinned Anthropic) assistant envelope: the replayed assistant message keeps api/provider/model so the
 * converter keeps the provider's signed thinking blocks; those blocks are stored only as digest placeholders. */
export interface LiveEnvelope { readonly api: string; readonly provider: string; readonly model: string }
const placeholder = (b: unknown): b is { type: 'thinking'; omitted: true; sha256: string; bytes: number } =>
  exact(b, ['type', 'omitted', 'sha256', 'bytes']) && b.type === 'thinking' && b.omitted === true
  && typeof b.sha256 === 'string' && /^[a-f0-9]{64}$/.test(b.sha256) && nat(b.bytes);
export function classify(msg: unknown, tick: number, enabled: boolean, seen: Set<string>, l: ScienceCodeToolsPlan['limits'], cap: boolean, disclose: Disclosure,
  envelope?: LiveEnvelope): Classified {
  let stopReason: ModelEnd['stopReason'] = 'other', response: Buffer | null = null;
  const fail = (format: GoalPaidToolFormat, cause: string): Classified => ({ kind: 'format-failure', format, cause, response, stopReason });
  if (!exact(msg, ['role', 'stopReason', 'content']) || msg.role !== 'assistant' || !Array.isArray(msg.content) || msg.content.length > 256)
    return fail(cap ? 'output-cap' : 'tool-envelope', 'assistant-envelope');
  const reason = msg.stopReason;
  if (reason === 'stop' || reason === 'toolUse' || reason === 'length' || reason === 'refusal') stopReason = reason;
  if (stopReason === 'refusal') {
    if (!msg.content.length) return { kind: 'provider-refusal', stopReason };
    stopReason = 'other';
    return fail('tool-envelope', 'assistant-envelope');
  }
  const texts: string[] = [], calls: Record<string, unknown>[] = [];
  let retained = true, textBytes = 0, commandBytes = 0;
  for (const b of msg.content) {
    if (exact(b, ['type', 'text']) && b.type === 'text' && utf8(b.text)) {
      const len = byteLength(b.text);
      textBytes += len;
      if (textBytes > 512 * 1024) { retained = false; break; }
      texts.push(b.text);
    } else if (exact(b, ['type', 'id', 'name', 'arguments']) && b.type === 'toolCall') {
      calls.push(b);
      const command = commandFrom(b.arguments);
      commandBytes += command === undefined ? 0 : byteLength(command);
      if (!callId(b.id) || b.name !== 'sandbox_exec' || command === undefined || commandBytes > 512 * 1024) retained = false;
    } else if (envelope && placeholder(b)) {
      // Hidden thinking digest: never text, never a handoff; replayed by the live port only.
    } else return fail(stopReason === 'length' ? 'length' : 'tool-envelope', 'assistant-envelope');
  }
  if (retained) {
    // Only approved scalar fields; never serialize arbitrary nested message data. Bound memory before encoding.
    const wire = Buffer.from(JSON.stringify(msg));
    if (!permitted(disclose, 'response', wire)) return fail(stopReason === 'length' ? 'length' : 'tool-envelope', 'response-quarantined');
    response = wire;
  }
  if (stopReason === 'length') return fail('length', 'length');
  if (cap || textBytes > l.maxRoleOutputBytes) return fail('output-cap', 'role-output-limit');
  if (stopReason === 'stop' && !calls.length) {
    const text = texts.join('');
    if (!text.trim()) return fail('empty-text', 'known-no-text');
    if (!permitted(disclose, 'response', Buffer.from(text))) { response = null; return fail('tool-envelope', 'response-quarantined'); }
    return { kind: 'text', text, stopReason };
  }
  if (calls.length > 1) return fail('tool-envelope', 'tool-batch');
  if (stopReason !== 'toolUse' || calls.length !== 1) return fail('tool-envelope', 'tool-envelope');
  if (!enabled) return fail('tool-quota', 'tools-disabled');
  const call = calls[0]!, id = call.id;
  if (call.name !== 'sandbox_exec' || !callId(id) || seen.has(id)) return fail('tool-envelope', 'tool-envelope');
  const command = commandFrom(call.arguments), args = command === undefined ? {} : { command };
  const content = msg.content.map(b => b === call ? { type: 'toolCall', id, name: 'sandbox_exec', arguments: args }
    : envelope && placeholder(b) ? { type: 'thinking', omitted: true, sha256: b.sha256, bytes: b.bytes } : { type: 'text', text: b.text });
  const assistant = JSON.stringify(envelope ? { role: 'assistant', api: envelope.api, provider: envelope.provider, model: envelope.model,
    stopReason: 'toolUse', timestamp: tick, content } : { role: 'assistant', stopReason: 'toolUse', timestamp: tick, content });
  if (byteLength(assistant) + 1 > l.maxAssistantToolBytes) return fail('output-cap', 'assistant-tool-limit');
  if (!permitted(disclose, 'response', Buffer.from(assistant)) || (command !== undefined && !permitted(disclose, 'response', Buffer.from(command)))) {
    response = null;
    return fail('tool-envelope', 'response-quarantined');
  }
  return { kind: 'tool-call', id, assistant, arguments: JSON.stringify(args), command, stopReason };
}

const formatSha = () => codeToolsSha256(JSON.stringify(['offline-code-tools-context-v1', CODE_TOOLS_TOOL_SHA256,
  codeToolsSha256(readFileSync(new URL(import.meta.url)))]));
export function offlineCodeToolsCodec(plan: ScienceCodeToolsPlan): GoalCodeToolsTranscriptCheck {
  const contextFormatSha256 = formatSha();
  const equal = (actual: Uint8Array, expected: string) => Buffer.from(actual).equals(Buffer.from(expected));
  const object = (input: Uint8Array) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input));
  return Object.freeze<GoalCodeToolsTranscriptCheck>({ contextFormatSha256, checkContext(input) {
    const frame = plan.frames[input.frame];
    if (!frame || frame.role !== input.role || input.scope.planSha256 !== plan.planSha256 || input.history.length !== input.turn
      || (input.toolsEnabled && input.turn >= frame.toolSlots)) return false;
    const prompt = rolePrompt(plan, frame, new Map(input.handoffs.map(h => [h.role, new TextDecoder('utf-8', { fatal: true }).decode(h.text)])));
    return equal(input.actual, serialize(plan, [prompt, ...input.history.flatMap(h => [object(h.assistant), object(h.result)])], input.toolsEnabled));
  }, checkTool({ scope, intent, terminal, assistant, arguments: args, command, result, stdout, stderr }) {
    if (scope.planSha256 !== plan.planSha256) return false;
    const message = object(assistant);
    if (!exact(message, ['role', 'stopReason', 'timestamp', 'content']) || message.timestamp !== timestamp(intent.frame, intent.turn) + 1) return false;
    const { timestamp: _, ...rest } = message;
    const classified = classify(rest, timestamp(intent.frame, intent.turn) + 1, true, new Set(), plan.limits, false, () => true);
    if (classified.kind !== 'tool-call' || classified.id !== intent.callId || !equal(assistant, classified.assistant)
      || !equal(args, classified.arguments) || (command === null ? classified.command !== undefined
        : classified.command === undefined || !equal(command, classified.command))) return false;
    if (terminal.disposition === 'rejected' && command !== null || terminal.disposition === 'ran' && (!stdout || !stderr || command === null)) return false;
    const outcome = terminal.disposition === 'ran' ? terminal.outcome : null;
    if (outcome === 'oom') return false; // broker cannot currently prove OOM
    const stream = (prefix: Uint8Array, proof: Pick<CodeToolsStream, 'truncated' | 'observedBytesAtLeast'>) =>
      ({ prefix: Buffer.from(prefix), text: '', prefixSha256: codeToolsSha256(prefix), truncated: proof.truncated, observedBytesAtLeast: proof.observedBytesAtLeast });
    const reply = toolReply(intent.callId, timestamp(intent.frame, intent.turn) + 2, terminal.disposition === 'ran' && outcome !== null
      ? { kind: 'ran', outcome, exitCode: terminal.exitCode, cleanup: 'role-open', stdout: stream(stdout!, terminal.stdout), stderr: stream(stderr!, terminal.stderr) }
      : { kind: 'rejected', reason: 'invalid-command' }, plan.limits.maxToolResultBytes);
    return !!reply && equal(result, JSON.stringify(reply));
  } });
}

// ---- Live pinned-Anthropic wire (evidence form). Hidden thinking is replayed exactly but stored only by digest.
export const CODE_TOOLS_LIVE_SYSTEM = 'Complete the supplied task and return the requested JSON.';
export const CODE_TOOLS_LIVE_CONTEXT_FORMAT_SHA256 = codeToolsSha256(JSON.stringify(['goal-code-tools-anthropic-context-v1',
  CODE_TOOLS_TOOL_SHA256, CODE_TOOLS_LIVE_SYSTEM, 'thinking-digest-placeholder-v1', 'pi-ai-context-v1', 'final-notice-v1']));
export const CODE_TOOLS_INLINE_CONTEXT_FORMAT_SHA256 = codeToolsSha256(`${CODE_TOOLS_LIVE_CONTEXT_FORMAT_SHA256}:inline-streams-v1`);
export const codeToolsLiveContextFormat = (plan: Pick<ScienceCodeToolsPlan, 'limits'>) => codeToolsInline(plan.limits)
  ? CODE_TOOLS_INLINE_CONTEXT_FORMAT_SHA256 : CODE_TOOLS_LIVE_CONTEXT_FORMAT_SHA256;
export type HiddenThinking = Map<string, Readonly<Record<string, unknown>>>;
const MAX_THINKING = 1024 * 1024;
/** The tools-off turn after the last tool result tells the model, as the 07h-claude-v1 sandbox did when the budget ran
 * out, that no further command will run and the final answer is due now (pilot run: without it Sonnet high ended the
 * final turn with thinking only). Deterministic: derived from the history alone, so checkContext re-derives it. */
export function codeToolsFinalNotice(plan: Pick<ScienceCodeToolsPlan, 'frames'>, messages: readonly unknown[]) {
  const last = messages.at(-1) as { role?: unknown; timestamp?: unknown } | undefined;
  if (last?.role !== 'toolResult' || typeof last.timestamp !== 'number') return null;
  const used = messages.filter(m => (m as { role?: unknown } | null)?.role === 'toolResult').length;
  const text = plan.frames.some(f => f.toolSlots === used)
    ? `Command budget exhausted (${used} commands for this actor). No further commands will run; write your final answer now.`
    : `The sandbox is closed after ${used} commands. No further commands will run; write your final answer now.`;
  return { role: 'user', content: text, timestamp: last.timestamp + 1 };
}
export function liveSerialize(plan: ScienceCodeToolsPlan, messages: readonly unknown[], enabled: boolean) {
  const notice = enabled ? null : codeToolsFinalNotice(plan, messages);
  return JSON.stringify({ model: plan.profile.model, maxTokens: plan.limits.maxOutputTokens, reasoning: plan.profile.effort,
    toolChoice: enabled ? 'auto' : 'none', systemPrompt: CODE_TOOLS_LIVE_SYSTEM, ...(enabled ? { tools: [CODE_TOOLS_TOOL] } : {}),
    messages: notice ? [...messages, notice] : messages });
}
const own = (v: unknown, k: string): unknown => {
  if (!v || typeof v !== 'object') return undefined;
  const d = Object.getOwnPropertyDescriptor(v, k);
  return d && 'value' in d ? d.value : undefined;
};
/** Normalizes one provider AssistantMessage into the classifier's closed shape. Signed thinking blocks become
 * placeholders and their exact bytes go into `hidden` (memory only). Placeholders (re-check) pass through. */
export function liveNormalize(message: unknown, envelope: LiveEnvelope, hidden?: HiddenThinking): unknown {
  const role = own(message, 'role'), stopReason = own(message, 'stopReason'), content = own(message, 'content');
  if (role !== 'assistant' || own(message, 'api') !== envelope.api || own(message, 'provider') !== envelope.provider
    || own(message, 'model') !== envelope.model || !Array.isArray(content) || content.length > 256) return { role: 'invalid' };
  const out: unknown[] = [];
  for (const b of content) {
    const type = own(b, 'type');
    if (type === 'thinking' && !own(b, 'omitted')) {
      const thinking = own(b, 'thinking'), signature = own(b, 'thinkingSignature'), redacted = own(b, 'redacted');
      if (!utf8(thinking) || byteLength(thinking) > MAX_THINKING || (signature !== undefined && (!utf8(signature) || byteLength(signature) > MAX_THINKING))
        || (redacted !== undefined && typeof redacted !== 'boolean')) return { role: 'invalid' };
      const block = Object.freeze({ type: 'thinking', thinking, ...(signature !== undefined ? { thinkingSignature: signature } : {}),
        ...(redacted !== undefined ? { redacted } : {}) });
      const bytes = Buffer.from(JSON.stringify(block)), sha256 = codeToolsSha256(bytes);
      hidden?.set(sha256, block);
      out.push({ type: 'thinking', omitted: true, sha256, bytes: bytes.length });
    } else if (type === 'thinking') out.push(b);
    else if (type === 'text') out.push({ type: 'text', text: own(b, 'text') });
    else if (type === 'toolCall') out.push({ type: 'toolCall', id: own(b, 'id'), name: own(b, 'name'), arguments: own(b, 'arguments') });
    else return { role: 'invalid' };
  }
  return { role, stopReason, content: out };
}
/** Real SDK context for the pinned converter: placeholders are replaced by the exact provider blocks. */
export function liveExpand(wire: string, hidden: HiddenThinking) {
  const parsed = JSON.parse(wire) as { systemPrompt: string; tools?: unknown[]; messages: Record<string, unknown>[] };
  const messages = parsed.messages.map(m => m.role !== 'assistant' ? m : { ...m, content: (m.content as unknown[]).map(b => {
    if (!placeholder(b)) return b;
    const block = hidden.get(b.sha256);
    if (!block) throw new Error('GOAL_CODE_TOOLS_HIDDEN_THINKING_MISSING');
    return block;
  }) });
  return { systemPrompt: parsed.systemPrompt, messages, ...(parsed.tools ? { tools: parsed.tools } : {}) };
}

/** Byte-fallback upper estimate for text/tokenizable input, with fixed allowance for provider framing.
 * Each text string is counted decoded; structured tool arguments are counted with escapes. */
export function codeToolsInputEstimate(value: unknown): number {
  if (typeof value === 'string') return byteLength(value) + 4;
  if (Array.isArray(value)) return 4 + value.reduce<number>((n, v) => n + codeToolsInputEstimate(v), 0);
  if (value && typeof value === 'object') return 8 + Object.entries(value).reduce((n, [k, v]) => n + k.length + 4
    + (k === 'arguments' || k === 'input' ? byteLength(JSON.stringify(v) ?? '') : codeToolsInputEstimate(v)), 0);
  return 12;
}
/** Provider-reported size of the previous request of the same role (input + cacheRead + cacheWrite + output tokens), and the
 * byte estimate of that request's wire. */
export interface CodeToolsKnownContext { readonly tokens: number; readonly bytesEstimate: number }
/** Input-token figure checked against maxContextTokens before a dispatch. Default plans: the whole wire counted 1 byte = 1 token
 * plus framingReserveBytes. usage-delta-v1 plans, once a role has one known reply: the previous provider-reported tokens plus the
 * bytes added since (1 byte = 1 token) plus a fixed token reserve, never above the default figure. */
export function codeToolsGuardTokens(l: ScienceCodeToolsPlan['limits'], bytesEstimate: number, known?: CodeToolsKnownContext): number {
  const bytes = bytesEstimate + l.framingReserveBytes;
  if (l.contextEstimate !== SCIENCE_CODE_TOOLS_USAGE_DELTA || !known) return bytes;
  return Math.min(bytes, known.tokens + Math.max(0, bytesEstimate - known.bytesEstimate) + SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS);
}
export function liveCodeToolsCodec(plan: ScienceCodeToolsPlan, envelope: LiveEnvelope): GoalCodeToolsTranscriptCheck {
  const equal = (actual: Uint8Array, expected: string) => Buffer.from(actual).equals(Buffer.from(expected));
  const object = (input: Uint8Array) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input));
  return Object.freeze<GoalCodeToolsTranscriptCheck>({ contextFormatSha256: codeToolsLiveContextFormat(plan), checkContext(input) {
    const frame = plan.frames[input.frame];
    if (!frame || frame.role !== input.role || input.scope.planSha256 !== plan.planSha256 || input.history.length !== input.turn
      || (input.toolsEnabled && input.turn >= frame.toolSlots)) return false;
    const prompt = rolePrompt(plan, frame, new Map(input.handoffs.map(h => [h.role, new TextDecoder('utf-8', { fatal: true }).decode(h.text)])));
    return equal(input.actual, liveSerialize(plan, [prompt, ...input.history.flatMap(h => [object(h.assistant), object(h.result)])], input.toolsEnabled));
  }, checkTool({ scope, intent, terminal, assistant, arguments: args, command, result, stdout, stderr }) {
    if (scope.planSha256 !== plan.planSha256) return false;
    const message = object(assistant);
    if (!exact(message, ['role', 'api', 'provider', 'model', 'stopReason', 'timestamp', 'content'])
      || message.timestamp !== timestamp(intent.frame, intent.turn) + 1) return false;
    const { timestamp: _, ...rest } = message;
    const classified = classify(liveNormalize(rest, envelope), timestamp(intent.frame, intent.turn) + 1, true, new Set(), plan.limits, false, () => true, envelope);
    if (classified.kind !== 'tool-call' || classified.id !== intent.callId || !equal(assistant, classified.assistant)
      || !equal(args, classified.arguments) || (command === null ? classified.command !== undefined
        : classified.command === undefined || !equal(command, classified.command))) return false;
    if (terminal.disposition === 'rejected' && command !== null || terminal.disposition === 'ran' && (!stdout || !stderr || command === null)) return false;
    const outcome = terminal.disposition === 'ran' ? terminal.outcome : null;
    if (outcome === 'oom') return false;
    const stream = (prefix: Uint8Array, proof: Pick<CodeToolsStream, 'truncated' | 'observedBytesAtLeast'>) =>
      ({ prefix: Buffer.from(prefix), text: '', prefixSha256: codeToolsSha256(prefix), truncated: proof.truncated, observedBytesAtLeast: proof.observedBytesAtLeast });
    const reply = toolReply(intent.callId, timestamp(intent.frame, intent.turn) + 2, terminal.disposition === 'ran' && outcome !== null
      ? { kind: 'ran', outcome, exitCode: terminal.exitCode, cleanup: 'role-open', stdout: stream(stdout!, terminal.stdout), stderr: stream(stderr!, terminal.stderr) }
      : { kind: 'rejected', reason: 'invalid-command' }, plan.limits.maxToolResultBytes);
    return !!reply && equal(result, JSON.stringify(reply));
  } });
}
