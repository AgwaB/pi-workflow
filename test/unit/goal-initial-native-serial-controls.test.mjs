// Fixed bounded-ACK mechanics with actual SDK Agent producers; NOT Goal/H1/Root authority.
import assert from "node:assert/strict";
import { setImmediate as immediate } from "node:timers/promises";
import { laneSdkUrl, initialSdkSkip, initialSdkTest as test } from './helpers/initial-sdk-lane.mjs';
const { composeInitialNativeRequestBridge } = initialSdkSkip ? {} : await import("../../tools/release/goal-initial-sdk-native-bridge.mjs");
const { Agent } = initialSdkSkip ? {} : await import(laneSdkUrl("node_modules/@earendil-works/pi-agent-core/dist/agent.js"));
const { createAssistantMessageEventStream } = initialSdkSkip ? {} : await import(laneSdkUrl("node_modules/@earendil-works/pi-ai/dist/index.js"));
function latch(){let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return{promise,resolve,reject};}
function message(model,stopReason="stop"){return{role:"assistant",content:[],api:model.api,provider:model.provider,model:model.id,stopReason,timestamp:1,usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};}
async function setup({holdNative=false,timeoutMs=1000}={}){
 const model={provider:"openai",id:"gpt-4o",api:"openai-responses",name:"NONSECRET fake",baseUrl:"https://203.0.113.1/never",reasoning:false,input:["text"],contextWindow:128,maxTokens:64,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}},ack=latch(),native=latch(),entered=latch(),wire=latch(),actions=[];
 const originalFetch=globalThis.fetch;let physicalFetches=0,first,stream;
 // Test-only physical transport. No provider/client replacement in product code.
 const fakeFetch=async()=>{physicalFetches++;return{};};globalThis.fetch=fakeFetch;
 const agent=new Agent({initialState:{model},prepareRequest:async()=>({model}),streamFn(m,_c,options){
  first??={signal:options.signal};stream=createAssistantMessageEventStream();const owned=stream;
  void(async()=>{try{await options.fetch("https://NONSECRET.invalid/",{method:"POST",body:"{}",signal:options.signal});wire.resolve();if(holdNative)await native.promise;const done=message(m);owned.push({type:"done",reason:"stop",message:done});owned.end(done);}catch{wire.reject(Error("SDK fixture native preparation refused"));const error={...message(m,"error"),errorMessage:"NONSECRET fixture failure"};owned.push({type:"error",reason:"error",error});owned.end(error);}})();return owned;
 }});
 let bridge,firstRun;
 try{
  bridge=composeInitialNativeRequestBridge({agent,declaredModel:"openai/gpt-4o",timeoutMs,createAssistantMessageEventStream,async exchange(data){actions.push(data.action);if(data.action==="initial-auth")return{status:"resolved",auth:{apiKey:"sk-NONSECRET_SERIAL",headers:{}}};if(data.action==="settle"){entered.resolve();return ack.promise;}return{status:"acknowledged"};}});
  firstRun=agent.prompt("NONSECRET first");await wire.promise;
 }catch(error){native.resolve();ack.resolve({status:"acknowledged"});bridge?.retire();agent.abort();await firstRun?.catch(()=>undefined);globalThis.fetch=originalFetch;throw error;}
 return{agent,bridge,model,first,ack,native,entered,stream,firstRun,actions,
  // Public Agent prompt reports request failures through SDK messages; normalize
  // only the test helper's outcome, never fabricate a successful SDK stream.
  async next(signal){const abort=()=>agent.abort();signal.addEventListener("abort",abort,{once:true});try{await agent.prompt("NONSECRET next");const tail=agent.state.messages.at(-1);if(tail.stopReason!=="stop")throw Error("SDK next request refused");}finally{signal.removeEventListener("abort",abort);}},
  counts:()=>({reserve:actions.filter(x=>x==="initial-reserve").length,auth:actions.filter(x=>x==="initial-auth").length}),
  physicalFetches:()=>physicalFetches,
  async cleanup(){try{native.resolve();ack.resolve({status:"acknowledged"});bridge.retire();await firstRun.catch(()=>undefined);assert.equal(globalThis.fetch,fakeFetch);}finally{globalThis.fetch=originalFetch;}}
 };
}
for(const mode of ["failed-ack","abort","retire","timeout"])test("N2 bounded previous ACK with actual Agent: "+mode,async()=>{
 const f=await setup({timeoutMs:mode==="timeout"?100:1000}),nextSignal=new AbortController();
 try{
  await f.firstRun;await f.entered.promise;assert.equal(f.agent.state.messages.at(-1).stopReason,"stop");
  const next=f.next(nextSignal.signal),outcome=next.then(()=>"unexpected-success",()=>"rejected");await immediate();
  assert.deepEqual(f.counts(),{reserve:1,auth:1});assert.equal(f.first.signal.aborted,false);assert.equal(f.physicalFetches(),1);
  if(mode==="failed-ack")f.ack.resolve({status:"denied"});if(mode==="abort")nextSignal.abort();if(mode==="retire")f.bridge.retire();
  assert.equal(await outcome,"rejected");assert.deepEqual(f.counts(),{reserve:1,auth:1});assert.equal(f.first.signal.aborted,false);
  f.ack.resolve({status:"acknowledged"});await immediate();assert.deepEqual(f.counts(),{reserve:1,auth:1});assert.equal(f.physicalFetches(),1);
 }finally{await f.cleanup();}
});
test("N2 actual active native request is not a queue/cleanup terminal",async()=>{
 const f=await setup({holdNative:true});
 try{
  await assert.rejects(f.next(new AbortController().signal),/already processing/);assert.deepEqual(f.counts(),{reserve:1,auth:1});
  await assert.rejects(f.bridge.settle(),/bridge refused/);assert.equal(f.agent.state.isStreaming,true);assert.equal(f.first.signal.aborted,false);
  f.native.resolve();await f.firstRun;await f.entered.promise;f.ack.resolve({status:"acknowledged"});await f.bridge.settle();assert.equal(f.first.signal.aborted,false);assert.equal(f.physicalFetches(),1);
 }finally{await f.cleanup();}
});
