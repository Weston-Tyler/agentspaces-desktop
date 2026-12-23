// Navigation operates on the existing page buttons. It never calls a provider.
const byId = id => document.getElementById(id);
const rail=byId("navigation"),toggle=byId("nav-open"),shade=byId("nav-shade");
const jump=byId("jump"),field=byId("jump-query"),items=byId("jump-items");
const narrow=matchMedia("(max-width: 900px)");
// Navigation hints are cosmetic. The connection enforces the route allowlist.
export const remoteViewer=navigator.userAgent.includes("AgentSpacesRemote/1");
const linkedPages=new Set(["home","coordinator","digest","discussions","board","decisions","workspace","activity"]);
export const availableHere=page=>!remoteViewer||linkedPages.has(page);
const destinations=[...rail.querySelectorAll("button[data-page]")].filter(button=>{
 if(availableHere(button.dataset.page))return true;
 button.remove();
 return false;
});
const shortcuts={setup:"first run install onboarding agent help",board:"tasks projects",machines:"schedule queue",decisions:"inbox approvals",workspace:"map",network:"apps providers wake",discover:"chats search",partners:"business companies shared folders",usage:"costs spending",digest:"messages",native:"terminal",home:"questions"};
let current;
function navigation(open=false) {
 const visible=narrow.matches && open;
 rail.classList.toggle("shown",visible);
 rail.inert=narrow.matches&&!visible;
 shade.hidden=!visible;
 document.querySelector("main").inert=visible;
 toggle.setAttribute("aria-expanded",String(visible));
 if(visible)byId("jump-open").focus();
}
narrow.addEventListener("change",()=>navigation());
toggle.onclick=()=>navigation(true);
shade.onclick=()=>{navigation();toggle.focus()};
rail.addEventListener("keydown",event=>{
 if(!narrow.matches||!rail.classList.contains("shown"))return;
 if(event.key==="Escape"){navigation();toggle.focus()}
 if(event.key==="Tab"){
   const buttons=[...rail.querySelectorAll("a,button,summary")].filter(b=>b.getClientRects().length);
   if(event.shiftKey&&buttons[0]===document.activeElement){event.preventDefault();buttons.at(-1).focus()}
   else if(!event.shiftKey&&buttons.at(-1)===document.activeElement){event.preventDefault();buttons[0].focus()}
 }
});
function search(){
 const q=field.value.trim().toLowerCase();
 items.replaceChildren();
 for(const b of destinations){
   if(!(b.textContent+" "+(shortcuts[b.dataset.page]??"")).toLowerCase().includes(q))continue;
   const result=b.cloneNode(true);
   result.removeAttribute("data-page");
   result.onclick=()=>{jump.close();b.click()};
   items.append(result);
 }
 if(!items.childElementCount)items.textContent="No matching page. Try a different word.";
}
function show(){
 if(document.querySelector("dialog[open]"))return;
 field.value="";search();jump.showModal();field.focus();
}
field.oninput=search;
byId("jump-open").onclick=show;
byId("jump-close").onclick=()=>jump.close();
jump.addEventListener("keydown",event=>{
 const buttons=[...items.querySelectorAll("button")];
 const i=buttons.indexOf(document.activeElement);
 if(event.key==="Enter"&&i===-1&&document.activeElement===field){event.preventDefault();buttons[0]?.click()}
 if(event.key==="ArrowDown"||event.key==="ArrowUp"){
  event.preventDefault();const next=i+(event.key==="ArrowUp"?-1:1);
  if(next>=buttons.length||next===-1)field.focus();else buttons.at(next===-2?-1:next)?.focus();
 }
});
const mac=/Mac|iPhone|iPad/.test(navigator.platform);
if(mac)rail.querySelector("kbd").textContent="⌘ K";
document.addEventListener("keydown",event=>{
 if(event.key.toLowerCase()!=="k"||!(mac?event.metaKey:event.ctrlKey)||event.altKey||event.shiftKey||event.isComposing||event.defaultPrevented)return;
 if(event.target.closest("input,textarea,select,[contenteditable],.xterm,dialog"))return;
 event.preventDefault();show();
});
export function syncShell(page) {
 const changing=current!==page;
 if(changing||rail.classList.contains("shown"))navigation();
 document.body.dataset.view=page;
 for(const button of destinations){
  if(button.dataset.page===page){
    button.setAttribute("aria-current","page");
    const details=button.closest("details");if(details)details.open=true;
  }else button.removeAttribute("aria-current");
 }
 if(changing&&current)window.scrollTo(0,0);
 current=page;
}
