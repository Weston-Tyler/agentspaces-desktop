// Optional owner-operated loopback relay. The AgentSpaces client owns the wire
// protocol, signatures, attestation and peering. This process holds no chat grants.
import {mkdirSync,readFileSync,writeFileSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {loadOrCreateIdentity} from './agentspaces-node.mjs';
import {Peer,cbor,foundGroup,verifySignedGroupAd} from '@agentspaces/client';
import {TlsListener} from '@agentspaces/client/node';

const validMembers = members => Array.isArray(members) && members.length>0 && members.length<=64 &&
  new Set(members).size===members.length && members.every(id=>typeof id==='string'&&/^z[1-9A-HJ-NP-Za-km-z]{40,46}$/.test(id));

export function initializeRelay(directory,members) {
  if(!validMembers(members)) throw Error('Supply distinct, verified member PeerIDs');
  // Never auto-initialize on start. A missing key, failed write, or a wrong
  // path must not quietly create another group.
  mkdirSync(directory,{mode:0o700});
  const keyDir=join(directory,'keys');
  mkdirSync(keyDir,{mode:0o700});
  const identity=loadOrCreateIdentity(keyDir);
  const founding=foundGroup(identity,'Desktop local relay','CLOSED','GOSSIP',3,'PT2S',new Date().toISOString(),'P365D');
  if(!verifySignedGroupAd(founding))throw Error('Unable to verify founding document');
  const signedFounding=Buffer.from(cbor.dumps(founding)).toString('base64');
  writeFileSync(join(directory,'group.json'),JSON.stringify({signedFounding,members})+'\n',{mode:0o600,flag:'wx',flush:true});
}

export async function openRelay(directory,port=0) {
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid port');
  for(const name of ['','keys','group.json','keys/peer.key','keys/peer.pub']){
    const stat=lstatSync(join(directory,name),{throwIfNoEntry:false});
    if(!stat)throw Error('Missing relay state. Restore the complete directory, or initialize a new one explicitly.');
    if((name===''||name==='keys'? !stat.isDirectory():!stat.isFile())||
        (process.platform!=='win32' && (stat.uid!==process.getuid() || ((name===''||name==='keys')&&(stat.mode&0o077)))))
      throw Error('Private, owner-controlled relay files required');
  }
  const identity=loadOrCreateIdentity(join(directory,'keys'));
  const {signedFounding,members}=JSON.parse(readFileSync(join(directory,'group.json'),'utf8'));
  if(!validMembers(members)||typeof signedFounding!=='string')throw Error('Invalid relay membership');
  const founding=cbor.loads(Buffer.from(signedFounding,'base64'));
  const groupId=verifySignedGroupAd(founding);
  if(!groupId||founding.advertisement.issuer!==identity.peerId)throw Error('Invalid group identity');
  const peer=new Peer(identity,groupId);
  peer.founding=founding;
  const allowed=new Set(members);
  const stop=await new TlsListener(identity).listen('127.0.0.1:'+port,channel=>{
    if(!allowed.has(channel.attestedPeer()))return channel.close();
    peer.acceptChannel(channel);
  });
  const connection={host:'127.0.0.1',scheme:'tls',port:Number(stop.address.split(':').pop()),seedPeerId:identity.peerId,groupId,signedFounding};
  peer.endpoints.push({transport:'tls',address:stop.address,priority:0});
  peer.pullSpace('desktop-fixture-context');
  peer.pullSpace('desktop-fixture-work');
  return {connection,members:()=>peer.linkedMembers(),close(){stop();peer.close()}};
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [action,folder,...args]=process.argv.slice(2);
  if(action==='init'&&folder) initializeRelay(folder,args);
  else if(action==='start'&&folder&&args.length<=1){
    const relay=await openRelay(folder,Number(args[0]??0));
    console.log(JSON.stringify(relay.connection));
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>relay.close());
  }else throw Error('Use init DIRECTORY MEMBER_PEER_ID... or start DIRECTORY [PORT]');
}
