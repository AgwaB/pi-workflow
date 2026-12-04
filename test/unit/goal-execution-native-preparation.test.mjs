// Text tests are inert DATA only; no original lifetime, SDK or Goal is faked.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseGoalCampaignNativePlanText, prepareWorkflowGoalNativeModels } from "../../.tmp/unit/goal-execution-native-preparation.js";
function fixture(){return{schema:"goal-campaign-native-plan-v1",campaign:{schema:"goal-campaign-plan-v1",
 inputPaths:["PLAN.json","runner.py","test_campaign.py","scoring.py"],profiles:[{id:"p",provider:"provider",model:"model-p",effort:"high"}],
 cells:[{id:"cell",task:"code",taskKind:"code",structure:"S0",repeats:1,agents:[{id:"solver",role:"solver",profileId:"p",after:[],requests:1,tokens:10000,tools:0,seconds:10}],requestsPerTrial:1,tokensPerTrial:10000,toolsPerTrial:0,secondsPerTrial:10}],
 protocol:{seed:"inert-DATA",trialOrder:["cell-r1"],trialsPerJob:1,concurrency:1,scorerPath:"scoring.py",primaryScore:"primary",secondaryScore:"secondary",formatFailure:"explicit failure",infrastructureFailure:"explicit failure",dataDisclosure:"inert DATA",tokenAccounting:"input-output-cache",unknown:"stop-without-retry",replay:"forbidden"}},
 sdkOptions:[{profileId:"p",maxTokens:1024,temperature:{kind:"value",value:0.35}}]};}
test("bounded native PLAN text preserves fractional SDK options and permits formatting only",()=>{
 const plain=parseGoalCampaignNativePlanText(JSON.stringify(fixture())),pretty=parseGoalCampaignNativePlanText(JSON.stringify(fixture(),null,2)+"\n");
 assert.equal(plain.nativePlanHash,pretty.nativePlanHash);assert.equal(plain.modelInputs[0].temperature,0.35);assert.equal(plain.modelInputs[0].maxTokens,1024);
 assert.ok(Object.isFrozen(plain.declaration));
});
test("duplicate native JSON keys are refused before values can collapse",()=>{
 const raw=JSON.stringify(fixture());assert.throws(()=>parseGoalCampaignNativePlanText(raw.replace('"maxTokens":1024','"maxTokens":1024,"maxTokens":2048')),/duplicate/);
 assert.throws(()=>parseGoalCampaignNativePlanText(raw.replace('"schema":"goal-campaign-native-plan-v1"','"schema":"goal-campaign-native-plan-v1","schema":"goal-campaign-native-plan-v1"')),/duplicate/);
});
test("native text decoding does not widen campaign integer counters or default missing options",()=>{
 const bad=fixture();bad.campaign.cells[0].tokensPerTrial=10000.5;assert.throws(()=>parseGoalCampaignNativePlanText(JSON.stringify(bad)));
 const old=fixture().campaign;assert.throws(()=>parseGoalCampaignNativePlanText(JSON.stringify(old)));
 const missing=fixture();delete missing.sdkOptions[0].maxTokens;assert.throws(()=>parseGoalCampaignNativePlanText(JSON.stringify(missing)));
 const nested=fixture();nested.campaign=JSON.stringify(nested.campaign);assert.throws(()=>parseGoalCampaignNativePlanText(JSON.stringify(nested)));
 assert.throws(()=>parseGoalCampaignNativePlanText('{"invalid":}'));
});
test("nonprimitive text cannot coerce and forged lifetimes fail before SDK/filesystem work",async()=>{
 let effects=0;const input={toString(){effects++;return JSON.stringify(fixture());}};
 assert.throws(()=>parseGoalCampaignNativePlanText(input));
 const proxy=new Proxy({}, {get(){effects++;throw Error("no getter");},ownKeys(){effects++;throw Error("no trap");},getPrototypeOf(){effects++;throw Error("no prototype");}});
 for(const handle of [{},null,proxy])await assert.rejects(prepareWorkflowGoalNativeModels(handle),/original host lifetime/);
 assert.equal(effects,0);
});
test("source: only original PLAN, cached SDK captures and same original budget are selected",async()=>{
 const source=await readFile(new URL("../../src/goal-execution-native-preparation.ts",import.meta.url),"utf8");
 assert.match(source,/readWorkflowGoalExecutionPlan\(lifetime\)/);assert.match(source,/captureWorkflowGoalSdkModel\(lifetime, input\)/);
 assert.match(source,/workflowGoalHostExecutionBudgetSnapshot\(lifetime\)/);assert.match(source,/fatal: true/);
 assert.match(source,/Object\.hasOwn\(metadata.options, "temperature"\) !== Object.hasOwn\(input, "temperature"\)/);
 assert.match(source,/metadata.options.maxTokens !== input.maxTokens/);
 assert.doesNotMatch(source,/resolveWorkflowGoalSdkCredential\(|createGoalRequestBudget\(|createGoalSdkRealm\(|createGoalSdkHttpsRequest\(|decideApproval\(/);
});
