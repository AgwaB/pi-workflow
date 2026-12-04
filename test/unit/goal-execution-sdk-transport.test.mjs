import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
    mkdirSync,
    mkdtempSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
    goalNativeSdkProfileHash,
    openWorkflowGoalSdkTransport,
} from "../../.tmp/unit/goal-execution-sdk-transport.js";
import { captureGoalSdkSourceCatalog } from "../../.tmp/unit/goal-execution-sdk-source.js";
import { GOAL_SDK_DEFAULT_LIMITS } from "../../.tmp/unit/goal-execution-sdk-realm.js";
import { goalWorkflowHash } from "../../.tmp/unit/goal-json.js";

// Pure profile metadata and NEGATIVE authority checks only. No affirmative paid
// decisions, fake original UI/peer, credentials, SDK execution or network.
const rehash = ({ digest: _old, ...body }) => ({
    ...body,
    digest: createHash("sha256").update(JSON.stringify(body)).digest("hex"),
});
function fixture(t) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "gx-sdk-profile-"))),
        sdkRoot = join(root, "sdk");
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(sdkRoot);
    writeFileSync(
        join(sdkRoot, "package.json"),
        '{"name":"metadata-only","version":"1.0.0","type":"module"}',
    );
    writeFileSync(join(sdkRoot, "index.mjs"), "// never evaluated\n");
    const catalog = captureGoalSdkSourceCatalog({ packageRoots: [sdkRoot] }),
        file = catalog.files.find((file) => file.path.endsWith("/index.mjs"));
    const entryParentURL = pathToFileURL(join(root, "bootstrap.mjs")).href,
        url = pathToFileURL(file.path).href;
    const proof = rehash({
        schema: "goal-sdk-source-proof-v1",
        catalogDigest: catalog.digest,
        node: catalog.node,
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
        loads: [
            { url, format: "module", sha256: file.sha256, bytes: file.bytes },
        ],
    });
    return {
        baseProfileHash: "1".repeat(64),
        scheduleHash: "2".repeat(64),
        bootstrapDigest: "3".repeat(64),
        sdkRoot,
        maximumRequests: 2,
        limits: { ...GOAL_SDK_DEFAULT_LIMITS },
        bindings: [
            {
                id: "anthropic-low",
                model: {
                    id: "claude-metadata-only",
                    name: "METADATA ONLY",
                    api: "anthropic-messages",
                    provider: "anthropic",
                    baseUrl: "https://api.anthropic.com",
                    reasoning: true,
                    input: ["text"],
                    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
                    contextWindow: 32768,
                    maxTokens: 4096,
                },
                options: {
                    maxTokens: 512,
                    reasoning: "low",
                    maxRetries: 0,
                    transport: "sse",
                    disableContinuation: true,
                    cacheRetention: "none",
                },
                authSourceHash: goalWorkflowHash({
                    schema: "sdk-request-auth-provenance/v1",
                    source: "stock-builtin",
                    overlays: "none",
                    providerId: "anthropic",
                    modelId: "claude-metadata-only",
                    epoch: 0,
                }),
                source: { catalog, entryParentURL, mode: "enforce", proof },
            },
        ],
    };
}
test("native SDK profile hash is deterministic DATA, never financial authority", (t) => {
    const profile = fixture(t),
        hash = goalNativeSdkProfileHash(profile);
    assert.match(hash, /^[a-f0-9]{64}$/);
    assert.equal(goalNativeSdkProfileHash(structuredClone(profile)), hash);
    const {
        baseProfileHash,
        scheduleHash,
        bootstrapDigest,
        sdkRoot,
        maximumRequests,
        limits,
    } = profile;
    const identity = {
        schema: "goal-native-sdk-profile-v2",
        baseProfileHash,
        scheduleHash,
        bootstrapDigest,
        sdkRoot,
        maximumRequests,
        limits,
        bindings: profile.bindings.map((b) => ({
            id: b.id,
            model: b.model,
            options: b.options,
            authSourceHash: b.authSourceHash,
            sourceCatalog: b.source.catalog.digest,
            sourceProof: b.source.proof.digest,
            entryParentURL: b.source.entryParentURL,
        })),
    };
    assert.equal(hash, goalWorkflowHash(identity));
    assert.notEqual(
        hash,
        goalWorkflowHash({ ...identity, schema: "goal-native-sdk-profile-v1" }),
    );
});
for (const [name, change] of [
    [
        "auth source",
        (p) => {
            p.bindings[0].authSourceHash = "a".repeat(64);
        },
    ],
    [
        "schedule",
        (p) => {
            p.scheduleHash = "4".repeat(64);
        },
    ],
    [
        "bootstrap",
        (p) => {
            p.bootstrapDigest = "5".repeat(64);
        },
    ],
    [
        "subordinate request cap",
        (p) => {
            p.maximumRequests = 1;
        },
    ],
    [
        "effort",
        (p) => {
            p.bindings[0].options.reasoning = "high";
        },
    ],
    [
        "model",
        (p) => {
            p.bindings[0].model.id = "claude-another-metadata-model";
        },
    ],
    [
        "fixed output hint",
        (p) => {
            p.bindings[0].options.maxTokens = 256;
        },
    ],
    [
        "original proof",
        (p) => {
            const b = p.bindings[0];
            b.source.proof = rehash({
                ...b.source.proof,
                resolutions: b.source.proof.resolutions.map((r) => ({
                    ...r,
                    conditions: ["import", "node"],
                })),
            });
        },
    ],
])
    test(`native SDK profile commitment binds ${name}`, (t) => {
        const profile = fixture(t),
            old = goalNativeSdkProfileHash(profile);
        change(profile);
        assert.notEqual(goalNativeSdkProfileHash(profile), old);
    });
for (const [name, change] of [
    [
        "missing auth source hash",
        (p) => {
            delete p.bindings[0].authSourceHash;
        },
    ],
    [
        "undefined auth source hash",
        (p) => {
            p.bindings[0].authSourceHash = undefined;
        },
    ],
    [
        "short auth source hash",
        (p) => {
            p.bindings[0].authSourceHash = "a".repeat(63);
        },
    ],
    [
        "uppercase auth source hash",
        (p) => {
            p.bindings[0].authSourceHash = "A".repeat(64);
        },
    ],
    [
        "object auth source hash",
        (p) => {
            p.bindings[0].authSourceHash = { hash: "a".repeat(64) };
        },
    ],
    [
        "record-mode fallback",
        (p) => {
            delete p.bindings[0].source.proof;
            p.bindings[0].source.mode = "record";
        },
    ],
    [
        "duplicate binding",
        (p) => {
            p.bindings.push(structuredClone(p.bindings[0]));
        },
    ],
    [
        "SDK retry",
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
            p.bindings[0].model.baseUrl = "https://example.invalid";
        },
    ],
])
    test(`native SDK profile refuses ${name}`, (t) => {
        const profile = fixture(t);
        change(profile);
        assert.throws(() => goalNativeSdkProfileHash(profile));
    });
for (const [name, change] of [
    [
        "fractional cost",
        (p) => {
            p.bindings[0].model.cost.input = 0.25;
        },
    ],
    [
        "fractional temperature",
        (p) => {
            p.bindings[0].options.temperature = 0.5;
        },
    ],
])
    test(`native SDK profile accepts and commits ${name}`, (t) => {
        const profile = fixture(t),
            old = goalNativeSdkProfileHash(profile);
        change(profile);
        const changed = goalNativeSdkProfileHash(profile);
        assert.notEqual(changed, old);
        assert.equal(
            goalNativeSdkProfileHash(structuredClone(profile)),
            changed,
        );
    });
test("native SDK profile rejects getters and proxies before executing them", (t) => {
    const profile = fixture(t);
    let effects = 0;
    const getter = structuredClone(profile);
    Object.defineProperty(getter, "sdkRoot", {
        enumerable: true,
        get() {
            effects++;
            return profile.sdkRoot;
        },
    });
    const arrayGetter = structuredClone(profile);
    Object.defineProperty(arrayGetter.bindings, "0", {
        enumerable: true,
        get() {
            effects++;
            return profile.bindings[0];
        },
    });
    const proxy = new Proxy(profile, {
        getPrototypeOf() {
            effects++;
            return Object.prototype;
        },
        ownKeys() {
            effects++;
            return [];
        },
    });
    for (const value of [getter, arrayGetter, proxy])
        assert.throws(() => goalNativeSdkProfileHash(value));
    const hashGetter = structuredClone(profile);
    Object.defineProperty(hashGetter.bindings[0], "authSourceHash", {
        enumerable: true,
        get() {
            effects++;
            return "a".repeat(64);
        },
    });
    assert.throws(() => goalNativeSdkProfileHash(hashGetter));
    assert.equal(effects, 0);
});
test("native SDK transport: serialized/copy handles cannot reach profile, auth or physical ports", async () => {
    let reads = 0;
    for (const capture of [
        {},
        JSON.parse("{}"),
        Object.freeze({ schema: "goal-execution-capture/v1" }),
    ]) {
        const input = {
            lifetime: {},
            grant: {},
            capture,
            operationId: "negative-only",
            evidenceRoot: "/unopened",
            socketPath: "/unopened/socket",
            attemptKey: "unopened",
            get profile() {
                reads++;
                throw new Error(
                    "must not inspect profile before original authority",
                );
            },
            get credential() {
                reads++;
                throw new Error(
                    "must not retrieve credential before original authority",
                );
            },
            get publishCoverage() {
                reads++;
                throw new Error("must not open budget transport");
            },
        };
        await assert.rejects(openWorkflowGoalSdkTransport(input));
    }
    assert.equal(reads, 0);
});
