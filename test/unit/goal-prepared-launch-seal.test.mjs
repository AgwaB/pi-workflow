// Finite reference mechanics and source wiring ONLY; never original Goal/H1 authority.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {captureLaunchData, launchDataFields, assertLaunchDataKeys, createLaunchReferenceCustody, referencesLaunchDataPaths} from '../../.tmp/unit/prepared-launch-custody.js';
import {bindWorkflowGoalPreparedLaunch, captureWorkflowGoalPreparedLaunchInputs, transferWorkflowGoalPreparedLaunch, assertWorkflowGoalPreparedLaunch, assertWorkflowGoalInitialSdkRequest} from '../../.tmp/unit/goal-workflow-runtime.js';
const fixture=()=>({extensions:['candidate','budget','fast'],noExtensions:true,headlessBootstrap:{schema:'NONSECRET_INACTIVE_DATA'},nativeHost:{tools:['read']},resourcePolicy:{skillDiscovery:'disabled'},toolProviders:{read:{kind:'fixture'}},generatedExtensions:[{kind:'openai-fast',path:'fast',expectedBytes:'NONSECRET',config:{model:'FIXTURE',nested:{tier:'fast'}}}],captureToolCalls:true,toolResultBudget:{configured:true,source:'fixture',maxTotalChars:100},artifactBinding:{manifestPath:'manifest',expectedManifestBytes:'NONSECRET_MANIFEST',wrapperPath:'wrapper',expectedWrapperBytes:'NONSECRET_WRAPPER'}});
const context=()=>({agent:'fixture',agentSystemPrompt:'SYSTEM',compiledPrompt:'PROMPT',cwd:'/NONSECRET',runtime:{model:'openai/NONSECRET',thinking:'low',tools:['read','write']},safety:{isolation:'fixture'},artifactGraph:{source:'NONSECRET'}});
test('finite positive: original references, one move, post-dispatch observation, retirement; no authority issued',()=>{
 const original=fixture(),compiled=context(),checkCompiled=captureLaunchData(compiled);let live=true;
 const seal=createLaunchReferenceCustody(original,()=>{assert.ok(live);checkCompiled();});
 const before=JSON.stringify(original);seal.assert(original);assert.equal(JSON.stringify(original),before);
 const NONAUTHORITY=Object.freeze({scope:'FINITE_DATA_NOT_A_GRANT'}),moved={...original,authority:NONAUTHORITY};
 seal.move(original,moved);assert.equal(moved.extensions,original.extensions);assert.equal(moved.authority,NONAUTHORITY);
 assert.throws(()=>seal.assert(original));seal.assert(moved);seal.dispatch(moved);seal.current(moved);
 assert.throws(()=>seal.dispatch(moved));assert.throws(()=>seal.move(moved,{...moved}));
 live=false;assert.throws(()=>seal.current(moved));seal.retire();assert.throws(()=>seal.current(moved));
 console.log(JSON.stringify({scope:'FINITE_NOT_ORIGINAL_AUTHORITY',sameReferences:true,grantIssuance:0,nativeDispatch:0,retired:true}));
});
for(const [name,change] of Object.entries({
 'foreign-copy':x=>({...structuredClone(x),authority:{scope:'NONAUTHORITY'}}),
 'extra-field':x=>({...x,authority:{},extra:true}),
 'changed-policy':x=>({...x,resourcePolicy:{...x.resourcePolicy},authority:{}}),
 'removed-field':x=>{const y={...x,authority:{}};delete y.artifactBinding;return y;},
 'missing-authority':x=>({...x})
}))test('negativeExpectedFailure dedicated finite move rejects '+name,()=>{
 const x=fixture(),seal=createLaunchReferenceCustody(x,()=>{});assert.throws(()=>seal.move(x,change(x)),/custody changed/);seal.assert(x);
 const authorized={...x,authority:{scope:'NONAUTHORITY'}};seal.move(x,authorized);
 assert.throws(()=>seal.move(authorized,{...authorized}),/custody changed/);
});
test('source whole-launch remains pinned after authorized move; value-equal source replacement is refused',()=>{
 const original=fixture(),seal=createLaunchReferenceCustody(original,()=>{}),authorized={...original,authority:{scope:'NONAUTHORITY'}};
 seal.move(original,authorized);original.extensions=[...original.extensions];assert.throws(()=>seal.current(authorized),/custody changed/);
});
test('fail-only path classification cannot mint and never evaluates legacy getters or proxy traps',()=>{
 let reads=0;const legacy={get extensions(){reads++;return ['private-path'];}},paths=new Set(['private-path']);
 assert.equal(referencesLaunchDataPaths(legacy,paths),false);assert.equal(reads,0);
 assert.equal(referencesLaunchDataPaths(new Proxy({}, {getOwnPropertyDescriptor(){reads++;return undefined;}}),paths),false);assert.equal(reads,0);
 assert.equal(referencesLaunchDataPaths({extensions:['other','private-path']},paths),true);
 const run={cwd:'/NONSECRET',runId:'LEGACY'},task={specId:'fixture'},out=transferWorkflowGoalPreparedLaunch(run.cwd,run,task,context(),legacy,{scope:'NONAUTHORITY'});
 assert.equal(reads,1);assert.deepEqual(out.extensions,['private-path']);
});
test('complete final forwarding snapshot catches await-time option drift, copied grant and accessors',async()=>{
 const x=fixture(),options={cwd:'/NONSECRET',task:'PROMPT',systemPrompt:'SYSTEM',model:'FIXTURE',thinking:'low',tools:['read'],extensions:x.extensions,durableLaunchBarrier:{subject:'NONSECRET'},toolResultBudget:{maxTotalChars:100}};
 const check=captureLaunchData(options);await Promise.resolve();options.systemPrompt='FOREIGN';assert.throws(check);
 const y=fixture(),seal=createLaunchReferenceCustody(y,()=>{}),grant={scope:'NONAUTHORITY'},authorized={...y,authority:grant};seal.move(y,authorized);
 authorized.authority={...grant};assert.throws(()=>seal.assert(authorized));
});
for(const [name,mutate] of Object.entries({
 'extension-order':x=>x.extensions.reverse(), 'extension-content':x=>x.extensions[1]='foreign',
 'policy':x=>x.resourcePolicy.skillDiscovery='enabled', 'artifact':x=>x.artifactBinding.expectedManifestBytes='DRIFT',
 'generated-config':x=>x.generatedExtensions[0].config.nested.tier='DRIFT',
 'generated-order':x=>x.generatedExtensions.unshift({...x.generatedExtensions[0]}),
 'nativeHost':x=>x.nativeHost.tools.push('exec'),'budget':x=>x.toolResultBudget.maxTotalChars++,
 'provider':x=>x.toolProviders.read.kind='foreign','bootstrap':x=>x.headlessBootstrap.schema='foreign',
 'capture':x=>x.captureToolCalls=false,'isolation':x=>delete x.noExtensions,
 'unknown-field':x=>x.unknown='DRIFT','nested-unknown':x=>x.generatedExtensions[0].config.extra='DRIFT',
 'authority-copy':x=>x.authority={issuer:'publicDTO'},'equal-array-copy':x=>x.extensions=[...x.extensions]
}))test('negativeExpectedFailure launch drift: '+name,async()=>{
 const x=fixture(),seal=createLaunchReferenceCustody(x,()=>{});await Promise.resolve();mutate(x);assert.throws(()=>seal.assert(x),/custody changed/);
});
for(const [name,mutate] of Object.entries({
 'profile':x=>x.agent='DRIFT','prompt':x=>x.compiledPrompt='DRIFT','system':x=>x.agentSystemPrompt='DRIFT',
 'cwd':x=>x.cwd='/DRIFT','model':x=>x.runtime.model='foreign','effort':x=>x.runtime.thinking='high',
 'tools-order':x=>x.runtime.tools.reverse(),'isolation':x=>x.safety.isolation='foreign',
 'source-artifact':x=>x.artifactGraph.source='DRIFT','runtime-unknown':x=>x.runtime.unknown=true
}))test('negativeExpectedFailure full compiled drift after await: '+name,async()=>{
 const original=context(),check=captureLaunchData(original),x=fixture(),seal=createLaunchReferenceCustody(x,check);
 await Promise.resolve();mutate(original);assert.throws(()=>seal.assert(x),/custody changed/);
});
test('negativeExpectedFailure cloned DTO, foreign channel/attempt, late continuation and retired reuse (finite)',async()=>{
 const x=fixture(),channel={},attempt={},original={channel,attempt};let live=original;
 const seal=createLaunchReferenceCustody(x,()=>assert.equal(live,original));
 assert.throws(()=>seal.assert(structuredClone(x)));assert.throws(()=>seal.assert({...x}));
 live={channel:{},attempt};assert.throws(()=>seal.assert(x));live={channel,attempt:{}};assert.throws(()=>seal.assert(x));
 live=original;seal.assert(x);seal.retire();await Promise.resolve();assert.throws(()=>seal.assert(x));
});
test('getters/proxies rejected without getter or trap evaluation; own descriptor and prototype drift',()=>{
 let calls=0;const getter={get extensions(){calls++;return [];}};
 assert.throws(()=>captureLaunchData(getter));assert.equal(calls,0);
 const proxy=new Proxy({}, {ownKeys(){calls++;return [];},getPrototypeOf(){calls++;return Object.prototype;}});
 assert.throws(()=>captureLaunchData(proxy));assert.equal(calls,0);
 const x=fixture(),check=captureLaunchData(x);Object.defineProperty(x,'captureToolCalls',{get(){calls++;return true;}});
 assert.throws(check);assert.equal(calls,0);
 const y=fixture(),checkY=captureLaunchData(y);Object.setPrototypeOf(y,null);assert.throws(checkY);
 assert.throws(()=>assertLaunchDataKeys({extensions:[],unknown:true},['extensions']));
});
test('projected run/task fields preserve absence, reference and descriptor identity without normalization',()=>{
 const x={cwd:'/NONSECRET',runtime:{model:'M'}};const pinned=launchDataFields(x,['cwd','runtime','tools']);
 assert.equal(pinned[6],x.runtime);x.tools=undefined;
 assert.notDeepEqual(launchDataFields(x,['cwd','runtime','tools']),pinned);
});
test('actual runtime exports do NOT issue from public snapshots; SDK-absent legacy spread unchanged',()=>{
 const run={cwd:'/NONSECRET',runId:'NONSECRET'},task={specId:'fixture'},compiled=context(),launch=fixture(),foreignChannel={initialSdkPort:{bootstrap:{issuer:'PUBLIC'}}};
 assert.equal(captureWorkflowGoalPreparedLaunchInputs(run.cwd,run,task,compiled),undefined);
 bindWorkflowGoalPreparedLaunch(foreignChannel,run.cwd,run,task,compiled,launch);
 const dto={issuer:'PUBLIC_NOT_A_GRANT'},out=transferWorkflowGoalPreparedLaunch(run.cwd,run,task,compiled,launch,dto);
 assert.deepEqual(out,{...launch,authority:dto});assert.equal(out.extensions,launch.extensions);assert.notEqual(out,launch);
 assertWorkflowGoalPreparedLaunch(run.cwd,run,task,compiled,launch);
 assert.throws(()=>assertWorkflowGoalInitialSdkRequest(foreignChannel,{},new AbortController().signal),/custody unavailable/);
 assert.equal(Object.getOwnPropertySymbols(launch).length,0);assert.equal(Object.hasOwn(launch,'seal'),false);
});
const root=new URL('../../',import.meta.url),source=name=>readFileSync(new URL('src/'+name,root),'utf8');
function nodes(text,kind){const file=ts.createSourceFile('x.ts',text,ts.ScriptTarget.Latest,true),found=[];function walk(n){if(n.kind===kind)found.push(n);ts.forEachChild(n,walk);}walk(file);return found;}
test('source wiring: real root private maps only; full compiled capture and original request linkage; no test issuer',()=>{
 const text=source('goal-workflow-runtime.ts');
 const calls=nodes(text,ts.SyntaxKind.CallExpression).filter(n=>n.expression.getText().endsWith('initialLaunchOwners.set'));
 assert.equal(calls.length,1);assert.ok(calls[0].getText().includes('request: initialSdkRequest'));
 let ownerGuard=calls[0].parent;while(ownerGuard && !ts.isIfStatement(ownerGuard))ownerGuard=ownerGuard.parent;
 assert.ok(ownerGuard);assert.equal(ownerGuard.expression.getText(),'initialSdkRequest && initialLifetime && channel.initialSdkPort');
 assert.match(text,/custody\.current\(seal\.current\); seal\.assertOptions\?\.\(\)/);
 assert.match(text,/request\.launchSeal = seal/);assert.match(text,/s\.launchSeal\.observe\(\)/);
 assert.match(text,/owner\.cwd !== cwd \|\| owner\.run !== run \|\| owner\.task !== task \|\| owner\.compiled !== compiled/);
 assert.match(text,/initialSdkRequests\.get\(initialSdkRequest\) !== originalRequest/);
 assert.match(text,/entry\?\.channel !== channel/);assert.match(text,/entry\.attemptKey !== attemptKey/);
 assert.match(text,/initialSdkRequests\.delete\(initialSdkRequest\)/);
 assert.match(text,/record\.grant === authority/);assert.match(text,/record\?\.state\.phase !== "issued"/);
 assert.match(text,/request\.launchSeal \|\| request\.compiled !== compiled/);
 assert.match(text,/initialLaunchInputs\.delete\(inputToken!/);
 assert.doesNotMatch(text,/export (?:function|const) \w*(?:Seal|Custody)\w*ForTests/);
 const names=nodes(text,ts.SyntaxKind.FunctionDeclaration).filter(n=>n.name?.text.includes('PreparedLaunch')).map(n=>n.name.text);
 assert.ok(names.includes('transferWorkflowGoalPreparedLaunch'));assert.ok(!names.some(n=>/Tests/.test(n)));
});
test('source wiring: all three authority spreads use dedicated transfer; final fence after last await and before actual api forwarding',()=>{
 const backend=source('subagent-backend.ts'),engine=source('engine.ts');
 const transferCalls=text=>nodes(text,ts.SyntaxKind.CallExpression).filter(n=>n.expression.getText()==='transferWorkflowGoalPreparedLaunch');
 assert.equal(transferCalls(engine).length,2);assert.equal(transferCalls(backend).length,1);
 assert.doesNotMatch(engine,/\{ \.\.\.preparedLaunch, authority \}/);assert.doesNotMatch(backend,/sealedLaunch = \{ \.\.\.basePreparedLaunch, authority \}/);
 const fn=nodes(backend,ts.SyntaxKind.FunctionDeclaration).find(n=>n.name?.text==='prepareSubagentTaskLaunch').getText();
 assert.ok(fn.indexOf('captureWorkflowGoalPreparedLaunchInputs')<fn.indexOf('await '));
 assert.ok(fn.indexOf('bindWorkflowGoalPreparedLaunch')>fn.indexOf('const launch: PreparedWorkflowTaskLaunch'));
 const final='assertWorkflowGoalPreparedLaunch(cwd, run, task, compiledTask, sealedLaunch, subagentOptions);';
 const at=backend.indexOf(final),next=backend.slice(at+final.length,backend.indexOf('}',at));
 assert.match(next,/return runSubagentWithWorkflowWorkerRole\(api, subagentOptions\)/);assert.doesNotMatch(next,/await /);
 assert.match(backend,/captureWorkflowGoalPreparedLaunchOptions\(cwd, run, task, compiledTask, sealedLaunch, subagentOptions\)/);
 assert.doesNotMatch(backend,/headlessBootstrap:\s*(?:requestChannel\.)?initialSdkPort\.bootstrap/);
 const worker=nodes(backend,ts.SyntaxKind.FunctionDeclaration).find(n=>n.name?.text==='runSubagentWithWorkflowWorkerRole').getText();
 assert.match(worker,/return await api\.runSubagent\(options\)/);
});
test('source invariants: closed gates, 4arg ABI and budgets remain byte-exact outside permitted delta files',()=>{
 assert.match(source('workflow-goal-workspace-tools.ts'),/const initialSdkEntryAdmitted: boolean = false/);
 assert.match(source('goal-initial-sdk-native-supplier.ts'),/const ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED: boolean = false/);
 assert.match(source('goal-workflow-runtime.ts'),/grant\?\.state\.phase !== "consumed"/);
 assert.match(source('goal-workflow-runtime.ts'),/await current\(true\)/);
 console.log(JSON.stringify({scope:'SOURCE_WIRING_NOT_LIVE_ROOT_SUCCESS',parentIntentGap:'PENDING',Node22:'OWNER_DEFERRED_UNKNOWN',modelNetwork:0,credentialDataReads:0}));
});
