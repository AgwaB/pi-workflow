// Uses Pi's real extension loader/runner/registry; no agent prompt or tool dispatch is installed.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeGoalProviderExtensionPin, assertGoalProviderExtensionPin, installGoalProviderRegistrationAttribution }
  from '../../.tmp/unit/goal-provider-extension.js';
import { ANTHROPIC_CODE_TOOLS_PROBE as P } from '../../.tmp/unit/goal-execution-code-tools-anthropic.js';

export async function loadProbeRegistry(scratch, agentDir) {
  const pin = computeGoalProviderExtensionPin(P.api, agentDir);
  const anchor = fileURLToPath(new URL('./code-tools-qualification-anchor.mjs', import.meta.url));
  const { DefaultResourceLoader, ExtensionRunner, ModelRegistry, ModelRuntime, SessionManager, SettingsManager } =
    await import('@earendil-works/pi-coding-agent');
  const { InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
  if (!installGoalProviderRegistrationAttribution(ExtensionRunner, anchor, DefaultResourceLoader))
    throw new Error('QUALIFICATION_SDK_HOOK');
  const settingsManager = SettingsManager.inMemory();
  const loader = new DefaultResourceLoader({ cwd: scratch, agentDir: scratch, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalExtensionPaths: [anchor, pin.entry] });
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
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
    const raw = registry.find(P.provider, P.model);
    if (refused || !raw) throw new Error('QUALIFICATION_REGISTRY');
    return { registry, raw, assertHostCurrent() {
      if (refused || registry.find(P.provider, P.model) !== raw) throw new Error('QUALIFICATION_REGISTRY_DRIFT');
    }, close() { unsubscribe(); runner.invalidate(); } };
  } catch (error) { unsubscribe(); runner.invalidate(); throw error; }
}

export const probePackageDir = agentDir => join(agentDir, 'npm', 'node_modules', '@cortexkit', 'pi-anthropic-auth');
