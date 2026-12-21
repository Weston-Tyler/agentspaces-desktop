import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('subscription reviews follow physical execution when the companion moves',()=>{
 const source=`
 import assert from 'node:assert/strict';
 import {NativeAnswerProvider} from './app/answer-provider.mjs';
 import {spawn} from 'node:child_process';
 const spawnProcess=(cmd,args)=>spawn(process.execPath,['-e',cmd==='codex'&&args[0]==='--version'?'console.log("codex-cli 0.173.0")':'process.exit(0)']);
 const budget={timeoutMs:2000,inputChars:1200,outputChars:400,maxOutputTokens:100};
 for(const [host,expected] of [['primary','test_fence'],['local','local_native_login_required']]){
 const check=new NativeAnswerProvider({provider:'codex',host,nativeLoginOnly:true,spawnProcess});
 await assert.rejects(check.answer({question:'Check',budget,beforeDispatch(){throw Error('test_fence')}}),new RegExp(expected));
 }`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',env:{...process.env,AGENTSPACES_REMOTE_HOST:'primary',AGENTSPACES_COMPANION_HOST:'primary',AGENTSPACES_LOCAL_SSH_ALIAS:'client',AGENTSPACES_LOCAL_PLATFORM:'win32'}});
 assert.equal(result.status,0,result.stderr);
});
