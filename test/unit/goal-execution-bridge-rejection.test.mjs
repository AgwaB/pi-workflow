// Original Node children only, no Docker/provider/auth/UI. Strict rejection regression.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const build = resolve(process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? '.tmp/unit');
const moduleUrl = pathToFileURL(join(build, 'goal-execution-bridge.js')).href;
for (const stage of ['handler', 'write']) test(`refused modified native promise is observed at ${stage} boundary`, () => {
  const source = `
    import assert from 'node:assert/strict';
    import {createGoalExecutionBridge,GOAL_EXECUTION_BRIDGE_SCHEMA as schema} from ${JSON.stringify(moduleUrl)};
    const invalid = () => { const p=Promise.reject(new Error('unobserved ${stage} rejection')); p.traceTag='extra'; return p; };
    const bridge=createGoalExecutionBridge({limits:{frameBytes:4096,payloadBytes:2048,inputBytes:16384,replyBytes:16384,frames:8,depth:8,sequence:8,wallMs:1000,operationMs:100},
      onRequest:()=> ${stage === 'handler' ? 'invalid()' : '({outcome:"known",payload:null})'}});
    bridge.connect({write:()=>${stage === 'write' ? 'invalid()' : 'Promise.resolve()'},close:()=>{}});
    bridge.receive(Buffer.from(JSON.stringify({schema,sequence:1,kind:'request',payload:null})+'\\n'));
    assert.equal((await bridge.drain()).phase,'failed');
    await new Promise(setImmediate);
  `;
  const result=spawnSync(process.execPath,['--unhandled-rejections=strict','--input-type=module','-e',source],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});
