// Controlled private-ledger + real original SSH callbacks. NEVER Goal/SDK authority.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import net from 'node:net';
import ssh2 from 'ssh2';
// Do not inspect/import SDK assets. Only the bootstrap FILE MATERIALIZER is stubbed;
// its SDK entry stays refused. Transport, callbacks, ledger and currentness are real.
// `namedExports` works on both CI versions; Node 22.19 predates `exports`.
mock.module('../../../.tmp/unit/goal-initial-sdk-bootstrap.js', { namedExports: {
 prepareInitialSdkBootstrap: async () => Object.freeze({ sdkEntry:'refused', assertCurrent() {} })
} });
const { createGoalRequestBudget, openGoalRequestBudgetChannel } = await import('../../../.tmp/unit/workflow-goal-workspace-tools.js');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const latch = () => Promise.withResolvers();
const fixed = 'NONSECRET_ORIGINAL_AUTHORITY';
const commitment = 'a'.repeat(64), wireCommitment = 'b'.repeat(64);
async function fixture(t, { wire = true, consumed = true } = {}) {
 const root = await mkdtemp(join(tmpdir(), 'n1-')); t.after(() => rm(root,{recursive:true,force:true}));
 const budget=createGoalRequestBudget(1), owner=Object.freeze({fixture:true}),peer=Object.freeze({fixture:true}),id='NONSECRET_INITIAL';
 const current=async()=>fixed,live=()=>{},base={id,commitment,peer,current,live,evidenceRoot:root};
 const op=(action,extra={})=>budget.operate({...base,action,...extra});
 await op('reserve',{initialIntent:owner}); await op('release');
 const claim=budget.captureInitialAuthReservation({owner,id,commitment,peer,authority:fixed});
 if(consumed) budget.consumeInitialAuthReservation({owner,id,commitment,peer,claim});
 if(wire) await budget.operateInitialIntent({owner,id,commitment,peer,claim,current,live,wireCommitment});
 const ack=(extra={})=>budget.acknowledgeInitialSettlement({owner,id,commitment,peer,claim,current,live,action:'settle',known:true,result:{status:'acknowledged'},...extra});
 const records=async()=>Promise.all((await readdir(root)).filter(n=>n.endsWith('.json')).map(async n=>JSON.parse(await readFile(join(root,n),'utf8'))));
 const state=async()=>({phase:(await records())[0].phase,count:await budget.settledRequestCount(),files:(await records()).length,wire:(await records())[0].wireCommitment});
 return {root,budget,owner,peer,id,claim,current,live,op,ack,records,state};
}
const log = (name,state) => console.log('N1_LEDGER:'+JSON.stringify({name,...state}));
async function unknown(f) {
 const s=await f.state(); assert.equal(s.count,null); assert.equal(s.phase,'unknown'); assert.equal(s.files,1); assert.equal(s.wire,wireCommitment);
 assert.throws(()=>f.budget.assertLaunchCurrent(),/UNKNOWN/); await assert.rejects(f.ack()); log('sticky-unknown',s);
}
test('N1 ledger: final ACK only counts one; before ACK remains released/in-flight',async t=>{
 const f=await fixture(t); await f.op('settle',{known:true}); const h=f.budget.beginHold();
 assert.deepEqual(await f.state(),{phase:'released',count:null,files:1,wire:wireCommitment}); log('before-ack',await f.state()); assert.equal(h.inFlight(),1);
 assert.equal(await f.ack(),true); assert.equal(h.inFlight(),0); h.release();
 assert.deepEqual(await f.state(),{phase:'settled',count:1,files:1,wire:wireCommitment});
 assert.equal((await f.records())[0].initialIntent,true);
 await assert.rejects(f.ack(),/acknowledgement mismatch/); // ACK cannot be replayed.
 assert.throws(()=>f.budget.consumeInitialAuthReservation({...f,commitment}),/replay/);
 await assert.rejects(f.op('reserve',{initialIntent:f.owner}),/already reserved/);
 await f.budget.disconnect(f.peer); assert.equal(await f.budget.settledRequestCount(),1); log('normal',await f.state());
});
test('N1 ledger: ACK stays in flight through post-publication currentness',async t=>{
 const f=await fixture(t);await f.op('settle',{known:true});const entered=latch(),release=latch();let checks=0,observed=false;
 const hold=f.budget.beginHold();const ack=f.ack({current:async()=>{if(++checks===2){entered.resolve();await release.promise;}return fixed;}});
 await entered.promise;
 try {
  assert.equal(hold.inFlight(),1);assert.equal((await f.records())[0].phase,'settled');
  assert.throws(()=>f.budget.assertStableLaunchCurrent(),/pending/);
  const count=f.budget.settledRequestCount().then(n=>{observed=true;return n;});await new Promise(setImmediate);assert.equal(observed,false);
  release.resolve();await ack;assert.equal(await count,1);assert.equal(hold.inFlight(),0);
 } finally {release.resolve();hold.release();}
 log('post-publication-currentness',await f.state());
});
for(const result of [{status:'denied'},{status:'acknowledged',extra:true}]) test('N1 ledger: refused/noncanonical ACK is sticky UNKNOWN '+JSON.stringify(result),async t=>{
 const f=await fixture(t); await f.op('settle',{known:true}); await assert.rejects(f.ack({result}),/ACK refused/); await unknown(f);
});
test('N1 ledger: missing ACK + disconnect; late ACK never recovers',async t=>{
 const f=await fixture(t);await f.op('settle',{known:true}); await f.budget.disconnect(f.peer);await unknown(f);
});
for(const stage of ['before','after','live','disconnect-during-check']) test('N1 ledger: authority/generation/currentness drift '+stage,async t=>{
 const f=await fixture(t);await f.op('settle',{known:true});let checks=0;
 await assert.rejects(f.ack({current:async()=>{
  checks++; if(stage==='disconnect-during-check') {void f.budget.disconnect(f.peer);return fixed;}
  return stage==='before'||stage==='after'&&checks===2 ? fixed+'-generation-2':fixed;
 },live:()=>{if(stage==='live')throw Error('NONSECRET retired owner');}})); await unknown(f);
});
for(const key of ['owner','claim','peer','id','commitment']) test('N1 ledger: foreign '+key+' cannot forge initial ACK',async t=>{
 const f=await fixture(t);await f.op('settle',{known:true});
 await assert.rejects(f.ack({[key]:['id','commitment'].includes(key)?'NONSECRET_FOREIGN':{}}));
 assert.equal(await f.budget.settledRequestCount(),null);assert.equal((await f.records())[0].phase,'released');await f.ack(); assert.equal(await f.budget.settledRequestCount(),1);
});
test('N1 ledger: native witness/channel cannot forge initial-auth ACK authority',async t=>{
 const f=await fixture(t);await f.op('settle',{known:true});
 await assert.rejects(f.budget.acknowledgeNativeSettlement({...f,commitment,action:'settle',known:true,result:{status:'acknowledged'},nativeSettlementChannel:undefined}));
 await assert.rejects(f.budget.acknowledgeNativeSettlement({...f,commitment,action:'settle',known:true,result:{status:'acknowledged'},nativeSettlementChannel:Symbol('foreign')}));
 assert.equal(await f.budget.settledRequestCount(),null);await f.ack();assert.equal(await f.budget.settledRequestCount(),1);
});
test('N1 ledger: unconsumed auth claim grants neither wire nor ACK authority',async t=>{
 const f=await fixture(t,{wire:false,consumed:false});
 await assert.rejects(f.budget.operateInitialIntent({...f,commitment,wireCommitment}));await assert.rejects(f.ack());
 assert.equal(await f.budget.settledRequestCount(),null);assert.equal((await f.records())[0].wireCommitment,undefined);
 f.budget.consumeInitialAuthReservation({...f,commitment});
 await f.budget.operateInitialIntent({...f,commitment,wireCommitment});await f.op('settle',{known:true});await f.ack();assert.equal(await f.budget.settledRequestCount(),1);
});
test('N1 ledger: no actual wire binding cannot settle',async t=>{
 const f=await fixture(t,{wire:false}); await assert.rejects(f.op('settle',{known:true})); await assert.rejects(f.ack()); assert.equal(await f.budget.settledRequestCount(),null);
});
for(const afterRename of [false,true]) test('N1 ledger: ACK persistence failure remains conservatively UNKNOWN '+afterRename,async t=>{
 const f=await fixture(t);await f.op('settle',{known:true});const original=fs.rename;let injected=0;
 fs.rename=async(from,to)=>{if(to.startsWith(f.root)&&!injected++){if(afterRename)await original(from,to);throw Error('NONSECRET ambiguous ACK persist');}return original(from,to);};syncBuiltinESMExports();
 try{await assert.rejects(f.ack(),/ambiguous ACK persist/);}finally{fs.rename=original;syncBuiltinESMExports();}
 assert.equal(await f.budget.settledRequestCount(),null);assert.throws(()=>f.budget.assertLaunchCurrent(),/UNKNOWN/);await assert.rejects(f.ack());
 const records=await f.records();assert.equal(records.length,1);assert.equal(records[0].wireCommitment,wireCommitment);log('ambiguous-persist',{diskPhase:records[0].phase,count:null,files:records.length});
});
test('N1 ledger: auth-only unsent remains counted, no second reservation/refund',async t=>{
 const f=await fixture(t,{wire:false});await f.budget.operateInitialIntent({...f,commitment,unsent:'auth-refused'});
 assert.equal(await f.budget.settledRequestCount(),1);await assert.rejects(f.op('reserve'));await assert.rejects(f.ack());assert.equal((await f.records())[0].unsent,'auth-refused');
});

const encodeRawGoalFrame = (binding, identity, phase, payload) => {
  const frame = {
    version: 1,
    attemptKey: binding.attemptKey,
    channelId: binding.channelId,
    ...identity,
    phase,
    payload,
    digest: sha256(JSON.stringify(payload)),
  };
  const body = Buffer.from(JSON.stringify(frame));
  const prefix = Buffer.allocUnsafe(4);
  prefix.writeUInt32BE(body.length);
  return Buffer.concat([prefix, body]);
};

const rawGoalFrameReader = stream => {
  let buffer = Buffer.alloc(0);
  let failure;
  const waiters = [];
  const flush = () => {
    while (waiters.length && buffer.length >= 4) {
      const length = buffer.readUInt32BE(0);
      if (!length || length > 133_120) {
        failure = new Error("Raw Goal SSH frame length invalid");
        break;
      }
      if (buffer.length < length + 4) return;
      const body = buffer.subarray(4, length + 4);
      buffer = buffer.subarray(length + 4);
      waiters.shift().resolve(body);
    }
    if (failure) {
      while (waiters.length) waiters.shift().reject(failure);
    }
  };
  const fail = error => {
    failure ??= error;
    flush();
  };
  stream.on("data", chunk => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);
    flush();
  });
  stream.on("error", fail);
  stream.on("end", () => fail(new Error("Raw Goal SSH stream ended")));
  stream.on("close", () => fail(new Error("Raw Goal SSH stream closed")));
  return () => {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
      flush();
    });
  };
};

async function openRawGoalSession(binding) {
  const socket = net.createConnection({ path: binding.socketPath });
  const client = new ssh2.Client();
  let stream;
  try {
    await new Promise((resolve, reject) => {
      client.once("error", reject);
      socket.once("error", reject);
      client.once("ready", () => client.subsys("pi-workflow-goal-v1", (error, opened) => {
        if (error) reject(error);
        else {
          stream = opened;
          stream.on("error", () => {});
          resolve();
        }
      }));
      socket.once("connect", () => client.connect({
        sock: socket,
        username: "goal-local",
        password: binding.secret,
        authHandler: ["password"],
        algorithms: { serverHostKey: ["ssh-ed25519"] },
        hostVerifier: key => sha256(key) === binding.hostKeyPin,
      }));
    });
  } catch (error) {
    stream?.destroy();
    socket.destroy();
    client.end();
    throw error;
  }
  const read = rawGoalFrameReader(stream);
  let closed = false;
  const parse = async (identity, phase) => {
    const bytes = await read();
    const frame = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    assert.deepEqual(
      {
        version: frame.version,
        attemptKey: frame.attemptKey,
        channelId: frame.channelId,
        operationId: frame.operationId,
        fingerprint: frame.fingerprint,
        nonce: frame.nonce,
        phase: frame.phase,
      },
      { version: 1, attemptKey: binding.attemptKey, channelId: binding.channelId, ...identity, phase },
    );
    assert.equal(frame.digest, sha256(JSON.stringify(frame.payload)));
    assert.deepEqual(Buffer.from(JSON.stringify(frame)), bytes);
    return frame;
  };
  return {
    async begin(payload) {
      const identity = {
        operationId: payload.id ?? "NONSECRET-physical-release",
        fingerprint: payload.commitment ?? sha256(JSON.stringify(payload)),
        nonce: randomBytes(24).toString("hex"),
      };
      stream.write(encodeRawGoalFrame(binding, identity, "request", payload));
      return { identity, result: await parse(identity, "result") };
    },
    sendAcknowledgement(exchange, resultDigest = exchange.result.digest) {
      stream.write(encodeRawGoalFrame(binding, exchange.identity, "ack", {
        resultDigest,
      }));
    },
    readSettlement(exchange) {
      return parse(exchange.identity, "settled");
    },
    async exchange(payload) {
      const exchange = await this.begin(payload);
      this.sendAcknowledgement(exchange);
      const settled = await this.readSettlement(exchange);
      assert.equal(settled.payload.status, "acknowledged");
      return exchange.result.payload;
    },
    async close() {
      if (closed) return;
      closed = true;
      const socketClosed = socket.destroyed
        ? Promise.resolve()
        : new Promise(resolve => socket.once("close", resolve));
      stream.destroy();
      socket.destroy();
      client.end();
      await socketClosed;
    },
  };
}



async function originalFixture(t) {
 const root=await mkdtemp(join(tmpdir(),'n1w-')); const evidenceRoot=join(root,'e');await mkdir(evidenceRoot);
 const real=createGoalRequestBudget(80), stopped=new AbortController();let owner, captured, target, authCalls=0, ackCalls=0, mode='normal';const entered=latch(),rawCurrent=latch();
 // Test-only supplied budget delegate seeds controlled private custody WITHOUT
 // opening either SDK gate. The real callback supplies its ORIGINAL closure owner
 // and captures its own SAME-SSH-peer claim; no DTO mints those objects.
 const budget={...real,
  async operate(input){return real.operate({...input,...(input.action==='reserve'&&input.id.endsWith(':target')?{initialIntent:owner}:{})});},
  captureInitialAuthReservation(input){owner=input.owner;const claim=real.captureInitialAuthReservation(input);captured={...input,claim};return claim;},
  async acknowledgeInitialSettlement(input){ackCalls++;return real.acknowledgeInitialSettlement(input);}
 };
 const request=await openGoalRequestBudgetChannel({directory:join(root,'r'),evidenceRoot,identity:{fixture:'N1_ONLY'},attemptKey:'NONSECRET_N1',model:'fixture/model',budget,stopped:stopped.signal,
  current:async()=>{if(mode==='stale')return fixed+'-generation-2';if(mode==='stall'){entered.resolve();return rawCurrent.promise;}return fixed;},live(){},
  initialRelease:{async wait(){},retire(){}},initialAuth:async()=>{authCalls++;throw Error('MUST NOT ENTER SDK AUTH');}});
 const text=await readFile(request.extensionPath,'utf8');const binding=JSON.parse(text.match(/registerGoalRequestBudget\(pi, (\{[^\n]+\}), /)[1]);
 const raw=await openRawGoalSession(binding);
 const records=async()=>Promise.all((await readdir(evidenceRoot)).filter(n=>n.endsWith('.json')).map(async n=>JSON.parse(await readFile(join(evidenceRoot,n),'utf8'))));
 const state=async()=>{const all=await records(),record=all.find(v=>v.id.endsWith(':target'));return {phase:record?.phase,count:await real.settledRequestCount(),files:all.length,targetFiles:all.filter(v=>v.id.endsWith(':target')).length,wire:record?.wireCommitment};};
 t.after(async()=>{mode='normal';await raw.close().catch(()=>{});await request.drain().catch(()=>{});await rm(root,{recursive:true,force:true});});
 await raw.exchange({action:'initial-release'});
 for(const action of ['initial-reserve','initial-auth']) {
  assert.deepEqual(await raw.exchange({action,id:'CLOSED',commitment,...(action==='initial-reserve'?{model:'fixture/model'}:{})}),{status:'denied',sdkEntry:'refused'});
 }
 // A real ordinary ACK captures the closure owner but carries NO initial authority.
 for(const action of ['reserve','release','settle'])await raw.exchange({id:'seed',commitment,action,...(action==='settle'?{known:true}:{})});
 for(const action of ['reserve','release'])await raw.exchange({id:'target',commitment,action});
 assert.equal(captured.id.endsWith(':target'),true);real.consumeInitialAuthReservation(captured);
 target={...captured,current:async()=>fixed,live(){}};await real.operateInitialIntent({...target,wireCommitment});
 return {raw,real,request,target,entered,rawCurrent,state,setMode:v=>mode=v,counts:()=>({authCalls,ackCalls})};
}
for(const kind of ['normal','lost','bad-ack','stale','stall-stop']) test('N1 original wiring: real authenticated onAcknowledged ordering '+kind,{timeout:10000},async t=>{
 const f=await originalFixture(t);const exchange=await f.raw.begin({id:'target',commitment,action:'settle',known:true});
 assert.deepEqual(exchange.result.payload,{status:'acknowledged'});assert.deepEqual(await f.state(),{phase:'released',count:null,files:2,targetFiles:1,wire:wireCommitment});log('original-ssh-before-ack-'+kind,await f.state());
 if(kind==='normal') {
  const final=f.raw.readSettlement(exchange);f.raw.sendAcknowledgement(exchange);assert.equal((await final).payload.status,'acknowledged');
  assert.deepEqual(await f.state(),{phase:'settled',count:2,files:2,targetFiles:1,wire:wireCommitment});
  await f.raw.close();await f.request.drain();assert.equal(await f.real.settledRequestCount(),2);
 } else {
  if(kind==='bad-ack') {const final=f.raw.readSettlement(exchange);f.raw.sendAcknowledgement(exchange,'0'.repeat(64));await assert.rejects(final,/closed|ended/);}
  if(kind==='stale') {f.setMode('stale');const final=f.raw.readSettlement(exchange);f.raw.sendAcknowledgement(exchange);await assert.rejects(final,/closed|ended/);}
  if(kind==='stall-stop') {
   f.setMode('stall');f.raw.sendAcknowledgement(exchange);await f.entered.promise;
   const start=Date.now();await f.raw.close();await assert.rejects(f.request.drain());assert.ok(Date.now()-start<2000,'drain must not join raw currentness');
   // The unresolved rawCurrent is deliberately NEVER resolved/joined.
  }
  await f.raw.close();await assert.rejects(f.request.drain());
  const state=await f.state();assert.equal(state.phase,'unknown');assert.equal(state.count,null);assert.equal(state.targetFiles,1);assert.equal(state.wire,wireCommitment);
  await assert.rejects(f.real.acknowledgeInitialSettlement({...f.target,action:'settle',known:true,result:{status:'acknowledged'}}));assert.throws(()=>f.real.assertLaunchCurrent(),/UNKNOWN/);
 }
 assert.equal(f.counts().authCalls,0);assert.ok(f.counts().ackCalls>0);log('original-ssh-'+kind,{...await f.state(),...f.counts(),sdkEntry:'refused',scope:'CONTROLLED_BUDGET_DELEGATE_NOT_GOAL'});
});
