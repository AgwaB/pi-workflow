// Technical compiler/backend fixture only. No private request enrollment or SDK issuer.
import assert from 'node:assert/strict';
import {after} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileWorkflow} from '../../.tmp/unit/compiler.js';
import {parseAgentMarkdown} from '../../.tmp/unit/agents.js';
import {createRunRecord,flushPendingIndexUpdatesForTests,writeStaticRunArtifacts,writeRunRecord} from '../../.tmp/unit/store.js';
import {scheduleRun} from '../../.tmp/unit/engine.js';
import {resolveWorkflowBackend} from '../../.tmp/unit/backend.js';
import {setSubagentApiForTests,setSubagentLaunchControlsForTests,recordSharedModelRateLimitBackoffForTests} from '../../.tmp/unit/subagent-backend.js';
import {captureWorkflowGoalPreparedLaunchInputs} from '../../.tmp/unit/goal-workflow-runtime.js';
// node --test uses separate processes but inherits one agent directory. Keep
// this file's persisted provider cooldown (and cleanup) away from peer files,
// just as unit-test-support.mjs does for its workflow fixtures.
const capacityAgentDir=await mkdtemp(join(tmpdir(),'workflow-unit-agent-'));
process.env.PI_CODING_AGENT_DIR=capacityAgentDir;
after(async()=>{await flushPendingIndexUpdatesForTests();await rm(capacityAgentDir,{recursive:true,force:true});});
export async function capacityFixture(t, options = {}) {
 const cwd=await mkdtemp(join(tmpdir(),'cn-capacity-'));
 const agent=parseAgentMarkdown('---\nname: fixture\ndescription: NONSECRET\ntools: [read]\nreadOnly: true\ninheritProjectContext: false\ninheritSkills: false\n---\nFixture only.\n',join(cwd,'fixture.md'),'project');
 const flow=await compileWorkflow({schemaVersion:1,name:'cn-capacity',defaults:{agent:'fixture',readOnly:true,tools:['read'],model:'cncapacityfixture/model',thinking:'low'},artifactGraph:{stages:[{id:'work',type:'agent',prompt:'Return NONSECRET fixture result.',artifactAccess:'none'},...(options.sibling?[{id:'sibling',type:'agent',prompt:'Return NONSECRET sibling.',dependsOn:['work'],artifactAccess:'none'}]:[])]}},{cwd,nativeHost:null,metadataOnly:true,agentDefinitions:new Map([['fixture',agent]])});
 const {run}=await createRunRecord(cwd,flow,join(cwd,'fixture.json'),{initialize:false});
 await writeFile(run.specPath,'{}');await writeStaticRunArtifacts(cwd,run,flow,{});await writeRunRecord(cwd,run);
 const backend=resolveWorkflowBackend(run),originalPrepare=backend.prepareTaskLaunch,originalLaunch=backend.launchTask;
 const calls=[];let preparations=0,transports=0;
 setSubagentLaunchControlsForTests({releaseDelayMs:0,retryJitterMs:0});
 setSubagentApiForTests({async runSubagent(){transports++;return {runId:'run_cn_fixture',attemptId:'attempt_cn_fixture',status:'running'};},async getSubagentStatus(){return null;},async reconcileSubagentRun(){return {};},async interruptSubagent(){return {};}});
 backend.prepareTaskLaunch=async function(...args){preparations++;return originalPrepare.apply(this,args);};
 backend.launchTask=async function(cwd,run,task,compiled,lease,stop,launch){
  assert.equal(captureWorkflowGoalPreparedLaunchInputs(cwd,run,task,compiled),undefined,'this is NOT original Root custody');
  const record=task.launchAuthority?.records.at(-1);
  const call={cwd,run,task,compiled,launch,record,transportsBefore:transports};calls.push(call);
  call.result=await originalLaunch.call(this,cwd,run,task,compiled,lease,stop,launch);
  call.phaseAtReturn=record?.state.phase;call.transportsAfter=transports;
  return call.result;
 };
 t.after(async()=>{backend.prepareTaskLaunch=originalPrepare;backend.launchTask=originalLaunch;setSubagentApiForTests(undefined);setSubagentLaunchControlsForTests(undefined);await flushPendingIndexUpdatesForTests();await rm(cwd,{recursive:true,force:true});});
 return {cwd,flow,run,backend,calls,originalLaunch,schedule:()=>scheduleRun(cwd,run.runId,flow),counts:()=>({preparations,transports}),async hold(){await recordSharedModelRateLimitBackoffForTests('cncapacityfixture/model',2000);},async expire(){const call=calls.at(-1);assert.equal(call.result.kind,'capacity');const timestamp=call.result.message.match(/waiting until (\S+) before/)[1];await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(timestamp)-Date.now())+25));}};
}
export function capacityReceipt(f) {
 const [a,b]=f.calls;
 return {scope:'ACTUAL_ENGINE_BACKEND_GOAL_RUNTIME_LEGACY_NOT_ROOT',...f.counts(),calls:f.calls.map(c=>({kind:c.result.kind,phaseAtReturn:c.phaseAtReturn,noDispatch:c.transportsBefore===c.transportsAfter,authorityIsIssuedRecord:c.launch.authority===c.record.grant,grantIdentity:c.launch.authority.identitySha256,recordIdentity:c.record.grant.identitySha256})),sameRun:a?.run===b?.run,sameTask:a?.task===b?.task,sameCompiled:a?.compiled===b?.compiled,sameLaunch:a?.launch===b?.launch,sameIssuedGrant:a?.record.grant===b?.record.grant,privateRootRefusalReproduced:false,modelCalls:0};
}
