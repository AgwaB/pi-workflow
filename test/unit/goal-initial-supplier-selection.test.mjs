// DATA-only selection description. No original issuer, launch, consent or auth is fabricated.
import test from 'node:test';
import { initialSdkSkip, initialSdkTest } from './helpers/initial-sdk-lane.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {runInitialSdkNativeSupplier} from '../../.tmp/unit/goal-initial-sdk-native-supplier.js';
import * as hostApi from '../../.tmp/unit/goal-execution-sdk-host.js';
import * as source from '../../.tmp/unit/goal-initial-sdk-source.js';
const root=new URL('../../',import.meta.url);
const fixed=join(source.INITIAL_SDK_PACKAGE,'node_modules/@earendil-works/pi-ai');
function carrier(pair=true){
 let calls=0;
 const unused=()=>{calls++;throw Error('NONSECRET_NO_EFFECTS');};
 const registry={getAvailable:unused,captureRequestAuthProvenance:unused,getRequestAuthProvenanceView:unused,getApiKeyAndHeadersWithProvenance:unused,
 ...(pair?{startRequestAuthOperation:unused,getRequestAuthOperationView:unused}:{})};
 return {registry,assertNoCalls(){assert.equal(calls,0);}};
}
test('closed supplier description exists without changing the four-argument binder',()=>{
 assert.equal(typeof hostApi.describeWorkflowGoalInitialSdkSupplier,'function');
 assert.equal(hostApi.bindWorkflowGoalSdkHost.length,4);
});
for(const [label,sdkRoot,pair] of [['installed','/installed-sdk',true],['legacy',fixed,false],['CT-path-only',fixed,true]])
 test('supplier description refuses '+label+' without invoking public registry methods',{ skip: label !== 'installed' && initialSdkSkip },()=>{
  const c=carrier(pair),host={};
  assert.equal(hostApi.bindWorkflowGoalSdkHost(host,c.registry,sdkRoot,'1.5.2').available,true);
  assert.deepEqual(hostApi.describeWorkflowGoalInitialSdkSupplier(host),{status:'refused',reason:'INITIAL_ORIGINAL_HOST_UNQUALIFIED',sdkEntry:'refused',importAdmitted:false});
  c.assertNoCalls();
 });
test('unbound/proxy carriers cannot supply authority or execute getters',()=>{
 let reads=0;const proxy=new Proxy({}, {get(){reads++;throw Error('no getter');}});
 for(const host of [{},proxy]){
  const result=hostApi.describeWorkflowGoalInitialSdkSupplier(host);
  assert.equal(result.status,'refused');assert.ok(Object.isFrozen(result));
 }
 assert.equal(reads,0);
});
test('candidate contract is deeply frozen DATA with explicit original-custody prerequisites',()=>{
 const descriptor=source.INITIAL_SDK_NATIVE_SUPPLIER;
 assert.ok(descriptor,'fixed source descriptor required');
 assert.equal(descriptor.schema,'goal-initial-sdk-supplier-candidate-v1');
 assert.equal(descriptor.packageRoot,source.INITIAL_SDK_PACKAGE);
 assert.equal(descriptor.sdkEntry,'refused');assert.equal(descriptor.importAdmitted,false);
 assert.strictEqual(descriptor.helpers,source.INITIAL_SDK_NATIVE_HELPERS);
 assert.ok(Object.isFrozen(descriptor));assert.ok(Object.isFrozen(descriptor.requires));
 assert.deepEqual(descriptor.requires,['qualified-original-request','private-full-launch-seal','same-peer-current-consumed-ready-backend-ids','successful-physical-release-and-result-ack','supported-route-and-independent-import-qualification']);
 assert.throws(()=>{descriptor.importAdmitted=true;},TypeError);
 assert.throws(()=>{descriptor.requires.push('forged');},TypeError);
});
for(const kind of ['helper-drift','sdk-drift','fast','aborted']) test('supplier refuses '+kind+' before channel/SDK effects',{ skip: kind.endsWith('-drift') && initialSdkSkip },async()=>{
 let channelReads=0,checks=0;
 const channel=new Proxy({}, {get(){channelReads++;throw Error('NONSECRET_CHANNEL_MUST_NOT_OPEN');}});
 const controller=new AbortController();if(kind==='aborted')controller.abort();
 const original=fs.lstatSync;
 const target=kind==='helper-drift'?source.INITIAL_SDK_NATIVE_HELPERS.composition.path:source.INITIAL_SDK_PACKAGE+'/dist/index.js';
 fs.lstatSync=function(path,...args){
  if(path===target){checks++;throw Error('NONSECRET_INJECTED_SOURCE_DRIFT');}
  return Reflect.apply(original,fs,[path,...args]);
 };syncBuiltinESMExports();
 try {
  await assert.rejects(()=>runInitialSdkNativeSupplier({channel,signal:controller.signal,args:[],cwd:'/',agentDir:'/',discovery:'/',
   ...(kind==='fast'?{extensions:{fast:{}}}:{})}),kind==='aborted'?{name:'AbortError'}:kind==='fast'?/Fast is unsupported/:/NONSECRET_INJECTED_SOURCE_DRIFT/);
  assert.equal(channelReads,0);assert.equal(checks,kind==='fast'||kind==='aborted'?0:1);
 } finally {fs.lstatSync=original;syncBuiltinESMExports();}
});
initialSdkTest('pre-gate import audit detects the current CT package before SDK evaluation',async()=>{
 const loader=fileURLToPath(new URL('./helpers/goal-initial-sdk-import-audit.mjs',import.meta.url));
 const sdk=pathToFileURL(join(source.INITIAL_SDK_PACKAGE,'dist/index.js')).href;
 const result=await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--no-warnings','--experimental-loader',loader,'--input-type=module','-e',`await import(${JSON.stringify(sdk)})`],
   {env:{PATH:'',HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,PI_OFFLINE:'1'},stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
 });
 assert.equal(result.code,1);assert.equal(result.stdout,'');assert.match(result.stderr,/TEST_FORBIDS_PRE_GATE_SDK_IMPORT/);
 assert.match(result.stderr,/PRE_GATE_SDK_IMPORTS=1/);
});
test('supplier checks helper drift before opening its authenticated exchange',async()=>{
 const text=await readFile(new URL('src/goal-initial-sdk-native-supplier.ts',root),'utf8');
 const start=text.indexOf('export async function runInitialSdkNativeSupplier(');
 const body=text.slice(start);
 assert.ok(body.indexOf('assertInitialNativeHelperSourceCurrent();')>=0);
 assert.ok(body.indexOf('assertInitialNativeHelperSourceCurrent();')<body.indexOf('await openGoalAuthenticatedLocalSession('));
 assert.match(text,/const ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED: boolean = false;/);
});
