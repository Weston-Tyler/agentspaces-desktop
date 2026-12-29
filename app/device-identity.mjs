// A device grant pins an AgentSpaces PeerID. Channel certificates can rotate
// without changing that identity. Host and viewer keys have separate roles.
import {lstatSync,mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {constants, X509Certificate} from 'node:crypto';
import {Agent} from 'node:https';
import {connect} from 'node:tls';
import {attestChannelCertificate,channelCredential} from '@agentspaces/client/node';
import {loadOrCreateIdentity} from './agentspaces-node.mjs';
import {protectStateDirectory} from './state-security.mjs';

export const validPeer=id=>typeof id==='string' && /^z[1-9A-HJ-NP-Za-km-z]{40,46}$/.test(id);
const storageError=()=>Error('This computer’s private pairing files need attention. Restore the original files before pairing.');
function check(path,directory=false) {
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat)return false;
  if((directory?!stat.isDirectory():!stat.isFile()||stat.nlink!==1||stat.size>65536) ||
     (process.platform!=='win32'&&(stat.uid!==process.getuid()||
       ((directory||!path.endsWith('peer.pub'))&&(stat.mode&0o077)))))throw storageError();
  return true;
}

export function deviceStore(root,role){
  const folder=join(root,role==='host'?'device-pairing':'paired-computers');
  const file=join(folder,'state.json'),temp=file+'.tmp';
  let state={schema:1,role,devices:[],enabled:false,address:'',port:0},identity;
  function init(create=false){
    if(identity || (!check(folder,true)&&!create))return;
    if(lstatSync(root,{throwIfNoEntry:false})?.isSymbolicLink())throw storageError();
    mkdirSync(folder,{recursive:true,mode:0o700});
    protectStateDirectory(folder,['peer.key','peer.pub','state.json','state.json.tmp']);
    const priv=check(join(folder,'peer.key')),pub=check(join(folder,'peer.pub'));
    const saved=check(file);
    if(saved){
      if(!priv||!pub)throw storageError();
      state=JSON.parse(readFileSync(file,'utf8'));
      if(state.schema!==1||state.role!==role||!validPeer(state.id)||!Array.isArray(state.devices)||state.devices.length>64||
        typeof state.enabled!=='boolean'||state.devices.some(d=>!validPeer(d.id)||typeof d.label!=='string'||
          d.label.length>60||!Number.isSafeInteger(d.pairedAt)))throw storageError();
    }else if(!create&&!priv&&!pub)return;
    if(priv!==pub)throw storageError();
    const generated=loadOrCreateIdentity(folder);
    if(saved&&state.id!==generated.peerId)throw storageError();
    identity=generated;
  }
  try{init();}catch{throw storageError();}
  return {
    identity(){try{init(true);return identity;}catch{throw storageError();}},
    get state(){return state;},
    write(patch){
      try{
        init(true);
        const next={...state,...patch,id:identity.peerId};
        if(check(temp))unlinkSync(temp);
        writeFileSync(temp,JSON.stringify(next),{mode:0o600,flag:'wx',flush:true});
        renameSync(temp,file);
        state=next;
      }catch{throw storageError();}
    }
  };
}

export function deviceCredentials(identity){
  const {keyPem:key,certificatePem:cert}=channelCredential(identity);
  // AgentSpaces certificates are endorsed by their PeerID, not a public CA.
  // No HTTP data is allowed before the endorsement and expected ID check.
  return {key,cert,minVersion:'TLSv1.3',secureOptions:constants.SSL_OP_NO_TICKET,rejectUnauthorized:false};
}
export function attestedDevice(socket) {
  try {
    if(!socket.encrypted||socket.isSessionReused())return null;
    const raw=socket.getPeerCertificate()?.raw;
    if(!raw?.length||raw.length>4096)return null;
    const certificate=new X509Certificate(raw),now=Date.now();
    if(!(Date.parse(certificate.validFrom)<=now&&Date.parse(certificate.validTo)>now))return null;
    return attestChannelCertificate(raw);
  } catch{return null;}
}

// A new HTTP socket is not handed to Node's request writer until after the
// pinned PeerID check. No bearer token is sent during the handshake.
export function privateAgent(identity,host,route){
  const agent=new Agent({keepAlive:true,maxCachedSessions:0,maxSockets:8,maxFreeSockets:2});
  const options=deviceCredentials(identity);
  const keep=agent.keepSocketAlive.bind(agent);
  // Keep the multiplexed QUIC connection. A completed stream must never
  // carry the next HTTP request while a revoke or restart is closing it.
  // Re-enter device attestation on a fresh stream instead of replaying a write.
  agent.keepSocketAlive=socket=>socket.deviceTransport!=='quic'&&!route?.due&&keep(socket);
  const handshake=(tunnel,done)=>{
    if(route?.closed){
      tunnel?.destroy();
      return done(Error('Private connection closed.'));
    }
    const socket=connect({...options,host:host.address,port:host.port,
      ...(route?{signal:route.signal}:{}),...(tunnel?{socket:tunnel}:{})});
    socket.deviceTransport=tunnel?'quic':'tls';
    const fail=()=>{socket.destroy();done(Error('Private connection failed.'));};
    socket.once('error',fail);
    const timeout=()=>socket.destroy(Error('Handshake timed out.'));
    socket.setTimeout(7000,timeout);
    socket.once('secureConnect',()=>{
      socket.off('error',fail);
      socket.off('timeout',timeout);
      socket.setTimeout(0);
      if(route?.closed||attestedDevice(socket)!==host.id)return fail();
      done(null,socket);
    });
  };
  agent.createConnection=(_options,done)=>{
    if(!route)return handshake(null,done);
    // Only a new socket can fall back. The request writer never receives
    // an unverified connection and a dispatched operation is never retried.
    route.connect().then(tunnel=>handshake(tunnel,done)).catch(()=>done(Error('Private connection failed.')));
  };
  return agent;
}
