// Actual held-fd helper + exact late-setup closure, NOT original Goal/H1.
import test from "node:test";import assert from "node:assert/strict";import fs from "node:fs";
import {syncBuiltinESMExports} from "node:module";import {join} from "node:path";import {tmpdir} from "node:os";import {pathToFileURL,fileURLToPath} from "node:url";
const stage=fileURLToPath(new URL("../..",import.meta.url));
const {holdInitialNativeExtensions}=await import(pathToFileURL(join(stage,".tmp/unit/goal-initial-native-extensions.js")).href);
function fixture(){const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),"gec-")));return["candidate","budget"].map(role=>{const path=join(root,role+".mjs");fs.writeFileSync(path,"NONSECRET_"+role,{mode:0o600});return{path,role};});}
function injectedClose(invoke){const open=fs.openSync,close=fs.closeSync,owned=[],attempts=[];fs.openSync=(...args)=>{const fd=Reflect.apply(open,fs,args);owned.push(fd);return fd;};fs.closeSync=fd=>{attempts.push(fd);throw Error("INJECTED_CLOSE_EIO");};syncBuiltinESMExports();try{return invoke(attempts);}finally{fs.openSync=open;fs.closeSync=close;syncBuiltinESMExports();for(const fd of owned)close(fd);}}
const flattened=error=>error instanceof AggregateError?error.errors.flatMap(flattened):[error];
test("E1 close tries every owned fd despite earlier errors",()=>{
 const entries=fixture();injectedClose(attempts=>{const held=holdInitialNativeExtensions(entries,false);assert.throws(held.close);assert.equal(attempts.length,2);assert.throws(held.assertCurrent);});
});
test("E1 setup preserves original error and all owned close errors",()=>{
 const entries=fixture();entries[1].expectedBytes="NOT_ORIGINAL_BYTES";
 injectedClose(attempts=>{let error;try{holdInitialNativeExtensions(entries,false);}catch(e){error=e;}assert.equal(attempts.length,2);const causes=flattened(error);assert.equal(causes.filter(e=>e.message==="INJECTED_CLOSE_EIO").length,2);assert.equal(causes.filter(e=>e.message==="Goal initial native sealed extensions unavailable or changed").length,1);});
});
test("E1 exact original late-setup closure still drains on held close failure",async()=>{
 const source=fs.readFileSync(join(stage,"src/workflow-goal-workspace-tools.ts"),"utf8"),point=source.indexOf("await input.initialExtensions?.("),start=source.lastIndexOf("  try {",point),end=source.indexOf("  if (input.stopped.aborted) await drain();",point);assert.ok(point>0&&start>0&&end>point);
 const exact=source.slice(start,end),AsyncFunction=Object.getPrototypeOf(async function(){}).constructor,run=new AsyncFunction("input","extensionPath","bytes","live","prepareInitialSdkBootstrap","heldInitialExtensions","initialSdkPort","drain","channel","closed","registerInitialExtensions",exact);
 const setup=Error("INJECTED_SETUP"),close=Error("INJECTED_CLOSE_EIO"),held={close(){throw close;}},input={initialAuth:true,initialExtensions:async()=>held};let drains=0,setups=0,registered=0,error;
 try{await run(input,"NONSECRET_PATH","NONSECRET_CODE",()=>{},async()=>{setups++;throw setup;},undefined,undefined,async()=>{drains++;throw close;},Object.freeze({fixture:true}),false,resource=>{registered++;assert.equal(resource,held);});}catch(e){error=e;}
 assert.equal(registered,1);assert.equal(setups,1);assert.equal(drains,1);assert.ok(flattened(error).includes(setup));assert.ok(flattened(error).includes(close));
});
