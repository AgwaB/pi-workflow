// T09 private paid fixed-port producer. SOURCE-DERIVED fixture: stubs below are
// NOT genuine lifetime/admission/grant provenance and grant no paid authority.
// The positive original fake 1-cell/2-request run awaits T17 (gates closed).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import * as production from "../../.tmp/unit/goal-execution-native-factory.js";

const factoryPath = process.env.T09_FACTORY_SOURCE ?? new URL("../../src/goal-execution-native-factory.ts", import.meta.url);
const source = await readFile(factoryPath, "utf8");
const runtimeSource = await readFile(new URL("../../src/goal-workflow-runtime.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("factory.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const selected = new Set(["paidReservations", "fail", "paidFixedPorts", "paidPortUses", "exactPaidInput",
  "produceWorkflowGoalPaidFixedPorts", "reserveWorkflowGoalPaidNativeFactory", "paidPhaseA"]); // EA
const nodes = ast.statements.filter(node => selected.has(node.name?.text) ||
  (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => selected.has(d.name.getText(ast)))));
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join("\n"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText.replace(/\bexport /g, "");

function fixture({ mode, effects = ["request-benchmark"], paidApproval = "required" } = {}) {
  const life = Object.freeze({}), calls = [];
  let revoked = false;
  const execution = Object.freeze({ ...(mode ? { mode } : {}), paidApproval, limits: Object.freeze({ jobs: 1 }) });
  const context = Object.freeze({ rootRunId: "SOURCE-DERIVED", execution, allowedEffects: Object.freeze(effects) });
  const directory = { socketPath: "/fixture/sock", closed: 0, async assertCurrent() { calls.push("dir.current"); },
    async close() { directory.closed++; calls.push("dir.close"); } };
  const out = new Function("assertWorkflowGoalHostLifetimeCurrent", "workflowGoalHostExecutionContext", "id", "goalHash",
    "workflowGoalNativeRunPaths", "createGoalNativeSocketDirectory", "openWorkflowGoalNativeRequests",
    "openWorkflowGoalNativeEvidenceCatalog", "observeWorkflowGoalNativeSdk", "openWorkflowGoalNativeDriverV3",
    `${js}\nreturn { produce: produceWorkflowGoalPaidFixedPorts, paid: reserveWorkflowGoalPaidNativeFactory, paidFixedPorts };`)(
    handle => { calls.push("current"); if (revoked || handle !== life) throw Error("fixture original host lifetime required"); },
    handle => { assert.equal(handle, life); calls.push("context"); return context; },
    value => { if (!/^[a-z][a-z0-9-]*$/.test(value)) throw Error("id"); },
    value => `h${JSON.stringify(value).length}`,
    (handle, op) => { assert.equal(handle, life); calls.push(`paths:${op}`);
      return { requestEvidenceRoot: `/run/req-${op}`, catalogRoot: `/run/cat-${op}` }; },
    async () => { calls.push("dir.open"); return directory; },
    async input => { calls.push({ reservation: input }); return Object.freeze({ reserve() {}, async close() { calls.push("ledger.close"); } }); },
    async input => { calls.push({ evidence: input }); return Object.freeze({ catalog: true }); },
    async handle => { assert.equal(handle, life); calls.push("observe"); return Object.freeze({ h1: true }); },
    async input => { calls.push({ wire: input }); return Object.freeze({ driver: true }); });
  return { ...out, life, calls, directory, revoke() { revoked = true; } };
}
const grant = Object.freeze({ grant: 1 }), capture = Object.freeze({ capture: 1 });

test("private producer wires fixed reservation/evidence/observation/wire ports from original lifetime only", async () => {
  const f = fixture(), ports = f.produce(f.life);
  assert.deepEqual(f.calls, ["current", "context"], "production itself starts no constructor");
  assert.ok(Object.isFrozen(ports)); assert.equal(f.paidFixedPorts.get(f.life), ports);
  const ledger = await ports.reservation({ grant, capture, operationId: "op-a" });
  const r = f.calls.find(c => c.reservation).reservation;
  assert.equal(r.lifetime, f.life); assert.equal(r.grant, grant); assert.equal(r.capture, capture);
  assert.equal(r.evidenceRoot, "/run/req-op-a"); assert.equal(r.socketPath, "/fixture/sock");
  await ledger.close(); await ledger.close();
  assert.deepEqual(f.calls.filter(c => typeof c === "string" && c.endsWith("close")), ["ledger.close", "dir.close"], "socket joined after ledger, once");
  await ports.evidence({ grant, capture, operationId: "op-a", maximumRecords: 2, maximumRecordBytes: 9, maximumTotalBytes: 18 });
  const e = f.calls.find(c => c.evidence).evidence;
  assert.equal(e.lifetime, f.life); assert.equal(e.root, "/run/cat-op-a");
  const assertMayStartRequest = () => {}, publishCoverage = () => {};
  await ports.wire({ grant, capture, operationId: "op-a", profile: "P", maximumRecordBytes: 9, maximumTotalBytes: 18,
    assertMayStartRequest, publishCoverage });
  const w = f.calls.find(c => c.wire).wire;
  assert.equal(w.lifetime, f.life); assert.deepEqual(w.observation, { h1: true });
  assert.equal(w.assertMayStartRequest, assertMayStartRequest);
  assert.throws(() => ports.wire({ grant, capture, operationId: "op-a", profile: "P", maximumRecordBytes: 9,
    maximumTotalBytes: 18, assertMayStartRequest, publishCoverage }), /REPLAY_NO_REOPEN/, "synchronous replay refusal");
  assert.equal(f.calls.filter(c => c.wire).length, 1);
});

test("producer refuses replay, foreign/retired lifetime and non-paid original admission before construction", async () => {
  const f = fixture(); f.produce(f.life);
  assert.throws(() => f.produce(f.life), /PAID_ORIGINAL_RESERVATION_UNAVAILABLE_NO_REOPEN/);
  assert.throws(() => f.produce(Object.freeze({})), /original host lifetime/);
  const r = fixture(); r.revoke();
  assert.throws(() => r.produce(r.life), /original host lifetime/); assert.deepEqual(r.calls, ["current"]);
  for (const options of [{ mode: "offline-only" }, { effects: ["execute-offline"] }, { paidApproval: "none" }]) {
    const g = fixture(options);
    assert.throws(() => g.produce(g.life), /PAID_ORIGINAL_ADMISSION_REQUIRED/);
    assert.equal(g.paidFixedPorts.get(g.life), undefined);
    assert.throws(() => g.produce(g.life), /NO_REOPEN/, "refused admission is consumed, never retried");
  }
});

test("ports refuse per-operation replay, copied/extended input, retired lifetime and retired ports", async () => {
  const f = fixture(), ports = f.produce(f.life);
  await ports.reservation({ grant, capture, operationId: "op-a" });
  assert.throws(() => ports.reservation({ grant, capture, operationId: "op-a" }), /REPLAY_NO_REOPEN/);
  for (const bad of [{ grant, capture }, { grant, capture, operationId: "op-b", budget: 1 },
    Object.assign(Object.create({ x: 1 }), { grant, capture, operationId: "op-c" }), null])
    assert.throws(() => ports.reservation(bad), /EXACT_INPUT/);
  const before = f.calls.length;
  f.paidFixedPorts.delete(f.life);
  assert.throws(() => ports.reservation({ grant, capture, operationId: "op-d" }), /PAID_FIXED_PORTS_RETIRED/);
  const g = fixture(), other = g.produce(g.life); g.revoke();
  assert.throws(() => other.observation(), /original host lifetime/);
  assert.equal(f.calls.length, before + 1, "only the currentness check ran");
});

test("EA: paid factory branch outside its admission refuses before producing/reserving ports", () => {
  const f = fixture();
  // FW two-phase: phase A is consent-only (admission + Root ceiling, no ports); the
  // exact-approval gate moved to phase B at driver entry, before produce.
  assert.throws(() => f.paid(f.life), /PAID_ROOT_LEDGER_CEILING/);
  assert.equal(f.paidFixedPorts.get(f.life), undefined);
  assert.deepEqual(f.calls, ["current", "context"], "phase A admission only; producer (and its one-use reservation) never reached");
  assert.throws(() => f.paid(f.life), /PAID_ORIGINAL_RESERVATION_UNAVAILABLE_NO_REOPEN/);
  assert.equal(f.paidFixedPorts.get(f.life), undefined);
  // Producer remains one-use and reachable only directly in this source-derived fixture.
  f.produce(f.life); assert.throws(() => f.produce(f.life), /NO_REOPEN/);
});

test("no exported issuer/hook; execution gates E1/E2 and SDK import latch stay closed", async () => {
  assert.deepEqual(Object.keys(production).sort(), ["assertWorkflowGoalNativePublicationStart",
    "prepareWorkflowGoalNativeExecutionEvidence", "reserveWorkflowGoalNativeFactory"]);
  assert.doesNotMatch(source, /export\s+(const|function|let)\s+(paidFixedPorts|paidPortUses|produceWorkflowGoalPaidFixedPorts)/);
  const supplier = await readFile(new URL("../../src/goal-initial-sdk-native-supplier.ts", import.meta.url), "utf8");
  assert.match(supplier, /ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED(: boolean)?\s*=\s*false;/);
  const tools = await readFile(new URL("../../src/workflow-goal-workspace-tools.ts", import.meta.url), "utf8");
  assert.match(tools, /initialSdkEntryAdmitted: boolean = false/);
  // T17: E2 is the single conditional original-message gate; paid has no
  // composition, so it is never qualified and still throws for paid.
  const e2 = runtimeSource.indexOf("await assertWorkflowGoalExecutionAdmissionQualified(policy.definition");
  const gate = runtimeSource.indexOf("function assertWorkflowGoalExecutionAdmissionQualifiedNow("); // DZ F5: single throw lives in the sync form
  assert.ok(e2 > 0 && gate > 0 && runtimeSource.slice(gate, gate + 600).includes("throw"), "E2 still throws on execution declaration");
  assert.match(runtimeSource, /mode !== "offline-only" \|\| !authority\.allowedEffects\.includes\("execute-offline"\)\) return false;/);
});
