import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {executesHere} from './remote-host.mjs';
import {nativeWorkerNode} from './native-worker-node.mjs';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// A command for this recipient's already-issued capability, never a substitute
// source identity or token in a prompt. Remote paths are deliberately omitted.
export function replyFallbackFor(engine,source,{discussionId,messageId,requestId}={}){
 try{
  if(!source||!executesHere(source.host)||!uuid.test(source.nativeThreadId)||!uuid.test(discussionId)||!uuid.test(messageId)||typeof requestId!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(requestId))return null;
  const grant=engine.permissions(source);if(!grant.enrolled||!grant.content||!grant.share||!grant.retrieve)return null;
  const records=Object.values(engine.store.data.nativeSourceBindings??{}).filter(r=>r.identity?.sessionId===source.id&&r.identity.nativeThreadId===source.nativeThreadId&&r.identity.scopeId===source.scopeId&&r.identity.account===source.account);
  if(records.length!==1)return null;
  const path=records[0].configPath,info=lstatSync(path);if(!info.isFile()||info.isSymbolicLink()||info.size>16384||process.platform!=='win32'&&(info.mode&0o077)!==0)return null;
  const parent=realpathSync(join(engine.store.root,'native-connections'));if(!realpathSync(path).startsWith(parent+sep))return null;
  const config=JSON.parse(readFileSync(path,'utf8'));
  if(config.sessionId!==source.id||config.nativeThreadId!==source.nativeThreadId||config.host!==source.host||config.provider!==source.provider||engine.connector(config.token).sessionId!==source.id)return null;
  const deliveryId='reply-'+createHash('sha256').update(requestId).digest('hex');
  const quote=process.platform==='win32'?v=>"'"+v.replaceAll("'","''")+"'":v=>"'"+v.replaceAll("'","'\"'\"'")+"'";
  const args=[nativeWorkerNode(),fileURLToPath(new URL('./participant-cli.mjs',import.meta.url)),'--config',path,'--source',source.nativeThreadId,'contribute','--discussion',discussionId,'--turn','unreported','--delivery',deliveryId,'--reply-to',messageId];
  if(args.some(v=>typeof v!=='string'||/[\x00-\x1f\x7f]/.test(v)))return null;
  return 'If the contribution tool is absent from your loaded tool list, this fallback uses only your own issued connection. Supply stdin JSON {"text":"YOUR_REPLY"}; replace unreported with your actual native turn ID if known. Native tool permissions still apply. Never copy this connection to another chat.\n'+(process.platform==='win32'?'& ':'')+args.map(quote).join(' ')+'\n';
 }catch{return null;}
}
