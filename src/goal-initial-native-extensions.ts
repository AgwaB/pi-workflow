import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, type Stats } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, normalize, sep } from "node:path";

/** Code observations only. These DTOs/exports NEVER issue Goal/H1/Root/import authority. */
export interface InitialNativeExtension {
  readonly role: "candidate" | "budget"; readonly path: string;
  readonly bytes: number; readonly mode: number; readonly sha256: string;
  readonly dev: number; readonly ino: number; readonly uid: number; readonly nlink: number;
  readonly mtimeMs: number; readonly ctimeMs: number;
}
export interface InitialNativeExtensions { readonly fast: boolean; readonly files: readonly InitialNativeExtension[] }
export interface HeldInitialNativeExtensions {
  readonly snapshot: InitialNativeExtensions; assertCurrent(): void; close(): void;
}
const denied = () => new Error("Goal initial native sealed extensions unavailable or changed");
function pathCurrent(path: string): void {
  if (typeof path !== "string" || !isAbsolute(path) || normalize(path) !== path || path.includes("\0") || path.includes("\\") ||
      Buffer.from(path, "utf8").toString("utf8") !== path ||
      ["auth.json", "credentials.json", ".env", ".npmrc", ".netrc"].includes(basename(path))) throw denied();
  for (let parent = dirname(path); parent !== sep; parent = dirname(parent)) {
    const s = lstatSync(parent); if (!s.isDirectory() || s.isSymbolicLink()) throw denied();
  }
}
function regular(s: Stats): void {
  if (!s.isFile() || s.isSymbolicLink() || s.uid !== process.getuid?.() || s.nlink !== 1 ||
      !Number.isSafeInteger(s.size) || s.size < 1 || s.size > 1048576 || ![0o400, 0o444, 0o600, 0o644].includes(s.mode & 0o7777)) throw denied();
}
function identity(s: Stats) {
  return { dev: s.dev, ino: s.ino, uid: s.uid, nlink: s.nlink, bytes: s.size, mode: s.mode & 0o7777, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs };
}
function same(s: Stats, expected: ReturnType<typeof identity>): void {
  regular(s); for (const [key, value] of Object.entries(identity(s))) if (value !== expected[key as keyof typeof expected]) throw denied();
}
function digest(fd: number, bytes: number): string {
  const body = Buffer.alloc(bytes); let offset = 0;
  while (offset < bytes) { const count = readSync(fd, body, offset, bytes - offset, offset); if (!count) throw denied(); offset += count; }
  if (readSync(fd, Buffer.alloc(1), 0, 1, offset) !== 0) throw denied();
  return createHash("sha256").update(body).digest("hex");
}
function membership(snapshot: InitialNativeExtensions): void {
  if (!snapshot || typeof snapshot.fast !== "boolean" || !Array.isArray(snapshot.files) || snapshot.files.length < 1 || snapshot.files.length > 2 ||
      snapshot.files.at(-1)?.role !== "budget" || snapshot.files.slice(0, -1).some(file => file.role !== "candidate") ||
      new Set(snapshot.files.map(file => file.path)).size !== snapshot.files.length) throw denied();
}
/** Only the original privateRuntime producer supplies the production entries,
 * after checking reference identity. Held fds live until original channel drain.
 * Observations are not an atomic filesystem/import lock or an SDK loader. */
export function holdInitialNativeExtensions(entries: readonly { path: string; role: InitialNativeExtension["role"]; expectedBytes?: string }[], fast: boolean): HeldInitialNativeExtensions {
  const held: { fd: number; file: InitialNativeExtension }[] = []; let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    const failures: unknown[] = [];
    for (const { fd } of held) { try { closeSync(fd); } catch (error) { failures.push(error); } }
    if (failures.length) throw new AggregateError(failures, "Goal initial native sealed extension cleanup failed");
  };
  try {
    for (const entry of entries) {
      pathCurrent(entry.path); const before = lstatSync(entry.path); regular(before);
      const fd = openSync(entry.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        same(fstatSync(fd), identity(before));
        const file = Object.freeze({ path: entry.path, role: entry.role, ...identity(before), sha256: digest(fd, before.size) });
        if (entry.expectedBytes !== undefined && (Buffer.byteLength(entry.expectedBytes) !== file.bytes ||
            createHash("sha256").update(entry.expectedBytes).digest("hex") !== file.sha256)) throw denied();
        same(fstatSync(fd), file); same(lstatSync(entry.path), file); pathCurrent(entry.path);
        held.push({ fd, file });
      } catch (error) {
        try { closeSync(fd); }
        catch (cleanup) { throw new AggregateError([error, cleanup], "Goal initial native sealed extension setup cleanup failed"); }
        throw error;
      }
    }
    const snapshot = Object.freeze({ fast, files: Object.freeze(held.map(value => value.file)) }); membership(snapshot);
    const assertCurrent = () => {
      if (closed) throw denied();
      for (const { fd, file } of held) {
        pathCurrent(file.path); same(fstatSync(fd), file); same(lstatSync(file.path), file);
        if (digest(fd, file.bytes) !== file.sha256) throw denied();
        same(fstatSync(fd), file); same(lstatSync(file.path), file); pathCurrent(file.path);
      }
    };
    assertCurrent(); return Object.freeze({ snapshot, assertCurrent, close });
  } catch (error) {
    try { close(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Goal initial native sealed extension setup cleanup failed"); }
    throw error;
  }
}
/** Child reopens exact producer observations; metadata is NOT import permission. */
export function assertInitialNativeExtensionsCurrent(snapshot: InitialNativeExtensions): void {
  membership(snapshot);
  for (const file of snapshot.files) {
    pathCurrent(file.path);
    if (!/^[a-f0-9]{64}$/.test(file.sha256)) throw denied();
    same(lstatSync(file.path), file);
    const fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      same(fstatSync(fd), file); if (digest(fd, file.bytes) !== file.sha256) throw denied();
      same(fstatSync(fd), file); same(lstatSync(file.path), file); pathCurrent(file.path);
    } catch (error) {
      try { closeSync(fd); }
      catch (cleanup) { throw new AggregateError([error, cleanup], "Goal initial native child verification cleanup failed"); }
      throw error;
    }
    closeSync(fd);
  }
}
/** Takes an already strictly parsed argv snapshot. Remove exactly the original
 * same-channel budget pair, never basename/filter guesses. Legacy argv untouched. */
export function projectInitialNativeExtensions(invocation: { args: readonly string[]; extensions: readonly string[] }, snapshot: InitialNativeExtensions) {
  membership(snapshot);
  if (snapshot.fast) throw new Error("Goal initial native Fast is unsupported before SDK/auth effects");
  const paths = snapshot.files.map(file => file.path);
  if (invocation.extensions.length !== paths.length || new Set(invocation.extensions).size !== paths.length ||
      paths.some((path, index) => path !== invocation.extensions[index])) throw denied();
  assertInitialNativeExtensionsCurrent(snapshot);
  const budget = paths.at(-1)!; const args: string[] = []; let removed = 0;
  for (let i = 0; i < invocation.args.length; i++) {
    const arg = invocation.args[i]!;
    if (i < invocation.args.length - 1 && arg === "--extension" && invocation.args[i + 1] === budget) { removed++; i++; }
    else args.push(arg);
  }
  if (removed !== 1) throw denied();
  return Object.freeze({ args: Object.freeze(args), extensions: Object.freeze(paths.slice(0, -1)) });
}
