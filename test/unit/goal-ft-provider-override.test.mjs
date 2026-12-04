// FT: the required provider extension is the one that registers/overrides the declared model's
// provider in the host's ACTUAL registry (observed at Goal preparation), not only models.json apis.
// Offline: fake agent dir + fake package + fake registry; no credentials, network or model calls.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveGoalProviderExtension, assertGoalProviderExtensionPin, assertGoalWorkerExtensions,
  describeGoalProviderExtension, observeGoalHostProviderRegistry, recordGoalHostProviderRegistry,
  setGoalHostProviderObservation } from "../../.tmp/unit/goal-provider-extension.js";
import { formatGoalExecutionConsent } from "../../.tmp/unit/goal-consent-summary.js";

const API = "cortexkit-anthropic-messages";
const OPUS = "anthropic/claude-opus-5-5";
async function fakeAgent({ version = "2.6.0" } = {}) {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "ft-agent-")));
  // Owner shape: only haiku declared with the cortexkit api; opus is NOT in models.json.
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers: {
    anthropic: { models: [{ id: "claude-haiku-5-5", api: API }] } } }));
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version, type: "module",
    pi: { extensions: ["./dist/index.js"] } }));
  await writeFile(join(pkg, "dist", "index.js"), "export default pi => pi.registerProvider({ id: 'anthropic' });\n");
  return { dir, pkg };
}
// Mirrors pi-coding-agent ModelRegistry: getAll() + getRegisteredProviderIds() (extension registrations).
const registry = (models, registered) => ({ getAll: () => models, getRegisteredProviderIds: () => registered });
const overridden = registry([{ provider: "anthropic", id: "claude-opus-5-5", api: API },
  { provider: "anthropic", id: "claude-haiku-5-5", api: API }, { provider: "openai", id: "gpt-x", api: "openai-responses" }], ["anthropic"]);
const nativeOnly = registry([{ provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages" }], []);

test("provider-level override: opus absent from models.json still requires the pinned extension", async () => {
  const { dir, pkg } = await fakeAgent();
  try {
    const observation = observeGoalHostProviderRegistry(overridden);
    assert.deepEqual(observation.overridden, { anthropic: [API] });
    const pin = resolveGoalProviderExtension([OPUS], dir, observation);
    assert.equal(`${pin.packageName}@${pin.version}`, "@cortexkit/pi-anthropic-auth@2.6.0");
    assert.equal(pin.entry, join(pkg, "dist", "index.js"));
    assert.doesNotThrow(() => assertGoalProviderExtensionPin(pin, dir));
    // Same provider extension even when the host registry lists the model under a builtin api.
    const mixed = observeGoalHostProviderRegistry(registry([{ provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages" },
      { provider: "anthropic", id: "x", api: API }], ["anthropic"]));
    assert.equal(resolveGoalProviderExtension([OPUS], dir, mixed).manifestSha256, pin.manifestSha256);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("native provider without override requires none", async () => {
  const { dir } = await fakeAgent();
  try {
    assert.equal(resolveGoalProviderExtension([OPUS, "openai/gpt-x"], dir, observeGoalHostProviderRegistry(nativeOnly)), undefined);
    assert.doesNotThrow(() => assertGoalWorkerExtensions(["/r/budget.mjs"], ["/r/budget.mjs"], undefined));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("mismatch, unapproved override and extra extension are still refused", async () => {
  const other = await fakeAgent({ version: "2.6.1" });
  try { assert.throws(() => resolveGoalProviderExtension([OPUS], other.dir, observeGoalHostProviderRegistry(overridden)), /not pinned 2\.6\.0/); }
  finally { await rm(other.dir, { recursive: true, force: true }); }
  const { dir, pkg } = await fakeAgent();
  try {
    const unapproved = observeGoalHostProviderRegistry(registry([{ provider: "anthropic", id: "claude-opus-5-5", api: "x-custom" }], ["anthropic"]));
    assert.throws(() => resolveGoalProviderExtension([OPUS], dir, unapproved), /registered by an extension with no owner-approved pin/);
    const pin = resolveGoalProviderExtension([OPUS], dir, observeGoalHostProviderRegistry(overridden));
    await writeFile(join(pkg, "dist", "index.js"), "export default () => {};\n");
    assert.throws(() => assertGoalProviderExtensionPin(pin, dir), /identity changed \(manifestSha256\)/);
    assert.throws(() => assertGoalWorkerExtensions(["/r/budget.mjs", pin.entry, "/x/other.js"], ["/r/budget.mjs"], pin), /extra extension/);
    assert.throws(() => assertGoalWorkerExtensions(["/r/budget.mjs"], ["/r/budget.mjs"], pin), /pinned provider extension missing/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("consent line lists the extension for an opus role once the host registry is recorded", async () => {
  const { dir } = await fakeAgent();
  const previous = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = dir;
  try {
    setGoalHostProviderObservation(undefined);
    assert.equal(describeGoalProviderExtension([OPUS]), undefined); // models.json alone: the smoke failure
    recordGoalHostProviderRegistry(overridden);
    const pin = resolveGoalProviderExtension([OPUS]);
    const expected = `Provider extension: @cortexkit/pi-anthropic-auth@2.6.0 (identity ${pin.manifestSha256.slice(0, 12)})`;
    assert.equal(describeGoalProviderExtension([OPUS]), expected);
    const text = formatGoalExecutionConsent({ request: "Fix CSV.", generationLimit: 10,
      definition: { name: "csv", goal: { objective: "Fix quotes.",
        criteria: [{ id: "r", verifier: { kind: "model-rubric", config: { rubric: { statement: "ok" } } } }],
        authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ["read", "verify"] }, limits: { requests: 3 } } },
      profile: { roles: [{ role: "planning", model: OPUS, thinking: "medium" }] },
      exclusions: ["deployment", "credentials"] }, 400);
    assert.equal(text.split("\n").filter(line => line.includes(`sign-in: @cortexkit/pi-anthropic-auth@2.6.0 (${pin.manifestSha256.slice(0, 12)})`)).length, 1, text); // IH
    recordGoalHostProviderRegistry(nativeOnly);
    assert.equal(describeGoalProviderExtension([OPUS]), undefined);
  } finally {
    setGoalHostProviderObservation(undefined);
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
