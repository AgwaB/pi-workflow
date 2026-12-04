import { types } from "node:util";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// Owner-local SDK location, self-contained so this hash-pinned helper has no
// unpinned local import: PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG (absolute) else the
// ignored, untracked ../../internal/goal-initial-sdk.json. Absent/invalid =>
// module load refuses (fail-closed); never a home-path literal.
function initialSdkPackage() {
  const exact = (v) => typeof v === "string" && isAbsolute(v) && normalize(v) === v && !v.includes("\0") ? v : "";
  const fromEnv = process.env.PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG;
  const path = fromEnv !== undefined ? exact(fromEnv) : join(resolve(dirname(fileURLToPath(import.meta.url)), "../.."), "internal", "goal-initial-sdk.json");
  const held = path ? lstatSync(path, { throwIfNoEntry: false }) : undefined;
  if (!held || !held.isFile() || held.isSymbolicLink() || held.uid !== process.getuid?.() || (Number(held.mode) & 0o022) !== 0) throw new Error("Goal initial SDK request refused");
  const sdkPackage = exact(JSON.parse(readFileSync(path, "utf8")).sdkPackage);
  if (!sdkPackage) throw new Error("Goal initial SDK request refused");
  return sdkPackage;
}
const { Agent } = await import(pathToFileURL(join(initialSdkPackage(), "node_modules/@earendil-works/pi-agent-core/dist/agent.js")).href);
const inspectFinal = Agent.prototype.isFinalRequest;

const REFUSAL = "Goal initial SDK request refused";
// Descriptive DATA only: none of these operations owns a request/frame/ledger
// reservation. In particular, automatic compaction is not an implicit fallback.
const SUMMARY_CAPABILITIES = Object.freeze({
  compact: false, navigateTreeSummary: false, automaticCompaction: false,
});
function refuse() { return new Error(REFUSAL); }
function data(value) {
  if (!value || typeof value !== "object" || types.isProxy(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw refuse();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== "string" ||
      !("value" in descriptors[key]) || !descriptors[key].enumerable)) throw refuse();
  return descriptors;
}
function authData(value) {
  const descriptors = data(value);
  if (Reflect.ownKeys(descriptors).some(key => !["apiKey", "headers"].includes(key))) throw refuse();
  const key = descriptors.apiKey?.value, input = descriptors.headers?.value;
  if (typeof key !== "string" || !key.length || key.length > 8192 || /[\x00-\x20\x7f]/.test(key)) throw refuse();
  const headers = data(input), names = Reflect.ownKeys(headers), seen = new Set(), copied = Object.create(null);
  if (names.length > 96) throw refuse();
  for (const name of names) {
    const value = headers[name].value;
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(name) || seen.has(name.toLowerCase()) ||
        typeof value !== "string" || value.length > 8192 || /[\x00-\x1f\x7f]/.test(value)) throw refuse();
    seen.add(name.toLowerCase()); copied[name] = value;
  }
  return { key, headers: Object.freeze(copied) };
}

/** Public Agent hook composition, NOT a custody/grant/bootstrap constructor.
 * The caller must first qualify the original physical-release/auth boundary.
 * Native projection and successful streams are delegated unchanged. Direct
 * compaction/branch-summary streams currently REFUSE without authentication;
 * a separately owned summary boundary is still required before full adoption.
 * requiredSummaryOperations is scope DATA, not an authorization option. A scope
 * requiring any summary must refuse before Agent inspection, hook installation
 * or auth. Only an empty requirement set is currently supported; callers must
 * not silently remove required summaries to obtain a conversational boundary.
 * This local preflight is NOT production pre-consent/admission qualification.
 * createAssistantMessageEventStream must be the qualified SDK public factory.
 */
export function composeInitialSdkNativeAuth({ agent, declaredModel, reserveAuth, createAssistantMessageEventStream,
  requiredSummaryOperations = [] }) {
  // No summary owner exists. Reject nonempty/unknown/malformed requirements
  // without reading array elements, invoking accessors or accepting a boolean
  // as a capability. This can only deny; it never issues permission or a frame.
  if (types.isProxy(requiredSummaryOperations) || !Array.isArray(requiredSummaryOperations) ||
      requiredSummaryOperations.length !== 0 || Reflect.ownKeys(requiredSummaryOperations).length !== 1) throw refuse();
  // Exact qualified Core private-brand observer, not a duck-typed public hook/issuer.
  if (!agent || types.isProxy(agent)) throw refuse();
  try { Reflect.apply(inspectFinal, agent, [undefined, "auth"]); } catch { throw refuse(); }
  const prepare = agent.prepareRequest, stream = agent.streamFunction, initialModel = agent.state?.model;
  if (agent.finalRequestBoundary !== undefined || agent.getApiKey !== undefined || typeof prepare !== "function" || typeof stream !== "function" ||
      typeof reserveAuth !== "function" || typeof createAssistantMessageEventStream !== "function" ||
      !initialModel || `${initialModel.provider}/${initialModel.id}` !== declaredModel) throw refuse();
  const errorModel = { api: initialModel.api, provider: initialModel.provider, id: initialModel.id };
  const pendingAuthCancels = new Set();
  let frame, preparing = false, retired = false, generation = 0;
  const sameSlot = (key, value) => {
    const d = Object.getOwnPropertyDescriptor(agent, key);
    return !!d && "value" in d && d.value === value;
  };
  const discard = () => {
    const old = frame; frame = undefined;
    old?.signal.removeEventListener("abort", old.abort);
  };
  const invalidate = () => {
    retired = true; generation++; discard();
    for (const cancel of [...pendingAuthCancels]) cancel();
  };
  const current = () => {
    if (retired) return false;
    try {
      if (sameSlot("prepareRequest", prepare) && sameSlot("finalRequestBoundary", ownedBoundary) &&
          sameSlot("streamFunction", composedStream) && sameSlot("getApiKey", getApiKey)) return true;
    } catch { /* observed descriptor failure is permanent too */ }
    // Observing slot drift permanently cancels this owner, even if restored
    // before the original asynchronous auth source finishes. Never join it.
    invalidate(); return false;
  };
  const failureStream = aborted => {
    const events = createAssistantMessageEventStream();
    const message = { role: "assistant", content: [], api: errorModel.api, provider: errorModel.provider,
      model: errorModel.id, timestamp: Date.now(), stopReason: aborted ? "aborted" : "error", errorMessage: REFUSAL,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    // SDK's documented StreamFn error protocol, never a fabricated success,
    // provider implementation, CLI frame or replacement native stream.
    events.push({ type: "error", reason: message.stopReason, error: message }); events.end(message);
    return events;
  };
  const observeAuth = (model, signal) => new Promise((resolve, reject) => {
    let done = false;
    const finish = (ok, value) => {
      if (done) return;
      let admitted;
      if (ok) { try { admitted = authData(value); } catch { ok = false; } }
      done = true; signal.removeEventListener("abort", abort); pendingAuthCancels.delete(abort);
      if (ok) resolve(admitted); else reject(refuse());
    };
    const abort = () => finish(false);
    pendingAuthCancels.add(abort); signal.addEventListener("abort", abort, { once: true });
    if (retired || signal.aborted) { abort(); return; }
    try {
      // Observe/discard late completion; never join this continuation at retire.
      const result = reserveAuth(Object.freeze({ model, signal }));
      if (types.isPromise(result)) Promise.prototype.then.call(result, value => finish(true, value), abort);
      else finish(true, result);
    } catch { abort(); }
  });
  const ownedBoundary = async function(view) {
    const ticket = ++generation;
    try {
      if (!current() || preparing || frame || !Reflect.apply(inspectFinal, agent, [view, "auth"])) throw refuse();
      preparing = true;
      try {
        const { model, signal } = view;
        if (`${model.provider}/${model.id}` !== declaredModel) throw refuse();
        const auth = await observeAuth(model, signal);
        if (!current() || ticket !== generation || !Reflect.apply(inspectFinal, agent, [view, "auth"])) throw refuse();
        const abort = () => { generation++; discard(); };
        frame = { view, model, signal, ...auth, keyRead: false, abort };
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) { abort(); throw refuse(); }
      } finally { preparing = false; }
    } catch { discard(); throw refuse(); }
  };
  const getApiKey = provider => {
    // Public GetApiKey contract: unavailable means undefined, never throw or
    // reject. Refusal also invalidates the frame, preventing native fallback.
    try {
      if (!current() || !frame || frame.keyRead || frame.signal.aborted || provider !== frame.model.provider ||
          !Reflect.apply(inspectFinal, agent, [frame.view, "key"])) {
        discard(); return undefined;
      }
      frame.keyRead = true; return frame.key;
    } catch { discard(); return undefined; }
  };
  const composedStream = function(model, context, options) {
    const aborted = () => {
      try {
        if (!options || types.isProxy(options)) return false;
        const d = Object.getOwnPropertyDescriptor(options, "signal");
        return !!d && "value" in d && !types.isProxy(d.value) &&
          Reflect.apply(Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted").get, d.value, []);
      } catch { return false; }
    };
    try {
      if (!current() || !frame || !frame.keyRead ||
          !Reflect.apply(inspectFinal, agent, [frame.view, "stream", model, context, options]) ||
          frame.signal.aborted || model !== frame.model ||
          options?.signal !== frame.signal || options.apiKey !== frame.key) throw refuse();
      const owned = frame; discard(); // consume before dispatch, even on failure
      const headers = Object.create(null);
      if (options.headers !== undefined) {
        const original = data(options.headers);
        for (const name of Reflect.ownKeys(original)) headers[name] = original[name].value;
      }
      for (const [name, value] of Object.entries(owned.headers)) {
        for (const existing of Object.keys(headers)) {
          if (existing.toLowerCase() === name.toLowerCase() && headers[existing] !== value) throw refuse();
        }
        headers[name] = value;
      }
      const native = Reflect.apply(stream, undefined, [model, context, { ...options, headers }]);
      // Normal SDK streams retain identity and every native event/callback.
      // Defend against a StreamFn violating its documented failure contract.
      if (types.isPromise(native)) return Promise.prototype.then.call(native, result => result,
        () => failureStream(aborted()));
      return native;
    } catch { discard(); return failureStream(aborted()); }
  };
  agent.finalRequestBoundary = ownedBoundary; // original SDK prepare/projection callback identity is untouched
  agent.getApiKey = getApiKey; // only an explicitly absent callback
  agent.streamFunction = composedStream;
  return Object.freeze({
    summarySupport: "refused-without-separately-owned-auth",
    summaryCapabilities: SUMMARY_CAPABILITIES,
    retire() { invalidate(); },
    assertCurrent() { if (!current()) throw refuse(); },
  });
}
