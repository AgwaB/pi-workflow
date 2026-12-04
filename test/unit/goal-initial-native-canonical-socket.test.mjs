// Original selector + real code files/holder. Not original Goal/H1 authority.
import test from "node:test";import assert from "node:assert/strict";
import fs from "node:fs";import {join} from "node:path";import {pathToFileURL,fileURLToPath} from "node:url";
const stage=fileURLToPath(new URL("../..",import.meta.url));
const {goalSocketTemporaryParent}=await import(pathToFileURL(join(stage,".tmp/unit/goal-workflow-runtime.js")).href);
const {holdInitialNativeExtensions}=await import(pathToFileURL(join(stage,".tmp/unit/goal-initial-native-extensions.js")).href);
for(const length of [60,61])test("canonical candidate/request socket + extension paths at TMPDIR bytes "+length,()=>{
 const base=fs.realpathSync("/tmp"),root=fs.realpathSync(fs.mkdtempSync(join(base,"cs-"))),preferred=join(root,"d".repeat(length-Buffer.byteLength(root)-1));fs.mkdirSync(preferred,{mode:0o700});assert.equal(Buffer.byteLength(preferred),length);
 const before=process.env.TMPDIR;let candidateDirectory,requestDirectory,held;
 try{process.env.TMPDIR=preferred;
  const candidateParent=goalSocketTemporaryParent("pi-goal-candidate-rpc-",join("rpc","tools.sock")),requestParent=goalSocketTemporaryParent("pi-goal-requests-",join("rpc","requests.sock"));
  candidateDirectory=fs.mkdtempSync(join(candidateParent,"pi-goal-candidate-rpc-"));requestDirectory=fs.mkdtempSync(join(requestParent,"pi-goal-requests-"));
  for(const d of[candidateDirectory,requestDirectory])fs.mkdirSync(join(d,"rpc"),{mode:0o700});
  const candidate=join(candidateDirectory,"rpc","candidate.mjs"),budget=join(requestDirectory,"rpc","budget.mjs");fs.writeFileSync(candidate,"export default pi=>{};",{mode:0o600});fs.writeFileSync(budget,"NONSECRET_BUDGET",{mode:0o600});
  assert.ok(Buffer.byteLength(join(candidateDirectory,"rpc","tools.sock"))<=103);assert.ok(Buffer.byteLength(join(requestDirectory,"rpc","requests.sock"))<=103);
  assert.doesNotThrow(()=>{held=holdInitialNativeExtensions([{path:candidate,role:"candidate"},{path:budget,role:"budget",expectedBytes:"NONSECRET_BUDGET"}],false);});
  assert.equal(candidateParent,fs.realpathSync(candidateParent));assert.equal(requestParent,fs.realpathSync(requestParent));held.assertCurrent();
  console.log(JSON.stringify({scope:"SOCKET_SELECTOR_REAL_HELD_CODE_NOT_GOAL",length,candidateParent,requestParent,modelRequests:0,authCalls:0}));
 }finally{if(before===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=before;held?.close();for(const d of[candidateDirectory,requestDirectory,root])if(d)fs.rmSync(d,{recursive:true,force:true});}
});
