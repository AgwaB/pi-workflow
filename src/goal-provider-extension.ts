import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { builtinModules } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { types as utilTypes } from "node:util";

/** HT (HS-1): intrinsics captured at this module's FIRST evaluation (before any later-loaded code can patch them). */
const fnToString = Function.prototype.toString;
const getOwn = Object.getOwnPropertyDescriptor;

/** OWNER DECISION: exactly one provider extension may join an isolated Goal worker,
 * and only when a declared model's provider/api needs it in the host's ACTUAL registry
 * (observed at Goal preparation; models.json api names are an additional source). Never reads
 * credential/state files: only models.json api names and the package's own files. */
export const GOAL_PROVIDER_EXTENSION_POLICY = Object.freeze([
  Object.freeze({ api: "cortexkit-anthropic-messages", packageName: "@cortexkit/pi-anthropic-auth", version: "2.6.0" }),
]);

export interface GoalProviderExtensionPin {
  readonly packageName: string; readonly version: string; readonly api: string;
  readonly packageDir: string; readonly entry: string; readonly manifestSha256: string;
  /** HX (F2)/HZ: runtime dependency closure of the pin (shadow-checked Node lookup from the requiring package dir), each
   * "name@version <realpath dir> <sha256 over every regular file>", or "peer:<name>" for an unresolved declared host-SDK
   * peer (trusted host code, aliased by the host). Covered by manifestSha256. */
  readonly dependencies: readonly string[];
}

const refuse = (detail: string) => new Error(`Goal provider extension refused: ${detail}`);
const agentDir = () => process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");

/** api name for "provider/model" from models.json; keeps only provider/model ids and api strings. */
export function goalDeclaredModelApi(model: string, dir = agentDir()): string | undefined {
  const slash = model.indexOf("/");
  if (slash < 1) return undefined;
  const provider = model.slice(0, slash), id = model.slice(slash + 1);
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(join(dir, "models.json"), "utf8")); } catch { return undefined; }
  const providers = (parsed as { providers?: Record<string, unknown> })?.providers;
  const entry = providers && typeof providers === "object" ? providers[provider] as { api?: unknown; models?: unknown } : undefined;
  if (!entry || typeof entry !== "object") return undefined;
  const models = Array.isArray(entry.models) ? entry.models as { id?: unknown; api?: unknown }[] : [];
  const match = models.find(item => item && item.id === id);
  const api = typeof match?.api === "string" ? match.api : typeof entry.api === "string" ? entry.api : undefined;
  return api;
}

/** HZ (HY-1): every REGULAR file of an installed package dir, recursively, any extension, nested `node_modules` included
 * (sorted absolute paths). Refused: a symlink anywhere (except entries of a package-manager `.bin` directory directly under
 * a `node_modules` dir, which are skipped: PATH shims, never imported), any non-regular non-directory entry, and a
 * `node_modules` directory that is not directly at a package root (PIN_DEPENDENCY_SHADOWED: Node resolves bare specifiers
 * from the importing FILE's directory, so `pkg/dist/node_modules/x` would shadow the hashed `x` for files in pkg/dist).
 * `own` receives the package's own JS files (outside any nested node_modules), the only files scanned for bare imports. */
function packageFiles(root: string, dir: string, out: string[], own: string[] | undefined, packageRoot: boolean): void {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name), s = lstatSync(path);
    if (s.isSymbolicLink()) throw refuse(`symlink inside package (${relative(root, path)})`);
    if (s.isDirectory()) {
      if (name !== "node_modules") { packageFiles(root, path, out, own, false); continue; }
      if (!packageRoot) throw refuse(`PIN_DEPENDENCY_SHADOWED: node_modules below a package subdirectory (${relative(root, path)})`);
      for (const child of readdirSync(path).sort()) {
        const cpath = join(path, child), cs = lstatSync(cpath);
        if (child === ".bin" && cs.isDirectory()) continue; // package-manager PATH shims (symlinks), never imported
        if (cs.isSymbolicLink()) throw refuse(`symlink inside package (${relative(root, cpath)})`);
        if (!cs.isDirectory()) { if (cs.isFile()) out.push(cpath); else throw refuse(`special file inside package (${relative(root, cpath)})`); continue; }
        if (!child.startsWith("@")) { packageFiles(root, cpath, out, undefined, true); continue; }
        for (const scoped of readdirSync(cpath).sort()) {
          const spath = join(cpath, scoped), ss = lstatSync(spath);
          if (ss.isSymbolicLink()) throw refuse(`symlink inside package (${relative(root, spath)})`);
          if (ss.isDirectory()) packageFiles(root, spath, out, undefined, true);
          else if (ss.isFile()) out.push(spath);
          else throw refuse(`special file inside package (${relative(root, spath)})`);
        }
      }
    } else if (s.isFile()) { out.push(path); if (own && /\.(?:m|c)?js$/.test(name)) own.push(path); }
    else throw refuse(`special file inside package (${relative(root, path)})`);
  }
}
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
/** HZ: sha256 over every regular file of a package dir ("relpath\0sha256(content)\n", sorted). */
function packageDigest(dir: string): { digest: string; own: string[] } {
  const files: string[] = [], own: string[] = [];
  packageFiles(dir, dir, files, own, true);
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${relative(dir, file)}\0${fileSha(file)}\n`);
  return { digest: hash.digest("hex"), own };
}
/** HZ (perf, parent rule "cache only if a per-wire rehash > 200 ms"): measured 24-26 ms uncached on the real install
 * (8 packages, ~375 files, ~5 MB), so content is ALWAYS re-read; no stat-tuple cache (nothing to trust between reads). */
const fileSha = (file: string) => sha256(readFileSync(file));

/** Static bare specifiers (import/export from, import(), require(), side-effect import); relative/absolute/builtins skipped. */
const BARE_IMPORT = [/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?\bfrom\s*["']([^"'\s]+)["']/gm, /\bimport\s*\(\s*["']([^"'\s]+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"'\s]+)["']\s*\)/g, /^\s*import\s*["']([^"'\s]+)["']/gm];
const isBuiltin = (spec: string) => spec.startsWith("node:") || builtinModules.includes(spec) || builtinModules.includes(spec.split("/")[0]!);
function bareImports(root: string, files: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const file of files) {
    if (!/\.(?:m|c)?js$/.test(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const rx of BARE_IMPORT) for (const m of source.matchAll(rx)) {
      const spec = m[1]!;
      if (isBuiltin(spec)) continue;
      // Code outside the hashed closure is never admitted: relative imports must stay inside the package,
      // absolute paths and URL specifiers (file:, data:, http:) are refused.
      if (spec.startsWith(".")) {
        if (!join(dirname(file), spec).startsWith(root + "/")) throw refuse(`relative import escapes package (${relative(root, file)})`);
        continue;
      }
      if (spec.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(spec)) throw refuse(`non-package import ${spec.slice(0, 40)} (${relative(root, file)})`);
      names.add(spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!);
    }
  }
  return names;
}
const present = (path: string) => { try { lstatSync(path); return true; } catch { return false; } };
/** CJS Module._findPath tries `<node_modules>/<name>` as a FILE, then with each registered extension, BEFORE the directory. */
const FILE_SHADOWS = ["", ".js", ".json", ".node", ".mjs", ".cjs"];
/** HZ (HY-1): Node's bare-specifier lookup from the requiring package dir (Module._nodeModulePaths / ESM packageResolve):
 * each ancestor whose basename is NOT `node_modules` contributes `<ancestor>/node_modules/<name>`. The FIRST candidate that
 * exists in any form is the hit (Node never skips an existing directory lacking package.json: ESM/CJS then load its
 * index.js), and it must be a real (non-symlink, canonical) directory with package.json; any file shadow (`<name>`,
 * `<name>.js|.json|.node|.mjs|.cjs`) at the hit level or closer, or a hit that is not such a package dir, is refused as
 * PIN_DEPENDENCY_SHADOWED. undefined = no candidate exists on the whole lookup path. */
function resolvePackageDir(from: string, name: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    if (basename(dir) !== "node_modules") {
      const candidate = join(dir, "node_modules", ...name.split("/"));
      for (const ext of FILE_SHADOWS.slice(1)) if (present(candidate + ext)) throw refuse(`PIN_DEPENDENCY_SHADOWED: ${name} by ${candidate + ext}`);
      if (present(candidate)) {
        const s = lstatSync(candidate);
        if (s.isSymbolicLink() || realpathSync(candidate) !== candidate) throw refuse(`dependency ${name} is a symlink`);
        if (!s.isDirectory()) throw refuse(`PIN_DEPENDENCY_SHADOWED: ${name} by file ${candidate}`);
        const pj = join(candidate, "package.json");
        if (!present(pj) || !lstatSync(pj).isFile()) throw refuse(`PIN_DEPENDENCY_SHADOWED: ${name} at ${candidate} has no package.json`);
        return candidate;
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}
/** Host SDK packages a pin may declare as peers: the host aliases these specifiers to its OWN loaded SDK (jiti alias /
 * virtual modules), so the code that runs is host code (trusted by the boundary) — recorded as "peer:<name>", not hashed.
 * Any other unresolvable peer is refused. */
const SDK_PEER = /^@earendil-works\/pi-(?:ai|coding-agent|tui|agent-core)$/;
/** HX (F2) + HZ (HY-1): the pin's runtime dependency closure: bare imports of each package's own code + declared
 * dependencies/optionalDependencies, transitively, each resolved with Node's lookup from the requiring package dir (shadow
 * checked) and hashed over EVERY regular file of the resolved package dir (nested node_modules included). */
function dependencyClosure(packageDir: string, own: readonly string[], pkg: Record<string, unknown>): string[] {
  const out: string[] = [], seen = new Set<string>([packageDir]), peers = new Set<string>();
  const queue: { dir: string; own: readonly string[]; pkg: Record<string, unknown> }[] = [{ dir: packageDir, own, pkg }];
  const keys = (value: unknown) => value && typeof value === "object" ? Object.keys(value) : [];
  while (queue.length > 0) {
    const item = queue.shift()!;
    const declared = [...keys(item.pkg.dependencies), ...keys(item.pkg.optionalDependencies)];
    const optional = new Set(keys(item.pkg.optionalDependencies)), peer = new Set(keys(item.pkg.peerDependencies));
    const imported = bareImports(item.dir, item.own);
    for (const name of [...new Set([...imported, ...declared])].sort()) {
      const dir = resolvePackageDir(item.dir, name);
      if (!dir) {
        if (peer.has(name) && SDK_PEER.test(name)) { peers.add(name); continue; }
        if (optional.has(name) && !imported.has(name)) continue;
        throw refuse(`dependency ${name} of ${String(item.pkg.name)} is not installed`);
      }
      if (seen.has(dir)) continue;
      seen.add(dir);
      let depPkg: Record<string, unknown>;
      try { depPkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, unknown>; } catch { throw refuse(`dependency ${name} package.json unreadable`); }
      if (depPkg.name !== name || typeof depPkg.version !== "string") throw refuse(`dependency ${name} package.json mismatch`);
      const digest = packageDigest(dir);
      out.push(`${name}@${depPkg.version} ${dir} ${digest.digest}`);
      queue.push({ dir, own: digest.own, pkg: depPkg });
    }
  }
  return [...out.sort(), ...[...peers].sort().map(name => `peer:${name}`)];
}

/** Computes the exact file identity of the installed package (no network/state reads). HZ: every regular file of the pin
 * package dir and of every resolved closure package dir (shadow-checked Node lookup), plus the closure list. */
export function computeGoalProviderExtensionPin(api: string, dir = agentDir()): GoalProviderExtensionPin {
  const policy = GOAL_PROVIDER_EXTENSION_POLICY.find(item => item.api === api);
  if (!policy) throw refuse(`api ${api} has no owner-approved provider extension`);
  const installed = join(dir, "npm", "node_modules", ...policy.packageName.split("/"));
  let packageDir: string;
  try { packageDir = realpathSync(installed); } catch { throw refuse(`${policy.packageName} is not installed`); }
  const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as { name?: unknown; version?: unknown; pi?: { extensions?: unknown } };
  if (pkg.name !== policy.packageName || pkg.version !== policy.version)
    throw refuse(`${policy.packageName} version ${String(pkg.version)} is not pinned ${policy.version}`);
  const entries = Array.isArray(pkg.pi?.extensions) ? pkg.pi!.extensions as unknown[] : [];
  if (entries.length !== 1 || typeof entries[0] !== "string") throw refuse("package must declare exactly one pi extension");
  const entry = join(packageDir, entries[0]);
  if (!entry.startsWith(packageDir + "/")) throw refuse("extension entry escapes package");
  const own = packageDigest(packageDir);
  if (!own.own.includes(entry)) throw refuse("extension entry is not a package JS file");
  const dependencies = Object.freeze(dependencyClosure(packageDir, own.own, pkg as Record<string, unknown>));
  const hash = createHash("sha256").update(`goal-pin/v2\0${pkg.name}@${pkg.version}\0${own.digest}\n`);
  for (const dependency of dependencies) hash.update(`dependency\0${dependency}\n`);
  return Object.freeze({ packageName: policy.packageName, version: policy.version, api, packageDir, entry, manifestSha256: hash.digest("hex"), dependencies });
}

/** Minimal surface of the host's ACTUAL ModelRegistry (pi-coding-agent core/model-registry.js).
 * Extension registrations (pi.registerProvider -> runtime.registerNativeProvider/registerProvider)
 * are kept in nativeExtensionProviders/extensionProviders; composeProvider prefers the native
 * extension provider over the builtin, so an extension that registers "anthropic" overrides the
 * whole provider (every model, including ones absent from models.json). The registry does not keep
 * the registering extension's path after flush, so attribution uses the overriding provider's
 * observed model apis against the owner policy (still pinned by name@version + file identity). */
export interface GoalHostProviderRegistry {
  getAll?(): readonly { provider?: unknown; id?: unknown; api?: unknown }[];
  getRegisteredProviderIds?(): readonly string[];
}

export interface GoalHostProviderObservation {
  /** provider id -> apis of that provider's models in the host registry, for extension-registered providers. */
  readonly overridden: Readonly<Record<string, readonly string[]>>;
  /** "provider/id" -> api, as resolved by the host registry. */
  readonly models: Readonly<Record<string, string>>;
}

let hostObservation: GoalHostProviderObservation | undefined;

/** Snapshot of the host registry, taken at Goal preparation time. Reads ids/api names only. */
export function observeGoalHostProviderRegistry(registry: GoalHostProviderRegistry | undefined): GoalHostProviderObservation | undefined {
  if (!registry || typeof registry.getAll !== "function") return undefined;
  const all = registry.getAll();
  const models: Record<string, string> = {};
  for (const model of all)
    if (typeof model?.provider === "string" && typeof model.id === "string" && typeof model.api === "string")
      models[`${model.provider}/${model.id}`] = model.api;
  const overridden: Record<string, readonly string[]> = {};
  const ids = typeof registry.getRegisteredProviderIds === "function" ? registry.getRegisteredProviderIds() : [];
  for (const id of ids)
    overridden[id] = Object.freeze([...new Set(all.filter(model => model?.provider === id && typeof model.api === "string")
      .map(model => model.api as string))].sort());
  return Object.freeze({ overridden: Object.freeze(overridden), models: Object.freeze(models) });
}

/** Records the host observation used by resolve/describe (consent, approval and launch). */
let hostRegistry: object | undefined;
/** IH: catalogue cost record of a model in the host registry (consent cost bound input; priced by
 * goal-cost-bound.ts). Reads the registry's model data only; never throws. */
export function goalHostModelCost(provider: string, id: string): unknown {
  try {
    const registry = hostRegistry as { find?: (provider: string, id: string) => unknown } | undefined;
    const model = typeof registry?.find === "function" ? registry.find(provider, id) as { cost?: unknown } | undefined : undefined;
    return model?.cost;
  } catch { return undefined; }
}

/** KP: the host catalogue entry of a model (price, context window, maxTokens) for worst-case request pricing; undefined if unknown. */
export function goalHostModel(provider: string, id: string): unknown {
  try {
    const registry = hostRegistry as { find?: (provider: string, id: string) => unknown } | undefined;
    const model = typeof registry?.find === "function" ? registry.find(provider, id) as Record<string, unknown> | undefined : undefined;
    return model ? { cost: model.cost, contextWindow: model.contextWindow, maxTokens: model.maxTokens } : undefined;
  } catch { return undefined; }
}

export function recordGoalHostProviderRegistry(registry: GoalHostProviderRegistry | undefined): GoalHostProviderObservation | undefined {
  hostRegistry = registry && typeof registry === "object" ? registry : undefined;
  hostObservation = observeGoalHostProviderRegistry(registry);
  return hostObservation;
}

/** @internal test seam */
export function setGoalHostProviderObservation(observation: GoalHostProviderObservation | undefined): void { hostObservation = observation; }

const approvedApi = (api: string | undefined): api is string => api !== undefined && GOAL_PROVIDER_EXTENSION_POLICY.some(item => item.api === api);

/** Approved apis a declared model needs: the host registry's provider override (or model api), plus models.json. */
function requiredApis(model: string, dir: string, observation: GoalHostProviderObservation | undefined): string[] {
  const apis = [goalDeclaredModelApi(model, dir)];
  if (observation) {
    const provider = model.slice(0, Math.max(0, model.indexOf("/")));
    const override = Object.prototype.hasOwnProperty.call(observation.overridden, provider) ? observation.overridden[provider] : undefined;
    if (override) {
      const approved = override.filter(approvedApi);
      if (approved.length === 0) throw refuse(`provider ${provider} is registered by an extension with no owner-approved pin`);
      apis.push(...approved);
    }
    apis.push(Object.prototype.hasOwnProperty.call(observation.models, model) ? observation.models[model] : undefined);
  }
  return apis.filter(approvedApi);
}

/** Required provider extension for the declared models, or undefined when none is needed. */
export function resolveGoalProviderExtension(models: readonly string[], dir = agentDir(),
  observation: GoalHostProviderObservation | undefined = hostObservation): GoalProviderExtensionPin | undefined {
  const apis = new Set(models.flatMap(model => requiredApis(model, dir, observation)));
  if (apis.size === 0) return undefined;
  if (apis.size > 1) throw refuse("more than one provider extension would be required");
  return computeGoalProviderExtensionPin([...apis][0]!, dir);
}

/** Re-verification at worker start (and before launch): exact identity or refuse. */
export function assertGoalProviderExtensionPin(pin: GoalProviderExtensionPin, dir = agentDir()): void {
  const current = computeGoalProviderExtensionPin(pin.api, dir);
  for (const key of ["packageName", "version", "packageDir", "entry", "manifestSha256"] as const)
    if (current[key] !== pin[key]) throw refuse(`${pin.packageName} identity changed (${key})`);
  if (!Array.isArray(pin.dependencies) || JSON.stringify(current.dependencies) !== JSON.stringify(pin.dependencies))
    throw refuse(`${pin.packageName} identity changed (dependencies)`);
}

/** Launch fence: only Goal channel extensions plus the single pinned provider entry. */
export function assertGoalWorkerExtensions(extensions: readonly string[], allowed: readonly string[], pin?: GoalProviderExtensionPin): void {
  const permitted = new Set([...allowed, ...(pin ? [pin.entry] : [])]);
  for (const path of extensions) if (!permitted.has(path)) throw refuse(`extra extension ${path}`);
  if (pin && extensions.filter(path => path === pin.entry).length !== 1) throw refuse("pinned provider extension missing");
}

export function formatGoalProviderExtensionLine(pin: GoalProviderExtensionPin): string {
  return `Provider extension: ${pin.packageName}@${pin.version} (identity ${pin.manifestSha256.slice(0, 12)})`;
}

/** Display helper for consent/paid screens; never throws (refusal happens at launch). */
export function describeGoalProviderExtension(models: readonly string[]): string | undefined {
  try {
    const pin = resolveGoalProviderExtension(models);
    return pin ? formatGoalProviderExtensionLine(pin) : undefined;
  } catch (error) {
    return `Provider extension: refused — ${(error as Error).message.replace(/^Goal provider extension refused: /, "")}`;
  }
}

/** GX provenance kind line (consent). Only for the pinned extension;
 * stock providers keep their unchanged screens. Never throws. */
export function describeGoalProviderProvenance(models: readonly string[]): string | undefined {
  try {
    const pin = resolveGoalProviderExtension(models);
    // HQ (HP-1): the host's loaded extension set must be exactly {pin, workflow}; shown before approval.
    const set = pin && hostRegistry ? goalHostExtensionSetRefusal(pin, hostRegistry) : undefined;
    if (pin && set) return `Provenance: refused — ${set} (loaded extensions must be exactly ${pin.packageName} and the workflow extension)`;
    return pin ? `Provenance: pinned-extension ${pin.packageName}@${pin.version} (identity ${pin.manifestSha256.slice(0, 12)}); ` +
      "auth is the extension's own, the Goal never reads credentials" : undefined;
  } catch (error) { // HM-L2: show the refusal instead of silently omitting the provenance line.
    return `Provenance: refused — ${String((error as Error)?.message ?? error).replace(/^Goal provider extension refused: /, "").slice(0, 160)}`;
  }
}

/** HM-H1: registration attribution from the SDK extension runtime's OWN registration path
 * (loader: runtime.registerNativeProvider(provider, extension.path) / registerProvider(name, config,
 * extension.path), queued in pending*Registrations with extensionPath before bindCore).
 * HQ: everything is recorded PER bound runner (HP-3: no process-global log) and only through the host's
 * own ExtensionRunner.prototype.bindCore (HP-4: no phase-less attach). The paid lane is attributed only when
 * (a) the runner's OWN `extensions` data (runner.js:165/201; HX: each loader `resolvedPath` STRING, required canonical, never realpath-mapped) is
 * exactly {pinned provider entry, this workflow extension}, (b) ExtensionRunner.prototype.getExtensionPaths and
 * DefaultResourceLoader.prototype.getExtensions are the SDK bodies captured at install (defense-in-depth), and
 * (c) HV: the launch was EXCLUSIVE (see GoalLaunchFacts: ambient discovery disabled, explicit paths exactly
 * {pin, workflow} as canonical path STRINGS + dev:ino + content sha256, no inline factories) — the primary admission rule.
 * RESIDUAL TRUST BOUNDARY (HV): in-process code of an ALLOWED extension (pin/workflow) and host code are trusted;
 * foreign code is excluded by never being loaded (exclusive launch), not by trusting runtime methods or on-disk
 * configuration. Non-exclusive launches are refused (EXTENSION_LAUNCH_NOT_EXCLUSIVE) without scanning ambient config. */
export interface GoalProviderRegistration { readonly providerId: string; readonly extensionPath: string; readonly provider?: object;
  /** HO: "load" = queued by the SDK loader during the extension's own load (pre-bind), "late" = after bind. */
  readonly phase?: "load" | "late"; readonly streamSimple?: unknown }
interface BindState {
  readonly log: Map<string, GoalProviderRegistration[]>;
  /** HT/HX: canonical path STRINGS of the runner's own `extensions` data (non-canonical -> "\0noncanonical:" marker);
   * undefined = unverifiable. Never obtained through a (runtime-mutable) prototype method. */
  paths?: readonly string[];
  /** HT (HS-2): raw SDK extension.path (the registration key) -> real path frozen at bind. */
  byPath?: ReadonlyMap<string, string>;
  /** HV: exclusive-launch facts of the loader result this runner was built from (undefined = not observed). */
  launch?: GoalLaunchFacts;
  /** HT (HS-1): ExtensionRunner.prototype.getExtensionPaths is not the SDK body / changed since install. */
  tampered?: boolean;
  /** Realpath of the workflow extension that installed the hook. */
  readonly self?: string;
  /** HX (F1): canonical "dev:ino:sha256" of the workflow extension file captured when it installed the hook (its own
   * module evaluation: the earliest point), undefined when its path is not canonical. */
  readonly selfId?: string;
  /** HP-1: bindCore on the prototype/instance was not this hook when the host called it. */
  rewrapped: boolean;
  /** HP-2: internal attribution error (never propagated to the host). */
  unavailable: boolean;
  /** Same registry seen by more than one bind with a different set. */
  conflict: boolean;
}
const statesByRuntime = new WeakMap<object, BindState>();
const statesByProvider = new WeakMap<object, Set<BindState>>();
const statesByRegistry = new WeakMap<object, BindState>();
let recent: WeakRef<BindState>[] = [];
const newState = (self?: string, selfId?: string): BindState => {
  const state: BindState = { log: new Map(), ...(self ? { self } : {}), ...(selfId ? { selfId } : {}), rewrapped: false, unavailable: false, conflict: false };
  recent = [...recent.filter(ref => ref.deref()), new WeakRef(state)].slice(-16);
  return state;
};
function noteRegistration(state: BindState, providerId: unknown, extensionPath: unknown, provider: unknown, phase: "load" | "late"): void {
  if (typeof providerId !== "string") { if (phase === "late" || providerId !== undefined) state.unavailable = true; return; }
  const object = provider && typeof provider === "object" ? provider as object : undefined;
  const entry = Object.freeze({ providerId, extensionPath: typeof extensionPath === "string" ? extensionPath : "<unknown>",
    ...(object ? { provider: object } : {}), phase,
    ...(phase === "load" && object ? { streamSimple: Object.getOwnPropertyDescriptor(object, "streamSimple")?.value } : {}) });
  const list = state.log.get(providerId) ?? [];
  list.push(entry); state.log.set(providerId, list);
  if (object) { const set = statesByProvider.get(object) ?? new Set(); set.add(state); statesByProvider.set(object, set); }
}
const safeNote = (state: BindState, ...a: Parameters<typeof noteRegistration> extends [unknown, ...infer R] ? R : never) => {
  try { noteRegistration(state, ...a); } catch { state.unavailable = true; }
};
const realOrSelf = (path: string) => { try { return realpathSync(path); } catch { return `\0${path}`; } };
/** HX (F1): identity of a CANONICAL regular file: absolute, realpath(p) === p (no symlink in any component), lstat a
 * regular file; "dev:ino:sha256" of that exact file. undefined = not canonical / unreadable (never throws). */
function canonicalFileId(path: unknown): string | undefined {
  try {
    if (typeof path !== "string" || !isAbsolute(path) || realpathSync(path) !== path) return undefined;
    const s = lstatSync(path);
    if (!s.isFile()) return undefined;
    const digest = sha256(readFileSync(path)), after = lstatSync(path);
    if (after.dev !== s.dev || after.ino !== s.ino || !after.isFile() || realpathSync(path) !== path) return undefined;
    return `${s.dev}:${s.ino}:${digest}`;
  } catch { return undefined; }
}

/** HT (HS-1): SDK body of ExtensionRunner.prototype.getExtensionPaths (CT 1.1.0 and 1.5.2 runner.js:407-409,
 * 1.5.2 bundle `getExtensionPaths(){return this.extensions.map(e=>e.path)}`), whitespace-insensitive. */
const SDK_GET_PATHS = /^getExtensionPaths\(\)\{returnthis\.extensions\.map\(\(?(\w+)\)?=>\1\.path\);?\}$/;
function runnerPrototypeTampered(proto: object, captured: unknown): boolean {
  try {
    const d = getOwn(proto, "getExtensionPaths");
    if (!d) return captured !== undefined;
    if (!("value" in d) || d.value !== captured || typeof d.value !== "function") return true;
    return !SDK_GET_PATHS.test(fnToString.call(d.value).replace(/\s+/g, ""));
  } catch { return true; }
}
/** HT (HS-1/HS-2): the runner's loaded set read from its OWN `extensions` data property (runner.js:165/201) and each
 * element's own `resolvedPath` (loader.js:503-508, absolute, resolved by the loader against ITS cwd), realpath'd now. */
function readLoadedExtensions(runner: object): { paths: readonly string[]; byPath: ReadonlyMap<string, string> } | undefined {
  const d = getOwn(runner, "extensions");
  if (!d || !("value" in d) || !Array.isArray(d.value) || utilTypes.isProxy(d.value)) return undefined;
  const list = d.value as unknown[], n = list.length, paths: string[] = [], byPath = new Map<string, string>();
  for (let i = 0; i < n; i++) {
    const item = getOwn(list, String(i))?.value;
    if (!item || typeof item !== "object" || utilTypes.isProxy(item)) return undefined;
    const resolved = getOwn(item, "resolvedPath"), raw = getOwn(item, "path");
    if ((resolved && !("value" in resolved)) || (raw && !("value" in raw))) return undefined;
    const target = typeof resolved?.value === "string" ? resolved.value : raw?.value;
    if (typeof target !== "string" || !isAbsolute(target)) return undefined;
    // HX (F1): each record is bound to its OWN path string, never to a realpath-resolved alias. A record whose string
    // is not canonical (symlink anywhere, relative) or whose raw path differs from its resolved path cannot be pin/self.
    const literal = canonicalFileId(target) && (typeof raw?.value !== "string" || raw.value === target) ? target : `\0noncanonical:${target}`;
    paths.push(literal);
    if (typeof raw?.value === "string") {
      if (byPath.has(raw.value) && byPath.get(raw.value) !== literal) return undefined;
      byPath.set(raw.value, literal);
    }
  }
  return { paths: Object.freeze(paths), byPath };
}

/** HV (trust boundary, parent decision): in-process JS cannot defend against foreign code that already runs in-process,
 * so the paid extension lane is admitted ONLY in EXCLUSIVE LAUNCH MODE, read from the SDK loader's OWN option data —
 * never from ambient on-disk configuration (the HT on-disk scan is removed as an admission path; closes HU-1):
 *  - ambient extension discovery disabled: DefaultResourceLoader `noExtensions === true` (CT 1.5.2 resource-loader.js:276;
 *    CLI -ne/--no-extensions, cli/args.js:160 -> main.js:690 passes the SAME option; :424 then loads only explicit paths);
 *  - explicit paths `additionalExtensionPaths` (resource-loader.js:272/:384; CLI -e, cli/args.js:156 -> main.js:642
 *    resolveCliPaths (absolute) -> :686) are canonical regular files (HX: the STRING equals its realpath, lstat regular) and
 *    the string list is exactly {pin entry, workflow} (no duplicates, no aliases), with dev:ino + content sha256
 *    captured here and re-verified at admission and before each paid wire;
 *  - no inline extension factories (resource-loader.js:264 `extensionFactories`, loaded at :893) and no
 *    `extensionsOverride` (:284/:437). Builtins (:265) load only through an explicit `builtin:` path, which is refused.
 * The facts are captured at the earliest point this module can observe them: the host's first
 * DefaultResourceLoader.prototype.getExtensions() call for a loaded result (resource-loader.js:310-311), which the host
 * makes AFTER loading (inside reload(), where this workflow extension installs the hook) and BEFORE it constructs and binds
 * the ExtensionRunner from that same result (agent-session.js:3082 -> :3089 -> :3093). Keyed by the result's runtime;
 * bind requires the runner's own `extensions`/`runtime` to be that very result. A host with a custom ResourceLoader
 * yields no facts -> EXTENSION_LAUNCH_NOT_EXCLUSIVE.
 * RESIDUAL RISK (accepted): code of an ALLOWED extension (the pinned provider entry, this workflow extension) and host
 * code itself are trusted. Foreign code is excluded by NEVER BEING LOADED in exclusive mode; in a non-exclusive launch
 * foreign code may run first and could forge anything in-process (option data, prototypes, intrinsics: HU-2), which is
 * why such launches are refused outright rather than inspected. The tamper checks (bindCore rewrap, getExtensionPaths /
 * getExtensions identity vs the SDK originals captured at install) are defense-in-depth only. */
interface GoalLaunchFacts {
  /** undefined = exclusive launch facts; else the bounded reason it is not. */
  readonly notExclusive?: string;
  /** HX (F1): explicit extension path STRING (exactly as given to the loader) -> "dev:ino:sha256" captured at the earliest
   * hook; every string is canonical (else notExclusive). */
  readonly explicit: ReadonlyMap<string, string>;
  /** Number of explicit path strings (duplicates are not exclusive). */
  readonly count: number;
  readonly extensions: unknown;
  /** DefaultResourceLoader.prototype.getExtensions was not the SDK body when the hook was installed. */
  readonly loaderTampered: boolean;
  readonly loaderProto: object;
  /** HZ (HY-2): api -> pin identity key computed when the workflow extension factory last ran for this agent dir (the
   * earliest in-process hook, during the same load), snapshotted here; undefined = no capture for this dir. */
  readonly pins?: ReadonlyMap<string, string>;
  /** JG: the loader's PRE-BIND provider queues (loader.js:168-175) as handed out by this same getExtensions call. The
   * interactive/CLI host (createAgentSessionServices, agent-session-services.js:71-97) flushes and EMPTIES them right
   * after this call, before any ExtensionRunner.bindCore; captureBind uses this snapshot only for a runner built from
   * this very loader result (state.launch), as phase "load". Own DATA only; undefined = unreadable. */
  readonly preBind?: readonly Readonly<{ providerId: unknown; extensionPath: unknown; provider?: object }>[];
}
const launchByRuntime = new WeakMap<object, GoalLaunchFacts>();
/** HZ (HY-2): identity key of a pin (dir, entry, manifest, closure). */
const pinKey = (pin: GoalProviderExtensionPin) => JSON.stringify([pin.packageDir, pin.entry, pin.manifestSha256, pin.dependencies]);
/** HZ (HY-2): agent dir -> (api -> pin key | "\0refused") from the LATEST workflow-extension factory call (install hook),
 * i.e. during the very load that also loads the pin (before the host's getExtensions/bind, admission and any wire).
 * RESIDUAL (needs the trusted launcher, not fixable in-process): a same-user writer that modifies closure files for Node's
 * actual import of the pin and restores them BEFORE this capture (the window between that import and the workflow
 * factory call; or before a lazy import the pin makes later) is not detected; only drift that persists at capture time,
 * or appears after it, is. */
const loadPins = new Map<string, ReadonlyMap<string, string>>();
function capturePinsAtLoad(): void {
  try {
    const dir = agentDir(), pins = new Map<string, string>();
    for (const policy of GOAL_PROVIDER_EXTENSION_POLICY) {
      let key: string;
      try { key = pinKey(computeGoalProviderExtensionPin(policy.api, dir)); } catch { key = "\0refused"; }
      pins.set(policy.api, key);
    }
    loadPins.set(dir, pins);
  } catch { /* no capture => EXTENSION_PIN_NOT_CAPTURED_AT_LOAD */ }
}
const ownData = (object: object, key: string): { value: unknown } | undefined => {
  const d = getOwn(object, key); return d && "value" in d ? { value: d.value } : undefined;
};
function recordLaunchFacts(loader: unknown, result: unknown, loaderProto: object, loaderTampered: boolean): void {
  if (!loader || typeof loader !== "object" || !result || typeof result !== "object" || utilTypes.isProxy(result)) return;
  const runtime = ownData(result, "runtime")?.value;
  if (!runtime || typeof runtime !== "object" || launchByRuntime.has(runtime)) return; // earliest observation wins
  const explicit = new Map<string, string>();
  let notExclusive: string | undefined, count = 0;
  try {
    if (ownData(loader, "noExtensions")?.value !== true) notExclusive = "ambient extension discovery enabled";
    const factories = ownData(loader, "extensionFactories")?.value;
    if (!notExclusive && (!Array.isArray(factories) || utilTypes.isProxy(factories) || factories.length !== 0)) notExclusive = "inline extension factories";
    const override = ownData(loader, "extensionsOverride");
    if (!notExclusive && (!override || override.value !== undefined)) notExclusive = "extensions override";
    const paths = ownData(loader, "additionalExtensionPaths")?.value;
    if (!notExclusive && (!Array.isArray(paths) || utilTypes.isProxy(paths))) notExclusive = "explicit paths unreadable";
    if (!notExclusive) for (let i = 0, n = count = (paths as unknown[]).length; i < n; i++) {
      const source = getOwn(paths as unknown[], String(i))?.value;
      if (typeof source !== "string" || !isAbsolute(source)) { notExclusive = "explicit path not an absolute local file"; break; }
      // HX (F1): the STRING itself must be canonical; a symlinked alias / swapped-in symlink is never resolved to its target.
      const id = canonicalFileId(source);
      if (!id) { notExclusive = "explicit path not a canonical regular file"; break; }
      if (explicit.has(source)) { notExclusive = "duplicate explicit path"; break; }
      explicit.set(source, id);
    }
  } catch { notExclusive = "launch facts unreadable"; }
  let pins: ReadonlyMap<string, string> | undefined;
  try { pins = loadPins.get(agentDir()); } catch { pins = undefined; }
  const preBind = readPreBindQueues(runtime);
  launchByRuntime.set(runtime, Object.freeze({ ...(notExclusive ? { notExclusive } : {}), explicit, count,
    extensions: ownData(result, "extensions")?.value, loaderTampered, loaderProto, ...(pins ? { pins } : {}),
    ...(preBind ? { preBind } : {}) }));
}
/** JG: own-DATA snapshot of the loader runtime's pre-bind queues (never invokes a getter); undefined if unreadable. */
function readPreBindQueues(runtime: object): GoalLaunchFacts["preBind"] {
  try {
    const out: { providerId: unknown; extensionPath: unknown; provider?: object }[] = [];
    for (const [key, native] of [["pendingNativeProviderRegistrations", true], ["pendingProviderRegistrations", false]] as const) {
      const list = ownData(runtime, key)?.value;
      if (!Array.isArray(list) || utilTypes.isProxy(list)) return undefined;
      for (let i = 0, n = list.length; i < n; i++) {
        const item = getOwn(list, String(i))?.value;
        if (!item || typeof item !== "object" || utilTypes.isProxy(item)) return undefined;
        const extensionPath = ownData(item, "extensionPath")?.value;
        if (native) {
          const provider = ownData(item, "provider")?.value;
          if (!provider || typeof provider !== "object" || utilTypes.isProxy(provider)) return undefined;
          out.push(Object.freeze({ providerId: ownData(provider, "id")?.value, extensionPath, provider }));
        } else out.push(Object.freeze({ providerId: ownData(item, "name")?.value, extensionPath }));
      }
    }
    return Object.freeze(out);
  } catch { return undefined; }
}
/** HV/HX: exclusive-launch rule for one bound runner: the explicit path STRINGS are exactly {pin entry, workflow} (both
 * canonical, no duplicates), and each file's dev:ino + content sha256 captured at the earliest hook still holds NOW
 * (called at admission and before each paid wire; an in-place overwrite of the pin file is caught by the content hash). */
function launchRefusal(state: BindState, pin: GoalProviderExtensionPin, self: string): string | undefined {
  const facts = state.launch;
  if (!facts || facts.notExclusive) return "EXTENSION_LAUNCH_NOT_EXCLUSIVE";
  const allowed = [pin.entry, self];
  if (pin.entry === self || facts.count !== 2 || facts.explicit.size !== 2 || !allowed.every(path => facts.explicit.has(path)))
    return "EXTENSION_LAUNCH_NOT_EXCLUSIVE";
  if (!allowed.every(path => canonicalFileId(path) === facts.explicit.get(path))) return "EXTENSION_LAUNCH_NOT_EXCLUSIVE";
  if (state.selfId === undefined || facts.explicit.get(self) !== state.selfId) return "EXTENSION_LAUNCH_NOT_EXCLUSIVE";
  // HZ (HY-2): the pin identity (pin package + whole closure) now must equal the one captured during the load itself.
  const loaded = facts.pins?.get(pin.api);
  if (loaded === undefined) return "EXTENSION_PIN_NOT_CAPTURED_AT_LOAD";
  if (loaded !== pinKey(pin)) return "EXTENSION_PIN_CHANGED_SINCE_LOAD";
  return undefined;
}

/** Called by the hooked bindCore (never by anything else): records the runner's loaded set, its pre-bind queue
 * (phase "load") and wraps later registrations (phase "late"). Throws only into the hook's own catch. */
function captureBind(runner: Record<string, unknown>, hook: unknown, proto: object, getPaths: unknown, self?: string, selfId?: string): void {
  const runtime = runner.runtime;
  if (!runtime || typeof runtime !== "object") return;
  const rt = runtime as Record<string, unknown>;
  const prior = statesByRuntime.get(rt);
  const state = prior ?? newState(self, selfId);
  if (!prior) statesByRuntime.set(rt, state);
  // HP-1: the host must reach THIS hook directly (no foreign wrapper around it on the prototype or instance).
  if (Object.getOwnPropertyDescriptor(proto, "bindCore")?.value !== hook || runner.bindCore !== hook) state.rewrapped = true;
  // HT (HS-1): never call a runtime-mutable prototype method for the set; a forged getExtensionPaths is tamper evidence.
  if (runnerPrototypeTampered(proto, getPaths)) state.tampered = true;
  try {
    const loaded = readLoadedExtensions(runner);
    if (state.paths && (!loaded || loaded.paths.join("\0") !== state.paths.join("\0"))) state.conflict = true;
    if (!state.paths && loaded) { state.paths = loaded.paths; state.byPath = loaded.byPath; }
    if (!loaded) state.unavailable = true;
    // HV: the runner must be built from the very loader result whose launch facts were captured (agent-session.js:3082-3089).
    if (!prior) {
      const facts = launchByRuntime.get(rt);
      if (facts && facts.extensions === ownData(runner, "extensions")?.value) state.launch = facts;
    }
    const facts = state.launch;
    if (facts && (facts.loaderTampered || getOwn(facts.loaderProto, "getExtensions")?.value !== loaderHooks.get(facts.loaderProto)))
      state.tampered = true;
  } catch { state.unavailable = true; }
  const registry = runner.modelRegistry;
  if (registry && typeof registry === "object") {
    const linked = statesByRegistry.get(registry);
    if (!linked) statesByRegistry.set(registry, state);
    else if (linked !== state) { linked.conflict = true; state.conflict = true; }
  }
  if (prior) return; // re-entrant bind of the same runtime: already captured and wrapped
  const pendingNative = Array.isArray(rt.pendingNativeProviderRegistrations) ? rt.pendingNativeProviderRegistrations as { provider?: { id?: unknown }; extensionPath?: unknown }[] : [];
  const pendingConfig = Array.isArray(rt.pendingProviderRegistrations) ? rt.pendingProviderRegistrations as { name?: unknown; extensionPath?: unknown }[] : [];
  for (const item of pendingNative) safeNote(state, item?.provider?.id, item?.extensionPath, item?.provider, "load");
  for (const item of pendingConfig) safeNote(state, item?.name, item?.extensionPath, undefined, "load");
  // JG: registrations queued during THIS runner's own exclusive load but already flushed by createAgentSessionServices
  // (interactive/CLI host) before bindCore. Only from the launch facts of the very loader result this runner was built
  // from (state.launch, HV); entries still pending above are not noted twice. A launch whose queues were unreadable
  // leaves attribution unavailable (fail-closed) rather than silently unattributed.
  const launch = state.launch;
  if (launch && !launch.preBind && (pendingNative.length + pendingConfig.length) === 0) state.unavailable = true;
  for (const item of launch?.preBind ?? []) {
    if (item.provider ? pendingNative.some(p => p?.provider === item.provider)
      : pendingConfig.some(p => p?.name === item.providerId && p?.extensionPath === item.extensionPath)) continue;
    safeNote(state, item.providerId, item.extensionPath, item.provider, "load");
  }
  const wrap = (key: "registerNativeProvider" | "registerProvider") => {
    let inner = rt[key] as ((...a: unknown[]) => unknown) | undefined;
    const wrapped = function (this: unknown, ...a: unknown[]) {
      try {
        if (key === "registerProvider" && typeof a[0] === "string") safeNote(state, a[0], a[2], undefined, "late");
        else safeNote(state, (a[0] as { id?: unknown } | undefined)?.id, a[1], a[0], "late");
      } catch { state.unavailable = true; }
      return inner?.apply(this, a);
    };
    // bindCore REPLACES these functions; the accessor keeps every replacement attributed.
    Object.defineProperty(rt, key, { configurable: true, enumerable: true, get: () => wrapped, set: (fn) => { inner = fn as typeof inner; } });
  };
  wrap("registerNativeProvider"); wrap("registerProvider");
}
/** HT/HV: SDK body of DefaultResourceLoader.prototype.getExtensions (CT 1.5.2 resource-loader.js:310-311, 1.1.0 :292-293). */
const SDK_GET_EXTENSIONS = /^getExtensions\(\)\{returnthis\.extensionsResult;?\}$/;
const loaderHooks = new WeakMap<object, unknown>();
/** HV: wraps the host loader's own getExtensions to capture exclusive-launch facts; never alters its result. */
function installLaunchFactsHook(loaderClass: unknown): void {
  try {
    const proto = (loaderClass as { prototype?: unknown } | undefined)?.prototype;
    if (!proto || typeof proto !== "object" || loaderHooks.has(proto)) return;
    const original = getOwn(proto, "getExtensions")?.value;
    if (typeof original !== "function") return;
    let tampered: boolean;
    try { tampered = !SDK_GET_EXTENSIONS.test(fnToString.call(original).replace(/\s+/g, "")); } catch { tampered = true; }
    const hook = function (this: unknown, ...a: unknown[]) {
      const result = original.apply(this, a);
      try { recordLaunchFacts(this, result, proto, tampered); } catch { /* no facts => not exclusive */ }
      return result;
    };
    Object.defineProperty(proto, "getExtensions", { configurable: true, writable: true, enumerable: false, value: hook });
    loaderHooks.set(proto, hook);
  } catch { /* no hook => no facts => paid lane refuses */ }
}
/** HO/HQ production wiring. The SDK loader queues every load-time registration with the registering
 * extension's own path (loader.js:371-379; loader.js:170-175 pending queue) and ExtensionRunner.bindCore
 * flushes the queue and drops the path (runner.js:248-284). Wrapping the host's own
 * ExtensionRunner.prototype.bindCore records the queue right before the flush. HP-2: the hook NEVER breaks the
 * host bind: any internal error marks the runner attribution-unavailable (paid lane refuses) and the original
 * bindCore is always called unchanged. `selfPath` is this workflow extension's own module file. */
const hookedRunnerPrototypes = new WeakSet<object>();
export function installGoalProviderRegistrationAttribution(runnerClass: unknown, selfPath?: string, loaderClass?: unknown): boolean {
  capturePinsAtLoad();
  if (loaderClass !== undefined) installLaunchFactsHook(loaderClass);
  try {
    const proto = (runnerClass as { prototype?: unknown } | undefined)?.prototype;
    if (!proto || typeof proto !== "object") return false;
    if (hookedRunnerPrototypes.has(proto)) return true;
    const bindCore = Object.getOwnPropertyDescriptor(proto, "bindCore")?.value;
    if (typeof bindCore !== "function") return false;
    const getPaths = Object.getOwnPropertyDescriptor(proto, "getExtensionPaths")?.value;
    const self = typeof selfPath === "string" ? realOrSelf(selfPath) : undefined;
    const selfId = self ? canonicalFileId(self) : undefined; // HX (F1): earliest capture of the workflow file identity
    const hook = function (this: Record<string, unknown>, ...a: unknown[]) {
      try { captureBind(this, hook, proto, getPaths, self, selfId); }
      catch {
        try {
          const rt = this?.runtime;
          if (rt && typeof rt === "object") { const s = statesByRuntime.get(rt) ?? newState(self, selfId); s.unavailable = true; statesByRuntime.set(rt, s); }
        } catch { /* attribution stays unavailable (no state => unattributed) */ }
      }
      return bindCore.apply(this, a);
    };
    Object.defineProperty(proto, "bindCore", { configurable: true, writable: true, enumerable: false, value: hook });
    hookedRunnerPrototypes.add(proto);
    return true;
  } catch { return false; }
}
/** Registrations recorded by recently bound runners (diagnostics/tests). */
export function goalProviderRegistrations(providerId: string): readonly GoalProviderRegistration[] {
  return Object.freeze(recent.flatMap(ref => ref.deref()?.log.get(providerId) ?? []));
}
/** @internal test seam: forgets recent states only (never forges a registration or an extension set). */
export function resetGoalProviderRegistrationAttributionForTests(): void { recent = []; }
/** Loaded-extension-set rule for one bound runner: exactly {pin.entry, self}. */
function extensionSetRefusal(state: BindState, pin: GoalProviderExtensionPin): string | undefined {
  if (!state.self) return "EXTENSION_SET_UNVERIFIED";
  // HV: non-exclusive launch -> one deterministic cause, decided from launch facts only (no ambient config scan).
  const launch = launchRefusal(state, pin, state.self);
  if (launch) return launch;
  if (state.unavailable) return "EXTENSION_ATTRIBUTION_UNAVAILABLE";
  if (state.tampered) return "EXTENSION_RUNNER_TAMPERED";
  if (state.rewrapped) return "EXTENSION_BINDCORE_REWRAPPED";
  if (state.conflict) return "EXTENSION_SET_CONFLICT";
  if (!state.paths) return "EXTENSION_SET_UNVERIFIED";
  // pin.entry is canonical by construction (realpath'd package dir, symlinks inside the package refused).
  const allowed = [pin.entry, state.self];
  const seen = state.paths;
  if (seen.length !== 2 || !allowed.every(path => seen.filter(item => item === path).length === 1))
    return "EXTENSION_SET_NOT_EXCLUSIVE";
  return undefined;
}
/** Bounded cause for the HOST's loaded extension set (registry recorded at session start), for the screens
 * shown before approval; undefined when admitted. */
export function goalHostExtensionSetRefusal(pin: GoalProviderExtensionPin, registry: unknown = hostRegistry): string | undefined {
  const state = registry && typeof registry === "object" ? statesByRegistry.get(registry) : undefined;
  return state ? extensionSetRefusal(state, pin) : "EXTENSION_SET_UNVERIFIED";
}
/** Refusal code or undefined when `provider` is attributed solely to the pinned entry, by runners whose loaded
 * extension set is exactly {pin, workflow}. `registry` (the live host registry) adds its own bound runner. */
export function goalProviderAttributionRefusal(providerId: string, provider: object, pin: GoalProviderExtensionPin, registry?: unknown): string | undefined {
  const states = new Set(statesByProvider.get(provider) ?? []);
  const linked = registry && typeof registry === "object" ? statesByRegistry.get(registry) : undefined;
  if (linked) states.add(linked);
  if (states.size === 0) return "EXTENSION_PROVIDER_UNATTRIBUTED";
  let attributed = false;
  for (const state of states) {
    const regs = state.log.get(providerId) ?? [];
    if (!state.byPath) return extensionSetRefusal(state, pin) ?? "EXTENSION_SET_UNVERIFIED";
    // HT (HS-2): registration key (raw SDK extension.path) -> identity frozen at bind; never re-resolved now.
    if (regs.some(r => state.byPath?.get(r.extensionPath) !== pin.entry)) return "EXTENSION_PROVIDER_FOREIGN_REGISTRATION";
    // HO: a registration recorded through the bound host runtime after load is never attributed.
    if (regs.some(r => r.phase === "late")) return "EXTENSION_PROVIDER_LATE_REGISTRATION";
    const set = extensionSetRefusal(state, pin);
    if (set) return set;
    if (regs.some(r => r.provider === provider && r.phase === "load" &&
      Object.getOwnPropertyDescriptor(provider, "streamSimple")?.value === r.streamSimple)) attributed = true;
  }
  return attributed ? undefined : "EXTENSION_PROVIDER_UNATTRIBUTED";
}
