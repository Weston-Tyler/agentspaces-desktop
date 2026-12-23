// This file-only window has no network or clipboard access. The main process
// validates the address again for each action and owns the private transport.
const api=window.companionLink;
const byId=id=>document.getElementById(id);
const field=byId('host'),remember=byId('remember'),connect=byId('connect');
let busy=false,reviewed=null,saved=null;
function notice(text='',error=false){
  byId('error').hidden=!error;
  byId('status').hidden=error||!text;
  byId(error?'error':'status').textContent=text;
}
function show(id){
  for(const view of ['entry','confirm','done','pairing'])byId(view).hidden=view!==id;
  if(id!=='entry'&&id!=='pairing')byId(id).querySelector('h1').focus();
}
function setSaved(host){
  saved=host;
  byId('saved').hidden=!host;
  byId('saved-host').textContent=host??'';
}
async function run(operation,accept,focus){
  if(busy)return;
  busy=true;
  const inputs=document.querySelectorAll('#entry input,#entry button,#confirm input,#confirm button');
  inputs.forEach(el=>el.disabled=true);
  notice();
  let succeeded=false;
  try{
    const result=await operation();
    if(result?.error)notice(result.error,true);
    else if(result&&accept(result))succeeded=true;
    else notice('The address could not be checked. Please try again.',true);
  }catch{
    notice('Desktop could not finish this step. Please try again.',true);
  }finally{
    inputs.forEach(el=>el.disabled=false);
    busy=false;
    if(succeeded&&focus)focus.focus();
  }
  return succeeded;
}
field.addEventListener('input',()=>notice());
byId('address').addEventListener('submit',event=>{
  event.preventDefault();
  if(byId('entry').hidden)return;
  const value=field.value.trim();
  if(!value){notice('Enter a computer name or an AgentSpaces link.',true);return;}
  run(()=>api.preview(value),result=>{
    if(!result.host||!result.link)return false;
    reviewed=result.host;
    byId('review-host').textContent=reviewed;
    byId('review-link').textContent=result.link;
    remember.checked=false;
    byId('save-choice').hidden=byId('memory').hidden=reviewed===saved;
    byId('known').hidden=reviewed!==saved;
    connect.textContent='Connect';
    show('confirm');
    return true;
  });
});
byId('edit').onclick=()=>{
  reviewed=null;
  show('entry');
  notice();
  field.focus();
};
byId('forget').onclick=()=>run(()=>api.forget(),result=>{
  if(!result.ok)return false;
  if(field.value===saved)field.value='';
  setSaved(null);
  notice('Saved address removed from this device.');
  return true;
},field);
byId('copy').onclick=()=>run(()=>api.copy(reviewed),result=>{
  if(!result.ok)return false;
  notice('Link copied. You still need SSH access to connect.');
  return true;
},byId('copy'));
connect.onclick=async()=>{
  if(busy||!reviewed)return;
  connect.textContent='Connecting…';
  const ok=await run(()=>api.connect(reviewed,remember.checked),result=>{
    if(!result.connected)return false;
    reviewed=null;
    show('done');
    return true;
  });
  if(!ok){connect.textContent='Try again';connect.focus();}
};
function openEntry(){
  show('entry');
  run(()=>api.status(),result=>{
    setSaved(result.saved);
    field.value=saved??'';
    return true;
  },field);
}
if(!api?.pairClient){
  byId('choose').onclick=openEntry;
  openEntry();
}
