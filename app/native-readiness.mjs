import { REMOTE_HOST } from './remote-host.mjs';
// A derived view of current grants and live transports, never a second registry.
export function nativeWakeReadiness(engine,channels,sessionId){
 const source=engine.session(sessionId),grant=engine.permissions(source);
 const readAccessGranted=!!(grant.enrolled&&grant.retrieve&&grant.share);
 const registered=Object.values(engine.store.data.nativeSourceBindings??{}).some(row=>row.identity?.sessionId===sessionId);
 const common={sourceId:sessionId,provider:source.provider,readAccessGranted,registered,nativeAcceptance:'not-attested',activeSessionReloaded:false};
 if(!readAccessGranted)return {...common,status:'source-grant-unavailable',transportConnected:false,reason:'Current source enrollment, sharing or retrieval permission is unavailable'};
 if(source.provider==='antigravity'&&engine.antigravityQueue?.ready(sessionId))
   return {...common,status:'native-queue-available',transportConnected:true,transportKind:'antigravity-sidecar',
     nextStep:'A single addressed main message can notify this chat under quiet limits. Use read_native_inbox for messages. Native acceptance does not confirm work.'};
 if(source.provider==='antigravity')return {...common,status:'native-inbox-pull',transportConnected:false,transportKind:'pull',nextStep:'Call read_native_inbox in this Antigravity chat for addressed messages and replies. No automatic wake, steering or turn is requested.'};
 if(source.provider==='grok')return {...common,status:'native-inbox-pull',transportConnected:false,transportKind:'pull',monitorRequired:true,nextStep:'Start Grok’s native monitor with inboxMonitor.arguments. It requests automatic renewal at a safe boundary before the ten-hour native cap, or after an MCP connection change. Call ensure_native_connection and rearm using its arguments without asking the human to reconnect. A private cursor covers renewal gaps. Native consent and scheduling apply; never interrupt or restart a conversation. A closed session cannot be woken by this route.'};
 if(source.provider==='claude'){
  const connected=channels.isConnected(sessionId);
  const kind=channels.transportKind?.(sessionId) ?? (connected?'channel':null);
  const setup=engine.store.data.nativeAutomaticInstallations?.[source.host+':claude'];
  const hookWakeConfigured=setup?.hookWakeInstalled===true||engine.store.data.channelTransports?.[sessionId]?.kind==='async-hook';
  if(kind==='async-hook'||!connected&&hookWakeConfigured)return {...common,status:connected?'native-hook-armed':'waiting-for-native-hook',transportConnected:connected,transportKind:'async-hook',hookWakeConfigured:true,
   reason:connected?'Native background hook is waiting; an addressed message requests a native wake without a second controller':'Managed wake hook is installed. This session needs its next genuine Stop hook to arm its native inbox.',
   nextStep:'Continue the current session normally. Its native Stop hook arms an eight-hour background waiter; a subsequent turn rearms it. Remote/mobile sessions need no channel launch flags. Native hook consent and organization policy remain authoritative.'};
  return {...common,status:connected?'native-channel-connected':'native-opt-in-or-connection-required',transportConnected:connected,channelName:'agentspaces-desktop',reason:connected?'Live source-bound channel transport connected; native event acceptance remains separate':'Read tools and room membership do not enable inbound messages. This native Claude session needs channel opt-in and a live source-bound connection.',nativeLaunchArgs:['--dangerously-load-development-channels','server:agentspaces-desktop'],nextStep:'Call ensure_native_connection in the target thread. If it reports native-opt-in-required, use these arguments at the next owner-controlled native launch and accept native consent. Do not start a second controller, resume a busy thread or bypass organization policy.'};
 }
 if(source.provider==='codex'&&source.host==='local')return {...common,status:'native-control-connection-required',transportConnected:false,reason:'Local delivery probes the existing native control socket and requires a loaded target plus native protocol and policy qualification. No daemon is started and no local thread is resumed.'};
 return {...common,status:source.provider==='codex'&&source.host===REMOTE_HOST?'native-route-available':'native-wake-route-unavailable',transportConnected:false,reason:'Native eligibility is checked on addressed delivery; metadata registration alone is not a wake receipt'};
}
export function ensureNativeConnection(engine,channels,binding,input={}){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)throw Error('This-source connection setup takes no identity or permission arguments');
 const caller=engine.discussions.participant(binding);
 return {sourceId:caller.id,readiness:nativeWakeReadiness(engine,channels,caller.id),ownerGrantsChanged:false,nativeProcessStarted:false,activeSessionReloaded:false};
}
