import { types } from "node:util";

/** Internal bounded observer, NOT a Goal/grant/SDK-origin issuer. Only the host
 * facade which pins the real public start/view pair may supply an operation.
 * No raw auth, source, driver or memory-queue promise enters cleanup. */
export interface InitialSdkOwnedAuth {
  readonly response: Promise<Readonly<{ ok: true; auth: Readonly<{ apiKey: string; headers: Readonly<Record<string, string>> }> }> | Readonly<{ ok: false }>>;
  readonly settled: Promise<void>;
  stop(): void;
}
const denied = Object.freeze({ ok: false as const });
const ownedObservers = new WeakSet<InitialSdkOwnedAuth>();
function own(value: unknown, names: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || types.isProxy(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw new Error("Initial SDK auth unavailable");
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (keys.length !== names.length || keys.some(key => typeof key !== "string" || !names.includes(key)) ||
      names.some(key => !descriptors[key] || !("value" in descriptors[key]!) || !descriptors[key]!.enumerable))
    throw new Error("Initial SDK auth unavailable");
  return Object.fromEntries(names.map(key => [key, descriptors[key]!.value]));
}
function authData(value: unknown): Readonly<{ apiKey: string; headers: Readonly<Record<string, string>> }> {
  if (!value || typeof value !== "object" || types.isProxy(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw new Error("Initial SDK auth unavailable");
  const rd = Object.getOwnPropertyDescriptors(value), rk = Reflect.ownKeys(rd);
  if (!rd.auth || rk.some(key => typeof key !== "string" || !["auth", "source", "env"].includes(key)) ||
      Object.values(rd).some(d => !("value" in d) || !d.enumerable)) throw new Error("Initial SDK auth unavailable");
  if (rd.source && rd.source.value !== undefined && (typeof rd.source.value !== "string" || rd.source.value.length > 256)) throw new Error("Initial SDK auth unavailable");
  if (rd.env && rd.env.value !== undefined) own(rd.env.value, []); // no env forwarding, command or ambient fallback
  const auth: unknown = rd.auth.value;
  if (!auth || typeof auth !== "object" || types.isProxy(auth)) throw new Error("Initial SDK auth unavailable");
  const descriptors = Object.getOwnPropertyDescriptors(auth), keys = Reflect.ownKeys(descriptors);
  if (![null, Object.prototype].includes(Object.getPrototypeOf(auth)) || keys.some(key =>
    typeof key !== "string" || !["apiKey", "headers", "baseUrl"].includes(key)) ||
    Object.values(descriptors).some(d => !("value" in d) || !d.enumerable)) throw new Error("Initial SDK auth unavailable");
  // SDK AuthResult can carry explicit undefined optional properties. An actual
  // endpoint override is still unsupported, never silently forwarded.
  if (descriptors.baseUrl?.value !== undefined) throw new Error("Initial SDK auth unavailable");
  const key: unknown = descriptors.apiKey?.value;
  if (typeof key !== "string" || key.length < 1 || key.length > 8192 || /[\x00-\x20\x7f]/.test(key))
    throw new Error("Initial SDK auth unavailable");
  const headers: Record<string, string> = Object.create(null), seen = new Set<string>();
  const input: unknown = descriptors.headers?.value;
  if (input !== undefined) {
    if (!input || typeof input !== "object" || types.isProxy(input) ||
        ![null, Object.prototype].includes(Object.getPrototypeOf(input))) throw new Error("Initial SDK auth unavailable");
    const ds = Object.getOwnPropertyDescriptors(input), ks = Reflect.ownKeys(ds);
    if (ks.length > 96) throw new Error("Initial SDK auth unavailable");
    for (const name of ks) {
      if (typeof name !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(name) || seen.has(name.toLowerCase()))
        throw new Error("Initial SDK auth unavailable");
      const d = ds[name]!;
      if (!("value" in d) || !d.enumerable || typeof d.value !== "string" || d.value.length > 8192 || /[\x00-\x1f\x7f]/.test(d.value))
        throw new Error("Initial SDK auth unavailable");
      seen.add(name.toLowerCase()); headers[name] = d.value;
    }
  }
  // Bound the encrypted reply as well as individual fields. No secret is logged.
  if (Buffer.byteLength(JSON.stringify({ apiKey: key, headers }), "utf8") > 32768)
    throw new Error("Initial SDK auth unavailable");
  // Primitive copies only; no getter, proxy, thenable, environment or endpoint override.
  return Object.freeze({ apiKey: key, headers: Object.freeze(headers) });
}
export function observeInitialSdkOwnedAuth(input: {
  operation: unknown; readView(): unknown; provider: string; model: string; epoch: number;
  signal: AbortSignal; timeoutMs: number; check(): void;
  /** Synchronous registration. Caller retains this resource through terminal. */
  register(resource: InitialSdkOwnedAuth): void;
}): InitialSdkOwnedAuth {
  const op = own(input.operation, ["response", "settled", "stop"]);
  if (!types.isPromise(op.response) || !types.isPromise(op.settled) || typeof op.stop !== "function" || types.isProxy(op.stop))
    throw new Error("Initial SDK auth unavailable");
  try {
    const v = own(input.readView(), ["schema", "providerId", "modelId", "epoch", "credentialEffects", "timeoutMs"]);
    if (v.schema !== "sdk-owned-request-auth-operation/v1" || v.providerId !== input.provider || v.modelId !== input.model ||
        v.epoch !== input.epoch || v.credentialEffects !== "no-refresh-no-command" || v.timeoutMs !== input.timeoutMs ||
        !Number.isInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 30000)
      throw new Error("Initial SDK auth unavailable");
  } catch {
    // The host's pinned SDK start/view pair supplies this operation. If origin
    // validation fails, stop in this same synchronous stack before native jobs
    // can dispatch. Do not adopt a terminal without the SDK's private membership.
    try { Reflect.apply(op.stop, input.operation, []); } catch { /* secret-free refusal */ }
    throw new Error("Initial SDK auth unavailable");
  }
  const rawResponse = op.response as Promise<unknown>, fixedTerminal = op.settled as Promise<void>, rawStop = op.stop;
  let closed = false, timer: ReturnType<typeof setTimeout> | undefined;
  let resolveResponse!: (value: Awaited<InitialSdkOwnedAuth["response"]>) => void;
  const response: InitialSdkOwnedAuth["response"] = new Promise(resolve => { resolveResponse = resolve; });
  const detach = () => { clearTimeout(timer); input.signal.removeEventListener("abort", stop); };
  const stop = () => {
    if (closed) return; closed = true; detach();
    try { Reflect.apply(rawStop, input.operation, []); } catch { /* no raw SDK error export */ } finally { resolveResponse(denied); }
  };
  const resource: InitialSdkOwnedAuth = Object.freeze({ response, settled: fixedTerminal, stop });
  ownedObservers.add(resource);
  // Publish fixed cleanup BEFORE scheduling any observation or awaiting auth.
  try { input.register(resource); input.check(); input.signal.throwIfAborted(); }
  catch { stop(); return resource; }
  input.signal.addEventListener("abort", stop, { once: true });
  timer = setTimeout(stop, input.timeoutMs);
  if (input.signal.aborted) stop();
  Promise.prototype.then.call(rawResponse, (value: unknown) => {
    if (closed) return;
    try {
      input.check(); input.signal.throwIfAborted();
      const r = own(value, ["ok", "resolution"]);
      if (r.ok !== true) { stop(); return; }
      const auth = authData(r.resolution);
      input.check(); input.signal.throwIfAborted();
      closed = true; detach();
      try { Reflect.apply(rawStop, input.operation, []); } catch { resolveResponse(denied); return; }
      resolveResponse(Object.freeze({ ok: true as const, auth }));
    } catch { stop(); }
  }, () => stop());
  return resource;
}

/** TCB cleanup only: original local transport plus this module's observers of
 * SDK-attested fixed FileJobs. Never pass auth/response/currentness/driver or
 * memory queues here. This function issues no request or effect authority. */
export async function joinInitialSdkOwnedCleanup(transport: Promise<void>, resources: ReadonlySet<InitialSdkOwnedAuth>): Promise<void> {
  const failures: unknown[] = [];
  try { await transport; } catch (error) { failures.push(error); }
  const terminals: Promise<void>[] = [];
  for (const resource of resources) {
    if (!ownedObservers.has(resource)) { failures.push(new Error("Initial SDK cleanup observer unavailable")); continue; }
    terminals.push(resource.settled);
  }
  // One rejection must not skip another actual native unlock terminal.
  for (const result of await Promise.allSettled(terminals))
    if (result.status === "rejected") failures.push(result.reason);
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Initial SDK cleanup failed");
}
