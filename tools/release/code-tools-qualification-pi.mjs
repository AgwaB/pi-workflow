// Uses Pi's real extension loader/runner/registry; no agent prompt or tool dispatch is installed.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeGoalProviderExtensionPin, assertGoalProviderExtensionPin, installGoalProviderRegistrationAttribution }
  from '../../.tmp/unit/goal-provider-extension.js';
import { anthropicCodeToolsProbe } from '../../.tmp/unit/goal-execution-code-tools-anthropic.js';

export async function loadProbeRegistry(scratch, agentDir, { credentials, model } = {}) {
  const P = anthropicCodeToolsProbe(model);
  const pin = computeGoalProviderExtensionPin(P.api, agentDir);
  const anchor = fileURLToPath(new URL('./code-tools-qualification-anchor.mjs', import.meta.url));
  const { DefaultResourceLoader, ExtensionRunner, ModelRegistry, ModelRuntime, SessionManager, SettingsManager } =
    await import('@earendil-works/pi-coding-agent');
  if (!installGoalProviderRegistrationAttribution(ExtensionRunner, anchor, DefaultResourceLoader))
    throw new Error('QUALIFICATION_SDK_HOOK');
  const settingsManager = SettingsManager.inMemory();
  const loader = new DefaultResourceLoader({ cwd: scratch, agentDir: scratch, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalExtensionPaths: [anchor, pin.entry] });
  // As a real Pi session (the v1 paid lane): the runtime uses Pi's own default credential storage under the agent dir so the
  // pinned provider's model is available; this process never reads or prints the credential files itself.
  // Tests pass an in-memory store so they never touch credential files.
  const runtime = await ModelRuntime.create({ ...(credentials ? { credentials } : {}), modelsPath: null, allowModelNetwork: false });
  const registry = new ModelRegistry(runtime);
  assertGoalProviderExtensionPin(pin, agentDir);
  await loader.reload();
  assertGoalProviderExtensionPin(pin, agentDir);
  const loaded = loader.getExtensions();
  if (loaded.errors.length || loaded.extensions.length !== 2
    || loaded.runtime.pendingProviderRegistrations.length || loaded.runtime.pendingVirtualModelRegistrations.length
    || loaded.runtime.pendingNativeProviderRegistrations.length !== 1)
    throw new Error('QUALIFICATION_EXTENSION_LOAD');
  const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, scratch, SessionManager.inMemory(scratch), registry);
  let refused = false;
  const unsubscribe = runner.onError(() => { refused = true; });
  try {
    runner.bindCore({}, {}); // only flush the pinned provider's registration; no session/agent lifecycle
    // As the v1 SDK host (goal-execution-sdk-host.ts current()): the model object is the registry's getAvailable() entry, and
    // custody re-reads that list and requires the same object; registry.find() returns a fresh copy on every call.
    const availableEntry = () => {
      const list = registry.getAvailable();
      const hits = Array.isArray(list) ? list.filter((m) => m?.provider === P.provider && m?.id === P.model) : [];
      return hits.length === 1 ? hits[0] : undefined;
    };
    // This SDK build returns a fresh model copy on each list read, so custody compares the model's full data definition
    // (canonical JSON of every non-function field) instead of object identity; the provider registration object itself is
    // re-verified by the wire (assertGoalSdkExtensionProvenanceCurrent / runtime definition) before every stream call.
    const definition = (m) => JSON.stringify(m, (k, v) => (typeof v === 'function' ? undefined
      : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]])) : v));
    const raw = availableEntry();
    if (refused || !raw) throw new Error('QUALIFICATION_REGISTRY');
    const pinned = definition(raw);
    return { registry, raw, assertHostCurrent() {
      const now = availableEntry();
      if (refused || !now || definition(now) !== pinned) throw new Error('QUALIFICATION_REGISTRY_DRIFT');
    }, close() { unsubscribe(); runner.invalidate(); } };
  } catch (error) { unsubscribe(); runner.invalidate(); throw error; }
}

export const probePackageDir = agentDir => join(agentDir, 'npm', 'node_modules', '@cortexkit', 'pi-anthropic-auth');
