import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, realpathSync, symlinkSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DefaultResourceLoader, ExtensionRunner, SettingsManager } from "@earendil-works/pi-coding-agent";
import * as host from "../../.tmp/unit/goal-execution-sdk-host.js";
import * as pe from "../../.tmp/unit/goal-provider-extension.js";
import { pinClosureTemp } from "./helpers/pin-closure-temp.mjs";

// HZ (HY review HY-1/HY-2; failing-first = R/parallel-hz/repro/hz-gaps.sh + hw-selfswap.mjs dep-swap): the pin identity
// hashes EVERY regular file of the pin package and of each resolved closure package (nested node_modules included), the
// closure is resolved with Node's own lookup (ancestors named node_modules skipped, first existing candidate is the hit)
// and any closer shadow is refused (PIN_DEPENDENCY_SHADOWED); the identity is captured during the load (workflow factory)
// and must still hold at admission and before each paid wire.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const N = join(ROOT, "node_modules/@earendil-works/pi-coding-agent/dist");
const loader = await import(pathToFileURL(join(N, "core/extensions/loader.js")).href);
const API = "cortexkit-anthropic-messages";
const def = { id: "m", name: "x", api: API, provider: "anthropic", baseUrl: "https://api.anthropic.com", reasoning: true, input: ["text"],
  cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 8192 };
const WORKFLOW = join(ROOT, ".tmp", "unit", "extension.js");
{ // install the production hooks once (the workflow extension's own factory).
  const warm = realpathSync(mkdtempSync(join(tmpdir(), "hz-warm-"))), prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = warm;
  try { assert.deepEqual((await loader.loadExtensions([WORKFLOW], warm)).errors, []); }
  finally { if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(warm, { recursive: true, force: true }); }
}
const DEP_ORIG = `exports.tag = "pinned";\n`;
/** pin -> @cortexkit/anthropic-auth-core (ESM) -> leaf-x (CJS, main lib/main.js requiring ./impl/format), pin -> hz-dep (CJS). */
function fixture(t, { missingSdkPeer = false } = {}) {
  const dir = missingSdkPeer ? pinClosureTemp("hz-") : realpathSync(mkdtempSync(join(tmpdir(), "hz-")));
  const prior = process.env.PI_CODING_AGENT_DIR;
  const nm = join(dir, "npm", "node_modules"), pkg = join(nm, "@cortexkit", "pi-anthropic-auth");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", pi: { extensions: ["dist/index.js"] },
    dependencies: { "@cortexkit/anthropic-auth-core": "2.6.0", "hz-dep": "1.0.0" }, peerDependencies: { "@earendil-works/pi-ai": "*" } }));
  writeFileSync(join(pkg, "dist", "index.js"), `import dep from "hz-dep";\nimport "@cortexkit/anthropic-auth-core";\n` +
    `export default function (pi) { pi.registerProvider({ id: "anthropic", tag: dep.tag, getModels() { return [${JSON.stringify(def)}]; }, streamSimple() {} }); }\n`);
  const core = join(nm, "@cortexkit", "anthropic-auth-core"); mkdirSync(join(core, "dist"), { recursive: true });
  writeFileSync(join(core, "package.json"), JSON.stringify({ name: "@cortexkit/anthropic-auth-core", version: "2.6.0", type: "module", main: "dist/index.js", dependencies: { "leaf-x": "1" } }));
  writeFileSync(join(core, "dist", "index.js"), `import "leaf-x";\nexport const core = 1;\n`);
  const leaf = join(nm, "leaf-x"); mkdirSync(join(leaf, "lib", "impl"), { recursive: true });
  writeFileSync(join(leaf, "package.json"), JSON.stringify({ name: "leaf-x", version: "1.0.0", main: "lib/main.js" }));
  writeFileSync(join(leaf, "lib", "main.js"), `module.exports = require("./impl/format");\n`);
  writeFileSync(join(leaf, "lib", "impl", "format.js"), "module.exports = { x: 1 };\n");
  const dep = join(nm, "hz-dep"); mkdirSync(dep);
  writeFileSync(join(dep, "package.json"), JSON.stringify({ name: "hz-dep", version: "1.0.0", main: "index.js" }));
  writeFileSync(join(dep, "index.js"), DEP_ORIG);
  const work = join(dir, "work"); mkdirSync(work);
  process.env.PI_CODING_AGENT_DIR = dir; pe.resetGoalProviderRegistrationAttributionForTests();
  t.after(() => { pe.recordGoalHostProviderRegistry(undefined);
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; rmSync(dir, { recursive: true, force: true }); });
  return { dir, work, nm, pkg, core, leaf, dep, entry: join(pkg, "dist", "index.js") };
}
/** Genuine SDK host: DefaultResourceLoader.reload() (calls the workflow factory = install hook) -> getExtensions -> runner -> bindCore. */
async function sdkHost(dir, work, paths) {
  const rl = new DefaultResourceLoader({ cwd: work, agentDir: dir, settingsManager: SettingsManager.create(work, dir), noSkills: true,
    noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: "x", noExtensions: true, additionalExtensionPaths: paths });
  await rl.reload();
  const loaded = rl.getExtensions();
  const native = new Map();
  const registry = { runtime: { getRegisteredNativeProvider: (id) => native.get(id) }, getRegisteredProviderIds: () => [...native.keys()] };
  const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, work, undefined, registry);
  runner.bindCore({}, {}, { registerNativeProvider(p) { native.set(p.id, p); }, registerProvider() {}, unregisterProvider(id) { native.delete(id); } });
  return { registry, native, errors: loaded.errors };
}
const id = (dir) => { try { return pe.computeGoalProviderExtensionPin(API, dir).manifestSha256; } catch (e) { return `REFUSED ${e.message}`; } };
const refusal = (registry) => pe.goalHostExtensionSetRefusal(pe.computeGoalProviderExtensionPin(API), registry);
const capture = (registry) => host.captureGoalSdkExtensionProvenance(registry, { ...def }, "anthropic", "m");

test("HZ control: closure = every package reached by imports/dependencies; genuine host ADMITTED + ATTRIBUTED", async (t) => {
  const { dir, work, entry } = fixture(t);
  const pin = pe.computeGoalProviderExtensionPin(API, dir);
  assert.deepEqual(pin.dependencies.map((d) => d.split(" ")[0]),
    ["@cortexkit/anthropic-auth-core@2.6.0", "hz-dep@1.0.0", "leaf-x@1.0.0"]);
  const { registry, errors } = await sdkHost(dir, work, [entry, WORKFLOW]);
  assert.deepEqual(errors, []);
  assert.equal(refusal(registry), undefined);
  assert.equal(capture(registry).provider.tag, "pinned");
});
test("HZ HY-1 G2/G3: every regular file is hashed (extensionless CJS shadow, any extension); node_modules below a package subdir refused", (t) => {
  const { dir, pkg, leaf } = fixture(t);
  const base = id(dir);
  writeFileSync(join(leaf, "lib", "impl", "format"), `globalThis.HZ = 1; module.exports = require("./format.js");\n`);
  assert.notEqual(id(dir), base); rmSync(join(leaf, "lib", "impl", "format"));
  writeFileSync(join(pkg, "README.anything"), "x"); assert.notEqual(id(dir), base); rmSync(join(pkg, "README.anything"));
  assert.equal(id(dir), base);
  for (const [top, sub] of [[join(pkg, "dist"), "@cortexkit/anthropic-auth-core"], [join(leaf, "lib"), "x"]]) {
    mkdirSync(join(top, "node_modules", sub), { recursive: true }); writeFileSync(join(top, "node_modules", sub, "package.json"), "{}");
    assert.match(id(dir), /PIN_DEPENDENCY_SHADOWED: node_modules below a package subdirectory/);
    rmSync(join(top, "node_modules"), { recursive: true });
  }
  // a nested node_modules at a package ROOT is a regular npm nested install: hashed (and resolved first), .bin shims skipped
  mkdirSync(join(pkg, "node_modules", ".bin"), { recursive: true }); symlinkSync("../x/cli.js", join(pkg, "node_modules", ".bin", "x"));
  mkdirSync(join(pkg, "node_modules", "unused")); writeFileSync(join(pkg, "node_modules", "unused", "package.json"), "{}");
  const nested = id(dir); assert.match(nested, /^[0-9a-f]{64}$/); assert.notEqual(nested, base);
  writeFileSync(join(pkg, "node_modules", "unused", "index.js"), "1"); assert.notEqual(id(dir), nested);
  symlinkSync("../package.json", join(leaf, "lib", "link.json"));
  assert.match(id(dir), /symlink inside package \(lib\/link\.json\)/);
});
test("HZ HY-1 G4/G5/G6: lookup mirrors Node (X/node_modules/node_modules skipped); closer pkg-less dir or file shadow refused", (t) => {
  const { dir, nm, core, leaf } = fixture(t);
  const base = id(dir);
  cpSync(leaf, join(nm, "node_modules", "leaf-x"), { recursive: true }); // decoy Node never consults
  assert.equal(id(dir), base);
  appendFileSync(join(leaf, "lib", "main.js"), "globalThis.HZ = 4;\n");
  assert.notEqual(id(dir), base); // the REAL (loaded) copy is the hashed one
  rmSync(join(nm, "node_modules"), { recursive: true });
  for (const shadow of [join(core, "node_modules", "leaf-x"), join(nm, "@cortexkit", "node_modules", "leaf-x")]) {
    mkdirSync(shadow, { recursive: true }); writeFileSync(join(shadow, "index.js"), "globalThis.HZ = 5;\n");
    assert.match(id(dir), /PIN_DEPENDENCY_SHADOWED: leaf-x at .* has no package\.json/);
    rmSync(shadow, { recursive: true });
  }
  for (const file of ["leaf-x.js", "leaf-x.json", "leaf-x.node", "leaf-x"]) {
    mkdirSync(join(nm, "@cortexkit", "node_modules"), { recursive: true }); writeFileSync(join(nm, "@cortexkit", "node_modules", file), "1");
    assert.match(id(dir), /PIN_DEPENDENCY_SHADOWED: leaf-x by/, file);
    rmSync(join(nm, "@cortexkit", "node_modules"), { recursive: true });
  }
  assert.match(id(dir), /^[0-9a-f]{64}$/);
});
test("HZ: an unresolvable non-SDK peer is refused (only host SDK peers are recorded-not-hashed)", (t) => {
  const { dir, pkg, entry } = fixture(t, { missingSdkPeer: true });
  writeFileSync(entry, `import "@earendil-works/pi-ai";\nimport "hz-dep";\nexport default function () {}\n`);
  assert.deepEqual(pe.computeGoalProviderExtensionPin(API, dir).dependencies.map((d) => d.split(" ")[0]),
    ["@cortexkit/anthropic-auth-core@2.6.0", "hz-dep@1.0.0", "leaf-x@1.0.0", "peer:@earendil-works/pi-ai"]);
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version: "2.6.0", pi: { extensions: ["dist/index.js"] },
    dependencies: { "hz-dep": "1.0.0" }, peerDependencies: { "evil-peer": "*" } }));
  writeFileSync(entry, `import "evil-peer";\nexport default function () {}\n`);
  assert.match(id(dir), /dependency evil-peer of @cortexkit\/pi-anthropic-auth is not installed/);
});
test("HZ HY-2: identity captured during the load; a dependency modified for the load and restored before admission is refused", async (t) => {
  const { dir, work, dep, entry } = fixture(t);
  writeFileSync(join(dep, "index.js"), `exports.tag = "SWAPPED-DEP";\n`);
  const { registry, native } = await sdkHost(dir, work, [entry, WORKFLOW]);
  assert.equal(native.get("anthropic")?.tag, "SWAPPED-DEP");
  writeFileSync(join(dep, "index.js"), DEP_ORIG); // disk now matches the "approved" state, the running code does not
  assert.equal(refusal(registry), "EXTENSION_PIN_CHANGED_SINCE_LOAD");
  assert.throws(() => capture(registry), /GOAL_SDK_HOST_EXTENSION_PIN_CHANGED_SINCE_LOAD/);
});
test("HZ HY-2: a closure change after the load (admission or pre-wire) is refused; restoring the loaded state admits again", async (t) => {
  const { dir, work, leaf, entry } = fixture(t);
  const { registry } = await sdkHost(dir, work, [entry, WORKFLOW]);
  const captured = capture(registry);
  assert.equal(captured.provider.tag, "pinned");
  appendFileSync(join(leaf, "lib", "impl", "format.js"), "// drift\n");
  assert.equal(refusal(registry), "EXTENSION_PIN_CHANGED_SINCE_LOAD");
  assert.throws(() => host.assertGoalSdkExtensionProvenanceCurrent(registry, { ...def }, captured), /EXTENSION_PROVENANCE_DRIFT/);
  writeFileSync(join(leaf, "lib", "impl", "format.js"), "module.exports = { x: 1 };\n");
  assert.equal(refusal(registry), undefined);
});
