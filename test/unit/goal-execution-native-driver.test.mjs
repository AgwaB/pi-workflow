// NEGATIVE original-authority and source-wiring checks only. No genuine
// lifetime/grant/UI/paid decision/SDK credential/model request is manufactured.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { openWorkflowGoalNativeDriver } from "../../.tmp/unit/goal-execution-native-driver.js";
const options = effects => ({lifetime:{},grant:{},capture:{},operationId:"native-one",profile:{},maximumRecordBytes:1024,maximumTotalBytes:4096,
  assertMayStartRequest(){effects.count++;},publishCoverage(){effects.count++;return Promise.resolve();}});
test("native driver rejects nonoriginal lifetime before profile, callbacks or resource allocation",async()=>{
  const effects={count:0};
  await assert.rejects(openWorkflowGoalNativeDriver(options(effects)),/original|lifetime|host/i);
  assert.equal(effects.count,0);
});
test("native driver options accessors cannot execute before original custody",async()=>{
  for(const key of ["lifetime","grant","capture","profile","assertMayStartRequest"]){
    const effects={count:0}, value=options(effects);
    Object.defineProperty(value,key,{enumerable:true,get(){effects.count++;throw new Error();}});
    await assert.rejects(openWorkflowGoalNativeDriver(value),/exact own options/);assert.equal(effects.count,0);
  }
});
test("native driver rejects proxy options without reflection traps",async()=>{
  const effects={count:0};
  const value=new Proxy(options(effects),{getPrototypeOf(){effects.count++;throw new Error();},ownKeys(){effects.count++;throw new Error();}});
  await assert.rejects(openWorkflowGoalNativeDriver(value),/exact own options/);assert.equal(effects.count,0);
});
test("actor-selected paths, budgets, credential ports and SDK handles are not constructor options",async()=>{
  for(const key of ["socketPath","catalogRoot","evidenceRoot","budget","credential","models"]){
    const effects={count:0};
    await assert.rejects(openWorkflowGoalNativeDriver({...options(effects),[key]:"not-authority"}),/exact own options/);
    assert.equal(effects.count,0);
  }
});
test("inactive driver source uses original namespace, host capture, bound credentials and child-before-parent retirement",async()=>{
  const source=await readFile(new URL("../../src/goal-execution-native-driver.ts",import.meta.url),"utf8");
  assert.match(source,/workflowGoalNativeRunPaths\(lifetime, operationId\)/);
  assert.match(source,/captureWorkflowGoalSdkModel\(lifetime,/);
  assert.match(source,/resolveWorkflowGoalSdkCredential\(\{ lifetime, model, profile,/);
  assert.match(source,/bindWorkflowGoalHostLifetimeFence\(lifetime, close\)/);
  assert.match(source,/pageGoalNativeEvidenceData\(await port.read\(receipt\), offset\)/);
  assert.match(source,/No cached text or new authority/);
  assert.ok(source.indexOf("await port.close()")<source.indexOf("await root.close()"));
  assert.doesNotMatch(source,/createGoalRequestBudget|\bas\s+(?:PreparedWorkflowGoalHostLifetime|GoalExecutionDriverGrant|GoalSdkHostModel)\b/);
});
