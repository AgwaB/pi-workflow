// All stubs in this file are mechanical fixtures, never original authority.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { laneSdkUrl, laneFixtureUrl, initialSdkSkip, initialSdkTest } from './helpers/initial-sdk-lane.mjs';
const { dispatchReturns } = initialSdkSkip ? {} : await import(laneFixtureUrl('dispatchObserver'));
const { composeInitialSdkNativeAuth } = initialSdkSkip ? {} : await import('../../tools/release/goal-initial-sdk-native-composition.mjs');
const { composeInitialNativeRequestBridge } = initialSdkSkip ? {} : await import('../../tools/release/goal-initial-sdk-native-bridge.mjs');
const { Agent } = initialSdkSkip ? {} : await import(laneSdkUrl('node_modules/@earendil-works/pi-agent-core/dist/agent.js'));
const { createAssistantMessageEventStream } = initialSdkSkip ? {} : await import(laneSdkUrl('node_modules/@earendil-works/pi-ai/dist/index.js'));
const KEY='sk-NONSECRET_EXISTING_CALLBACK';
function agentFixture() {
 const model={provider:'openai',id:'gpt-4o',api:'openai-responses'}, controller=new AbortController(), native={result:async()=>({stopReason:'stop',usage:{totalTokens:2}})};
 const agent={state:{model},prepareRequest:async()=>({model}),streamFunction:()=>native};
 const errors=()=>({push(){},end(final){this.final=final;}});
 return {model,agent,controller,native,errors};
}
function actualAgentFixture(callbacks={}) {
 const model={provider:'openai',id:'gpt-4o',api:'openai-responses'};
 let signal,native,consumed=0,sends=0;
 const agent=new Agent({initialState:{model},...callbacks,prepareRequest:async(_input,originalSignal)=>{signal=originalSignal;return {model};},
  streamFn(m,_context,options){
   sends++;native=createAssistantMessageEventStream();const owned=native,iterate=owned[Symbol.asyncIterator];
   owned[Symbol.asyncIterator]=function(){assert.equal(this,owned);consumed++;return Reflect.apply(iterate,this,[]);};
   const done={role:'assistant',content:[],api:m.api,provider:m.provider,model:m.id,stopReason:'stop',timestamp:1,
    usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
   owned.push({type:'done',reason:'stop',message:done});owned.end(done);return owned;
  }});
 return {model,agent,errors:createAssistantMessageEventStream,get signal(){return signal;},get native(){return native;},
  get consumed(){return consumed;},get sends(){return sends;}};
}
initialSdkTest('absent-callback helper runs AFTER reserve; options/callbacks/native stream unchanged', async()=>{
 const order=[], payload=()=>{}, response=()=>{}, events=()=>{};
 const f=actualAgentFixture({onPayload:payload,onResponse:response,onProviderStreamEvent:events});
 let options;const originalStream=f.agent.streamFunction;
 f.agent.streamFunction=(_model,_context,input)=>{options=input;return originalStream(_model,_context,input);};
 const boundary=composeInitialSdkNativeAuth({agent:f.agent,declaredModel:'openai/gpt-4o',createAssistantMessageEventStream:f.errors,
 reserveAuth(){order.push('reserve');return {apiKey:KEY,headers:{}};}});
 try {
  await f.agent.prompt('NONSECRET callback identity');
  assert.strictEqual(dispatchReturns().at(-1),f.native,'CT_NATIVE_STREAM_IDENTITY');
  assert.equal(f.consumed,1);assert.equal(f.sends,1);assert.equal(f.agent.state.messages.at(-1),await f.native.result());
  assert.equal(f.agent.state.messages.at(-1).stopReason,'stop');assert.equal(options.apiKey,KEY);assert.equal(options.signal,f.signal);
  assert.deepEqual(order,['reserve']);assert.equal(options.onPayload,payload);assert.equal(options.onResponse,response);assert.equal(options.onProviderStreamEvent,events);
 } finally {boundary.retire();}
});
initialSdkTest('unowned existing public auth callback is preserved but explicitly refused before lookup (F1 boundary)',()=>{
 const f=agentFixture();let lookups=0,reservations=0;const callback=()=>{lookups++;return KEY;};f.agent.getApiKey=callback;
 const originalStream=f.agent.streamFunction;
 assert.throws(()=>composeInitialNativeRequestBridge({agent:f.agent,declaredModel:'openai/gpt-4o',exchange(){reservations++;},createAssistantMessageEventStream:f.errors}),/Goal initial SDK request refused/);
 assert.equal(f.agent.getApiKey,callback);assert.equal(f.agent.streamFunction,originalStream);assert.equal(lookups,0);assert.equal(reservations,0);
});
for(const kind of ['abort','deadline','late']) initialSdkTest('bounded bridge '+kind+' fences late auth without native send or raw-source join',async()=>{
 const f=actualAgentFixture(), actions=[];let entered,resolveAuth;
 const ready=new Promise(r=>entered=r), raw=new Promise(r=>resolveAuth=r);
 const bridge=composeInitialNativeRequestBridge({agent:f.agent,declaredModel:'openai/gpt-4o',createAssistantMessageEventStream:f.errors,timeoutMs:30,
  async exchange(data){actions.push(data.action);if(data.action==='initial-auth'){entered();return raw;}return {status:'acknowledged'};}});
 const prepared=f.agent.prompt('NONSECRET late auth').then(()=>{
  const tail=f.agent.state.messages.at(-1);if(tail.stopReason!=='stop')throw Error(tail.errorMessage);
 });
 const checked=assert.rejects(prepared,/Goal initial SDK request refused/);
 try {
  await ready;
  if(kind==='abort')f.agent.abort();else if(kind==='late')bridge.retire();
  await checked;
  // The original raw auth is STILL pending here: terminal cleanup must not join it.
  await bridge.settle();assert.ok(actions.includes('unknown'));assert.equal(f.sends,0);
  resolveAuth({status:'resolved',auth:{apiKey:KEY,headers:{}}});await Promise.resolve();
  assert.equal(f.agent.getApiKey('openai'),undefined);assert.ok(!actions.includes('initial-wire'));
  await bridge.settle();bridge.retire();assert.ok(actions.includes('unknown'));assert.equal(f.sends,0);
  assert.equal(f.agent.state.messages.at(-1).stopReason,kind==='abort'?'aborted':'error');
 } finally {resolveAuth({status:'resolved',auth:{apiKey:KEY,headers:{}}});bridge.retire();f.agent.abort();await f.agent.waitForIdle();}
});
test('closed gates, original current(true)/READY/backend and 4-arg host binding remain in current original source',async()=>{
 const budget=await readFile(new URL('../../src/workflow-goal-workspace-tools.ts',import.meta.url),'utf8');
 assert.match(budget,/const initialSdkEntryAdmitted: boolean = false/);
 assert.match(budget,/pi\.registerProvider\(\{ \.\.\.original/); // legacy path retained, NOT used by bridge
 const supplier=await readFile(new URL('../../src/goal-initial-sdk-native-supplier.ts',import.meta.url),'utf8');
 assert.match(supplier,/const ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED: boolean = false/);
 assert.ok(supplier.indexOf('await session.exchange')<supplier.indexOf('const sdk = await import'));
 const original=await readFile(new URL("../../src/goal-workflow-runtime.ts",import.meta.url),'utf8');
 assert.match(original,/await current\(true\)/);assert.match(original,/grant\?\.state\.phase !== "consumed"/);assert.match(original,/pi-subagent\/headless/);
});
