// Actual scheduler/backend, fake transport; no Root/H1 issuance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {capacityFixture} from './goal-capacity-fixture.mjs';
import {readRunRecord,writeRunRecord} from '../../.tmp/unit/store.js';
import * as backendModule from '../../.tmp/unit/subagent-backend.js';
import {stopRun,resumeRun,stopWorkflowWatchersForTests} from '../../.tmp/unit/engine.js';
async function held(t,options){const f=await capacityFixture(t,options);await f.hold();await f.schedule();assert.equal(f.calls[0].record.state.phase,'issued');assert.equal(f.counts().transports,0);assert.equal(backendModule.capacityContinuationCountForTests(f.run.runId),1);return f;}
const count=f=>backendModule.capacityContinuationCountForTests(f.run.runId);
const update=async(f,fn)=>{const r=await readRunRecord(f.cwd,f.run.runId);fn(r,r.tasks[0]);await writeRunRecord(f.cwd,r);return r;};
test('F1 legacy issued before backend entry recovers prepare/issue/register exactly once',async t=>{
 const f=await capacityFixture(t),wrapped=f.backend.launchTask;let saved;
 f.backend.launchTask=async(_cwd,run,task)=>{saved=structuredClone(task.launchAuthority.records.at(-1));assert.equal(saved.state.phase,'issued');return {kind:'capacity',message:'NONSECRET simulated process death BEFORE backend entry'};};
 await f.schedule();assert.equal(f.calls.length,0);assert.equal(count(f),0);assert.equal(f.counts().transports,0);
 f.backend.launchTask=wrapped;const run=await f.schedule();
 assert.equal(run.tasks[0].status,'running');assert.equal(f.counts().transports,1);assert.equal(f.counts().preparations,2);
 assert.equal(run.tasks[0].launchAuthority.records.length,1);assert.deepEqual(run.tasks[0].launchAuthority.records[0].grant,saved.grant);assert.equal(run.tasks[0].launchAuthority.records[0].state.phase,'consumed');
 await update(f,(_r,task)=>{task.status='pending';delete task.backendHandle;delete task.backendTaskId;delete task.pid;});await f.schedule();assert.equal(f.counts().transports,1,'consumed redispatch stays refused');
});
test('N1 actual stop then official resume issues a NEW attempt despite old capacity history',async t=>{
 const f=await held(t),old=structuredClone(f.calls[0].record);
 assert.equal(old.state.capacityDeferred,true);
 try {
  const stopped=await stopRun(f.cwd,f.run.runId);
  assert.equal(stopped.run.status,'interrupted');assert.equal(stopped.run.tasks[0].status,'interrupted');
  assert.equal(count(f),0);assert.equal(f.counts().transports,0);
  assert.deepEqual(stopped.run.tasks[0].launchAuthority.records,[old]);
  await f.expire();
  const resumed=await resumeRun(f.cwd,f.run.runId),task=resumed.run.tasks[0];
  assert.equal(task.resumeEvents.length,1);assert.equal(task.resumeEvents[0].fromStatus,'interrupted');
  assert.equal(task.status,'running',`N1 resume must launch, not ${task.statusDetail}: ${task.lastMessage}`);
  assert.equal(f.counts().preparations,2);assert.equal(f.counts().transports,1);
  assert.equal(task.launchAuthority.records.length,2);assert.deepEqual(task.launchAuthority.records[0],old);
  const fresh=task.launchAuthority.records[1];assert.notEqual(fresh.grant.attemptKey,old.grant.attemptKey);
  assert.equal(fresh.state.phase,'consumed');assert.equal(fresh.state.capacityDeferred,undefined);
  await f.schedule();assert.equal(f.counts().transports,1,'new consumed attempt cannot replay');
  console.log('CV_N1_STOP_RESUME newAttempt=true oldHistoryUnchanged=true transports=1 modelCalls=0');
 } finally {await stopWorkflowWatchersForTests([f.cwd]);}
});
test('F2 terminal task is pruned even when scheduler never reaches continuation lookup',async t=>{
 const f=await held(t);await update(f,(_r,task)=>{task.status='interrupted';task.statusDetail='workflow_fail_fast';});await f.schedule();assert.equal(count(f),0);
});
test('F2 actual fail-fast interrupts retained pending task and discards owner',async t=>{
 const f=await held(t,{sibling:true});f.flow.tasks[1].dependsOn=[];f.flow.tasks[1].contextDependsOn=[];
 await update(f,r=>{const other=r.tasks[1];other.dependsOn=[];other.status='failed';other.statusDetail='NONSECRET_sibling_failure';});
 f.flow.failurePolicy={failFast:true,cancelSiblingsOnFailure:true,cancelDescendantsOnParentFailure:true};
 const run=await f.schedule();assert.equal(run.tasks[0].status,'interrupted');assert.equal(count(f),0);
});
test('F2 prepare failure before continuation lookup discards retained owner',async t=>{
 const f=await held(t);f.flow.tasks[0].artifactGraph={...f.flow.tasks[0].artifactGraph,inputPolicy:{maxCompiledPromptChars:1}};const run=await f.schedule();assert.equal(run.tasks[0].status,'failed');assert.equal(run.tasks[0].statusDetail,'prepare_failed');assert.equal(count(f),0);
});
test('F2 changed attempt prunes retained graph before retry backoff early-return',async t=>{
 const f=await held(t);await update(f,(_r,task)=>{task.launchRetry={attempts:1,nextEligibleAt:new Date(Date.now()+20000).toISOString(),reason:'model_rate_limit'};});await f.schedule();assert.equal(count(f),0);assert.equal(f.counts().transports,0);
});
test('F2 terminal run early-return discards retained owner',async t=>{
 const f=await held(t);await update(f,(run,task)=>{task.status='completed';task.exitCode=0;run.status='completed';});await f.schedule();assert.equal(count(f),0);
});
