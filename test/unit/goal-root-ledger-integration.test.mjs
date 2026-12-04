// T05: controlled technical contrasts, NOT qualified Root/paid/H1 positives.
// Real ordinary + native LOCAL budget adapters retain one fixture budget.
// Initial peers/authority strings below are explicitly synthetic, never issuers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGoalRequestBudget, openGoalRequestBudgetChannel, GoalHeldRequestDenied, GoalRequestLedgerPending } from '../../.tmp/unit/workflow-goal-workspace-tools.js';
import { openGoalExecutionRequestBudgetChannel } from '../../.tmp/unit/goal-execution-channel.js';
import { openGoalAuthenticatedLocalSession } from '../../.tmp/unit/goal-authenticated-local-channel.js';
import { workflowGoalHostRequestBudget } from '../../.tmp/unit/goal-workflow-runtime.js';
import { bindWorkflowGoalSdkHost, workflowGoalInitialSdkPortAvailable } from '../../.tmp/unit/goal-execution-sdk-host.js';
import { INITIAL_SDK_PACKAGE } from '../../.tmp/unit/goal-initial-sdk-source.js';
const commitment = 'a'.repeat(64), authority = 'NONSECRET_CONTROLLED_PEER_NOT_ROOT';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

initialSdkTest('T05 producer source retains original budget; installed-host prerequisite remains refused', async () => {
 const source = await readFile(new URL('../../src/goal-workflow-runtime.ts', import.meta.url), 'utf8');
 const native = await readFile(new URL('../../src/goal-execution-native-budget.ts', import.meta.url), 'utf8');
 // SOURCE identity observations only, not a runtime original-Root positive.
 assert.match(source, /attemptKey, model: compiled\.runtime\.model!, budget: engine\.budget!/);
 assert.match(source, /const budget = originalGoalHostLifetime\(handle\)\.engine\.budget;/);
 assert.match(source, /engine\.budget !== state\.engine\.budget \|\| engine\.requestAttempts !== state\.engine\.requestAttempts/);
 assert.match(native, /const budget = workflowGoalHostRequestBudget\(lifetime\);/);
 assert.match(native, /openGoalExecutionRequestBudgetChannel\(\{ budget, evidenceRoot/);
 assert.doesNotMatch(native, /createGoalRequestBudget\(/);
 for (const fake of [{}, { budget: createGoalRequestBudget(80) }])
  assert.throws(() => workflowGoalHostRequestBudget(fake), /original host lifetime required/);
 let effects = 0;
 const unreachable = () => { effects++; throw Error('NONSECRET_FORBIDDEN'); };
 const registry = { getAvailable: unreachable, captureRequestAuthProvenance: unreachable, getRequestAuthProvenanceView: unreachable,
  getApiKeyAndHeadersWithProvenance: unreachable, startRequestAuthOperation: unreachable, getRequestAuthOperationView: unreachable };
 const host = {};
 assert.equal(bindWorkflowGoalSdkHost(host, registry, join(INITIAL_SDK_PACKAGE, 'node_modules/@earendil-works/pi-ai'), '1.5.2').available, true);
 assert.equal(workflowGoalInitialSdkPortAvailable(host), false, 'T01/T02 source seam is not installed registry/Core qualification');
 assert.equal(effects, 0);
});

async function fixture(t) {
 const root = await realpath(await mkdtemp(join(tmpdir(), 'dkl-'))), evidenceRoot = join(root, 'e');
 await mkdir(evidenceRoot);
 const budget = createGoalRequestBudget(80), stop = new AbortController(), closers = [], operations = [];
 const original = budget.operate;
 budget.operate = function(input) { assert.strictEqual(this, budget); operations.push(input); return original.call(this, input); };
 const current = async () => authority, live = () => {};
 let unknown = false;
 t.after(async () => {
  const failures = [];
  for (const close of closers.reverse()) try { await close(); } catch (error) {
   if (!unknown || !/UNKNOWN|unsettled|retired/.test(String(error))) failures.push(error);
  }
  await rm(root, { recursive: true, force: true });
  if (failures.length) throw new AggregateError(failures, 'T05 owned channel cleanup');
 });
 const operate = (id, action, extra = {}) => budget.operate({ id, action, commitment, evidenceRoot, current, live, peer: seedPeer, ...extra });
 const seedPeer = Object.freeze({ fixture: 'seed' });
 const records = async () => Promise.all((await readdir(evidenceRoot)).map(async file => JSON.parse(await readFile(join(evidenceRoot, file), 'utf8'))));
 async function ordinary(role) {
  const channel = await openGoalRequestBudgetChannel({ directory: join(root, role), evidenceRoot,
   identity: { fixture: role }, attemptKey: role, model: 'fixture/no-provider', budget, current, live, stopped: stop.signal });
  const text = await readFile(channel.extensionPath, 'utf8'), marker = 'registerGoalRequestBudget(pi, ';
  const binding = JSON.parse(text.slice(text.indexOf(marker) + marker.length, text.lastIndexOf(', "fixture/no-provider");')));
  const client = await openGoalAuthenticatedLocalSession(binding);
  closers.push(async () => { await client.close(); await channel.drain(); });
  return { ack: (action, known) => client.exchange({ id: role, commitment, action, ...(action === 'settle' ? { known } : {}) }, { operationId: role, fingerprint: commitment }) };
 }
 async function adapter() {
  const channel = await openGoalExecutionRequestBudgetChannel({ budget, evidenceRoot, socketPath: join(root, 'n.sock'),
   attemptKey: 'native', prefix: 'native', current, live, stopped: stop.signal });
  closers.push(() => channel.close()); return channel;
 }
 async function initial(id) {
  const owner = Object.freeze({ fixture: 'initial-owner' }), peer = Object.freeze({ fixture: id });
  await operate(id, 'reserve', { peer, initialIntent: owner }); await operate(id, 'release', { peer });
  const claim = budget.captureInitialAuthReservation({ owner, peer, id, commitment, authority });
  budget.consumeInitialAuthReservation({ owner, peer, id, commitment, claim });
  return { peer, claim, owner,
   intent: extra => budget.operateInitialIntent({ owner, peer, id, commitment, claim, current, live, ...extra }),
   settle: () => operate(id, 'settle', { peer, known: true }),
   ack: () => budget.acknowledgeInitialSettlement({ owner, peer, id, commitment, claim, current, live, action: 'settle', known: true, result: { status: 'acknowledged' } }) };
 }
 return { budget, operate, records, ordinary, adapter, initial, operations, current, live, evidenceRoot, unknown() { unknown = true; } };
}

test('T05 same 80-cap ledger: ordinary worker/verifier + initial auth-refused + native adapter, no refund or duplicate allowance', async t => {
 const f = await fixture(t);
 for (let i = 0; i < 76; i++) {
  await f.operate(`seed-${i}`, 'reserve'); await f.operate(`seed-${i}`, 'release'); await f.operate(`seed-${i}`, 'settle', { known: true });
 }
 const worker = await f.ordinary('worker'), verifier = await f.ordinary('verifier');
 for (const producer of [worker, verifier]) {
  assert.deepEqual(await producer.ack('reserve'), { status: 'acknowledged' });
  assert.deepEqual(await producer.ack('release'), { status: 'acknowledged' });
 }
 const initial = await f.initial('initial'), native = await f.adapter();
 const token = await native.reserve({ id: 'one', commitment }); await native.release(token);
 const hold = f.budget.beginHold(); assert.equal(hold.inFlight(), 4); hold.release();
 assert.equal((await f.records()).length, 80);
 for (const id of ['ordinary-over-cap', 'initial-over-cap', 'native-over-cap'])
  await assert.rejects(f.operate(id, 'reserve'), { message: 'Goal request cap exhausted' });
 await f.budget.assertRequestLaunchAdmissible();
 native.assertDispatchCurrent(token, commitment);
 let fakeSends = 0; fakeSends++; // No callback or await between final guard and fake send.
 await Promise.all([worker.ack('settle', true), verifier.ack('settle', true), native.settle(token, true), initial.intent({ unsent: 'auth-refused' })]);
 assert.equal(fakeSends, 1); assert.equal(await f.budget.settledRequestCount(), 80);
 const records = await f.records(); assert.equal(records.length, 80); assert.ok(records.every(record => record.phase === 'settled'));
 assert.equal(records.filter(record => record.initialIntent).length, 1);
 assert.equal(records.find(record => record.initialIntent).unsent, 'auth-refused');
 assert.equal(records.find(record => record.initialIntent).wireCommitment, undefined);
 assert.equal(f.operations.filter(input => input.action === 'reserve' && input.initialIntent).length, 1);
 await assert.rejects(f.operate('after-auth-refused', 'reserve'), { message: 'Goal request cap exhausted' });
 console.log('DK_T05_CAP:'+JSON.stringify({ scope:'REAL_LOCAL_ADAPTERS_CONTROLLED_INITIAL_NOT_ROOT_PAID', cap:80, settled:80, fakeSends, inFlight:4 }));
});

test('T05 held native/initial denials allocate nothing while already released ordinary settles', async t => {
 const f = await fixture(t), worker = await f.ordinary('worker'), native = await f.adapter();
 await worker.ack('reserve'); await worker.ack('release');
 const hold = f.budget.beginHold(), entered = deferred(), original = f.budget.operate;
 let starts = 0;
 f.budget.operate = function(input) { const result = original.call(this, input); if (input.action === 'reserve' && ++starts === 2) entered.resolve(); return result; };
 // Native adapter captured the existing method before instrumentation; observe
 // the held initial operation and actual hold waiter instead of changing it.
 const initialPending = f.operate('held-initial', 'reserve').then(() => ({ ok:true }), error => ({ error }));
 const nativePending = native.reserve({ id:'held-native', commitment }).then(() => ({ ok:true }), error => ({ error }));
 // Wait for the native server to enter the same budget (the captured wrapper
 // retains f.operations). No timeout/concurrency settings are changed.
 while (!f.operations.some(input => input.id === 'native:held-native')) await new Promise(setImmediate);
 assert.equal(hold.inFlight(), 1);
 await worker.ack('settle', true); assert.equal(hold.inFlight(), 0);
 hold.deny(); hold.release();
 const [a,b] = await Promise.all([initialPending, nativePending]);
 assert.ok(a.error instanceof GoalHeldRequestDenied); assert.ok(b.error instanceof GoalHeldRequestDenied);
 assert.equal((await f.records()).length, 1); assert.equal(await f.budget.settledRequestCount(), 1);
 f.budget.operate = original;
});

test('T05 known ordinary settlement racing initial wire blocks native guard without consuming its token', async t => {
 const f = await fixture(t), worker = await f.ordinary('worker');
 await worker.ack('reserve'); await worker.ack('release');
 const initial = await f.initial('initial'), native = await f.adapter(), token = await native.reserve({ id:'one', commitment });
 await native.release(token);
 const entered = deferred(), gate = deferred(), original = f.budget.operate;
 let delayed = false;
 f.budget.operate = function(input) {
  return original.call(this, input.action === 'settle' && input.id.includes('worker') ? { ...input, current: async () => {
   if (!delayed) { delayed = true; entered.resolve(); await gate.promise; } return input.current();
  } } : input);
 };
 const settlement = worker.ack('settle', true);
 try {
  await entered.promise;
  const wire = initial.intent({ wireCommitment:'b'.repeat(64) });
  assert.throws(() => native.assertDispatchCurrent(token, commitment), GoalRequestLedgerPending);
  assert.equal(native.describe(token).phase, 'released');
  assert.equal((await f.records()).length, 3); assert.ok((await f.records()).every(record => record.phase !== 'unknown'));
  gate.resolve(); await Promise.all([settlement, wire]);
  await f.budget.assertRequestLaunchAdmissible();
  native.assertDispatchCurrent(token, commitment);
  let fakeSends = 0; fakeSends++;
  await native.settle(token, true); await initial.settle();
  assert.equal(await f.budget.settledRequestCount(), null, 'wire/usage result without its terminal ACK is not success');
  await initial.ack(); assert.equal(await f.budget.settledRequestCount(), 3); assert.equal(fakeSends, 1);
 } finally { gate.resolve(); await settlement; f.budget.operate = original; }
});

test('T05 initial terminal ACK loss poisons the same released native token; zero retries/refunds', async t => {
 const f = await fixture(t), worker = await f.ordinary('worker');
 await worker.ack('reserve'); await worker.ack('release'); await worker.ack('settle', true);
 const initial = await f.initial('initial'), native = await f.adapter(), token = await native.reserve({ id:'one', commitment });
 await native.release(token); await initial.intent({ wireCommitment:'c'.repeat(64) }); await initial.settle();
 assert.equal(await f.budget.settledRequestCount(), null);
 f.unknown(); await f.budget.disconnect(initial.peer);
 await assert.rejects(f.budget.assertRequestLaunchAdmissible(), /UNKNOWN/);
 assert.throws(() => native.assertDispatchCurrent(token, commitment), /UNKNOWN/);
 await assert.rejects(initial.ack(), /acknowledgement mismatch/);
 await assert.rejects(f.operate('no-retry', 'reserve'), /UNKNOWN/);
 assert.equal(await f.budget.settledRequestCount(), null); assert.equal((await f.records()).length, 3);
 assert.equal((await f.records()).find(record => record.id === 'initial').phase, 'unknown');
});
