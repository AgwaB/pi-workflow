import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  linkSync,
  truncateSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectGoalSdkPublicPackageRoots } from "../../.tmp/unit/goal-execution-sdk-packages.js";

// PUBLIC metadata fixtures only: no SDK implementation, credentials, loader,
// workers or authority objects. Entry bytes are tripwires, NEVER imported.
const MAX_MANIFEST_BYTES = 1024 * 1024;
const tripwire = 'throw new Error("PUBLIC_ENTRY_MUST_NEVER_EXECUTE");\n';
function manifest(name, extra = {}) {
  return {
    name,
    version: "1.0.0",
    type: "module",
    main: "./index.mjs",
    exports: "./index.mjs",
    ...extra,
  };
}
function writeManifest(root, data, bytes) {
  const text = typeof data === "string" ? data : JSON.stringify(data);
  assert.ok(bytes === undefined || Buffer.byteLength(text) <= bytes);
  writeFileSync(
    join(root, "package.json"),
    bytes === undefined
      ? text
      : text + " ".repeat(bytes - Buffer.byteLength(text)),
    { mode: 0o600 },
  );
}
function writePackage(root, name, extra = {}) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeManifest(root, manifest(name, extra));
  writeFileSync(join(root, "index.mjs"), tripwire, { mode: 0o600 });
  return root;
}
function fixture(t, extra = {}) {
  const temp = realpathSync(
    mkdtempSync(join(tmpdir(), "goal-public-package-metadata-")),
  );
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const installationRoot = join(temp, "installation");
  const sdkRoot = writePackage(
    join(installationRoot, "node_modules/public-sdk-candidate"),
    "public-sdk-candidate",
    extra,
  );
  const input = { installationRoot, sdkRoot };
  return {
    temp,
    installationRoot,
    sdkRoot,
    input,
    package(name, extra = {}, parent = installationRoot) {
      return writePackage(join(parent, "node_modules", name), name, extra);
    },
    rewrite(extra = {}) {
      writeManifest(sdkRoot, manifest("public-sdk-candidate", extra));
    },
    collect() {
      return collectGoalSdkPublicPackageRoots(input);
    },
  };
}
function refused(action, suffix) {
  assert.throws(action, (error) => {
    assert.equal(error instanceof Error, true);
    assert.match(error.message, /^GOAL_SDK_PACKAGES_[A-Z_]+$/);
    if (suffix) assert.equal(error.message, `GOAL_SDK_PACKAGES_${suffix}`);
    assert.equal(Object.hasOwn(error, "cause"), false);
    return true;
  });
}
function absent(
  f,
  group,
  name,
  root = f.sdkRoot,
  owner = "public-sdk-candidate",
) {
  return { packageRoot: root, package: owner, group, name };
}

test("nested and ancestor metadata lookup, scoped names, cycles and deterministic root deduplication", (t) => {
  const f = fixture(t, {
    dependencies: { "z-branch": "*", "a-branch": "*", "@public/scoped": "*" },
  });
  const a = f.package("a-branch", {
    dependencies: { shared: "^1", "z-branch": "*" },
  });
  const z = f.package("z-branch", {
    dependencies: { shared: "^2", "a-branch": "*" },
  });
  const scoped = f.package("@public/scoped", {
    dependencies: { "a-branch": "*" },
  });
  const shared = f.package("shared", { version: "2.0.0" });
  const nested = f.package(
    "shared",
    { version: "1.0.0", dependencies: { "a-branch": "*" } },
    a,
  );
  const first = f.collect();
  assert.deepEqual(first, {
    packageRoots: [f.sdkRoot, a, z, scoped, shared, nested].sort(),
    absentOptionalOrPeerMetadata: [],
    unreferencedOptionalPeerMetadata: [],
  });
  f.rewrite({
    dependencies: { "@public/scoped": "*", "a-branch": "*", "z-branch": "*" },
  });
  writeManifest(
    a,
    manifest("a-branch", { dependencies: { "z-branch": "*", shared: "^1" } }),
  );
  assert.deepEqual(
    f.collect(),
    first,
    "manifest insertion order cannot affect BFS results",
  );
  assert.equal(new Set(first.packageRoots).size, first.packageRoots.length);
});

test("optional override and optional peers retain every absent declaration as immutable data", (t) => {
  const f = fixture(t, {
    dependencies: { overridden: "^1", required: "^1" },
    optionalDependencies: {
      overridden: "^2",
      "optional-only": "*",
      "both-absent": "*",
      "optional-present": "*",
    },
    peerDependencies: {
      "both-absent": "*",
      "optional-peer": "*",
      "present-peer": "*",
    },
    peerDependenciesMeta: {
      "both-absent": { optional: true },
      "optional-peer": { optional: true },
    },
  });
  const required = f.package("required"),
    optional = f.package("optional-present"),
    peer = f.package("present-peer");
  const result = f.collect();
  assert.deepEqual(
    result.packageRoots,
    [f.sdkRoot, required, optional, peer].sort(),
  );
  assert.deepEqual(result.absentOptionalOrPeerMetadata, [
    absent(f, "optionalDependencies", "both-absent"),
    absent(f, "optionalDependencies", "optional-only"),
    absent(f, "optionalDependencies", "overridden"),
    absent(f, "peerDependencies", "both-absent"),
    absent(f, "peerDependencies", "optional-peer"),
  ]);
  assert.deepEqual(Object.keys(result).sort(), [
    "absentOptionalOrPeerMetadata",
    "packageRoots",
    "unreferencedOptionalPeerMetadata",
  ]);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.packageRoots), true);
  assert.equal(Object.isFrozen(result.absentOptionalOrPeerMetadata), true);
  assert.ok(result.absentOptionalOrPeerMetadata.every(Object.isFrozen));
  assert.throws(() => result.packageRoots.push("not-admitted"), TypeError);
  assert.throws(() => {
    result.absentOptionalOrPeerMetadata[0].name = "changed";
  }, TypeError);
});

test("ordinary dependencies and mandatory peers fail closed with payload-free metadata errors", (t) => {
  const f = fixture(t);
  const cases = [
    [
      {
        dependencies: { "missing-public": "PUBLIC_SPEC_NOT_AN_ERROR_PAYLOAD" },
      },
      "REQUIRED_DEPENDENCY_UNAVAILABLE",
    ],
    [
      { peerDependencies: { "missing-public": "*" } },
      "REQUIRED_PEER_UNAVAILABLE",
    ],
    [
      {
        peerDependencies: { "missing-public": "*" },
        peerDependenciesMeta: { "missing-public": { optional: false } },
      },
      "REQUIRED_PEER_UNAVAILABLE",
    ],
    [
      {
        peerDependencies: { "missing-public": "*" },
        peerDependenciesMeta: { "missing-public": {} },
      },
      "REQUIRED_PEER_UNAVAILABLE",
    ],
    [
      {
        dependencies: { "missing-public": "*" },
        optionalDependencies: { "missing-public": "*" },
        peerDependencies: { "missing-public": "*" },
      },
      "REQUIRED_PEER_UNAVAILABLE",
    ],
    [
      {
        dependencies: { "missing-public": "*" },
        peerDependencies: { "missing-public": "*" },
        peerDependenciesMeta: { "missing-public": { optional: true } },
      },
      "REQUIRED_DEPENDENCY_UNAVAILABLE",
    ],
  ];
  for (const [extra, code] of cases) {
    f.rewrite(extra);
    refused(() => f.collect(), code);
  }
});

test("orphan optional peer metadata is retained without inventing a dependency or absence", (t) => {
  const f = fixture(t, { peerDependenciesMeta: { "public-hint": { optional: true } } });
  // Even a present metadata-only hint must NOT be resolved/read as a dependency.
  const hint = f.package("public-hint");
  writeManifest(hint, "THIS IS NOT JSON: metadata-only hint must not be read");
  const result = f.collect();
  assert.deepEqual(result, { packageRoots: [f.sdkRoot], absentOptionalOrPeerMetadata: [],
    unreferencedOptionalPeerMetadata: [{ packageRoot: f.sdkRoot, package: "public-sdk-candidate", name: "public-hint" }] });
  assert.ok(Object.isFrozen(result.unreferencedOptionalPeerMetadata));
  assert.ok(Object.isFrozen(result.unreferencedOptionalPeerMetadata[0]));
});

test("missing optional metadata is retained separately for repeated owner names at different roots", (t) => {
  const f = fixture(t, { dependencies: { branch: "*", owner: "*" } });
  const branch = f.package("branch", { dependencies: { owner: "*" } });
  const outer = f.package("owner", { optionalDependencies: { absent: "*" } });
  const inner = f.package(
    "owner",
    { optionalDependencies: { absent: "*" } },
    branch,
  );
  const result = f.collect();
  assert.deepEqual(
    result.absentOptionalOrPeerMetadata,
    [inner, outer]
      .sort()
      .map((root) =>
        absent(f, "optionalDependencies", "absent", root, "owner"),
      ),
  );
});

test("no ancestor lookup escapes installationRoot, even when an outside public dependency exists", (t) => {
  const f = fixture(t, { dependencies: { "outside-only": "*" } });
  const outside = writePackage(
    join(f.temp, "node_modules/outside-only"),
    "outside-only",
  );
  refused(() => f.collect(), "REQUIRED_DEPENDENCY_UNAVAILABLE");
  f.rewrite({ optionalDependencies: { "outside-only": "*" } });
  assert.deepEqual(f.collect(), {
    packageRoots: [f.sdkRoot],
    absentOptionalOrPeerMetadata: [
      absent(f, "optionalDependencies", "outside-only"),
    ],
    unreferencedOptionalPeerMetadata: [],
  });
  refused(
    () => collectGoalSdkPublicPackageRoots({ ...f.input, sdkRoot: outside }),
    "OUTSIDE_INSTALLATION",
  );
  const sibling = writePackage(join(f.temp, "installation-sibling"), "sibling");
  refused(
    () => collectGoalSdkPublicPackageRoots({ ...f.input, sdkRoot: sibling }),
    "OUTSIDE_INSTALLATION",
  );
});

test("exact own plain primitive canonical roots reject accessors, proxies, coercion and extras without effects", (t) => {
  const f = fixture(t);
  let effects = 0;
  const primitiveHook = {
    [Symbol.toPrimitive]() {
      effects++;
      return f.sdkRoot;
    },
  };
  const proxyPath = new Proxy(
    {},
    {
      get() {
        effects++;
        return f.sdkRoot;
      },
      getPrototypeOf() {
        effects++;
        return Object.prototype;
      },
    },
  );
  for (const path of [
    "relative",
    `${f.sdkRoot}/.`,
    `${f.sdkRoot}/`,
    `${f.sdkRoot}/../public-sdk-candidate`,
    `${f.sdkRoot}\0`,
    new String(f.sdkRoot),
    primitiveHook,
    proxyPath,
    null,
    1,
  ]) {
    refused(() =>
      collectGoalSdkPublicPackageRoots({ ...f.input, sdkRoot: path }),
    );
  }
  for (const input of [
    null,
    [],
    "root",
    { ...f.input, extra: true },
    { installationRoot: f.installationRoot },
    { ...f.input, [Symbol("extra")]: true },
    Object.create(f.input),
    Object.defineProperty({ sdkRoot: f.sdkRoot }, "installationRoot", {
      get() {
        effects++;
        return f.installationRoot;
      },
      enumerable: true,
    }),
    Object.defineProperty({ ...f.input }, "sdkRoot", {
      value: f.sdkRoot,
      enumerable: false,
    }),
  ])
    refused(() => collectGoalSdkPublicPackageRoots(input));
  const proxy = new Proxy(f.input, {
    get() {
      effects++;
      throw new Error("trap");
    },
    ownKeys() {
      effects++;
      throw new Error("trap");
    },
    getPrototypeOf() {
      effects++;
      throw new Error("trap");
    },
    getOwnPropertyDescriptor() {
      effects++;
      throw new Error("trap");
    },
  });
  refused(() => collectGoalSdkPublicPackageRoots(proxy));
  const revoked = Proxy.revocable(f.input, {});
  revoked.revoke();
  refused(() => collectGoalSdkPublicPackageRoots(revoked.proxy));
  assert.equal(effects, 0);
  assert.deepEqual(
    collectGoalSdkPublicPackageRoots(
      Object.assign(Object.create(null), f.input),
    ),
    f.collect(),
  );
});

test("symlink installation, SDK and dependency roots refuse", (t) => {
  const f = fixture(t, { optionalDependencies: { linked: "*" } });
  const installationLink = join(f.temp, "installation-link");
  symlinkSync(f.installationRoot, installationLink, "dir");
  refused(
    () =>
      collectGoalSdkPublicPackageRoots({
        installationRoot: installationLink,
        sdkRoot: join(installationLink, "node_modules/public-sdk-candidate"),
      }),
    "NONCANONICAL_DIRECTORY",
  );
  const sdkLink = join(f.installationRoot, "linked-sdk");
  symlinkSync(f.sdkRoot, sdkLink, "dir");
  refused(
    () => collectGoalSdkPublicPackageRoots({ ...f.input, sdkRoot: sdkLink }),
    "NONCANONICAL_DIRECTORY",
  );
  const target = writePackage(join(f.temp, "public-outside"), "linked");
  symlinkSync(target, join(f.installationRoot, "node_modules/linked"), "dir");
  refused(() => f.collect(), "NONCANONICAL_DIRECTORY");
});

test("intermediate node_modules and scope symlinks cannot hide behind optional absence", (t) => {
  const f = fixture(t, { optionalDependencies: { missing: "*" } });
  const outside = join(f.temp, "public-modules");
  mkdirSync(outside);
  symlinkSync(outside, join(f.sdkRoot, "node_modules"), "dir");
  refused(() => f.collect(), "NONCANONICAL_DIRECTORY");
  const g = fixture(t, { optionalDependencies: { "@public/missing": "*" } });
  symlinkSync(outside, join(g.installationRoot, "node_modules/@public"), "dir");
  refused(() => g.collect(), "NONCANONICAL_DIRECTORY");
  const h = fixture(t, { optionalDependencies: { missing: "*" } });
  symlinkSync(
    join(h.temp, "missing-public-directory"),
    join(h.sdkRoot, "node_modules"),
    "dir",
  );
  refused(() => h.collect(), "NONCANONICAL_DIRECTORY");
});

test("non-directory roots, nonregular, linked and missing manifests refuse rather than become optional", (t) => {
  const f = fixture(t);
  const notDirectory = join(f.installationRoot, "public-file");
  writeFileSync(notDirectory, "public", { mode: 0o600 });
  refused(
    () =>
      collectGoalSdkPublicPackageRoots({ ...f.input, sdkRoot: notDirectory }),
    "NONCANONICAL_DIRECTORY",
  );
  refused(
    () =>
      collectGoalSdkPublicPackageRoots({
        installationRoot: notDirectory,
        sdkRoot: notDirectory,
      }),
    "NONCANONICAL_DIRECTORY",
  );
  const missingManifest = join(f.installationRoot, "missing-manifest");
  mkdirSync(missingManifest);
  refused(
    () =>
      collectGoalSdkPublicPackageRoots({
        ...f.input,
        sdkRoot: missingManifest,
      }),
    "METADATA_UNAVAILABLE",
  );
  const manifestDirectory = join(f.installationRoot, "manifest-directory");
  mkdirSync(join(manifestDirectory, "package.json"), { recursive: true });
  refused(
    () =>
      collectGoalSdkPublicPackageRoots({
        ...f.input,
        sdkRoot: manifestDirectory,
      }),
    "NONCANONICAL_MANIFEST",
  );
  for (const [name, link] of [
    ["symlink-manifest", symlinkSync],
    ["hardlink-manifest", linkSync],
  ]) {
    const root = join(f.installationRoot, name);
    mkdirSync(root);
    link(join(f.sdkRoot, "package.json"), join(root, "package.json"));
    refused(() =>
      collectGoalSdkPublicPackageRoots({ ...f.input, sdkRoot: root }),
    );
  }
  const g = fixture(t, { optionalDependencies: { present: "*" } });
  mkdirSync(join(g.installationRoot, "node_modules/present"));
  refused(() => g.collect(), "METADATA_UNAVAILABLE");
});

test("present dependency identity must match the requested npm name, including aliases", (t) => {
  const f = fixture(t, { dependencies: { requested: "npm:different@1" } });
  const root = f.package("requested", { name: "different" });
  refused(() => f.collect(), "PACKAGE_NAME_MISMATCH");
  f.rewrite({ optionalDependencies: { requested: "*" } });
  refused(() => f.collect(), "PACKAGE_NAME_MISMATCH");
  // Version-range satisfaction is deliberately not claimed by this collector.
  writeManifest(root, manifest("requested", { version: "1.0.0" }));
  f.rewrite({ dependencies: { requested: "^999.0.0" } });
  assert.deepEqual(f.collect().packageRoots, [root, f.sdkRoot].sort());
});

test("malformed public manifest identity, dependency groups and peer optional flags refuse", (t) => {
  const f = fixture(t);
  const malformed = [
    { name: null },
    { name: "Uppercase" },
    { name: "../escape" },
    { name: "node_modules" },
    { version: null },
    { version: "" },
    { version: "1" },
    { version: "01.0.0" },
    { version: "1.0.0-01" },
    { version: "1.0.0+" },
    { dependencies: null },
    { optionalDependencies: [] },
    { peerDependencies: "bad" },
    { dependencies: { "../escape": "*" } },
    { optionalDependencies: { "@scope/../escape": "*" } },
    { peerDependencies: { "bad\\name": "*" } },
    { dependencies: { "bad/name": "*" } },
    { dependencies: { "@scope/pkg/extra": "*" } },
    { dependencies: { ".hidden": "*" } },
    { dependencies: { "node:fs": "*" } },
    { dependencies: { ["a".repeat(215)]: "*" } },
    { dependencies: { okay: {} } },
    { dependencies: { okay: "" } },
    { dependencies: { okay: "\0" } },
    { dependencies: { okay: 1 }, optionalDependencies: { okay: "*" } },
    { peerDependenciesMeta: null },
    { peerDependenciesMeta: { undeclared: { optional: false } } },
    {
      peerDependencies: { okay: "*" },
      peerDependenciesMeta: { okay: { optional: "true" } },
    },
    {
      peerDependencies: { okay: "*" },
      peerDependenciesMeta: { okay: { optional: 1 } },
    },
    {
      peerDependencies: { okay: "*" },
      peerDependenciesMeta: { okay: { unsupported: true } },
    },
    { peerDependencies: { okay: "*" }, peerDependenciesMeta: { okay: [] } },
  ];
  for (const extra of malformed) {
    f.rewrite(extra);
    refused(() => f.collect());
  }
  for (const name of [
    "",
    ".",
    "..",
    "_private",
    "@scope",
    "@/pkg",
    "@scope/",
    "two words",
    "a%2fb",
    "a\0b",
  ]) {
    f.rewrite({ dependencies: { [name]: "*" } });
    refused(() => f.collect(), "INVALID_NPM_NAME");
  }
  f.rewrite({ version: "1.2.3-alpha.0+build.42" });
  assert.deepEqual(f.collect().packageRoots, [f.sdkRoot]);
});

test("strict finite JSON rejects duplicate escaped keys, malformed grammar, encoding and resource excess", (t) => {
  const f = fixture(t);
  const base = '"name":"public-sdk-candidate","version":"1.0.0"';
  for (const text of [
    "[]",
    "null",
    "{}",
    '{"name":"public-sdk-candidate"}',
    `{${base},}`,
    `{${base}} trailing`,
    `{${base},"name":"other"}`,
    `{${base},"\\u006eame":"other"}`,
    `{${base},"dependencies":{"same":"*","\\u0073ame":"*"}}`,
    `{${base},"publicNumber":1e999}`,
    `{${base},"publicNumber":-1e999}`,
    `{${base},"publicText":"\\ud800"}`,
    `{${base},"publicArray":[1,]}`,
    `{${base},"publicText":"unterminated}`,
    `{${base},"deep":${"[".repeat(34)}0${"]".repeat(34)}}`,
    `{${base},"publicText":${JSON.stringify("x".repeat(65_537))}}`,
    `{${base},"nodes":[${Array(20_001).fill("0").join(",")}]}`,
  ]) {
    writeManifest(f.sdkRoot, text);
    refused(() => f.collect());
  }
  writeFileSync(
    join(f.sdkRoot, "package.json"),
    Buffer.from([0xff, 0xfe, 0x7b]),
  );
  refused(() => f.collect(), "METADATA_UNAVAILABLE");
});

test("manifest read permits exactly 1 MiB, rejects oversized metadata before parsing/allocation, and has a total ceiling", (t) => {
  const f = fixture(t);
  writeManifest(
    f.sdkRoot,
    manifest("public-sdk-candidate"),
    MAX_MANIFEST_BYTES,
  );
  assert.deepEqual(f.collect().packageRoots, [f.sdkRoot]);
  truncateSync(join(f.sdkRoot, "package.json"), MAX_MANIFEST_BYTES + 1);
  refused(() => f.collect(), "MANIFEST_BYTES_LIMIT");
  writeFileSync(join(f.sdkRoot, "package.json"), "");
  refused(() => f.collect(), "MANIFEST_BYTES_LIMIT");
  const dependencies = {};
  for (let index = 0; index < 16; index++) {
    const name = `budget-${String(index).padStart(2, "0")}`;
    dependencies[name] = "*";
    const root = f.package(name);
    writeManifest(root, manifest(name), MAX_MANIFEST_BYTES);
  }
  writeManifest(
    f.sdkRoot,
    manifest("public-sdk-candidate", { dependencies }),
    MAX_MANIFEST_BYTES,
  );
  refused(() => f.collect(), "TOTAL_METADATA_LIMIT");
});

test("package count is bounded at 256 distinct roots, not dependency edge count", (t) => {
  const f = fixture(t),
    dependencies = {};
  for (let index = 0; index < 255; index++) {
    const name = `bounded-${String(index).padStart(3, "0")}`;
    dependencies[name] = "*";
    f.package(name);
  }
  f.rewrite({ dependencies, optionalDependencies: dependencies });
  assert.equal(f.collect().packageRoots.length, 256);
  dependencies["bounded-extra"] = "*";
  f.package("bounded-extra");
  f.rewrite({ dependencies });
  refused(() => f.collect(), "PACKAGE_LIMIT");
});

test("per-manifest and cumulative declared-name counts are finite", (t) => {
  const f = fixture(t);
  const tooMany = Object.fromEntries(
    Array.from({ length: 4097 }, (_, index) => [`absent-${index}`, "*"]),
  );
  f.rewrite({ optionalDependencies: tooMany });
  refused(() => f.collect(), "MANIFEST_NAMES_LIMIT");
  const many = Object.fromEntries(
    Array.from({ length: 3500 }, (_, index) => [`absent-${index}`, "*"]),
  );
  const dependencies = {};
  for (let index = 0; index < 5; index++) {
    const name = `name-budget-${index}`;
    dependencies[name] = "*";
    f.package(name, { optionalDependencies: many });
  }
  f.rewrite({ dependencies });
  refused(() => f.collect(), "TOTAL_NAMES_LIMIT");
});

test("only public manifests are read; entry bytes, exports and unlisted files are never imported or resolved", (t) => {
  const f = fixture(t, {
    main: "./missing-entry.mjs",
    exports: "./missing-entry.mjs",
  });
  writeFileSync(
    join(f.sdkRoot, "index.mjs"),
    "THIS IS NOT JAVASCRIPT: PUBLIC INERT BYTES\n",
    { mode: 0o600 },
  );
  writeFileSync(join(f.sdkRoot, "unlisted.mjs"), tripwire, { mode: 0o600 });
  assert.deepEqual(f.collect().packageRoots, [f.sdkRoot]);
  assert.equal(readFileSync(join(f.sdkRoot, "unlisted.mjs"), "utf8"), tripwire);
  const source = readFileSync(
    new URL("../../src/goal-execution-sdk-packages.ts", import.meta.url),
    "utf8",
  );
  const imports = [...source.matchAll(/^import .* from "([^"]+)";/gm)]
    .map((match) => match[1])
    .sort();
  assert.deepEqual(
    imports,
    [
      "./goal-execution-sdk-assets.js",
      "node:fs",
      "node:path",
      "node:util",
    ].sort(),
  );
  assert.doesNotMatch(
    source,
    /\b(?:require|eval|Function)\s*\(|\bimport\s*\(|require\.resolve|createRequire|registerHooks|node:(?:child_process|worker_threads|http|https|net|module)|process\.(?:env|argv)/,
  );
  assert.match(
    source,
    /readGoalSdkAssetBytes\(path, Math\.min\(MAX_MANIFEST_BYTES, remaining\)\)/,
  );
  assert.match(source, /info\.size > MAX_MANIFEST_BYTES/);
});
