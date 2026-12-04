import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { openGoalAuthenticatedLocalChannel } from "../../.tmp/unit/goal-authenticated-local-channel.js";

// Pi loads the package extension from ./src/extension.ts (jiti, package.json
// pi.extensions). In that documented mode the initial SDK bootstrap must still
// describe and import the COMPILED sibling modules (dist/*.js), never src/*.js,
// which never exist in the source tree or the published package.
const root = fileURLToPath(new URL("../../", import.meta.url));
initialSdkTest("source-loaded bootstrap resolves compiled dist siblings, not absent src/*.js", async () => {
  const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });
  const { prepareInitialSdkBootstrap } = await jiti.import(join(root, "src/goal-initial-sdk-bootstrap.ts"));
  const original = process.cwd(), directory = await realpath(await mkdtemp(join(tmpdir(), "geq-"))), stop = new AbortController();
  process.chdir(directory); await mkdir("rpc", { mode: 0o700 });
  const server = await openGoalAuthenticatedLocalChannel({ socketPath: "request.sock", attemptKey: "SYNTHETIC-EQ-NOT-GOAL", stopped: stop.signal,
    async onRequest() { return { status: "denied" }; }, async onAcknowledged() { return { status: "acknowledged" }; } });
  try {
    const channel = { socketPath: server.socketPath, attemptKey: server.attemptKey, channelId: server.channelId, secret: server.secret, hostKeyPin: server.hostKeyPin };
    const prepared = await prepareInitialSdkBootstrap({ directory: join(directory, "rpc"), channel, live() { stop.signal.throwIfAborted(); } });
    assert.equal(prepared.sdkEntry, "refused"); prepared.assertCurrent();
    const entry = await readFile(join(prepared.bootstrap.root, prepared.bootstrap.entry), "utf8");
    const dist = join(root, "dist") + "/";
    for (const name of ["goal-authenticated-local-channel.js", "goal-initial-sdk-native-supplier.js", "goal-initial-native-extensions.js"])
      assert.ok(entry.includes(JSON.stringify(dist + name)), name);
    assert.ok(entry.includes(JSON.stringify(new URL("file://" + dist + "goal-initial-sdk-native-supplier.js").href)));
    assert.doesNotMatch(entry, /\/src\/[^"]*\.js"/);
  } finally { await server.drain(); process.chdir(original); }
});
