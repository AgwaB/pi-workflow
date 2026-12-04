// Genuine original channel + held budget fd, controlled producer/cancellation.
// This never supplies Goal/H1/import authority or performs SDK authentication.
import test from "node:test";import assert from "node:assert/strict";
import { mkdtempSync,realpathSync } from "node:fs";import {join} from "node:path";import {tmpdir} from "node:os";
import {pathToFileURL,fileURLToPath} from "node:url";import {registerHooks} from "node:module";
const stage=fileURLToPath(new URL("../..",import.meta.url));
let sdkImports=0;
const audit=registerHooks({resolve(specifier,context,next){const result=next(specifier,context);if(result.url.includes("/parallel-bm/sdk-summary-boundary/build-a/package/")){sdkImports++;throw Error("SDK IMPORT FORBIDDEN IN LATE-PUBLISH FIXTURE");}return result;}});
const {createGoalRequestBudget,openGoalRequestBudgetChannel}=await import(pathToFileURL(join(stage,".tmp/unit/workflow-goal-workspace-tools.js")).href);
const {holdInitialNativeExtensions}=await import(pathToFileURL(join(stage,".tmp/unit/goal-initial-native-extensions.js")).href);
function latch(){let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};}
const flat=e=>e instanceof AggregateError?e.errors.flatMap(flat):[e];
for(const mode of ["late-success","late-close-error","late-close-and-drain-error"])test("E1-LATE-PUBLISH: "+mode,async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),"lp-"))),stop=new AbortController(),entered=latch(),publish=latch();let held,closes=0,producers=0;
 const budget=createGoalRequestBudget(80),drainError=Error("INJECTED_DRAIN"),closeError=Error("INJECTED_LATE_CLOSE");
 const opening=openGoalRequestBudgetChannel({directory:join(root,"rpc"),evidenceRoot:join(root,"ledger"),identity:{cwd:root,runId:"workflow_nonsecret_fixture",taskId:"task-0",policy:"NONSECRET",generation:1},attemptKey:"NONSECRET_FIXED_ATTEMPT",model:"openai/gpt-4o",budget:mode.endsWith("drain-error")?{...budget,assertSettled(){throw drainError;}}:budget,stopped:stop.signal,current:async()=>"NONSECRET_AUTHORITY",live(){},initialAuth:async()=>{throw Error("AUTH MUST NOT BE CALLED");},async initialExtensions(path,bytes){producers++;held=holdInitialNativeExtensions([{role:"budget",path,expectedBytes:bytes}],false);entered.resolve();return publish.promise;}});
 const outcome=opening.then(()=>({unexpectedSuccess:true}),error=>({error}));
 try{
  await entered.promise;held.assertCurrent();
  // Abort listeners synchronously start drain and skip the not-yet-published held.
  stop.abort();publish.resolve(Object.freeze({snapshot:held.snapshot,assertCurrent:held.assertCurrent,close(){closes++;held.close();if(mode!=="late-success")throw closeError;}}));
  const result=await outcome;assert.equal(result.unexpectedSuccess,undefined);assert.equal(producers,1);assert.equal(closes,1);assert.throws(held.assertCurrent);assert.equal(sdkImports,0);
  const errors=flat(result.error);if(mode!=="late-success")assert.ok(errors.includes(closeError));if(mode.endsWith("drain-error"))assert.ok(errors.includes(drainError));
  console.log(JSON.stringify({scope:"ORIGINAL_CHANNEL_CONTROLLED_LATE_PRODUCER_NOT_GOAL_H1",mode,producers,heldCloseCalls:closes,originalSdkImports:sdkImports,authCalls:0,modelRequests:0}));
 }finally{stop.abort();publish.resolve(undefined);held?.close();}
});
test.after(()=>audit.deregister());
