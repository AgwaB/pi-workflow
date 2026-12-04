/**
 * Bounded PUBLIC package.json discovery, not SDK execution or qualification.
 * The original caller must separately establish its recorded installationRoot
 * and sdkRoot, capture the public source catalog, and verify original loader
 * proof. These paths/versions/records grant no source, SDK, Root or effect
 * permission. Do not supply credential or other private roots.
 *
 * Only direct node_modules ancestor lookups WITHIN installationRoot are used;
 * global fallback, Node resolution, exports, aliases and version-range checking
 * are not implemented. This is candidate metadata, not module/graph closure.
 * Canonical/stability checks are bounded filesystem observations, not an atomic
 * transaction, hostile-same-UID defense, openat sandbox or OS/network boundary.
 */
import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { TextDecoder, types } from "node:util";
import { readGoalSdkAssetBytes } from "./goal-execution-sdk-assets.js";

export interface GoalSdkPublicPackageRootsInput {
  readonly installationRoot: string;
  readonly sdkRoot: string;
}
export interface GoalSdkAbsentOptionalOrPeerMetadata {
  /** Disambiguates identical package names at different physical roots. */
  readonly packageRoot: string;
  readonly package: string;
  readonly group: "optionalDependencies" | "peerDependencies";
  readonly name: string;
}
export interface GoalSdkUnreferencedOptionalPeerMetadata {
  readonly packageRoot: string;
  readonly package: string;
  readonly name: string;
}
export interface GoalSdkPublicPackageRoots {
  readonly packageRoots: readonly string[];
  readonly absentOptionalOrPeerMetadata: readonly GoalSdkAbsentOptionalOrPeerMetadata[];
  /** Metadata-only optional hints are retained, NOT invented as dependencies. */
  readonly unreferencedOptionalPeerMetadata: readonly GoalSdkUnreferencedOptionalPeerMetadata[];
}

const MAX_PACKAGES = 256;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_NAMES = 4096,
  MAX_TOTAL_NAMES = 16_384;
const MAX_LOOKUPS = 100_000,
  MAX_PATH_LENGTH = 8192;
const MAX_JSON_NODES = 20_000,
  MAX_JSON_DEPTH = 32,
  MAX_JSON_STRING = 65_536;
class MetadataError extends Error {}
function fail(code: string): never {
  throw new MetadataError(`GOAL_SDK_PACKAGES_${code}`);
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function record(value: unknown): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    Array.isArray(value)
  )
    fail("DATA_OBJECT");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    fail("DATA_PROTOTYPE");
  return value as Record<string, unknown>;
}
function inputFields(input: unknown): GoalSdkPublicPackageRootsInput {
  const data = record(input),
    keys = Reflect.ownKeys(data);
  if (
    keys.length !== 2 ||
    !keys.includes("installationRoot") ||
    !keys.includes("sdkRoot")
  )
    fail("INPUT_FIELDS");
  const result: Record<string, string> = Object.create(null);
  for (const key of ["installationRoot", "sdkRoot"]) {
    const descriptor = Object.getOwnPropertyDescriptor(data, key);
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
      fail("INPUT_DESCRIPTOR");
    const value: unknown = descriptor.value;
    if (
      typeof value !== "string" ||
      !value.length ||
      value.length > MAX_PATH_LENGTH ||
      value.includes("\0") ||
      !isAbsolute(value) ||
      resolve(value) !== value
    )
      fail("INPUT_PATH");
    result[key] = value;
  }
  return { installationRoot: result.installationRoot, sdkRoot: result.sdkRoot };
}
function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
  );
}
function missing(error: unknown): boolean {
  if (!error || typeof error !== "object" || types.isProxy(error)) return false;
  const descriptor = Object.getOwnPropertyDescriptor(error, "code");
  return !!descriptor && "value" in descriptor && descriptor.value === "ENOENT";
}
function directory(path: string, allowMissing = false): boolean {
  let info;
  try {
    info = lstatSync(path);
  } catch (error) {
    if (allowMissing && missing(error)) return false;
    throw error;
  }
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    realpathSync(path) !== path
  )
    fail("NONCANONICAL_DIRECTORY");
  return true;
}
function npmName(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 214 ||
    !/^(?:@[a-z0-9-][a-z0-9._-]*\/)?[a-z0-9-][a-z0-9._-]*$/.test(value) ||
    value === "node_modules" ||
    value === "favicon.ico"
  )
    fail("INVALID_NPM_NAME");
  return value;
}
function version(value: unknown): void {
  if (typeof value !== "string" || !value.length || value.length > 256)
    fail("MANIFEST_VERSION");
  const [main, build, ...extra] = value.split("+");
  if (
    extra.length ||
    (build !== undefined &&
      !build.split(".").every((part) => /^[0-9A-Za-z-]+$/.test(part)))
  )
    fail("MANIFEST_VERSION");
  const dash = main.indexOf("-"),
    core = dash < 0 ? main : main.slice(0, dash);
  const parts = core.split(".");
  if (
    parts.length !== 3 ||
    !parts.every(
      (part) =>
        /^(?:0|[1-9][0-9]*)$/.test(part) && Number.isSafeInteger(Number(part)),
    )
  )
    fail("MANIFEST_VERSION");
  if (
    dash >= 0 &&
    !main
      .slice(dash + 1)
      .split(".")
      .every(
        (part) =>
          /^[0-9A-Za-z-]+$/.test(part) &&
          (!/^[0-9]+$/.test(part) || /^(?:0|[1-9][0-9]*)$/.test(part)),
      )
  )
    fail("MANIFEST_VERSION");
}

/** goalWorkflowInput has a smaller 256 KiB text ceiling. This local scanner
 * admits up to 1 MiB, with finite data, duplicate/escaped-key, depth, node and
 * string bounds BEFORE the full parse. Native JSON.parse validates the grammar.
 * No caller objects, callbacks, revivers, accessors or coercion are involved. */
function manifestJson(bytes: Uint8Array): Record<string, unknown> {
  const source = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  let at = 0,
    nodes = 0;
  const whitespace = () => {
    while (/[\t\n\r ]/.test(source[at] ?? "x")) at++;
  };
  const count = (depth: number) => {
    if (++nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH)
      fail("JSON_COMPLEXITY_LIMIT");
  };
  const string = (): string => {
    const start = at++;
    while (at < source.length) {
      const char = source[at++];
      if (at - start > MAX_JSON_STRING * 6 + 2) fail("JSON_STRING_LIMIT");
      if (char === "\\") at++;
      else if (char === '"') {
        const text: unknown = JSON.parse(source.slice(start, at));
        if (
          typeof text !== "string" ||
          text.length > MAX_JSON_STRING ||
          /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
            text,
          )
        )
          fail("JSON_STRING_LIMIT");
        return text;
      }
    }
    return fail("MALFORMED_JSON");
  };
  const visit = (depth: number): void => {
    count(depth);
    whitespace();
    const char = source[at];
    if (char === '"') {
      string();
      return;
    }
    if (char === "{" || char === "[") {
      at++;
      const end = char === "{" ? "}" : "]",
        keys = new Set<string>();
      whitespace();
      if (source[at] === end) {
        at++;
        return;
      }
      while (at < source.length) {
        whitespace();
        if (char === "{") {
          count(depth + 1);
          if (source[at] !== '"') fail("MALFORMED_JSON");
          const key = string();
          if (keys.has(key)) fail("DUPLICATE_JSON_KEY");
          keys.add(key);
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
    const value: unknown = JSON.parse(source.slice(start, at));
    if (
      value !== null &&
      typeof value !== "boolean" &&
      !(typeof value === "number" && Number.isFinite(value))
    )
      fail("NONFINITE_JSON");
  };
  visit(0);
  whitespace();
  if (at !== source.length) fail("MALFORMED_JSON");
  return record(JSON.parse(source));
}
function readManifest(root: string, remaining: number): Buffer {
  if (remaining < 1) fail("TOTAL_METADATA_LIMIT");
  const path = join(root, "package.json"),
    info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || realpathSync(path) !== path)
    fail("NONCANONICAL_MANIFEST");
  if (info.size < 1 || info.size > MAX_MANIFEST_BYTES)
    fail("MANIFEST_BYTES_LIMIT");
  if (info.size > remaining) fail("TOTAL_METADATA_LIMIT");
  // The existing helper bounds allocation, uses O_NOFOLLOW, checks fd/link
  // identity/stability, and requires single-link, owned files without group/other write access.
  const bytes =
    readGoalSdkAssetBytes(path, Math.min(MAX_MANIFEST_BYTES, remaining));
  directory(root);
  if (realpathSync(path) !== path) fail("NONCANONICAL_MANIFEST");
  return bytes;
}

type AbsentGroup = GoalSdkAbsentOptionalOrPeerMetadata["group"];
interface Declaration {
  readonly name: string;
  readonly required: "dependency" | "peer" | null;
  readonly absentGroups: readonly AbsentGroup[];
}
function packageMetadata(
  data: Record<string, unknown>,
  account: (count: number) => void,
): {
  name: string;
  declarations: Declaration[];
  unreferencedOptionalPeers: string[];
} {
  const name = npmName(Object.hasOwn(data, "name") ? data.name : undefined);
  version(Object.hasOwn(data, "version") ? data.version : undefined);
  let names = 0;
  const count = (amount: number) => {
    names += amount;
    if (names > MAX_MANIFEST_NAMES) fail("MANIFEST_NAMES_LIMIT");
    account(amount);
  };
  const group = (key: string) => {
    const entries = record(Object.hasOwn(data, key) ? data[key] : {});
    const keys = Object.keys(entries);
    count(keys.length);
    for (const key of keys) {
      npmName(key);
      const spec = entries[key];
      // Ranges/URLs are inert strings, NEVER filesystem or module specifiers.
      if (
        typeof spec !== "string" ||
        !spec.trim() ||
        spec.length > 8192 ||
        spec.includes("\0")
      )
        fail("DEPENDENCY_SPEC");
    }
    return entries;
  };
  const dependencies = group("dependencies"),
    optional = group("optionalDependencies"),
    peers = group("peerDependencies");
  const meta = record(
    Object.hasOwn(data, "peerDependenciesMeta")
      ? data.peerDependenciesMeta
      : {},
  );
  const metaNames = Object.keys(meta),
    optionalPeers = new Set<string>(), unreferencedOptionalPeers: string[] = [];
  count(metaNames.length);
  for (const key of metaNames) {
    npmName(key);
    const entry = record(meta[key]),
      keys = Object.keys(entry);
    if (
      keys.some((key) => key !== "optional") ||
      (Object.hasOwn(entry, "optional") && typeof entry.optional !== "boolean")
    )
      fail("PEER_METADATA");
    if (Object.hasOwn(peers, key)) {
      if (Object.hasOwn(entry, "optional") && entry.optional === true) optionalPeers.add(key);
    } else {
      // Real public manifests (e.g. debug) retain optional metadata without a
      // peer declaration. Preserve the hint, but do NOT infer a range, resolve
      // it, broaden roots or assert absence. Loader proof is still separate.
      if (entry.optional !== true) fail("PEER_METADATA");
      unreferencedOptionalPeers.push(key);
    }
  }
  const all = [
    ...new Set([
      ...Object.keys(dependencies),
      ...Object.keys(optional),
      ...Object.keys(peers),
    ]),
  ].sort(compare);
  const declarations = all.map((key): Declaration => {
    const optionalDependency = Object.hasOwn(optional, key),
      peer = Object.hasOwn(peers, key);
    // npm optionalDependencies overrides dependencies, even if both declare the
    // same name. An independently mandatory peer is still required.
    const required =
      Object.hasOwn(dependencies, key) && !optionalDependency
        ? "dependency"
        : peer && !optionalPeers.has(key)
          ? "peer"
          : null;
    const absentGroups: AbsentGroup[] = [];
    if (optionalDependency) absentGroups.push("optionalDependencies");
    if (peer && optionalPeers.has(key)) absentGroups.push("peerDependencies");
    return { name: key, required, absentGroups };
  });
  return { name, declarations, unreferencedOptionalPeers };
}

/** Reads PUBLIC manifests only. No persistent cache/writes, SDK imports, scripts,
 * callbacks from input, loader hooks, credentials, network or effect authority.
 * Missing optional declarations are retained; malformed present ones refuse.
 * installationRoot is the caller-recorded coding-agent installation, not a
 * global search base inferred from .sdkRoot or from transported Actor JSON. */
export function collectGoalSdkPublicPackageRoots(
  input: GoalSdkPublicPackageRootsInput,
): GoalSdkPublicPackageRoots {
  try {
    const { installationRoot, sdkRoot } = inputFields(input);
    if (!inside(installationRoot, sdkRoot)) fail("OUTSIDE_INSTALLATION");
    directory(installationRoot);
    directory(sdkRoot);
    const pending = [sdkRoot],
      scheduled = new Map<string, string | undefined>([[sdkRoot, undefined]]);
    const absent: GoalSdkAbsentOptionalOrPeerMetadata[] = [];
    const unreferenced: GoalSdkUnreferencedOptionalPeerMetadata[] = [];
    let totalBytes = 0,
      totalNames = 0,
      lookups = 0;
    const lookup = (root: string, name: string): string | null => {
      let at = root;
      while (inside(installationRoot, at)) {
        if (++lookups > MAX_LOOKUPS) fail("LOOKUP_LIMIT");
        directory(at);
        const modules = join(at, "node_modules");
        if (directory(modules, true)) {
          const slash = name.indexOf("/"),
            scope = slash < 0 ? null : join(modules, name.slice(0, slash));
          if (scope === null || directory(scope, true)) {
            const target = join(modules, name);
            if (!inside(installationRoot, target)) fail("OUTSIDE_INSTALLATION");
            if (directory(target, true)) return target;
          }
        }
        if (at === installationRoot) break;
        at = dirname(at);
      }
      return null;
    };
    for (let index = 0; index < pending.length; index++) {
      const root = pending[index];
      directory(root);
      const bytes = readManifest(root, MAX_TOTAL_BYTES - totalBytes);
      totalBytes += bytes.length;
      const metadata = packageMetadata(manifestJson(bytes), (count) => {
        totalNames += count;
        if (totalNames > MAX_TOTAL_NAMES) fail("TOTAL_NAMES_LIMIT");
      });
      const expected = scheduled.get(root);
      if (expected !== undefined && metadata.name !== expected)
        fail("PACKAGE_NAME_MISMATCH");
      scheduled.set(root, metadata.name);
      for (const name of metadata.unreferencedOptionalPeers)
        unreferenced.push(Object.freeze({ packageRoot: root, package: metadata.name, name }));
      for (const declaration of metadata.declarations) {
        const target = lookup(root, declaration.name);
        if (target === null) {
          if (declaration.required)
            fail(
              declaration.required === "peer"
                ? "REQUIRED_PEER_UNAVAILABLE"
                : "REQUIRED_DEPENDENCY_UNAVAILABLE",
            );
          for (const group of declaration.absentGroups)
            absent.push(
              Object.freeze({
                packageRoot: root,
                package: metadata.name,
                group,
                name: declaration.name,
              }),
            );
        } else if (scheduled.has(target)) {
          if (scheduled.get(target) !== declaration.name)
            fail("PACKAGE_NAME_MISMATCH");
        } else {
          if (scheduled.size >= MAX_PACKAGES) fail("PACKAGE_LIMIT");
          scheduled.set(target, declaration.name);
          pending.push(target);
        }
      }
    }
    absent.sort(
      (a, b) =>
        compare(a.packageRoot, b.packageRoot) ||
        compare(a.group, b.group) ||
        compare(a.name, b.name),
    );
    unreferenced.sort((a, b) => compare(a.packageRoot, b.packageRoot) || compare(a.name, b.name));
    return Object.freeze({
      packageRoots: Object.freeze([...scheduled.keys()].sort(compare)),
      absentOptionalOrPeerMetadata: Object.freeze(absent),
      unreferencedOptionalPeerMetadata: Object.freeze(unreferenced),
    });
  } catch (error) {
    // Never expose raw filesystem paths, parsed payloads or nested error causes.
    if (error instanceof MetadataError) throw error;
    return fail("METADATA_UNAVAILABLE");
  }
}
