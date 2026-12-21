// Reads and writes only when the owner opens the inbox or chooses a named action.
export function returnInbox({el,btn,labelled,call,workId,active}){
  const view=el('details'), heading=el('summary','Review returned answers'), body=el('div'), status=el('p');
  status.setAttribute('role','status');view.append(heading,el('p','Keep the answer, its evidence and your decision with the question. Saving or reviewing an answer never closes the work item.'),body,status);
  let ticket=0, busy=false,focusId='';
  const live=n=>active()&&view.open&&ticket===n;
  const field=(title,max)=>{const input=el('textarea');input.rows=2;input.maxLength=max;return {input,label:labelled(title,input)};};
  async function load(){
    const n=++ticket;if(!view.open)return;
    body.replaceChildren();status.textContent='Checking the board…';
    try{const {requests,partial,destinations={},connectClaude=false,antigravityDevices=[]}=await call('returns',{workId});if(!live(n))return;
      status.textContent=partial?'Partial coverage. Some reports may be outside the current window.':'';
      if(!requests.length)body.append(el('p','No tracked handoffs are visible. Enter a question in the preview and choose Save tracked handoff.'));
      for(const r of requests){
        const card=el('details',null,'roundtrip-record');card.open=r.id===focusId||requests.length===1;
        card.append(el('summary',r.question+' · '+r.replies.length+' '+(r.replies.length===1?'answer':'answers')));
        const original=el('details'), saved=el('pre',r.text);
        original.append(el('summary','Original handoff and evidence'),saved);card.append(original);
        const instructions=el('details'),packet=el('pre');
        const template={format:'agentspaces.reply.v1',requestId:r.id,answer:'Your finding',evidence:'Exact source or test reference',disputes:'What is unresolved'};
        packet.textContent=r.text+'\nHandoff reference · '+r.id+'\nWork item · '+workId+'\nReturn the answer with evidence and unresolved disagreements. If you already hold this exact work item and have report access, publish a JSON report named handoff-reply.json on it with this shape. Otherwise return the answer to the owner.\n'+JSON.stringify(template,null,2);
        instructions.append(el('summary','Take this request to another tool'),packet,btn('Copy request and return reference',async()=>{try{await navigator.clipboard.writeText(packet.textContent);if(live(n))status.textContent='Copied. No message was sent.';}catch{if(live(n))status.textContent='Clipboard unavailable. Select the request text to copy it.';}}));card.append(instructions);
        if(!r.recipientId&&!r.stale){
          const send=el('fieldset'),provider=el('select'),prior=el('select');
          const opt=(v,t)=>{const x=el('option',t);x.value=v;return x;};
          provider.append(opt('codex',destinations.codex&&destinations.codex!=='local'?'Codex on '+destinations.codex:'Codex'),opt('claude',destinations.claude?'Claude Code on '+destinations.claude:'Claude Code'),opt('both','Both Codex and Claude Code'),opt('critique','Draft, challenge and revise'));
          prior.append(opt('','Saved handoff only'));
          for(const a of r.replies.filter(a=>!a.superseded&&a.origin==='Native provider answer'))prior.append(opt(a.id,'Also include '+a.source+' · '+a.answer.slice(0,70)));
          const note=el('p','Requests one answer per selected provider using your native logins. Sends the saved handoff and the one answer you select. Existing chats keep working.');
          const plainNote=note.textContent;
          provider.onchange=()=>{
            const cycle=provider.value==='critique';prior.disabled=cycle;
            if(cycle)prior.value='';
            note.textContent=cycle?'Up to 3 model turns. Codex on '+(destinations.codex||'this device')+' drafts, Claude on '+(destinations.claude||'this device')+' challenges it, then Codex revises. Both receive the handoff. Claude sees the draft and Codex sees both answers. Existing drafts are reused. Provider charges may apply.':plainNote;
            button.textContent=cycle?'Share with both and run review':'Send for review';
          };
          async function submit(selection,connect=false){
            if(busy||!live(n))return;busy=true;button.disabled=true;
            status.textContent=connect?'Complete the Claude sign-in on '+destinations.claude+'. Your review will continue automatically.':'Requesting the selected answers…';
            const a=r.replies.find(x=>x.id===prior.value);
            try{
              if(selection==='critique'){
                try{
                  await call('send-review',{workId,requestId:r.id,provider:'codex',cycle:'critique',sourceHash:r.sourceHash,confirm:true,destination:destinations.codex,critiqueDestination:destinations.claude});
                  if(live(n)){focusId=r.id;await load();if(active())status.textContent='Draft, critique and revision saved for your decision.';}
                }catch(e){if(live(n)){focusId=r.id;await load();if(active())status.textContent=e.message+' Check saved answers before retrying.';}}
                return;
              }
              const outcomes=await Promise.all((selection==='both'?['codex','claude']:[selection]).map(async provider=>{
                try{const result=await call('send-review',{workId,requestId:r.id,provider,...(destinations[provider]?{destination:destinations[provider]}:{}),...(connect?{connect:true}:{}),confirm:true,...(a?{priorId:a.id,priorHash:a.hash}:{})});return provider+' · '+(result.duplicate?'Answer already saved':'Answer saved');}
                catch(err){return provider+' · '+(err.message||'Outcome unavailable. Check before retrying.');}
              }));
              if(!live(n))return;focusId=r.id;await load();if(active())status.textContent=outcomes.join(' | ');
            }finally{busy=false;button.disabled=false;}
          }
          const button=btn('Send for review',()=>submit(provider.value));
          send.append(el('legend','Request a native review'),labelled('Answering service',provider),labelled('Send with the handoff',prior),note,button);
          if(connectClaude&&r.attempts?.some(a=>a.provider==='claude'&&a.status==='not-sent'))send.append(btn('Connect Claude and send',()=>submit('claude',true)));
          for(const a of r.attempts??[])send.append(el('small',a.provider+' · '+({returned:'Answer saved',pending:'Submitted or in progress. Check before retrying.',uncertain:'Unconfirmed. No automatic retry.','not-sent':'Not sent'}[a.status]??'Unknown')));
          if(antigravityDevices.length){
            const target=el('select');for(const d of antigravityDevices)target.append(opt(d.id,(d.clientName||'Antigravity')+' · '+d.label));
            const change=async revoke=>{if(busy||!live(n))return;busy=true;try{await call('antigravity-share',{workId,requestId:r.id,deviceId:target.value,...(revoke?{revoke:true}:{confirm:true})});status.textContent=revoke?'Access withdrawn.':'Available to the paired client for 24 hours. No chat was woken.';}catch(e){status.textContent=e.message;}finally{busy=false;}};
            send.append(labelled('Paired review client',target),el('p','Chats using this connector can read this saved handoff and return one answer. Only share content intended for those chats.'),btn('Share with selected client',()=>change(false)),btn('Withdraw client access',()=>change(true)));
          }
          card.append(send);
        }
        if(r.stale)card.append(el('p','The work record has changed since this question was saved. Compare the original handoff with the current work item before deciding.','roundtrip-warning'));
        if(r.stale&&r.currentText){
          const comparison=el('details');comparison.append(el('summary','Compare original with current work'));
          for(const [title,text] of [['Original selection',r.text],['The same selection today',r.currentText]])comparison.append(el('h4',title),el('pre',text));
          card.append(comparison);
        }
        async function change(op,data){
          if(busy||!live(n))return;
          busy=true;
          try{await call(op,{workId,requestId:r.id,...data});if(!live(n))return;focusId=r.id;await load();if(active())status.textContent=op==='reply'?'Answer saved for review.':'Decision recorded. Work item status is unchanged.';}
          catch(err){if(live(n))status.textContent=err.message||'The board could not confirm this action. Refresh before retrying.';}
          finally{busy=false;}
        }
        for(const a of r.replies){
          const row=el('article',null,'roundtrip-answer');row.append(el('h4',a.source+(a.stage?' · '+a.stage:'')),el('small',a.origin+(a.usage?.known?' · '+a.usage.totalTokens+' tokens':'')+' · '+(a.decision?'Reviewed':'Awaiting owner review')),el('p',a.answer));
          row.append(el('strong','Evidence'),el('p',a.evidence||'None supplied.'),el('strong','Unresolved disagreements'),el('p',a.disputes||'None reported.'));
          if(a.decision){row.append(el('p',(a.decision.outcome==='accept'?'Answer accepted':'Changes requested')+' · '+a.decision.reason));}
          else if(a.superseded){row.append(el('p','A newer source report is available. Review its current version.'));}
          else{
            const reason=field('Review reason',1000),ack=el('input');ack.type='checkbox';
            if(r.stale)row.append(labelled('I compared the changed work record',ack));
            row.append(reason.label);
            for(const [outcome,title] of [['accept','Accept answer'],['changes','Request changes']]){
              row.append(btn(title,()=>{if(!reason.input.value.trim()){reason.input.focus();status.textContent='Explain your decision first.';return;}return change('decide',{replyId:a.id,replyHash:a.hash,sourceHash:r.currentHash,acknowledgeChange:ack.checked,outcome,reason:reason.input.value});}));
            }
          }
          card.append(row);
        }
        const form=el('details');form.append(el('summary','Paste a returned answer'));
        const source=el('input');source.maxLength=180;const answer=field('Returned answer',6000),evidence=field('Evidence for the answer',2600),disputes=field('Unresolved points',1800);
        form.append(el('p','This records your attribution. The other provider’s identity is not verified.'),labelled('Reported source',source),answer.label,evidence.label,disputes.label,btn('Save returned answer',()=>change('reply',{source:source.value,answer:answer.input.value,evidence:evidence.input.value,disputes:disputes.input.value})));
        card.append(form);body.append(card);
      }
      body.append(btn('Refresh returned answers',load));
    }catch{if(live(n)){body.replaceChildren(btn('Retry reading handoffs',load));status.textContent='Cannot read returns in this scope.';}}
  }
  view.ontoggle=()=>{if(view.open)load();else{++ticket;body.replaceChildren();}};
  return {view,show(id){focusId=id;if(view.open)return load();view.open=true;}};
}
