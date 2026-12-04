import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, link, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const beforeModules = new Set(Object.keys(require.cache));

// Metadata/validation/argv modules only: never runSubagent, SDK/backend/lock
// operations, credential files, a launch, fake CLI frames or private grants.
const jiti = createJiti(import.meta.url, { fsCache: false, esmEvalTempFile: false, tryNative: false, interopDefault: false });
const { snapshotHeadlessBootstrapV1, headlessBootstrapDigest, headlessBootstrapArgv, verifyHeadlessBootstrapV1 } =
  await jiti.import("../../tools/release/goal-sdk-memory-engine-candidate/src/headless-bootstrap.ts");
const { validateResolveInput } = await jiti.import("../../tools/release/goal-sdk-memory-engine-candidate/src/core/validation.ts");
const { buildPiArgv, memoryBootstrapSessionMetadata, memoryBootstrapEnvironment } = await jiti.import("../../tools/release/goal-sdk-memory-engine-candidate/src/runners/headless-argv.ts");
const { writeDurableWorkerPayload } = await jiti.import("../../tools/release/goal-sdk-memory-engine-candidate/src/durable-worker-payload.ts");
const sha = value => createHash("sha256").update(value).digest("hex");
const file = (path, text = "source", mode = 0o644) => ({ path, sha256: sha(text), bytes: Buffer.byteLength(text), mode });
function data() {
  return { schema: "pi-subagent-headless-bootstrap-v1", sessionMode: "memory-only", node: file("/owned/node", "node-DATA", 0o755), root: "/owned/bootstrap",
    entry: "entry.mjs", files: [file("entry.mjs")] };
}

test("bootstrap DATA snapshot is immutable, deterministic and roundtrips without granting anything", () => {
  const input = data(), snapshot = snapshotHeadlessBootstrapV1(input);
  assert.notStrictEqual(snapshot, input); assert.ok(Object.isFrozen(snapshot)); assert.ok(Object.isFrozen(snapshot.files));
  assert.ok(Object.isFrozen(snapshot.node)); assert.ok(Object.isFrozen(snapshot.files[0]));
  assert.deepEqual(snapshot, JSON.parse(JSON.stringify(input)));
  assert.equal(headlessBootstrapDigest(snapshot), headlessBootstrapDigest(JSON.parse(JSON.stringify(input))));
  assert.equal(Object.hasOwn(snapshot, "grant"), false); assert.equal(Object.hasOwn(snapshot, "approved"), false);
  input.node.path = "/other/node"; assert.equal(snapshot.node.path, "/owned/node");
});

test("bootstrap rejects getters, proxies, symbols and non-plain records before invoking DATA callbacks", () => {
  let effects = 0;
  for (const make of [() => { const d = data(); Object.defineProperty(d, "root", { enumerable: true, get() { effects++; return "/owned"; } }); return d; },
    () => new Proxy(data(), { get() { effects++; return undefined; }, ownKeys() { effects++; return []; } }),
    () => { const d = data(); d.node = new Proxy(d.node, { get() { effects++; return undefined; } }); return d; },
    () => { const d = data(); d[Symbol("hidden")] = "x"; return d; }, () => Object.assign(Object.create({ inherited: true }), data())])
    assert.throws(() => snapshotHeadlessBootstrapV1(make()));
  assert.equal(effects, 0);
});

test("bootstrap rejects sparse/accessor arrays, duplicate/unsorted files and a missing exact entry", () => {
  let effects = 0;
  for (const change of [d => d.files = new Array(1), d => Object.defineProperty(d.files, "0", { get() { effects++; return file("entry.mjs"); }, enumerable: true }),
    d => d.files.push(d.files[0]), d => d.files = [file("z.js"), file("entry.mjs")], d => d.entry = "missing.mjs",
    d => d.files.extra = "x", d => d.files = new Proxy(d.files, {})]) {
    const d = data(); change(d); assert.throws(() => snapshotHeadlessBootstrapV1(d));
  }
  assert.equal(effects, 0);
});

test("bootstrap refuses numeric normalization, unknown fields, unsafe caps/modes and non-hex commitments", () => {
  for (const change of [d => d.extra = true, d => d.node.secret = "not allowed", d => d.schema = "v2", d => d.sessionMode = "persistent",
    ...[-0, 0, 1.5, NaN, Infinity, 128 * 1024 * 1024 + 1].map(value => d => d.files[0].bytes = value),
    d => d.files[0].mode = 0o666, d => d.node.mode = 0o644, d => d.node.sha256 = "A".repeat(64),
    d => d.files = [file("entry.mjs"), file("z.js")].map(row => ({ ...row, bytes: 128 * 1024 * 1024 }))]) {
    const d = data(); change(d); assert.throws(() => snapshotHeadlessBootstrapV1(d));
  }
});

test("bootstrap refuses path repair, credential filenames, relative roots and non-ESM entries", () => {
  for (const path of ["../entry.mjs", "./entry.mjs", "a//entry.mjs", "/entry.mjs", "a/../entry.mjs", "auth.json", "dir/credentials.json", "dir/.npmrc", "bad\0.mjs", "bad\ud800.mjs", "a\\entry.mjs"]) {
    const d = data(); d.files[0].path = path; assert.throws(() => snapshotHeadlessBootstrapV1(d));
  }
  for (const change of [d => d.root = "relative", d => d.root = "/owned/../bootstrap", d => d.entry = "entry.ts",
    d => d.node.path = "node", d => d.root = "/owned/"]) {
    const d = data(); change(d); assert.throws(() => snapshotHeadlessBootstrapV1(d));
  }
});

test("bootstrap prefix preserves exact original Pi arguments and contains no extra environment or loader flags", () => {
  const args = ["--mode", "json", "--print", "--session-id", "session-data", "--extension", "/exact/tool.ts", "task\nbytes"];
  assert.deepEqual(headlessBootstrapArgv(data(), args), ["/owned/node", "/owned/bootstrap/entry.mjs", ...args]);
  assert.deepEqual(args.slice(0, 3), ["--mode", "json", "--print"]);
  assert.throws(() => headlessBootstrapArgv(data(), ["bad\0"]));
  let effects = 0; const accessor = ["x"];
  Object.defineProperty(accessor, "0", { enumerable: true, get() { effects++; return "x"; } });
  assert.throws(() => headlessBootstrapArgv(data(), accessor));
  assert.throws(() => headlessBootstrapArgv(data(), new Proxy(["x"], { get() { effects++; return "x"; } })));
  assert.equal(effects, 0);
});

async function fixture(t) {
  const outer = await realpath(await mkdtemp(join(tmpdir(), "goal-bootstrap-metadata-")));
  // Metadata-only fake executable bytes: this path is NEVER spawned or imported.
  t.after(() => rm(outer, { recursive: true, force: true }));
  const root = join(outer, "root"); await mkdir(root, { mode: 0o700 }); await chmod(root, 0o700);
  const node = join(outer, "node-data"); await writeFile(node, "NOT_AN_EXECUTABLE_FIXTURE\n", { mode: 0o755 }); await chmod(node, 0o755);
  const entry = join(root, "entry.mjs"); await writeFile(entry, "// inert source DATA only\n", { mode: 0o644 }); await chmod(entry, 0o644);
  const commitment = async (path, relativePath) => { const bytes = await readFile(path), s = await lstat(path); return { path: relativePath, sha256: sha(bytes), bytes: bytes.byteLength, mode: s.mode & 0o777 }; };
  return { outer, root, node, entry, descriptor: { schema: "pi-subagent-headless-bootstrap-v1", sessionMode: "memory-only", node: await commitment(node, node), root,
    entry: "entry.mjs", files: [await commitment(entry, "entry.mjs")] } };
}

test("metadata-only verification observes exact owned regular source bytes without executing the fake executable", async t => {
  const f = await fixture(t); const verified = await verifyHeadlessBootstrapV1(f.descriptor);
  assert.deepEqual(verified, f.descriptor); assert.ok(Object.isFrozen(verified));
  assert.equal(await readFile(f.node, "utf8"), "NOT_AN_EXECUTABLE_FIXTURE\n");
});

test("metadata verification rejects content/mode drift, hard links, symlinks and a non-private root", async t => {
  for (const change of [async f => writeFile(f.entry, "// different source bytes\n"), async f => chmod(f.entry, 0o600),
    async f => link(f.entry, join(f.root, "second-link.mjs")), async f => { await rm(f.entry); await symlink(f.node, f.entry); },
    async f => chmod(f.root, 0o755), async f => { await chmod(f.entry, 0o4644); assert.equal((await lstat(f.entry)).mode & 0o7777, 0o4644); },
    async f => { await chmod(f.root, 0o1700); assert.equal((await lstat(f.root)).mode & 0o7777, 0o1700); }]) {
    const f = await fixture(t); await change(f); await assert.rejects(verifyHeadlessBootstrapV1(f.descriptor));
  }
});

test("metadata verification rejects an aborted request before touching nonexistent paths", async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(verifyHeadlessBootstrapV1(data(), controller.signal), { name: "AbortError" });
});

test("candidate public input validation preserves only an explicit single headless bootstrap and refuses unsupported placement", () => {
  const accepted = validateResolveInput({ backend: "headless", task: "DATA task", headlessBootstrap: data() });
  assert.equal(accepted.ok, true); assert.deepEqual(accepted.input.headlessBootstrap, data());
  assert.ok(Object.isFrozen(accepted.input.headlessBootstrap));
  assert.equal(validateResolveInput({ backend: "headless", task: "legacy" }).ok, true);
  for (const input of [
    ...[undefined, "auto", "inline", "tmux"].map(backend => ({ backend, task: "DATA", headlessBootstrap: data() })),
    { backend: "headless", task: "DATA", headlessBootstrap: null },
    { backend: "headless", task: "DATA", headlessBootstrap: data(), piCommand: "private-override" },
    { backend: "headless", mode: "parallel", tasks: [{ task: "DATA" }], headlessBootstrap: data() },
    { backend: "headless", mode: "parallel", tasks: [{ task: "DATA", headlessBootstrap: data() }] },
  ]) assert.equal(validateResolveInput(input).ok, false);
});

test("actual candidate argv builder keeps every original Pi argument and legacy default, never a silent bootstrap fallback", () => {
  const options = { agent: "data-only", task: "exact task\nbytes", model: "openai/data-model", thinking: "high", tools: [],
    sessionId: "data-session", systemPrompt: "source DATA", noExtensions: true, extensions: ["/exact/request.ts"], skills: [] };
  const legacy = buildPiArgv(options); assert.equal(legacy[0], "pi");
  assert.ok(legacy.includes("--session-id") && legacy.includes("--no-context-files") && legacy.includes("/exact/request.ts"));
  assert.deepEqual(buildPiArgv({ ...options, headlessBootstrap: data() }), ["/owned/node", "/owned/bootstrap/entry.mjs", ...legacy.slice(1)]);
  assert.throws(() => buildPiArgv({ ...options, headlessBootstrap: data(), piCommand: "private-override" }));
  assert.throws(() => buildPiArgv({ ...options, headlessBootstrap: { ...data(), entry: "missing.mjs" } }));
});

test("actual payload writer persists bootstrap DATA with prompt sidecars without running a worker or issuing READY", async t => {
  const f = await fixture(t), path = join(f.outer, "worker-DATA.json");
  await writeDurableWorkerPayload({ payloadPath: path, input: { task: "prompt DATA only", headlessBootstrap: f.descriptor },
    cwd: f.outer, backend: "headless", runId: "DATA_NOT_RUN", attemptId: "DATA_NOT_ATTEMPT", startedAt: "2026-01-01T00:00:00.000Z" });
  const persisted = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(persisted.input.headlessBootstrap, f.descriptor);
  assert.equal(persisted.input.task, undefined); assert.equal(persisted.input.taskRef.bytes, Buffer.byteLength("prompt DATA only"));
  assert.equal(Object.hasOwn(persisted, "ready"), false); assert.equal(Object.hasOwn(persisted, "approved"), false);
});

test("memory bootstrap environment strips ambient credential/preload/proxy settings before Node startup without reading them", () => {
  let effects = 0;
  const env = { PATH: "/ambient/bin", HOME: "/ambient/home", NODE_OPTIONS: "--import /bad.mjs", HTTPS_PROXY: "proxy",
    PI_CODING_AGENT_DIR: "/ambient/agent", PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON: "exact-original-binding-DATA",
    PI_SUBAGENT_TOOL_RESULT_BUDGET_MAX_CHARS: "1000" };
  Object.defineProperty(env, "OPENAI_API_KEY", { enumerable: true, get() { effects++; return "must-not-read"; } });
  const actual = memoryBootstrapEnvironment(env);
  assert.deepEqual(actual, { PATH: "/usr/bin:/bin", HOME: "/var/empty", LANG: "C", LC_ALL: "C", PI_OFFLINE: "1",
    PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON: "exact-original-binding-DATA", PI_SUBAGENT_TOOL_RESULT_BUDGET_MAX_CHARS: "1000" });
  assert.equal(effects, 0);
});

test("actual owned gate applies the memory environment filter for both sandboxed and unsandboxed bootstrap branches", async () => {
  const source = await readFile(new URL("../../tools/release/goal-sdk-memory-engine-candidate/src/runners/headless-model.ts", import.meta.url), "utf8");
  assert.ok(source.includes("const releaseEnv = headlessBootstrap === undefined ? (env ?? process.env) : memoryBootstrapEnvironment(env ?? {})"));
  assert.ok(source.includes("env: releaseEnv"));
  assert.ok(source.includes("const inheritedEnv: NodeJS.ProcessEnv = headlessBootstrap === undefined ? { ...process.env } : {}"));
  const base = new URL("../../tools/release/goal-sdk-memory-engine-candidate/", import.meta.url);
  const run = await readFile(new URL("src/orchestrate/run.ts", base), "utf8"), worker = await readFile(new URL("src/orchestrate/async.ts", base), "utf8");
  assert.ok(run.includes("const childEnv: NodeJS.ProcessEnv = headlessBootstrap === undefined ? { ...process.env } : {}"));
  assert.ok(worker.includes("input.headlessBootstrap === undefined ? { ...process.env } : memoryBootstrapEnvironment({})"));
  assert.ok(worker.includes('workerEnv.HOME = await mkdtemp(join(store.attemptDir, "memory-worker-home-"))'));
});

test("memory bootstrap session metadata preserves the ID as ephemeral, never a resumed session claim", () => {
  assert.deepEqual(memoryBootstrapSessionMetadata(undefined), { session: { requested: false, disposition: "ephemeral" } });
  assert.deepEqual(memoryBootstrapSessionMetadata("actual-id-data"), { sessionId: "actual-id-data", session: { id: "actual-id-data", requested: true, disposition: "ephemeral" } });
});

test("memory bootstrap never scans the default SDK session store before launching its private SDK entry", async () => {
  const source = await readFile(new URL("../../tools/release/goal-sdk-memory-engine-candidate/src/runners/headless-model.ts", import.meta.url), "utf8");
  assert.match(source, /const sessionMetadata = headlessBootstrap === undefined\s*\? await resultSessionMetadata\(cwd, options\.sessionId\)\s*:\s*memoryBootstrapSessionMetadata\(options\.sessionId\)/);
});

test("isolated metadata, validation and actual argv modules do not load the lock library", () => {
  const introduced = Object.keys(require.cache).filter(path => !beforeModules.has(path));
  assert.deepEqual(introduced.filter(path => /[\\/]proper-lockfile[\\/]/.test(path)), []);
});

test("SOURCE-only prepared/READY wiring retains private original snapshot, not a raw caller field or new authority", async () => {
  const base = new URL("../../tools/release/goal-sdk-memory-engine-candidate/", import.meta.url);
  const run = await readFile(new URL("src/orchestrate/run.ts", base), "utf8"), worker = await readFile(new URL("src/workers/durable-worker.mjs", base), "utf8");
  assert.ok(run.includes("preparedBootstraps = new WeakMap"));
  assert.ok(run.includes('prepared.backend !== "headless" || prepared.input !== binding.input || prepared.input.headlessBootstrap !== binding.bootstrap'));
  assert.ok(run.includes("const headlessBootstrap = preparedSubagentHeadlessBootstrap(prepared)"));
  assert.ok(worker.includes("orchestration.preparedSubagentHeadlessBootstrap(preparedExecution)"));
  assert.ok(worker.includes("...(headlessBootstrap === undefined ? {} : { headlessBootstrap })"));
  assert.ok(worker.includes("...(input?.headlessBootstrap === undefined ? {} : { signal: executionAbort.signal })"));
  const headless = await readFile(new URL("src/runners/headless-model.ts", base), "utf8");
  const ownership = headless.indexOf("await onProcessStart?.("), verify = headless.indexOf("await verifyHeadlessBootstrapV1(headlessBootstrap, abortSignal)");
  assert.ok(ownership >= 0 && verify > ownership && verify < headless.indexOf("gateReleased = true", ownership));
  assert.ok(headless.includes('if (deadline !== undefined && performance.now() >= deadline) { requestStop("timeout"); return; }'));
});
