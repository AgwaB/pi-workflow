// Exact private producer body + original channel/held-fd mechanics, never H1.
import test from "node:test";import assert from "node:assert/strict";
import fs from "node:fs";import {join} from "node:path";import {tmpdir} from "node:os";import {pathToFileURL,fileURLToPath} from "node:url";import {syncBuiltinESMExports} from "node:module";
const stage=fileURLToPath(new URL("../..",import.meta.url));
const {createGoalRequestBudget,openGoalRequestBudgetChannel}=await import(pathToFileURL(join(stage,".tmp/unit/workflow-goal-workspace-tools.js")).href);
const {holdInitialNativeExtensions,assertInitialNativeExtensionsCurrent}=await import(pathToFileURL(join(stage,".tmp/unit/goal-initial-native-extensions.js")).href);
const flattened=e=>e instanceof AggregateError?e.errors.flatMap(flattened):[e];
const latch=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
function factory(check,candidate,hold){const code=fs.readFileSync(join(stage,".tmp/unit/goal-workflow-runtime.js"),"utf8"),start=code.indexOf("const initialExtensions = initialSdkRequest ? async"),end=code.indexOf("const channel = await openGoalRequestBudgetChannel",start);assert.ok(start>0&&end>start);return new Function("initialSdkRequest","assertInitialCandidateCustody","initialCandidateChannel","holdInitialNativeExtensions","fast",code.slice(start,end)+"return initialExtensions;")(true,check,candidate,hold,false);}
function fixture(){const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),"po-"))),candidate=join(root,"candidate.mjs");fs.writeFileSync(candidate,"export default pi=>{};",{mode:0o600});return{root,candidate};}
function channel(f,stop,initialExtensions){return openGoalRequestBudgetChannel({directory:join(f.root,"r"),evidenceRoot:join(f.root,"e"),identity:{fixture:"NONSECRET_PRODUCER"},attemptKey:"NONSECRET",model:"openai/gpt-4o",budget:createGoalRequestBudget(80),stopped:stop.signal,live(){},current:async()=>"NONSECRET",initialAuth:async()=>{throw Error("AUTH FORBIDDEN");},initialExtensions});}
test("F1 exact producer preserves validation plus close error through channel cleanup",async()=>{
 const f=fixture(),stop=new AbortController(),original=Error("INJECTED_PRODUCER_DRIFT"),cleanup=Error("INJECTED_PRODUCER_CLOSE");let checks=0,actual,closes=0,error;
 const producer=factory(()=>{if(++checks===3)throw original;},{extensionPath:f.candidate,async assertExtensionCurrent(){}},(entries,fast)=>{actual=holdInitialNativeExtensions(entries,fast);return{snapshot:actual.snapshot,assertCurrent:actual.assertCurrent,close(){closes++;actual.close();throw cleanup;}};});
 try{try{await channel(f,stop,producer);}catch(e){error=e;}assert.ok(flattened(error).includes(original));assert.ok(flattened(error).includes(cleanup));assert.equal(closes,1);assert.throws(actual.assertCurrent);}finally{stop.abort();actual?.close();}
});
for(const closeError of [false,true])test("G1 stop closes producer-held fds without resolving its second currentness check: "+closeError,async()=>{
 const f=fixture(),stop=new AbortController(),created=latch(),never=latch();let actual,closes=0,checks=0,resolved=false;
 const producer=factory(()=>{}, {extensionPath:f.candidate,async assertExtensionCurrent(){if(++checks===2)await never.promise;}},(entries,fast)=>{actual=holdInitialNativeExtensions(entries,fast);created.resolve();return{snapshot:actual.snapshot,assertCurrent:actual.assertCurrent,close(){closes++;actual.close();if(closeError)throw Error("INJECTED_STOP_CLOSE");}};});
 const opening=channel(f,stop,async(...args)=>{const value=await producer(...args);resolved=true;return value;});void opening.catch(()=>{});
 try{await created.promise;assert.equal(checks,2);actual.assertCurrent();stop.abort();assert.equal(closes,1);assert.equal(resolved,false);assert.throws(actual.assertCurrent);console.log(JSON.stringify({scope:"EXACT_PRODUCER_NEVER_RESULT_NOT_GOAL",closeError,ownedCloseCalls:closes,producerResolved:resolved,rawJoined:false,modelRequests:0,authCalls:0}));}finally{stop.abort();actual?.close();}
 // Intentionally never resolve/join `never` or the raw opening promise.
});
test("F1 child recheck preserves verification and owned close errors",()=>{
 const f=fixture(),budget=join(f.root,"budget.mjs");fs.writeFileSync(budget,"NONSECRET_BUDGET",{mode:0o600});const held=holdInitialNativeExtensions([{path:f.candidate,role:"candidate"},{path:budget,role:"budget"}],false);
 const read=fs.readSync,open=fs.openSync,close=fs.closeSync,opened=[],original=Error("INJECTED_CHILD_VALIDATION"),cleanup=Error("INJECTED_CHILD_CLOSE");
 fs.openSync=(...args)=>{const fd=Reflect.apply(open,fs,args);opened.push(fd);return fd;};fs.readSync=()=>{throw original;};fs.closeSync=()=>{throw cleanup;};syncBuiltinESMExports();let error;
 try{try{assertInitialNativeExtensionsCurrent(held.snapshot);}catch(e){error=e;}assert.ok(flattened(error).includes(original));assert.ok(flattened(error).includes(cleanup));}
 finally{fs.readSync=read;fs.openSync=open;fs.closeSync=close;syncBuiltinESMExports();for(const fd of opened)close(fd);held.close();}
});
