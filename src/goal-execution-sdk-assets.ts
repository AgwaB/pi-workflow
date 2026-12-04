import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const NAMES = ["goal-execution-sdk-assets", "goal-execution-sdk-realm", "goal-execution-sdk-source", "goal-execution-sdk-worker"] as const;
const MANIFEST = "goal-sdk-worker-assets.json", MAX_BYTES = 1024 * 1024;
export interface GoalSdkWorkerAssets {
  readonly workerURL: string;
  readonly digest: string;
  /** Original physical files only. This is NOT effect/consent authority. */
  assertCurrent(): void;
}
function fail(): never { throw new Error("Goal SDK worker assets unavailable or changed; rebuild required"); }
function same(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid && a.nlink === b.nlink &&
    a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function stat(path: string, directory: boolean): BigIntStats {
  const s = lstatSync(path, { bigint: true });
  if ((directory ? !s.isDirectory() : !s.isFile()) || s.isSymbolicLink() ||
      typeof process.getuid !== "function" || s.uid !== BigInt(process.getuid()) || (s.mode & 0o022n) !== 0n ||
      (!directory && (s.nlink !== 1n || s.size < 1n || s.size > BigInt(MAX_BYTES)))) fail();
  return s;
}
function read(path: string, maximumBytes = MAX_BYTES): { info: BigIntStats; bytes: Buffer; sha256: string } {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > MAX_BYTES) fail();
  const before = stat(path, false);
  if (before.size > BigInt(maximumBytes)) fail();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!same(before, fstatSync(fd, { bigint: true }))) fail();
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) fail();
      offset += count;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0 || !same(before, fstatSync(fd, { bigint: true })) ||
        !same(before, stat(path, false))) fail();
    return { info: before, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  } finally { closeSync(fd); }
}
/** Fixed PUBLIC source-file observation for the worker's inspected SDK seams.
 * Caller selects only its admitted SDK paths. No module evaluation or authority. */
export function readGoalSdkAssetBytes(path: string, maximumBytes: number): Buffer {
  return read(path, maximumBytes).bytes;
}
function fields(value: unknown, names: readonly string[]): Record<string, unknown> {
  // JSON.parse only: no caller objects, callbacks or getters are reflected here.
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== names.length || Object.keys(value).some(key => !names.includes(key))) fail();
  return value as Record<string, unknown>;
}
function hash(value: unknown): value is string { return typeof value === "string" && /^[a-f0-9]{64}$/.test(value); }

/** Resolve a FIXED own build, never a caller-selected worker or fallback search.
 * Source-loaded Pi extensions use dist; package/library and unit output use their
 * own adjacent compiled worker. Both original TS and compiled bytes must match
 * the build-time before/after manifest. A stale or absent build refuses startup.
 *
 * The original loaded bootstrap/build toolchain is trusted. A manifest is not
 * authenticated consent, proof of in-memory source identity, or a same-user/OS
 * sandbox; deliberately hostile trusted code can manufacture a different build.
 */
export function captureGoalSdkWorkerAssets(realmModuleURL: string): GoalSdkWorkerAssets {
  try {
    const url = new URL(realmModuleURL);
    if (url.protocol !== "file:" || url.host || url.search || url.hash || url.href !== realmModuleURL) fail();
    const file = fileURLToPath(url), parent = dirname(file);
    let root: string, output: string;
    if (basename(file) === "goal-execution-sdk-realm.ts" && basename(parent) === "src") {
      root = dirname(parent); output = join(root, "dist");
    } else if (basename(file) === "goal-execution-sdk-realm.js" && basename(parent) === "dist") {
      root = dirname(parent); output = parent;
    } else if (basename(file) === "goal-execution-sdk-realm.js" && basename(parent) === "unit" &&
        basename(dirname(parent)) === ".tmp") {
      root = dirname(dirname(parent)); output = parent;
    } else fail();
    if (resolve(file) !== file || realpathSync(root) !== root || realpathSync(file) !== file) fail();
    const directories = [...new Set([root, join(root, "src"), ...(basename(output) === "unit" ? [dirname(output)] : []), output])]
      .map(path => ({ path, info: stat(path, true) }));
    const checkDirectories = () => {
      for (const entry of directories) {
        const now = stat(entry.path, true);
        // Normal file creation changes directory mtime/size, not its identity or ownership.
        if (now.dev !== entry.info.dev || now.ino !== entry.info.ino || now.uid !== entry.info.uid || now.mode !== entry.info.mode ||
            realpathSync(entry.path) !== entry.path) fail();
      }
    };
    const manifestPath = join(output, MANIFEST), manifest = read(manifestPath);
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(manifest.bytes);
    const parsed: unknown = JSON.parse(text);
    if (JSON.stringify(parsed) !== text) fail();
    const meta = fields(parsed, ["schema", "compiler", "tsconfigSha256", "files"]);
    if (meta.schema !== "goal-sdk-worker-assets-v1" || typeof meta.compiler !== "string" ||
        !/^typescript@[0-9]+\.[0-9]+\.[0-9]+$/.test(meta.compiler) || !hash(meta.tsconfigSha256) ||
        !Array.isArray(meta.files) || meta.files.length !== NAMES.length) fail();
    const retained = [{ path: manifestPath, ...manifest }, { path: join(root, "tsconfig.json"), ...read(join(root, "tsconfig.json")) }];
    if (retained[1].sha256 !== meta.tsconfigSha256) fail();
    for (let index = 0; index < NAMES.length; index++) {
      const entry = fields(meta.files[index], ["source", "output", "sourceBytes", "outputBytes", "sourceSha256", "outputSha256"]);
      if (entry.source !== `src/${NAMES[index]}.ts` || entry.output !== `${NAMES[index]}.js` ||
          !hash(entry.sourceSha256) || !hash(entry.outputSha256)) fail();
      for (const [path, bytes, sha] of [
        [join(root, String(entry.source)), entry.sourceBytes, entry.sourceSha256],
        [join(output, String(entry.output)), entry.outputBytes, entry.outputSha256],
      ] as const) {
        if (!Number.isSafeInteger(bytes) || Number(bytes) < 1 || Number(bytes) > MAX_BYTES) fail();
        const observed = read(path);
        if (observed.bytes.length !== bytes || observed.sha256 !== sha) fail();
        retained.push({ path, ...observed });
      }
    }
    checkDirectories();
    let failed = false;
    const assertCurrent = () => {
      if (failed) fail();
      try {
        checkDirectories();
        for (const entry of retained) {
          const now = read(entry.path);
          if (!same(entry.info, now.info) || entry.sha256 !== now.sha256) fail();
        }
        checkDirectories();
      } catch { failed = true; fail(); }
    };
    assertCurrent();
    return Object.freeze({ workerURL: pathToFileURL(join(output, "goal-execution-sdk-worker.js")).href,
      digest: manifest.sha256, assertCurrent });
  } catch { fail(); }
}
