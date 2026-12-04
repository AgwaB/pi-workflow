// Controlled ledger/Agent mechanics, never original Goal/H1 authority.

import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as immediate } from "node:timers/promises";
import { createGoalRequestBudget } from "../../.tmp/unit/workflow-goal-workspace-tools.js";
import { laneSdkUrl, laneFixtureUrl, initialSdkSkip, initialSdkTest as test } from './helpers/initial-sdk-lane.mjs';
const { dispatchReturns } = initialSdkSkip ? {} : await import(laneFixtureUrl('dispatchObserver'));
const { composeInitialNativeRequestBridge } = initialSdkSkip ? {} : await import("../../tools/release/goal-initial-sdk-native-bridge.mjs");
const { Agent } = initialSdkSkip ? {} : await import(laneSdkUrl("node_modules/@earendil-works/pi-agent-core/dist/agent.js"));
const { createAssistantMessageEventStream } = initialSdkSkip ? {} : await import(laneSdkUrl("node_modules/@earendil-works/pi-ai/dist/index.js"));
function latch() { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; }
async function ledger() {
 const directory = await mkdtemp(join(tmpdir(), "gna-")), evidenceRoot = join(directory,"evidence"); await mkdir(evidenceRoot);
 const budget=createGoalRequestBudget(80),owner=Object.freeze({fixture:true}),peer=Object.freeze({fixture:true}),current=async()=>"NONSECRET_FIXED_AUTHORITY",live=()=>{},id="NONSECRET_REQUEST",commitment="a".repeat(64);
 const operate=(action,extra={})=>budget.operate({id,commitment,peer,current,live,evidenceRoot,action,...extra});
 await operate("reserve",{initialIntent:owner});await operate("release");
 const claim=budget.captureInitialAuthReservation({owner,id,commitment,peer,authority:"NONSECRET_FIXED_AUTHORITY"});budget.consumeInitialAuthReservation({owner,id,commitment,peer,claim});
 await budget.operateInitialIntent({owner,id,commitment,peer,claim,current,live,wireCommitment:"b".repeat(64)});
 const record=async()=>JSON.parse(await readFile(join(evidenceRoot,(await readdir(evidenceRoot))[0]),"utf8"));
 return {budget,operate,record,owner,peer,id,commitment,claim,current,live};
}
test("N1: final initial settlement without its ACK becomes UNKNOWN on disconnect",async()=>{
 const f=await ledger();await f.operate("settle",{known:true});const before={phase:(await f.record()).phase,count:await f.budget.settledRequestCount()};
 await f.budget.disconnect(f.peer);const after={phase:(await f.record()).phase,count:await f.budget.settledRequestCount()};
 assert.deepEqual({before,after},{before:{phase:"released",count:null},after:{phase:"unknown",count:null}});
 assert.throws(()=>f.budget.assertLaunchCurrent());
});
test("N2: next serial prepare waits only for previous bounded settlement ACK",async()=>{
 const model={provider:"openai",id:"gpt-4o",api:"openai-responses"},ack=latch(),entered=latch();
 let auth=0,settlements=0,native,consumed=0,sends=0;
 const originalFetch=globalThis.fetch,fakeFetch=async()=>{sends++;return {};};globalThis.fetch=fakeFetch;
 const agent=new Agent({initialState:{model},prepareRequest:async()=>({model}),streamFn(m,_c,options){
  native=createAssistantMessageEventStream();const owned=native,iterate=owned[Symbol.asyncIterator];
  owned[Symbol.asyncIterator]=function(){assert.equal(this,owned);consumed++;return Reflect.apply(iterate,this,[]);};
  void(async()=>{try{await options.fetch("https://NONSECRET.invalid/",{method:"POST",body:"{}",signal:options.signal});
   const done={role:"assistant",content:[],api:m.api,provider:m.provider,model:m.id,stopReason:"stop",timestamp:1,
    usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
   owned.push({type:"done",reason:"stop",message:done});owned.end(done);
  }catch(error){owned.end({role:"assistant",content:[],stopReason:"error",errorMessage:String(error),usage:{totalTokens:0}});}})();
  return owned;
 }});
 const bridge=composeInitialNativeRequestBridge({agent,declaredModel:"openai/gpt-4o",timeoutMs:1000,createAssistantMessageEventStream,
  async exchange(data){
   if(data.action==="initial-auth"){auth++;return{status:"resolved",auth:{apiKey:"sk-NONSECRET_ACK_ONLY",headers:{}}};}
   if(data.action==="settle"&&++settlements===1){entered.resolve();return ack.promise;}
   return {status:"acknowledged"};
  }});
 try{
  await agent.prompt("NONSECRET first");
  assert.strictEqual(dispatchReturns().at(-1),native,"CT_NATIVE_STREAM_IDENTITY");
  assert.equal(consumed,1);assert.equal(agent.state.messages.at(-1),await native.result());
  assert.equal(agent.state.messages.at(-1).stopReason,"stop");await entered.promise;
  let completed=false,failure;
  const next=agent.prompt("NONSECRET next").then(()=>{
   const tail=agent.state.messages.at(-1);if(tail.stopReason!=="stop")throw Error(tail.errorMessage);
  }).then(()=>completed=true,error=>failure=error);
  await immediate();const before={completed,failed:!!failure,auth};ack.resolve({status:"acknowledged"});await next;
  assert.deepEqual(before,{completed:false,failed:false,auth:1});assert.equal(completed,true);assert.equal(failure,undefined);assert.equal(auth,2);
  assert.strictEqual(dispatchReturns().at(-1),native,"CT_NATIVE_STREAM_IDENTITY");
  await bridge.settle();assert.equal(consumed,2);assert.equal(sends,2);assert.equal(settlements,2);
 }finally{ack.resolve({status:"acknowledged"});bridge.retire();agent.abort();await agent.waitForIdle();assert.equal(globalThis.fetch,fakeFetch);globalThis.fetch=originalFetch;}
});
