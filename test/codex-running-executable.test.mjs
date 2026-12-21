import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {runningCodexExecutable} from '../app/codex-running-executable.mjs';

function fixture() {
  const socket='/synthetic/native/socket with spaces', expectedVersion='0.901.0', uid=1001;
  const state={version:expectedVersion,uid,start:42,socketInode:7,duplicate:false};
  const readlinkSync=file=>{
    if(file.endsWith('/exe'))return '/synthetic/old/codex (deleted)';
    if(file==='/proc/42/fd/8'||file==='/proc/43/fd/8')return 'socket:[300]';
    throw Error('unknown fixture link');
  };
  const fs={
    realpathSync:()=>socket,
    statSync(file) {
      if(file===socket)return {uid:BigInt(state.uid),dev:1n,ino:BigInt(state.socketInode),isSocket:()=>true};
      if(file.endsWith('/exe'))return {uid:0n,dev:2n,ino:6n,size:1n,mtimeNs:1n,isFile:()=>true};
      return {uid};
    },
    openSync:()=>5,
    closeSync(){},
    readSync(_fd,buf,offset) {
      if(offset)return 0;
      return buf.write('0: 00000002 00000000 00010000 0001 01 300 '+socket+'\n');
    },
    readdirSync(file){return file==='/proc'?(state.duplicate?['42','43']:['42']):['8'];},
    readlinkSync,
    readFileSync:()=> '42 (codex) '+Array.from({length:21},(_,i)=>i===19?state.start:0).join(' '),
  };
  const calls=[];
  const execFileSync=(binary,args)=>{
    calls.push([binary,args]);
    if(binary==='codex')return JSON.stringify({status:'running',appServerVersion:state.version,socketPath:'/synthetic/native/link'});
    assert.deepEqual(args,['--version']);return 'codex-cli '+expectedVersion+'\n';
  };
  return {state,calls,resolve:()=>runningCodexExecutable(expectedVersion,{platform:'linux',uid,fs,path:path.posix,execFileSync})};
}
test('resolver selects the exact socket owner even when the installed executable was replaced',()=>{
  const f=fixture(),result=f.resolve();
  assert.equal(result.binary,'/proc/42/exe');
  assert.deepEqual(f.calls[1],['/proc/42/exe',['--version']]);
  result.recheck();
  f.state.start++;
  assert.throws(()=>result.recheck(),/running_codex_executable_unverified/);
});
test('resolver refuses ambiguous listeners, a changed handshake version, and a foreign-owned socket',()=>{
  for(const change of [{duplicate:true},{version:'0.901.1'},{uid:1002}]){
    const f=fixture();Object.assign(f.state,change);
    assert.throws(()=>f.resolve(),/running_codex_executable_unverified/);
    assert.equal(f.calls.length,1,'must not execute an unverified binary');
  }
});

test('other platforms use only the daemon-reported managed package with the exact running version',()=>{
  const expectedVersion='0.901.0',binary='C:\\native\\codex.exe', calls=[];
  let managedVersion=expectedVersion, version=expectedVersion;
  const fs={realpathSync:file=>file,statSync:()=>({dev:1n,ino:2n,size:3n,mtimeNs:4n,isFile:()=>true})};
  const execFileSync=(command,args)=>{
    calls.push([command,args]);
    return command==='codex'
      ? JSON.stringify({status:'running',appServerVersion:version,managedCodexVersion:managedVersion,managedCodexPath:binary})
      : 'codex-cli '+expectedVersion;
  };
  const options={platform:'win32',fs,path:path.win32,execFileSync};
  const result=runningCodexExecutable(expectedVersion,options);
  assert.equal(result.binary,binary);
  version='0.901.1';
  assert.throws(()=>result.recheck(),/running_codex_executable_unverified/);
  version=expectedVersion;
  managedVersion='0.902.0';
  calls.length=0;
  assert.throws(()=>runningCodexExecutable(expectedVersion,options),/running_codex_executable_unverified/);
  assert.equal(calls.length,1);
});
