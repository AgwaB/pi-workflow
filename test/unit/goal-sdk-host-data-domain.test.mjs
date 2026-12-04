// DATA schema/clone mechanics only. Virtual catalog entries are explicitly NOT
// SDK source proof; no SDK import, original lifetime, grant, auth or request.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectGoalSdkHostMetadata, snapshotGoalSdkHostWire } from "../../.tmp/unit/goal-execution-sdk-host.js";
import { goalNativeSdkProfileHash, snapshotGoalNativeSdkProfile } from "../../.tmp/unit/goal-execution-sdk-transport.js";
import { captureGoalSdkSourceCatalog } from "../../.tmp/unit/goal-execution-sdk-source.js";
import { GOAL_SDK_DEFAULT_LIMITS, validateGoalSdkRequest } from "../../.tmp/unit/goal-execution-sdk-realm.js";
import { goalWorkflowJson } from "../../.tmp/unit/goal-json.js";
const rehash = ({ digest: _old, ...body }) => ({ ...body, digest: createHash("sha256").update(JSON.stringify(body)).digest("hex") });
const model = () => ({ id:"metadata-only", name:"DATA ONLY", api:"openai-responses", provider:"openai", baseUrl:"https://api.openai.com/v1",
  reasoning:false, input:["text"], cost:{input:0.125,output:1,cacheRead:0,cacheWrite:0}, contextWindow:32768,maxTokens:4096 });
const sourceView = () => ({schema:"sdk-request-auth-provenance/v1",source:"stock-builtin",overlays:"none",providerId:"openai",modelId:"metadata-only",epoch:0});
const selection = () => ({id:"one",provider:"openai",model:"metadata-only",effort:"off",maxTokens:256});
function profileFixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"sdk-domain-data-"))), sdkRoot=join(root,"sdk");
  t.after(()=>rmSync(root,{recursive:true,force:true})); mkdirSync(sdkRoot);
  writeFileSync(join(sdkRoot,"package.json"),'{"name":"data-not-sdk","version":"1.0.0","type":"module"}');
  writeFileSync(join(sdkRoot,"index.mjs"),"// inert metadata only\n");
  const base=captureGoalSdkSourceCatalog({packageRoots:[sdkRoot]}), file=base.files.find(row=>row.path.endsWith("index.mjs"));
  // Pure virtual metadata: cannot pass an actual worker's filesystem recapture.
  const files=[...base.files,...Array.from({length:3000},(_,i)=>({path:join(sdkRoot,`virtual-${String(i).padStart(4,"0")}.js`),
    kind:"javascript",bytes:0,sha256:"0".repeat(64)}))].sort((a,b)=>a.path.localeCompare(b.path));
  const catalog=rehash({...base,files});
  const entryParentURL=pathToFileURL(join(root,"bootstrap.mjs")).href, url=pathToFileURL(file.path).href;
  const proof=rehash({schema:"goal-sdk-source-proof-v1",catalogDigest:catalog.digest,node:catalog.node,entryParentURL,
    resolutions:[{specifier:url,parentURL:entryParentURL,conditions:["import"],attributes:{},url}],
    loads:[{url,format:"module",sha256:file.sha256,bytes:file.bytes}]});
  return {baseProfileHash:"1".repeat(64),scheduleHash:"2".repeat(64),bootstrapDigest:"3".repeat(64),sdkRoot,maximumRequests:1,
    limits:{...GOAL_SDK_DEFAULT_LIMITS},bindings:[{id:"one",model:model(),
      options:{maxTokens:256,maxRetries:0,transport:"sse",disableContinuation:true,cacheRetention:"none"},authSourceHash:"4".repeat(64),
      source:{catalog,entryParentURL,mode:"enforce",proof}}]};
}
test("native profile snapshot accepts large bounded SDK DATA without enlarging authority JSON",t=>{
  const input=profileFixture(t), hash=goalNativeSdkProfileHash(input);
  assert.throws(()=>goalWorkflowJson(input),/complexity|byte limit/);
  const copied=snapshotGoalNativeSdkProfile(input);
  assert.equal(copied.profileHash,hash); assert.equal(copied.bindings[0].source.catalog.files.length,3002);
  assert.equal(copied.bindings[0].model.cost.input,0.125);
  assert.ok(Object.isFrozen(copied)); assert.ok(Object.isFrozen(copied.bindings)); assert.ok(Object.isFrozen(copied.limits));
  assert.notEqual(copied.bindings[0].model,input.bindings[0].model);
  assert.notEqual(copied.bindings[0].source.catalog,input.bindings[0].source.catalog);
  input.bindings[0].model.name="later"; input.limits.wallMs--;
  assert.equal(copied.bindings[0].model.name,"DATA ONLY"); assert.equal(copied.limits.wallMs,GOAL_SDK_DEFAULT_LIMITS.wallMs);
});
test("metadata scans a large cached catalog but strictly clones only the selected model",()=>{
  const list=Array.from({length:1643},(_,i)=>({...model(),id:`unselected-${i}`})); list.push(model());
  assert.throws(()=>goalWorkflowJson(list),/complexity|byte limit/);
  const result=inspectGoalSdkHostMetadata(list,selection(),sourceView());
  assert.equal(result.available,true); assert.equal(result.model.id,"metadata-only");
});
test("unselected nonidentity getters are neither read nor copied; selected semantics still refuse",()=>{
  let effects=0;
  const other={provider:"other",id:"other",get headers(){effects++;throw new Error();}};
  assert.equal(inspectGoalSdkHostMetadata([other,model()],selection(),sourceView()).available,true);
  const selected={...model(),get headers(){effects++;throw new Error();}};
  assert.equal(inspectGoalSdkHostMetadata([selected],selection(),sourceView()).available,false);
  assert.equal(effects,0);
});
test("catalog identity accessors, sparse/extended arrays and proxy slots cannot dispatch",()=>{
  let effects=0;
  const identity={id:"other",get provider(){effects++;throw new Error();}};
  assert.equal(inspectGoalSdkHostMetadata([identity,model()],selection(),sourceView()).available,false);
  const sparse=new Array(2); sparse[1]=model();
  const extended=[model()]; extended.extra=true;
  const proxy=new Proxy(model(),{getOwnPropertyDescriptor(){effects++;throw new Error();}});
  for(const list of [sparse,extended,[proxy]]) assert.equal(inspectGoalSdkHostMetadata(list,selection(),sourceView()).available,false);
  assert.equal(effects,0);
});
test("SDK wire clone preserves long canonical body and owns header DATA",()=>{
  const input={url:"https://api.openai.com/v1/responses",method:"POST",headers:[["content-type","application/json"]],
    bodyBase64:Buffer.from(JSON.stringify({input:"task DATA ".repeat(6000)})).toString("base64"),redirect:"error"};
  assert.throws(()=>goalWorkflowJson(input),/string limit/);
  const copied=snapshotGoalSdkHostWire(input,model(),GOAL_SDK_DEFAULT_LIMITS);
  assert.equal(copied.bodyBase64,input.bodyBase64); assert.notEqual(copied,input); assert.notEqual(copied.headers,input.headers);
  input.headers[0][1]="changed"; assert.equal(copied.headers[0][1],"application/json");
});
test("SDK wire clone rejects deep header getters/proxies before iteration",()=>{
  let effects=0;
  const wire=headers=>({url:"https://api.openai.com/v1/responses",method:"POST",headers,bodyBase64:"e30=",redirect:"error"});
  const pair=["content-type","application/json"];
  Object.defineProperty(pair,"1",{enumerable:true,get(){effects++;throw new Error();}});
  assert.throws(()=>snapshotGoalSdkHostWire(wire([pair]),model(),GOAL_SDK_DEFAULT_LIMITS));
  const proxy=new Proxy([],{get(){effects++;throw new Error();}});
  assert.throws(()=>snapshotGoalSdkHostWire(wire(proxy),model(),GOAL_SDK_DEFAULT_LIMITS));
  assert.equal(effects,0);
});
const request = (selected, messages=[]) => ({model:selected,context:{messages},
  options:{maxTokens:256,transport:"sse",maxRetries:0,disableContinuation:true,cacheRetention:"none"}});
const image = () => ({type:"image",data:"AA==",mimeType:"image/png"}); // inert DTO, never decoded/imported
const user = count => ({role:"user",content:Array.from({length:count},image),timestamp:0});
test("stock inputLimits are preserved in selected model DATA, not stripped or clamped",()=>{
  const inputLimits={maxRequestBytes:1000000,images:{maxPerMessage:4,maxPerRequest:7,resize:{maxWidth:2048,maxHeight:4096,maxBytes:500000,jpegQuality:77}}};
  const selected={...model(),input:["text","image"],inputLimits};
  const dto=validateGoalSdkRequest(request(selected));
  assert.deepEqual(dto.model.inputLimits,inputLimits); assert.notEqual(dto.model.inputLimits,inputLimits);
  const projected=inspectGoalSdkHostMetadata([selected],selection(),sourceView());
  assert.equal(projected.available,true); assert.deepEqual(projected.model.inputLimits,inputLimits);
});
test("inputLimits reject unknown/nonnative values and accessors without effects",()=>{
  for(const inputLimits of [{maxRequestBytes:0},{maxRequestBytes:1.5},{unknown:1},{images:{maxPerRequest:-1}},
      {images:{resize:{jpegQuality:101}}},{images:{resize:{maxWidth:0}}},{images:{resize:{unknown:1}}}])
    assert.throws(()=>validateGoalSdkRequest(request({...model(),inputLimits})));
  let effects=0;const inputLimits={get maxRequestBytes(){effects++;throw new Error();}};
  assert.throws(()=>validateGoalSdkRequest(request({...model(),inputLimits})));assert.equal(effects,0);
});
test("request-wide image counts enforce; native per-message/preprocessing semantics explicitly refuse",()=>{
  const selected={...model(),input:["text","image"],inputLimits:{images:{maxPerRequest:2}}};
  assert.doesNotThrow(()=>validateGoalSdkRequest(request(selected,[user(1),user(1)])));
  assert.throws(()=>validateGoalSdkRequest(request(selected,[user(1),user(1),user(1)])));
  selected.inputLimits.images.maxPerMessage=1;
  assert.doesNotThrow(()=>validateGoalSdkRequest(request(selected,[])));
  assert.throws(()=>validateGoalSdkRequest(request(selected,[user(1)])),/grouping.*not qualified/);
  selected.inputLimits.images.resize={maxWidth:1024};
  assert.doesNotThrow(()=>validateGoalSdkRequest(request(selected,[])));
  assert.throws(()=>validateGoalSdkRequest(request(selected,[user(1)])),/preprocessing.*not qualified/);
  assert.throws(()=>validateGoalSdkRequest(request(model(),[user(1)])));
});
test("potentially grouped tool results refuse even when each context message fits its own count",()=>{
  const selected={...model(),input:["text","image"],inputLimits:{images:{maxPerMessage:1,maxPerRequest:2}}};
  const messages=["a","b"].map(toolCallId=>({role:"toolResult",toolCallId,toolName:"fixture",isError:false,timestamp:0,content:[image()]}));
  assert.throws(()=>validateGoalSdkRequest(request(selected,messages)),/grouping.*not qualified/);
});
test("native serialized request-byte limit is additional to the declared Goal wire cap",()=>{
  const wire={url:"https://api.openai.com/v1/responses",method:"POST",headers:[],bodyBase64:"e30=",redirect:"error"};
  assert.doesNotThrow(()=>snapshotGoalSdkHostWire(wire,{...model(),inputLimits:{maxRequestBytes:2}},GOAL_SDK_DEFAULT_LIMITS));
  assert.throws(()=>snapshotGoalSdkHostWire(wire,{...model(),inputLimits:{maxRequestBytes:1}},GOAL_SDK_DEFAULT_LIMITS));
});
