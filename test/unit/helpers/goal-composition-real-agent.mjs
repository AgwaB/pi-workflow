import assert from 'node:assert/strict';
const { Agent } = await import(laneSdkUrl('node_modules/@earendil-works/pi-agent-core/dist/agent.js'));
const { createAssistantMessageEventStream } = await import(laneSdkUrl('node_modules/@earendil-works/pi-ai/dist/index.js'));
import { composeInitialSdkNativeAuth } from '../../../tools/release/goal-initial-sdk-native-composition.mjs';
import { laneSdkPackage, laneSdkUrl, laneFixtureUrl, requireInitialSdkFixture } from './initial-sdk-lane.mjs';
export const KEY='NONSECRET_PRIVATE_KEY_FIXTURE';
export function actualFixture({reserve,project,native,afterAuth}={}) {
 const model={provider:'openai',id:'gpt-4o',api:'openai-responses'};
 const projection={model}, calls={prepare:0,auth:0,native:0,consumed:0,errorEvents:[]};
 const callbacks={onPayload(){},onResponse(){},onProviderStreamEvent(){}};
 let signal,stream;
 const agent=new Agent({initialState:{model},...callbacks,
  async prepareRequest(request,originalSignal){calls.prepare++;signal=originalSignal;return project?project(request,originalSignal):projection;},
  streamFn(...args){
   calls.native++;calls.args=args;
   if(native)return native(...args);
   stream=createAssistantMessageEventStream();const iterate=stream[Symbol.asyncIterator];
   stream[Symbol.asyncIterator]=function(){assert.strictEqual(this,stream);calls.consumed++;return Reflect.apply(iterate,this,[]);};
   const message={role:'assistant',content:[],api:model.api,provider:model.provider,model:model.id,stopReason:'stop',timestamp:1,
    usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
   stream.push({type:'done',reason:'stop',message});stream.end(message);return stream;
  }});
 const originalPrepare=agent.prepareRequest;
 const boundary=composeInitialSdkNativeAuth({agent,declaredModel:'openai/gpt-4o',
  reserveAuth(input){
   calls.auth++;assert.equal(calls.prepare,1);
   const value=reserve?reserve(input):{apiKey:KEY,headers:{'x-owned':'fixed'}};
   // Observe only a public microtask window, never replace a pinned callback or
   // issue a frame. Synchronous auth resolves before ownedBoundary's await;
   // this second job runs after that continuation, before Core's prepare check.
   if(afterAuth)queueMicrotask(()=>queueMicrotask(()=>afterAuth(input)));
   return value;
  },
  createAssistantMessageEventStream(){const output=createAssistantMessageEventStream(),push=output.push;
   output.push=function(event){calls.errorEvents.push(event);return Reflect.apply(push,this,[event]);};return output;}});
 return {agent,model,projection,calls,callbacks,boundary,originalPrepare,get signal(){return signal;},get stream(){return stream;},
  async prompt(){await agent.prompt('NONSECRET mechanics');return agent.state.messages.at(-1);},
  async rejected(){const tail=await this.prompt();assert.notEqual(tail.stopReason,'stop');throw Error(tail.errorMessage);},
  send(options={},selected=model){return agent.streamFunction(selected,{messages:[]},{apiKey:KEY,...options});}};
}
export function deniedTerminal(message,f,reason='error') {
 assert.equal(message.stopReason,reason);assert.equal(message.errorMessage,'Goal initial SDK request refused');
 assert.equal(f.calls.native,0);assert.equal(f.calls.errorEvents.at(-1).type,'error');assert.ok(!JSON.stringify(message).includes(KEY));assert.ok(!JSON.stringify(message).includes('NONSECRET_WRONG_KEY_FIXTURE'));
}
