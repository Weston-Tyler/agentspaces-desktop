// Consume the normal workspace profile, installation records and source bindings.
// Setup never runs a model, probes a remote device, or creates a second catalog.
import {permittedSources} from './connection-overview.mjs';
import {nativeReadAdapterCompatible} from './native-versions.mjs';
import {addNativeToolPaths} from './native-tool-path.mjs';
import {executesHere} from './remote-host.mjs';

// Capture the owner's exact access boundary, not the transient object identity
// (a harmless metadata refresh replaces the profile object).
const scopeKey=p=>JSON.stringify(p && [p.id,p.account,p.active,p.policy,p.projectOnly===true,
  p.hosts,p.providers,p.indexFiles,p.roots,p.exclusions]);
const providers=['codex','claude','antigravity'];
const simple=p=>p?.active && !p.projectOnly && p.hosts.length===1 && p.hosts[0]==='local' &&
  p.account==='personal-local' && !p.indexFiles && !Object.values(p.roots??{}).some(v=>v.length) &&
  !Object.values(p.exclusions??{}).some(v=>v.length);

// Call before the initial metadata discovery. A pre-existing workspace, even
// an empty or revoked one, keeps its startup behavior and its exact scope.
export function startGuidedSetup(engine) {
  const {store,workspace}=engine;
  if (store.revision || workspace.index || store.data.desktopPreferences ||
      Object.keys(store.data.projects).length || !executesHere('local')) return;
  store.data.desktopPreferences={guidedSetup:{show:true}};
  store.save();
}

export function desktopSetup({engine,sourceBindings,automaticConnections,address,localAntigravity,enabled=true,platform=process.platform}) {
  const data=engine.store.data;
  const preferences=()=>data.desktopPreferences?.guidedSetup;
  const scope=()=>engine.workspace.index?.profile;
  let pending=false;

  function allowed(provider) {
    const p=scope(),saved=preferences();
    if (!enabled || !executesHere('local') || engine.mode==='fixture' ||
        engine.workspace.index?.fixture || !p?.active || p.projectOnly || !p.hosts.includes('local')) return false;
    if(p.policy==='local-retrieval' && p.providers.includes(provider))return true;
    // Broaden only a first-run scope that hasn't since been edited elsewhere.
    if(!simple(p)||!saved)return false;
    if(!saved.scopeId)return p.policy==='metadata' && p.providers.length===2 &&
      ['codex','claude'].every(v=>p.providers.includes(v));
    return saved.scopeId===p.id && p.policy==='local-retrieval' &&
      JSON.stringify(saved.providers)===JSON.stringify(p.providers);
  }

  function managedPair(provider) {
    const saved=data.nativeAutomaticInstallations?.['local:'+provider];
    if(!saved)return provider!=='antigravity' && automaticConnections.hasLocalDevice(provider)?'existing':'none';
    try{
      const device=sourceBindings.device(saved.device.token);
      if(device.host==='local' && device.provider===provider && saved.status==='native-config-installed')return 'saved';
    }catch{ /* A revoked or replaced device stays revoked. */ }
    return 'existing';
  }

  async function snapshot(status='ready') {
    const local=enabled && executesHere('local') && engine.mode!=='fixture' && !engine.workspace.index?.fixture;
    const supported=local && ['win32','linux'].includes(platform);
    const agy=supported ? (localAntigravity??await import('./antigravity-local-setup.mjs')).localAntigravityStatus({sourceBindings}) : {};
    const counts={};
    for(const {paired,session:s} of permittedSources(engine))
      if(paired && s.host==='local' && providers.includes(s.provider))counts[s.provider]=(counts[s.provider]??0)+1;
    const apps=providers.map(provider=>{
      const tool=engine.tools.find(t=>t.host==='local'&&t.provider===provider);
      const google=provider==='antigravity';
      const installed=google ? (agy.installed??agy.available)===true : tool?.installed===true;
      const saved=managedPair(provider);
      const registered=counts[provider]??0;
      const configured=registered>0 || (google ? agy.paired===true : saved==='saved');
      const reason=!supported?'unsupported':!allowed(provider)?'scope':configured?'configured':
        (google ? ['existing','blocked'].includes(agy.status) : saved==='existing')?'existing':
        !installed?'missing':!google && !nativeReadAdapterCompatible(tool)?'version':'available';
      return {provider,installed,configured,registered,reason,...(google?{surfaces:agy.surfaces??[],supportsApp:platform==='win32'}:{})};
    });
    return {status,apps,busy:pending||engine.workspace.running,provider:preferences()?.provider??null};
  }

  async function action(input) {
    const {action,provider}=input??{};
    const connect=action==='connect';
    if(!['status','check','later','finish','connect'].includes(action) ||
        Object.keys(input).some(k=>!(connect?['provider','action','allowSharedChats']:['action']).includes(k)) ||
        (connect && (!providers.includes(provider)||input.allowSharedChats!==true)))throw Error('Choose an app and confirm chat access.');
    if(action==='status')return snapshot();
    if(pending)return snapshot('busy');
    if(action==='later'||action==='finish'){
      const saved=preferences();
      if(saved){saved.show=false;engine.store.save();}
      return {status:'closed'};
    }
    if(!enabled || !executesHere('local') || engine.mode==='fixture' || engine.workspace.index?.fixture)return snapshot('scope');
    if(engine.workspace.running)return snapshot('busy');
    const before=scopeKey(scope());
    pending=true;
    let result='ready';
    try {
      if(connect && !allowed(provider))result='scope';
      else{
        if(action==='check'||provider!=='antigravity'){addNativeToolPaths();await engine.probe('local');}
        if(connect) {
          const chosen=(await snapshot()).apps.find(a=>a.provider===provider);
          result=before===scopeKey(scope())?chosen.reason:'scope';
          if(result==='available'){
            const p=scope();
            if(!allowed(provider))result='scope';
            else if(engine.workspace.running)result='busy';
            else {
              if(p.policy!=='local-retrieval'||!p.providers.includes(provider)){
                const selected=p.policy==='metadata'?[provider]:[...p.providers,provider];
                const requested={...p,policy:'local-retrieval',providers:selected,indexFiles:false};
                const expected=scopeKey(requested);
                await engine.workspace.scan(requested,{catalogOnly:true});
                const current=scope();
                if(scopeKey(current)!==expected)throw Error('Scope changed');
                Object.assign(preferences(),{scopeId:p.id,providers:selected});
              }
              if(!allowed(provider))throw Error('Scope changed');
              // Chat sharing is its own explicit consent. A connector failure
              // leaves that choice visible, with no background installation retry.
              if(preferences()){Object.assign(preferences(),{provider,show:true});engine.store.save();}
              const approved=scopeKey(scope());
              const checkScope=()=>{if(!allowed(provider)||scopeKey(scope())!==approved)throw Error('Scope changed');};
              const installed=provider==='antigravity'?
                await (localAntigravity??await import('./antigravity-local-setup.mjs')).installLocalAntigravity({sourceBindings,address}):
                await automaticConnections.install({provider,host:'local',checkScope,firstPairing:true});
              checkScope();
              result=['installed','native-config-installed'].includes(installed.status)?'configured':'failed';
            }
          }
        }
      }
    }catch{result='failed';}
    finally{pending=false;}
    return snapshot(result);
  }
  return {action,get busy(){return pending;}};
}
