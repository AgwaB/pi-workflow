// Dev/qualification-only resolver for the owner-local initial SDK lane.
// Mirrors src/goal-initial-sdk-source.ts: PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG
// (absolute JSON path) else ignored, untracked <package>/internal/goal-initial-sdk.json.
// Absent/invalid => null; callers refuse or skip. No home path is tracked
// (tools/release/check-public-surface.mjs).
import { lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const INITIAL_SDK_CONFIG_ENV = "PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG";
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const exact = (value) => typeof value === "string" && isAbsolute(value) && normalize(value) === value && !value.includes("\0") ? value : "";

export function readInitialSdkLaneConfig() {
  try {
    const fromEnv = process.env[INITIAL_SDK_CONFIG_ENV];
    const path = fromEnv !== undefined ? exact(fromEnv) : join(packageRoot, "internal", "goal-initial-sdk.json");
    if (!path) return null;
    const held = lstatSync(path, { throwIfNoEntry: false });
    if (!held || !held.isFile() || held.isSymbolicLink() || held.uid !== process.getuid?.() || (Number(held.mode) & 0o022) !== 0) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const sdkPackage = exact(parsed.sdkPackage), node = exact(parsed.node);
    if (!sdkPackage || !node) return null;
    const fixtures = {};
    for (const [key, value] of Object.entries(parsed.fixtures ?? {})) if (exact(value)) fixtures[key] = value;
    return Object.freeze({ path, sdkPackage, node, fixtures: Object.freeze(fixtures) });
  } catch { return null; }
}

export function requireInitialSdkLaneConfig() {
  const config = readInitialSdkLaneConfig();
  if (!config) throw new Error(`Goal initial SDK lane is not configured (set ${INITIAL_SDK_CONFIG_ENV} or internal/goal-initial-sdk.json)`);
  return config;
}

export function requireInitialSdkFixture(name) {
  const value = requireInitialSdkLaneConfig().fixtures[name];
  if (!value) throw new Error(`Goal initial SDK lane fixture is not configured: ${name}`);
  return value;
}
