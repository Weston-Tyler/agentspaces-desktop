// This runs in the native shell only. Keep the owner preference and release
// provenance out of a page served by a remotely attached companion.
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { readUpdatePolicy } from './update-feed.mjs';
import { createUpdater } from './update-client.mjs';
import { armInstaller } from './update-apply.mjs';
import { preflightUpdate } from './update-preflight.mjs';

const states={
  off:'Automatic updates are off',idle:'Waiting for the next check',checking:'Checking for a signed release…',
  downloading:'Downloading a verified release…',current:'You’re up to date',deferred:'Waiting for active work to finish',
  failed:'Check failed. Nothing will be installed.',installing:'Finishing installation after exit…',
  'install-failed':'The last installation was not confirmed.',
};
function text(view){return view.state==='ready'?'Version '+view.version+' ready on next idle Quit':states[view.state];}
export function desktopUpdates({app,resources,companion,ownedRoot,onChange,showMessage}){
  let updater,reason='This build has no signed update channel.';
  const pinned=join(resources,'update-policy.json');
  if(!companion.updateGate)reason='This window is connected to a separate service. Update it on its host.';
  else if(app.isPackaged && existsSync(pinned)){
    try{
      updater=createUpdater({
        directory:join(app.getPath('userData'),'signed-updates'),policy:readUpdatePolicy(pinned),
        currentVersion:app.getVersion(),gate:companion.updateGate,onChange,
        prepareInstall:async input=>{
          // An isolated copy must still open with the installed reader. The
          // release signature separately binds compatibility to this schema.
          const proof=await preflightUpdate({stateRoot:ownedRoot,candidateRoot:app.getAppPath()});
          if(!proof.passed||proof.settingsSchema!==input.release.stateSchema)throw Error('Incompatible workspace');
          return armInstaller(input,resources);
        },
      });
    }catch{reason='The release policy or local update record needs attention. Updates are off.';}
  }
  const safe=fn=>()=>void Promise.resolve().then(fn).catch(()=>showMessage('Could not change update settings. Check write access to your private app directory.'));
  function menu(){
    if(!updater)return {label:'Software updates',submenu:[{label:reason,enabled:false}]};
    const view=updater.view(),pending=['ready','deferred'].includes(view.state);
    return {label:'Software updates'+(pending?' · Ready':''),submenu:[
      {label:text(view),enabled:false},
      {label:'Version '+app.getVersion()+' · '+view.channel,enabled:false},
      {type:'separator'},
      {type:'checkbox',label:'Automatically download and install on Quit',checked:view.enabled,enabled:view.state!=='installing',
        click:safe(()=>updater.setEnabled(!view.enabled))},
      {label:view.state==='install-failed'?'Retry installation on next Quit':'Check for updates now',enabled:view.enabled&&!['checking','downloading','installing'].includes(view.state),
        click:safe(()=>view.state==='install-failed'?updater.retry():updater.check())},
      {label:'How updates work',click:()=>showMessage('When enabled, Desktop checks the signed release channel at launch and every six hours. It can install a verified download when you choose Quit from this menu and the companion is idle. Closing the window leaves the companion running. No chat or workspace data goes to the update service.')},
    ]};
  }
  return {
    menu,start(){if(updater?.view().enabled)void updater.start();},close:()=>updater?.close(),
    ready:()=>['ready','deferred'].includes(updater?.view().state),
    async prepareExit(){
      if(await updater?.prepareExit())return true;
      showMessage(updater?.view().state==='deferred'?'An agent or background operation is still using the companion. Let it finish, then choose Quit again. Desktop will stay open.':'The update could not be verified or prepared. Desktop will stay open. Check again under Software updates.');
      return false;
    },
  };
}
