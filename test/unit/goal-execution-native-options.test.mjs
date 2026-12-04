// Inert declaration DATA only: not real SDK/source qualification or Goal consent.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { goalHash, goalJson } from "../../.tmp/unit/goal-json.js";
import { parseGoalCampaignPlan } from "../../.tmp/unit/goal-execution-plan.js";
import { parseGoalCampaignNativePlan } from "../../.tmp/unit/goal-execution-native-options.js";
function fixture() {
 const profiles=[{id:"p",provider:"provider",model:"model-p",effort:"high"},{id:"q",provider:"other",model:"model-q",effort:"low"}];
 const campaign={schema:"goal-campaign-plan-v1",inputPaths:["PLAN.json","runner.py","test_campaign.py","scoring.py"],profiles,
  cells:profiles.map((p,index)=>({id:`cell-${p.id}`,task:`task-${p.id}`,taskKind:index?"research":"code",structure:"S0",repeats:1,
   agents:[{id:"solver",role:"solver",profileId:p.id,after:[],requests:1,tokens:10000,tools:0,seconds:10}],
   requestsPerTrial:1,tokensPerTrial:10000,toolsPerTrial:0,secondsPerTrial:10})),
  protocol:{seed:"fixed-DATA",trialOrder:["cell-p-r1","cell-q-r1"],trialsPerJob:1,concurrency:1,scorerPath:"scoring.py",
   primaryScore:"declared primary",secondaryScore:"declared secondary",formatFailure:"explicit failure",infrastructureFailure:"explicit failure",
   dataDisclosure:"inert DATA",tokenAccounting:"input-output-cache",unknown:"stop-without-retry",replay:"forbidden"}};
 return{schema:"goal-campaign-native-plan-v1",campaign,sdkOptions:[
  {profileId:"p",maxTokens:1024,temperature:{kind:"value",value:0.35}},
  {profileId:"q",maxTokens:2048,temperature:{kind:"omitted"}}]};
}
test("explicit SDK declaration projects every profile exactly without defaults or authority",()=>{
 const input=fixture(), value=parseGoalCampaignNativePlan(input);
 assert.deepEqual(value.modelInputs,[{id:"p",provider:"provider",model:"model-p",effort:"high",maxTokens:1024,temperature:0.35},
  {id:"q",provider:"other",model:"model-q",effort:"low",maxTokens:2048}]);
 assert.equal(Object.hasOwn(value.modelInputs[1],"temperature"),false);
 assert.deepEqual(value.declaration.campaign,parseGoalCampaignPlan(input.campaign));assert.match(value.nativePlanHash,/^[a-f0-9]{64}$/);
 assert.equal(Object.hasOwn(value,"grant"),false);assert.equal(Object.hasOwn(value,"approved"),false);
});
test("native nested campaign refuses JSON text while legacy text parsing remains unchanged",()=>{
 const input=fixture(), campaign=input.campaign, text=JSON.stringify(campaign);
 assert.deepEqual(parseGoalCampaignPlan(text),parseGoalCampaignPlan(campaign));
 input.campaign=text;assert.throws(()=>parseGoalCampaignNativePlan(input),/own DATA/);
});
test("maxTokens is mandatory exact positive DATA, not agent budget or a model default",()=>{
 for(const value of [undefined,null,"1024",0,-1,-0,0.5,1,15,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,10_000_001]){
  const input=fixture();input.sdkOptions[0].maxTokens=value;assert.throws(()=>parseGoalCampaignNativePlan(input));
 }
 const missing=fixture();delete missing.sdkOptions[0].maxTokens;assert.throws(()=>parseGoalCampaignNativePlan(missing));
});
test("declared maxTokens is not checked against a model ceiling it cannot see",()=>{
 // The SDK's fixed lower bound and the model-metadata schema's universal upper
 // bound are model-independent and refused above; the selected model's own
 // ceiling is NOT known from this DATA, so it is neither clamped nor invented.
 for(const value of [16,4096,1_000_000,10_000_000]){
  const input=fixture();input.sdkOptions[0].maxTokens=value;
  assert.equal(parseGoalCampaignNativePlan(input).modelInputs[0].maxTokens,value);
 }
});
test("temperature explicitly declares omission or the exact finite SDK number",()=>{
 for(const temperature of [undefined,null,0.35,{kind:"default"},{kind:"value"},{kind:"value",value:"0.35"},
  {kind:"value",value:-0},{kind:"value",value:-0.1},{kind:"value",value:2.1},{kind:"value",value:NaN},
  {kind:"value",value:Infinity},{kind:"omitted",value:0.35}]){
  const input=fixture();input.sdkOptions[0].temperature=temperature;assert.throws(()=>parseGoalCampaignNativePlan(input));
 }
 for(const number of [0,0.35,2]){const input=fixture();input.sdkOptions[0].temperature={kind:"value",value:number};assert.equal(parseGoalCampaignNativePlan(input).modelInputs[0].temperature,number);}
});
test("SDK options require exact original profile order and bijection with no filtering",()=>{
 for(const change of [x=>x.sdkOptions.pop(),x=>x.sdkOptions.push({...x.sdkOptions[0]}),x=>x.sdkOptions.reverse(),
  x=>{x.sdkOptions[1].profileId="p";},x=>{x.sdkOptions[0].profileId="foreign";}]){
  const input=fixture();change(input);assert.throws(()=>parseGoalCampaignNativePlan(input));
 }
});
test("unknown/native authority fields are refused, not silently removed",()=>{
 for(const change of [x=>{x.approved=true;},x=>{x.sdkOptions[0].apiKey="INERT";},x=>{x.sdkOptions[0].baseUrl="https://example.invalid";},
  x=>{x.sdkOptions[0].temperature.extra=true;},x=>{x.campaign.profiles[0].maxTokens=1024;}]){
  const input=fixture();change(input);assert.throws(()=>parseGoalCampaignNativePlan(input));
 }
 assert.throws(()=>parseGoalCampaignNativePlan(fixture().campaign));
});
test("getters, hidden fields, symbols and sparse arrays have no declaration effects",()=>{
 let effects=0;
 for(const change of [x=>Object.defineProperty(x,"campaign",{enumerable:true,get(){effects++;throw Error("not DATA");}}),
  x=>Object.defineProperty(x.sdkOptions[0],"maxTokens",{enumerable:true,get(){effects++;throw Error("not DATA");}}),
  x=>Object.defineProperty(x.sdkOptions[0].temperature,"kind",{enumerable:true,get(){effects++;throw Error("not DATA");}}),
  x=>Object.defineProperty(x.sdkOptions[0].temperature,"value",{enumerable:true,get(){effects++;throw Error("not DATA");}}),
  x=>Object.defineProperty(x.sdkOptions,"0",{enumerable:true,get(){effects++;throw Error("not DATA");}}),
  x=>Object.defineProperty(x.sdkOptions[0],"maxTokens",{value:1024,enumerable:false}),
  x=>{x.sdkOptions[0][Symbol("hidden")]=true;},x=>{delete x.sdkOptions[0];}]){
  const input=fixture();change(input);assert.throws(()=>parseGoalCampaignNativePlan(input));
 }
 assert.equal(effects,0);
});
test("proxy and coercion declarations are rejected before traps or callbacks",()=>{
 let effects=0;const proxy=()=>new Proxy({}, {get(){effects++;throw Error("trap");},ownKeys(){effects++;throw Error("trap");},getPrototypeOf(){effects++;throw Error("trap");},getOwnPropertyDescriptor(){effects++;throw Error("trap");}});
 assert.throws(()=>parseGoalCampaignNativePlan(proxy()));
 for(const change of [x=>{x.sdkOptions=proxy();},x=>{x.sdkOptions[0]=proxy();},x=>{x.sdkOptions[0].temperature=proxy();},
  x=>{x.sdkOptions[0].maxTokens={valueOf(){effects++;return 1024;}};},x=>{x.sdkOptions[0].toJSON=()=>{effects++;return{};};}]){
  const input=fixture();change(input);assert.throws(()=>parseGoalCampaignNativePlan(input));
 }
 assert.equal(effects,0);
});
test("owned declaration/model inputs cannot alias caller option or campaign mutations",()=>{
 const input=fixture(),value=parseGoalCampaignNativePlan(input),hash=value.nativePlanHash;
 input.sdkOptions[0].maxTokens=9;input.sdkOptions[0].temperature.value=1;input.campaign.profiles[0].model="changed";
 assert.equal(value.modelInputs[0].maxTokens,1024);assert.equal(value.modelInputs[0].temperature,0.35);assert.equal(value.modelInputs[0].model,"model-p");assert.equal(value.nativePlanHash,hash);
 for(const x of [value,value.modelInputs,value.modelInputs[0],value.declaration,value.declaration.sdkOptions,value.declaration.sdkOptions[0],value.declaration.sdkOptions[0].temperature])assert.ok(Object.isFrozen(x));
});
test("option values and omission change the full DATA commitment without changing old plan hash",()=>{
 const a=fixture(),base=parseGoalCampaignNativePlan(a),old=goalHash(base.declaration.campaign);
 for(const change of [x=>{x.sdkOptions[0].maxTokens++;},x=>{x.sdkOptions[0].temperature.value=0.4;},x=>{x.sdkOptions[0].temperature={kind:"omitted"};}]){
  const input=fixture();change(input);const value=parseGoalCampaignNativePlan(input);assert.notEqual(value.nativePlanHash,base.nativePlanHash);assert.equal(goalHash(value.declaration.campaign),old);
 }
});
test("fractional SDK DATA does not enlarge the original integer authority domain",()=>{
 const input=fixture(),value=parseGoalCampaignNativePlan(input);assert.equal(value.modelInputs[0].temperature,0.35);
 assert.throws(()=>goalJson(value.declaration));
 input.campaign.cells[0].tokensPerTrial=10000.5;assert.throws(()=>parseGoalCampaignNativePlan(input));
});
test("new declaration is inert and does not install SDK/Goal/auth/approval behavior",async()=>{
 const source=await readFile(new URL("../../src/goal-execution-native-options.ts",import.meta.url),"utf8");
 const compiled=await readFile(new URL("../../.tmp/unit/goal-execution-native-options.js",import.meta.url),"utf8");
 assert.match(source,/import type .*GoalSdkHostModelInput/);assert.doesNotMatch(compiled,/from ["']\.\/goal-execution-sdk-host/);
 assert.doesNotMatch(compiled,/captureWorkflowGoalSdkModel\(|resolveWorkflowGoalSdkCredential\(|createGoalRequestBudget\(|decideApproval\(|readFile\(|fetch\(/);
});
