import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';

// Static wiring and NEGATIVE private-handle checks only. No original context,
// UI, SDK registry, approval, credential source or Goal is manufactured here.
const root = new URL('../../', import.meta.url);
const runtimeText = await readFile(new URL('src/goal-workflow-runtime.ts', root), 'utf8');
const extensionText = await readFile(new URL('src/extension.ts', root), 'utf8');
const runtime = await import(new URL('.tmp/unit/goal-workflow-runtime.js', root));
const sdkHost = await import(new URL('.tmp/unit/goal-execution-sdk-host.js', root));

test('original SDK host source retains the initial trusted policy host at both preparation sites', () => {
  assert.equal([...runtimeText.matchAll(/preparedPolicies\.set\(prepared,\s*\{\s*host:\s*initialHost,/g)].length, 2);
  assert.match(runtimeText, /const initialHost = input\.host;\s*assertWorkflowGoalEngineRuntime\(initialHost\.runtime\);/);
  assert.match(runtimeText, /if \(input\.host !== initialHost\) throw new Error\("Goal original policy host changed during capture"\);/);
  assert.match(runtimeText, /return originalGoalHostLifetime\(handle\)\.preparation\.host;/);
});

test('original SDK host source rejects copied and fabricated lifetimes without executing properties', () => {
  let effects = 0;
  const handle = Object.defineProperty({}, 'host', { get() { effects++; throw new Error('must not execute'); } });
  const proxy = new Proxy({}, { get() { effects++; throw new Error('must not execute'); } });
  for (const value of [null, {}, { ...handle }, handle, proxy])
    assert.throws(() => runtime.workflowGoalHostPolicySource(value), /original host lifetime required/);
  assert.equal(effects, 0);
});

test('original SDK host wiring uses the actual TUI constructor context and public host SDK copy', () => {
  const start = extensionText.indexOf('function workflowGoalPolicyHost(');
  const end = extensionText.indexOf('\ninterface GoalConsentOptions', start);
  assert.ok(start >= 0 && end > start);
  const body = extensionText.slice(start, end);
  assert.match(body, /if \(!goalProduct \|\| !ctx\.hasUI \|\| ctx\.mode !== "tui"\) return undefined;/);
  assert.match(body, /bindWorkflowGoalSdkHost\(host, ctx\.modelRegistry,/);
  assert.match(body, /join\(getPackageDir\(\), "node_modules", "@earendil-works", "pi-ai"\), VERSION\);/);
  assert.match(body, /return host;/);
  assert.doesNotMatch(body, /getApiKey|getProviderAuth|refresh\(/);
});

test('metadata binding never inspects or evaluates unrelated lazy host getters', () => {
  // Inert carrier + invalid proxy registry: this can only return UNAVAILABLE.
  // No original context, runtime, UI, lifetime or paid grant is fabricated.
  let inspections = 0, getterEffects = 0;
  const carrier = Object.defineProperty({}, 'availableModels', { get() { getterEffects++; throw new Error('never evaluate'); } });
  const registry = new Proxy({}, { get() { throw new Error('never evaluate'); } });
  const original = Object.getOwnPropertyDescriptors;
  Object.getOwnPropertyDescriptors = function (value) {
    if (value === carrier) inspections++;
    return original(value);
  };
  try {
    assert.equal(sdkHost.bindWorkflowGoalSdkHost(carrier, registry, '/public-sdk', '1.5.2').available, false);
    assert.equal(inspections, 0, 'the exact host reference is custody, not model metadata to enumerate');
    assert.equal(getterEffects, 0);
  } finally { Object.getOwnPropertyDescriptors = original; }
});

// Descriptor-only PUBLIC ABI carriers, not genuine registries/lifetimes. A CT
// path string and callable pair cannot certify the installed SDK realm. These
// counters must stay zero: no catalog snapshot, async refresh, auth or SDK eval.
function metadataRegistry({ pair = 'complete', asyncCatalog = false } = {}) {
  const calls = { catalog: 0, capture: 0, view: 0, auth: 0, start: 0, operationView: 0, refresh: 0 };
  const registry = {
    getAvailable: asyncCatalog ? async function () { calls.catalog++; return []; } : function () { calls.catalog++; return []; },
    captureRequestAuthProvenance() { calls.capture++; throw Error('NONSECRET_UNREACHABLE'); },
    getRequestAuthProvenanceView() { calls.view++; throw Error('NONSECRET_UNREACHABLE'); },
    getApiKeyAndHeadersWithProvenance() { calls.auth++; throw Error('NONSECRET_UNREACHABLE'); },
  };
  if (pair !== 'none' && pair !== 'view-only') registry.startRequestAuthOperation = function () { calls.start++; throw Error('NONSECRET_UNREACHABLE'); };
  if (pair !== 'none' && pair !== 'start-only') registry.getRequestAuthOperationView = function () { calls.operationView++; throw Error('NONSECRET_UNREACHABLE'); };
  Object.defineProperty(registry, 'refresh', { get() { calls.refresh++; throw Error('must not inspect ModelRuntime refresh'); } });
  return { registry, calls };
}
const { INITIAL_SDK_PACKAGE } = await import(new URL('.tmp/unit/goal-initial-sdk-source.js', root));
const fixedSdkRoot = join(INITIAL_SDK_PACKAGE, 'node_modules', '@earendil-works', 'pi-ai');
const noCalls = calls => assert.deepEqual(calls, { catalog: 0, capture: 0, view: 0, auth: 0, start: 0, operationView: 0, refresh: 0 });

test('successful original four-argument binding cannot be replaced by a registry, root or version rebind', () => {
  assert.equal(sdkHost.bindWorkflowGoalSdkHost.length, 4, 'constructor ABI remains exactly four arguments');
  const host = {}, { registry, calls } = metadataRegistry();
  const status = sdkHost.bindWorkflowGoalSdkHost(host, registry, '/public-original-sdk', '1.5.2');
  assert.deepEqual(status, { available: true });
  assert.ok(Object.isFrozen(status));
  for (const args of [
    [host, metadataRegistry().registry, '/public-original-sdk', '1.5.2'],
    [host, registry, fixedSdkRoot, '1.5.2'],
    [host, registry, '/public-original-sdk', '1.5.1'],
  ]) assert.deepEqual(sdkHost.bindWorkflowGoalSdkHost(...args), { available: false, reason: 'GOAL_SDK_HOST_REBIND_FORBIDDEN' });
  assert.strictEqual(sdkHost.bindWorkflowGoalSdkHost(host, registry, '/public-original-sdk', '1.5.2'), status);
  assert.equal(sdkHost.workflowGoalInitialSdkPortAvailable(host), false);
  noCalls(calls);
});

for (const pair of ['none', 'start-only', 'view-only']) initialSdkTest(`legacy ordinary metadata binding survives ${pair} optional operation pair`, () => {
  const host = {}, { registry, calls } = metadataRegistry({ pair });
  const status = sdkHost.bindWorkflowGoalSdkHost(host, registry, fixedSdkRoot, '1.5.2');
  assert.deepEqual(status, { available: true }, 'optional initial pair must not break ordinary four-method binding');
  assert.equal(sdkHost.workflowGoalInitialSdkPortAvailable(host), false);
  assert.strictEqual(sdkHost.bindWorkflowGoalSdkHost(host, registry, fixedSdkRoot, '1.5.2'), status);
  noCalls(calls);
});

for (const asyncCatalog of [false, true]) initialSdkTest(`CT root plus complete public pair is not installed-host qualification (async catalog=${asyncCatalog})`, () => {
  const host = {}, { registry, calls } = metadataRegistry({ asyncCatalog });
  const status = sdkHost.bindWorkflowGoalSdkHost(host, registry, fixedSdkRoot, '1.5.2');
  assert.deepEqual(status, { available: true }, 'ordinary status is public metadata compatibility, not initial admission');
  for (let i = 0; i < 2; i++) assert.equal(sdkHost.workflowGoalInitialSdkPortAvailable(host), false,
    'source pin/path and method presence cannot prove original installed registry realm');
  assert.strictEqual(sdkHost.bindWorkflowGoalSdkHost(host, registry, fixedSdkRoot, '1.5.2'), status);
  noCalls(calls);
});

for (const sdkRoot of ['/other-installed-sdk', fixedSdkRoot]) test(`unqualified host rejects copied initial request before callbacks (${sdkRoot === fixedSdkRoot ? 'CT' : 'foreign'})`, () => {
  const host = {}, { registry, calls } = metadataRegistry();
  sdkHost.bindWorkflowGoalSdkHost(host, registry, sdkRoot, '1.5.2');
  let registrations = 0;
  assert.throws(() => sdkHost.startWorkflowGoalInitialSdkAuth({ request: Object.freeze({ host, phase: 'initial' }), reservation: {},
    signal: new AbortController().signal, timeoutMs: 50, register() { registrations++; } }), /original initial SDK request custody unavailable/);
  assert.equal(registrations, 0);
  noCalls(calls);
});

// Source observations are not installation/registry/Core-frame qualification.
// Only the existing original constructor binding may reach this dormant seam.
const sourceObserver = await import(new URL('.tmp/unit/goal-initial-sdk-source.js', root));
const supplier = await import(new URL('.tmp/unit/goal-initial-sdk-native-supplier.js', root));
const hostText = await readFile(new URL('src/goal-execution-sdk-host.ts', root), 'utf8');

test('host adoption source observer exists without adding a registry or authority issuer', () => {
  assert.equal(typeof sourceObserver.assertInitialSdkHostSourceCurrent, 'function');
  assert.equal(sourceObserver.assertInitialSdkHostSourceCurrent.length, 2);
});

initialSdkTest('chosen host SDK source checks current CT19192 and helper4 without importing the SDK', () => {
  assert.equal(sourceObserver.assertInitialSdkHostSourceCurrent(fixedSdkRoot, '1.5.2'), undefined);
  assert.equal(supplier.assertInitialNativeHelperSourceCurrent(), undefined);
});

for (const [sdkRoot, version] of [
  ['/foreign-realm/node_modules/@earendil-works/pi-ai', '1.5.2'],
  [join(INITIAL_SDK_PACKAGE, '..', 'old-package/node_modules/@earendil-works/pi-ai'), '1.5.2'],
  [fixedSdkRoot + '/', '1.5.2'],
  [fixedSdkRoot, '1.5.1'],
]) test(`host adoption rejects foreign/old/nonexact source (${sdkRoot}, ${version})`, () => {
  assert.throws(() => sourceObserver.assertInitialSdkHostSourceCurrent(sdkRoot, version), /Goal initial SDK source unavailable or changed/);
});

test('both initial entrypoints fence the original binding with exact SDK and helper source before remaining closed', () => {
  const start = hostText.indexOf('function assertInitialSdkInstalledRealmQualified(');
  const end = hostText.indexOf('/** INITIAL original request only.', start);
  const fence = hostText.slice(start, end);
  assert.match(fence, /binding: HostBinding/);
  assert.match(fence, /assertInitialSdkHostSourceCurrent\(binding\.sdkRoot, binding\.version\)/);
  assert.match(fence, /assertInitialNativeHelperSourceCurrent\(\)/);
  assert.match(fence, /INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED/);
  assert.equal([...hostText.matchAll(/assertInitialSdkInstalledRealmQualified\(binding\)/g)].length, 2);
  assert.ok(fence.indexOf('assertInitialSdkHostSourceCurrent(') < fence.indexOf('INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED'));
  assert.ok(fence.indexOf('assertInitialNativeHelperSourceCurrent()') < fence.indexOf('INITIAL_INSTALLED_SDK_REALM_UNQUALIFIED'));
  assert.doesNotMatch(fence, /import\(|getAvailable|\.invoke\(|refresh\(|getApiKey/);
});

test('host and supplier share one deeply immutable helper pin table and observer', () => {
  assert.strictEqual(supplier.assertInitialNativeHelperSourceCurrent, sourceObserver.assertInitialNativeHelperSourceCurrent);
  const pins = sourceObserver.INITIAL_SDK_NATIVE_HELPERS;
  assert.deepEqual(Object.keys(pins).sort(), ['arguments', 'bridge', 'composition', 'factory']);
  assert.ok(Object.isFrozen(pins));
  for (const file of Object.values(pins)) {
    assert.ok(Object.isFrozen(file));
    assert.throws(() => { file.sha256 = '0'.repeat(64); }, TypeError);
  }
  const supplierText = readFile(new URL('src/goal-initial-sdk-native-supplier.ts', root), 'utf8');
  return supplierText.then(text => {
    assert.match(text, /INITIAL_SDK_NATIVE_HELPERS as HELPERS/);
    assert.doesNotMatch(text, /const HELPERS|const HELPER_ROOT/);
    assert.match(text, /ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED: boolean = false/);
  });
});

for (const member of ['getAvailable', 'startRequestAuthOperation', 'getRequestAuthOperationView'])
  initialSdkTest(`post-bind ${member} member drift never invokes a getter or obtains initial availability`, () => {
    const host = {}, { registry, calls } = metadataRegistry();
    assert.deepEqual(sdkHost.bindWorkflowGoalSdkHost(host, registry, fixedSdkRoot, '1.5.2'), { available: true });
    const original = registry[member]; let reads = 0;
    Object.defineProperty(registry, member, { configurable: true, get() { reads++; throw Error('NONSECRET_MUST_NOT_EXECUTE'); } });
    assert.equal(sdkHost.workflowGoalInitialSdkPortAvailable(host), false);
    assert.equal(reads, 0);
    Object.defineProperty(registry, member, { configurable: true, writable: true, value: original });
    assert.equal(sdkHost.workflowGoalInitialSdkPortAvailable(host), false, 'restoring a method cannot qualify a realm');
    noCalls(calls);
  });

test('original SDK host wiring does not replace either execution refusal with a metadata claim', () => {
  assert.match(runtimeText, /Goal execution host integration is not available; no execution consent or run can be issued/);
  assert.match(runtimeText, /Goal execution host integration is not available; no execution admission can be issued/);
});
