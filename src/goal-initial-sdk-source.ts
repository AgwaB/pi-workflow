import { constants, closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, type BigIntStats } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

/** Owner-local initial SDK lane location. Never shipped: it comes from the
 * PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG absolute JSON path, else the ignored,
 * untracked package-relative `internal/goal-initial-sdk.json` (see
 * tools/release/check-public-surface.mjs: tracked text must not contain a local
 * home path and internal/ must never be tracked). Absent/invalid config =>
 * empty location => every source/host/supplier check below refuses (fail-closed).
 * Location is NOT authority: the pinned manifest SHA, file count, total bytes and
 * exact tree are still verified on every observation. */
export const INITIAL_SDK_CONFIG_ENV = "PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG";
function packageRootFrom(start: string): string {
  for (let directory = start, depth = 0; depth < 4; depth += 1, directory = dirname(directory)) {
    try {
      const manifest = join(directory, "package.json");
      if (existsSync(manifest) && (JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown }).name === "@agwab/pi-workflow") return directory;
    } catch { return ""; }
  }
  return "";
}
const PACKAGE_ROOT = (() => { try { return packageRootFrom(dirname(fileURLToPath(import.meta.url))); } catch { return ""; } })();
function exactAbsolute(value: unknown): string {
  return typeof value === "string" && isAbsolute(value) && normalize(value) === value && !value.includes("\0") && !value.includes("\\") ? value : "";
}
function readInitialSdkConfig(): Readonly<{ path: string; sdkPackage: string; node: string }> {
  const none = Object.freeze({ path: "", sdkPackage: "", node: "" });
  try {
    const fromEnv = process.env[INITIAL_SDK_CONFIG_ENV];
    const path = fromEnv !== undefined ? exactAbsolute(fromEnv) : PACKAGE_ROOT ? join(PACKAGE_ROOT, "internal", "goal-initial-sdk.json") : "";
    if (!path) return none;
    const held = lstatSync(path, { throwIfNoEntry: false });
    if (!held || !held.isFile() || held.isSymbolicLink() || held.uid !== process.getuid?.() || (Number(held.mode) & 0o022) !== 0 || held.size > 65536) return none;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { sdkPackage?: unknown; node?: unknown };
    const sdkPackage = exactAbsolute(parsed.sdkPackage), node = exactAbsolute(parsed.node);
    return sdkPackage && node ? Object.freeze({ path, sdkPackage, node }) : none;
  } catch { return none; }
}
const CONFIG = readInitialSdkConfig();
/** Absolute config path actually used ("" when unconfigured). */
export const INITIAL_SDK_CONFIG_PATH = CONFIG.path;
/** "" when unconfigured; every consumer compares exact absolute roots, so "" never matches. */
export const INITIAL_SDK_PACKAGE = CONFIG.sdkPackage;
/** Node binary pinned (by content observation) into the initial bootstrap; "" when unconfigured. */
export const INITIAL_SDK_NODE = CONFIG.node;
export function initialSdkLaneConfigured(): boolean { return INITIAL_SDK_PACKAGE !== "" && INITIAL_SDK_NODE !== ""; }
const MANIFEST = INITIAL_SDK_PACKAGE ? join(dirname(INITIAL_SDK_PACKAGE), "OUTPUT-MANIFEST.json") : "";
const MANIFEST_SHA = "17015fd1c60276919e9a257e3255def78f8edb2fa35598ba138369c18c008bba";
export interface InitialSdkFile { readonly path: string; readonly bytes: number; readonly mode: number; readonly sha256: string }
// One fixed helper closure shared by host observation and the dormant supplier.
// Public code descriptors are DATA only; neither paths nor hashes mint an SDK
// realm, original registry, Core final-frame or import/auth admission.
// Package-relative dev helpers (tools/release is not in package "files"); absent => refused.
const HELPER_ROOT = PACKAGE_ROOT ? join(PACKAGE_ROOT, "tools", "release") : "";
export const INITIAL_SDK_NATIVE_HELPERS: Readonly<Record<"factory" | "bridge" | "composition" | "arguments", InitialSdkFile>> = Object.freeze({
  factory: Object.freeze({ path: join(HELPER_ROOT, "goal-sdk-memory-runtime.mjs"), bytes: 6220, mode: 0o644, sha256: "d5dae139c392d4be694bf6b93098b9e4fe6aa9181c10afce790a125b599a08e3" }),
  bridge: Object.freeze({ path: join(HELPER_ROOT, "goal-initial-sdk-native-bridge.mjs"), bytes: 8975, mode: 0o644, sha256: "1fdcc5e6d330283c4afd527755e1272831feb8c71edfbf88197dc431a1cebeda" }),
  composition: Object.freeze({ path: join(HELPER_ROOT, "goal-initial-sdk-native-composition.mjs"), bytes: 11916, mode: 0o644, sha256: "7e0c7ff3a5be070c01d4ed4674c9338fed567ef602eb825c44d429ce5b7b1626" }),
  arguments: Object.freeze({ path: join(HELPER_ROOT, "goal-sdk-memory-arguments.mjs"), bytes: 4706, mode: 0o644, sha256: "beabddee4d56381b3c1f856a2f410b8a8254720c4d9070d957a7a62f40602eb9" }),
});
/** Fixed dormant candidate DATA, never a launch seal, admission or import grant.
 * A backend must not auto-select it merely because bootstrap assets exist.
 * Every prerequisite is private original custody, not caller-supplied JSON. */
export const INITIAL_SDK_NATIVE_SUPPLIER = Object.freeze({
  schema: "goal-initial-sdk-supplier-candidate-v1" as const,
  packageRoot: INITIAL_SDK_PACKAGE,
  manifestSha256: MANIFEST_SHA,
  helpers: INITIAL_SDK_NATIVE_HELPERS,
  sdkEntry: "refused" as const,
  importAdmitted: false as const,
  requires: Object.freeze([
    "qualified-original-request",
    "private-full-launch-seal",
    "same-peer-current-consumed-ready-backend-ids",
    "successful-physical-release-and-result-ack",
    "supported-route-and-independent-import-qualification",
  ] as const),
});
const unavailable = () => new Error("Goal initial SDK source unavailable or changed");
function safePath(path: string): void {
  if (!path || !isAbsolute(path) || normalize(path) !== path || path.includes("\0") || path.includes("\\") ||
      ["auth.json", "credentials.json", ".npmrc", ".netrc", ".env"].includes(basename(path))) throw unavailable();
  // Fresh native canonicalization resolves the FULL existing path at every
  // pre/post fence, rejecting ancestor/leaf links and non-directory ancestors.
  // Held-fd type/UID/mode/link/inode/content/EOF checks still follow below.
  // safePath itself caches nothing; JP memoizes only full tree-member verifications by stat tuple (observeInitialSdkTreeFile).
  if (realpathSync.native(path) !== path) throw unavailable();
}
/** Fixed public code assets ONLY, never a credential/sidecar reader. Declared
 * bytes+EOF and inode/version/UID/mode/link identity are rechecked on held fd.
 * This is an observation, not an OS lock or an atomic transitive-import proof. */
export function readInitialSdkFile(file: InitialSdkFile): Buffer {
  safePath(file.path);
  if (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > 134217728 ||
      ![0o444, 0o555, 0o644, 0o755].includes(file.mode) || !/^[a-f0-9]{64}$/.test(file.sha256)) throw unavailable();
  const same = (a: NonNullable<ReturnType<typeof lstatSync>>, b: NonNullable<ReturnType<typeof lstatSync>>) =>
    a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode && a.nlink === b.nlink &&
    a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
  const regular = (s: NonNullable<ReturnType<typeof lstatSync>>) => {
    if (!s.isFile() || s.isSymbolicLink() || s.uid !== process.getuid?.() || s.nlink !== 1 || s.size !== file.bytes ||
        (Number(s.mode) & 0o7777) !== file.mode) throw unavailable();
  };
  const before = lstatSync(file.path); regular(before);
  const fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const held = fstatSync(fd); regular(held);
    if (!same(before, held)) throw unavailable();
    const body = Buffer.alloc(file.bytes); let offset = 0;
    while (offset < body.length) { const n = readSync(fd, body, offset, body.length - offset, offset); if (!n) throw unavailable(); offset += n; }
    if (readSync(fd, Buffer.alloc(1), 0, 1, offset) !== 0 || createHash("sha256").update(body).digest("hex") !== file.sha256) throw unavailable();
    const after = fstatSync(fd), pathAfter = lstatSync(file.path); regular(after); regular(pathAfter);
    if (!same(held, after) || !same(held, pathAfter)) throw unavailable();
    safePath(file.path); return body;
  } finally { closeSync(fd); }
}
/** Exact code-tree membership check, not an import/Goal authority issuer.
 * Reject unlisted resolution targets and links as well as missing assets.
 * This remains an observation, not an atomic filesystem/import lock. */
export function assertInitialSdkCodeTree(root: string, files: readonly string[]): void { walkInitialSdkCodeTree(root, files); }
/** JR: same checks; optionally hands each member's (bigint) walk lstat to the caller so the memoized source observation
 * does not lstat all 19,192 members a second time. */
function walkInitialSdkCodeTree(root: string, files: readonly string[], memberStats?: Map<string, BigIntStats>): void {
  if (!isAbsolute(root) || normalize(root) !== root || !files.length || files.length > 20000) throw unavailable();
  safePath(root);
  const remainingFiles = new Set<string>(), remainingDirs = new Set<string>([root]);
  for (const file of files) {
    if (!file || isAbsolute(file) || normalize(file) !== file ||
        file.split("/").some(part => !part || part === "." || part === "..")) throw unavailable();
    const absolute = join(root, file);
    if (remainingFiles.has(absolute)) throw unavailable();
    remainingFiles.add(absolute);
    for (let parent = dirname(absolute); parent !== root; parent = dirname(parent)) remainingDirs.add(parent);
  }
  const walk = (directory: string): void => {
    const held = lstatSync(directory);
    if (!remainingDirs.delete(directory) || !held.isDirectory() || held.isSymbolicLink() ||
        held.uid !== process.getuid?.() || (Number(held.mode) & 0o022) !== 0) throw unavailable();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name), observed = memberStats ? lstatSync(path, { bigint: true }) : lstatSync(path);
      if (observed.isSymbolicLink()) throw unavailable();
      if (observed.isDirectory()) walk(path);
      else if (!observed.isFile() || Number(observed.uid) !== process.getuid?.() || Number(observed.nlink) !== 1 ||
               !remainingFiles.delete(path)) throw unavailable();
      else memberStats?.set(path, observed as BigIntStats);
    }
  };
  walk(root);
  if (remainingFiles.size || remainingDirs.size) throw unavailable();
}
/** Same immutable helper descriptors are consumed by the supplier imports.
 * Re-read every member; no cached success or caller-selected replacement. */
export function assertInitialNativeHelperSourceCurrent(): void {
  for (const file of Object.values(INITIAL_SDK_NATIVE_HELPERS)) readInitialSdkFile(file);
}

/** Only the constructor's chosen CT SDK layout is a source candidate. Reject
 * old/foreign/nonexact roots and versions BEFORE reading any code. A successful
 * observation still proves neither the installed registry realm nor Core frame
 * ownership; the host's independent qualification fence must remain closed. */
export function assertInitialSdkHostSourceCurrent(sdkRoot: string, codingAgentVersion: string): void {
  if (!initialSdkLaneConfigured() || codingAgentVersion !== "1.5.2" || sdkRoot !== join(INITIAL_SDK_PACKAGE, "node_modules/@earendil-works/pi-ai")) throw unavailable();
  assertInitialSdkSourceCurrent();
}

/** JP (parent decision; parallel-jo found the full re-hash of 19,192 files / 132.7 MB at every observation blocks the host
 * main thread 3-4 s): per process, a tree member whose FULL verification (readInitialSdkFile: realpath, held-fd identity,
 * declared bytes+EOF, sha256) passed is remembered by its stat tuple (path, dev, ino, size, mtimeNs, ctimeNs, mode, uid,
 * nlink) together with the pinned sha256/bytes. Re-hashed only when that tuple changes. ctime cannot be set back by a
 * user, so a content change of the same inode is always a re-hash. Links/ancestors stay covered: every observation still
 * lstat()s each member here and assertInitialSdkCodeTree walks the whole tree (no symlink, exact membership, owner,
 * nlink 1) after the loop. Only the source tree members are memoized; the manifest, helpers and bootstrap files are not. */
const verifiedTreeFiles = new Map<string, string>();
function treeFileTuple(file: InitialSdkFile, held?: BigIntStats): string | null {
  // An lstat failure propagates (fail closed, exactly one observation of the member before any read).
  const stat = held ?? lstatSync(file.path, { bigint: true });
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) return null;
  return [file.path, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.mode, stat.uid, stat.nlink, file.bytes, file.mode, file.sha256].join("\0");
}
function observeInitialSdkTreeFile(file: InitialSdkFile, fullRehash: boolean, held?: BigIntStats): void {
  const before = treeFileTuple(file, held);
  if (!fullRehash && before !== null && verifiedTreeFiles.get(file.path) === before) return;
  verifiedTreeFiles.delete(file.path);
  readInitialSdkFile(file);
  const after = treeFileTuple(file);
  if (before !== null && after === before) verifiedTreeFiles.set(file.path, after);
}
/** Test seam: forget every memoized tree verification (the next observation re-hashes everything). */
export function resetInitialSdkTreeMemoForTest(): void { verifiedTreeFiles.clear(); }

/** Pinned ready staged package, not arbitrary JSON authority. No SDK import,
 * getAvailable, auth lookup, env/config/PATH discovery, install or mutation.
 * JR: { fullRehash: true } bypasses the JP stat-tuple memo and re-reads + re-hashes EVERY member (refreshing the memo);
 * the native supplier uses it at both gates immediately before SDK import / paid frames, so those gates keep the exact
 * pre-JP guarantee (a same-stat content swap is still detected there). Periodic host checks use the memo. */
export function assertInitialSdkSourceCurrent(options?: Readonly<{ fullRehash?: boolean }>): void {
  const fullRehash = options?.fullRehash === true;
  if (!initialSdkLaneConfigured() || !MANIFEST) throw unavailable();
  const manifest = JSON.parse(readInitialSdkFile({ path: MANIFEST, bytes: 4181129, mode: 0o644, sha256: MANIFEST_SHA }).toString("utf8")) as { files?: InitialSdkFile[] };
  if (!Array.isArray(manifest.files) || manifest.files.length !== 19192) throw unavailable();
  const seen = new Set<string>(); let total = 0;
  if (fullRehash) {
    // Exact pre-JR order: read+hash every member, then the exact tree walk.
    for (const file of manifest.files) {
      if (typeof file.path !== "string" || isAbsolute(file.path) || normalize(file.path) !== file.path ||
          file.path.split("/").some(part => !part || part === "." || part === "..") || seen.has(file.path)) throw unavailable();
      seen.add(file.path); total += file.bytes;
      observeInitialSdkTreeFile({ ...file, path: join(INITIAL_SDK_PACKAGE, file.path) }, true);
    }
    if (total !== 132689800) throw unavailable();
    assertInitialSdkCodeTree(INITIAL_SDK_PACKAGE, [...seen]);
    return;
  }
  // Memoized periodic observation: validate the manifest list, walk the exact tree ONCE (bigint lstat per member), then
  // observe every member with that walk lstat as its "before" tuple (full read+hash whenever the tuple is not the
  // remembered verified one). Same checks and the same single failure verdict as the full path; only the order differs.
  for (const file of manifest.files) {
    if (typeof file.path !== "string" || isAbsolute(file.path) || normalize(file.path) !== file.path ||
        file.path.split("/").some(part => !part || part === "." || part === "..") || seen.has(file.path)) throw unavailable();
    seen.add(file.path); total += file.bytes;
  }
  if (total !== 132689800) throw unavailable();
  const walked = new Map<string, BigIntStats>();
  walkInitialSdkCodeTree(INITIAL_SDK_PACKAGE, [...seen], walked);
  for (const file of manifest.files) {
    const path = join(INITIAL_SDK_PACKAGE, file.path), held = walked.get(path);
    if (!held) throw unavailable();
    observeInitialSdkTreeFile({ ...file, path }, false, held);
  }
}
