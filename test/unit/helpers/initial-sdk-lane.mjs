// Owner-local initial SDK lane fixtures for tests. Locations come from
// PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG or the ignored internal/goal-initial-sdk.json
// (never a tracked home path; see tools/release/check-public-surface.mjs).
// Unconfigured => these helpers throw a clear "not configured" error.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { INITIAL_SDK_CONFIG_ENV, requireInitialSdkFixture, requireInitialSdkLaneConfig } from "../../../tools/release/goal-initial-sdk-config.mjs";

// Skip only the absent lane. A supplied but invalid configuration must still fail its tests.
export const initialSdkSkip = process.env[INITIAL_SDK_CONFIG_ENV] === undefined &&
  !lstatSync(new URL("../../../internal/goal-initial-sdk.json", import.meta.url), { throwIfNoEntry: false }) &&
  "initial SDK lane not configured";
export const initialSdkTest = (name, fn) => test(name, { skip: initialSdkSkip }, fn);

export { requireInitialSdkFixture, requireInitialSdkLaneConfig };
export const laneSdkPackage = () => requireInitialSdkLaneConfig().sdkPackage;
export const laneSdkPath = (relative) => join(laneSdkPackage(), relative);
export const laneSdkUrl = (relative) => pathToFileURL(laneSdkPath(relative)).href;
export const laneFixtureUrl = (name) => pathToFileURL(requireInitialSdkFixture(name)).href;
