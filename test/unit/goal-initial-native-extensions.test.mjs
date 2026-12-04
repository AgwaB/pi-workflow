// NONSECRET technical SDK fixture, never a Goal/H1/Root/import issuer.
import { guardCounts } from './helpers/goal-initial-native-guards.mjs';
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, chmodSync, renameSync, symlinkSync, linkSync, unlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { pathToFileURL } from 'node:url';
import { holdInitialNativeExtensions, assertInitialNativeExtensionsCurrent, projectInitialNativeExtensions } from '../../.tmp/unit/goal-initial-native-extensions.js';
import { runInitialSdkNativeSupplier } from '../../.tmp/unit/goal-initial-sdk-native-supplier.js';
import { snapshotMemoryHeadlessArguments, assertMemorySdkParsedArguments } from '../../tools/release/goal-sdk-memory-arguments.mjs';
import { createMemoryHeadlessRuntime } from '../../tools/release/goal-sdk-memory-runtime.mjs';
import { laneSdkPackage, laneSdkUrl, laneFixtureUrl, requireInitialSdkFixture, initialSdkTest } from './helpers/initial-sdk-lane.mjs';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'sx-')));
function fixture() {
 const dir=mkdtempSync(join(root,'f-')),candidate=join(dir,'candidate.mjs'),budget=join(dir,'budget.mjs');
 writeFileSync(candidate,'export default pi => {};\n',{mode:0o600});
 writeFileSync(budget,'throw Error("EXCLUDED ORIGINAL BUDGET MUST NEVER EVALUATE");\n',{mode:0o600});
 const held=holdInitialNativeExtensions([{path:candidate,role:'candidate'},{path:budget,role:'budget'}],false);
 return {dir,candidate,budget,held};
}
function argv(paths,tools=[]) { return ['--print','--mode','json','--no-session','--no-context-files','--no-skills','--no-extensions','--exclude-tools','subagent',
 '--system-prompt','NONSECRET technical fixture; never submit a prompt.','--model','openai/gpt-4o','--thinking','off',
 ...(tools.length?['--tools',tools.join(',')]:['--no-tools']),...paths.flatMap(path=>['--extension',path]),'UNSUBMITTED parser DATA']; }
test('held regular UID/mode/nlink/bytes/hash/EOF observation and exact one-budget projection preserve legacy argv',()=>{
 const f=fixture();try {
  const args=argv([f.candidate,f.budget]), before=[...args], invocation=snapshotMemoryHeadlessArguments(args);
  const projection=projectInitialNativeExtensions(invocation,f.held.snapshot);
  assert.deepEqual(args,before);assert.deepEqual(projection.extensions,[f.candidate]);
  assert.deepEqual(projection.args,argv([f.candidate]));assertInitialNativeExtensionsCurrent(f.held.snapshot);f.held.assertCurrent();
  assert.deepEqual(f.held.snapshot.files.map(x=>x.mode),[0o600,0o600]);
 }finally{f.held.close();} assert.throws(f.held.assertCurrent);
});
for(const kind of ['missing','extra','duplicate','reordered','alias','relative','budget-missing','candidate-missing']) test('explicit argv negative: '+kind,()=>{
 const f=fixture();try{
  let paths=[f.candidate,f.budget];
  if(kind==='missing')paths=[];if(kind==='extra')paths.push(join(f.dir,'extra.mjs'));
  if(kind==='duplicate')paths.push(f.candidate);if(kind==='reordered')paths.reverse();
  if(kind==='alias')paths[0]=f.dir+'/./candidate.mjs';if(kind==='relative')paths[0]='candidate.mjs';
  if(kind==='budget-missing')paths.pop();if(kind==='candidate-missing')paths.shift();
  assert.throws(()=>projectInitialNativeExtensions(snapshotMemoryHeadlessArguments(argv(paths)),f.held.snapshot));
 }finally{f.held.close();}
});
for(const kind of ['mode','same-size-bytes','append-EOF','truncate','rename-same-bytes','symlink','hardlink','budget-bytes','metadata-hash','metadata-path','ancestor-link']) test('held/path/hash negative: '+kind,()=>{
 const f=fixture();try {
  let snapshot=f.held.snapshot;
  if(kind==='mode')chmodSync(f.candidate,0o644);
  if(kind==='same-size-bytes')writeFileSync(f.candidate,'export default pi => 0; \n');
  if(kind==='append-EOF')writeFileSync(f.candidate,readFileSync(f.candidate)+'x');
  if(kind==='truncate')writeFileSync(f.candidate,'x');
  if(kind==='rename-same-bytes'){const p=join(f.dir,'new.mjs');writeFileSync(p,readFileSync(f.candidate),{mode:0o600});renameSync(p,f.candidate);}
  if(kind==='symlink'){renameSync(f.candidate,f.candidate+'.old');symlinkSync(f.candidate+'.old',f.candidate);}
  if(kind==='hardlink')linkSync(f.candidate,f.candidate+'.link');
  if(kind==='budget-bytes')writeFileSync(f.budget,'changed same-channel budget');
  if(kind==='metadata-hash')snapshot={...snapshot,files:snapshot.files.map((x,i)=>i?x:{...x,sha256:'0'.repeat(64)})};
  if(kind==='metadata-path')snapshot={...snapshot,files:snapshot.files.map((x,i)=>i?x:{...x,path:f.dir+'/./candidate.mjs'})};
  if(kind==='ancestor-link'){renameSync(f.dir,f.dir+'.old');symlinkSync(f.dir+'.old',f.dir);}
  assert.throws(()=>assertInitialNativeExtensionsCurrent(snapshot));
  if(!kind.startsWith('metadata'))assert.throws(f.held.assertCurrent);
 }finally{f.held.close();}
});
for(const kind of ['duplicate-budget','no-budget','duplicate-path','wrong-role']) test('seal membership negative: '+kind,()=>{
 const f=fixture();try{
  const files=kind==='duplicate-budget'?[{path:f.candidate,role:'budget'},{path:f.budget,role:'budget'}]:kind==='no-budget'?[{path:f.candidate,role:'candidate'}]:
   kind==='duplicate-path'?[{path:f.budget,role:'candidate'},{path:f.budget,role:'budget'}]:[{path:f.candidate,role:'arbitrary'},{path:f.budget,role:'budget'}];
  assert.throws(()=>holdInitialNativeExtensions(files,false));
 }finally{f.held.close();}
});
test('producer budget expected bytes cannot be replaced before initial sealing',()=>{
 const f=fixture();try {
  assert.throws(()=>holdInitialNativeExtensions([{path:f.candidate,role:'candidate'},{path:f.budget,role:'budget',expectedBytes:'not the original producer budget'}],false));
 }finally{f.held.close();}
});
test('original no-candidate planner shape excludes its one budget and nothing else',()=>{
 const f=fixture(),held=holdInitialNativeExtensions([{path:f.budget,role:'budget'}],false);try{
  const args=argv([f.budget]),projected=projectInitialNativeExtensions(snapshotMemoryHeadlessArguments(args),held.snapshot);
  assert.deepEqual(projected.extensions,[]);assert.deepEqual(projected.args,argv([]));
 }finally{held.close();f.held.close();}
});
test('Node-only supplier refuses Fast without transport/SDK/auth evaluation',async()=>{
 await assert.rejects(runInitialSdkNativeSupplier({signal:new AbortController().signal,extensions:{fast:true,files:[]}}),/Fast is unsupported before SDK\/auth effects/);
 assert.deepEqual(guardCounts(),{modelNetwork:0,commands:0,userSettingsOrCredentialReads:0});
});
test('Fast explicitly refused before SDK/auth effects; no guessed wrapper filtering',()=>{
 const f=fixture();try{
  assert.throws(()=>projectInitialNativeExtensions(snapshotMemoryHeadlessArguments(argv([f.candidate,f.budget])),{...f.held.snapshot,fast:true}),/Fast is unsupported before SDK\/auth effects/);
 }finally{f.held.close();}
});
initialSdkTest('same SDK discoverAndLoadExtensions + unchanged memory factory load sealed NONSECRET tool exactly once; original budget never evaluates',async()=>{
 const dir=mkdtempSync(join(root,'sdk-')),candidate=join(dir,'not-budget-name.mjs'),budget=join(dir,'not-guessed-name.mjs');
 for(const name of ['workspace','agent','discovery'])mkdirSync(join(dir,name),{mode:0o700});
 const tool='nonsecret_sealed_probe';
 writeFileSync(candidate,`export default pi => { globalThis.__sealedLoads=(globalThis.__sealedLoads??0)+1; pi.registerTool({name:${JSON.stringify(tool)},label:'NONSECRET',description:'Technical no-request probe',parameters:{type:'object',properties:{}},async execute(){return {content:[{type:'text',text:'NONSECRET'}],details:{}};}}); };\n`,{mode:0o600});
 writeFileSync(budget,'throw Error("ORIGINAL BUDGET EVALUATED: FORBIDDEN");\n',{mode:0o600});
 const held=holdInitialNativeExtensions([{path:candidate,role:'candidate'},{path:budget,role:'budget'}],false);
 let runtime;
 try{
  const legacyArgs=argv([candidate,budget],[tool]),before=[...legacyArgs];
  const projected=projectInitialNativeExtensions(snapshotMemoryHeadlessArguments(legacyArgs),held.snapshot);
  const SDK=requireInitialSdkFixture('summaryBoundarySdk');
  const sdk=await import(pathToFileURL(join(SDK,'dist/index.js')).href),ai=await import(pathToFileURL(join(SDK,'node_modules/@earendil-works/pi-ai/dist/index.js')).href);
  const loaded=await sdk.discoverAndLoadExtensions(projected.extensions,join(dir,'discovery'),join(dir,'agent'),sdk.createEventBus());
  assert.deepEqual(loaded.errors,[]);assert.deepEqual(loaded.extensions.map(x=>x.path),[candidate]);assert.equal(globalThis.__sealedLoads,1);
  held.assertCurrent();assertInitialNativeExtensionsCurrent(held.snapshot);
  const prepared=await createMemoryHeadlessRuntime({sdk,ai,args:projected.args,loaded,cwd:join(dir,'workspace'),agentDir:join(dir,'agent')});runtime=prepared.runtime;
  assertMemorySdkParsedArguments(prepared.invocation,sdk.parseArgs(projected.args));
  // The SAME actual loader result/runtime goes through the original factory/print lifecycle.
  prepared.assertCurrentProfile();assert.equal(await sdk.runPrintMode(runtime,{mode:'json',messages:[]}),0);
  prepared.assertCurrentProfile();assert.equal(globalThis.__sealedLoads,1);assert.deepEqual(legacyArgs,before);
  assert.deepEqual(guardCounts(),{modelNetwork:0,commands:0,userSettingsOrCredentialReads:0});
  console.log(JSON.stringify({scope:'SDK_DIRECT_FIXTURE_NOT_GOAL_H1',node:process.version,loaded:[candidate],budgetEvaluations:0,prompts:0,...guardCounts()}));
 }finally{await runtime?.dispose();held.close();delete globalThis.__sealedLoads;}
});
test('source invariants: original producer, private brands, closed gates and pinned helper closure',()=>{
 const read=name=>readFileSync(new URL('../../src/'+name,import.meta.url),'utf8');
 const producer=read('goal-workflow-runtime.ts'),supplier=read('goal-initial-sdk-native-supplier.ts'),bootstrap=read('goal-initial-sdk-bootstrap.ts');
 for(const s of ['candidateChannels.get(key) !== initialCandidateChannel','initialCandidateChannel[candidateChannelBindingBrand] !== initialCandidate','initialCandidate.input !== input','initialPreparation.attemptKey !== attemptKey','await initialCandidateChannel?.assertExtensionCurrent()'])assert.ok(producer.includes(s),s);
 assert.match(supplier,/const ORIGINAL_INITIAL_NATIVE_IMPORT_ADMITTED: boolean = false/);
 assert.match(read('workflow-goal-workspace-tools.ts'),/const initialSdkEntryAdmitted: boolean = false/);
 assert.ok(supplier.indexOf('await session.exchange')<supplier.indexOf('const sdk = await import'));
 assert.ok(bootstrap.includes('readInitialSdkFile(${JSON.stringify(extensionsSource)})'));
 assert.ok(!supplier.includes('registerProvider('));assert.ok(supplier.includes('sdk.discoverAndLoadExtensions(invocation.extensions'));
});
