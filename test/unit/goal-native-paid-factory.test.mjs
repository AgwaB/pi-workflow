// NEGATIVE CONTRACT FIRST SLICE. No real execution admission/consent/SDK host,
// paid capture, grant, observation, ledger or fixed port is created here.
// Source-derived fixture observations below test branching/side-effect order,
// NOT genuine lifetime/paid provenance. The ordinary published-lifetime fixture
// uses the existing trusted host-session producer with NO execution declaration;
// its synthetic confirmation is NOT human consent or paid authority.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, writeFile, rm, lstat, chmod, readdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { compileWorkflow } from "../../.tmp/unit/compiler.js";
import { installGoalHostSessionIssuer } from "../../.tmp/unit/goal-host-session.js";
import { createWorkflowGoalEngineRuntime } from "../../.tmp/unit/goal-workflow-engine-runtime.js";
import { prepareWorkflowGoalPolicy, publishWorkflowGoalProfileConfiguration, captureWorkflowGoalHostLifetime,
  revokeWorkflowGoalHostLifetime } from "../../.tmp/unit/goal-workflow-runtime.js";
import { captureGoalExecutionInputs } from "../../.tmp/unit/goal-execution-capture.js";
import { goalHash } from "../../.tmp/unit/goal-json.js";
import * as production from "../../.tmp/unit/goal-execution-native-factory.js";
import { openWorkflowGoalNativeDriverV3 } from "../../.tmp/unit/goal-execution-native-driver.js";

const source = await readFile(new URL("../../src/goal-execution-native-factory.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("factory.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const selected = new Set(["reservations", "paidReservations", "stageCheck", "fail",
  "paidFixedPorts", "paidPortUses", "exactPaidInput", "produceWorkflowGoalPaidFixedPorts",
  "reserveWorkflowGoalPaidNativeFactory", "reserveWorkflowGoalNativeFactory",
  "paidPhaseA"]); // FW phase A reservation
const nodes = ast.statements.filter(node => selected.has(node.name?.text) ||
  (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => selected.has(d.name.getText(ast)))));
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join("\n"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText.replace(/\bexport /g, "");

function fixture(mode = "paid") {
  const life = Object.freeze({}), other = Object.freeze({});
  const effects = { current: 0, context: 0, profile: 0, queue: 0, port: 0 };
  let revoked = false;
  const profile = Object.freeze({ id: "fixture-offline", kind: "offline", profileHash: "a".repeat(64) });
  const queue = Object.freeze({ fixture: "no work can start" });
  const execution = Object.freeze({ ...(mode === "offline" ? { mode: "offline-only" } : {}),
    paidApproval: "required", limits: Object.freeze({ jobs: 2 }) });
  const context = Object.freeze({ rootRunId: "SOURCE-DERIVED-NONAUTHORITY", execution,
    allowedEffects: Object.freeze(["execute-offline", "request-benchmark"]) });
  const reserve = new Function("assertWorkflowGoalHostLifetimeCurrent", "workflowGoalHostExecutionContext",
    "workflowGoalOfflineExecutionProfile", "createGoalHostWorkQueue", "obj", "nat", "digest",
    "id", "goalHash", "workflowGoalNativeRunPaths", "createGoalNativeSocketDirectory", "openWorkflowGoalNativeRequests",
    "openWorkflowGoalNativeEvidenceCatalog", "observeWorkflowGoalNativeSdk", "openWorkflowGoalNativeDriverV3",
    `${js}\nreturn reserveWorkflowGoalNativeFactory;`)(
    handle => { effects.current++; if (revoked || handle !== life) throw Error("fixture original host lifetime required"); },
    handle => { assert.equal(handle, life); effects.context++; return context; },
    handle => { assert.equal(handle, life); effects.profile++; return profile; },
    options => { assert.equal(options.lifetime, life); effects.queue++; return queue; },
    value => value, () => {}, () => {}, ...Array(8).fill(() => { effects.port++; throw Error("no paid port constructor in paid factory slice"); }));
  return { reserve, life, other, queue, effects, revoke() { revoked = true; } };
}

// Same ordinary policy/session producer as goal-workflow-host-lifetime.test.mjs.
// Do not add execution to this fixture: its admission gates must stay closed.
async function ordinaryLifetime(t) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "paid-factory-negative-")));
  t.after(async () => {
    async function writable(path) {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) return;
      await chmod(path, 0o700);
      for (const name of await readdir(path)) await writable(join(path, name));
    }
    await writable(cwd); await rm(cwd, { recursive: true, force: true });
  });
  await mkdir(join(cwd, ".pi", "agents"), { recursive: true });
  await writeFile(join(cwd, ".pi", "agents", "researcher.md"),
    "---\ntools: read\nreadOnly: true\n---\nNo execution fixture.\n");
  const handlers = new Map();
  const issuer = installGoalHostSessionIssuer({ on(name, callback) { handlers.set(name, callback); } });
  const manager = { getSessionId: () => "ordinary", getSessionFile: () => join(cwd, "session.jsonl"), getCwd: () => cwd };
  await handlers.get("session_start")({}, { cwd, sessionManager: manager });
  const runtime = createWorkflowGoalEngineRuntime(issuer);
  const compiled = await compileWorkflow({ schemaVersion: 1, name: "paid-factory-negative", goal: {
    objective: "Original ordinary ownership negative, never execute",
    criteria: [{ id: "exact", verifier: { kind: "deterministic", producerId: "json-exact-value-v1", target: "artifact",
      subject: { resultSlot: "result", artifact: "control", path: "$.accepted" },
      config: { comparison: "canonical-json-equality", expected: true } } }],
    authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ["read", "verify", "workflow-create"] },
    nesting: { maxDepth: 3 },
  } }, { cwd, specPath: join(cwd, "goal.json") });
  const input = { cwd, host: { executionFoundation: "workflow-engine", runtime,
    currentRuntime: { model: "fixture/model", thinking: "high" },
    availableModels: [{ provider: "fixture", id: "model", fullId: "fixture/model", reasoning: true }],
    confirm: async () => true }, policy: compiled.tasks.find(task => task.kind === "goal"),
    request: "Ownership only, no execution", ancestryRootRunId: "root", parentRunId: "root", assertCurrent: async () => {} };
  const prepared = await prepareWorkflowGoalPolicy(input); assert.ok(prepared);
  publishWorkflowGoalProfileConfiguration(prepared);
  const lifetime = captureWorkflowGoalHostLifetime(input, prepared);
  assert.equal(captureWorkflowGoalHostLifetime(input, prepared), lifetime);
  t.after(() => revokeWorkflowGoalHostLifetime(lifetime));
  return { cwd, lifetime };
}

function poison(counter) {
  const effect = () => { counter.count++; throw Error("replacement port must not be read"); };
  return new Proxy({}, { get: effect, ownKeys: effect, getPrototypeOf: effect, has: effect,
    getOwnPropertyDescriptor: effect, apply: effect });
}

test("production factory and paid driver reject label/proxy lifetimes without replacement effects", async () => {
  const counter = { count: 0 }, hostile = poison(counter);
  for (const life of [undefined, null, {}, Object.freeze({ rootRunId: "not-original" }), hostile]) {
    assert.throws(() => production.reserveWorkflowGoalNativeFactory(life, hostile), /original host lifetime/);
    await assert.rejects(openWorkflowGoalNativeDriverV3({ lifetime: life, grant: hostile, capture: hostile,
      operationId: "no-paid-grant", profile: hostile, observation: hostile, maximumRecordBytes: 1,
      maximumTotalBytes: 1, assertMayStartRequest: () => { counter.count++; },
      publishCoverage: () => { counter.count++; } }), /original host lifetime/);
  }
  assert.equal(counter.count, 0);
});

test("original ordinary lifetime cannot replace fixed ports or fall back to execution", async t => {
  const { lifetime } = await ordinaryLifetime(t), counter = { count: 0 }, hostile = poison(counter);
  for (const extra of [undefined, hostile, { budget: hostile, observation: hostile, assertPaidAuthority: hostile }])
    assert.throws(() => production.reserveWorkflowGoalNativeFactory(lifetime, extra),
      /ORIGINAL_LIFETIME_ONLY_NO_REPLACEMENT_PORTS/);
  assert.throws(() => production.reserveWorkflowGoalNativeFactory(lifetime), /original execution declaration unavailable/);
  assert.throws(() => production.reserveWorkflowGoalNativeFactory(lifetime), /ORIGINAL_RESERVATION_UNAVAILABLE_NO_REOPEN/);
  assert.equal(counter.count, 0);
});

test("original lifetime and fixture capture without a paid Core grant cannot open native driver", async t => {
  const { cwd, lifetime } = await ordinaryLifetime(t), counter = { count: 0 }, hostile = poison(counter);
  const operationId = "no-paid-core-grant", candidateHash = goalHash({ ordinary: true });
  const capture = await captureGoalExecutionInputs({ root: join(cwd, "capture"), owner: lifetime,
    ownerId: "ordinary-negative", epoch: 0, operationId, expectedCandidateHash: candidateHash,
    profileHash: goalHash({ synthetic: true }), writePaths: ["runner.py"], readPaths: [], maxBytes: 4096,
    files: [{ path: "runner.py", bytes: Buffer.from("print('NO EXECUTION')\n"), mode: 0o644 }],
    async assertSourceCurrent(owner, epoch) { assert.equal(owner, lifetime); assert.equal(epoch, 0); } });
  await assert.rejects(openWorkflowGoalNativeDriverV3({ lifetime, capture, grant: hostile, operationId,
    profile: hostile, observation: hostile, maximumRecordBytes: 4096, maximumTotalBytes: 4096,
    assertMayStartRequest: () => { counter.count++; }, publishCoverage: () => { counter.count++; } }),
    /driver grant/);
  assert.equal(counter.count, 0, "no profile/H1 reflection, start, credential or evidence callback");
});

// FW two-phase: phase A is admission against the consented definition only. It still
// refuses an undeclared Root cap BEFORE any port; the release gate is phase B (driver entry).
test("source-derived paid declaration outside the Root ledger ceiling refuses before any reservation or construction (EA)", () => {
  const f = fixture();
  assert.throws(() => f.reserve(f.life), { message: "GOAL_NATIVE_FACTORY_PAID_ROOT_LEDGER_CEILING" });
  assert.equal(f.effects.port, 0, "no reservation/auth/wire/evidence constructor is called by production of ports");
  assert.equal(f.effects.profile, 0, "offline profile is never promoted to paid");
  assert.equal(f.effects.queue, 0, "no queue/controller/driver can be reached");
  assert.equal(f.effects.context, 2, "FW: factory mode + phase-A admission read only; producer never reached");
});

test("source-derived paid reservation is permanently refused for that same lifetime", () => {
  const f = fixture();
  assert.throws(() => f.reserve(f.life), /PAID_ROOT_LEDGER_CEILING/);
  const before = { ...f.effects };
  assert.throws(() => f.reserve(f.life), /ORIGINAL_RESERVATION_UNAVAILABLE_NO_REOPEN/); // EA: outer one-use reservation, no retry
  assert.equal(f.effects.context, before.context, "no recapture or metadata refresh on retry");
  assert.equal(f.effects.profile, 0); assert.equal(f.effects.queue, 0);
  const sibling = fixture();
  assert.throws(() => sibling.reserve(sibling.life), /PAID_ROOT_LEDGER_CEILING/);
});

test("source-derived factory rejects extra argument even when undefined; never accepts callback/budget/H1/profile ports", () => {
  const counter = { count: 0 }, hostile = poison(counter);
  const labels = [undefined, hostile, { observation: hostile }, { fullProfile: hostile }, { budget: hostile },
    { assertPaidAuthority: hostile }, { evidence: hostile }, { capture: hostile, operationId: "forged" },
    { producerDrained: true, offLease: true }, { factory: hostile, driver: hostile }];
  for (const mode of ["paid", "offline"]) for (const label of labels) {
    const f = fixture(mode);
    assert.throws(() => f.reserve(f.life, label), /ORIGINAL_LIFETIME_ONLY_NO_REPLACEMENT_PORTS/);
    assert.equal(f.effects.context, 0); assert.equal(f.effects.profile, 0); assert.equal(f.effects.queue, 0);
  }
  assert.equal(counter.count, 0);
});

test("source-derived cached offline factory cannot turn extra ports into a paid upgrade", () => {
  const f = fixture("offline"), counter = { count: 0 }, hostile = poison(counter);
  const first = f.reserve(f.life);
  assert.equal(first.queue, f.queue);
  assert.equal(f.reserve(f.life), first);
  assert.equal(f.effects.profile, 1); assert.equal(f.effects.queue, 1);
  assert.throws(() => f.reserve(f.life, hostile), /ORIGINAL_LIFETIME_ONLY_NO_REPLACEMENT_PORTS/);
  assert.equal(counter.count, 0);
  assert.equal(f.reserve(f.life), first, "rejected caller input never replaces fixed offline ports");
});

test("source-derived currentness is first, even with an extra poisoned port or after paid refusal", () => {
  const counter = { count: 0 }, hostile = poison(counter), f = fixture();
  assert.throws(() => f.reserve(f.other, hostile), /original host lifetime/);
  assert.throws(() => f.reserve(f.life), /PAID_ROOT_LEDGER_CEILING/);
  f.revoke();
  assert.throws(() => f.reserve(f.life, hostile), /original host lifetime/);
  assert.equal(counter.count, 0); assert.equal(f.effects.queue, 0);
});

test("factory exposes no paid issuer, port registration or test hook", () => {
  assert.deepEqual(Object.keys(production).sort(), ["assertWorkflowGoalNativePublicationStart",
    "prepareWorkflowGoalNativeExecutionEvidence", "reserveWorkflowGoalNativeFactory"].sort());
  const paid = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "reserveWorkflowGoalPaidNativeFactory");
  const producer = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "produceWorkflowGoalPaidFixedPorts");
  assert.ok(paid && producer, "private paid producer and factory branch must be explicit");
  for (const node of [paid, producer]) assert.equal(node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ?? false, false);
  const calls = [];
  const visit = n => { if (ts.isCallExpression(n)) calls.push(n.expression.getText(ast)); ts.forEachChild(n, visit); };
  visit(paid);
  // FW two-phase: phase A = currentness, one-use reservation, admission + Root ceiling
  // (no port). Phase B (driver entry) = release record, definition, grant, live ledger,
  // envelope qualification, THEN ports. Nothing is asked after the Goal consent.
  assert.deepEqual(calls.slice(0, 8), ["assertWorkflowGoalHostLifetimeCurrent", "paidPhaseA.has", "fail", "paidPhaseA.add",
    "workflowGoalHostExecutionContext", "context.allowedEffects.includes", "fail", "fail"],
    "phase A is admission-only");
  const produceAt = calls.indexOf("produceWorkflowGoalPaidFixedPorts");
  const phaseB = calls.slice(calls.indexOf("assertGoalExecutionDriverGrantCurrent") - 12, produceAt);
  for (const step of ["workflowGoalHostExecutionContext", "assertGoalExecutionDriverGrantCurrent", "paidLiveRequestCeiling",
    "workflowGoalHostExecutionBudgetSnapshot", "paidRequestsUnchangedSinceView", "paidViewQualification", "signal.throwIfAborted"])
    assert.ok(phaseB.includes(step), `phase B ${step} before fixed ports`);
  assert.ok(!calls.some(c => /presentApproval|decideApproval|PaidExecutionUi|ExactApproval/.test(c)), "no paid screen or approval channel");
  assert.equal(calls.filter(c => c === "produceWorkflowGoalPaidFixedPorts").length, 1, "single producer site (phase B)");
  assert.ok(!calls.includes("openWorkflowGoalNativeDriverV3") &&
    !calls.includes("openWorkflowGoalNativeRequests") && !calls.includes("openWorkflowGoalNativeEvidenceCatalog"),
    "composition reaches ledger/catalog/driver ONLY through the fixed ports");
  // FW: the read-only ORIGINAL SDK host observation (no auth/import/wire; latch unchanged)
  // runs at staging so its profile hash is in the released capture. It is the
  // module import (no port/option/hook) and is called exactly once.
  assert.equal(calls.filter(c => c === "observeWorkflowGoalNativeSdk").length, 1);
  assert.match(source, /import \{ observeWorkflowGoalNativeSdk[^}]*\} from "\.\/goal-execution-sdk-observation\.js";/);
});
