// HQ test helper (not a test file): providers enter attribution ONLY through the production hook on a
// runner class's bindCore (installGoalProviderRegistrationAttribution), with an SDK-shaped loaded extension
// set {workflow (HQ_SELF), pinned entry, ...extra}. No forging seam exists.
// HT: SDK-shaped extension records {path (raw), resolvedPath (loader-resolved, existing file)} and an absolute loader cwd.
// HV: every bound runner is built from an SDK-shaped loader result (HqFakeLoader.getExtensions, hooked by the production
// install) whose own options are an EXCLUSIVE launch of exactly the loaded files (noExtensions + explicit paths).
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as pe from "../../.tmp/unit/goal-provider-extension.js";
import { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
export const HQ_DIR = realpathSync(mkdtempSync(join(tmpdir(), "hq-bound-")));
export const HQ_SELF = join(HQ_DIR, "workflow-extension.js");
writeFileSync(HQ_SELF, "export default function () {}\n");
let stubs = 0; const stubOf = new Map();
/** Loader-resolved file for a raw path: the path itself when it exists, else a distinct existing stub (foreign code). */
export function hqResolved(path) {
  if (existsSync(path)) return path;
  if (!stubOf.has(path)) { const f = join(HQ_DIR, `stub-${++stubs}.js`); writeFileSync(f, "export default function () {}\n"); stubOf.set(path, f); }
  return stubOf.get(path);
}
export class HqFakeRunner {
  constructor(extensions, runtime, modelRegistry, cwd = HQ_DIR) { this.extensions = extensions; this.runtime = runtime; this.modelRegistry = modelRegistry; this.cwd = cwd; }
  bindCore() {
    for (const item of this.runtime.pendingNativeProviderRegistrations) this.runtime.sink?.(item.provider);
    this.runtime.pendingNativeProviderRegistrations = [];
    this.runtime.registerNativeProvider = (provider) => { this.runtime.sink?.(provider); };
    this.runtime.registerProvider = () => {};
  }
  getExtensionPaths() { return this.extensions.map((e) => e.path); }
}
/** SDK-shaped DefaultResourceLoader stand-in (own option fields + SDK getExtensions body, resource-loader.js:272/276/310). */
export class HqFakeLoader {
  constructor({ noExtensions = true, additionalExtensionPaths = [], extensionFactories = [], extensionsResult } = {}) {
    this.extensionFactories = extensionFactories; this.additionalExtensionPaths = additionalExtensionPaths;
    this.noExtensions = noExtensions; this.extensionsOverride = undefined; this.extensionsResult = extensionsResult;
  }
  getExtensions() {
    return this.extensionsResult;
  }
}
pe.installGoalProviderRegistrationAttribution(HqFakeRunner, HQ_SELF, HqFakeLoader);
/** HV: the host's loader hands `result` out (first getExtensions call captures the launch facts). */
/** HZ (HY-2): every host load calls the workflow extension's factory, which runs the production install (pin identity
 * captured during the load) before the host's getExtensions; the helpers model that order. */
export function hqLaunch(extensions, runtime, options = {}) {
  pe.installGoalProviderRegistrationAttribution(HqFakeRunner, HQ_SELF, HqFakeLoader);
  const explicit = options.additionalExtensionPaths ?? [...new Set(extensions.map((e) => e.resolvedPath ?? e.path))];
  return new HqFakeLoader({ ...options, additionalExtensionPaths: explicit, extensionsResult: { extensions, runtime } }).getExtensions();
}
/** Binds a fresh runner whose loader queued `provider` from `extensionPath`; loaded set = {HQ_SELF, pinEntry, extensionPath, ...extra}. */
export function hqBoundRegistration(provider, extensionPath, pinEntry, { extra = [], registry, sink } = {}) {
  const runtime = { pendingNativeProviderRegistrations: [{ provider, extensionPath }], pendingProviderRegistrations: [], sink };
  const paths = [...new Set([HQ_SELF, pinEntry, extensionPath, ...extra])];
  const launched = hqLaunch(paths.map((path) => ({ path, resolvedPath: hqResolved(path) })), runtime);
  const runner = new HqFakeRunner(launched.extensions, launched.runtime, registry);
  runner.bindCore();
  return { provider, runtime, runner };
}
/** HV: a REAL SDK DefaultResourceLoader (options as the host passes them) handing out an already-loaded result — what
 * reload() stores (resource-loader.js:437) and the session reads (agent-session.js:3082). Hooked by the workflow factory. */
export function hqSdkLaunch(loaded, explicitPaths, cwd, { noExtensions = true, ...rest } = {}) {
  pe.installGoalProviderRegistrationAttribution(HqFakeRunner, HQ_SELF, HqFakeLoader);
  const rl = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions, additionalExtensionPaths: explicitPaths, ...rest });
  rl.extensionsResult = loaded;
  return rl.getExtensions();
}
