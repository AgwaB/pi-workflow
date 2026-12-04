import { initialSdkTest as test } from './helpers/initial-sdk-lane.mjs'; import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'; import { join } from 'node:path'; import { tmpdir } from 'node:os'; import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { openGoalAuthenticatedLocalChannel } from '../../.tmp/unit/goal-authenticated-local-channel.js';
import { prepareInitialSdkBootstrap } from '../../.tmp/unit/goal-initial-sdk-bootstrap.js';
const root=await realpath(await mkdtemp(join(tmpdir(),'gis-'))); await mkdir(join(root,'fixtures'),{mode:0o700});
for(const kind of ['forged-admitted','failed-ack']) test('actual Node-only sealed supplier rejects '+kind+' with SDK imports0',async()=>{
 const directory=await mkdtemp(join(root,'fixtures/supplier-')),original=process.cwd(),stop=new AbortController();process.chdir(directory);
 await mkdir('rpc',{mode:0o700});let acks=0;
 // Actual SSH transport, but controlled test authority: NEVER original Goal/H1.
 const server=await openGoalAuthenticatedLocalChannel({socketPath:'request.sock',attemptKey:'NONSECRET-CONTROLLED-NOT-ORIGINAL',stopped:stop.signal,
  async onRequest(){return {status:'observed',scope:'root-lease-only',sdkEntry:'admitted'};},
  async onAcknowledged(){acks++;return {status:kind==='failed-ack'?'denied':'acknowledged'};}});
 try{
  const channel={socketPath:server.socketPath,attemptKey:server.attemptKey,channelId:server.channelId,secret:server.secret,hostKeyPin:server.hostKeyPin};
  const prepared=await prepareInitialSdkBootstrap({directory:join(directory,'rpc'),channel,live(){stop.signal.throwIfAborted();}});
  const result=await new Promise((resolve,reject)=>{
   const child=spawn(process.execPath,['--no-warnings','--experimental-loader',fileURLToPath(new URL('./helpers/goal-initial-sdk-import-audit.mjs',import.meta.url)),join(prepared.bootstrap.root,prepared.bootstrap.entry)],
    {cwd:directory,env:{PATH:'',HOME:directory,TMPDIR:directory,PI_OFFLINE:'1',LANG:'C',LC_ALL:'C'},stdio:['ignore','pipe','pipe']});
   let stdout='',stderr='';child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);child.once('error',reject);child.once('close',code=>resolve({code,stdout,stderr}));
  });
  assert.equal(result.code,1);assert.equal(result.stdout,'');assert.match(result.stderr,/PRE_GATE_SDK_IMPORTS=0/);assert.equal(acks,1);
  if(kind==='forged-admitted')assert.match(result.stderr,/original import\/auth qualification incomplete/);
 }finally{await server.drain();process.chdir(original);}
});
