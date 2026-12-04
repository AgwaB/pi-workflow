import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// H1: the owner-local initial SDK lane location is configuration, never a tracked
// home path. Unconfigured/invalid/foreign config refuses (fail-closed).
const source = pathToFileURL(resolve(".tmp/unit/goal-initial-sdk-source.js")).href;
const probe = `const m = await import(${JSON.stringify(source)});
const out = { pkg: m.INITIAL_SDK_PACKAGE, node: m.INITIAL_SDK_NODE, configured: m.initialSdkLaneConfigured(), refusals: [] };
for (const [name, fn] of [["source", () => m.assertInitialSdkSourceCurrent()],
  ["host", () => m.assertInitialSdkHostSourceCurrent(m.INITIAL_SDK_PACKAGE + "/node_modules/@earendil-works/pi-ai", "1.5.2")]]) {
  try { fn(); out.refusals.push(name + ":accepted"); } catch (e) { out.refusals.push(name + ":" + e.message); }
}
console.log(JSON.stringify(out));`;
function run(config) {
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", probe],
    { env: { ...process.env, PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG: config }, encoding: "utf8" }));
}
const refused = ["source:Goal initial SDK source unavailable or changed", "host:Goal initial SDK source unavailable or changed"];

test("unconfigured, relative or missing config yields no location and refuses", () => {
  for (const config of ["", "relative/config.json", "/nonexistent/goal-initial-sdk.json"]) {
    const out = run(config);
    assert.deepEqual([out.pkg, out.node, out.configured], ["", "", false], config);
    assert.deepEqual(out.refusals, refused, config);
  }
});

test("foreign configured package is still refused by the pinned manifest; unsafe config files are ignored", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "isdk-cfg-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "package"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ sdkPackage: join(dir, "package"), node: process.execPath }), { mode: 0o644 });
  const out = run(config);
  assert.equal(out.pkg, join(dir, "package"));
  assert.equal(out.configured, true);
  assert.equal(out.refusals.length, 2);
  for (const refusal of out.refusals) assert.match(refusal, /^(source|host):(Goal initial SDK source unavailable or changed|ENOENT)/);
  chmodSync(config, 0o666);
  assert.equal(run(config).configured, false, "group/world-writable config ignored");
  chmodSync(config, 0o644);
  const link = join(dir, "link.json"); symlinkSync(config, link);
  assert.equal(run(link).configured, false, "symlinked config ignored");
  writeFileSync(config, JSON.stringify({ sdkPackage: "relative/package", node: process.execPath }));
  assert.equal(run(config).configured, false, "relative sdkPackage ignored");
});

test("shipped initial SDK sources contain no local home path literal", () => {
  for (const file of ["src/goal-initial-sdk-source.ts", "src/goal-initial-sdk-bootstrap.ts", "tools/release/goal-initial-sdk-native-composition.mjs"])
    assert.doesNotMatch(readFileSync(file, "utf8"), /\/Users\/[A-Za-z0-9._-]+\//, file);
});
