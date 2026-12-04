import { request as httpsRequest } from "node:https";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { ClientRequest, IncomingMessage } from "node:http";
import { decodeGoalSdkBytes, validateGoalSdkLimits, validateGoalSdkWire, type GoalSdkLimits, type GoalSdkModel,
  type GoalSdkWireRequest } from "./goal-execution-sdk-realm.js";

/** Metadata only; NEVER contains auth headers, query values or SDK error text. */
export interface GoalHttpsEvidence {
  readonly requestSha256: string;
  readonly status: number | null;
  readonly responseBytes: number;
  readonly dispatched: boolean;
  readonly complete: boolean;
  readonly cancelled: boolean;
  readonly reason: string | null;
}
export interface GoalHttpsRequest {
  readonly response: Promise<Response>;
  readonly settled: Promise<GoalHttpsEvidence>;
  stop(): void;
}

/** One original fresh HTTPS request. No redirect, retry, pool, proxy discovery,
 * websocket, cookie jar or alternative endpoint. This is NOT paid authority:
 * the fixed original host must have genuine approval before entering here.
 * prepare MUST bind/release the existing root token, durable quota/coverage and
 * exact wire qualification, then await that SAME root's stable ledger barrier.
 * assertDispatchCurrent MUST synchronously consume that original one-use token.
 * There is no hook/await between it and the native HTTPS invocation. */
export function createGoalSdkHttpsRequest(input: Readonly<{
  wire: GoalSdkWireRequest; model: GoalSdkModel; limits: GoalSdkLimits;
  /** Fixed ORIGINAL monotonic job/agent deadline, never a renewed duration. */
  deadline?: number;
  prepare(commitment: string): Promise<void>;
  assertDispatchCurrent(commitment: string): void;
}>, signal: AbortSignal): GoalHttpsRequest {
  const started = performance.now();
  const { model, prepare, assertDispatchCurrent } = input;
  const limits = validateGoalSdkLimits(input.limits);
  if (input.deadline !== undefined && (typeof input.deadline !== "number" || !Number.isFinite(input.deadline) || input.deadline <= 0))
    throw new Error("Goal HTTPS fixed monotonic deadline invalid");
  const deadline = Math.min(started + limits.wallMs, input.deadline ?? Infinity);
  if (typeof prepare !== "function" || typeof assertDispatchCurrent !== "function")
    throw new Error("Goal HTTPS requires original host dispatch guards");
  const checked = validateGoalSdkWire(input.wire, model, limits);
  const wire = { ...checked, headers: checked.headers.map(pair => [pair[0], pair[1]] as [string, string]) };
  const body = decodeGoalSdkBytes(wire.bodyBase64, limits.requestBytes);
  const headers: Record<string, string> = Object.create(null);
  for (const [name, value] of wire.headers) {
    if (["host", "connection", "proxy-authorization", "proxy-connection", "transfer-encoding", "upgrade", "expect", "trailer", "te"].includes(name))
      throw new Error("Goal HTTPS unsupported transport header");
    if (name === "content-length" && value !== String(body.length))
      throw new Error("Goal HTTPS body length mismatch");
    if (name === "accept-encoding" && value !== "identity")
      throw new Error("Goal HTTPS response compression is unqualified");
    headers[name] = value;
  }
  headers["content-length"] = String(body.length);
  headers["accept-encoding"] = "identity";
  const url = new URL(wire.url);
  // The hash binds all request payload bytes and public target, never credentials.
  const requestSha256 = createHash("sha256").update(body).digest("hex");
  const commitment = createHash("sha256").update(JSON.stringify({ method: "POST",
    endpoint: url.origin + url.pathname, requestSha256, api: model.api, provider: model.provider, model: model.id })).digest("hex");
  let client: ClientRequest | undefined, incoming: IncomingMessage | undefined;
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let dispatched = false, ended = false, closed = false, responseResolved = false;
  let status: number | null = null, responseBytes = 0, cancelled = false, reason: string | null = null;
  let resolveResponse!: (value: Response) => void, rejectResponse!: (error: Error) => void;
  let resolveSettled!: (value: GoalHttpsEvidence) => void;
  const response = new Promise<Response>((resolve, reject) => { resolveResponse = resolve; rejectResponse = reject; });
  const settled = new Promise<GoalHttpsEvidence>(resolve => { resolveSettled = resolve; });
  void response.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (code: string | null, cancellation = false) => {
    if (closed) return;
    closed = true; reason = code; cancelled = cancellation;
    clearTimeout(timer); signal.removeEventListener("abort", abort);
    if (code) {
      const error = new Error("Goal original HTTPS transport stopped");
      if (!responseResolved) rejectResponse(error);
      try { streamController?.error(error); } catch { /* Already closed by the original reader. */ }
      incoming?.destroy(); client?.destroy();
    }
    resolveSettled(Object.freeze({ requestSha256, status, responseBytes, dispatched,
      complete: ended && code === null, cancelled, reason }));
  };
  const expired = () => {
    if (performance.now() < deadline) return false;
    finish("absolute-request-deadline"); return true;
  };
  const abort = () => finish("original-cancellation", true);
  signal.addEventListener("abort", abort, { once: true });
  timer = setTimeout(() => finish("absolute-request-deadline"), Math.max(1, deadline - performance.now()));
  if (signal.aborted) abort();
  const onResponse = (value: IncomingMessage) => {
    if (closed || !dispatched) { value.destroy(); if (!closed) finish("response-before-original-dispatch"); return; }
    incoming = value; status = value.statusCode ?? null;
    if (status === null || status < 200 || status > 599 ||
        (value.headers["content-encoding"] !== undefined && value.headers["content-encoding"] !== "identity")) {
      finish("unqualified-response-metadata"); return;
    }
    const length = value.headers["content-length"];
    if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > limits.responseBytes)) {
      finish("response-byte-ceiling"); return;
    }
    value.pause();
    value.once("error", () => finish("response-stream-error"));
    value.once("aborted", () => finish("response-aborted"));
    value.once("close", () => { if (!ended && !closed) finish("response-closed-before-eof"); });
    const noBody = status === 204 || status === 205 || status === 304;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        value.on("data", (chunk: Buffer) => {
          if (closed) return;
          responseBytes += chunk.length;
          if (!Number.isSafeInteger(responseBytes) || responseBytes > limits.responseBytes) {
            finish("response-byte-ceiling"); return;
          }
          if (!noBody) controller.enqueue(Uint8Array.from(chunk));
          if (!noBody && (controller.desiredSize ?? 0) <= 0) value.pause();
        });
        value.once("end", () => {
          if (closed) return;
          if (!value.complete) { finish("response-incomplete"); return; }
          ended = true; controller.close(); finish(null);
        });
      },
      pull() { if (!closed) value.resume(); },
      cancel() { finish("original-response-cancelled", true); },
    }, { highWaterMark: 65536, size: chunk => chunk.byteLength });
    try {
      const responseHeaders = new Headers();
      for (let index = 0; index < value.rawHeaders.length; index += 2)
        responseHeaders.append(value.rawHeaders[index], value.rawHeaders[index + 1]);
      const result = new Response(noBody ? null : stream, { status, headers: responseHeaders });
      responseResolved = true; resolveResponse(result);
      if (noBody) value.resume();
    } catch { finish("response-construction-failed"); }
  };
  void Promise.resolve().then(async () => {
    if (closed || expired()) return;
    await prepare(commitment);
    if (closed || expired()) return;
    signal.throwIfAborted();
    assertDispatchCurrent(commitment);
    if (closed || expired()) return; // stop()/synchronous work may outlive the timer's delivery.
    signal.throwIfAborted(); // A reentrant final guard cannot send after cancellation.
    dispatched = true; // Native invocation intent, never proof of server receipt.
    // NO callback, await, override, or alternative transport in this seam.
    client = httpsRequest(url, { method: "POST", headers, agent: false }, onResponse);
    client.once("error", () => finish("request-error"));
    client.once("upgrade", (_message, socket) => { socket.destroy(); finish("unqualified-upgrade"); });
    client.once("close", () => { if (!closed && !incoming) finish("request-closed-without-response"); });
    if (closed) { client.destroy(); return; }
    client.end(body);
  }).catch(() => finish("original-preparation-or-dispatch-failed"));
  return Object.freeze({ response, settled, stop: abort });
}
