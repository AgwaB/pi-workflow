import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { assertMemoryStartupEnvironment, assertSdkInertModelState, parseMemoryStartupArguments } from "../../tools/release/qualify-goal-sdk-memory-startup.mjs";

// Pure tool boundary only: no SDK import/session/auth backend/Goal execution.
const emptyEnvironment = { PATH: "/usr/bin:/bin", HOME: "/var/empty", PI_OFFLINE: "1", LANG: "C", LC_ALL: "C" };

test("memory startup tool accepts only explicit core/print and absolute SDK source root", () => {
  for (const mode of ["core", "print"])
    assert.deepEqual(parseMemoryStartupArguments(["--mode", mode, "--sdk-root", "/sdk"]), { sdkRoot: "/sdk", mode });
});

test("memory startup tool refuses omitted, duplicate, relative, unsupported and dangling arguments", () => {
  for (const args of [[], ["--sdk-root", "/sdk"], ["--mode", "core"],
    ["--sdk-root", "/sdk", "--mode", "core", "--mode", "print"],
    ["--sdk-root", "sdk", "--mode", "core"],
    ["--sdk-root", "/sdk", "--mode", "paid"],
    ["--sdk-root", "/sdk", "--mode", "core", "--fixture-auth"],
    ["--sdk-root", "/sdk", "--mode", "core", "dangling"]])
    assert.throws(() => parseMemoryStartupArguments(args), /Expected exactly/);
});

test("source: only inert Darwin CF metadata is discarded before the unchanged strict environment guard", () => {
  const source = readFileSync(new URL("../../tools/release/qualify-goal-sdk-memory-startup.mjs", import.meta.url), "utf8");
  const entry = source.slice(source.indexOf("export async function qualifyMemoryStartup(args) {"));
  const discard = "if (process.platform === \"darwin\") delete process.env.__CF_USER_TEXT_ENCODING;";
  assert.ok(entry.indexOf(discard) >= 0);
  assert.ok(entry.indexOf(discard) < entry.indexOf("assertMemoryStartupEnvironment(process.env)"));
  assert.deepEqual([...source.matchAll(/delete process\.env\.([A-Z_]+)/g)].map(match => match[1]), ["__CF_USER_TEXT_ENCODING"]);
  assert.throws(() => assertMemoryStartupEnvironment({ ...emptyEnvironment, __CF_USER_TEXT_ENCODING: "SYNTHETIC_OS_METADATA" }), /fresh env -i/);
});

test("memory startup recognizes only SDK's exact inert sentinel, never a real/default model or repaired near-match", () => {
  const inert = { id: "unknown", name: "unknown", api: "unknown", provider: "unknown", baseUrl: "", reasoning: false,
    input: [], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 0, maxTokens: 0 };
  assert.doesNotThrow(() => assertSdkInertModelState(inert));
  for (const value of [undefined, null, { ...inert, id: "real-model" }, { ...inert, provider: "real-provider" },
    { ...inert, maxTokens: 16 }, { ...inert, input: ["text"] }, { ...inert, extra: true }])
    assert.throws(() => assertSdkInertModelState(value), /exact unconfigured sentinel/);
  assert.equal(inert.maxTokens, 0);
});

test("memory startup tool accepts the exact empty offline launch environment", () => {
  assert.doesNotThrow(() => assertMemoryStartupEnvironment(emptyEnvironment));
});

test("memory startup tool rejects inherited or altered environment without exposing values", () => {
  for (const env of [{ ...emptyEnvironment, ANTHROPIC_API_KEY: "SYNTHETIC_VALUE_NEVER_PRINT" },
    { ...emptyEnvironment, NODE_OPTIONS: "--require anything" },
    { ...emptyEnvironment, HOME: "/actual-user" }, { ...emptyEnvironment, PATH: "/extra/bin" },
    { ...emptyEnvironment, PI_OFFLINE: "0" }, { ...emptyEnvironment, LANG: "en_US" },
    { ...emptyEnvironment, LC_ALL: undefined }]) {
    assert.throws(() => assertMemoryStartupEnvironment(env), error => {
      assert.equal(error.message.includes("SYNTHETIC_VALUE_NEVER_PRINT"), false);
      return /fresh env -i/.test(error.message);
    });
  }
});
