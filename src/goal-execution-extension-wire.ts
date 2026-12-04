import { types } from "node:util";
import { frozen } from "./goal-json.js";
import { assertGoalSdkExtensionProvenanceCurrent, type GoalSdkHostExtensionAuthSource } from "./goal-execution-sdk-host.js";
import { assertGoalExtensionDefinitionMatches, assertGoalExtensionRuntimeDefinition, type GoalExtensionModelDto } from "./goal-execution-extension-dto.js";

export { validateGoalExtensionModelDto, type GoalExtensionModelDto } from "./goal-execution-extension-dto.js";

/** GY PAID wire for OWNER-PINNED extension providers. Each frame is dispatched through the
 * registered provider's OWN streamSimple (pi-ai ApiStreamSimpleFunction contract), captured by
 * reference at open and re-verified (same object, same function, same pin identity, same
 * definition, host model current) before EVERY call. Counted per stream call against a ceiling
 * reserved BEFORE the call. Usage only from the final AssistantMessage. Ambiguity → UNKNOWN,
 * consumed, wire poisoned, never retried. The harness reads no credentials. */
export const GOAL_EXTENSION_STREAM_CALL_COUNTING_NOTE =
  "Counted once per SDK stream call; provider-internal retries are not visible at this level.";

export interface GoalExtensionWireUsage { input: number; output: number; cacheRead: number; cacheWrite: number; tokens: number }
export interface GoalExtensionWireRecord {
  readonly frame: number;
  readonly countingLevel: "stream-call";
  readonly countingNote: string;
  readonly provenanceKind: "pinned-extension";
  readonly provenance: Readonly<{ name: string; version: string; identityHash: string; providerId: string; api: string }>;
  readonly dtoHash: string;
  readonly status: "completed" | "UNKNOWN";
  readonly usage?: Readonly<GoalExtensionWireUsage>;
  readonly stopReason?: string;
  readonly reason?: string;
  /** JX: bounded provider refusal category label (only with stopReason "refusal"). */
  readonly refusalCategory?: string;
  /** JV-C1: secret-free transport facts of an UNKNOWN frame (counts and closed tokens only, never content). */
  readonly transport?: GoalExtensionWireTransport;
}
/** JV-C1: what the stream call delivered before it ended UNKNOWN. `responseEvents` counts stream events other than the
 * SDK's own local "start" and the terminal; `responseBytes` is the UTF-8 byte count of streamed deltas (no content kept);
 * `terminalUsage`/`terminalStopReason` come from the terminal AssistantMessage (the SDK's error message carries usage). */
export interface GoalExtensionWireTransport {
  readonly streamCalled: boolean;
  readonly events: number;
  readonly responseEvents: number;
  readonly responseBytes: number;
  readonly firstEvent: string | null;
  readonly terminal: "done" | "error" | null;
  readonly terminalStopReason?: string;
  readonly terminalUsage?: Readonly<GoalExtensionWireUsage>;
  /** LA (a8 runs 54..198): the error that ended the stream (terminal error event, or a throw of the stream call or its
   * iteration): a closed class token, the error name, an HTTP status when one is stated, and the error text truncated to
   * 300 chars with credential-shaped substrings redacted. Never prompt or response content (only the error's own text). */
  readonly terminalError?: GoalExtensionWireError;
  /** LA: wall time from the stream call to the end of the frame (ms). */
  readonly elapsedMs?: number;
}
export interface GoalExtensionWireError {
  readonly errorClass: string; readonly name: string | null; readonly status: number | null; readonly message: string | null;
}
const ERROR_TEXT_MAX = 300;
/** LA: credential-shaped substrings are never persisted (API keys, bearer/OAuth tokens, key=value secrets, long base64/hex runs). */
function redactGoalExtensionErrorText(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/gu, "[redacted]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{8,}/giu, "$1 [redacted]")
    .replace(/\b(api[_-]?key|x-api-key|authorization|access[_-]?token|refresh[_-]?token|token|secret|password|cookie)(["']?\s*[:=]\s*["']?)[^\s"',}]{4,}/giu, "$1$2[redacted]")
    .replace(/[A-Za-z0-9+\/_-]{40,}={0,2}/gu, "[redacted]");
}
/** LA: a closed, content-free description of the error that ended a frame. Pure. */
export function goalExtensionWireErrorOf(error: unknown, terminalMessage?: unknown): GoalExtensionWireError {
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  let raw = terminalMessage !== undefined ? text(ownValue(terminalMessage, "errorMessage")) : null;
  let name: string | null = null, status: number | null = null, code: string | null = null;
  if (error && typeof error === "object" && !types.isProxy(error)) {
    name = text(ownValue(error, "name")) ?? (error instanceof Error ? error.name : null);
    raw ??= text(ownValue(error, "message")) ?? (error instanceof Error ? error.message : null);
    code = text(ownValue(error, "code")) ?? text(ownValue(ownValue(error, "cause"), "code"));
    const s = ownValue(error, "status") ?? ownValue(error, "statusCode");
    if (typeof s === "number" && Number.isSafeInteger(s) && s >= 100 && s <= 599) status = s;
  } else if (typeof error === "string") raw ??= error;
  let errorClass = "other";
  // Anthropic mid-stream SSE error (cortexkit stream.js throws JSON.stringify(event)): {"type":"error","error":{"type":...}}.
  const json = raw && raw.trim().startsWith("{") ? (() => { try { return JSON.parse(raw!) as unknown; } catch { return null; } })() : null;
  const inner = ownValue(ownValue(json, "error"), "type");
  if (typeof inner === "string" && TOKEN.test(inner)) errorClass = inner;
  else if (code && /^[A-Z][A-Z0-9_]{1,40}$/u.test(code)) errorClass = code.toLowerCase().slice(0, 32).replace(/[^a-z_]/gu, "_");
  else if (raw && /overloaded/iu.test(raw)) errorClass = "overloaded_error";
  else if (raw && /terminated|other side closed|socket hang up|ECONNRESET/iu.test(raw)) errorClass = "connection_terminated";
  else if (raw && /fetch failed/iu.test(raw)) errorClass = "fetch_failed";
  else if (raw && /timed? ?out|timeout/iu.test(raw)) errorClass = "timeout";
  else if (raw && /abort/iu.test(raw)) errorClass = "aborted";
  if (status === null && raw) { const m = /\b(?:status|HTTP)[^0-9]{0,8}([45][0-9]{2})\b/iu.exec(raw); if (m) status = Number(m[1]); }
  const safeName = name && /^[A-Za-z][A-Za-z0-9_$]{0,63}$/u.test(name) ? name : null;
  const message = raw === null ? null : redactGoalExtensionErrorText(raw).slice(0, ERROR_TEXT_MAX);
  return frozen({ errorClass, name: safeName, status, message });
}
/** JV-C2: an UNKNOWN frame for which the provider provably billed nothing, from transport facts only (never error text):
 * the stream call threw synchronously, or no response event/byte arrived and the terminal message (if any) reports zero
 * usage. Anything after a first response event or byte, or with any non-zero usage, is NOT unbilled. */
export function goalExtensionWireFrameUnbilled(record: unknown): boolean {
  const r = record as GoalExtensionWireRecord | null;
  if (!r || typeof r !== "object" || r.status !== "UNKNOWN") return false;
  const t = r.transport;
  if (!t || typeof t !== "object") return false;
  if (!t.streamCalled) return r.reason === "STREAM_CALL_THREW" && t.events === 0;
  if (!count(t.events) || !count(t.responseEvents) || !count(t.responseBytes)) return false;
  if (t.responseEvents !== 0 || t.responseBytes !== 0) return false;
  const u = t.terminalUsage;
  if (u !== undefined && (u.input | u.output | u.cacheRead | u.cacheWrite) !== 0) return false;
  if (t.terminal === "done") return false;
  // An error terminal must carry usage (the SDK error message does) to prove zero; no terminal at all = nothing arrived.
  return t.terminal === "error" ? u !== undefined : t.events <= 1;
}
const TOKEN = /^[a-z][a-z_]{0,31}$/;
/** JX: the pinned extension's exact refusal label (stream.js message_delta: bounded labels only, never provider text). */
const REFUSAL_LABEL = /^Claude refused this request \(stop_reason: refusal(?:, category: ([a-z0-9_]{1,40}))?\)\.$/;
/** JX: a terminal error message that is provably a provider refusal: stopReason "error", the exact closed-format
 * refusal label as errorMessage, and complete usage counters. Anything else (HTTP/transport/other errors, aborts,
 * missing usage, any other wording) returns null and stays UNKNOWN. */
export function goalExtensionProviderRefusal(message: unknown): Readonly<{ category: string | null; usage: GoalExtensionWireUsage }> | null {
  if (ownValue(message, "stopReason") !== "error") return null;
  const label = ownValue(message, "errorMessage");
  const match = typeof label === "string" ? REFUSAL_LABEL.exec(label) : null;
  const usage = usageOf(message);
  if (!match || !usage) return null;
  return frozen({ category: match[1] ?? null, usage: frozen({ ...usage }) });
}
type GoalExtensionPayloadHook = (body: unknown) => unknown;
export interface GoalExtensionPaidWire {
  frame(context: unknown, signal?: AbortSignal, onPayload?: GoalExtensionPayloadHook): Promise<Readonly<{ status: "completed" | "UNKNOWN"; message?: unknown; record: GoalExtensionWireRecord }>>;
  ledger(): Readonly<{ used: number; ceiling: number; records: readonly GoalExtensionWireRecord[] }>;
}
type Captured = Readonly<{ provider: object; record: Readonly<GoalSdkHostExtensionAuthSource> }>;

function refuse(reason: string): never { throw new Error(`GOAL_EXTENSION_${reason}`); }
function ownValue(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object" || types.isProxy(value)) return undefined;
  const d = Object.getOwnPropertyDescriptor(value, key);
  return d && "value" in d ? d.value : undefined;
}
const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
function usageOf(message: unknown): GoalExtensionWireUsage | undefined {
  const u = ownValue(message, "usage");
  const [input, output, cacheRead, cacheWrite] = ["input", "output", "cacheRead", "cacheWrite"].map((k) => ownValue(u, k));
  if (![input, output, cacheRead, cacheWrite].every(count)) return undefined;
  const n = (v: unknown) => v as number;
  return { input: n(input), output: n(output), cacheRead: n(cacheRead), cacheWrite: n(cacheWrite), tokens: n(input) + n(cacheWrite) + n(output) };
}

export function openGoalExtensionPaidWire(input: Readonly<{
  registry: unknown; raw: object; captured: Captured; dto: GoalExtensionModelDto; ceiling: number;
  /** sdk-host assertWorkflowGoalSdkModelWireCurrent(handle) for live custody; optional for pure seams. */
  assertHostCurrent?: () => unknown;
}>): GoalExtensionPaidWire {
  const { registry, raw, captured, dto, ceiling, assertHostCurrent } = input;
  if (!Number.isSafeInteger(ceiling) || ceiling < 1) refuse("CEILING_REQUIRED");
  const provider = captured.provider, record = captured.record;
  // Identity at open: same registered object, pinned identity current, definition matches the DTO model.
  try {
    assertGoalSdkExtensionProvenanceCurrent(registry, raw, captured);
    assertGoalExtensionRuntimeDefinition(raw, registry, provider, record.modelId);
    assertGoalExtensionDefinitionMatches(dto.model, raw);
  } catch { refuse("IDENTITY_DRIFT"); }
  const streamSimple = ownValue(provider, "streamSimple");
  if (typeof streamSimple !== "function") refuse("STREAM_FUNCTION_REQUIRED");
  const provenance = frozen({ name: record.name, version: record.version, identityHash: record.identityHash,
    providerId: record.providerId, api: record.api });
  const records: GoalExtensionWireRecord[] = [];
  let used = 0, poisoned = false, busy = false;
  const verify = () => {
    try {
      assertGoalSdkExtensionProvenanceCurrent(registry, raw, captured);
      if (ownValue(provider, "streamSimple") !== streamSimple) refuse("STREAM_FUNCTION_CHANGED");
      assertGoalExtensionRuntimeDefinition(raw, registry, provider, record.modelId);
      assertHostCurrent?.();
    } catch { poisoned = true; refuse("IDENTITY_DRIFT"); }
  };
  const push = (r: Omit<GoalExtensionWireRecord, "countingLevel" | "countingNote" | "provenanceKind" | "provenance" | "dtoHash">) => {
    const full = frozen({ ...r, countingLevel: "stream-call" as const, countingNote: GOAL_EXTENSION_STREAM_CALL_COUNTING_NOTE,
      provenanceKind: "pinned-extension" as const, provenance, dtoHash: dto.dtoHash }) as GoalExtensionWireRecord;
    records.push(full);
    return full;
  };
  return Object.freeze({
    async frame(context: unknown, signal?: AbortSignal, onPayload?: GoalExtensionPayloadHook) {
      if (poisoned) refuse("WIRE_POISONED");
      if (busy) refuse("WIRE_BUSY");
      verify();
      if (used >= ceiling) refuse("REQUEST_CEILING_REACHED");
      busy = true;
      const frame = ++used; // reserved BEFORE the stream call
      const frameStartedAt = Date.now();
      let terminalError: GoalExtensionWireError | undefined;
      // JV-C1: transport facts gathered as the stream runs (counts/tokens only).
      let streamCalled = false, events = 0, responseEvents = 0, responseBytes = 0, firstEvent: string | null = null;
      let terminal: { type: string; message?: unknown } | undefined, terminals = 0;
      const transport = (): GoalExtensionWireTransport => {
        const usage = terminal ? usageOf(terminal.message) : undefined, stop = terminal ? ownValue(terminal.message, "stopReason") : undefined;
        return frozen({ streamCalled, events, responseEvents, responseBytes, firstEvent,
          terminal: terminal ? (terminal.type as "done" | "error") : null,
          ...(typeof stop === "string" && TOKEN.test(stop) ? { terminalStopReason: stop } : {}),
          ...(usage ? { terminalUsage: frozen({ ...usage }) } : {}),
          ...(terminalError ? { terminalError } : {}), elapsedMs: Math.max(0, Date.now() - frameStartedAt) }) as GoalExtensionWireTransport;
      };
      const unknown = (reason: string) => { poisoned = true;
        return { status: "UNKNOWN" as const, record: push({ frame, status: "UNKNOWN", reason, transport: transport() }) }; };
      try {
        let stream: unknown;
        try {
          stream = (streamSimple as (...a: unknown[]) => unknown).call(provider, raw, context,
            { ...dto.options, ...(signal ? { signal } : {}), ...(onPayload ? { onPayload } : {}) });
        } catch (error) { terminalError = goalExtensionWireErrorOf(error); return unknown("STREAM_CALL_THREW"); }
        streamCalled = true;
        try {
          for await (const event of stream as AsyncIterable<unknown>) {
            const type = ownValue(event, "type");
            events++;
            if (firstEvent === null) firstEvent = typeof type === "string" && TOKEN.test(type) ? type : "other";
            if (type === "done" || type === "error") {
              terminals++;
              terminal = { type, message: ownValue(event, type === "done" ? "message" : "error") };
            } else if (type !== "start") {
              responseEvents++;
              const delta = ownValue(event, "delta");
              if (typeof delta === "string") responseBytes += Buffer.byteLength(delta, "utf8");
            }
          }
        } catch (error) { terminalError = goalExtensionWireErrorOf(error); return unknown("STREAM_ITERATION_THREW"); }
        if (terminals !== 1 || !terminal) return unknown(terminals ? "MULTIPLE_TERMINAL_EVENTS" : "NO_TERMINAL_EVENT");
        // JX: a provider refusal (stop_reason "refusal") is a DEFINITE provider outcome, not ambiguity: the pinned
        // extension ends it as an error terminal whose message is the exact closed-format refusal label with usage.
        // It settles "completed" with stopReason "refusal", its usage, and NO content (never a handoff/answer).
        const refusal = terminal.type === "error" ? goalExtensionProviderRefusal(terminal.message) : null;
        if (terminal.type !== "done" && !refusal) {
          terminalError = goalExtensionWireErrorOf(terminal.message, terminal.message);
          return unknown("PROVIDER_ERROR_EVENT");
        }
        const result = ownValue(stream, "result") ?? (stream && typeof stream === "object" ? (stream as { result?: unknown }).result : undefined);
        if (typeof result === "function") {
          let final: unknown;
          try { final = await (result as () => unknown).call(stream); } catch { return unknown("RESULT_THREW"); }
          if (final !== terminal.message) return unknown("RESULT_MISMATCH");
        }
        if (signal?.aborted) return unknown("ABORTED");
        if (refusal) {
          const { errorMessage: _label, ...rest } = terminal.message as Record<string, unknown>;
          const message = frozen({ ...rest, content: [], stopReason: "refusal" });
          return { status: "completed" as const, message, record: push({ frame, status: "completed", usage: refusal.usage, stopReason: "refusal",
            ...(refusal.category ? { refusalCategory: refusal.category } : {}) }) };
        }
        const usage = usageOf(terminal.message), stopReason = ownValue(terminal.message, "stopReason");
        if (!usage || typeof stopReason !== "string" || stopReason === "error" || stopReason === "aborted")
          return unknown("AMBIGUOUS_FINAL_MESSAGE");
        return { status: "completed" as const, message: terminal.message, record: push({ frame, status: "completed", usage, stopReason }) };
      } finally { busy = false; }
    },
    ledger() { return frozen({ used, ceiling, records: [...records] }); },
  });
}
