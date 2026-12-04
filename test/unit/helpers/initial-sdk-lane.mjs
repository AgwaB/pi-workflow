// Owner-local initial SDK lane fixtures for tests. Locations come from
// PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG or the ignored internal/goal-initial-sdk.json
// (never a tracked home path; see tools/release/check-public-surface.mjs).
// Unconfigured => these helpers throw a clear "not configured" error.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { requireInitialSdkFixture, requireInitialSdkLaneConfig } from "../../../tools/release/goal-initial-sdk-config.mjs";

export { requireInitialSdkFixture, requireInitialSdkLaneConfig };
export const laneSdkPackage = () => requireInitialSdkLaneConfig().sdkPackage;
export const laneSdkPath = (relative) => join(laneSdkPackage(), relative);
export const laneSdkUrl = (relative) => pathToFileURL(laneSdkPath(relative)).href;
export const laneFixtureUrl = (name) => pathToFileURL(requireInitialSdkFixture(name)).href;
