import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  realpathSync,
  readFileSync,
  symlinkSync,
  linkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
  captureGoalSdkSourceCatalog,
  installGoalSdkSourceGuard,
  snapshotGoalSdkSourceInstall,
} from "../../.tmp/unit/goal-execution-sdk-source.js";

const workerURL = new URL(
  "./helpers/goal-sdk-source-worker.mjs",
  import.meta.url,
);
const fixedSources = {
  "package.json":
    '{"name":"fixed-sdk","version":"1.0.0","type":"module","exports":"./index.mjs"}',
  "index.mjs": `import { basename } from 'node:path';
import 'node:string_decoder';
import literal from './dep.mjs';
import cjs from './legacy.cjs';
import js from './common/bridge.js';
import dep from 'fixed-dep';
import metadata from './metadata.json' with { type: 'json' };
export default [basename('literal.txt'), literal, cjs, js, dep, metadata.fixed];\n`,
  "dep.mjs": 'export default "esm-fixed";\n',
  "alternate.mjs": 'export default "alternate-fixed";\n',
  "legacy.cjs": 'module.exports = require("./child.cjs");\n',
  "child.cjs": 'module.exports = "cjs-fixed";\n',
  "require-json.cjs": 'module.exports = require("./metadata.json");\n',
  "optional.cjs": 'try { require("goal-sdk-no-such-optional-module-4e1c"); } catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; } module.exports = "optional-missing-fixed";\n',
  "common/package.json": '{"type":"commonjs"}',
  "common/bridge.js": 'module.exports = require("./child.js");\n',
  "common/child.js": 'module.exports = "js-fixed";\n',
  "metadata.json": '{"fixed":"json-fixed"}',
  "outside-entry.mjs":
    'import value from "../outside.mjs"; export default value;\n',
  "builtin-entry.mjs":
    'import { basename } from "node:path"; export default basename("builtin-fixed");\n',
  "node_modules/fixed-dep/package.json":
    '{"name":"fixed-dep","version":"1.0.0","type":"module","exports":"./index.mjs"}',
  "node_modules/fixed-dep/index.mjs": 'export default "package-fixed";\n',
  "node_modules/fixed-dep/other.mjs": 'export default "other-fixed";\n',
};
function fixture(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "goal-sdk-source-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "sdk");
  for (const [file, source] of Object.entries(fixedSources)) {
    const path = join(root, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, source);
  }
  writeFileSync(join(temp, "outside.mjs"), 'export default "outside-fixed";\n');
  const packageRoots = [root, join(root, "node_modules/fixed-dep")];
  return {
    root,
    temp,
    packageRoots,
    catalog: captureGoalSdkSourceCatalog({ packageRoots }),
  };
}
async function run(f, options = {}) {
  const { workerExecArgv = [], ...data } = options;
  const worker = new Worker(workerURL, {
    execArgv: workerExecArgv,
    workerData: { root: f.root, catalog: f.catalog, mode: "record", ...data },
  });
  let result;
  const timeout = setTimeout(() => {
    void worker.terminate();
  }, 10_000);
  try {
    await new Promise((resolve, reject) => {
      worker.on("message", (value) => {
        result = value;
      });
      worker.once("error", reject);
      worker.once("exit", (code) =>
        code === 0 && result
          ? resolve()
          : reject(new Error(`synthetic worker exit ${code}`)),
      );
    });
    return result;
  } finally {
    clearTimeout(timeout);
    await worker.terminate();
  }
}
function rejected(result, pattern, poisoned = false) {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.match(result.error, pattern);
  if (poisoned)
    assert.equal(result.snapshotError, "GOAL_SDK_SOURCE_GUARD_POISONED");
}
function rehash(value) {
  const { digest: _oldDigest, ...body } = value;
  return {
    ...body,
    digest: createHash("sha256").update(JSON.stringify(body)).digest("hex"),
  };
}

test("observed optional Node missing-module probes are provenance, never fabricated events or loaded modules", async t => {
  const f = fixture(t), recorded = await run(f, { target: 'optional.cjs' });
  assert.equal(recorded.ok, true);
  assert.equal(recorded.value, 'optional-missing-fixed');
  const missing = recorded.proof.resolutions.filter(record => record.url === null);
  assert.ok(missing.length <= 1);
  if (missing.length) {
    assert.equal(missing[0].missing, 'MODULE_NOT_FOUND');
    assert.equal(missing[0].specifier, 'goal-sdk-no-such-optional-module-4e1c');
  } else {
    // Node22 may reject an unsuccessful CJS require BEFORE user resolve hooks.
    // Do not invent a failed lookup receipt. The resolved-load denial below is
    // still mandatory, and proof identity cannot cross Node versions.
    assert.match(process.version, /^v22\./);
    t.diagnostic('Node22 did not emit the unsuccessful CJS resolve hook; no proof event fabricated');
  }
  const enforced = await run(f, { target: 'optional.cjs', mode: 'enforce', proof: recorded.proof });
  assert.equal(enforced.ok, true); assert.equal(enforced.proof.digest, recorded.proof.digest);
  const unexpected = join(f.root, 'node_modules/goal-sdk-no-such-optional-module-4e1c');
  mkdirSync(unexpected); writeFileSync(join(unexpected, 'package.json'), '{"name":"goal-sdk-no-such-optional-module-4e1c","version":"1.0.0","main":"index.cjs"}');
  writeFileSync(join(unexpected, 'index.cjs'), 'module.exports = "must-not-load";\n');
  const changed = await run(f, { target: 'optional.cjs', mode: 'enforce', proof: recorded.proof });
  rejected(changed, /UNCATALOGUED_URL|RESOLUTION_CHANGED|RESOLUTION_NOT_PROVEN/, true);
});

test("proof format rejects coercion hooks, getters, functions and proxies without executing them", async t => {
  const f = fixture(t), recorded = await run(f);
  assert.equal(recorded.ok, true);
  let effects = 0;
  const callable = () => { effects++; };
  Object.defineProperty(callable, Symbol.toPrimitive, { get() { effects++; return () => 'module'; } });
  const getter = Object.defineProperty({}, Symbol.toPrimitive, { get() { effects++; return () => 'module'; } });
  const values = [{ [Symbol.toPrimitive]() { effects++; return 'module'; } }, getter, callable,
    new Proxy({}, { get() { effects++; return () => 'module'; }, getPrototypeOf() { effects++; return Object.prototype; } })];
  for (const value of values) {
    const bad = structuredClone(recorded.proof); bad.loads[0].format = value;
    assert.throws(() => snapshotGoalSdkSourceInstall({ catalog: f.catalog, entryParentURL: bad.entryParentURL,
      mode: 'enforce', proof: bad }));
    assert.equal(effects, 0, 'malformed proof must be rejected before coercion');
  }
});

test("source metadata rejects proxies before invoking any reflection or array traps", () => {
  let traps = 0;
  const object = new Proxy({}, { getPrototypeOf() { traps++; return Object.prototype; }, ownKeys() { traps++; return []; } });
  assert.throws(() => captureGoalSdkSourceCatalog(object));
  assert.equal(traps, 0);
  const array = new Proxy([], { get() { traps++; return 0; }, getPrototypeOf() { traps++; return Array.prototype; } });
  assert.throws(() => captureGoalSdkSourceCatalog({ packageRoots: array }));
  assert.equal(traps, 0);
});

test("source catalog pins non-loader JSON configuration bytes without parsing them as package manifests", async t => {
  const f = fixture(t), text = '{\n// public SDK build configuration, not an imported JSON module\n"fixed": true,\n}\n';
  const path = join(f.root, 'tsconfig.json'); writeFileSync(path, text);
  f.catalog = captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots });
  const file = f.catalog.files.find(file => file.path === path);
  assert.equal(file.bytes, Buffer.byteLength(text));
  assert.equal(file.sha256, createHash('sha256').update(text).digest('hex'));
  const recorded = await run(f);
  assert.equal(recorded.ok, true, 'inactive configuration is not executable loader metadata');
});

test("metadata-only catalog is deterministic, immutable and exact; deps explicitly admitted", (t) => {
  const f = fixture(t);
  const catalog = captureGoalSdkSourceCatalog({
    packageRoots: [...f.packageRoots].reverse(),
  });
  assert.deepEqual(catalog, f.catalog);
  assert.equal(catalog.node.version, process.version);
  assert.equal(catalog.packages.length, 2);
  assert.equal(catalog.files.length, Object.keys(fixedSources).length);
  assert.equal(Object.isFrozen(catalog), true);
  assert.equal(Object.isFrozen(catalog.files[0]), true);
  for (const file of catalog.files) {
    const bytes = readFileSync(file.path);
    assert.equal(file.bytes, bytes.length);
    assert.equal(file.sha256, createHash("sha256").update(bytes).digest("hex"));
  }
  const sdkOnly = captureGoalSdkSourceCatalog({ packageRoots: [f.root] });
  assert.equal(
    sdkOnly.files.some((file) => file.path.includes("/node_modules/")),
    false,
  );
  assert.equal(
    sdkOnly.files.some((file) => file.path === join(f.temp, "outside.mjs")),
    false,
  );
  // A syntactically invalid JS file still catalogs: capture never executes/parses JS.
  writeFileSync(join(f.root, "not-imported.mjs"), "NOT_VALID_JS fixed literal");
  assert.equal(
    captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots }).files.length,
    catalog.files.length + 1,
  );
});

test("worker record/enforce covers ESM, transitive CJS require, commonjs .js, JSON and builtin", async (t) => {
  const f = fixture(t);
  const recorded = await run(f);
  assert.equal(recorded.ok, true, recorded.error);
  assert.deepEqual(recorded.value, [
    "literal.txt",
    "esm-fixed",
    "cjs-fixed",
    "js-fixed",
    "package-fixed",
    "json-fixed",
  ]);
  assert.equal(recorded.frozen, true);
  assert.equal(recorded.repeatDigest, recorded.proof.digest);
  assert.equal(recorded.proof.entryParentURL, workerURL.href);
  assert.ok(
    recorded.proof.resolutions.some(
      (r) =>
        r.specifier === "fixed-dep" && r.url.endsWith("/fixed-dep/index.mjs"),
    ),
  );
  assert.ok(
    recorded.proof.resolutions.some(
      (r) =>
        r.specifier === "./child.cjs" &&
        r.parentURL.endsWith("/legacy.cjs") &&
        r.conditions.includes("require"),
    ),
  );
  assert.ok(
    recorded.proof.loads.some(
      (l) => l.url.endsWith("/child.cjs") && l.format === "commonjs",
    ),
  );
  assert.ok(
    recorded.proof.loads.some(
      (l) => l.url.endsWith("/common/child.js") && l.format === "commonjs",
    ),
  );
  assert.ok(
    recorded.proof.loads.some(
      (l) => l.url.endsWith("/metadata.json") && l.format === "json",
    ),
  );
  assert.ok(
    recorded.proof.resolutions.some(
      (r) => r.specifier === "node:path" && r.url === "node:path",
    ),
  );
  // path was loaded by the bootstrap, so Node may omit its load hook. Its
  // resolution is still pinned; string_decoder exercises an actual builtin load.
  assert.ok(
    recorded.proof.loads.some(
      (l) =>
        l.url === "node:string_decoder" &&
        l.format === "builtin" &&
        l.sha256 === null &&
        l.bytes === 0,
    ),
  );
  const enforced = await run(f, {
    mode: "enforce",
    proof: structuredClone(recorded.proof),
  });
  assert.equal(enforced.ok, true, enforced.error);
  assert.deepEqual(enforced.proof, recorded.proof);
});

test("install refuses main thread and enforce without an original proof", async (t) => {
  const f = fixture(t);
  assert.throws(
    () =>
      installGoalSdkSourceGuard({
        mode: "record",
        catalog: f.catalog,
        entryParentURL: import.meta.url,
      }),
    /WORKER_ONLY/,
  );
  rejected(await run(f, { mode: "enforce" }), /ORIGINAL_PROOF_REQUIRED/);
});

test("bootstrap entry, clean worker and single-install contracts are checked", async (t) => {
  const f = fixture(t);
  rejected(await run(f, { entryMismatch: true }), /WORKER_ENTRY_MISMATCH/);
  rejected(await run(f, { secondInstall: true }), /ALREADY_INSTALLED/);
  rejected(
    await run(f, { workerExecArgv: ["--no-warnings"] }),
    /WORKER_NOT_CLEAN/,
  );
});

test("URL queries and data modules are refused", async (t) => {
  const f = fixture(t);
  rejected(await run(f, { nonFile: "query" }), /URL_NOT_CANONICAL/, true);
  rejected(await run(f, { nonFile: "data" }), /NON_FILE_URL/, true);
});

test("CommonJS require(JSON) works only with actual source and explicit json format", async (t) => {
  const f = fixture(t);
  const recorded = await run(f, { target: "require-json.cjs" });
  assert.equal(recorded.ok, true, recorded.error);
  assert.deepEqual(recorded.value, { fixed: "json-fixed" });
  assert.ok(
    recorded.proof.loads.some(
      (l) => l.url.endsWith("/metadata.json") && l.format === "json",
    ),
  );
  const enforced = await run(f, {
    target: "require-json.cjs",
    mode: "enforce",
    proof: recorded.proof,
  });
  assert.equal(enforced.ok, true, enforced.error);
  assert.deepEqual(enforced.proof, recorded.proof);
});

test("enforce snapshot requires all original resolutions, not merely a successful subset", async (t) => {
  const f = fixture(t);
  const recorded = await run(f, { extraBuiltin: true });
  assert.equal(recorded.ok, true, recorded.error);
  rejected(
    await run(f, { mode: "enforce", proof: recorded.proof }),
    /PROOF_COVERAGE_INCOMPLETE/,
  );
  const enforced = await run(f, {
    mode: "enforce",
    proof: recorded.proof,
    extraBuiltin: true,
  });
  assert.equal(enforced.ok, true, enforced.error);
});

test("changed disk source is rejected both before install and after install before evaluation", async (t) => {
  const f = fixture(t);
  const recorded = await run(f);
  rejected(
    await run(f, { mode: "enforce", proof: recorded.proof, mutate: "source" }),
    /SOURCE_CHANGED/,
    true,
  );
  rejected(
    await run(f, { mode: "enforce", proof: recorded.proof }),
    /CATALOG_CHANGED/,
  );
});

test("changed export metadata fails before resolution even when sources are unchanged", async (t) => {
  const f = fixture(t);
  const recorded = await run(f);
  rejected(
    await run(f, {
      mode: "enforce",
      proof: recorded.proof,
      mutate: "manifest",
    }),
    /SOURCE_CHANGED/,
    true,
  );
  rejected(
    await run(f, { mode: "enforce", proof: recorded.proof }),
    /CATALOG_CHANGED/,
  );
});

test("exact resolver result is enforced, not just membership in catalog", async (t) => {
  const f = fixture(t);
  const recorded = await run(f);
  rejected(
    await run(f, {
      mode: "enforce",
      proof: recorded.proof,
      hookFault: "resolution",
    }),
    /RESOLUTION_CHANGED/,
    true,
  );
});

test("outside-catalog files and implicit dependency roots fail closed", async (t) => {
  const f = fixture(t);
  rejected(
    await run(f, { target: "outside-entry.mjs" }),
    /UNCATALOGUED_URL/,
    true,
  );
  const sdkOnly = captureGoalSdkSourceCatalog({ packageRoots: [f.root] });
  rejected(await run({ ...f, catalog: sdkOnly }), /UNCATALOGUED_URL/, true);
});

test("absent resolution, changed builtin and incomplete observation cannot reuse a proof", async (t) => {
  const f = fixture(t);
  const recorded = await run(f, { target: "builtin-entry.mjs" });
  assert.equal(recorded.ok, true, recorded.error);
  rejected(
    await run(f, {
      mode: "enforce",
      proof: recorded.proof,
      target: "builtin-entry.mjs",
      extraBuiltin: true,
    }),
    /RESOLUTION_NOT_PROVEN/,
    true,
  );
  rejected(
    await run(f, { mode: "enforce", proof: recorded.proof, skipImport: true }),
    /PROOF_EMPTY_OR_DUPLICATE/,
  );
  // Changing only the proven builtin result (with a recomputed digest) still
  // cannot authorize Node's actual different resolution. Not an origin test.
  let altered = structuredClone(recorded.proof);
  for (const r of altered.resolutions)
    if (r.url === "node:path") r.url = "node:os";
  for (const l of altered.loads) if (l.url === "node:path") l.url = "node:os";
  altered.loads.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  rejected(
    await run(f, {
      mode: "enforce",
      proof: rehash(altered),
      target: "builtin-entry.mjs",
    }),
    /RESOLUTION_CHANGED/,
    true,
  );
});

test("actual nextLoad bytes and supported format are checked; null/binary sources never fall back to disk", async (t) => {
  const f = fixture(t);
  const recorded = await run(f);
  for (const [hookFault, error] of [
    [
      "null",
      /LOAD_SOURCE_UNSUPPORTED|Expected a string, an ArrayBuffer, or a TypedArray.*got null/,
    ],
    ["binary", /LOAD_SOURCE_UNSUPPORTED/],
    ["format", /LOAD_FORMAT_UNSUPPORTED/],
    ["transformed", /LOADED_SOURCE_CHANGED/],
  ]) {
    rejected(
      await run(f, { mode: "enforce", proof: recorded.proof, hookFault }),
      error,
      true,
    );
  }
  rejected(
    await run(f, { target: "legacy.cjs", hookFault: "null" }),
    /LOAD_SOURCE_UNSUPPORTED|Expected a string, an ArrayBuffer, or a TypedArray.*got null/,
    true,
  );
});

test("catalog and proof Node identity, binding, duplicates and tampering are rejected", async (t) => {
  const f = fixture(t);
  const recorded = await run(f);
  for (const field of [
    "version",
    "v8",
    "modules",
    "arch",
    "platform",
    "executable",
  ]) {
    const catalog = structuredClone(f.catalog);
    catalog.node[field] += "-different";
    rejected(await run({ ...f, catalog }), /NODE_MISMATCH/);
  }
  let altered = structuredClone(recorded.proof);
  altered.node.version = "v0.0.0";
  rejected(await run(f, { mode: "enforce", proof: altered }), /NODE_MISMATCH/);
  altered = structuredClone(recorded.proof);
  altered.catalogDigest = "0".repeat(64);
  rejected(
    await run(f, { mode: "enforce", proof: rehash(altered) }),
    /PROOF_BINDING/,
  );
  altered = structuredClone(recorded.proof);
  altered.resolutions.push(altered.resolutions[0]);
  rejected(
    await run(f, { mode: "enforce", proof: rehash(altered) }),
    /PROOF_EMPTY_OR_DUPLICATE/,
  );
  altered = structuredClone(recorded.proof);
  altered.digest = "0".repeat(64);
  rejected(await run(f, { mode: "enforce", proof: altered }), /PROOF_DIGEST/);
  let badCatalog = structuredClone(f.catalog);
  badCatalog.files.push(badCatalog.files[0]);
  rejected(await run({ ...f, catalog: rehash(badCatalog) }), /CATALOG_CHANGED/);
  badCatalog = structuredClone(f.catalog);
  badCatalog.packages.push(badCatalog.packages[0]);
  rejected(
    await run({ ...f, catalog: rehash(badCatalog) }),
    /DUPLICATE_OR_EMPTY_ROOTS/,
  );
});

test("malformed/duplicate manifests and malformed or duplicate loader JSON are refused", (t) => {
  const f = fixture(t);
  const path = join(f.root, "package.json");
  for (const [source, pattern] of [
    ["{", /MALFORMED_JSON/],
    ["[]", /MALFORMED_MANIFEST/],
    [
      '{"name":"fixed-sdk","version":"1","type":"unsupported"}',
      /MANIFEST_TYPE_UNSUPPORTED/,
    ],
    [
      '{"name":"fixed-sdk","version":"1","exports":{},"\\u0065xports":{}}',
      /DUPLICATE_JSON_KEY/,
    ],
  ]) {
    writeFileSync(path, source);
    assert.throws(
      () => captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots }),
      pattern,
    );
  }
  writeFileSync(path, fixedSources["package.json"]);
  writeFileSync(join(f.root, "metadata.json"), '{"fixed":1,"fixed":2}');
  assert.throws(
    () => captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots }),
    /DUPLICATE_JSON_KEY/,
  );
  assert.throws(
    () => captureGoalSdkSourceCatalog({ packageRoots: [f.root, f.root] }),
    /DUPLICATE_OR_EMPTY_ROOTS/,
  );
  assert.throws(
    () => captureGoalSdkSourceCatalog({ packageRoots: ["relative"] }),
    /PATH_NOT_ABSOLUTE_CANONICAL/,
  );
  assert.throws(
    () => captureGoalSdkSourceCatalog({ packageRoots: [`${f.root}/../sdk`] }),
    /PATH_NOT_ABSOLUTE_CANONICAL/,
  );
});

test("symlinks, hardlinks, unsupported native addons and WASM fail closed", async (t) => {
  const f = fixture(t);
  const path = join(f.root, "link.txt");
  symlinkSync(join(f.temp, "outside.mjs"), path);
  assert.throws(
    () => captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots }),
    /SYMLINK_OR_NONCANONICAL/,
  );
  unlinkSync(path);
  symlinkSync(f.root, join(f.temp, "root-link"));
  assert.throws(
    () =>
      captureGoalSdkSourceCatalog({
        packageRoots: [join(f.temp, "root-link")],
      }),
    /SYMLINK_OR_NONCANONICAL/,
  );
  linkSync(join(f.root, "dep.mjs"), join(f.root, "hardlink.mjs"));
  assert.throws(
    () => captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots }),
    /NOT_SINGLE_REGULAR_FILE/,
  );
  unlinkSync(join(f.root, "hardlink.mjs"));
  for (const extension of [".node", ".wasm"]) {
    writeFileSync(join(f.root, `native${extension}`), Buffer.from([0, 1]));
    assert.throws(
      () => captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots }),
      /NATIVE_OR_WASM_UNQUALIFIED/,
    );
    unlinkSync(join(f.root, `native${extension}`));
  }
  const recorded = await run(f);
  // Node may realpath the changed symlink first; then exact resolution fails.
  rejected(
    await run(f, { mode: "enforce", proof: recorded.proof, mutate: "symlink" }),
    /SYMLINK_OR_NONCANONICAL|RESOLUTION_CHANGED/,
    true,
  );
});

test("count, individual/total bytes, entry and depth caps cannot be disabled", (t) => {
  const f = fixture(t);
  for (const [limits, pattern] of [
    [{ maxRoots: 1 }, /DATA_ARRAY/],
    [{ maxEntries: 1 }, /ENTRY_COUNT_LIMIT/],
    [{ maxFiles: 1 }, /FILE_COUNT_LIMIT/],
    [{ maxFileBytes: 8 }, /FILE_BYTES_LIMIT/],
    [{ maxTotalBytes: 32 }, /FILE_BYTES_LIMIT/],
    [{ maxDepth: 0 }, /DATA_INTEGER/],
    [{ maxFiles: Number.POSITIVE_INFINITY }, /DATA_INTEGER/],
    [{ maxFiles: 20_001 }, /DATA_INTEGER/],
  ])
    assert.throws(
      () =>
        captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots, limits }),
      pattern,
    );
  mkdirSync(join(f.root, "deep/a/b"), { recursive: true });
  assert.throws(
    () =>
      captureGoalSdkSourceCatalog({
        packageRoots: f.packageRoots,
        limits: { maxDepth: 1 },
      }),
    /DEPTH_LIMIT/,
  );
});

test("capture rejects binary executable source and missing package manifest", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, "binary.mjs"), Buffer.from([0xff, 0xfe]));
  assert.throws(
    () => captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots }),
    /NON_UTF8_SOURCE/,
  );
  unlinkSync(join(f.root, "binary.mjs"));
  unlinkSync(join(f.root, "package.json"));
  assert.throws(
    () => captureGoalSdkSourceCatalog({ packageRoots: f.packageRoots }),
    /ROOT_MANIFEST_REQUIRED/,
  );
});
