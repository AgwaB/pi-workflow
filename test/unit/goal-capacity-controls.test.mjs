// These are legacy/compiler/finite controls, NOT qualified original Root channel tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {capacityFixture,capacityReceipt} from './goal-capacity-fixture.mjs';
import {assertCurrentWorkflowLaunchAuthority,WorkflowLaunchAuthorityRegisteredError} from '../../.tmp/unit/launch-authority.js';
import {setSubagentLaunchControlsForTests} from '../../.tmp/unit/subagent-backend.js';
import {assertOriginalPreparedTaskIntent} from '../../.tmp/unit/artifact-graph-runtime.js';
import {workflowDefinitionFingerprint} from '../../.tmp/unit/execution-profile.js';
import {createLaunchReferenceCustody} from '../../.tmp/unit/prepared-launch-custody.js';
import {assertWorkflowGoalInitialSdkRequest} from '../../.tmp/unit/goal-workflow-runtime.js';
test('actual unchanged legacy tuple can launch once after shared capacity; consumed authority refuses',async t=>{
 const f=await capacityFixture(t);await f.hold();await f.schedule();await f.expire();
 const c=f.calls[0],grant=c.launch.authority;assert.equal(c.record.grant,grant);assert.equal(c.record.state.phase,'issued');
 const result=await f.originalLaunch.call(f.backend,c.cwd,c.run,c.task,c.compiled,undefined,undefined,c.launch);
 assert.equal(result.kind,'launched');assert.equal(c.record.grant,grant);assert.equal(c.record.state.phase,'consumed');assert.equal(f.counts().preparations,1);assert.equal(f.counts().transports,1);
 assert.throws(()=>assertCurrentWorkflowLaunchAuthority(c.run,c.task,grant,f.backend.id),/already consumed/);
 // Actual backend must not dispatch the same consumed authority a second time.
 c.task.status='pending';delete c.task.backendHandle;delete c.task.backendTaskId;delete c.task.pid;
 const refused=await f.originalLaunch.call(f.backend,c.cwd,c.run,c.task,c.compiled,undefined,undefined,c.launch);
 assert.equal(refused.kind,'capacity');assert.match(refused.message,/already consumed/);
 assert.equal(c.task.status,'running');assert.equal(c.task.statusDetail,'launch_ack_pending');assert.equal(c.record.state.phase,'consumed');assert.equal(c.record.grant,grant);
 assert.equal(f.counts().transports,1);
 console.log(JSON.stringify({...capacityReceipt(f),scope:'UNCHANGED_TUPLE_LEGACY_ONLY',consumedReplayRefused:true}));
});
test('actual registered recovery also returns capacity; kind alone cannot prove a resumable never-dispatched launch',async t=>{
 const f=await capacityFixture(t);
 setSubagentLaunchControlsForTests({releaseDelayMs:0,retryJitterMs:0,afterLaunchAuthorityRegistered(){throw new WorkflowLaunchAuthorityRegisteredError();}});
 const run=await f.schedule(),c=f.calls[0];
 assert.equal(c.result.kind,'capacity');assert.match(c.result.message,/already registered/);
 assert.equal(c.record.state.phase,'registered');assert.equal(run.tasks[0].status,'running');assert.equal(run.tasks[0].statusDetail,'launch_ack_pending');assert.equal(f.counts().transports,0);
 c.task.status='pending';
 const refused=await f.originalLaunch.call(f.backend,c.cwd,c.run,c.task,c.compiled,undefined,undefined,c.launch);
 assert.equal(refused.kind,'capacity');assert.match(refused.message,/already registered/);
 assert.equal(c.record.state.phase,'registered');assert.equal(f.counts().transports,0);
});
test('actual issued grant from capacity cannot be used for another attempt',async t=>{
 const f=await capacityFixture(t);await f.hold();await f.schedule();const c=f.calls[0];
 c.task.launchRetry={attempts:1};
 assert.throws(()=>assertCurrentWorkflowLaunchAuthority(c.run,c.task,c.launch.authority,f.backend.id),/owner mismatch/);
 assert.equal(f.counts().transports,0);
});
test('actual compiler intent refuses launch-data mutation after capacity, including repair',async t=>{
 const f=await capacityFixture(t);await f.hold();await f.schedule();const c=f.calls[0];
 const binding=workflowDefinitionFingerprint(f.flow.tasks[0]);assertOriginalPreparedTaskIntent(c.compiled,binding,c.cwd,c.run,c.task);
 const prompt=c.compiled.compiledPrompt;c.compiled.compiledPrompt+='MUTATED';
 assert.throws(()=>assertOriginalPreparedTaskIntent(c.compiled,binding,c.cwd,c.run,c.task),/custody changed/);
 c.compiled.compiledPrompt=prompt;assert.throws(()=>assertOriginalPreparedTaskIntent(c.compiled,binding,c.cwd,c.run,c.task));assert.equal(f.counts().transports,0);
});
test('finite retired custody and already-dispatched custody refuse re-continuation (no Root issuer)',()=>{
 const launch={extensions:['NONSECRET']};const retired=createLaunchReferenceCustody(launch,()=>{});retired.retire();assert.throws(()=>retired.assert(launch),/custody changed/);
 const dispatched=createLaunchReferenceCustody(launch,()=>{});dispatched.dispatch(launch);assert.throws(()=>dispatched.assert(launch),/custody changed/);assert.throws(()=>dispatched.dispatch(launch),/custody changed/);
});
test('public copied request/channel cannot turn finite or legacy controls into original Root evidence',()=>{
 assert.throws(()=>assertWorkflowGoalInitialSdkRequest({channel:{initialSdkPort:{}}},{},new AbortController().signal),/custody unavailable/);
});
