/**
 * Inert source identity, NOT a Root, capability, consent, isolation or paid authority.
 * Capture reads only caller-admitted PUBLIC package roots; it never resolves/imports
 * packages. Each dependency package must be supplied explicitly: node_modules
 * directories are not traversed. No credential discovery, subprocesses or network.
 *
 * Install in a fresh, file-backed ESM worker BEFORE any vendor import. The worker's
 * already-evaluated bootstrap and this helper are trusted, outside the catalog.
 * Node does not expose an ESM cache/hook inventory: bootstrap freshness and proof
 * origin must be established by the caller, not by a serialized digest. Node22
 * can reject missing CJS requires before user resolve hooks: no synthetic event
 * is invented, and any subsequent unproven resolved/loaded module is refused.
 * No defense
 * against same-user filesystem interference, prior/later hooks, eval, native APIs,
 * builtin mutation, or code deliberately bypassing Node's module loader is claimed.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  type BigIntStats,
  type Stats,
} from "node:fs";
import { createRequire, isBuiltin, registerHooks } from "node:module";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMainThread } from "node:worker_threads";
import { TextDecoder, types } from "node:util";

export interface GoalSdkSourceLimits {
  readonly maxRoots: number;
  readonly maxEntries: number;
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  readonly maxDepth: number;
}
export interface GoalSdkSourceNodeIdentity {
  readonly version: string;
  readonly v8: string;
  readonly modules: string;
  readonly platform: string;
  readonly arch: string;
  readonly executable: string;
}
export interface GoalSdkSourceFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly kind: "javascript" | "json";
}
export interface GoalSdkSourcePackage {
  readonly path: string;
  readonly name: string;
  readonly version: string;
}
export interface GoalSdkSourceCatalog {
  readonly schema: "goal-sdk-source-catalog-v1";
  readonly node: GoalSdkSourceNodeIdentity;
  readonly limits: GoalSdkSourceLimits;
  readonly packages: readonly GoalSdkSourcePackage[];
  readonly files: readonly GoalSdkSourceFile[];
  readonly digest: string;
}
export interface GoalSdkSourceResolution {
  readonly specifier: string;
  readonly parentURL: string;
  readonly conditions: readonly string[];
  readonly attributes: Readonly<Record<string, string>>;
  readonly url: string | null;
  /** Exact Node optional-lookup failure: no module loaded and no effect grant. */
  readonly missing?: "MODULE_NOT_FOUND" | "ERR_MODULE_NOT_FOUND";
}
export interface GoalSdkSourceLoad {
  readonly url: string;
  readonly format: "module" | "commonjs" | "json" | "builtin";
  readonly sha256: string | null;
  readonly bytes: number;
}
export interface GoalSdkSourceProof {
  readonly schema: "goal-sdk-source-proof-v1";
  readonly catalogDigest: string;
  readonly node: GoalSdkSourceNodeIdentity;
  readonly entryParentURL: string;
  readonly resolutions: readonly GoalSdkSourceResolution[];
  readonly loads: readonly GoalSdkSourceLoad[];
  readonly digest: string;
}
export interface GoalSdkSourceGuard {
  /** Immutable JSON data. Enforce also requires complete observed proof coverage.
   * Call only after the entire import/workload settles; failed hooks poison it.
   * A snapshot does not freeze future imports or assert program success. */
  snapshot(): GoalSdkSourceProof;
  /** Bounded library fault identifier only, never raw SDK/provider error text. */
  failureCode(): string | null;
}
export type GoalSdkSourceInstall = {
  readonly catalog: GoalSdkSourceCatalog;
  readonly entryParentURL: string;
} & (
  | { readonly mode: "record" }
  | { readonly mode: "enforce"; readonly proof: GoalSdkSourceProof }
);

const DEFAULT_LIMITS: GoalSdkSourceLimits = Object.freeze({
  maxRoots: 256,
  maxEntries: 100_000,
  maxFiles: 20_000,
  maxFileBytes: 8 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxDepth: 64,
});
// Caller limits can only tighten these ceilings, never disable boundedness.
const MAX_RECORDS = 50_000;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
let installed = false;
function fail(code: string): never {
  throw new Error(`GOAL_SDK_SOURCE_${code}`);
}
function sha(bytes: string | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
function digest(value: Record<string, unknown>): string {
  return sha(JSON.stringify(value));
}
function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function fields(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || types.isProxy(value) || Array.isArray(value))
    fail("DATA_OBJECT");
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail("DATA_PROTOTYPE");
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (
      typeof key !== "string" ||
      (!required.includes(key) && !optional.includes(key))
    )
      fail("DATA_FIELD");
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!("value" in descriptor) || !descriptor.enumerable)
      fail("DATA_ACCESSOR");
    result[key] = descriptor.value;
  }
  for (const key of required)
    if (!Object.hasOwn(result, key)) fail("DATA_MISSING");
  return result;
}
function array(value: unknown, max: number): unknown[] {
  if (
    types.isProxy(value) ||
    !Array.isArray(value) ||
    value.length > max ||
    Object.getPrototypeOf(value) !== Array.prototype
  )
    fail("DATA_ARRAY");
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1) fail("DATA_ARRAY");
  const result: unknown[] = [];
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !("value" in d)) fail("DATA_ARRAY");
    result.push(d.value);
  }
  return result;
}
function text(value: unknown, max = 8192): string {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > max ||
    value.includes("\0")
  )
    fail("DATA_TEXT");
  return value;
}
function integer(value: unknown, max: number, min = 0): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    fail("DATA_INTEGER");
  return value;
}
function hash(value: unknown): string {
  const result = text(value, 64);
  if (!/^[a-f0-9]{64}$/.test(result)) fail("DATA_HASH");
  return result;
}
function limits(value?: unknown): GoalSdkSourceLimits {
  const f =
    value === undefined ? {} : fields(value, [], Object.keys(DEFAULT_LIMITS));
  const pick = (key: keyof GoalSdkSourceLimits) =>
    f[key] === undefined
      ? DEFAULT_LIMITS[key]
      : integer(f[key], DEFAULT_LIMITS[key], 1);
  return {
    maxRoots: pick("maxRoots"),
    maxEntries: pick("maxEntries"),
    maxFiles: pick("maxFiles"),
    maxFileBytes: pick("maxFileBytes"),
    maxTotalBytes: pick("maxTotalBytes"),
    maxDepth: pick("maxDepth"),
  };
}
function nodeIdentity(): GoalSdkSourceNodeIdentity {
  return {
    version: process.version,
    v8: process.versions.v8,
    modules: process.versions.modules,
    platform: process.platform,
    arch: process.arch,
    executable: realpathSync(process.execPath),
  };
}
function validateNode(value: unknown): GoalSdkSourceNodeIdentity {
  const current = nodeIdentity();
  const f = fields(value, Object.keys(current));
  for (const [key, expected] of Object.entries(current))
    if (f[key] !== expected) fail("NODE_MISMATCH");
  return current;
}
function absolute(value: unknown): string {
  const path = text(value);
  if (!isAbsolute(path) || resolve(path) !== path)
    fail("PATH_NOT_ABSOLUTE_CANONICAL");
  return path;
}
function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (rel !== ".." &&
      !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) &&
      !isAbsolute(rel))
  );
}
function canonical(path: string): void {
  if (realpathSync(path) !== path || lstatSync(path).isSymbolicLink())
    fail("SYMLINK_OR_NONCANONICAL");
}
function fileKind(path: string): GoalSdkSourceFile["kind"] | undefined {
  const extension = extname(path).toLowerCase();
  if ([".node", ".wasm"].includes(extension))
    fail("NATIVE_OR_WASM_UNQUALIFIED");
  if ([".js", ".mjs", ".cjs"].includes(extension)) return "javascript";
  if (extension === ".json") return "json";
  return undefined;
}
/** No following final symlinks; bounded fd reads and stability checks. These
 * checks detect ordinary races, but are deliberately NOT an OS sandbox. */
function readRegular(path: string, max: number): Buffer {
  canonical(path);
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1) fail("NOT_SINGLE_REGULAR_FILE");
    if (before.size > max) fail("FILE_BYTES_LIMIT");
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!n) fail("FILE_CHANGED_DURING_READ");
      offset += n;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, offset))
      fail("FILE_CHANGED_DURING_READ");
    const after = fstatSync(fd);
    const linked = lstatSync(path);
    if (
      before.dev !== linked.dev ||
      before.ino !== linked.ino ||
      linked.isSymbolicLink() ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      fail("FILE_CHANGED_DURING_READ");
    canonical(path);
    return bytes;
  } finally {
    closeSync(fd);
  }
}
function utf8(bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes);
  } catch {
    return fail("NON_UTF8_SOURCE");
  }
}
/** Bound depth/nodes and reject duplicate JSON keys (including escaped aliases),
 * then use the native parser for complete JSON grammar validation. */
type SourceJson =
  | null
  | boolean
  | number
  | string
  | SourceJson[]
  | { [key: string]: SourceJson };
function json(bytes: Uint8Array): SourceJson {
  const source = utf8(bytes);
  let at = 0;
  let nodes = 0;
  const whitespace = () => {
    while (/[\t\n\r ]/.test(source[at] ?? "x")) at++;
  };
  const string = (): string => {
    const start = at++;
    while (at < source.length) {
      const char = source[at++];
      if (char === "\\") at++;
      else if (char === '"')
        return JSON.parse(source.slice(start, at)) as string;
    }
    return fail("MALFORMED_JSON");
  };
  const visit = (depth: number): void => {
    if (depth > 64 || ++nodes > 100_000) fail("JSON_COMPLEXITY_LIMIT");
    whitespace();
    const char = source[at];
    if (char === '"') {
      string();
      return;
    }
    if (char === "{" || char === "[") {
      at++;
      const end = char === "{" ? "}" : "]";
      const seen = new Set<string>();
      whitespace();
      if (source[at] === end) {
        at++;
        return;
      }
      while (at < source.length) {
        whitespace();
        if (char === "{") {
          if (source[at] !== '"') fail("MALFORMED_JSON");
          const key = string();
          if (seen.has(key)) fail("DUPLICATE_JSON_KEY");
          seen.add(key);
          whitespace();
          if (source[at++] !== ":") fail("MALFORMED_JSON");
        }
        visit(depth + 1);
        whitespace();
        if (source[at] === end) {
          at++;
          return;
        }
        if (source[at++] !== ",") fail("MALFORMED_JSON");
      }
      fail("MALFORMED_JSON");
    }
    const start = at;
    while (at < source.length && !/[\s,}\]]/.test(source[at])) at++;
    if (start === at) fail("MALFORMED_JSON");
  };
  try {
    visit(0);
    whitespace();
    if (at !== source.length) fail("MALFORMED_JSON");
    return JSON.parse(source) as SourceJson;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("GOAL_SDK_SOURCE_"))
      throw error;
    return fail("MALFORMED_JSON");
  }
}
function manifest(
  value: unknown,
  root = false,
): { name?: string; version?: string; type?: string } {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    fail("MALFORMED_MANIFEST");
  const f = value as Record<string, unknown>;
  if (f.type !== undefined && f.type !== "module" && f.type !== "commonjs")
    fail("MANIFEST_TYPE_UNSUPPORTED");
  return {
    ...(root ? { name: text(f.name, 256), version: text(f.version, 256) } : {}),
    type: f.type as string | undefined,
  };
}

/** JR (parallel-jr: a full catalog re-hash costs ~1 s of synchronous main-thread fs/sha per call and the offline driver
 * repeats it for every request/metadata frame; under 2-3 parallel Pi processes those blocks starve the 10 s currentness
 * and 30 s metadata timers). Per-process memo of FULL verifications (readRegular: canonical path, single regular file,
 * bounded fd read + EOF, stable fstat/lstat, UTF-8/strict-JSON validation, sha256), keyed by path and the bigint lstat
 * tuple (dev, ino, size, mtimeNs, ctimeNs, mode, uid, nlink) observed BEFORE and AFTER that read. ctime cannot be set back
 * by an unprivileged writer, so any content change of the same inode changes the tuple and forces a re-hash. Used ONLY when
 * the caller opts in with { reuseVerifiedStat: true } (the offline driver's periodic recheck); { seedVerifiedStat: true }
 * (the offline driver's sealed start-of-run capture) re-reads and re-hashes EVERY file and only records the result. Every
 * other capture — catalog() recapture and all paid/SDK observation lanes — still re-reads and re-hashes every file. Package manifests (package.json) are always re-read. Directory census, symlink/type checks, roots and limits are
 * re-run on every call; only the per-file content read+hash of an unchanged-tuple member is skipped. */
const verifiedCatalogFiles = new Map<string, { readonly tuple: string; readonly kind: GoalSdkSourceFile["kind"]; readonly bytes: number; readonly sha256: string }>();
function catalogTuple(path: string, held?: BigIntStats): string {
  const s = held ?? lstatSync(path, { bigint: true });
  if (!s.isFile() || s.isSymbolicLink()) return "";
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.mode, s.uid, s.nlink].join("\0");
}
/** Test seam: forget every memoized catalog file verification. */
export function resetGoalSdkSourceCatalogMemoForTest(): void { verifiedCatalogFiles.clear(); }

export function captureGoalSdkSourceCatalog(input: {
  readonly packageRoots: readonly string[];
  readonly limits?: Partial<GoalSdkSourceLimits>;
}, options?: { readonly reuseVerifiedStat?: boolean; readonly seedVerifiedStat?: boolean }): GoalSdkSourceCatalog {
  const reuse = options?.reuseVerifiedStat === true, seed = reuse || options?.seedVerifiedStat === true;
  const f = fields(input, ["packageRoots"], ["limits"]);
  const cap = limits(f.limits);
  const roots = array(f.packageRoots, cap.maxRoots).map(absolute).sort();
  if (!roots.length || new Set(roots).size !== roots.length)
    fail("DUPLICATE_OR_EMPTY_ROOTS");
  const files: GoalSdkSourceFile[] = [];
  const packages: GoalSdkSourcePackage[] = [];
  const seenFiles = new Set<string>();
  const rootSet = new Set(roots);
  const identities = new Map<string, GoalSdkSourcePackage>();
  let entries = 0;
  let total = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > cap.maxDepth) fail("DEPTH_LIMIT");
    canonical(dir);
    const handle = opendirSync(dir);
    try {
      for (
        let entry = handle.readSync();
        entry !== null;
        entry = handle.readSync()
      ) {
        if (++entries > cap.maxEntries) fail("ENTRY_COUNT_LIMIT");
        const path = join(dir, entry.name);
        if (!inside(path, dir)) fail("OUTSIDE_ROOT");
        const stat: BigIntStats | Stats = seed ? lstatSync(path, { bigint: true }) : lstatSync(path);
        if (stat.isSymbolicLink()) fail("SYMLINK_OR_NONCANONICAL");
        if (stat.isDirectory()) {
          if (entry.name !== "node_modules") walk(path, depth + 1);
        } else if (stat.isFile()) {
          const kind = fileKind(path);
          if (kind === undefined) continue;
          if (seenFiles.has(path)) fail("OVERLAPPING_ROOTS");
          seenFiles.add(path);
          if (files.length >= cap.maxFiles) fail("FILE_COUNT_LIMIT");
          const manifestFile = kind === "json" && basename(path) === "package.json";
          const tuple = seed && !manifestFile ? catalogTuple(path, stat as BigIntStats) : "";
          if (tuple && reuse) {
            const hit = verifiedCatalogFiles.get(path);
            if (hit && hit.tuple === tuple && hit.kind === kind) {
              if (hit.bytes > Math.min(cap.maxFileBytes, cap.maxTotalBytes - total)) fail("FILE_BYTES_LIMIT");
              total += hit.bytes;
              files.push({ path, kind, bytes: hit.bytes, sha256: hit.sha256 });
              continue;
            }
          }
          if (seed) verifiedCatalogFiles.delete(path);
          const bytes = readRegular(
            path,
            Math.min(cap.maxFileBytes, cap.maxTotalBytes - total),
          );
          total += bytes.length;
          if (kind === "json" && basename(path) === "package.json") {
            const parsed = json(bytes);
            const dir = dirname(path);
            const identity = manifest(parsed, rootSet.has(dir));
            if (rootSet.has(dir))
              identities.set(dir, { path: dir, name: identity.name!, version: identity.version! });
          } else {
            // Inactive SDK build/docs files may be JSONC. Pin their exact UTF-8
            // bytes, like inactive JS; do not mistake them for Node manifests.
            // A real JSON import still passes through Node's loader AND our
            // exact loaded-source check. Package metadata stays strict above.
            utf8(bytes);
            if (kind === "json") {
              try { json(bytes); }
              catch (error) {
                // A non-JSON configuration is inert unless Node actually loads
                // it (then Node rejects it). Valid JSON still rejects duplicate
                // keys/complexity rather than silently normalising ambiguity.
                if (!(error instanceof Error) || error.message !== "GOAL_SDK_SOURCE_MALFORMED_JSON") throw error;
              }
            }
          }
          const record = { path, kind, bytes: bytes.length, sha256: sha(bytes) };
          files.push(record);
          if (tuple && catalogTuple(path) === tuple)
            verifiedCatalogFiles.set(path, { tuple, kind, bytes: record.bytes, sha256: record.sha256 });
        } else {
          fail("NOT_REGULAR_ENTRY");
        }
      }
      canonical(dir);
    } finally {
      handle.closeSync();
    }
  };
  for (const path of roots) {
    canonical(path);
    if (!lstatSync(path).isDirectory()) fail("NOT_PACKAGE_DIRECTORY");
    walk(path, 0);
    const identity = identities.get(path);
    if (!identity) fail("ROOT_MANIFEST_REQUIRED");
    packages.push(identity);
  }
  files.sort((a, b) => compare(a.path, b.path));
  const body = {
    schema: "goal-sdk-source-catalog-v1" as const,
    node: nodeIdentity(),
    limits: cap,
    packages,
    files,
  };
  return freeze({ ...body, digest: digest(body) });
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
function catalog(value: unknown, recapture = true): GoalSdkSourceCatalog {
  const f = fields(value, [
    "schema",
    "node",
    "limits",
    "packages",
    "files",
    "digest",
  ]);
  if (f.schema !== "goal-sdk-source-catalog-v1") fail("CATALOG_SCHEMA");
  const node = validateNode(f.node);
  const cap = limits(f.limits);
  const packages = array(f.packages, cap.maxRoots).map((value) => {
    const p = fields(value, ["path", "name", "version"]);
    return {
      path: absolute(p.path),
      name: text(p.name, 256),
      version: text(p.version, 256),
    };
  });
  const files = array(f.files, cap.maxFiles).map((value) => {
    const file = fields(value, ["path", "kind", "sha256", "bytes"]);
    const path = absolute(file.path);
    const kind = fileKind(path);
    if (!kind || file.kind !== kind) fail("CATALOG_FILE_KIND");
    return {
      path,
      kind,
      bytes: integer(file.bytes, cap.maxFileBytes),
      sha256: hash(file.sha256),
    };
  });
  const body = {
    schema: "goal-sdk-source-catalog-v1" as const,
    node,
    limits: cap,
    packages,
    files,
  };
  if (hash(f.digest) !== digest(body)) fail("CATALOG_DIGEST");
  if (!recapture) return freeze({ ...body, digest: hash(f.digest) });
  // Re-capture, don't trust paths/hashes/limits in a transported object. Detects
  // additions, symlinks, duplicate paths, changed manifests and changed sources.
  const actual = captureGoalSdkSourceCatalog({
    packageRoots: packages.map((p) => p.path),
    limits: cap,
  });
  if (
    !same(body, {
      schema: actual.schema,
      node: actual.node,
      limits: actual.limits,
      packages: actual.packages,
      files: actual.files,
    })
  )
    fail("CATALOG_CHANGED");
  return actual;
}
function fileURL(value: unknown): string {
  const url = text(value);
  let path: string;
  try {
    path = fileURLToPath(url);
  } catch {
    return fail("NON_FILE_URL");
  }
  if (pathToFileURL(absolute(path)).href !== url) fail("URL_NOT_CANONICAL");
  return url;
}
function attributes(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || types.isProxy(value) || Array.isArray(value))
    fail("IMPORT_ATTRIBUTES");
  const keys = Reflect.ownKeys(value);
  if (keys.length > 16 || keys.some((key) => typeof key !== "string"))
    fail("IMPORT_ATTRIBUTES");
  const f = fields(value, keys as string[]);
  return Object.fromEntries(
    (keys as string[]).sort().map((key) => [text(key, 256), text(f[key], 256)]),
  );
}
function conditions(value: unknown): string[] {
  const result = array(value, 32)
    .map((item) => text(item, 256))
    .sort();
  if (new Set(result).size !== result.length) fail("CONDITIONS_DUPLICATE");
  return result;
}
function resolutionKey(
  record: Pick<GoalSdkSourceResolution, "specifier" | "parentURL">,
): string {
  return JSON.stringify([record.specifier, record.parentURL]);
}
function builtin(url: string): boolean {
  return url.startsWith("node:") && isBuiltin(url);
}
function validURL(url: unknown, files: Map<string, GoalSdkSourceFile>): string {
  const result = text(url);
  if (!builtin(result) && !files.has(fileURL(result))) fail("UNCATALOGUED_URL");
  return result;
}
function proof(
  value: unknown,
  cat: GoalSdkSourceCatalog,
  entry: string,
  files: Map<string, GoalSdkSourceFile>,
): GoalSdkSourceProof {
  const f = fields(value, [
    "schema",
    "catalogDigest",
    "node",
    "entryParentURL",
    "resolutions",
    "loads",
    "digest",
  ]);
  if (
    f.schema !== "goal-sdk-source-proof-v1" ||
    f.catalogDigest !== cat.digest ||
    f.entryParentURL !== entry
  )
    fail("PROOF_BINDING");
  const node = validateNode(f.node);
  const resolutions = array(f.resolutions, MAX_RECORDS).map((value): GoalSdkSourceResolution => {
    const r = fields(value, [
      "specifier", "parentURL", "conditions", "attributes", "url",
    ], ["missing"]);
    const parentURL = fileURL(r.parentURL);
    if (parentURL !== entry && !files.has(parentURL)) fail("PROOF_PARENT");
    const base = { specifier: text(r.specifier), parentURL,
      conditions: conditions(r.conditions), attributes: attributes(r.attributes) };
    if (r.url === null) {
      const missing = r.missing;
      if (missing !== "MODULE_NOT_FOUND" && missing !== "ERR_MODULE_NOT_FOUND") fail("PROOF_MISSING_RESOLUTION");
      return { ...base, url: null, missing };
    }
    if (r.missing !== undefined) fail("PROOF_RESOLUTION_OUTCOME");
    return { ...base, url: validURL(r.url, files) };
  });
  const loads = array(f.loads, MAX_RECORDS).map((value) => {
    const l = fields(value, ["url", "format", "sha256", "bytes"]);
    const url = validURL(l.url, files);
    if (typeof l.format !== "string" || !["module", "commonjs", "json", "builtin"].includes(l.format))
      fail("PROOF_FORMAT");
    const format = l.format as GoalSdkSourceLoad["format"];
    const bytes = integer(l.bytes, cat.limits.maxFileBytes);
    if (builtin(url)) {
      if (format !== "builtin" || l.sha256 !== null || bytes !== 0)
        fail("PROOF_BUILTIN");
    } else {
      const file = files.get(url)!;
      if (
        (file.kind === "json"
          ? format !== "json"
          : !["commonjs", "module"].includes(format)) ||
        l.sha256 !== file.sha256 ||
        bytes !== file.bytes
      )
        fail("PROOF_SOURCE");
    }
    return {
      url,
      format,
      sha256: l.sha256 === null ? null : hash(l.sha256),
      bytes,
    };
  });
  if (
    !resolutions.length ||
    !loads.length ||
    new Set(resolutions.map(resolutionKey)).size !== resolutions.length ||
    new Set(loads.map((l) => l.url)).size !== loads.length
  )
    fail("PROOF_EMPTY_OR_DUPLICATE");
  if (
    !same(
      resolutions,
      [...resolutions].sort((a, b) =>
        compare(resolutionKey(a), resolutionKey(b)),
      ),
    ) ||
    !same(
      loads,
      [...loads].sort((a, b) => compare(a.url, b.url)),
    )
  )
    fail("PROOF_ORDER");
  const loadedURLs = new Set(loads.map((l) => l.url));
  const resolvedURLs = new Set(resolutions.map((r) => r.url));
  for (const r of resolutions) {
    if (r.url !== null && !builtin(r.url) && !loadedURLs.has(r.url))
      fail("PROOF_UNLOADED_RESOLUTION");
    if (r.parentURL !== entry && !loadedURLs.has(r.parentURL))
      fail("PROOF_UNLOADED_PARENT");
  }
  for (const l of loads)
    if (!resolvedURLs.has(l.url)) fail("PROOF_UNRESOLVED_LOAD");
  const body = {
    schema: "goal-sdk-source-proof-v1" as const,
    catalogDigest: cat.digest,
    node,
    entryParentURL: entry,
    resolutions,
    loads,
  };
  if (hash(f.digest) !== digest(body)) fail("PROOF_DIGEST");
  return freeze({ ...body, digest: digest(body) });
}

function missingModuleCode(error: unknown): GoalSdkSourceResolution["missing"] | null {
  if (!error || typeof error !== "object" || types.isProxy(error)) return null;
  const d = Object.getOwnPropertyDescriptor(error, "code");
  const code: unknown = d && "value" in d ? d.value : undefined;
  return code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND" ? code : null;
}

/** Descriptor-only bounded metadata copy for the private parent/worker handoff.
 * Does not read SDK files/import code/install hooks or authenticate proof origin.
 * The worker MUST still install its guard, which re-captures actual file bytes. */
export function snapshotGoalSdkSourceInstall(input: unknown): GoalSdkSourceInstall {
  const f = fields(input, ["catalog", "entryParentURL", "mode"], ["proof"]);
  const cat = catalog(f.catalog, false), entry = fileURL(f.entryParentURL);
  if (f.mode === "record" && f.proof === undefined)
    return freeze({ catalog: cat, entryParentURL: entry, mode: "record" as const });
  if (f.mode !== "enforce" || f.proof === undefined) fail("ORIGINAL_PROOF_REQUIRED");
  const files = new Map(cat.files.map(file => [pathToFileURL(file.path).href, file]));
  return freeze({ catalog: cat, entryParentURL: entry, mode: "enforce" as const,
    proof: proof(f.proof, cat, entry, files) });
}

/** Synchronous hooks inspect the bytes returned by nextLoad, not just the disk.
 * UTF-8 string/Buffer/Uint8Array JS and JSON are supported. Null source is refused
 * except for builtins. Native/WASM/TS/data/URL queries/transformed sources refused.
 * Node's synchronous require loader can return {format: undefined, source:string}:
 * normalize ONLY explicit CJS (.cjs, or .js in non-module packages), in a require
 * context. Other undefined-format results, arbitrary binary views/ArrayBuffers,
 * and unknown loader behavior are refused, never replaced with disk bytes.
 * Cached builtins may have no load hook: their exact resolution and Node identity
 * are still pinned, without fabricating a load event. Every actual builtin load
 * must have null/absent source and is compared as a builtin identity. A given
 * (specifier,parentURL) must have one stable conditions/attributes/URL identity;
 * mixed contexts on that same pair fail closed rather than overwrite evidence.
 * Record proof must come from the caller's original trusted recording worker;
 * transporting/rehashing this ordinary data does not authenticate its origin.
 */
export function installGoalSdkSourceGuard(
  input: GoalSdkSourceInstall,
): GoalSdkSourceGuard {
  if (isMainThread) fail("WORKER_ONLY");
  if (installed) fail("ALREADY_INSTALLED");
  if (typeof registerHooks !== "function") fail("REGISTER_HOOKS_UNAVAILABLE");
  // Preloads and non-file/eval/CJS bootstraps cannot satisfy this API's contract.
  if (
    process.execArgv.length ||
    process.env.NODE_OPTIONS ||
    Object.keys(createRequire(import.meta.url).cache).length
  )
    fail("WORKER_NOT_CLEAN");
  const f = fields(input, ["catalog", "entryParentURL", "mode"], ["proof"]);
  if (f.mode !== "record" && f.mode !== "enforce") fail("MODE");
  if (f.mode === "enforce" && f.proof === undefined)
    fail("ORIGINAL_PROOF_REQUIRED");
  if (f.mode === "record" && f.proof !== undefined)
    fail("RECORD_PROOF_UNEXPECTED");
  const entry = fileURL(f.entryParentURL);
  const entryPath = fileURLToPath(entry);
  canonical(entryPath);
  if (
    !process.argv[1] ||
    pathToFileURL(resolve(process.argv[1])).href !== entry ||
    ![".mjs", ".js"].includes(extname(entryPath))
  )
    fail("WORKER_ENTRY_MISMATCH");
  const cat = catalog(f.catalog);
  const files = new Map(
    cat.files.map((file) => [pathToFileURL(file.path).href, file]),
  );
  if (files.has(entry)) fail("BOOTSTRAP_MUST_BE_EXTERNAL");
  const original =
    f.mode === "enforce" ? proof(f.proof, cat, entry, files) : undefined;
  const expectedResolutions = new Map(
    original?.resolutions.map((r) => [resolutionKey(r), r]),
  );
  const expectedLoads = new Map(original?.loads.map((l) => [l.url, l]));
  const resolutions = new Map<string, GoalSdkSourceResolution>();
  const resolvedURLs = new Set<string>();
  const loads = new Map<string, GoalSdkSourceLoad>();
  const metadata = cat.files.filter((file) => file.kind === "json" && basename(file.path) === "package.json");
  let fault = false;
  let failureCode: string | null = null;
  const run = <T>(fn: () => T): T => {
    if (fault) fail("GUARD_POISONED");
    try {
      return fn();
    } catch (error) {
      fault = true;
      const descriptor = error && typeof error === "object" && !types.isProxy(error)
        ? Object.getOwnPropertyDescriptor(error, "message") : undefined;
      const message: unknown = descriptor && "value" in descriptor ? descriptor.value : undefined;
      const codeDescriptor = error && typeof error === "object" && !types.isProxy(error)
        ? Object.getOwnPropertyDescriptor(error, "code") : undefined;
      const code: unknown = codeDescriptor && "value" in codeDescriptor ? codeDescriptor.value : undefined;
      failureCode ??= typeof message === "string" && /^GOAL_SDK_SOURCE_[A-Z_]{1,100}$/.test(message)
        ? message : typeof code === "string" && /^(?:ERR_[A-Z_]+|MODULE_NOT_FOUND)$/.test(code) && code.length <= 60
          ? `GOAL_SDK_SOURCE_NODE_${code}` : "GOAL_SDK_SOURCE_UNCLASSIFIED_HOOK_FAILURE";
      throw error;
    }
  };
  const verifyFile = (file: GoalSdkSourceFile): Buffer => {
    const bytes = readRegular(file.path, cat.limits.maxFileBytes);
    if (bytes.length !== file.bytes || sha(bytes) !== file.sha256)
      fail("SOURCE_CHANGED");
    return bytes;
  };
  const explicitCommonjs = (file: GoalSdkSourceFile): boolean => {
    if (extname(file.path) === ".cjs") return true;
    if (extname(file.path) !== ".js") return false;
    let dir = dirname(file.path);
    while (cat.packages.some((p) => inside(dir, p.path))) {
      const manifestFile = files.get(
        pathToFileURL(join(dir, "package.json")).href,
      );
      if (manifestFile)
        return manifest(json(verifyFile(manifestFile))).type !== "module";
      dir = dirname(dir);
    }
    return false;
  };
  installed = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      let missingError: unknown;
      const resolved = run(() => {
        const parentURL = fileURL(context.parentURL);
        if (parentURL !== entry && !loads.has(parentURL))
          fail("UNKNOWN_PARENT");
        const base = {
          specifier: text(specifier),
          parentURL,
          conditions: conditions(context.conditions),
          attributes: attributes(context.importAttributes),
        };
        const key = resolutionKey(base);
        const expected = expectedResolutions.get(key);
        if (
          original &&
          (!expected ||
            !same(base, {
              specifier: expected.specifier,
              parentURL: expected.parentURL,
              conditions: expected.conditions,
              attributes: expected.attributes,
            }))
        )
          fail("RESOLUTION_NOT_PROVEN");
        const retain = (record: GoalSdkSourceResolution) => {
          if (expected && !same(record, expected)) fail("RESOLUTION_CHANGED");
          const prior = resolutions.get(key);
          if (prior && !same(prior, record)) fail("AMBIGUOUS_RESOLUTION");
          if (!prior && resolutions.size >= MAX_RECORDS) fail("PROOF_RECORD_LIMIT");
          resolutions.set(key, record);
          if (record.url !== null) resolvedURLs.add(record.url);
        };
        // Node reads these manifests without load hooks. Other JSON bytes are
        // pinned when captured and whenever actually loaded, not reinterpreted.
        for (const file of metadata) verifyFile(file);
        let result: ReturnType<typeof nextResolve>;
        try { result = nextResolve(specifier, context); }
        catch (error) {
          const missing = missingModuleCode(error);
          if (!missing) throw error;
          retain({ ...base, url: null, missing });
          missingError = error;
          return undefined;
        }
        retain({ ...base, url: validURL(result.url, files) });
        return result;
      });
      // The SDK may intentionally catch an absent OPTIONAL dependency. Re-throw
      // Node's exact error outside the poison wrapper; its exact failed lookup
      // is part of the original proof, not ignored, loaded or future permission.
      if (resolved === undefined) throw missingError;
      return resolved;
    },
    load(url, context, nextLoad) {
      return run(() => {
        validURL(url, files);
        if (!resolvedURLs.has(url)) fail("UNRESOLVED_LOAD");
        const expected = expectedLoads.get(url);
        if (original && !expected) fail("LOAD_NOT_PROVEN");
        const result = nextLoad(url, context);
        let record: GoalSdkSourceLoad;
        let format = result.format;
        if (builtin(url)) {
          if (format !== "builtin" || result.source != null)
            fail("BUILTIN_SOURCE_UNSUPPORTED");
          record = { url, format: "builtin", sha256: null, bytes: 0 };
        } else {
          const file = files.get(url)!;
          verifyFile(file);
          if (
            format == null &&
            typeof result.source === "string" &&
            context.conditions.includes("require") &&
            explicitCommonjs(file)
          )
            format = "commonjs";
          if (
            (file.kind === "json"
              ? format !== "json"
              : format !== "module" && format !== "commonjs") ||
            (extname(file.path) === ".mjs" && format !== "module") ||
            (extname(file.path) === ".cjs" && format !== "commonjs")
          )
            fail("LOAD_FORMAT_UNSUPPORTED");
          const source = result.source;
          // Do not reinterpret arbitrary binary views, null CJS source, or TS.
          if (
            typeof source !== "string" &&
            !Buffer.isBuffer(source) &&
            !(source instanceof Uint8Array)
          )
            fail("LOAD_SOURCE_UNSUPPORTED");
          const bytes =
            typeof source === "string"
              ? Buffer.from(source, "utf8")
              : Buffer.from(source);
          if (
            bytes.length !== file.bytes ||
            sha(bytes) !== file.sha256 ||
            utf8(bytes) !== (typeof source === "string" ? source : utf8(bytes))
          )
            fail("LOADED_SOURCE_CHANGED");
          record = {
            url,
            format: format as GoalSdkSourceLoad["format"],
            sha256: sha(bytes),
            bytes: bytes.length,
          };
        }
        if (expected && !same(expected, record)) fail("LOAD_CHANGED");
        const prior = loads.get(url);
        if (prior && !same(prior, record)) fail("AMBIGUOUS_LOAD");
        if (!prior && loads.size >= MAX_RECORDS) fail("PROOF_RECORD_LIMIT");
        loads.set(url, record);
        return { ...result, format };
      });
    },
  });
  return Object.freeze({
    failureCode: () => failureCode,
    snapshot: () =>
      run(() => {
        const body = {
          schema: "goal-sdk-source-proof-v1" as const,
          catalogDigest: cat.digest,
          node: cat.node,
          entryParentURL: entry,
          resolutions: [...resolutions.values()].sort((a, b) =>
            compare(resolutionKey(a), resolutionKey(b)),
          ),
          loads: [...loads.values()].sort((a, b) => compare(a.url, b.url)),
        };
        const captured = proof(
          { ...body, digest: digest(body) },
          cat,
          entry,
          files,
        );
        if (original && captured.digest !== original.digest)
          fail("PROOF_COVERAGE_INCOMPLETE");
        return captured;
      }),
  });
}
