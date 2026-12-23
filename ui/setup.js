const tools={
  codex:{name:'Codex',short:'Codex',url:'https://developers.openai.com/codex/cli/',mark:'>_',
    inbox:'Messages can queue on supported connections. Check the exact chat before counting on an automatic reply.'},
  claude:{name:'Claude Code',short:'Claude Code',url:'https://code.claude.com/docs/en/setup',mark:'✳',
    inbox:'Supported Claude Code chats can listen after a turn ends. Check each chat to see whether it’s listening.'},
  antigravity:{name:'Antigravity CLI',short:'Antigravity CLI',url:'https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli',mark:'∧',
    inbox:'Messages appear during the next active turn. Idle chats stay asleep. Gemini in a browser is a separate app.'},
};
function appInfo(app){
  const base=tools[app.provider];
  if(app.provider!=='antigravity')return base;
  if(app.reason==='missing'&&app.supportsApp)
    return {...base,name:'Antigravity App',short:'Antigravity',url:'https://antigravity.google/docs/getting-started/'};
  if(!app.surfaces?.includes('app'))return base;
  return {...base,name:app.surfaces.includes('cli')?'Antigravity App & CLI':'Antigravity App'};
}
const make=(tag,text,cls)=>{
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(cls)node.className=cls;
  return node;
};
// This blank intent only opens the local picker. No address comes from a page.
export function computerLink(){
  if(!globalThis.navigator?.userAgent?.includes('AgentSpacesLocal/1'))return null;
  const link=make('a','Connect another computer','setup-link');
  link.href='agentspaces://connect/';
  link.target='_blank';
  link.rel='noopener noreferrer';
  return link;
}
const button=(label,action,cls='secondary')=>{
  const b=make('button',label,cls);b.type='button';b.onclick=action;return b;
};
const installLink=t=>{
  const link=make('a','Install '+t.short,'setup-link');
  link.href=t.url;link.target='_blank';link.rel='noopener noreferrer';return link;
};
const reason={
  available:'Found on this computer',configured:'Connector saved',missing:'App not found',existing:'Check existing setup',
  scope:'Review workspace access',unsupported:'Manual setup',version:'Check app version',
};
const explanations={
  scope:'Your workspace has its own sharing settings. Review them in Connected work. Setup leaves them unchanged.',
  unsupported:'Set up apps on the Windows or Linux computer running your companion. For a linked computer, use Connections.',
  existing:'A previous setup or a protected file needs attention. Check the connection in the original app. Your existing settings stay in place.',
  missing:'Install the app using its own instructions, then come back and choose Check again.',
  version:'This version hasn’t passed the connection check. Update the app through its usual installer and check again.',
  busy:'Desktop is still checking your apps. Give it a moment and try again.',
  failed:'Desktop couldn’t finish the connection. Your chat access choice may be saved. Check that the app opens normally before trying again.',
};
export function mountSetup(root,{api,state,leave}){
  const shell=make('section',null,'first-setup'),hero=make('div',null,'setup-hero'),pane=make('section',null,'setup-pane');
  const brand=make('div',null,'setup-brand'),symbol=make('span',null,'product-mark');
  symbol.setAttribute('aria-hidden','true');
  for(let n=0;n<4;n++)symbol.append(make('i'));
  brand.append(symbol,make('strong','AgentSpaces'),make('span','Desktop'));
  const line=make('div',null,'setup-line');
  line.append(make('strong','Your chats.\nOne place.'),make('p','Bring a question from one app to another and keep the answers together.'));
  hero.append(brand,line);
  const progress=make('div',null,'setup-progress'),body=make('div',null,'setup-body'),actions=make('div',null,'setup-actions'),
    message=make('p',null,'setup-message'),foot=make('div',null,'setup-foot');
  message.setAttribute('role','status');
  pane.append(progress,body,message,actions,foot);shell.append(hero,pane);root.replaceChildren(shell);
  let snapshot,selected,loading=false,screen='choose',intent=0;
  const active=()=>shell.isConnected;
  const current=()=>snapshot?.apps.find(a=>a.provider===selected);
  function say(copy=''){message.hidden=!copy;message.textContent=copy;}
  let onReturn;
  function view(step,title,detail){
    onReturn?.abort();
    screen=step;say();body.replaceChildren();actions.replaceChildren();foot.replaceChildren();
    const position={choose:1,confirm:2,verify:3}[step];
    progress.replaceChildren(make('span',position?'Step '+position+' of 3':'Setup help'));
    if(position)for(let i=1;i<=3;i++)progress.append(make('i',null,i<=position?'filled':''));
    const h=make('h1',title);h.tabIndex=-1;
    body.append(h,make('p',detail,'setup-intro'));h.focus({preventScroll:true});
    if(step!=='guide')foot.append(button('Help from my agent',()=>guide(step),'setup-text'));
    foot.append(button('Maybe later',()=>exit('later'),'setup-text'));
  }
  function lock(value){
    loading=value;pane.setAttribute('aria-busy',String(value));
    pane.querySelectorAll('button').forEach(b=>{b.disabled=value;});
  }
  async function run(data,render){
    if(loading||!active())return;
    const id=++intent;
    lock(true);
    say(data.action==='connect'?'Adding the connector. Keep this window open.':'Checking this computer…');
    try{
      const next=await api('desktop/setup',data);
      if(!active()||id!==intent)return;
      say();render(next);
    }catch{
      if(!active())return;
      view('choose','Let’s check again.','Desktop lost contact with the local service. Check the saved status before repeating setup.');
      actions.append(button('Check saved status',load,'primary'));
      foot.replaceChildren(button('Help from my agent',()=>guide('choose'),'setup-text'));
    }finally{if(active()&&id===intent)lock(false);}
  }
  function exit(action,destination){
    return run({action},s=>{
      if(s.status==='busy'){say(explanations.busy);return;}
      leave(destination).catch(()=>{if(active())say('Couldn’t open the workspace. Try again.');});
    });
  }
  function choose(next=snapshot){
    if(!next){load();return;}
    snapshot=next;selected=null;
    const configured=next.apps.some(a=>a.configured);
    view('choose',configured?'Connect another app.':'Choose your first app.',
      configured?'Check a saved connection or add another app when you’re ready.':'Use an account you already have. Start with one app and add more anytime.');
    const list=make('div',null,'setup-list');
    for(const a of next.apps){
      const t=appInfo(a),row=make('div',null,'setup-app'),copy=make('div');
      const mark=make('span',t.mark,'setup-mark '+a.provider);mark.setAttribute('aria-hidden','true');
      copy.append(make('strong',t.name),make('small',a.registered?a.registered+' registered '+(a.registered===1?'chat':'chats'):reason[a.reason]));
      row.append(mark,copy);
      if(a.reason==='missing')row.append(installLink(t));
      else {
        const ready=a.reason==='available',label=ready?'Set up':a.configured?'Check':'Details';
        const b=button(label,()=>{selected=a.provider;a.configured?verify():confirm();},ready?'primary':'secondary');
        b.setAttribute('aria-label',label+' '+t.name);row.append(b);
      }
      list.append(row);
    }
    body.append(list);
    actions.append(button('Check again',()=>run({action:'check'},next=>{choose(next);if(explanations[next.status])say(explanations[next.status]);}),'setup-text'),
      button('I use another app',()=>exit('later','network'),'setup-text'));
    const link=computerLink();
    if(link)actions.append(link);
    if(!configured&&!next.apps.some(a=>a.reason==='available'))say('You can explore the workspace without connecting an app. Choose Maybe later.');
  }
  function confirm(issue){
    const a=current(),t=appInfo(a);
    const problem=issue??(a.reason==='available'?null:a.reason);
    view('confirm','Connect '+t.name+'.','Keep signing in through '+t.name+'. Your password stays there.');
    if(!problem||['busy','failed'].includes(problem)){
      const card=make('div',null,'setup-consent');
      card.append(make('strong','What you’re allowing'),make('p','Let eligible '+t.name+' chats on this computer find and share work with other connected chats. Your blocked chats and excluded folders stay private.'),
        make('p','Desktop adds its tools to '+t.name+' settings. It won’t index files, send a message or start a model during setup.'));
      body.append(card,make('p',t.inbox,'setup-note'));
      actions.append(button(problem?'Try again':'Allow and connect',connect,'primary'));
    }else if(problem==='missing')actions.append(installLink(t));
    else actions.append(button(problem==='scope'?'Connected work':'Connections',()=>exit('later',problem==='scope'?'workspace':'network'),'primary'));
    if(problem)say(explanations[problem]??'Check your connection in the original app.');
    actions.append(button('Back',()=>choose()));
  }
  function connect(){
    return run({action:'connect',provider:selected,allowSharedChats:true},next=>{
      snapshot=next;
      if(next.status==='configured')verify();
      else confirm(next.status);
    });
  }
  function verify(checked=false){
    const a=current(),t=appInfo(a);
    view('verify',a.registered?'Your chat is registered.':'One last check.',
      a.registered?'Desktop can see '+a.registered+' registered '+t.name+(a.registered===1?' chat.':' chats.'):'The '+t.name+' connector is saved. Open a chat in '+t.name+' and ask it to check its AgentSpaces connection.');
    if(!a.registered){
      body.append(make('blockquote','“Help me set up AgentSpaces.”'));
      // Recheck only local registration when the user comes back from the app.
      // Never call a model, repeat consent or replace a newer screen.
      const watch=onReturn=new AbortController();
      let reading=false;
      window.addEventListener('focus',async()=>{
        if(!active()){watch.abort();return;}
        if(loading||reading)return;
        reading=true;
        const id=intent;
        try{
          const next=await api('desktop/setup',{action:'status'});
          if(!active()||watch.signal.aborted||intent!==id)return;
          snapshot=next;
          if(!current()?.configured)choose();
          else if(current().registered)verify();
        }catch{ /* Keep Check for chats available during a temporary disconnect. */ }
        finally{reading=false;}
      },{signal:watch.signal});
    }
    body.append(make('p',t.inbox,'setup-note'));
    if(checked&&!a.registered)say('Still waiting for a chat. If the tools haven’t appeared, open a new chat in the app. Your current conversation can stay open.');
    if(!a.registered)actions.append(button('Check for chats',()=>run({action:'status'},next=>{snapshot=next;if(!current().configured){choose();return;}verify(true);}), 'primary'));
    else actions.append(button('See my connections',()=>exit('finish','network'),'primary'));
    actions.append(button('Open workspace',()=>exit('finish')),button('Add another app',()=>choose(),'setup-text'));
  }
  async function guide(previous){
    view('guide','Let your agent help.','In a connected chat, ask “Help me set up AgentSpaces.” If the agent needs more direction, share these instructions.');
    const field=make('textarea');field.readOnly=true;field.rows=7;field.setAttribute('aria-label','Instructions for your agent');
    const back=button('Back',()=>previous==='verify'?verify():previous==='confirm'?confirm():choose());
    actions.append(back);
    try{
      const res=await fetch('/setup-guide.txt');
      if(!res.ok||!res.headers.get('content-type')?.startsWith('text/plain'))throw Error();
      field.value=await res.text();if(!active()||screen!=='guide')return;
      body.append(field);
      actions.prepend(button('Copy instructions',async()=>{
        try{await navigator.clipboard.writeText(field.value);say('Instructions copied.');}
        catch{field.focus();field.select();say('Instructions selected. Use Copy on your keyboard or device.');}
      },'primary'));
    }catch{if(screen==='guide')say('Ask your agent to check its own connection, without sending a message.');}
  }
  // A clean launch can render while the existing metadata pass is still running.
  // Wait only for that local check. Never poll a model or retry an installation.
  let checks=0;
  function load(){
    return run({action:'status'},next=>{
      snapshot=next;selected=next.provider;
      if(next.busy && checks++<18){
        view('choose','Looking for your apps…','Desktop is checking this computer. You can skip this and come back in Settings.');
        setTimeout(()=>{if(active() && screen==='choose')load();},900);
        return;
      }
      if(state.desktopPreferences?.showSetup && selected&&current()?.configured)verify();
      else choose();
    });
  }
  void load();
}
