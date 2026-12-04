// Real public compiler DATA + finite guard. NOT a Goal/H1 authority positive.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import ts from 'typescript';
import {compileWorkflow} from '../../.tmp/unit/compiler.js';
import {parseAgentMarkdown} from '../../.tmp/unit/agents.js';
import {assertLaunchDataKeys,captureLaunchData} from '../../.tmp/unit/prepared-launch-custody.js';
const source=readFileSync(new URL('../../src/goal-workflow-runtime.ts',import.meta.url),'utf8'),ast=ts.createSourceFile('runtime.ts',source,ts.ScriptTarget.Latest,true);let allowed;
function visit(n){if(ts.isVariableDeclaration(n)&&n.name.getText()==='compiledKeys'){assert.ok(ts.isArrayLiteralExpression(n.initializer));allowed=n.initializer.elements.map(e=>{assert.ok(ts.isStringLiteral(e));return e.text;});}ts.forEachChild(n,visit);}visit(ast);assert.ok(allowed);
async function actualCompiled(){
 const cwd=mkdtempSync(join(tmpdir(),'finite-compiler-shape-')),name='fixture';
 const definition=parseAgentMarkdown('---\nname: fixture\ndescription: NONSECRET fixture\ntools: [read]\nreadOnly: true\ninheritProjectContext: false\ninheritSkills: false\n---\nUse only supplied fixture DATA.\n',join(cwd,'fixture.md'),'project');
 const flow=await compileWorkflow({schemaVersion:1,name:'finite-compiler-shape',defaults:{agent:name,readOnly:true,tools:['read'],model:'fixture/model',thinking:'low'},artifactGraph:{stages:[{id:'work',type:'agent',prompt:'Return NONSECRET DATA.'}]}},{cwd,task:'Finite compiler DATA only.',nativeHost:null,metadataOnly:true,agentDefinitions:new Map([[name,definition]])});
 assert.equal(flow.tasks.length,1);return flow.tasks[0];
}
test('actual ordinary compiler DATA fits the root compiled-key predicate, without an issuer',async()=>{
 const task=await actualCompiled();for(const field of['key','specId','injectTask'])assert.ok(Object.hasOwn(task,field));
 console.log(JSON.stringify({scope:'ACTUAL_PUBLIC_COMPILER_DATA_NOT_H1',unexpected:Object.keys(task).filter(k=>!allowed.includes(k)),modelRequests:0,GoalRuns:0}));
 assert.doesNotThrow(()=>assertLaunchDataKeys(task,allowed));
});
test('compiler positive precedes an undeclared-field rejection; unknown fields stay refused',async()=>{
 const task=await actualCompiled();assert.doesNotThrow(()=>assertLaunchDataKeys(task,allowed));
 assert.throws(()=>assertLaunchDataKeys({...task,undeclaredNativePolicy:'NO_AUTHORITY'},allowed),/custody changed/);
});
for(const field of['key','specId','injectTask'])test('actual compiler '+field+' is fully pinned, not ignored',async()=>{
 const task=await actualCompiled(),original=task[field],check=captureLaunchData(task);
 task[field]=typeof original==='boolean'?!original:original===undefined?false:original+'-DRIFT';
 assert.throws(check,/custody changed/);
});
