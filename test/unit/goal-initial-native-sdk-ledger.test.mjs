import './helpers/goal-initial-native-guards.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path'; import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { guardCounts } from './helpers/goal-initial-native-guards.mjs';
import { createMemoryHeadlessRuntime } from '../../tools/release/goal-sdk-memory-runtime.mjs';
import { laneSdkPackage, initialSdkSkip, initialSdkTest as test } from './helpers/initial-sdk-lane.mjs';
const { composeInitialNativeRequestBridge } = initialSdkSkip ? {} : await import('../../tools/release/goal-initial-sdk-native-bridge.mjs');
const root = initialSdkSkip ? undefined : await realpath(await mkdtemp(join(tmpdir(), 'gin-')));
const SDK = initialSdkSkip ? undefined : laneSdkPackage();
const sdk = initialSdkSkip ? undefined : await import(pathToFileURL(join(SDK, 'dist/index.js')));
const ai = initialSdkSkip ? undefined : await import(pathToFileURL(join(SDK, 'node_modules/@earendil-works/pi-ai/dist/index.js')));
const { AuthStorage } = initialSdkSkip ? {} : await import(pathToFileURL(join(SDK, 'dist/core/auth-storage.js')));
const { createGoalRequestBudget } = await import('../../.tmp/unit/workflow-goal-workspace-tools.js');
const { observeInitialSdkOwnedAuth, joinInitialSdkOwnedCleanup } = await import('../../.tmp/unit/goal-initial-sdk-auth-operation.js');
const KEY = 'sk-NONSECRET_BN_INITIAL_NATIVE_ONLY';
if (!initialSdkSkip) await mkdir(join(root, 'fixtures'), { recursive: true, mode: 0o700 });
function responses(zeroUsage = false) {
 const item = { type: 'message', id: 'bn-item', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'BN_NATIVE_OK', annotations: [] }] };
 const response = { id: 'bn-response', object: 'response', model: 'gpt-4o', status: 'completed', output: [item], usage: { input_tokens: zeroUsage ? 0 : 1, output_tokens: zeroUsage ? 0 : 1, total_tokens: zeroUsage ? 0 : 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
 return [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
  { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
  { type: 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta: 'BN_NATIVE_OK' },
  { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }]
  .map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}
async function ledgerFixture() {
 const directory = await mkdtemp(join(root, 'fixtures/ledger-')); await mkdir(join(directory, 'evidence'));
 // Controlled peer/ACK fixture ONLY: never an original SSH peer or Goal/H1.
 const budget = createGoalRequestBudget(80), peer = Object.freeze({ fixture: true }), owner = Object.freeze({ fixture: true });
 const current = async () => 'NONSECRET_FIXED_TECHNICAL_AUTHORITY', live = () => {};
 const operate = (id, commitment, action, extra = {}) => budget.operate({ id, commitment, action, evidenceRoot: join(directory, 'evidence'), peer, current, live, ...extra });
 const claim = (id, commitment) => budget.captureInitialAuthReservation({ owner, id, commitment, peer, authority: 'NONSECRET_FIXED_TECHNICAL_AUTHORITY' });
 const consume = (id, commitment, claim) => budget.consumeInitialAuthReservation({ owner, id, commitment, peer, claim });
 const intent = (id, commitment, claim, extra = {}) => budget.operateInitialIntent({ owner, id, commitment, peer, claim, current, live, ...extra });
 const records = async () => Promise.all((await readdir(join(directory, 'evidence'))).map(async name => JSON.parse(await readFile(join(directory, 'evidence', name), 'utf8'))));
 return { budget, peer, owner, current, live, operate, claim, consume, intent, records, evidenceRoot: join(directory, 'evidence') };
}
// Controlled peer technical contrast ONLY. The existing fixture denies ALL
// socket connects, including Unix sockets; keep that guard unchanged. Real
// ordinary/native local adapters are exercised in root-ledger-integration.
// This helper is NOT the paid factory, an original Goal or genuine consent.
async function competingProducers(ledger) {
 const operations = [];
 for (const role of ['worker', 'verifier', 'native-port']) {
  const peer = Object.freeze({ fixture: role }), id = `dk-${role}`, commitment = '3'.repeat(64);
  const operate = (action, known) => ledger.budget.operate({ id, commitment, action, known, peer,
   evidenceRoot: ledger.evidenceRoot, current: ledger.current, live: ledger.live });
  await operate('reserve'); await operate('release'); operations.push(operate);
 }
 await ledger.budget.assertRequestLaunchAdmissible();
 ledger.budget.assertStableLaunchCurrent();
 let fakeSends = 0; fakeSends++; // No callback/await between guard and fake send.
 return { fakeSends, settle: () => Promise.all(operations.map(operate => operate('settle', true))) };
}
for (const kind of ['normal', 'auth-refused', 'send-unknown', 'zero-usage']) test('actual SAME fixed SDK native Responses + original ledger: ' + kind, async () => {
 const ledger = await ledgerFixture(), peers = await competingProducers(ledger), folder = await mkdtemp(join(root, 'fixtures/native-'));
 let peersSettled = false;
 const settlePeers = async () => { if (!peersSettled) { peersSettled = true; await peers.settle(); } };
 for (const name of ['workspace', 'agent', 'discovery']) await mkdir(join(folder, name), { mode: 0o700 });
 const counters = { reserve: 0, release: 0, auth: 0, wire: 0, fetch: 0, before: 0, after: 0, stream: 0, settlementAck: 0 };
 const originalFetch = globalThis.fetch;
 globalThis.fetch = async (url, init) => {
  counters.fetch++; assert.equal(counters.reserve, 1); assert.equal(counters.auth, 1); assert.equal(counters.wire, 1);
  assert.equal(url, 'https://api.openai.com/v1/responses'); assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${KEY}`);
  const body = JSON.parse(init.body); assert.equal(body.model, 'gpt-4o'); assert.equal(body.max_output_tokens, 64);
  if (kind === 'send-unknown') throw Error('NONSECRET sent outcome lost');
  return new Response(responses(kind === 'zero-usage'), { headers: { 'content-type': 'text/event-stream' } });
 };
 let runtime, host, bridge;
 const resources = new Set();
 try {
  const events = sdk.createEventBus(); events.on('bn-observed', key => counters[key]++);
  const observer = join(folder, 'observer.mjs');
  await writeFile(observer, `export default pi => { pi.on('before_provider_request', event => { pi.events.emit('bn-observed','before'); return {...event.payload,max_output_tokens:64}; }); pi.on('after_provider_response', () => pi.events.emit('bn-observed','after')); pi.on('provider_stream_event', () => pi.events.emit('bn-observed','stream')); };\n`);
  const loaded = await sdk.discoverAndLoadExtensions([observer], join(folder, 'discovery'), join(folder, 'agent'), events);
  const args = ['--print','--mode','json','--no-context-files','--no-skills','--no-extensions','--exclude-tools','subagent','--no-session','--system-prompt','NONSECRET technical fixture','--model','openai/gpt-4o','--thinking','off','--no-tools','--extension',observer,'Return BN_NATIVE_OK.'];
  const prepared = await createMemoryHeadlessRuntime({ sdk, ai, args, loaded, cwd: join(folder, 'workspace'), agentDir: join(folder, 'agent') }); runtime = prepared.runtime;
  host = await sdk.ModelRuntime.create({ credentials: AuthStorage.inMemory({ openai: { type: 'api_key', key: KEY } }), modelsStore: new ai.InMemoryModelsStore(), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  const model = host.getModel('openai','gpt-4o'); let savedClaim, last;
  bridge = composeInitialNativeRequestBridge({ agent: runtime.session.agent, declaredModel: 'openai/gpt-4o', createAssistantMessageEventStream: ai.createAssistantMessageEventStream,
   async exchange(data, _binding, requestSignal) {
    const { id, commitment, action } = data; last = { id, commitment };
    if (action === 'initial-reserve') { counters.reserve++; await ledger.operate(id, commitment, 'reserve', { initialIntent: ledger.owner }); }
    else if (action === 'release') { counters.release++; await ledger.operate(id, commitment, 'release'); savedClaim = ledger.claim(id, commitment); }
    else if (action === 'initial-auth') {
     counters.auth++; assert.equal(counters.reserve,1); assert.equal(counters.release,1); ledger.consume(id, commitment, savedClaim);
     const hold = ledger.budget.beginHold();
     assert.equal(hold.inFlight(), 4, 'controlled worker/verifier + native port + initial share one in-flight ledger'); hold.release();
     if (kind === 'auth-refused') { await settlePeers(); return { status: 'denied' }; }
     const proof = host.captureRequestAuthProvenance(model), view = host.getRequestAuthProvenanceView(proof), signal = requestSignal;
     const operation = host.startRequestAuthOperation(model, proof, { signal, credentialEffects: 'no-refresh-no-command', timeoutMs: 30000 });
     const observed = observeInitialSdkOwnedAuth({ operation, readView: () => host.getRequestAuthOperationView(operation), provider: 'openai', model: 'gpt-4o', epoch: view.epoch, signal, timeoutMs: 30000,
      check() { host.getRequestAuthProvenanceView(proof); }, register(resource) { resources.add(resource); } });
     const result = await observed.response; assert.equal(result.ok,true); return { status: 'resolved', auth: result.auth };
    } else if (action === 'initial-wire') {
     counters.wire++;
     // Queue controlled ordinary/native-port settlements alongside the SAME initial
     // intent binding; auth/wire do not reserve a second allowance.
     await Promise.all([settlePeers(), ledger.intent(id, commitment, savedClaim, { wireCommitment: data.wireCommitment })]);
    }
    else if (action === 'initial-unsent') await ledger.intent(id, commitment, savedClaim, { unsent: data.unsent });
    else {
     await ledger.operate(id, commitment, action, { known: data.known });
     if (action === 'settle' && data.known === true) {
      // Controlled peer models its final ACK explicitly; it is NOT original SSH/H1 authority.
      assert.equal(await ledger.budget.settledRequestCount(), null);
      await ledger.budget.acknowledgeInitialSettlement({ owner: ledger.owner, claim: savedClaim, id, commitment,
       peer: ledger.peer, current: ledger.current, live: ledger.live, action, known: data.known,
       result: { status: 'acknowledged' } });
      counters.settlementAck++;
     }
    }
    return { status: 'acknowledged' };
   } });
  await sdk.runPrintMode(runtime, { mode: 'json', messages: ['Return BN_NATIVE_OK.'] });
  if (kind === 'send-unknown' || kind === 'zero-usage') await assert.rejects(bridge.settle()); else await bridge.settle();
  const allRecords = await ledger.records(), records = allRecords.filter(record => record.initialIntent === true);
  assert.equal(allRecords.length,4); assert.equal(records.length,1); assert.equal(counters.reserve,1); assert.equal(counters.auth,1);
  assert.equal(counters.fetch, kind === 'auth-refused' ? 0 : 1);
  if (kind === 'normal') {
   assert.equal(runtime.session.getLastAssistantText(), 'BN_NATIVE_OK'); assert.equal(await ledger.budget.settledRequestCount(),4);
   assert.equal(records[0].phase,'settled'); assert.equal(typeof records[0].wireCommitment,'string');
   assert.equal(counters.before,1); assert.equal(counters.after,1); assert.equal(counters.stream,5); assert.equal(counters.settlementAck,1);
   // Replay cannot consume another request or send again.
   await assert.rejects(ledger.intent(last.id,last.commitment,savedClaim,{wireCommitment:'b'.repeat(64)}));
   // Genuine fixed AgentSession summary branches remain explicitly refused.
   // These are NOT advertised as separately-owned summarization support.
   let target;
   for (let i=0;i<24;i++) { const id=runtime.session.sessionManager.appendMessage({role:'user',content:'NONSECRET bounded history '+i+': '+'bounded-history '.repeat(900),timestamp:Date.now()}); target??=id; }
   const beforeSummary = { ...counters }, beforeRecords = await ledger.records();
   const originalPrepare = runtime.session.agent.prepareRequest;
   for (const [name, summarize, message] of [
    ['compact', () => runtime.session.compact(), 'Summarization failed: Goal initial SDK request refused'],
    ['navigateTreeSummary', () => runtime.session.navigateTree(target,{summarize:true}), 'Branch summarization failed: Goal initial SDK request refused'],
   ]) {
    await assert.rejects(summarize(), error => {
     assert.equal(error.message, message);
     assert.ok(!error.message.includes(KEY));
     return true;
    });
    // A summary cannot borrow the consumed ordinary frame or open another
    // reservation/auth/wire/fetch/terminal, even after a successful request.
    assert.deepEqual(counters, beforeSummary, name);
    assert.deepEqual(await ledger.records(), beforeRecords, name);
    assert.equal(runtime.session.agent.prepareRequest, originalPrepare);
    assert.equal(runtime.session.agent.getApiKey('openai'), undefined);
    assert.equal(bridge.summarySupport, 'refused-without-separately-owned-auth');
   }
   assert.equal(counters.reserve,1); assert.equal(counters.auth,1); assert.equal(counters.fetch,1);
  } else if (kind === 'auth-refused') {
   assert.equal(records[0].phase,'settled'); assert.equal(records[0].unsent,'auth-refused'); assert.equal(records[0].wireCommitment,undefined);
   assert.equal(await ledger.budget.settledRequestCount(),4); // all four charged, including auth-refused; NEVER a token refund
  } else {
   assert.equal(records[0].phase,'unknown'); assert.equal(await ledger.budget.settledRequestCount(),null); assert.throws(() => ledger.budget.assertLaunchCurrent());
   await assert.rejects(ledger.operate(last.id, last.commitment, 'reserve', { initialIntent: ledger.owner }), /no replay/);
   await assert.rejects(ledger.operate('NONSECRET-no-retry', last.commitment, 'reserve'), /UNKNOWN/);
   assert.equal(counters.fetch, 1, 'print completion/zero usage/unknown never triggers a second send');
  }
  assert.ok(allRecords.filter(record => !record.initialIntent).every(record => record.phase === 'settled'));
  console.log('DK_T05_NATIVE:'+JSON.stringify({ scope:'CONTROLLED_PEER_SHARED_LEDGER_NOT_ROOT_PAID', kind, cap:80,
   ordinary:2, nativePort:peers.fakeSends, reservations:allRecords.length, initialReserve:counters.reserve,
   fetch:counters.fetch, settled:await ledger.budget.settledRequestCount() }));
  assert.equal(runtime.services.modelRuntime.getRegisteredProviderConfig('openai'),undefined);
  assert.equal(runtime.services.modelRuntime.getRegisteredNativeProvider('openai'),undefined);
  prepared.assertCurrentProfile(); bridge.assertCurrent();
  for (const resource of resources) resource.stop(); await joinInitialSdkOwnedCleanup(Promise.resolve(), resources);
  console.log('BN_OBSERVATION:'+JSON.stringify({ scope:'CONTROLLED_PEER_NONSECRET_COMPONENT_NOT_GOAL_H1', kind, counters, phase:records[0].phase, guards:guardCounts() }));
 } finally {
  bridge?.retire(); await runtime?.dispose(); await host?.settleCredentialWrites(); globalThis.fetch = originalFetch;
  // Controlled peers have no transports/resources to drain.
 }
 assert.deepEqual(guardCounts(), { modelNetwork:0, commands:0, userSettingsOrCredentialReads:0 });
});

test('intent custody rejects foreign peer/claim/replay and cannot settle before wire binding', async () => {
 const f = await ledgerFixture(), id = 'NONSECRET-negative', commitment = 'a'.repeat(64);
 await f.operate(id,commitment,'reserve',{initialIntent:f.owner}); await f.operate(id,commitment,'release');
 const claim = f.claim(id,commitment); f.consume(id,commitment,claim);
 for (const extra of [{peer:{}},{claim:{}},{owner:{}}]) await assert.rejects(f.intent(id,commitment,claim,{wireCommitment:'c'.repeat(64),...extra}));
 await assert.rejects(f.operate(id,commitment,'settle',{known:true})); assert.equal(await f.budget.settledRequestCount(),null);
});
test('stale currentness after original intent ACK is UNKNOWN, not a refund', async () => {
 const f=await ledgerFixture(),id='NONSECRET-stale',commitment='f'.repeat(64);
 await f.operate(id,commitment,'reserve',{initialIntent:f.owner});await f.operate(id,commitment,'release');const claim=f.claim(id,commitment);f.consume(id,commitment,claim);
 await assert.rejects(f.intent(id,commitment,claim,{wireCommitment:'a'.repeat(64),current:async()=> 'NONSECRET-REPLACEMENT'}));
 assert.equal(await f.budget.settledRequestCount(),null);assert.equal((await f.records())[0].phase,'unknown');
});
test('disconnect after native wire binding keeps binding evidence and poisons without refund',async()=>{
 const f=await ledgerFixture(),id='NONSECRET-disconnect',commitment='1'.repeat(64);
 await f.operate(id,commitment,'reserve',{initialIntent:f.owner});await f.operate(id,commitment,'release');const claim=f.claim(id,commitment);f.consume(id,commitment,claim);
 await f.intent(id,commitment,claim,{wireCommitment:'2'.repeat(64)});await f.budget.disconnect(f.peer);
 const record=(await f.records())[0];assert.equal(record.phase,'unknown');assert.equal(record.wireCommitment,'2'.repeat(64));assert.equal(await f.budget.settledRequestCount(),null);
});
test('auth-only cancellation consumes the reservation and cannot be reused', async () => {
 const f = await ledgerFixture(), id='NONSECRET-cancel', commitment='d'.repeat(64);
 await f.operate(id,commitment,'reserve',{initialIntent:f.owner}); await f.operate(id,commitment,'release'); const claim=f.claim(id,commitment); f.consume(id,commitment,claim);
 await f.intent(id,commitment,claim,{unsent:'cancelled-before-send'}); assert.equal(await f.budget.settledRequestCount(),1);
 await assert.rejects(f.operate(id,commitment,'reserve',{initialIntent:f.owner}));
 await assert.rejects(f.intent(id,commitment,claim,{wireCommitment:'e'.repeat(64)}));
});
