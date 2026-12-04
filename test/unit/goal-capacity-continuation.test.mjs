// Scheduler integration only: real producers, fake transport, no Root enrollment.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {capacityFixture} from './goal-capacity-fixture.mjs';
import {readRunRecord,writeRunRecord} from '../../.tmp/unit/store.js';
import {setSubagentLaunchControlsForTests} from '../../.tmp/unit/subagent-backend.js';
import {WorkflowLaunchAuthorityRegisteredError} from '../../.tmp/unit/launch-authority.js';
const current=async f=>readRunRecord(f.cwd,f.run.runId);
const save=async(f,change)=>{const run=await current(f);change(run,run.tasks[0]);await writeRunRecord(f.cwd,run);};
async function held(t,options){const f=await capacityFixture(t,options);await f.hold();await f.schedule();assert.equal(f.counts().transports,0);assert.equal(f.calls[0].record.state.phase,'issued');return f;}
function refused(f,run){assert.equal(f.counts().transports,0);assert.notEqual(run.tasks[0].status,'running');}
test('CP positive: next scheduler pass uses original run/task/compiled/launch/grant once, without preparation',async t=>{
 const f=await held(t);const a=f.calls[0];await f.expire();const run=await f.schedule();const b=f.calls[1];
 assert.equal(run.tasks[0].status,'running');assert.equal(f.counts().transports,1);assert.equal(f.counts().preparations,1);
 for(const field of ['run','task','compiled','launch','record'])assert.strictEqual(b[field],a[field],field);
 assert.strictEqual(b.launch.authority,a.record.grant);assert.equal(b.record.state.phase,'consumed');
 console.log(JSON.stringify({scope:'LEGACY_NOT_ROOT',originalReferences:true,preparations:1,transports:1,modelCalls:0}));
});
test('CP positive: sibling state written between passes survives every backend and scheduler write',async t=>{
 const f=await held(t,{sibling:true});await save(f,run=>{const sibling=run.tasks[1];sibling.status='completed';sibling.statusDetail='completed';sibling.exitCode=0;sibling.lastMessage='CP_SIBLING_PERSISTED';sibling.usage={inputTokens:123};});
 const before=(await current(f)).tasks[1];await f.expire();const run=await f.schedule();
 assert.equal(run.tasks[0].status,'running');assert.deepEqual((await current(f)).tasks[1],before);
 assert.equal(f.counts().preparations,1);assert.strictEqual(f.calls[1].launch,f.calls[0].launch);
});
test('CP registered-then-capacity is not a continuation and cannot dispatch',async t=>{
 const f=await capacityFixture(t);setSubagentLaunchControlsForTests({releaseDelayMs:0,retryJitterMs:0,afterLaunchAuthorityRegistered(){throw new WorkflowLaunchAuthorityRegisteredError();}});
 await f.schedule();assert.equal(f.calls[0].record.state.phase,'registered');assert.equal(f.calls[0].result.kind,'capacity');
 await save(f,(_,task)=>{task.status='pending';task.statusDetail='pending';delete task.backendFiles;delete task.startedAt;});
 const run=await f.schedule();assert.equal(f.counts().transports,0);assert.equal(f.counts().preparations,1);
 assert.equal((await current(f)).tasks[0].launchAuthority.records.at(-1).state.phase,'registered');
});
test('CP consumed launch is not continuable',async t=>{
 const f=await capacityFixture(t);await f.schedule();assert.equal(f.counts().transports,1);
 await save(f,(_,task)=>{task.status='pending';task.statusDetail='pending';delete task.backendHandle;delete task.backendTaskId;delete task.pid;});
 await f.schedule();assert.equal(f.counts().transports,1);assert.equal(f.counts().preparations,1);
});
test('CP different attempt invalidates the old in-process entry',async t=>{
 const f=await held(t);await save(f,(_,task)=>{task.launchRetry={attempts:1};});await f.expire();refused(f,await f.schedule());
 assert.equal(f.counts().preparations,1);
});
test('CP mutated original lowered prompt after capacity refuses and cannot be repaired',async t=>{
 const f=await held(t),c=f.calls[0],prompt=c.compiled.compiledPrompt;c.compiled.compiledPrompt+='CP_MUTATION';await f.expire();refused(f,await f.schedule());
 c.compiled.compiledPrompt=prompt;await save(f,(_,task)=>{task.status='pending';task.statusDetail='pending';});refused(f,await f.schedule());assert.equal(f.counts().preparations,1);
});
test('CP source prompt changed after capacity refuses',async t=>{
 const f=await held(t);f.flow.tasks[0].compiledPrompt+='CP_SOURCE_MUTATION';await f.expire();refused(f,await f.schedule());assert.equal(f.counts().preparations,1);
});
test('CP entry is one-use even if persisted consumed DATA is restored to issued',async t=>{
 const f=await held(t);await f.expire();await f.schedule();assert.equal(f.counts().transports,1);
 await save(f,(_,task)=>{task.status='pending';task.statusDetail='pending';delete task.backendHandle;delete task.backendTaskId;delete task.pid;task.launchAuthority.records.at(-1).state={phase:'issued'};});
 await f.schedule();assert.equal(f.counts().transports,1);assert.equal(f.counts().preparations,1);
});
test('CP fresh process has no original owner: persisted issued DATA cannot continue',async t=>{
 const f=await held(t);await f.expire();const flowPath=join(f.cwd,'cp-flow.json');await writeFile(flowPath,JSON.stringify(f.flow));
 const engine=new URL('../../.tmp/unit/engine.js',import.meta.url).href,backend=new URL('../../.tmp/unit/subagent-backend.js',import.meta.url).href;
 const source=`import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {scheduleRun} from ${JSON.stringify(engine)};import {setSubagentApiForTests} from ${JSON.stringify(backend)};let calls=0;setSubagentApiForTests({async runSubagent(){calls++;throw new Error('UNEXPECTED TRANSPORT');},async getSubagentStatus(){return null;},async reconcileSubagentRun(){return {};},async interruptSubagent(){return {};}});const flow=JSON.parse(await readFile(${JSON.stringify(flowPath)},'utf8'));const run=await scheduleRun(${JSON.stringify(f.cwd)},${JSON.stringify(f.run.runId)},flow);assert.equal(calls,0);assert.notEqual(run.tasks[0].status,'running');console.log('CP_FRESH_PROCESS_REFUSED modelCalls=0');`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',env:process.env});
 assert.equal(child.status,0,child.stdout+child.stderr);assert.match(child.stdout,/CP_FRESH_PROCESS_REFUSED/);assert.equal(f.counts().transports,0);
});
test('CP JSON record consumed between passes invalidates still-issued original owner',async t=>{
 const f=await held(t);await save(f,(_,task)=>{task.launchAuthority.records.at(-1).state={phase:'consumed',backendRunId:'cp_other_run',backendAttemptId:'cp_other_attempt'};});
 await f.expire();refused(f,await f.schedule());assert.equal(f.calls[0].record.state.phase,'issued');assert.equal(f.counts().preparations,1);
});
