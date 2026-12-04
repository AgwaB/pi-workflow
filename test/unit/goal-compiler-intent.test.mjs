// Actual ordinary compiler/lowering observations, never original Goal/H1 authority.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import ts from 'typescript';
import {compileWorkflow} from '../../.tmp/unit/compiler.js';
import {parseAgentMarkdown} from '../../.tmp/unit/agents.js';
import {createRunRecord, flushPendingIndexUpdatesForTests, writeRunRecord, writeStaticRunArtifacts, readRunRecord} from '../../.tmp/unit/store.js';
import {scheduleRun} from '../../.tmp/unit/engine.js';
import {resolveWorkflowBackend} from '../../.tmp/unit/backend.js';
import {setSubagentApiForTests, setSubagentLaunchControlsForTests, launchSubagentTask} from '../../.tmp/unit/subagent-backend.js';
import {workflowDefinitionFingerprint as fingerprint} from '../../.tmp/unit/execution-profile.js';
import {prepareDagTask, prepareArtifactGraphRetryTask, assertOriginalPreparedTaskIntent as consume} from '../../.tmp/unit/artifact-graph-runtime.js';
import {captureWorkflowGoalPreparedLaunchInputs, assertWorkflowGoalInitialSdkRequest} from '../../.tmp/unit/goal-workflow-runtime.js';
async function fixture(t, {context=false,native=false,artifact=false}={}) {
 const cwd=await mkdtemp(join(tmpdir(),'ci-intent-'));
 t.after(async()=>{await flushPendingIndexUpdatesForTests();await rm(cwd,{recursive:true,force:true});});
 const agent=parseAgentMarkdown('---\nname: fixture\ndescription: NONSECRET\ntools: [read]\nreadOnly: true\ninheritProjectContext: false\ninheritSkills: false\n---\nFixture only.\n',join(cwd,'fixture.md'),'project');
 const stages=[{id:'source',type:'agent',prompt:'Return fixture source.'},{id:'work',type:'agent',prompt:'Return fixture result.',...(context?{dependsOn:['source']}:{}),artifactAccess:artifact?'read-only':'none'}];
 const flow=await compileWorkflow({schemaVersion:1,name:'ci-intent',defaults:{agent:'fixture',readOnly:true,tools:['read'],model:'fixture/model',thinking:'low'},artifactGraph:{stages}},{cwd,nativeHost:null,metadataOnly:true,agentDefinitions:new Map([['fixture',agent]])});
 const {run}=await createRunRecord(cwd,flow,join(cwd,'fixture.json'),{initialize:false});
 // Exercise legacy native lowering deliberately; this fixture has no SDK/Root port.
 if(native){run.nativeHost={version:1,cwd,agentDir:join(cwd,'fake-agent'),projectTrusted:true};delete flow.tasks[1].runtime.nativeToolsEnabled;}
 if(context && !artifact) delete flow.tasks[1].artifactGraph;
 const source=flow.tasks[1], task=run.tasks[1],dep=run.tasks[0];
 if(context){dep.status='completed';await mkdir(dirname(join(cwd,dep.files.result)),{recursive:true});await writeFile(join(cwd,dep.files.result),JSON.stringify({structuredOutput:{NONSECRET:'CONTEXT_BYTES'}}));await writeFile(join(cwd,dep.files.output),'NONSECRET_SOURCE_OUTPUT');}
 await mkdir(dirname(join(cwd,task.files.output)),{recursive:true});await writeFile(join(cwd,task.files.output),'NONSECRET_PREVIOUS_ATTEMPT');
 const binding=fingerprint(source);
 return {cwd,flow,run,source,task,binding,prepare:()=>prepareDagTask(cwd,run,flow,1),check:p=>consume(p,binding,cwd,run,task)};
}
test('CI-1 actual scheduler lowering survives real backend expired-backoff cleanup',async t=>{
 const f=await fixture(t);
 f.run.tasks[0].status='completed';
 f.task.launchRetry={attempts:1,maxAttempts:5,reason:'model_rate_limit',nextEligibleAt:new Date(Date.now()-1000).toISOString(),retryAfterMs:1000};
 await writeFile(f.run.specPath,'{}');
 await writeStaticRunArtifacts(f.cwd,f.run,f.flow,{});await writeRunRecord(f.cwd,f.run);
 const backend=resolveWorkflowBackend(f.run),originalPrepare=backend.prepareTaskLaunch;
 let captured,dispatches=0,fenceChecks=0;
 backend.prepareTaskLaunch=async function(cwd,run,task,compiled){
  captured={cwd,run,task,compiled,retryAtPreparation:structuredClone(task.launchRetry)};
  consume(compiled,f.binding,cwd,run,task);
  return originalPrepare.call(this,cwd,run,task,compiled);
 };
 setSubagentLaunchControlsForTests({releaseDelayMs:0,retryJitterMs:0});
 setSubagentApiForTests({
  async runSubagent(){
   const {cwd,run,task,compiled}=captured;
   // The real backend has run its expiry path. Consume the actual producer's
   // observation, NOT a fabricated SDK/Root issuer, before the fake dispatch.
   try{consume(compiled,f.binding,cwd,run,task);}catch(error){
    console.log(JSON.stringify({scope:'ACTUAL_SCHEDULER_BACKEND_NOT_ROOT',retryAtPreparation:captured.retryAtPreparation,retryAtDispatch:task.launchRetry,refusal:error.message,modelRequests:0}));throw error;
   }
   fenceChecks++;dispatches++;
   return {runId:'run_cm_retry',attemptId:'attempt_cm_retry',status:'running'};
  },async getSubagentStatus(){return null;},async reconcileSubagentRun(){return {};},async interruptSubagent(){return {};}
 });
 try{
  const run=await scheduleRun(f.cwd,f.run.runId,f.flow);
  assert.equal(run.tasks[1].status,'running',run.tasks[1].lastMessage);
  assert.equal(fenceChecks,1);assert.equal(dispatches,1);
  assert.equal(captured.task.launchRetry.nextEligibleAt,undefined);assert.equal(captured.task.launchRetry.retryAfterMs,undefined);
  assert.equal(captured.task.launchRetry.attempts,1);assert.equal(captured.task.launchRetry.maxAttempts,5);assert.equal(captured.task.launchRetry.reason,'model_rate_limit');
 }finally{backend.prepareTaskLaunch=originalPrepare;setSubagentApiForTests(undefined);setSubagentLaunchControlsForTests(undefined);}
});
test('CI-1 active backoff preserves capacity and durable state before any lowering',async t=>{
 const f=await fixture(t);f.run.tasks[0].status='completed';
 const retry={attempts:1,maxAttempts:5,reason:'model_rate_limit',nextEligibleAt:new Date(Date.now()+60000).toISOString(),retryAfterMs:60000};
 f.task.launchRetry=structuredClone(retry);await writeFile(f.run.specPath,'{}');
 await writeStaticRunArtifacts(f.cwd,f.run,f.flow,{});await writeRunRecord(f.cwd,f.run);
 const backend=resolveWorkflowBackend(f.run),originalPrepare=backend.prepareTaskLaunch;let preparations=0;
 backend.prepareTaskLaunch=async function(...args){preparations++;return originalPrepare.apply(this,args);};
 try{
  const run=await scheduleRun(f.cwd,f.run.runId,f.flow),task=run.tasks[1];
  assert.equal(preparations,0);assert.equal(task.status,'pending');assert.equal(task.statusDetail,'retry_model_failure');
  assert.match(task.lastMessage,/rate-limit backoff/);assert.deepEqual(task.launchRetry,retry);
  const stored=await readRunRecord(f.cwd,f.run.runId);assert.equal(stored.tasks[1].lastMessage,task.lastMessage);assert.deepEqual(stored.tasks[1].launchRetry,retry);
  const before=JSON.stringify(stored),capacity=await launchSubagentTask(f.cwd,stored,stored.tasks[1],f.source);
  assert.equal(capacity.kind,'capacity');assert.ok(capacity.retryAfterMs>0&&capacity.retryAfterMs<=60000);
  assert.equal(JSON.stringify(await readRunRecord(f.cwd,f.run.runId)),before,'unchanged backoff state is not rewritten');
 }finally{backend.prepareTaskLaunch=originalPrepare;}
});
for(const field of ['attempts','reason','nextEligibleAt','retryAfterMs','unknown','delete'])test('CI-1 no arbitrary launchRetry mutation exemption: '+field,async t=>{
 const f=await fixture(t);f.task.launchRetry={attempts:1,reason:'model_rate_limit',nextEligibleAt:new Date(Date.now()+60000).toISOString(),retryAfterMs:60000};
 const p=await f.prepare();f.check(p);
 if(field==='delete'){delete f.task.launchRetry.nextEligibleAt;delete f.task.launchRetry.retryAfterMs;}
 else f.task.launchRetry[field]=field==='attempts'?2:field==='retryAfterMs'?0:'FOREIGN';
 assert.throws(()=>f.check(p),/custody changed/);
});
test('CI-1 source wiring: both scheduler owners preflight before all lowering paths',async()=>{
 const text=await readFile(new URL('../../src/engine.ts',import.meta.url),'utf8'),ast=ts.createSourceFile('engine.ts',text,ts.ScriptTarget.Latest,true),named=[];
 function walk(n){if(ts.isFunctionDeclaration(n)&&n.name)named.push(n);ts.forEachChild(n,walk);}walk(ast);
 for(const [name,task,firstPreparation] of [['launchPendingTaskAt','task','launchTask = await prepareDagTask'],['launchForeachBatchAt','leaderTask','let record = plan.record']]){
  const body=named.find(n=>n.name.text===name).getText(),gate=body.indexOf(`await prepareSubagentTaskRetryBackoff(cwd, run, ${task})`);
  assert.ok(gate>=0&&gate<body.indexOf(firstPreparation),name);
  assert.match(body.slice(0,gate),/await throwIfWorkflowStopRequested\(cwd, run.runId\)/);
  assert.match(body.slice(gate,gate+100),name==='launchPendingTaskAt'?/return false/:/return "deferred"/);
 }
});
test('actual native + context full lowering, metadata advancement and equal JSON reload',async t=>{
 const f=await fixture(t,{context:true,native:true}),p=await f.prepare();
 assert.match(p.compiledPrompt,/Source Stage Context/);assert.match(p.compiledPrompt,/CONTEXT_BYTES/);assert.ok(p.runtime.tools.includes('codemode'));assert.equal(p.cwd,f.task.cwd);f.check(p);
 f.run.updatedAt='NORMAL_METADATA_ADVANCE';f.run.status='running';f.task.promptMetadata={schema:'TECHNICAL_NOT_AUTHORITY'};f.check(p);
 f.flow=JSON.parse(JSON.stringify(f.flow));f.run=JSON.parse(JSON.stringify(f.run));f.task=f.run.tasks[1];
 const reloaded=await prepareDagTask(f.cwd,f.run,f.flow,1);consume(reloaded,f.binding,f.cwd,f.run,f.task);
 assert.notEqual(reloaded,p);assert.match(reloaded.compiledPrompt,/CONTEXT_BYTES/);
 assert.equal(captureWorkflowGoalPreparedLaunchInputs(f.cwd,f.run,f.task,reloaded),undefined);
 assert.throws(()=>assertWorkflowGoalInitialSdkRequest({}, {},new AbortController().signal),/custody unavailable/);
 console.log(JSON.stringify({scope:'ACTUAL_LOWERING_NOT_ROOT_AUTHORITY',native:true,context:true,reload:true,SDKEntry:'refused',modelRequests:0}));
});
test('actual artifact wrapper/context lowering is fully observed',async t=>{
 const f=await fixture(t,{context:true,artifact:true}),p=await f.prepare();f.check(p);
 assert.ok(p.runtime.tools.includes('workflow_artifact'));assert.notEqual(p.compiledPrompt,f.source.compiledPrompt);
 const ext=p.runtime.toolProviders.workflow_artifact.extensions[0];assert.match(await readFile(ext,'utf8'),/workflow/);
 p.runtime.toolProviders.workflow_artifact.extensions=[ext];assert.throws(()=>f.check(p),/custody changed/);
});
for(const field of ['compiledPrompt','cwd','dependsOn','contextDependsOn','task','key','injectTask'])test('negativeExpectedFailure same-profile source drift: '+field,async t=>{
 const f=await fixture(t,{context:true}),p=await f.prepare();f.check(p);
 f.source[field]=Array.isArray(f.source[field])?[...f.source[field],'FOREIGN']:field==='injectTask'?!f.source[field]:String(f.source[field])+'DRIFT';
 assert.throws(()=>f.check(p),/custody changed/);
});
for(const mode of ['nested','descriptor','source-slot','task-slot','native','context-source','attempt'])test('negativeExpectedFailure pre-await to return drift: '+mode,async t=>{
 const f=await fixture(t,{context:true,native:true}),pending=f.prepare();
 if(mode==='nested')f.source.task+='DRIFT';
 if(mode==='descriptor')Object.defineProperty(f.source,'task',{writable:false});
 if(mode==='source-slot')f.flow.tasks[1]=structuredClone(f.source);
 if(mode==='task-slot')f.run.tasks[1]=structuredClone(f.task);
 if(mode==='native')f.run.nativeHost={...f.run.nativeHost};
 if(mode==='context-source')f.run.tasks[0]={...f.run.tasks[0]};
 if(mode==='attempt')f.task.launchRetry={attempts:1};
 const p=await pending;assert.throws(()=>f.check(p),/custody changed|intent unavailable/);
});
for(const mode of ['prompt','cwd','native-tools','unknown','descriptor'])test('negativeExpectedFailure exact lowered result drift: '+mode,async t=>{
 const f=await fixture(t,{context:true,native:true}),p=await f.prepare();f.check(p);
 if(mode==='prompt')p.compiledPrompt+='FOREIGN';if(mode==='cwd')p.cwd='/FOREIGN';if(mode==='native-tools')p.runtime.tools.reverse();if(mode==='unknown')p.unrecognized=true;if(mode==='descriptor')Object.defineProperty(p,'compiledPrompt',{writable:false});
 assert.throws(()=>f.check(p),/custody changed/);
});
test('negativeExpectedFailure public hash, foreign run, sourceHash mismatch, clone and synthetic spread cannot issue',async t=>{
 const f=await fixture(t,{context:true}),p=await f.prepare();f.check(p);
 for(const copy of [{...p},structuredClone(p),{...p,foreachBatchSynthetic:{items:[]}}])assert.throws(()=>f.check(copy),/intent unavailable/);
 assert.throws(()=>consume(p,'0'.repeat(64),f.cwd,f.run,f.task),/intent unavailable/);
 assert.throws(()=>consume(p,f.binding,f.cwd,structuredClone(f.run),f.task),/intent unavailable/);
 const g=await fixture(t,{context:true});assert.throws(()=>consume(p,g.binding,g.cwd,g.run,g.task),/intent unavailable/);
});
test('actual retry checks its full parent before/after read and seals its exact new prompt/cwd',async t=>{
 const f=await fixture(t,{context:true});f.task.outputRetry={attempts:1,message:'NONSECRET_REPAIR',artifacts:[]};
 const p=await f.prepare();f.check(p);const retry=await prepareArtifactGraphRetryTask(f.cwd,f.task,p);f.check(retry);
 assert.notEqual(retry,p);assert.notEqual(retry.compiledPrompt,p.compiledPrompt);assert.match(retry.compiledPrompt,/NONSECRET_REPAIR/);assert.equal(retry.cwd,f.task.cwd);
 retry.compiledPrompt+='TAMPER';assert.throws(()=>f.check(retry),/custody changed/);f.check(p);
});
for(const when of ['before','during','retry-input','retired-attempt'])test('negativeExpectedFailure stale retry parent: '+when,async t=>{
 const f=await fixture(t,{context:true});f.task.outputRetry={attempts:1,message:'REPAIR'};const p=await f.prepare();f.check(p);
 if(when==='before')p.compiledPrompt+='TAMPER';
 if(when==='retired-attempt')f.task.launchRetry={attempts:1};
 const pending=prepareArtifactGraphRetryTask(f.cwd,f.task,p);
 if(when==='during')p.compiledPrompt+='TAMPER';if(when==='retry-input')f.task.outputRetry.message='FOREIGN';
 const retry=await pending;assert.throws(()=>f.check(retry),/custody changed|intent unavailable/);
});
test('legacy unsupported DATA is not evaluated by observation and cannot attest a Root result',async t=>{
 const f=await fixture(t);let reads=0;Object.defineProperty(f.source,'extra',{enumerable:false,get(){reads++;return 'NONSECRET';}});
 const p=await f.prepare();assert.throws(()=>f.check(p),{message:'Goal full compiler intent unavailable or changed'});assert.equal(reads,0);
});
for(const mode of ['source','result','attempt'])test('negativeExpectedFailure observed drift stays retired after DATA repair: '+mode,async t=>{
 const f=await fixture(t,{context:true}),p=await f.prepare();f.check(p);
 const original=f.source.task,prompt=p.compiledPrompt;
 if(mode==='source')f.source.task+='DRIFT';if(mode==='result')p.compiledPrompt+='DRIFT';if(mode==='attempt')f.task.launchRetry={attempts:1};
 assert.throws(()=>f.check(p));
 f.source.task=original;p.compiledPrompt=prompt;delete f.task.launchRetry;
 assert.throws(()=>f.check(p));
});
test('negativeExpectedFailure attempt accessor is rejected before invocation at consumption',async t=>{
 const f=await fixture(t,{context:true}),p=await f.prepare();f.check(p);let reads=0;
 Object.defineProperty(f.task,'launchRetry',{configurable:true,get(){reads++;return {attempts:0};}});
 assert.throws(()=>f.check(p),/custody changed/);assert.equal(reads,0);
});
test('actual lowered cwd is derived from the current task, not forced equal to source cwd',async t=>{
 const f=await fixture(t,{context:true});f.task.cwd=join(f.cwd,'effective-worktree');
 const p=await f.prepare();assert.equal(p.cwd,f.task.cwd);assert.notEqual(p.cwd,f.source.cwd);f.check(p);
 let actual;consume(p,f.binding,f.cwd,f.run,f.task,source=>{actual=source;});assert.equal(actual,f.source);
 f.run.nativeHost={version:1,cwd:f.cwd,agentDir:join(f.cwd,'different-host'),projectTrusted:false};
 assert.throws(()=>f.check(p),/intent unavailable/);
});
test('source wiring: original private owner + publication activate full-source, backend pre-await consumes it; no issuer',async()=>{
 const text=await readFile(new URL('../../src/goal-workflow-runtime.ts',import.meta.url),'utf8');
 const ast=ts.createSourceFile('g.ts',text,ts.ScriptTarget.Latest,true);const named=[];function walk(n){if(ts.isFunctionDeclaration(n)&&n.name)named.push(n);ts.forEachChild(n,walk);}walk(ast);
 const helper=named.find(n=>n.name.text==='assertWorkflowGoalRootCompilerIntent').getText();
 for(const required of ['confirmationOwners.get','engine?.scopedTaskProfiles?.get','profilePublications.get','requestBindings.get','assertOriginalPreparedTaskIntent','source?.published','scopedGoalTaskProfiles.get(original) !== captured'])assert.ok(helper.includes(required),required);
 const capture=named.find(n=>n.name.text==='captureWorkflowGoalPreparedLaunchInputs').getText();assert.match(capture,/assertWorkflowGoalRootCompilerIntent/);assert.doesNotMatch(capture,/await /);
 assert.match(text,/source\.published = true/);assert.match(text,/newBinding\.rootSource = \{ captured: newCaptured/);
 assert.match(text,/workflowDefinitionFingerprint\(source\) !== binding\.rootSource\?\.binding/);
 assert.match(text,/if \(initialLifetime\) \{[\s\S]*?assertWorkflowGoalRootCompilerIntent[\s\S]*?requireFullIntent = true/);
 assert.doesNotMatch(text,/export (?:function|const) \w*(?:Intent|Source|Seal)\w*ForTests/);
 console.log(JSON.stringify({scope:'SOURCE_WIRING_NOT_GENUINE_ROOT_POSITIVE',originalRootPositive:'PENDING',descendantQualification:'PENDING',SDKFinalContext:'PENDING'}));
});
test('source wiring: full compiler source reload redeems the existing private capture before membership check',async()=>{
 const text=await readFile(new URL('../../src/goal-workflow-runtime.ts',import.meta.url),'utf8');
 const ast=ts.createSourceFile('g.ts',text,ts.ScriptTarget.Latest,true);let helper;
 function walk(n){if(ts.isFunctionDeclaration(n)&&n.name?.text==='assertWorkflowGoalRootCompilerIntent')helper=n;ts.forEachChild(n,walk);}walk(ast);assert.ok(helper);
 const body=helper.getText(),reattach='reattachWorkflowGoalScopedTaskRuntime(binding.input, binding.prepared, original, binding.generation, binding.role)';
 assert.ok(body.includes(reattach),'reload must use the existing full-body/private-owner reattachment');
 assert.ok(body.indexOf(reattach)<body.indexOf('scopedGoalTaskProfiles.get(original) !== captured'));
 console.log(JSON.stringify({scope:'SOURCE_WIRING_ONLY_NOT_ROOT_RELOAD_ACCEPTANCE',existingPrivateReattachmentRequired:true}));
});
