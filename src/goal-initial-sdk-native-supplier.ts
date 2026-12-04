import { createHash } from "node:crypto";
import { assertInitialNativeExtensionsCurrent, projectInitialNativeExtensions, type InitialNativeExtensions } from "./goal-initial-native-extensions.js";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openGoalAuthenticatedLocalSession, type GoalAuthenticatedLocalClient } from "./goal-authenticated-local-channel.js";
import { assertInitialSdkSourceCurrent, assertInitialNativeHelperSourceCurrent, INITIAL_SDK_NATIVE_HELPERS as HELPERS, INITIAL_SDK_PACKAGE, readInitialSdkFile, type InitialSdkFile } from "./goal-initial-sdk-source.js";
export { assertInitialNativeHelperSourceCurrent } from "./goal-initial-sdk-source.js";

// A caller-created peer/ACK can NEVER qualify import in this staged supplier.
// This independent latch is not a public option and remains permanently CLOSED.
const ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED: boolean = false;

// The host observer and supplier imports share one exact immutable helper pin
// table. Re-pin there after any reviewed helper merge; never discover/fallback.

/** Node-only dormant supplier. The caller's DATA is never original authority:
 * only the actual SAME session exchange can reach the SDK imports below. The
 * original host STILL returns sdkEntry:refused, permanently, in this stage.
 * Source checks are held-fd observations, NOT an atomic import lock.
 * Public exported mechanics do not mint host binding/lifetime/ACK authority. */
export async function runInitialSdkNativeSupplier(input: Readonly<{
  channel: GoalAuthenticatedLocalClient; signal: AbortSignal; args: readonly string[];
  cwd: string; agentDir: string; discovery: string; extensions?: InitialNativeExtensions; extensionsSource?: InitialSdkFile;
}>) {
  input.signal.throwIfAborted();
  if (input.extensions?.fast) throw new Error("Goal initial native Fast is unsupported before SDK/auth effects");
  assertInitialSdkSourceCurrent({ fullRehash: true }); // JR: paid-frame gate keeps the full re-hash.
  // Candidate existence cannot defer helper qualification until after release.
  // Reject code drift before opening a peer or requesting any host operation.
  assertInitialNativeHelperSourceCurrent(); input.signal.throwIfAborted();
  const session = await openGoalAuthenticatedLocalSession(input.channel, input.signal);
  let runtime: { dispose(): Promise<void> } | undefined;
  let bridge: { retire(): void } | undefined;
  try {
    const payload = { action: "initial-release" };
    const result = await session.exchange(payload, { operationId: "original-initial-release",
      fingerprint: createHash("sha256").update(JSON.stringify(payload)).digest("hex") }, input.signal);
    input.signal.throwIfAborted();
    // exchange includes the real result ACK on this same peer. A wait-only
    // physical observation, SDK view, paid V3 or caller-supplied receipt cannot
    // replace it. Both original execution gates and the host's false gate stay shut.
    if (!ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED || result.status !== "observed" || result.scope !== "root-lease-only" || result.sdkEntry !== "admitted")
      throw new Error("Goal initial SDK entry refused: original import/auth qualification incomplete");
    if (!input.extensionsSource || input.extensionsSource.path !== fileURLToPath(new URL("./goal-initial-native-extensions.js", import.meta.url)))
      throw new Error("Goal initial native helper source custody incomplete");
    readInitialSdkFile(input.extensionsSource);
    assertInitialNativeHelperSourceCurrent();
    assertInitialSdkSourceCurrent({ fullRehash: true }); input.signal.throwIfAborted(); // JR: last gate before SDK import.
    const { snapshotMemoryHeadlessArguments, assertMemorySdkParsedArguments } = await import(pathToFileURL(HELPERS.arguments.path).href);
    const legacyInvocation = snapshotMemoryHeadlessArguments(input.args);
    // The old budget registers a provider: exclude ONLY its exact sealed pair.
    // No public metadata can open the independent original import latch above.
    if (!input.extensions) throw new Error("Goal initial native extension custody incomplete");
    const projected = projectInitialNativeExtensions(legacyInvocation, input.extensions);
    const invocation = snapshotMemoryHeadlessArguments(projected.args);
    const currentExtensions = () => {
      input.signal.throwIfAborted(); readInitialSdkFile(input.extensionsSource!);
      assertInitialNativeExtensionsCurrent(input.extensions!); assertInitialNativeHelperSourceCurrent();
    };
    currentExtensions();
    // No SDK evaluation above this line. SAME fixed SDK owns the native
    // projection, auth callbacks, stream producer and public print lifecycle.
    const sdk = await import(pathToFileURL(join(INITIAL_SDK_PACKAGE, "dist/index.js")).href);
    currentExtensions();
    const ai = await import(pathToFileURL(join(INITIAL_SDK_PACKAGE, "node_modules/@earendil-works/pi-ai/dist/index.js")).href);
    currentExtensions();
    const { createMemoryHeadlessRuntime } = await import(pathToFileURL(HELPERS.factory.path).href);
    currentExtensions();
    const { composeInitialNativeRequestBridge } = await import(pathToFileURL(HELPERS.bridge.path).href);
    currentExtensions();
    assertMemorySdkParsedArguments(legacyInvocation, sdk.parseArgs(legacyInvocation.args));
    assertMemorySdkParsedArguments(invocation, sdk.parseArgs(invocation.args));
    const loaded = await sdk.discoverAndLoadExtensions(invocation.extensions, input.discovery, input.agentDir, sdk.createEventBus());
    currentExtensions();
    const prepared = await createMemoryHeadlessRuntime({ sdk, ai, args: invocation.args, loaded, cwd: input.cwd, agentDir: input.agentDir });
    runtime = prepared.runtime;
    currentExtensions();
    const owned = composeInitialNativeRequestBridge({ agent: prepared.runtime.session.agent,
      declaredModel: invocation.model, createAssistantMessageEventStream: ai.createAssistantMessageEventStream,
      exchange: (payload: Record<string, unknown>, binding: { operationId: string; fingerprint: string }, signal: AbortSignal) =>
        session.exchange(payload, binding, signal) });
    bridge = owned;
    currentExtensions(); prepared.assertCurrentProfile(); owned.assertCurrent();
    const exit = await sdk.runPrintMode(prepared.runtime, { mode: "json", messages: [invocation.prompt] });
    await owned.settle(); currentExtensions(); prepared.assertCurrentProfile();
    return exit;
  } finally {
    bridge?.retire();
    try { await runtime?.dispose(); } finally { await session.close(); }
  }
}
