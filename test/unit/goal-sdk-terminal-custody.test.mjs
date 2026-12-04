// Real native MessagePort semantics only. No SDK import/credential/provider,
// original Goal/UI/grant or reproduced deterministic production scheduling.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { MessageChannel } from "node:worker_threads";
import { readFile } from "node:fs/promises";
import { createGoalSdkFetchBroker } from "../../.tmp/unit/goal-execution-sdk-worker.js";
import { GOAL_SDK_DEFAULT_LIMITS } from "../../.tmp/unit/goal-execution-sdk-realm.js";
function fixture(port,onFault) {
  return createGoalSdkFetchBroker({port,model:{},limits:GOAL_SDK_DEFAULT_LIMITS,signal:new AbortController().signal,onFault});
}
test("terminal retirement retains the SAME FIFO native port after listener teardown",async()=>{
  const {port1,port2}=new MessageChannel();let effects=0;
  try {
    const broker=fixture(port1,()=>effects++), received=once(port2,"message");
    assert.equal(port1.hasRef(),true);
    port1.postMessage({type:"terminal-DATA",value:"unchanged"});
    broker.stopForTerminal();
    assert.equal(port1.hasRef(),true,'terminal receipt must precede spontaneous worker exit');
    assert.deepEqual((await received)[0],{type:"terminal-DATA",value:"unchanged"});
    assert.equal(effects,0);
  }finally{port1.close();port2.close();}
});
test("terminal custody after ordinary stop never revives fetch or creates another request",async()=>{
  const {port1,port2}=new MessageChannel();let effects=0;
  try {
    const broker=fixture(port1,()=>effects++);
    broker.stop();assert.equal(port1.hasRef(),false,'native last-listener teardown unrefs');
    broker.stopForTerminal();broker.stopForTerminal();
    assert.equal(port1.hasRef(),true);
    await assert.rejects(broker.fetch("https://not-dispatched.invalid"));
    assert.equal(effects,0);
  }finally{port1.close();port2.close();}
});
test("terminal custody precedes a suspended DATA iterator return, not merely finally",async()=>{
  const {port1,port2}=new MessageChannel();
  let entered,release;const returning=new Promise(resolve=>{entered=resolve;}), released=new Promise(resolve=>{release=resolve;});
  const broker=fixture(port1,()=>{});
  const stream={ [Symbol.asyncIterator](){return{next:async()=>({value:"done-DATA",done:false}),return:async()=>{entered();await released;return{done:true};}};}};
  let closed=false;
  const work=(async()=>{try{for await(const value of stream){port1.postMessage(value);broker.stopForTerminal();break;}}finally{closed=true;broker.stopForTerminal();}})();
  try{await returning;assert.equal(closed,false);assert.equal(port1.hasRef(),true);}
  finally{release();await work;port1.close();port2.close();}
});
test("source: original worker keeps terminal custody for fault and completed paths",async()=>{
  const source=await readFile(new URL("../../src/goal-execution-sdk-worker.ts",import.meta.url),"utf8");
  assert.match(source,/const stopForTerminal = \(\) => \{\s*stop\(\);\s*port.ref\(\);/);
  assert.equal((source.match(/if \(broker\) broker.stopForTerminal\(\); else port\?\.ref\(\);/g)??[]).length,2);
  assert.match(source,/if \(finished\) \{[\s\S]*?broker.stopForTerminal/);
  assert.match(source,/broker.stopForTerminal\(\);\s*break;/);
  assert.doesNotMatch(source,/parentPort\??\.postMessage\(/);
});
