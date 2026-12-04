// Parent-operated fixed qualification only. This cannot open a Goal campaign or accept any task inputs.
import { ANTHROPIC_CODE_TOOLS_PROBE as P, ANTHROPIC_PROBE_COMMANDS as COMMANDS, anthropicProbeContext, anthropicCodeToolsProbe,
  refineProbeToolSurface, type AnthropicProbeUse } from './goal-execution-code-tools-anthropic.js';
import type { CodeToolsAnthropicModel } from './goal-code-tools-qualification-pins.js';
import { exact, utf8 } from './goal-execution-code-tools-codec.js';
import { openGoalExtensionPaidWire, validateGoalExtensionModelDto, GOAL_EXTENSION_STREAM_CALL_COUNTING_NOTE,
  type GoalExtensionWireRecord } from './goal-execution-extension-wire.js';
import { captureGoalSdkExtensionProvenance } from './goal-execution-sdk-host.js';
import { openGoalRequestTransportScope } from './goal-request-transport-observer.js';

export const CODE_TOOLS_QUALIFICATION_COUNTING = Object.freeze({ ceiling: P.maxTurns, level: 'stream-call',
  note: GOAL_EXTENSION_STREAM_CALL_COUNTING_NOTE,
  extensionInternal: '401 rotation retry and relay fallback are extension-internal; the stream-call ceiling is not a physical-send ceiling.',
  sentCount: 'Observed outbound attempts (diagnostics channel events), not a physical send count or provider billing receipt.' });

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (code: string): never => { throw new Error(`QUALIFICATION_${code}`); };
const fixedOutput = (turn: number) => turn === 0 ? 'probe-one\n' : '1\n';
const replayBytes = 32 * 1024; // report/replay memory limit, not an OAuth wire cap

function probePayload(body: unknown, history: readonly AnthropicProbeUse[], model: CodeToolsAnthropicModel) {
  const P = anthropicCodeToolsProbe(model);
  if (!plain(body) || body.model !== P.model || body.max_tokens !== P.maxTokens || body.stream !== true
    || !exact(body.output_config, ['effort']) || body.output_config.effort !== P.effort
    || !exact(body.thinking, ['type', 'display']) || body.thinking.type !== 'adaptive' || body.thinking.display !== 'summarized'
    || !Array.isArray(body.messages))
    return fail('PAYLOAD');
  const links: Array<{ kind: string; id: string }> = [];
  for (const m of body.messages) {
    if (!plain(m) || !Array.isArray(m.content)) continue;
    for (const block of m.content) {
      if (!plain(block)) continue;
      if (block.type === 'tool_use') {
        const expected = history[links.length / 2];
        if (m.role !== 'assistant' || links.length % 2 !== 0 || !expected || block.id !== expected.id || block.name !== 'sandbox_exec'
          || !exact(block.input, ['command']) || block.input.command !== expected.command) return fail('PAYLOAD_USE');
        links.push({ kind: block.type, id: expected.id });
      } else if (block.type === 'tool_result') {
        const expected = history[(links.length - 1) / 2];
        if (m.role !== 'user' || links.length % 2 !== 1 || !expected || block.tool_use_id !== expected.id
          || block.is_error === true || block.content !== JSON.stringify({ exitCode: 0, stdout: expected.stdout })) return fail('PAYLOAD_RESULT');
        links.push({ kind: block.type, id: expected.id });
      }
    }
  }
  if (links.length !== history.length * 2) return fail('PAYLOAD_PAIRS');
  return refineProbeToolSurface(body, history.length < P.maxTools);
}

function parseMessage(message: unknown, turn: number, history: readonly AnthropicProbeUse[], model: CodeToolsAnthropicModel) {
  const P = anthropicCodeToolsProbe(model);
  if (!plain(message) || message.role !== 'assistant' || message.provider !== P.provider || message.api !== P.api
    || message.model !== P.model || !Array.isArray(message.content) || message.content.length > 16) return fail('MESSAGE');
  const replay: object[] = [];
  let call: { id: string; command: typeof COMMANDS[number] } | undefined, text = '', thinking = 0, signed = 0, redacted = 0;
  for (const block of message.content as unknown[]) {
    if (!plain(block)) return fail('BLOCK');
    if (exact(block, ['type', 'text']) && block.type === 'text' && utf8(block.text) && Buffer.byteLength(block.text) <= replayBytes) {
      text += block.text; replay.push({ type: 'text', text: block.text });
    } else if (block.type === 'thinking' && utf8(block.thinking) && Buffer.byteLength(block.thinking) <= replayBytes
      && (block.thinkingSignature === undefined || (utf8(block.thinkingSignature) && Buffer.byteLength(block.thinkingSignature) <= replayBytes))
      && (block.redacted === undefined || typeof block.redacted === 'boolean')) {
      const { thinking: reasoning, thinkingSignature, redacted: hidden } = block;
      thinking++; if (thinkingSignature) signed++; if (hidden) redacted++;
      replay.push({ type: 'thinking', thinking: reasoning, ...(thinkingSignature !== undefined ? { thinkingSignature } : {}),
        ...(hidden !== undefined ? { redacted: hidden } : {}) });
    } else if (block.type === 'toolCall' && exact(block, ['type', 'id', 'name', 'arguments'])) {
      const command = COMMANDS[turn];
      if (!command || call || block.name !== 'sandbox_exec' || typeof block.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(block.id)
        || history.some(h => h.id === block.id) || !exact(block.arguments, ['command']) || block.arguments.command !== command) return fail('CALL');
      call = { id: block.id, command };
      replay.push({ type: 'toolCall', id: call.id, name: 'sandbox_exec', arguments: { command } });
    } else return fail('BLOCK');
  }
  if (Buffer.byteLength(JSON.stringify(replay)) > replayBytes) return fail('REPLAY_SIZE');
  const stopReason = call ? 'toolUse' : 'stop';
  if (message.stopReason !== stopReason || (turn < P.maxTools ? !call : text.trim() !== 'probe-ok')) return fail('STOP');
  return { call, replay, shape: { stopReason, blocks: replay.length, thinking, signed, redacted, toolCalls: call ? 1 : 0 } };
}

type Receipt = {
  turn: number; countingLevel: 'stream-call'; wire: Omit<GoalExtensionWireRecord, 'transport'>;
  sentCount: number; channels: string[]; disposition: 'known' | 'unknown' | 'unsent';
  payload: { captured: number; pairedResults: number; toolsDeclared: boolean };
  response?: ReturnType<typeof parseMessage>['shape']; docker?: { exitCode: 0; command: string; stdout: string };
};
function wireSummary({ transport: _private, ...record }: GoalExtensionWireRecord) { return record; }

export async function qualifyRegisteredCodeToolsProbe(input: {
  registry: unknown; raw: object;
  model?: CodeToolsAnthropicModel;
  runFixedCommand: (command: typeof COMMANDS[number], signal?: AbortSignal) => Promise<string>;
  assertHostCurrent?: () => void;
  signal?: AbortSignal;
}) {
  const { registry, raw } = input, P = anthropicCodeToolsProbe(input.model);
  for (const [key, want] of [['api', P.api], ['provider', P.provider], ['id', P.model]] as const)
    if (Object.getOwnPropertyDescriptor(raw, key)?.value !== want) return fail('BINDING');
  const captured = captureGoalSdkExtensionProvenance(registry, raw, P.provider, P.model);
  const dto = validateGoalExtensionModelDto(raw, { provider: P.provider, model: P.model, effort: P.effort, maxTokens: P.maxTokens }, captured.provider, registry);
  const wire = openGoalExtensionPaidWire({ registry, raw, captured, dto, ceiling: P.maxTurns,
    ...(input.assertHostCurrent ? { assertHostCurrent: input.assertHostCurrent } : {}) });
  const turns: Receipt[] = [], history: AnthropicProbeUse[] = [];
  let stage = 'stream';
  try {
    for (let turn = 0; turn < P.maxTurns; turn++) {
      stage = 'stream';
      const signal = input.signal ? AbortSignal.any([AbortSignal.timeout(120_000), input.signal]) : AbortSignal.timeout(120_000);
      signal.throwIfAborted();
      const context = anthropicProbeContext(history, P.model), transport = openGoalRequestTransportScope();
      const payload = { captured: 0, pairedResults: history.length, toolsDeclared: turn < P.maxTools };
      const replay = [...history];
      const result = await transport.run(() => wire.frame(context, signal, body => {
        const refined = probePayload(body, replay, P.model);
        payload.captured++;
        return refined;
      }));
      const { record } = result, observed = record.transport, sentCount = transport.sentCount();
      const earlyError = observed?.responseEvents === 0 && observed.responseBytes === 0 && observed.terminal !== 'done'
        && ['STREAM_CALL_THREW', 'STREAM_ITERATION_THREW', 'PROVIDER_ERROR_EVENT'].includes(record.reason ?? '');
      const disposition = result.status === 'completed' ? 'known' : sentCount === 0 && earlyError && !signal.aborted ? 'unsent' : 'unknown';
      const receipt: Receipt = { turn: turn + 1, countingLevel: 'stream-call', wire: wireSummary(record), sentCount,
        channels: transport.channels(), disposition, payload };
      turns.push(receipt);
      // A failed qualification stops; it never reissues an unsent request or starts another turn.
      if (result.status !== 'completed') return { qualified: false, stage, streamCalls: wire.ledger().used, turns };
      stage = 'payload';
      if (!payload.captured) return fail('HOOK_NOT_OBSERVED');
      stage = 'usage';
      const usage = record.usage;
      if (!usage || usage.output < 1 || usage.output > P.maxTokens || usage.input + usage.cacheRead + usage.cacheWrite < 1) return fail('USAGE');
      stage = 'response';
      const parsed = parseMessage(result.message, turn, history, P.model);
      receipt.response = parsed.shape;
      if (parsed.call) {
        stage = 'docker';
        const { id, command } = parsed.call;
        input.signal?.throwIfAborted();
        const stdout = await input.runFixedCommand(command, input.signal);
        if (stdout !== fixedOutput(turn)) return fail('BROKER_RESULT');
        receipt.docker = { command, exitCode: 0, stdout };
        history.push({ id, command, stdout, replay: parsed.replay });
      }
    }
    return { qualified: true, stage: 'complete', streamCalls: wire.ledger().used, turns };
  } catch {
    return { qualified: false, stage, streamCalls: wire.ledger().used, turns };
  }
}
