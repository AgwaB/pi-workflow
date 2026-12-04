// GS: the native factory registers host work and the engine looks it up in the
// SAME original queue. Paid and offline lanes must derive the work id the same
// way (one shared helper); lanes stay separate by queue/factory ownership and
// by their lane-specific operation ids, never by a divergent queue id.
// Source-derived fixtures only: no lifetime, consent, approval, SDK or port.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import * as hostWork from "../../.tmp/unit/goal-host-work.js";

const factorySource = await readFile(new URL("../../src/goal-execution-native-factory.ts", import.meta.url), "utf8");
const engineSource = await readFile(new URL("../../src/engine.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("factory.ts", factorySource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const selected = new Set(["reservations", "paidReservations", "paidPhaseA", "stageCheck", "fail",
  "reserveWorkflowGoalPaidNativeFactory", "reserveWorkflowGoalNativeFactory", "PAID_ROOT_REQUEST_LEDGER", "PAID_PROFILE_ID"]);
const nodes = ast.statements.filter(node => selected.has(node.name?.text) ||
  (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => selected.has(d.name.getText(ast)))));
const js = ts.transpileModule(nodes.map(n => n.getText(ast)).join("\n"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText.replace(/\bexport /g, "");

/** Map-backed queue fake: records exactly the ids the factory stages; runs no work. */
function fakeQueue() {
  const items = new Map();
  return { items, stage(identity, _work) {
    assert.ok(!items.has(identity.id), "no duplicate stage");
    const observed = Object.freeze({ id: identity.id, fingerprint: identity.fingerprint, phase: "staged" });
    items.set(identity.id, observed); return observed;
  }, observe: id => items.get(id), holdStarts: () => ({ release() {}, deny() {} }), stop: async () => {} };
}

function reserve(mode) {
  const life = Object.freeze({ lane: mode }), queues = [];
  const execution = Object.freeze({ ...(mode === "offline" ? { mode: "offline-only" } : {}), paidApproval: "required",
    limits: Object.freeze({ jobs: 2, campaignRequests: 2 }) });
  const context = Object.freeze({ rootRunId: "SOURCE-DERIVED-NONAUTHORITY", execution, requestCap: 2,
    allowedEffects: Object.freeze(mode === "offline" ? ["execute-offline"] : ["request-benchmark"]) });
  const inject = {
    assertWorkflowGoalHostLifetimeCurrent: h => assert.equal(h, life),
    assertWorkflowGoalHostPostProducerGenerationCurrent: h => assert.equal(h, life),
    workflowGoalHostExecutionContext: () => context,
    workflowGoalOfflineExecutionProfile: () => Object.freeze({ id: "fixture-offline", kind: "offline" }),
    createGoalHostWorkQueue: () => { const q = fakeQueue(); queues.push(q); return q; },
    obj: () => () => {}, nat: () => {}, digest: () => {}, id: () => {}, parse: v => v,
    goalHash: () => "h".repeat(64), goalJson: v => JSON.stringify(v), revokeWorkflowGoalHostLifetime: async () => {},
    goalHostGenerationWorkId: hostWork.goalHostGenerationWorkId,
  };
  const factory = new Function(...Object.keys(inject), `${js}\nreturn reserveWorkflowGoalNativeFactory;`)(...Object.values(inject))(life);
  return { factory, queue: queues[0] };
}

/** The engine's ORIGINAL reconcile lookup expression, evaluated as written in engine.ts. */
function engineReconcileLookup() {
  const marker = "const observed = generation === undefined ? undefined : queue?.observe(";
  const line = engineSource.split("\n").find(l => l.includes(marker));
  assert.ok(line, "engine reconcile host-work lookup present");
  const expression = line.slice(line.indexOf(marker) + marker.length - "queue?.observe(".length).trim().replace(/;$/, "");
  return new Function("queue", "generation", "goalHostGenerationWorkId", `return ${expression};`);
}

const fingerprint = "f".repeat(64);
for (const lane of ["paid", "offline"]) {
  test(`GS ${lane} factory work is found by the engine's reconcile lookup (no 'Original host work unavailable')`, () => {
    const { factory, queue } = reserve(lane);
    assert.equal(factory.queue, queue);
    const staged = factory.stageGeneration({ generation: 1, fingerprint });
    assert.equal(staged.phase, "staged");
    const observed = engineReconcileLookup()(factory.queue, 1, hostWork.goalHostGenerationWorkId);
    assert.ok(observed, `engine lookup must find ${lane} work; staged ids: ${[...queue.items.keys()]}`);
    assert.equal(observed, staged);
    assert.notEqual(hostWork.goalHostWorkBlockedMessage(observed), hostWork.goalHostWorkBlockedMessage(undefined) + "x");
    assert.equal(engineReconcileLookup()(factory.queue, 2, hostWork.goalHostGenerationWorkId), undefined, "other generation never matches");
  });
}

test("GS lanes stay separate: one queue per factory, lane-specific operation ids, same canonical work id", () => {
  const paid = reserve("paid"), offline = reserve("offline");
  assert.notEqual(paid.queue, offline.queue);
  paid.factory.stageGeneration({ generation: 1, fingerprint });
  assert.equal(offline.queue.observe(hostWork.goalHostGenerationWorkId(1)), undefined, "paid work never satisfies an offline queue lookup");
  offline.factory.stageGeneration({ generation: 1, fingerprint });
  assert.deepEqual([...paid.queue.items.keys()], [...offline.queue.items.keys()]);
  assert.ok(/paid-generation-|paid-\$\{goalHash/.test(factorySource), "paid operation id remains lane-specific");
  assert.ok(factorySource.includes("`offline-generation-${identity.generation}`"), "offline operation id remains lane-specific");
});

test("GS canonical helper is the only host-work generation id derivation", () => {
  assert.equal(typeof hostWork.goalHostGenerationWorkId, "function");
  assert.equal(hostWork.goalHostGenerationWorkId(3), "generation-3");
  assert.throws(() => hostWork.goalHostGenerationWorkId(-1));
  assert.throws(() => hostWork.goalHostGenerationWorkId(undefined));
  for (const [name, text] of [["engine", engineSource], ["factory", factorySource]]) {
    assert.doesNotMatch(text, /observe\(`(?:paid-)?generation-/, `${name} observe uses the helper`);
    assert.doesNotMatch(text, /id: `(?:paid-)?generation-/, `${name} stage uses the helper`);
    assert.doesNotMatch(text, /workId = [^;]*`generation-/, `${name} workId uses the helper`);
  }
  assert.ok((engineSource.match(/goalHostGenerationWorkId\(/g) ?? []).length >= 3);
  assert.ok((factorySource.match(/goalHostGenerationWorkId\(/g) ?? []).length >= 5);
});
