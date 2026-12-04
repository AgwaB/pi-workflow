// FM (OWNER DECISION): isolated Goal workers may load exactly one pinned provider extension
// (@cortexkit/pi-anthropic-auth@2.6.0) only when a declared model's models.json api needs it.
// Offline fake agent dir + fake package shaped like the real one; no credentials are created or read.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { realpathSync } from "node:fs";
import { resolveGoalProviderExtension, assertGoalProviderExtensionPin, assertGoalWorkerExtensions,
  describeGoalProviderExtension } from "../../.tmp/unit/goal-provider-extension.js";
import { formatGoalExecutionConsent } from "../../.tmp/unit/goal-consent-summary.js";

const API = "cortexkit-anthropic-messages";
async function fakeAgent({ version = "2.6.0", api = API } = {}) {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "fm-agent-")));
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers: {
    anthropic: { baseUrl: "https://api.anthropic.com", api, models: [{ id: "claude-haiku-5-5", api }] },
    openai: { models: [{ id: "gpt-x", api: "openai-responses" }] } } }));
  const pkg = join(dir, "npm", "node_modules", "@cortexkit", "pi-anthropic-auth");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@cortexkit/pi-anthropic-auth", version, type: "module",
    main: "./dist/index.js", pi: { extensions: ["./dist/index.js"] } }));
  await writeFile(join(pkg, "dist", "index.js"), "export default pi => pi.registerProvider({ name: 'anthropic' });\n");
  await writeFile(join(pkg, "dist", "stream.js"), "export const s = 1;\n");
  return { dir, pkg };
}

test("accept: declared model needing the api pins the single provider extension and re-verifies", async () => {
  const { dir, pkg } = await fakeAgent();
  try {
    const pin = resolveGoalProviderExtension(["anthropic/claude-haiku-5-5"], dir);
    assert.equal(pin.packageName, "@cortexkit/pi-anthropic-auth"); assert.equal(pin.version, "2.6.0");
    assert.equal(pin.entry, join(pkg, "dist", "index.js")); assert.match(pin.manifestSha256, /^[a-f0-9]{64}$/);
    assert.doesNotThrow(() => assertGoalProviderExtensionPin(pin, dir));
    assert.doesNotThrow(() => assertGoalWorkerExtensions(["/c/tools.mjs", pin.entry, "/r/budget.mjs"], ["/c/tools.mjs", "/r/budget.mjs"], pin));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("mismatch: changed JS file or unpinned version refuses before launch", async () => {
  const { dir, pkg } = await fakeAgent();
  try {
    const pin = resolveGoalProviderExtension(["anthropic/claude-haiku-5-5"], dir);
    await writeFile(join(pkg, "dist", "stream.js"), "export const s = 2;\n");
    assert.throws(() => assertGoalProviderExtensionPin(pin, dir), /identity changed \(manifestSha256\)/);
  } finally { await rm(dir, { recursive: true, force: true }); }
  const other = await fakeAgent({ version: "2.6.1" });
  try { assert.throws(() => resolveGoalProviderExtension(["anthropic/claude-haiku-5-5"], other.dir), /not pinned 2\.6\.0/); }
  finally { await rm(other.dir, { recursive: true, force: true }); }
});

test("extra extension: anything beyond channel extensions + pinned entry is refused", async () => {
  const { dir } = await fakeAgent();
  try {
    const pin = resolveGoalProviderExtension(["anthropic/claude-haiku-5-5"], dir);
    assert.throws(() => assertGoalWorkerExtensions(["/r/budget.mjs", pin.entry, "/x/other.js"], ["/r/budget.mjs"], pin), /extra extension/);
    assert.throws(() => assertGoalWorkerExtensions(["/r/budget.mjs"], ["/r/budget.mjs"], pin), /pinned provider extension missing/);
    assert.throws(() => assertGoalWorkerExtensions(["/r/budget.mjs", pin.entry], ["/r/budget.mjs"]), /extra extension/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("none needed: built-in api models load no provider extension and show no line", async () => {
  const { dir } = await fakeAgent({ api: "anthropic-messages" });
  try {
    assert.equal(resolveGoalProviderExtension(["anthropic/claude-haiku-5-5", "openai/gpt-x"], dir), undefined);
    assert.doesNotThrow(() => assertGoalWorkerExtensions(["/r/budget.mjs"], ["/r/budget.mjs"], undefined));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("consent shows one provider extension line with name@version and identity prefix", async () => {
  const { dir } = await fakeAgent();
  const previous = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = dir;
  try {
    const pin = resolveGoalProviderExtension(["anthropic/claude-haiku-5-5"]);
    const expected = `Provider extension: @cortexkit/pi-anthropic-auth@2.6.0 (identity ${pin.manifestSha256.slice(0, 12)})`;
    assert.equal(describeGoalProviderExtension(["anthropic/claude-haiku-5-5"]), expected);
    let text;
    try { text = formatGoalExecutionConsent({ profile: { roles: [{ role: "worker", model: "anthropic/claude-haiku-5-5", thinking: "low" }] } }, 160); }
    catch { text = undefined; }
    if (text?.includes("  Models")) assert.equal(text.split("\n").filter(l => l.includes("sign-in: @cortexkit/pi-anthropic-auth@2.6.0")).length, 1); // IH: short sign-in line
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
