const limits=[
  ['dailyCalls','All calls',10000],
  ['dailyPaidCalls','API calls',10000],
  ['dailyOutputTokens','Output tokens',20000000],
];
const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:5}).format(n);
function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
export function mountLimits(root,data,api,onSaved){
  if(!data)return;
  root.setAttribute('aria-label','Daily model limits');
  root.className='card spend-panel';
  const intro=el('div',null,'spend-lead');
  const title=el('div');
  title.append(el('h2','Daily model limits'),el('p','For Ask and each step of a review. Resets at midnight UTC.'));
  intro.append(title,el('span',data.day+' UTC','spend-day'));
  const form=el('form'),grid=el('div',null,'spend-grid');
  const fields=new Map();
  for(const [key,name,max] of limits){
    const wrap=el('div'),input=el('input'),label=el('label',name),meter=el('progress'),line=el('p');
    label.htmlFor=input.id='limit-'+key;
    input.type='number';input.inputMode='numeric';input.placeholder='Unlimited';input.max=max;input.min=0;input.step=1;
    input.setAttribute('aria-describedby',line.id='used-'+key);
    meter.setAttribute('aria-label',name+' used');
    wrap.append(label,input,meter,line);grid.append(wrap);
    fields.set(key,{input,meter,line});
  }
  const costs=el('p',null,'spend-cost'),pending=el('p'),status=el('span');
  status.setAttribute('role','status');
  const detail=el('details');
  detail.append(el('summary','What counts toward these limits?'),el('p',data.scope),el('p',
    'These limits control new requests on this companion. They cannot stop a running turn or cap a provider bill. Configure automatic notifications separately in Connections.'));
  const save=el('button','Save limits'),footer=el('div',null,'spend-footer');
  save.type='submit';footer.append(save,status);
  form.append(grid,el('p','Enter 0 to pause new requests in that category. Leave a field blank for unlimited use.'),footer);
  root.replaceChildren(intro,form,costs,pending,detail);
  function render(){
    const used={dailyCalls:data.calls,dailyPaidCalls:data.paidCalls,dailyOutputTokens:data.outputTokens+data.reservedOutputTokens};
    for(const [key,{input,meter,line}] of fields){
      const limit=data.settings[key];
      input.value=limit??'';meter.hidden=limit===null;
      meter.max=Math.max(1,limit??0);meter.value=limit===0?1:used[key];
      const remaining=data.remaining[key];
      line.textContent=used[key].toLocaleString()+' used or held'+(remaining===null?'':limit===0?' · Paused':' · '+remaining.toLocaleString()+' left');
    }
    costs.textContent=(data.reportedCostUsd===null?'No cost reported':money(data.reportedCostUsd)+' reported')+
      (data.unknownCostCalls?' · '+data.unknownCostCalls+' without a reported price':'')+
      (data.reservedCostUsd==null?'':' · '+money(data.reservedCostUsd)+' reserved from explicit API limits');
    pending.textContent=data.pending+' pending · '+data.uncertain+' uncertain · '+data.reservedOutputTokens.toLocaleString()+' output tokens held for pending or unknown usage';
  }
  form.onsubmit=async event=>{
    event.preventDefault();save.disabled=true;status.textContent='';
    for(const {input} of fields.values())input.disabled=true;
    try{
      const settings=Object.fromEntries([...fields].map(([k,{input}])=>[k,input.value===''?null:input.valueAsNumber]));
      data=await api('usage/limits',{settings,expected:data.settings});
      onSaved(data);render();status.textContent='Daily limits saved.';
    }catch(e){status.textContent=e.message;}
    finally{save.disabled=false;for(const {input} of fields.values())input.disabled=false;}
  };
  render();
}
