// Production Root prerequisite refusals; synthetic host consent, NO SDK authority.
// T02 adoption dependency: a genuine installed registry/Core final-frame realm
// must be qualified before the original private-seal scenarios can execute.
// Ordinary binding is NOT that qualification. Never substitute a legacy launch
// for a Root seal, fabricate an issuer, or turn a closed prerequisite into PASS
// evidence for compiler intent/capacity/registered/consumed positive coverage.
// The four original scenario assertion bodies are preserved in the merge receipt
// inputs/ROOT-before.test.mjs; each scenario below actively asserts its refusal.
import {after} from 'node:test';
import { initialSdkTest as test } from './helpers/initial-sdk-lane.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installGoalHostSessionIssuer} from '../../.tmp/unit/goal-host-session.js';
import {createWorkflowGoalEngineRuntime} from '../../.tmp/unit/goal-workflow-engine-runtime.js';
import {bindWorkflowGoalSdkHost,workflowGoalInitialSdkPortAvailable} from '../../.tmp/unit/goal-execution-sdk-host.js';
import {INITIAL_SDK_PACKAGE} from '../../.tmp/unit/goal-initial-sdk-source.js';
import {runWorkflowSpec,stopWorkflowWatchersForTests} from '../../.tmp/unit/engine.js';
import {resolveWorkflowBackend} from '../../.tmp/unit/backend.js';
import {setSubagentApiForTests} from '../../.tmp/unit/subagent-backend.js';
import {prepareWorkflowGoalRequestChannel,captureWorkflowGoalPreparedLaunchInputs} from '../../.tmp/unit/goal-workflow-runtime.js';
import {flushPendingIndexUpdatesForTests} from '../../.tmp/unit/store.js';
const agentDirectory=await mkdtemp(join(tmpdir(),'dfr-agent-'));
process.env.PI_CODING_AGENT_DIR=agentDirectory;
after(async()=>{await flushPendingIndexUpdatesForTests();await rm(agentDirectory,{recursive:true,force:true});});
const MODEL='openai/dfr-private-seal-fixture';
const DEPENDENCY='T02 installed registry/Core realm adoption required; ordinary SDK binding is not Root private-seal authority';
async function fixture(t) {
 const cwd=await mkdtemp(join(tmpdir(),'dfr-'));
 await mkdir(join(cwd,'.pi','agents'),{recursive:true});
 await writeFile(join(cwd,'.pi','agents','researcher.md'),'---\ntools: read\nreadOnly: true\n---\nOffline fixture.\n');
 const handlers=new Map(),issuer=installGoalHostSessionIssuer({on(name,cb){handlers.set(name,cb);}});
 const manager={getSessionId:()=> 'dfr-original-session',getSessionFile:()=>join(cwd,'session.jsonl'),getCwd:()=>cwd};
 await handlers.get('session_start')({}, {cwd,sessionManager:manager});
 let confirmations=0,registryCalls=0,dispatches=0,launches=0,preparations=0,channel,captured;
 const host={executionFoundation:'workflow-engine',runtime:createWorkflowGoalEngineRuntime(issuer),currentRuntime:{model:MODEL,thinking:'high'},availableModels:[{provider:'openai',id:'dfr-private-seal-fixture',fullId:MODEL,reasoning:true}],confirm:async()=>{confirmations++;return true;}};
 const unused=()=>{registryCalls++;throw new Error('Forbidden registry/auth/model effect');};
 const registry={getAvailable:unused,captureRequestAuthProvenance:unused,getRequestAuthProvenanceView:unused,getApiKeyAndHeadersWithProvenance:unused,startRequestAuthOperation:unused,getRequestAuthOperationView:unused};
 const sdkRoot=join(INITIAL_SDK_PACKAGE,'node_modules/@earendil-works/pi-ai');
 const backend=resolveWorkflowBackend({backend:{type:'local-pi',mode:'headless'}}),oldPrepare=backend.prepareTaskLaunch,oldLaunch=backend.launchTask;
 t.after(async()=>{await stopWorkflowWatchersForTests([cwd]);backend.prepareTaskLaunch=oldPrepare;backend.launchTask=oldLaunch;setSubagentApiForTests(undefined);await channel?.drain();await handlers.get('session_before_switch')?.({reason:'new'},{cwd,sessionManager:manager});await flushPendingIndexUpdatesForTests();await rm(cwd,{recursive:true,force:true});});
 // Preserve the ordinary binding assertion. The former :36 true expectation
 // was qualification, not a mere binding/metadata assertion, and was invalid.
 assert.equal(bindWorkflowGoalSdkHost(host,registry,sdkRoot,'1.5.2').available,true);
 assert.equal(workflowGoalInitialSdkPortAvailable(host),false,DEPENDENCY);
 const definition={schemaVersion:1,name:'dfr-root-private-seal',goal:{objective:'Offline Root custody only',criteria:[{id:'exact',verifier:{kind:'deterministic',producerId:'json-exact-value-v1',target:'artifact',subject:{resultSlot:'result',artifact:'control',path:'$.accepted'},config:{comparison:'canonical-json-equality',expected:true}}}],authority:{allowedPaths:[],protectedPaths:[],allowedEffects:['read','verify','workflow-create']},nesting:{maxDepth:3}}};
 const specPath=join(cwd,'goal.json');await writeFile(specPath,JSON.stringify(definition));
 setSubagentApiForTests({async runSubagent(){dispatches++;throw new Error('Forbidden transport/model effect');},async getSubagentStatus(){return null;},async reconcileSubagentRun(){return {};},async interruptSubagent(){return {};}});
 backend.prepareTaskLaunch=async function(...args){
  preparations++;const launch=await oldPrepare.apply(this,args);
  channel=await prepareWorkflowGoalRequestChannel(...args);
  const [cwd,run,task,compiled]=args;captured={cwd,run,task,compiled,launch,channel};
  assert.ok(channel,'ordinary request channel still exists; not private-seal proof');
  assert.equal(channel.initialSdkPort,undefined,DEPENDENCY);
  assert.equal(workflowGoalInitialSdkPortAvailable(host),false,DEPENDENCY);
  // Stop this TEST before ordinary legacy dispatch, never claim that production
 // blocks legacy Goal execution or that a missing seal itself throws there.
  throw new Error('DFR_TEST_STOP_UNQUALIFIED_ROOT');
 };
 backend.launchTask=async()=>{launches++;throw new Error('Forbidden legacy substitution for Root scenario');};
 const run=await runWorkflowSpec(specPath,cwd,{goalPolicyHost:host});
 await stopWorkflowWatchersForTests([cwd]);
 assert.ok(captured,JSON.stringify(run.tasks));
 assert.equal(preparations,1);assert.equal(launches,0);assert.equal(dispatches,0);assert.equal(registryCalls,0);assert.equal(confirmations,1);
 assert.equal(captured.task.launchAuthority?.records?.length??0,0,'no Root grant issued before fixture stop');
 assert.equal(captured.task.durableLaunchBarrier?.records?.length??0,0,'no registration/release/consume fabricated');
 assert.ok(captureWorkflowGoalPreparedLaunchInputs(captured.cwd,captured.run,captured.task,captured.compiled),'compiler input token is non-authority, not a private launch seal');
 const refuse=()=>{assert.equal(workflowGoalInitialSdkPortAvailable(host),false,DEPENDENCY);assert.equal(channel.initialSdkPort,undefined);assert.equal(registryCalls,0);assert.equal(launches,0);assert.equal(dispatches,0);};
 return {host,registry,sdkRoot,captured,refuse,counts:()=>({preparations,launches,dispatches,registryCalls,confirmations})};
}
test('DFR Root same-process capacity/channel/launch/grant reuse refuses its unqualified SDK prerequisite',async t=>{
 const f=await fixture(t);f.refuse();
 assert.equal(bindWorkflowGoalSdkHost(f.host,f.registry,f.sdkRoot,'1.5.2').available,true);
 f.refuse();await Promise.resolve();f.refuse();
 console.log(JSON.stringify({scope:'ROOT_PREREQUISITE_REFUSAL_NOT_CAPACITY_SUCCESS',sameProcessCannotQualify:true,dependency:DEPENDENCY,...f.counts()}));
});
test('DFR Root compiler intent positive/drift/repair cannot replace SDK realm qualification',async t=>{
 const f=await fixture(t),{compiled}=f.captured;f.refuse();
 const prompt=compiled.compiledPrompt;compiled.compiledPrompt+=' DFR_UNAUTHORIZED_PROMPT';f.refuse();
 compiled.compiledPrompt=prompt;f.refuse();
 console.log(JSON.stringify({scope:'ROOT_PREREQUISITE_REFUSAL_NOT_COMPILER_SEAL_SUCCESS',beforeDriftRefused:true,driftRefused:true,repairStillUnqualified:true,dependency:DEPENDENCY,...f.counts()}));
});
test('DFR Root fresh module/process cannot recover the refused SDK prerequisite',async t=>{
 const f=await fixture(t),fresh=await import('../../.tmp/unit/goal-execution-sdk-host.js?dfr-fresh-owner');
 assert.equal(fresh.workflowGoalInitialSdkPortAvailable(f.host),false);
 assert.equal(fresh.bindWorkflowGoalSdkHost(f.host,f.registry,f.sdkRoot,'1.5.2').available,true);
 assert.equal(fresh.workflowGoalInitialSdkPortAvailable(f.host),false);f.refuse();
 const broker=new URL('../../.tmp/unit/goal-execution-sdk-host.js',import.meta.url).href;
 const source=`import assert from 'node:assert/strict';import {bindWorkflowGoalSdkHost,workflowGoalInitialSdkPortAvailable} from ${JSON.stringify(broker)};let effects=0;const unused=()=>{effects++;throw Error('FORBIDDEN');};const host={},registry={getAvailable:unused,captureRequestAuthProvenance:unused,getRequestAuthProvenanceView:unused,getApiKeyAndHeadersWithProvenance:unused,startRequestAuthOperation:unused,getRequestAuthOperationView:unused};assert.equal(bindWorkflowGoalSdkHost(host,registry,${JSON.stringify(f.sdkRoot)},'1.5.2').available,true);assert.equal(workflowGoalInitialSdkPortAvailable(host),false);assert.equal(effects,0);console.log('DFR_FRESH_PROCESS_PREREQUISITE_REFUSED effects=0');`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',env:process.env,timeout:30000});
 assert.equal(child.status,0,child.stdout+child.stderr);assert.match(child.stdout,/DFR_FRESH_PROCESS_PREREQUISITE_REFUSED effects=0/);f.refuse();
 console.log(JSON.stringify({scope:'ROOT_PREREQUISITE_REFUSAL_NOT_CAPACITY_OWNER_SUCCESS',newModuleRefused:true,newProcessRefused:true,dependency:DEPENDENCY,...f.counts()}));
});
test('DFR Root registered/consumed refusal scenarios remain closed before any grant or registration',async t=>{
 const f=await fixture(t);f.refuse();
 // Phase labels/DTOs cannot qualify a registry. No registered/consumed genuine
 // Root is claimed here: those original scenarios await T02 adoption.
 for(const phase of ['issued','registered','consumed']){
  assert.equal(workflowGoalInitialSdkPortAvailable({...f.host,phase}),false);
  f.refuse();assert.equal(f.captured.task.launchAuthority?.records?.length??0,0);
 }
 console.log(JSON.stringify({scope:'ROOT_PREREQUISITE_REFUSAL_NOT_REGISTERED_CONSUMED_ROOT_SUCCESS',noGrantIssued:true,noRegistrationOrConsumption:true,dependency:DEPENDENCY,...f.counts()}));
});
