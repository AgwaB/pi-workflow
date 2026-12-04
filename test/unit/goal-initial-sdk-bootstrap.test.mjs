import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { openGoalAuthenticatedLocalChannel, openGoalAuthenticatedLocalSession } from "../../.tmp/unit/goal-authenticated-local-channel.js";
import { prepareInitialSdkBootstrap } from "../../.tmp/unit/goal-initial-sdk-bootstrap.js";

// Actual local SSH/Node/code-source mechanics. These synthetic peers neither
// mint original Goal custody nor authorize SDK import or a model request.
const fingerprint = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function child(prepared, cwd) {
  return new Promise((resolve, reject) => {
    const process = spawn(prepared.bootstrap.node.path, ["--no-warnings", "--experimental-loader",
      fileURLToPath(new URL("./helpers/goal-initial-sdk-import-audit.mjs", import.meta.url)),
      join(prepared.bootstrap.root, prepared.bootstrap.entry)], { cwd,
      env: { PATH: "", HOME: cwd, TMPDIR: cwd, PI_OFFLINE: "1", LANG: "C", LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    process.stdout.on("data", value => stdout += value); process.stderr.on("data", value => stderr += value);
    process.once("error", reject); process.once("close", code => resolve({ code, stdout, stderr }));
  });
}
test("actual encrypted sessions have distinct peers; a copied peer DTO is not identity", async () => {
  const original = process.cwd(), directory = await realpath(await mkdtemp(join(tmpdir(), "gic-"))), stop = new AbortController(), seen = [];
  process.chdir(directory);
  const server = await openGoalAuthenticatedLocalChannel({ socketPath: "request.sock", attemptKey: "SYNTHETIC-TRANSPORT-NOT-GOAL", stopped: stop.signal,
    async onRequest(_payload, peer) { seen.push(peer); return { status: "denied" }; },
    async onAcknowledged() { return { status: "acknowledged" }; } });
  let a, b;
  try {
    a = await openGoalAuthenticatedLocalSession(server); b = await openGoalAuthenticatedLocalSession(server);
    const payload = { action: "initial-release" };
    for (const [session, id] of [[a, "first"], [b, "second"]])
      assert.deepEqual(await session.exchange(payload, { operationId: id, fingerprint: fingerprint(payload) }), { status: "denied" });
    assert.equal(seen.length, 2); assert.notEqual(seen[0], seen[1]); assert.notEqual(seen[0], { ...seen[0] });
  } finally { await a?.close(); await b?.close(); await server.drain(); process.chdir(original); }
});
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';

initialSdkTest("sealed Node-only candidate completes same-peer ACK then refuses with SDK evaluations0", async () => {
  const original = process.cwd(), directory = await realpath(await mkdtemp(join(tmpdir(), "gis-"))), stop = new AbortController();
  process.chdir(directory); await mkdir("rpc", { mode: 0o700 });
  let requestPeer, requests = 0, acknowledged = 0;
  const server = await openGoalAuthenticatedLocalChannel({ socketPath: "request.sock", attemptKey: "SYNTHETIC-SUPPLIER-NOT-ORIGINAL-GOAL", stopped: stop.signal,
    async onRequest(payload, peer) { requests++; assert.deepEqual(payload, { action: "initial-release" }); assert.equal(requestPeer, undefined);
      requestPeer = peer; return { status: "observed", scope: "root-lease-only", sdkEntry: "refused" }; },
    async onAcknowledged(_payload, result, peer) { assert.equal(peer, requestPeer); assert.equal(result.sdkEntry, "refused"); acknowledged++; return { status: "acknowledged" }; } });
  try {
    const channel = { socketPath: server.socketPath, attemptKey: server.attemptKey, channelId: server.channelId, secret: server.secret, hostKeyPin: server.hostKeyPin };
    const prepared = await prepareInitialSdkBootstrap({ directory: join(directory, "rpc"), channel, live() { stop.signal.throwIfAborted(); } });
    assert.equal(prepared.sdkEntry, "refused"); assert.equal(prepared.bootstrap.sessionMode, "memory-only"); prepared.assertCurrent();
    const result = await child(prepared, directory);
    assert.equal(result.code, 1); assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("PRE_GATE_SDK_IMPORTS=0"));
    assert.ok(result.stderr.includes("Goal initial SDK entry refused: original import/auth qualification incomplete"));
    assert.equal(requests, 1); assert.equal(acknowledged, 1);
    const source = await readFile(join(prepared.bootstrap.root, prepared.bootstrap.entry), "utf8");
    assert.doesNotMatch(source, /apiKey|authorization|credential|runPrintMode|createMemoryHeadlessRuntime/);
  } finally { await server.drain(); process.chdir(original); }
});
