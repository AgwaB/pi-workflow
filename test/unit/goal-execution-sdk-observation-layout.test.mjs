// GV: paid observation layout gate must accept the product's own pinned CT SDK package
// (INITIAL_SDK_PACKAGE) in addition to the nested pi-coding-agent layout; nothing else.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { INITIAL_SDK_PACKAGE } from "../../.tmp/unit/goal-initial-sdk-source.js";
const built = await readFile(new URL("../../.tmp/unit/goal-execution-sdk-observation.js", import.meta.url), "utf8");
const body = built.slice(built.indexOf("function installationRoot("), built.indexOf("function sources("));
const installationRoot = new Function("basename", "dirname", "join", "INITIAL_SDK_PACKAGE", "fail",
  `${body}; return installationRoot;`)(basename, dirname, join, INITIAL_SDK_PACKAGE, (c) => { throw new Error(`GOAL_SDK_OBSERVATION_${c}`); });
const pi = (root) => join(root, "node_modules", "@earendil-works", "pi-ai");
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';

initialSdkTest("pinned CT package root is accepted (gt NO_ISSUER stage=sources)", () => {
  assert.equal(installationRoot(pi(INITIAL_SDK_PACKAGE)), INITIAL_SDK_PACKAGE);
});
test("nested pi-coding-agent layout still accepted", () => {
  assert.equal(installationRoot(pi("/x/node_modules/@earendil-works/pi-coding-agent")), "/x/node_modules/@earendil-works/pi-coding-agent");
});
test("other roots and non-nested sdkRoot still refused", () => {
  for (const s of [pi("/x/package"), pi(INITIAL_SDK_PACKAGE + "-other"), INITIAL_SDK_PACKAGE + "/node_modules/pi-ai/x/y",
    join(INITIAL_SDK_PACKAGE, "node_modules", "@earendil-works", "pi-ai", "..", "pi-ai2")])
    assert.throws(() => installationRoot(s), /UNSUPPORTED_ORIGINAL_LAYOUT/);
});
