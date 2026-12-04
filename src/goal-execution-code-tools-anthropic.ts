// Fixed synthetic qualification contract; never takes a task packet or arbitrary commands.
import { CODE_TOOLS_TOOL, codeToolsSha256 } from './goal-execution-code-tools-contract.js';
import { isCodeToolsAnthropicModel, type CodeToolsAnthropicModel } from './goal-code-tools-qualification-pins.js';
import { exact, nat, utf8 } from './goal-execution-code-tools-codec.js';

export const ANTHROPIC_CODE_TOOLS_PROBE = Object.freeze({ model: 'claude-sonnet-5-5', effort: 'low',
  provider: 'anthropic', api: 'cortexkit-anthropic-messages', pin: '@cortexkit/pi-anthropic-auth@2.6.0',
  maxTurns: 3, maxTools: 2, maxTokens: 256, maxInputTokens: 8192, maxBodyBytes: 4096, framingReserveBytes: 4096,
  maxResponseBytes: 4096, maxResultBytes: 256, maxEstimatedUsd: 0.601344 }); // illustrative $24/$15 per MTok; not a billing cap
export function anthropicCodeToolsProbe(model: unknown = ANTHROPIC_CODE_TOOLS_PROBE.model) {
  if (!isCodeToolsAnthropicModel(model)) throw new Error('CODE_TOOLS_PROBE_MODEL_NOT_ALLOWLISTED');
  return Object.freeze({ ...ANTHROPIC_CODE_TOOLS_PROBE, model });
}
export const ANTHROPIC_PROBE_COMMANDS = Object.freeze(['echo probe-one', "python -c 'print(1)'" ] as const);
const P = ANTHROPIC_CODE_TOOLS_PROBE, commands = ANTHROPIC_PROBE_COMMANDS;
const prompt = `This is a serialization test. Call sandbox_exec with command ${JSON.stringify(commands[0])}. After its result, call it with command ${JSON.stringify(commands[1])}. Then reply exactly probe-ok.`;
const knownId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(s);
const fits = (text: unknown, bytes: number): text is string => utf8(text) && Buffer.byteLength(text) <= bytes;
const fail = (label: string): never => { throw new Error(`CODE_TOOLS_ANTHROPIC_${label}`); };

export type AnthropicProbeUse = { readonly id: string; readonly command: string; readonly stdout: string; readonly replay?: readonly object[] };
type Use = AnthropicProbeUse;
export function anthropicProbeContext(history: readonly Use[], model?: CodeToolsAnthropicModel) {
  const P = anthropicCodeToolsProbe(model);
  if (!Array.isArray(history) || history.length > P.maxTools || new Set(history.map(h => h.id)).size !== history.length)
    fail('GEOMETRY');
  const messages: object[] = [{ role: 'user', content: prompt, timestamp: 1 }];
  for (const [i, h] of history.entries()) {
    if (!knownId(h.id) || h.command !== commands[i] || h.stdout !== (i === 0 ? 'probe-one\n' : '1\n')) fail('HISTORY');
    const text = JSON.stringify({ exitCode: 0, stdout: h.stdout });
    if (!fits(text, P.maxResultBytes)) fail('RESULT_CAP');
    messages.push({ role: 'assistant', api: P.api, provider: P.provider, model: P.model,
      stopReason: 'toolUse', timestamp: 2 * i + 2, content: h.replay ?? [{ type: 'toolCall', id: h.id, name: 'sandbox_exec', arguments: { command: h.command } }] },
      { role: 'toolResult', toolName: 'sandbox_exec', toolCallId: h.id, isError: false,
        timestamp: 2 * i + 3, content: [{ type: 'text', text }] });
  }
  return { messages, ...(history.length < P.maxTools ? { tools: [CODE_TOOLS_TOOL] } : {}) };
}

/** Hook for the pinned converter's PUBLIC synthetic body only. Production OAuth metadata is not admitted here. */
export function refineAnthropicProbePayload(body: unknown, toolsEnabled: boolean, model?: CodeToolsAnthropicModel) {
  const P = anthropicCodeToolsProbe(model);
  if (!exact(body, ['model', 'max_tokens', 'stream', 'system', 'messages', 'thinking', 'output_config', ...(toolsEnabled ? ['tools'] : [])])
    || body.model !== P.model || body.max_tokens !== P.maxTokens || body.stream !== true
    || !exact(body.output_config, ['effort']) || body.output_config.effort !== P.effort
    || !exact(body.thinking, ['type', 'display']) || body.thinking.type !== 'adaptive' || body.thinking.display !== 'summarized')
    return fail('PAYLOAD_DRIFT');
  return refineProbeToolSurface(body, toolsEnabled);
}

/** Same tool surface for synthetic and live conversion; live-only metadata is preserved. */
export function refineProbeToolSurface(body: Record<string, unknown>, toolsEnabled: boolean) {
  if (!toolsEnabled) {
    if ('tools' in body || 'tool_choice' in body) return fail('TOOL_SURFACE');
    return body;
  }
  if (!Array.isArray(body.tools) || body.tools.length !== 1 || 'tool_choice' in body) return fail('TOOL_SURFACE');
  const tool: unknown = body.tools[0];
  if (!exact(tool, ['name', 'description', 'input_schema', 'cache_control']) || tool.name !== CODE_TOOLS_TOOL.name
    || tool.description !== CODE_TOOLS_TOOL.description || !exact(tool.input_schema, ['type', 'properties', 'required'])
    || JSON.stringify(tool.input_schema.properties) !== JSON.stringify(CODE_TOOLS_TOOL.parameters.properties)
    || JSON.stringify(tool.input_schema.required) !== JSON.stringify(CODE_TOOLS_TOOL.parameters.required)
    || tool.input_schema.type !== 'object') return fail('TOOL_SURFACE');
  return { ...body, tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    tools: [{ ...tool, input_schema: { ...tool.input_schema, additionalProperties: false } }] };
}

export type ProbeUsage = { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number };
export interface ProbeReceipt { readonly requestSha256: string; readonly responseSha256: string; readonly attempts: 1; readonly usage: ProbeUsage }
const usage = (v: unknown): ProbeUsage => {
  if (!exact(v, ['input', 'output', 'cacheRead', 'cacheWrite']) || !nat(v.input) || !nat(v.output) || !nat(v.cacheRead) || !nat(v.cacheWrite)
    || v.input + v.cacheRead + v.cacheWrite > P.maxInputTokens || v.input + v.cacheRead + v.cacheWrite === 0 || v.output < 1 || v.output > P.maxTokens)
    return fail('USAGE_CAP');
  return { input: v.input, output: v.output, cacheRead: v.cacheRead, cacheWrite: v.cacheWrite };
};
export function verifyAnthropicProbeReceipt(request: string, terminal: string, receipt: unknown) {
  if (!fits(request, P.maxBodyBytes) || !fits(terminal, P.maxResponseBytes)) return fail('BODY_CAP');
  const decoded: unknown = JSON.parse(terminal);
  if (!exact(decoded, ['stopReason', 'content', 'usage'])) return fail('TERMINAL');
  const verifiedUsage = usage(decoded.usage);
  if (!exact(receipt, ['requestSha256', 'responseSha256', 'attempts', 'usage']) || receipt.attempts !== 1
    || receipt.requestSha256 !== codeToolsSha256(request) || receipt.responseSha256 !== codeToolsSha256(terminal)
    || JSON.stringify(usage(receipt.usage)) !== JSON.stringify(verifiedUsage)) return fail('RECEIPT_PARITY');
  return { usage: verifiedUsage, content: decoded.content, stopReason: decoded.stopReason };
}

/** Exactly two fixed, allowlisted commands. The fixture transport cannot execute tools by receiving the DTO. */
export async function rehearseAnthropicCodeToolsProbe(input: {
  readonly model?: CodeToolsAnthropicModel;
  readonly serialize: (context: ReturnType<typeof anthropicProbeContext>, toolsEnabled: boolean) => Promise<string>;
  readonly fakeSend: (bytes: Uint8Array, turn: number) => Promise<{ readonly terminal: string; readonly receipt: ProbeReceipt }>;
  readonly runFixedCommand: (command: typeof commands[number]) => Promise<string>;
}) {
  const history: Use[] = [], receipts: ProbeReceipt[] = [];
  for (let turn = 0; turn < P.maxTurns; turn++) {
    const request = await input.serialize(anthropicProbeContext(history, input.model), turn < P.maxTools);
    if (!fits(request, P.maxBodyBytes) || Buffer.byteLength(request) + P.framingReserveBytes > P.maxInputTokens) fail('BODY_CAP');
    // No retry of unknown/ambiguous outcomes. Even a fixture rejection terminates; there is no repeated send.
    const { terminal, receipt } = await input.fakeSend(Buffer.from(request), turn);
    const got = verifyAnthropicProbeReceipt(request, terminal, receipt);
    receipts.push({ requestSha256: receipt.requestSha256, responseSha256: receipt.responseSha256, attempts: 1, usage: got.usage });
    const content = got.content;
    if (!Array.isArray(content) || content.length !== 1) return fail('BLOCK_COUNT');
    const block: unknown = content[0];
    if (turn === P.maxTools) {
      if (got.stopReason !== 'stop' || !exact(block, ['type', 'text']) || block.type !== 'text' || block.text !== 'probe-ok') return fail('FINAL');
      return receipts;
    }
    const command = commands[turn]!;
    if (got.stopReason !== 'toolUse' || !exact(block, ['type', 'id', 'name', 'arguments']) || block.type !== 'toolCall'
      || block.name !== 'sandbox_exec' || !knownId(block.id) || history.some(h => h.id === block.id) || !exact(block.arguments, ['command'])
      || block.arguments.command !== command) return fail('CALL');
    const stdout = await input.runFixedCommand(command); // never pass through the model's string
    if (stdout !== (turn === 0 ? 'probe-one\n' : '1\n')) return fail('BROKER_RESULT');
    history.push({ id: block.id, command, stdout });
  }
  return fail('GEOMETRY');
}
