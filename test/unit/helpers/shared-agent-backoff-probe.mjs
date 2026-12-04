// Nonsecret process-boundary fixture: original persistent cooldown and scheduler.
import assert from "node:assert/strict";import {readFile,writeFile} from "node:fs/promises";import {join} from "node:path";
const mode=process.argv[2],inherited=process.env.PI_CODING_AGENT_DIR;
if(mode==="write"){
 const backend=await import("../../../.tmp/unit/subagent-backend.js");await backend.recordSharedModelRateLimitBackoffForTests(undefined,30_000);
 const disk=JSON.parse(await readFile(join(inherited,"model-rate-limit-backoff.json"),"utf8"));assert.ok(disk.default.nextEligibleAtMs>Date.now());console.log("BACKOFF_OBSERVATION:"+JSON.stringify({scope:"FIXTURE_NOT_GOAL",mode,wroteDefault:true}));
}else{
 const h=await import("../unit-test-support.mjs");if(mode==="explicit-shared")process.env.PI_CODING_AGENT_DIR=inherited;
 const cwd=h.makeProject();h.writeAgent(cwd,"unit-scout");const spec=h.workflowSpec(),specPath=join(cwd,"workflow.json");await writeFile(specPath,JSON.stringify(spec));const compiled=await h.compileWorkflow(spec,{cwd,specPath,task:"NONSECRET default namespace admission fixture"}),{run}=await h.createWorkflowRunRecord(cwd,compiled,specPath);await h.writeStaticRunArtifacts(cwd,run,compiled,spec);await h.writeRunRecord(cwd,run);
 let calls=0,enter,release;const entered=new Promise(r=>enter=r),gate=new Promise(r=>release=r);
 h.setSubagentApiForTests({async runSubagent(){calls++;enter();if(mode==="delayed")await gate;return{runId:"fake-admission",attemptId:"fake-attempt",status:"running"};},async getSubagentStatus(){return null;},async reconcileSubagentRun(){return{};},async interruptSubagent(){return{};}});
 let settled=false;const scheduling=h.scheduleRun(cwd,run.runId);void scheduling.then(()=>settled=true);let before;
 if(mode==="delayed"){await entered;before=settled;assert.equal(settled,false);release();}
 await scheduling;const durable=await h.readRunRecord(cwd,run.runId),task=durable.tasks[0];
 console.log("BACKOFF_OBSERVATION:"+JSON.stringify({scope:"ORIGINAL_SCHEDULER_MOCK_BACKEND_NOT_GOAL",mode,inheritedAgent:inherited,effectiveAgent:process.env.PI_CODING_AGENT_DIR,calls,status:task.status,statusDetail:task.statusDetail,lastMessage:task.lastMessage,handle:task.backendTaskId,schedulerSettledBeforeRelease:before,modelRequests:0}));h.setSubagentApiForTests(undefined);
}
