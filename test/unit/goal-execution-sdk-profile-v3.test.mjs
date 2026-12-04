// Inert DATA only. Virtual catalogs/proofs below are NOT original observations,
// SDK qualification, actual auth-kind evidence, Root/paid positives or permission.
// No fixture entry, SDK, AuthStorage, backend, worker or credential is evaluated.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  goalNativeSdkProfileV3Hash,
  snapshotGoalNativeSdkProfileV3,
} from "../../.tmp/unit/goal-execution-sdk-profile-v3.js";
import { goalNativeSdkProfileHash } from "../../.tmp/unit/goal-execution-sdk-transport.js";
import { GOAL_SDK_DEFAULT_LIMITS } from "../../.tmp/unit/goal-execution-sdk-realm.js";
import {
  goalJson,
  goalWorkflowHash,
  goalWorkflowJson,
} from "../../.tmp/unit/goal-json.js";

const cases = [
  [
    "anthropic-messages",
    "anthropic",
    "https://api.anthropic.com",
    ["api-key-like", "anthropic-oauth-like"],
  ],
  [
    "openai-responses",
    "openai",
    "https://api.openai.com/v1",
    ["api-key-like", "openai-sign-in-like"],
  ],
  [
    "openai-codex-responses",
    "openai-codex",
    "https://chatgpt.com/backend-api",
    ["codex-unsigned-jwt"],
  ],
  [
    "google-generative-ai",
    "google",
    "https://generativelanguage.googleapis.com/v1beta",
    ["api-key-like"],
  ],
];
const sha = (text) => createHash("sha256").update(text).digest("hex");
const rehash = ({ digest: _old, ...body }) => ({
  ...body,
  digest: sha(JSON.stringify(body)),
});
const installs = (profile) =>
  profile.bindings.flatMap((b) => b.sourceVariants.map((v) => v.source));
function fixture(extraFiles = 0) {
  // No filesystem fixture writes/reads: only the existing source validator's
  // Node-executable identity is used. These virtual paths need not exist.
  const sdkRoot = fileURLToPath(
    new URL("./virtual-v3-data-sdk", import.meta.url),
  );
  const node = {
    version: process.version,
    v8: process.versions.v8,
    modules: process.versions.modules,
    platform: process.platform,
    arch: process.arch,
    executable: realpathSync(process.execPath),
  };
  const files = [
    ["index.mjs", "javascript", "// inert; never evaluated\n"],
    [
      "package.json",
      "json",
      '{"name":"not-an-sdk-data","version":"0.0.0","type":"module"}',
    ],
  ].map(([name, kind, text]) => ({
    path: join(sdkRoot, name),
    kind,
    bytes: Buffer.byteLength(text),
    sha256: sha(text),
  }));
  for (let i = 0; i < extraFiles; i++)
    files.push({
      path: join(sdkRoot, `virtual-${String(i).padStart(5, "0")}.mjs`),
      kind: "javascript",
      bytes: 0,
      sha256: sha(""),
    });
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const catalog = rehash({
    schema: "goal-sdk-source-catalog-v1",
    node,
    limits: {
      maxRoots: 256,
      maxEntries: 100000,
      maxFiles: 20000,
      maxFileBytes: 8 * 1024 * 1024,
      maxTotalBytes: 128 * 1024 * 1024,
      maxDepth: 64,
    },
    packages: [{ path: sdkRoot, name: "not-an-sdk-data", version: "0.0.0" }],
    files,
  });
  const file = files.find((f) => f.path.endsWith("/index.mjs"));
  const entryParentURL = new URL(
    "./virtual-v3-data-bootstrap.mjs",
    import.meta.url,
  ).href;
  const url = pathToFileURL(file.path).href;
  const proof = rehash({
    schema: "goal-sdk-source-proof-v1",
    catalogDigest: catalog.digest,
    node,
    entryParentURL,
    resolutions: [
      {
        specifier: url,
        parentURL: entryParentURL,
        conditions: ["import"],
        attributes: {},
        url,
      },
    ],
    loads: [{ url, format: "module", sha256: file.sha256, bytes: file.bytes }],
  });
  return {
    schema: "goal-native-sdk-profile-v3",
    sourceSelector: "pi-ai-1.5.2-adapter-predicates-v1",
    baseProfileHash: "1".repeat(64),
    scheduleHash: "2".repeat(64),
    bootstrapDigest: "3".repeat(64),
    sdkRoot,
    maximumRequests: 2,
    limits: { ...GOAL_SDK_DEFAULT_LIMITS },
    bindings: cases.map(([api, provider, baseUrl, ids], i) => ({
      id: `binding-${i}`,
      model: {
        id: `metadata-${i}`,
        name: "DATA ONLY",
        api,
        provider,
        baseUrl,
        reasoning: true,
        input: ["text"],
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 32768,
        maxTokens: 4096,
      },
      options: {
        maxTokens: 256,
        reasoning: "low",
        transport: "sse",
        maxRetries: 0,
        disableContinuation: true,
        cacheRetention: "none",
      },
      authSourceHash: "4".repeat(64),
      sourceVariants: ids.map((id) => ({
        id,
        source: structuredClone({
          catalog,
          entryParentURL,
          mode: "enforce",
          proof,
        }),
      })),
    })),
  };
}
function identity(profile) {
  return {
    ...profile,
    bindings: profile.bindings.map((b) => ({
      id: b.id,
      model: b.model,
      options: b.options,
      authSourceHash: b.authSourceHash,
      sourceVariants: b.sourceVariants.map((v) => ({
        id: v.id,
        sourceCatalog: v.source.catalog.digest,
        sourceProof: v.source.proof.digest,
        entryParentURL: v.source.entryParentURL,
      })),
    })),
  };
}
function changeCatalog(source, change) {
  const catalog = structuredClone(source.catalog);
  change(catalog);
  source.catalog = rehash(catalog);
  source.proof = rehash({
    ...source.proof,
    catalogDigest: source.catalog.digest,
    node: source.catalog.node,
  });
}
function changeEntry(source) {
  const before = source.entryParentURL;
  source.entryParentURL = before.replace(
    "bootstrap.mjs",
    "other-bootstrap.mjs",
  );
  source.proof = rehash({
    ...source.proof,
    entryParentURL: source.entryParentURL,
    resolutions: source.proof.resolutions.map((r) => ({
      ...r,
      parentURL: r.parentURL === before ? source.entryParentURL : r.parentURL,
    })),
  });
}
function addFile(catalog) {
  catalog.files.push({
    path: join(catalog.packages[0].path, "zz-extra.mjs"),
    kind: "javascript",
    bytes: 0,
    sha256: sha(""),
  });
}
function checkOwned(output, input) {
  if (!output || typeof output !== "object") return;
  assert.notEqual(output, input);
  assert.ok(Object.isFrozen(output));
  assert.equal(Object.isFrozen(input), false);
  for (const key of Object.keys(output)) checkOwned(output[key], input[key]);
}

test("V3 full identity, deterministic hash and raw-profile roundtrips (wrapper is not raw)", () => {
  const input = fixture(),
    snapshot = snapshotGoalNativeSdkProfileV3(input),
    hash = snapshot.profileHash;
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(snapshot), ["profile", "profileHash"]);
  assert.equal(Object.keys(snapshot.profile).length, 9);
  assert.deepEqual(snapshot.profile, input);
  assert.equal(hash, goalWorkflowHash(identity(input)));
  assert.equal(goalNativeSdkProfileV3Hash(structuredClone(input)), hash);
  assert.equal(goalNativeSdkProfileV3Hash(snapshot.profile), hash);
  assert.equal(
    goalNativeSdkProfileV3Hash(JSON.parse(JSON.stringify(snapshot.profile))),
    hash,
  );
  assert.deepEqual(snapshotGoalNativeSdkProfileV3(snapshot.profile), snapshot);
  assert.throws(() => goalNativeSdkProfileV3Hash(snapshot));
  assert.equal(snapshot.profile.baseProfileHash, "1".repeat(64)); // independent, not H3
  assert.notEqual(hash, input.baseProfileHash);
});
test("V3 owns/freezes every retained object without freezing callers; later mutation is inert", () => {
  const input = fixture(),
    snapshot = snapshotGoalNativeSdkProfileV3(input),
    before = structuredClone(snapshot.profile);
  assert.ok(Object.isFrozen(snapshot));
  checkOwned(snapshot.profile, input);
  input.bindings[0].model.cost.input = 9;
  input.bindings[0].options.temperature = 0.75;
  input.bindings[0].sourceVariants[1].source.proof.loads[0].bytes++;
  input.bindings[0].sourceVariants[0].source.catalog.packages[0].name = "later";
  input.limits.wallMs--;
  input.bindings.reverse();
  assert.deepEqual(snapshot.profile, before);
  assert.equal(
    goalNativeSdkProfileV3Hash(snapshot.profile),
    snapshot.profileHash,
  );
  assert.throws(() => {
    snapshot.profile.bindings[0].model.cost.input = 8;
  }, TypeError);
  assert.throws(
    () => snapshot.profile.bindings[0].sourceVariants.pop(),
    TypeError,
  );
});
for (const [bindingIndex, [, , , ids]] of cases.entries())
  for (const [variantIndex, regime] of ids.entries()) {
    test(`V3 commits alternative proof ${bindingIndex}/${regime}, including any later-unselected branch`, () => {
      const profile = fixture(),
        before = goalNativeSdkProfileV3Hash(profile);
      const source =
        profile.bindings[bindingIndex].sourceVariants[variantIndex].source;
      source.proof = rehash({
        ...source.proof,
        resolutions: source.proof.resolutions.map((r) => ({
          ...r,
          conditions: ["import", "node"],
        })),
      });
      assert.notEqual(goalNativeSdkProfileV3Hash(profile), before);
      const projected = identity(fixture());
      projected.bindings[bindingIndex].sourceVariants[
        variantIndex
      ].sourceCatalog = "a".repeat(64);
      assert.notEqual(
        goalWorkflowHash(projected),
        before,
        "each catalog alternative is in I3 too",
      );
    });
  }
test("a consistent changed full catalog/entry changes H3; one-alternative drift never hides in projection", () => {
  const catalogChanged = fixture(),
    hash = goalNativeSdkProfileV3Hash(catalogChanged);
  for (const source of installs(catalogChanged)) changeCatalog(source, addFile);
  assert.notEqual(goalNativeSdkProfileV3Hash(catalogChanged), hash);
  const entryChanged = fixture();
  for (const source of installs(entryChanged)) changeEntry(source);
  assert.notEqual(goalNativeSdkProfileV3Hash(entryChanged), hash);
  const oneChanged = fixture();
  changeCatalog(installs(oneChanged).at(-1), addFile);
  assert.throws(() => goalNativeSdkProfileV3Hash(oneChanged));
});
for (const [name, change] of [
  [
    "base commitment",
    (p) => {
      p.baseProfileHash = "5".repeat(64);
    },
  ],
  [
    "schedule",
    (p) => {
      p.scheduleHash = "6".repeat(64);
    },
  ],
  [
    "bootstrap",
    (p) => {
      p.bootstrapDigest = "7".repeat(64);
    },
  ],
  [
    "subordinate cap",
    (p) => {
      p.maximumRequests = 1;
    },
  ],
  [
    "limits",
    (p) => {
      p.limits.events--;
    },
  ],
  [
    "auth source",
    (p) => {
      p.bindings[0].authSourceHash = "8".repeat(64);
    },
  ],
  [
    "model",
    (p) => {
      p.bindings[1].model.id = "other-metadata";
    },
  ],
  [
    "options",
    (p) => {
      p.bindings[1].options.temperature = 0.25;
    },
  ],
  [
    "binding ID",
    (p) => {
      p.bindings[2].id = "other-binding";
    },
  ],
  [
    "binding order",
    (p) => {
      p.bindings.reverse();
    },
  ],
])
  test(`V3 hash commits ${name}`, () => {
    const profile = fixture(),
      before = goalNativeSdkProfileV3Hash(profile);
    change(profile);
    assert.notEqual(goalNativeSdkProfileV3Hash(profile), before);
  });
for (const bindingIndex of cases.keys())
  for (const field of ["auth", "model", "options"])
    test(`V3 commits shared ${field} for every alternative of binding ${bindingIndex}`, () => {
      const profile = fixture(),
        before = goalNativeSdkProfileV3Hash(profile),
        binding = profile.bindings[bindingIndex];
      if (field === "auth") binding.authSourceHash = "9".repeat(64);
      else if (field === "model") binding.model.id = "other-metadata";
      else binding.options.maxTokens = 128;
      assert.notEqual(goalNativeSdkProfileV3Hash(profile), before);
    });
test("subordinate DATA request/binding bounds accept endpoints, not an assumed remaining budget", () => {
  const profile = fixture();
  for (const maximumRequests of [1, 10000]) {
    profile.maximumRequests = maximumRequests;
    assert.equal(
      snapshotGoalNativeSdkProfileV3(profile).profile.maximumRequests,
      maximumRequests,
    );
  }
  const binding = profile.bindings[3];
  for (const count of [1, 128]) {
    profile.bindings = Array.from({ length: count }, (_, i) => ({
      ...structuredClone(binding),
      id: `data-${i}`,
    }));
    assert.equal(
      snapshotGoalNativeSdkProfileV3(profile).profile.bindings.length,
      count,
    );
  }
});
test("schema, selector and root are committed; unsupported selector is refused, never normalized", () => {
  const profile = fixture(),
    hash = goalNativeSdkProfileV3Hash(profile),
    projected = identity(profile);
  for (const change of [
    { schema: "goal-native-sdk-profile-v2" },
    { sourceSelector: "pi-ai-1.5.2-adapter-predicates-v2" },
    { sdkRoot: profile.sdkRoot + "/other" },
  ]) {
    assert.notEqual(goalWorkflowHash({ ...projected, ...change }), hash);
    assert.throws(() => goalNativeSdkProfileV3Hash({ ...profile, ...change }));
  }
});
test("exact ordered regime coverage for all four APIs; equal alternatives remain separate owned rows", () => {
  const profile = snapshotGoalNativeSdkProfileV3(fixture()).profile;
  assert.deepEqual(
    profile.bindings.map((b) => b.sourceVariants.map((v) => v.id)),
    cases.map((c) => c[3]),
  );
  for (const b of profile.bindings.filter(
    (b) => b.sourceVariants.length === 2,
  )) {
    const [a, other] = b.sourceVariants;
    assert.equal(a.source.proof.digest, other.source.proof.digest);
    assert.deepEqual(a.source, other.source);
    assert.notEqual(a.source, other.source);
    assert.notEqual(a.source.catalog, other.source.catalog);
  }
});
for (const [name, change] of [
  [
    "missing regime",
    (p) => {
      p.bindings[0].sourceVariants.pop();
    },
  ],
  [
    "extra regime",
    (p) => {
      p.bindings[3].sourceVariants.push(
        structuredClone(p.bindings[0].sourceVariants[1]),
      );
    },
  ],
  [
    "duplicate regime",
    (p) => {
      p.bindings[0].sourceVariants[1].id = "api-key-like";
    },
  ],
  [
    "reordered regimes",
    (p) => {
      p.bindings[1].sourceVariants.reverse();
    },
  ],
  [
    "unknown regime",
    (p) => {
      p.bindings[2].sourceVariants[0].id = "actual-key";
    },
  ],
  [
    "regime for wrong API",
    (p) => {
      p.bindings[2].sourceVariants[0].id = "api-key-like";
    },
  ],
])
  test(`V3 refuses ${name}`, () => {
    const profile = fixture();
    change(profile);
    assert.throws(() => goalNativeSdkProfileV3Hash(profile));
  });

for (const [name, change] of [
  [
    "record fallback",
    (p) => {
      const s = installs(p)[0];
      s.mode = "record";
      delete s.proof;
    },
  ],
  [
    "record with proof",
    (p) => {
      installs(p)[0].mode = "record";
    },
  ],
  [
    "missing proof",
    (p) => {
      delete installs(p)[0].proof;
    },
  ],
  [
    "proof not matching digest",
    (p) => {
      installs(p).at(-1).proof.loads[0].bytes++;
    },
  ],
  [
    "catalog not matching digest",
    (p) => {
      installs(p).at(-1).catalog.packages[0].name = "tampered";
    },
  ],
  [
    "different valid catalog across bindings",
    (p) => {
      changeCatalog(installs(p).at(-1), addFile);
    },
  ],
  [
    "different valid entry across alternatives",
    (p) => {
      changeEntry(installs(p)[1]);
    },
  ],
  [
    "proof entry mismatch",
    (p) => {
      installs(p)[0].entryParentURL += "x";
    },
  ],
  [
    "catalog Node mismatch",
    (p) => {
      for (const s of installs(p))
        changeCatalog(s, (c) => {
          c.node.arch = "not-current";
        });
    },
  ],
  [
    "proof Node mismatch",
    (p) => {
      const s = installs(p).at(-1);
      s.proof = rehash({ ...s.proof, node: { ...s.proof.node, v8: "other" } });
    },
  ],
  [
    "root outside catalog namespace",
    (p) => {
      p.sdkRoot += "-not-in-catalog";
    },
  ],
])
  test(`V3 enforce/common namespace refuses ${name}`, () => {
    const profile = fixture();
    change(profile);
    assert.throws(() => goalNativeSdkProfileV3Hash(profile));
  });
for (const [name, change] of [
  [
    "missing top field",
    (p) => {
      delete p.bootstrapDigest;
    },
  ],
  [
    "extra field",
    (p) => {
      p.other = 0;
    },
  ],
  [
    "uppercase digest",
    (p) => {
      p.baseProfileHash = "A".repeat(64);
    },
  ],
  [
    "invalid binding ID",
    (p) => {
      p.bindings[0].id = "not a valid id";
    },
  ],
  [
    "duplicate binding ID",
    (p) => {
      p.bindings[1].id = p.bindings[0].id;
    },
  ],
  [
    "missing auth source",
    (p) => {
      delete p.bindings[0].authSourceHash;
    },
  ],
  [
    "wrong auth digest type",
    (p) => {
      p.bindings[0].authSourceHash = {};
    },
  ],
  [
    "no bindings",
    (p) => {
      p.bindings = [];
    },
  ],
  [
    "129 bindings",
    (p) => {
      p.bindings = Array.from({ length: 129 }, () => p.bindings[0]);
    },
  ],
  [
    "zero requests",
    (p) => {
      p.maximumRequests = 0;
    },
  ],
  [
    "fractional requests",
    (p) => {
      p.maximumRequests = 1.5;
    },
  ],
  [
    "excess requests",
    (p) => {
      p.maximumRequests = 10001;
    },
  ],
  [
    "noncanonical root",
    (p) => {
      p.sdkRoot += "/../other";
    },
  ],
  [
    "relative root",
    (p) => {
      p.sdkRoot = "./relative";
    },
  ],
  [
    "trailing slash root",
    (p) => {
      p.sdkRoot += "/";
    },
  ],
  [
    "fractional limit",
    (p) => {
      p.limits.events = 1.5;
    },
  ],
  [
    "negative zero limit",
    (p) => {
      p.limits.events = -0;
    },
  ],
  [
    "limit beyond ceiling",
    (p) => {
      p.limits.wallMs = 3600001;
    },
  ],
  [
    "operation beyond wall",
    (p) => {
      p.limits.wallMs = 1;
    },
  ],
  [
    "retry",
    (p) => {
      p.bindings[0].options.maxRetries = 1;
    },
  ],
  [
    "alternate transport",
    (p) => {
      p.bindings[0].options.transport = "auto";
    },
  ],
  [
    "alternate endpoint",
    (p) => {
      p.bindings[0].model.baseUrl += "/";
    },
  ],
  [
    "cost NaN",
    (p) => {
      p.bindings[0].model.cost.input = NaN;
    },
  ],
  [
    "cost infinity",
    (p) => {
      p.bindings[0].model.cost.input = Infinity;
    },
  ],
  [
    "temperature infinity",
    (p) => {
      p.bindings[0].options.temperature = -Infinity;
    },
  ],
  [
    "undefined option",
    (p) => {
      p.bindings[0].options.temperature = undefined;
    },
  ],
  [
    "source nonfinite",
    (p) => {
      installs(p)[0].catalog.files[0].bytes = NaN;
    },
  ],
  [
    "function",
    (p) => {
      p.bindings[0].model.cost.input = () => 1;
    },
  ],
  [
    "bigint",
    (p) => {
      p.maximumRequests = 1n;
    },
  ],
])
  test(`V3 strict DTO refuses ${name}`, () => {
    const profile = fixture();
    change(profile);
    assert.throws(() => goalNativeSdkProfileV3Hash(profile));
  });
for (const field of [
  "selectedVariant",
  "selectedSource",
  "actualCredentialKind",
  "apiKey",
  "credential",
  "callback",
  "handle",
])
  test(`V3 accepts no ${field} at profile/binding/variant/source boundaries`, () => {
    for (const pick of [
      (p) => p,
      (p) => p.bindings[0],
      (p) => p.bindings[0].sourceVariants[0],
      (p) => installs(p)[0],
    ]) {
      const profile = fixture();
      pick(profile)[field] = "inert-unaccepted-data";
      assert.throws(() => goalNativeSdkProfileV3Hash(profile));
    }
  });

for (const kind of ["Map", "Set"])
  test(`V3 refuses internal-slot ${kind} masquerading as compat DATA without hidden getter effects`, () => {
    let effects = 0;
    const payload = Object.defineProperty({}, "trip", { enumerable: true, get() {
      effects++;
      throw new Error("unchecked native-clone traversal");
    } });
    const hidden = kind === "Map" ? new Map([["hidden", payload]]) : new Set([payload]);
    Object.setPrototypeOf(hidden, Object.prototype);
    const profile = fixture();
    profile.bindings[0].model.compat = hidden;
    assert.throws(() => snapshotGoalNativeSdkProfileV3(profile));
    assert.equal(effects, 0);
  });
for (const kind of ["Map", "Set"])
  test(`V3 rejects oversized hidden ${kind} entries, not a native-clone heap-cap claim`, () => {
    const beyondRequestFrame = "x".repeat(256 * 1024 + 1);
    const hidden = kind === "Map" ? new Map([["hidden", beyondRequestFrame]]) : new Set([beyondRequestFrame]);
    Object.setPrototypeOf(hidden, Object.prototype);
    const profile = fixture();
    profile.bindings[0].model.compat = hidden;
    assert.throws(() => snapshotGoalNativeSdkProfileV3(profile));
  });
test("V3 request ownership uses only the validated DTO view, never raw native cloning", () => {
  const source = readFileSync(new URL("../../src/goal-execution-sdk-profile-v3.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /structuredClone\(/);
  assert.match(source, /const checked = validateGoalSdkRequest\(template\)/);
  assert.match(source, /ownCheckedRequestData\(template, checked\)/);
  assert.match(source, /types.isMap\(raw\)/);
  assert.match(source, /types.isSet\(raw\)/);
});
test("deep getters, proxies and coercion hooks refuse with ZERO user effects", () => {
  let effects = 0;
  const getter = (object, key) =>
    Object.defineProperty(object, key, {
      enumerable: true,
      configurable: true,
      get() {
        effects++;
        throw Error("must not run");
      },
    });
  const proxy = (object) =>
    new Proxy(object, {
      get() {
        effects++;
        throw Error();
      },
      ownKeys() {
        effects++;
        throw Error();
      },
      getPrototypeOf() {
        effects++;
        throw Error();
      },
      getOwnPropertyDescriptor() {
        effects++;
        throw Error();
      },
    });
  for (const change of [
    (p) => getter(p, "sdkRoot"),
    (p) => getter(p.bindings, "0"),
    (p) => getter(p.bindings[0], "authSourceHash"),
    (p) => getter(p.bindings[0].sourceVariants, "1"),
    (p) => getter(p.bindings[0].sourceVariants[0], "id"),
    (p) => getter(p.bindings[0].model.cost, "input"),
    (p) => getter(installs(p).at(-1).catalog.files[0], "bytes"),
    (p) => getter(installs(p).at(-1).catalog.node, "version"),
    (p) => getter(installs(p).at(-1).proof.resolutions[0].conditions, "0"),
    (p) => getter(installs(p).at(-1).proof.resolutions[0].attributes, "key"),
    (p) => getter(installs(p).at(-1).proof.loads[0], "bytes"),
    (p) => {
      p.bindings = proxy(p.bindings);
    },
    (p) => {
      p.bindings[0].sourceVariants = proxy(p.bindings[0].sourceVariants);
    },
    (p) => {
      installs(p).at(-1).catalog.files = proxy(
        installs(p).at(-1).catalog.files,
      );
    },
    (p) => {
      installs(p).at(-1).proof = proxy(installs(p).at(-1).proof);
    },
    (p) => {
      installs(p).at(-1).proof.resolutions[0].attributes = proxy({});
    },
    (p) => {
      p.bindings[0].model.cost.input = {
        [Symbol.toPrimitive]() {
          effects++;
          return 1;
        },
      };
    },
    (p) => {
      p.bindings[0].model.toJSON = () => {
        effects++;
        return {};
      };
    },
  ]) {
    const profile = fixture();
    change(profile);
    assert.throws(() => goalNativeSdkProfileV3Hash(profile));
  }
  assert.throws(() => goalNativeSdkProfileV3Hash(proxy(fixture())));
  assert.equal(effects, 0);
});
test("sparse, extended, hidden, symbol and custom-prototype DTOs refuse throughout", () => {
  for (const change of [
    (p) => {
      delete p.bindings[0];
    },
    (p) => {
      delete p.bindings[0].sourceVariants[1];
    },
    (p) => {
      delete p.bindings[0].model.input[0];
    },
    (p) => {
      delete installs(p)[0].catalog.files[0];
    },
    (p) => {
      delete installs(p)[0].proof.loads[0];
    },
    (p) => {
      delete installs(p)[0].proof.resolutions[0].conditions[0];
    },
    (p) => {
      p.bindings.extra = 1;
    },
    (p) => {
      installs(p)[0].catalog.files.extra = 1;
    },
    (p) => {
      p.bindings[0].sourceVariants[Symbol("extra")] = 1;
    },
    (p) => {
      p.bindings[0].model[Symbol("extra")] = 1;
    },
    (p) =>
      Object.defineProperty(installs(p)[0].catalog.files, "0", {
        enumerable: false,
      }),
    (p) => Object.defineProperty(p, "sdkRoot", { enumerable: false }),
    (p) => Object.setPrototypeOf(p, { custom: true }),
    (p) => Object.setPrototypeOf(p.bindings, null),
    (p) => Object.setPrototypeOf(installs(p)[0].catalog.node, { custom: true }),
    (p) =>
      Object.setPrototypeOf(installs(p)[0].proof.resolutions[0].attributes, {
        custom: true,
      }),
  ]) {
    const profile = fixture();
    change(profile);
    assert.throws(() => goalNativeSdkProfileV3Hash(profile));
  }
  const ordinary = fixture();
  Object.setPrototypeOf(ordinary, null);
  assert.equal(
    goalNativeSdkProfileV3Hash(ordinary),
    goalNativeSdkProfileV3Hash(fixture()),
  );
});
test("finite fractional SDK DATA and signed zero are retained, never authority-schema relaxation", () => {
  const profile = fixture();
  profile.bindings[0].model.cost.input = 0.125;
  profile.bindings[0].model.cost.cacheRead = -0;
  profile.bindings[0].model.cost.tiers = [
    {
      input: 0.25,
      output: 1.5,
      cacheRead: -0,
      cacheWrite: 0.125,
      inputTokensAbove: 1000,
    },
  ];
  profile.bindings[0].options.temperature = -0;
  const snapshot = snapshotGoalNativeSdkProfileV3(profile),
    binding = snapshot.profile.bindings[0];
  assert.equal(binding.model.cost.input, 0.125);
  assert.equal(binding.model.cost.tiers[0].output, 1.5);
  assert.ok(Object.is(binding.model.cost.cacheRead, -0));
  assert.ok(Object.is(binding.model.cost.tiers[0].cacheRead, -0));
  assert.ok(Object.is(binding.options.temperature, -0));
  assert.equal(
    goalNativeSdkProfileV3Hash(snapshot.profile),
    snapshot.profileHash,
  );
  assert.equal(snapshot.profileHash, goalWorkflowHash(identity(profile)));
  assert.throws(() => goalJson({ value: 0.125 }));
  assert.throws(() => goalJson({ value: -0 }));
});
test("large complete source DATA bypasses small Goal/SDK-frame codecs without broadening them", () => {
  const input = fixture(5000);
  assert.throws(
    () => goalWorkflowJson(input),
    /complexity|byte limit|sparse\/extended/,
  );
  const { profile, profileHash } = snapshotGoalNativeSdkProfileV3(input);
  for (const source of installs(profile)) {
    assert.equal(source.catalog.files.length, 5002);
    assert.ok(Object.isFrozen(source.catalog.files.at(-1)));
  }
  assert.equal(profileHash, goalWorkflowHash(identity(profile)));
  assert.equal(goalNativeSdkProfileV3Hash(profile), profileHash);
  assert.throws(() => goalJson({ count: 1.5 }));
});
test("legacy V2 hash identity remains exactly its single-source formula, with no implicit V3 upgrade", () => {
  const v3 = fixture();
  const { schema: _schema, sourceSelector: _selector, ...header } = v3;
  const legacy = {
    ...header,
    bindings: v3.bindings.map(({ sourceVariants, ...binding }) => ({
      ...binding,
      source: sourceVariants[0].source,
    })),
  };
  const projected = {
    ...legacy,
    schema: "goal-native-sdk-profile-v2",
    bindings: legacy.bindings.map((b) => ({
      id: b.id,
      model: b.model,
      options: b.options,
      authSourceHash: b.authSourceHash,
      sourceCatalog: b.source.catalog.digest,
      sourceProof: b.source.proof.digest,
      entryParentURL: b.source.entryParentURL,
    })),
  };
  const hash = goalNativeSdkProfileHash(legacy);
  assert.equal(hash, goalWorkflowHash(projected));
  assert.notEqual(hash, goalNativeSdkProfileV3Hash(v3));
  snapshotGoalNativeSdkProfileV3(v3);
  assert.equal(goalNativeSdkProfileHash(legacy), hash);
  assert.throws(() => goalNativeSdkProfileHash(v3));
  assert.throws(() => goalNativeSdkProfileV3Hash(legacy));
});
