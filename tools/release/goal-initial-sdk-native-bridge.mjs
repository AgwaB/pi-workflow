import { createHash, randomBytes } from "node:crypto";
import { types } from "node:util";
import { composeInitialSdkNativeAuth } from "./goal-initial-sdk-native-composition.mjs";

const denied = () => Error("Goal initial native bridge refused");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
/** Trusted-child mechanics, NOT a Goal/H1/Root issuer. Production exchange must
 * be the SAME authenticated original session, whose host keeps entry CLOSED.
 * No provider registration, runtime credentials, SDK private methods or event
 * forwarding. Successful native streams and every callback retain identity. */
export function composeInitialNativeRequestBridge({ agent, declaredModel, exchange, createAssistantMessageEventStream, timeoutMs = 30000 }) {
  if (typeof exchange !== "function" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw denied();
  const originalStream = agent.streamFunction;
  let frame, retired = false;
  const requests = new Set(), terminals = new Set();
  // Bounded observation only; never join the raw exchange or native result.
  const observe = (invoke, signal) => new Promise((resolve, reject) => {
    let done = false;
    const stop = new AbortController();
    const finish = (ok, value) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener("abort", abort);
      stop.abort(); ok ? resolve(value) : reject(denied()); };
    const abort = () => finish(false);
    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    try { const raw = invoke(stop.signal);
      if (!types.isPromise(raw)) { finish(true, raw); return; }
      Promise.prototype.then.call(raw, value => finish(true, value), abort);
    } catch { abort(); }
  });
  const check = f => { if (!f || retired || f.finished || f.signal.aborted || frame !== f) throw denied(); };
  const send = (f, action, fields = {}, signal = f.signal) => observe(stop => exchange(
    { id: f.id, commitment: f.commitment, action, ...fields }, { operationId: f.id, fingerprint: f.commitment }, stop), signal);
  const ack = async (f, action, fields, signal) => { const result = await send(f, action, fields, signal);
    if (result?.status !== "acknowledged") throw denied(); };
  const complete = (f, action, fields = {}) => {
    if (f.finished) return f.finished;
    // A fresh bounded transport observation can classify cancellation even when
    // the native signal is already aborted. No original signal is replaced at send.
    f.finished = ack(f, action, fields, null).finally(() => {
      clearTimeout(f.timer); f.signal.removeEventListener("abort", f.abort); requests.delete(f); if (frame === f) frame = undefined;
    });
    terminals.add(f.finished); void f.finished.catch(() => undefined);
    return f.finished;
  };
  const noSend = f => f.authResolved && !f.wireBound
    ? complete(f, "initial-unsent", { unsent: "cancelled-before-send" }) : complete(f, "unknown");
  const streamWithWireGuard = function(model, context, options) {
    const f = frame; check(f);
    if (f.dispatched || model !== f.model || options?.signal !== f.signal ||
        (options.transport !== undefined && !["auto", "sse"].includes(options.transport)) ||
        (options.maxTokens !== undefined && (!Number.isSafeInteger(options.maxTokens) || options.maxTokens < 16 || options.maxTokens > 10000000))) throw denied();
    f.dispatched = true;
    const physicalFetch = options.fetch ?? globalThis.fetch;
    const fetch = async (url, init) => {
      check(f); if (f.wireBound || f.wireAttempted) throw denied(); f.wireAttempted = true;
      const body = init?.body;
      const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : ArrayBuffer.isView(body)
        ? Buffer.from(new Uint8Array(body.buffer, body.byteOffset, body.byteLength)) : body instanceof ArrayBuffer ? Buffer.from(new Uint8Array(body)) : undefined;
      if (!bytes || init?.signal !== f.signal && init?.signal?.aborted) throw denied();
      // Exact native bytes, not decoded/guessed JSON or an SDK view as authority.
      const wireCommitment = sha(JSON.stringify({ url: String(url), method: init?.method, bodyBytes: bytes.length, bodyHash: sha(bytes) }));
      try {
        await ack(f, "initial-wire", { wireCommitment }); f.wireBound = true; check(f);
        f.sent = true; // synchronous handoff: any throw/rejection is UNKNOWN
        return await physicalFetch(url, { ...init, body: typeof body === "string" ? body : bytes });
      } catch { await complete(f, "unknown").catch(() => undefined); throw denied(); }
    };
    // ONLY public original StreamFn options. Original auth/projection/native
    // payload/response/provider-event callbacks are not substituted.
    let native;
    try { native = Reflect.apply(originalStream, undefined, [model, context, { ...options, fetch, maxRetries: 0, transport: "sse" }]); }
    catch { void noSend(f).catch(() => undefined); throw denied(); }
    const watch = actual => {
      // Native completion remains owned by the original SDK request/signal.
      // The auth/ACK observation bound must not impose a second model deadline.
      // Observe/discard this native result; Root/child cleanup never joins it.
      const result = actual.result();
      if (!types.isPromise(result)) throw denied();
      void Promise.prototype.then.call(result, message => {
        if (f.finished) return;
        if (!f.sent || !f.wireBound) return noSend(f);
        const known = message.stopReason === "stop" || message.stopReason === "toolUse" || message.stopReason === "length";
        return complete(f, "settle", { known: known && Number.isSafeInteger(message.usage?.totalTokens) && message.usage.totalTokens > 0 });
      }, () => noSend(f)).catch(() => noSend(f)).catch(() => undefined);
      return actual;
    };
    // Promise observers do not replace the original stream or consume its iterator.
    if (types.isPromise(native)) void Promise.prototype.then.call(native, watch, () => noSend(f)).catch(() => undefined);
    else watch(native);
    return native;
  };
  agent.streamFunction = streamWithWireGuard;
  let composition;
  try { composition = composeInitialSdkNativeAuth({ agent, declaredModel, createAssistantMessageEventStream,
    async reserveAuth({ model, signal }) {
      const previous = frame;
      if (previous) {
        // A completed native request may still own its bounded final ACK.
        // Wait only for that fixed terminal, never the raw native result.
        if (!previous.finished) throw denied();
        await observe(() => previous.finished, signal);
      }
      if (retired || frame || signal.aborted) throw denied();
      const id = randomBytes(24).toString("hex"), commitment = sha(JSON.stringify({ schema: "goal-initial-intent-v1", id, model: declaredModel }));
      const f = { id, commitment, model, signal, authResolved: false, wireBound: false, wireAttempted: false, dispatched: false, sent: false };
      frame = f; requests.add(f);
      f.timer = setTimeout(() => { void noSend(f).catch(() => undefined); }, timeoutMs);
      f.abort = () => { if (f.authResolved) void noSend(f).catch(() => undefined); };
      signal.addEventListener("abort", f.abort, { once: true });
      try {
        await ack(f, "initial-reserve", { model: declaredModel }); check(f);
        await ack(f, "release"); check(f); // SAME request/peer release ACK before auth
        const result = await send(f, "initial-auth"); check(f);
        if (result?.status === "denied") { await complete(f, "initial-unsent", { unsent: "auth-refused" }); throw denied(); }
        if (result?.status !== "resolved") throw denied();
        f.authResolved = true; clearTimeout(f.timer); return result.auth;
      } catch { if (!f.finished) await complete(f, "unknown").catch(() => undefined); throw denied(); }
    } });
  } catch (error) { agent.streamFunction = originalStream; throw error; }
  return Object.freeze({
    summarySupport: composition.summarySupport,
    assertCurrent() { composition.assertCurrent(); if (retired) throw denied(); },
    async settle() { // Call only after the original SDK print/request lifecycle.
      // Unused prepared frames can be classified without a native send. A still
      // running SDK request is not a cleanup resource and is never joined here.
      for (const f of requests) {
        if (!f.dispatched && !f.finished) void noSend(f).catch(() => undefined);
        else if (!f.finished) throw denied();
      }
      for (;;) { const current = [...terminals]; const results = await Promise.allSettled(current);
        if (results.some(result => result.status === "rejected")) throw denied();
        if (current.length === terminals.size) return;
      }
    },
    retire() { retired = true; composition.retire(); for (const f of requests) void noSend(f).catch(() => undefined); },
  });
}
