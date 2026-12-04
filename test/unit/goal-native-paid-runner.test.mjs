// T13 NONSECRET component slice. NOT a paid runner, human consent, original
// native Root integration, Docker/SDK dispatch or scientific qualification.
// Uses existing ordinary owner fixture, real controller ACK/capture/journal,
// generic controlled-peer SAME ledger channel and opaque DATA evidence store.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, realpath, readdir, chmod, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goalHostWorkFixture } from './helpers/goal-host-work-fixture.mjs';
import * as protocolModule from '../../.tmp/unit/goal-execution-runner-protocol.js';
import { createGoalExecutionBridge } from '../../.tmp/unit/goal-execution-bridge.js';
import { createWorkflowGoalExecutionController } from '../../.tmp/unit/goal-execution-controller.js';
import { captureGoalExecutionInputs } from '../../.tmp/unit/goal-execution-capture.js';
import { goalExecutionRequestFingerprint } from '../../.tmp/unit/goal-execution-session.js';
import { openGoalExecutionRequestBudgetChannel } from '../../.tmp/unit/goal-execution-channel.js';
import { openGoalNativeEvidenceStore } from '../../.tmp/unit/goal-native-evidence-store.js';
import { workflowGoalHostRequestBudget, assertWorkflowGoalHostLifetimeCurrent } from '../../.tmp/unit/goal-workflow-runtime.js';
import { observeGoalNativeSdkResultSource } from '../../.tmp/unit/goal-execution-sdk-transport.js';
import { openWorkflowGoalNativeDriverV3 } from '../../.tmp/unit/goal-execution-native-driver.js';
import { goalHash } from '../../.tmp/unit/goal-json.js';
import { compileGoalCampaignScheduleGeometry } from '../../.tmp/unit/goal-execution-plan.js';
// Compiler geometry is DATA, not qualified SDK model/authority. No profile or
// financial permission is fabricated from this entirely synthetic cell.
function frozenCell() {
  const paths=['PLAN.json','runner.py','test_campaign.py','scoring.py'];
  return compileGoalCampaignScheduleGeometry({
    plan:{schema:'goal-campaign-plan-v1',inputPaths:paths,
      profiles:[{id:'fixture',provider:'fixture',model:'NONSECRET',effort:'off'}],
      cells:[{id:'frozen',task:'fixture',taskKind:'code',structure:'S0',repeats:1,
        agents:[{id:'actor',role:'solver',profileId:'fixture',after:[],requests:2,tokens:100,tools:0,seconds:10}],
        requestsPerTrial:2,tokensPerTrial:100,toolsPerTrial:0,secondsPerTrial:10}],
      protocol:{seed:'fixed-technical-fixture',trialOrder:['frozen-r1'],trialsPerJob:1,concurrency:1,scorerPath:'scoring.py',
        primaryScore:'not-scored',secondaryScore:'not-scored',formatFailure:'unscored',infrastructureFailure:'stop-unscored',
        dataDisclosure:'NONSECRET fixture DATA only',tokenAccounting:'input-output-cache',unknown:'stop-without-retry',replay:'forbidden'}},
    authority:{profile:'campaign-python-v1',mode:'offline-only',imageId:`sha256:${'a'.repeat(64)}`,
      planPath:'PLAN.json',runnerPath:'runner.py',offlineTestPath:'test_campaign.py',paidApproval:'required',
      limits:{jobs:2,jobTimeoutMs:30000,memoryMiB:512,pids:32,scratchMiB:16,inputBytes:10000,outputBytes:100000,
        campaignRequests:2,outputTokensPerRequest:100,campaignConcurrency:1,trials:1}},
    writePaths:paths,readPaths:[],remainingGoalRequests:8,goalHeadroomRequests:6});
}
const parseRequest = (...args) => {
  assert.equal(typeof protocolModule.parseGoalNativeRunnerRequest, 'function', 'T13 closed runner DATA grammar must exist');
  return protocolModule.parseGoalNativeRunnerRequest(...args);
};
const protocol = () => ({ schema:'goal-native-runner-protocol-v1',execution:'async-submit-poll',concurrency:1,
  limits:{contextBytes:4096,contextChunks:2,contextChunkBytes:2048,pendingRequests:1,resultPageBytes:2048},
  accounting:{requests:'submit-no-refund',tools:'before-execution-no-refund',tokens:'input-output-cache-separate',reasoning:'subset-of-output',cacheWrite1h:'subset-of-cacheWrite',missingUsage:'stop-unknown',overrun:'stop-record-no-refund',invoiceProof:false},
  clocks:{job:'host-job-preparation',trial:'host-trial-admission',agent:'host-agent-admission',model:'min-original-job-trial-agent-sdk',control:'original-bridge-wall-operation'},
  failure:{unknown:'stop-without-retry',replay:'forbidden',format:'unscored',infrastructure:'stop-unscored',unsupported:'not-executed-unscored'},
  scoring:{scorerPath:'scoring.py',outputSchema:'goal-native-score-data-v1'},
  final:{schema:'goal-native-campaign-results-v1',coverage:'all-declared-trials-and-agents',dataCodec:'goal-native-evidence-data-v1'}});
const digest = 'a'.repeat(64);
const submit = (overrides = {}) => ({command:'sdk-submit',trialId:'frozen-r1',agentId:'actor',contextSha256:digest,...overrides});
const valid = () => [
  {command:'describe-page',offset:0}, {command:'context-begin',bytes:4096,chunks:2,sha256:digest},
  {command:'context-chunk',offset:0,text:'雪'}, submit(), {command:'sdk-status',requestId:'sdk-1'},
  {command:'sdk-page',requestId:'sdk-1',offset:0}, {command:'scoring-prepare'}, {command:'scoring-status'}, {command:'final'}];
test('T13 closed runner command grammar owns DATA and preserves the existing protocol hash', () => {
  const p = protocol(), hash = goalHash(p);
  for (const command of valid()) {
    const original = structuredClone(command), parsed = parseRequest(command,p);
    assert.deepEqual(parsed,original); assert(Object.isFrozen(parsed)); assert(!Object.isFrozen(command));
    command.command = 'mutated'; assert.deepEqual(parsed,original);
    assert.deepEqual(parseRequest(JSON.stringify(original),p),original);
  }
  assert.equal(goalHash(p),hash); assert(!Object.isFrozen(p));
});
test('T13 exact command fields reject credentials, tools, paid selectors and step authority without getters', () => {
  assert.equal(typeof protocolModule.parseGoalNativeRunnerRequest,'function');
  let effects=0; const poison=()=>{effects++;throw Error('must not execute');};
  for (const command of valid()) {
    for (const key of Object.keys(command)) {
      const missing={...command}; delete missing[key]; assert.throws(()=>parseRequest(missing,protocol()));
      assert.throws(()=>parseRequest(Object.defineProperty({...command},key,{enumerable:true,get:poison}),protocol()));
    }
    for (const key of ['approved','apiKey','model','options','budget','owner','step','deadline','mode','tool'])
      assert.throws(()=>parseRequest({...command,[key]:'untrusted'},protocol()));
  }
  for (const command of ['tool-submit','paid-submit','sdk-retry','unknown','__proto__','constructor'])
    assert.throws(()=>parseRequest({command},protocol()));
  assert.throws(()=>parseRequest(new Proxy({}, {get:poison,ownKeys:poison,getPrototypeOf:poison}),protocol()));
  assert.throws(()=>parseRequest('{"command":"final","comm\\u0061nd":"sdk-submit"}',protocol()));
  assert.equal(effects,0);
});
test('T13 context/page/count bounds fail closed; parser does not infer state or foreign membership', () => {
  assert.equal(typeof protocolModule.parseGoalNativeRunnerRequest,'function');
  for (const input of [
    {command:'context-begin',bytes:4097,chunks:2,sha256:digest},
    {command:'context-begin',bytes:2049,chunks:1,sha256:digest},
    {command:'context-begin',bytes:1,chunks:3,sha256:digest},
    {command:'context-begin',bytes:0,chunks:1,sha256:digest},
    {command:'context-chunk',offset:0,text:''}, {command:'context-chunk',offset:0,text:'雪'.repeat(683)},
    {command:'context-chunk',offset:4096,text:'x'}, {command:'context-chunk',offset:0,text:'\ud800'},
    {command:'sdk-page',requestId:'sdk-1',offset:-0}, {command:'sdk-status',requestId:'bad/id'},
  ]) assert.throws(()=>parseRequest(input,protocol()));
  assert.throws(()=>parseRequest({command:'final'},{...protocol(),approved:true}));
  // Syntax is not frozen schedule membership, a request token or paid authority.
  assert.equal(parseRequest(submit({agentId:'foreign'}),protocol()).agentId,'foreign');
});
const limits={frameBytes:4096,payloadBytes:2048,inputBytes:32768,replyBytes:32768,frames:20,depth:8,sequence:20,wallMs:2000,operationMs:500};
const line=(sequence,payload,kind='request')=>Buffer.from(JSON.stringify({schema:'goal-execution-bridge-v1',sequence,kind,payload})+'\n');
const turn=()=>new Promise(setImmediate);
async function writable(path) { const st=await lstat(path); if(!st.isDirectory()||st.isSymbolicLink())return;
  await chmod(path,0o700); for(const n of await readdir(path))await writable(join(path,n)); }
async function integrated(t, fault) {
  const f=await goalHostWorkFixture(t), parent=await realpath(await mkdtemp(join(tmpdir(), 'dr13-')));
  const geometry=frozenCell(),trial=geometry.trials[0],cell=geometry.plan.cells[0],actor=cell.agents[0];
  assert(Object.isFrozen(geometry.plan.cells)); assert.equal(geometry.totals.requests,2);
  let store,channel,controller; const receipts=[],coverage=[],sends=[]; let driverCalls=0, bridgeEvidence;
  t.after(async()=>{const failures=[];for(const close of [()=>controller?.stop(),()=>channel?.close(),()=>store?.close()]) {
    try{await close();}catch(e){failures.push(e);}}
    // UNKNOWN channel cleanup legitimately rejects but must still close resources.
    if(!fault && failures.length)throw new AggregateError(failures,'cleanup');
    for(const error of failures)assert.match(String(error),/UNKNOWN|unsettled|retired|stopped|revoked/i);
    await assert.rejects(lstat(join(parent,'controller.sock')),error=>error.code==='ENOENT');
    await assert.rejects(lstat(join(parent,'budget.sock')),error=>error.code==='ENOENT');
    await writable(parent);await rm(parent,{recursive:true,force:true}); });
  const budget=workflowGoalHostRequestBudget(f.lifetime), before=await budget.settledRequestCount();
  const candidateHash=goalHash({fixture:'not-paid'}), profileHash=goalHash({profile:'offline'});
  const profile={id:'offline',kind:'offline',profileHash};
  const request={operationId:'one-cell',profileId:'offline',expectedCandidateHash:candidateHash};
  const identity={operationId:request.operationId,requestFingerprint:goalExecutionRequestFingerprint(request)};
  controller=await createWorkflowGoalExecutionController({lifetime:f.lifetime,ownerId:'T13-component',
    storeRoot:join(parent,'journal'),socketPath:join(parent,'controller.sock'),attemptKey:'submit',maximumOperations:1,profiles:[profile],
    async captureInputs(input){
      assert.equal(controller.status(identity).acknowledged,true);
      return captureGoalExecutionInputs({root:join(parent,'capture'),owner:input.owner,ownerId:'T13-component',epoch:input.epoch,
        operationId:request.operationId,expectedCandidateHash:candidateHash,profileHash,writePaths:['runner.py'],readPaths:[],maxBytes:1024,
        files:[{path:'runner.py',mode:0o644,bytes:Buffer.from('# inert NONSECRET DATA fixture\n')}],
        assertSourceCurrent(){assertWorkflowGoalHostLifetimeCurrent(f.lifetime);}});
    },
    assertOfflineAuthority(){}, // Explicit technical fixture, not original Goal execution permission.
    async driver({signal}){
      driverCalls++;
      store=await openGoalNativeEvidenceStore({root:join(parent,'data'),owner:f.lifetime,ownerId:'T13-component',epoch:0,
        maximumRecords:4,maximumRecordBytes:16384,maximumTotalBytes:65536});
      channel=await openGoalExecutionRequestBudgetChannel({budget,evidenceRoot:join(parent,'requests'),socketPath:join(parent,'budget.sock'),
        attemptKey:'requests',prefix:'T13',stopped:signal,live(){assertWorkflowGoalHostLifetimeCurrent(f.lifetime);},
        async current(){return 'frozen-component';},async publishCoverage(data){coverage.push(data);}});
      let issued=0; const writes=[];
      const bridge=createGoalExecutionBridge({limits,onRequest:async(frame)=>{
        const data=parseRequest(frame.payload,protocol());
        if(data.command!=='sdk-submit'||data.trialId!==trial.id||data.agentId!==actor.id||data.contextSha256!==digest)
          throw Error('foreign frozen actor/trial/context or unsupported command');
        if(issued>=Math.min(actor.requests,cell.requestsPerTrial,geometry.totals.requests))throw Error('frozen cell request cap');
        const id=`fixture-${++issued}`,commitment=goalHash({id,request:data});
        const token=await channel.reserve({id,commitment});await channel.release(token);
        await budget.assertRequestLaunchAdmissible(()=>assertWorkflowGoalHostLifetimeCurrent(f.lifetime));
        channel.assertDispatchCurrent(token,commitment);
        sends.push(id); // Fixed NONSECRET observation immediately after guard; NEVER model/network send.
        if(fault==='usage') {await channel.settle(token,false);throw Error('unreachable');}
        await channel.settle(token,true);
        const receipt=await store.put(id,JSON.stringify({schema:'T13-FIXTURE-NOT-SDK',id,usage:{input:2,output:1},syntheticOnly:true}));
        receipts.push(receipt);
        return {outcome:'known',payload:{id}};
      }},signal);
      bridge.connect({async write(text){if(fault==='ack')throw Error('lost runner reply ACK');writes.push(JSON.parse(text));},close(){}});
      async function exchange(bytes){bridge.receive(bytes);
        // Existing bridge wall/operation timers bound this wait. No timer is
        // renewed by polls or host fixture requests; no fallback/retry exists.
        while(['handling','writing'].includes(bridge.status().phase))await turn();
      }
      if(fault==='malformed')await exchange(Buffer.from('{broken}\n'));
      else if(fault==='overflow')await exchange(Buffer.alloc(limits.frameBytes+1,120));
      else if(fault==='step')await exchange(line(2,submit()));
      else if(fault==='foreign')await exchange(line(1,submit({agentId:'foreign'})));
      else if(fault==='trial')await exchange(line(1,submit({trialId:'foreign-r1'})));
      else if(fault==='tool')await exchange(line(1,{command:'tool-submit',tool:'read'}));
      else {
        await exchange(line(1,submit()));
        if(bridge.status().phase==='open')await exchange(line(2,submit()));
        if(fault==='cap' && bridge.status().phase==='open')await exchange(line(3,submit()));
        else if(bridge.status().phase==='open'){bridge.receive(line(3,{command:'final'},'final'));bridge.end();}
      }
      bridgeEvidence=await bridge.drain();
      const receipt=await store.put('bridge',JSON.stringify(bridgeEvidence));receipts.push(receipt);
      if(bridgeEvidence.phase!=='completed')return {kind:'unknown'};
      assert.equal(writes.length,2);
      return {kind:'known',output:{requests:sends.length,syntheticOnly:true,scientificEligibility:'not-established'}};
    }});
  const work=controller.execute(request);
  if(fault) {await assert.rejects(work,/UNKNOWN/);await assert.rejects(controller.execute({...request,operationId:'new-id'}));}
  else {assert.equal((await work).phase,'settled');assert.equal((await controller.execute(request)).phase,'settled');}
  assert.equal(driverCalls,1);
  for(const receipt of receipts) {
    const record=JSON.parse(await store.read(receipt));
    if(receipt.view.id==='bridge')assert.deepEqual(record,bridgeEvidence);
    else assert.equal(record.schema,'T13-FIXTURE-NOT-SDK');
    assert.throws(()=>observeGoalNativeSdkResultSource(receipt,{lifetime:f.lifetime,capture:{},operationId:'one-cell',profileHash}),/original SDK result/);
  }
  return {budget,before,coverage,sends,bridgeEvidence};
}
test('T13 one frozen NONSECRET cell traverses SAME bridge/controller/ledger/evidence twice, no replay',async t=>{
  const f=await integrated(t);assert.deepEqual(f.sends,['fixture-1','fixture-2']);assert.equal(f.coverage.length,2);
  assert.equal(await f.budget.settledRequestCount(),f.before+2);
  assert.deepEqual(f.bridgeEvidence.operations.map(x=>[x.outcome,x.replyWritten]),[['known',true],['known',true]]);
});
for(const fault of ['malformed','overflow','step','foreign','trial','tool','cap','usage','ack'])test(`T13 ${fault} fails closed without fallback/new-operation replay`,async t=>{
  const f=await integrated(t,fault);assert.equal(f.bridgeEvidence.phase,'failed');
  assert.equal(f.sends.length,fault==='cap'?2:['usage','ack'].includes(fault)?1:0);
  assert.equal(f.bridgeEvidence.operations.at(-1)?.outcome ?? 'unknown','unknown');
  if(fault==='cap')assert.equal(await f.budget.settledRequestCount(),f.before+2);
  if(!['usage','ack','cap'].includes(fault)){
    assert.equal(await f.budget.settledRequestCount(),f.before);assert.equal(f.coverage.length,0);
  }
  if(fault==='usage')assert.equal(await f.budget.settledRequestCount(),null);
  if(fault==='ack')assert.equal(await f.budget.settledRequestCount(),f.before+1,'lost runner ACK cannot refund observed fixture charge');
});
test('T13 hung operation timeout stays UNKNOWN/no retry (existing bridge deadline, no paid dispatch)',async()=>{
  let calls=0;const bridge=createGoalExecutionBridge({limits:{...limits,operationMs:20},onRequest(){calls++;return new Promise(()=>{});}});
  bridge.connect({async write(){assert.fail('no reply');},close(){}});bridge.receive(line(1,submit()));
  const data=await bridge.drain();assert.equal(data.phase,'failed');assert.equal(data.unresolved,true);
  assert.equal(data.operations[0].outcome,'unknown');assert.equal(bridge.receive(line(2,submit())),false);assert.equal(calls,1);
});
test('T13 fake/paid selector DTO cannot replace original native driver ports',async()=>{
  let effects=0;const effect=()=>{effects++;throw Error('no effects');};
  for(const mode of ['fake','paid'])await assert.rejects(openWorkflowGoalNativeDriverV3({lifetime:{},grant:{},capture:{},operationId:'not-authority',
    profile:{},observation:{},maximumRecordBytes:1024,maximumTotalBytes:4096,assertMayStartRequest:effect,publishCoverage:effect,mode}),/exact own options/);
  assert.equal(effects,0);
});
