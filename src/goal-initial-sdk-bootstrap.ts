import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readInitialSdkFile, assertInitialSdkSourceCurrent, INITIAL_SDK_CONFIG_ENV, INITIAL_SDK_CONFIG_PATH, INITIAL_SDK_NODE, type InitialSdkFile } from "./goal-initial-sdk-source.js";
import type { GoalAuthenticatedLocalClient } from "./goal-authenticated-local-channel.js";
import type { HeldInitialNativeExtensions } from "./goal-initial-native-extensions.js";
import { snapshotWorkflowHeadlessBootstrapV1, type WorkflowHeadlessBootstrapV1 } from "./workflow-headless-bootstrap.js";

/** Fixed compiled sibling, never a caller-selected path. Pi loads the package
 * extension from ./src/extension.ts (jiti), where only .ts exists; the child
 * entry is plain Node, so it must use the package's own dist build. Compiled
 * dist/.tmp/unit modules use their own adjacent output. */
function compiledSibling(name: string): URL {
  const self = fileURLToPath(import.meta.url), parent = dirname(self);
  if (basename(self) === "goal-initial-sdk-bootstrap.ts" && basename(parent) === "src") return pathToFileURL(join(dirname(parent), "dist", name));
  if (basename(self) === "goal-initial-sdk-bootstrap.js") return pathToFileURL(join(parent, name));
  throw new Error("Goal initial SDK bootstrap source unavailable");
}
function sha(bytes: Buffer | string): string { return createHash("sha256").update(bytes).digest("hex"); }
function describeCodeFile(path: string): InitialSdkFile {
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== process.getuid?.() || before.nlink !== 1 || before.size < 1 || before.size > 134217728)
    throw new Error("Goal initial SDK bootstrap source unavailable");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let body: Buffer;
  try {
    const held = fstatSync(fd);
    if (held.dev !== before.dev || held.ino !== before.ino || held.size !== before.size) throw new Error("Goal initial SDK bootstrap source changed");
    body = Buffer.alloc(before.size); let offset = 0;
    while (offset < body.length) { const count = readSync(fd, body, offset, body.length - offset, offset); if (!count) throw new Error("Goal initial SDK bootstrap source changed"); offset += count; }
    if (readSync(fd, Buffer.alloc(1), 0, 1, offset) !== 0) throw new Error("Goal initial SDK bootstrap source changed");
  } finally { closeSync(fd); }
  const file = Object.freeze({ path, bytes: body.length, mode: before.mode & 0o7777, sha256: sha(body) });
  readInitialSdkFile(file); return file;
}
/** File materializer only, never a public authority constructor. The only
 * production caller is original prepared-budget custody. The SSH session
 * capability is the already-owned original transport capability, NOT an API key.
 * No API key/header is accepted or written. This candidate is NOT auto-selected
 * by the backend while SDK entry remains refused. */
export async function prepareInitialSdkBootstrap(input: Readonly<{
  directory: string; channel: GoalAuthenticatedLocalClient; live(): void; extensions?: HeldInitialNativeExtensions;
}>): Promise<Readonly<{ bootstrap: WorkflowHeadlessBootstrapV1; assertCurrent(): void; sdkEntry: "refused" }>> {
  input.live(); input.extensions?.assertCurrent(); assertInitialSdkSourceCurrent(); input.live();
  // Configured owner-local lane only (see goal-initial-sdk-source.ts); unconfigured => refused above.
  if (!INITIAL_SDK_NODE || !INITIAL_SDK_CONFIG_PATH) throw new Error("Goal initial SDK bootstrap source unavailable");
  const node = describeCodeFile(INITIAL_SDK_NODE), source = describeCodeFile(fileURLToPath(compiledSibling("goal-initial-sdk-source.js"))),
    transport = describeCodeFile(fileURLToPath(compiledSibling("goal-authenticated-local-channel.js"))),
    supplier = describeCodeFile(fileURLToPath(compiledSibling("goal-initial-sdk-native-supplier.js"))),
    extensionsSource = describeCodeFile(fileURLToPath(compiledSibling("goal-initial-native-extensions.js")));
  const { assertInitialNativeHelperSourceCurrent } = await import("./goal-initial-sdk-native-supplier.js");
  assertInitialNativeHelperSourceCurrent(); input.live();
  const root = join(input.directory, "initial-sdk-bootstrap");
  await mkdir(root, { mode: 0o700 }); input.live();
  const sourceBytes = readInitialSdkFile(source);
  // Only Node builtins are statically imported. Even ssh2 is imported AFTER
  // source checks; no SDK module is imported, directly or transitively here.
  // The copied source.mjs is outside the package, so the parent's exact config
  // path is pinned into the hashed entry before source.mjs is evaluated.
  const entryBytes = `process.env[${JSON.stringify(INITIAL_SDK_CONFIG_ENV)}] = ${JSON.stringify(INITIAL_SDK_CONFIG_PATH)};\n` +
    `const { readInitialSdkFile, assertInitialSdkSourceCurrent } = await import("./source.mjs");\n` +
    `readInitialSdkFile(${JSON.stringify(node)});\nassertInitialSdkSourceCurrent();\nreadInitialSdkFile(${JSON.stringify(transport)});\nreadInitialSdkFile(${JSON.stringify(supplier)});\nreadInitialSdkFile(${JSON.stringify(extensionsSource)});\n` +
    `const { runInitialSdkNativeSupplier } = await import(${JSON.stringify(compiledSibling("goal-initial-sdk-native-supplier.js").href)});\n` +
    `const controller = new AbortController();\ntry {\n` +
    ` // Host sdkEntry remains refused. SAME-peer release/currentness/ACK precede every SDK import.\n` +
    ` process.exitCode = await runInitialSdkNativeSupplier({ channel: ${JSON.stringify(input.channel)}, signal: controller.signal, args: process.argv.slice(2), cwd: process.cwd(), agentDir: ${JSON.stringify(join(root, "agent"))}, discovery: ${JSON.stringify(join(root, "discovery"))}, extensionsSource: ${JSON.stringify(extensionsSource)}${input.extensions ? `, extensions: ${JSON.stringify(input.extensions.snapshot)}` : ""} });\n` +
    `} finally { controller.abort(); }\n`;
  await writeFile(join(root, "source.mjs"), sourceBytes, { flag: "wx", mode: 0o644 });
  await writeFile(join(root, "entry.mjs"), entryBytes, { flag: "wx", mode: 0o644 }); input.live();
  const bootstrap = snapshotWorkflowHeadlessBootstrapV1({ schema: "pi-subagent-headless-bootstrap-v1", sessionMode: "memory-only", root,
    node, entry: "entry.mjs", files: [
      { path: "entry.mjs", bytes: Buffer.byteLength(entryBytes), sha256: sha(entryBytes), mode: 0o644 },
      { path: "source.mjs", bytes: sourceBytes.length, sha256: sha(sourceBytes), mode: 0o644 },
    ] });
  const assertCurrent = () => {
    input.live(); input.extensions?.assertCurrent(); readInitialSdkFile(node); readInitialSdkFile(source); readInitialSdkFile(transport); readInitialSdkFile(supplier); readInitialSdkFile(extensionsSource);
    for (const file of bootstrap.files) readInitialSdkFile({ ...file, path: join(root, file.path) });
    assertInitialNativeHelperSourceCurrent(); assertInitialSdkSourceCurrent(); input.live();
  };
  assertCurrent(); return Object.freeze({ bootstrap, assertCurrent, sdkEntry: "refused" as const });
}
