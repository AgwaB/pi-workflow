// Exact wire for the detached synthetic binding, never an installed provider.
import { readFileSync } from 'node:fs';
import { CODE_TOOLS_TOOL, CODE_TOOLS_TOOL_SHA256, codeToolsSha256 } from './goal-execution-code-tools-contract.js';
import type { ScienceCodeToolsPlan } from './goal-execution-science-request-plan.js';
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
  && byteLength(args.command) <= 65_536 ? args.command : undefined;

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

export function classify(msg: unknown, tick: number, enabled: boolean, seen: Set<string>, l: ScienceCodeToolsPlan['limits'], cap: boolean, disclose: Disclosure): Classified {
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
  const assistant = JSON.stringify({ role: 'assistant', stopReason: 'toolUse', timestamp: tick,
    content: msg.content.map(b => b === call ? { type: 'toolCall', id, name: 'sandbox_exec', arguments: args } : { type: 'text', text: b.text }) });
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
