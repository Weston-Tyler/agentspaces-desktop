// Pure preview. Only the reviewed fields are submitted to the existing board.
export function previewNote(note) {
  const tasks = [], remaining = [], labels = { approach: [], next: [] }, seen = new Set();
  for (const [index, raw] of note.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const label = /^(approach|next):\s*(.+)$/i.exec(line);
    if (label) { labels[label[1].toLowerCase()].push({index,line,value:label[2].trim()}); continue; }
    const task = /^(?:[-*•]\s+|\d+[.)]\s+|(?:task|todo|action):\s*)(?:\[ \]\s*)?(.+)$/i.exec(line);
    const title = task?.[1]?.trim();
    if (!title || /^\[[xX]\]/.test(title) || title.length > 240) { remaining.push({index,line}); continue; }
    if (!seen.has(title.toLowerCase())) { tasks.push(title); seen.add(title.toLowerCase()); }
  }
  const value = (key,max) => {
    const list = labels[key];
    if (list.length === 1 && list[0].value.length <= max) return list[0].value;
    remaining.push(...list); return '';
  };
  const approach=value('approach',1500), next=value('next',800);
  return { tasks, remaining:remaining.sort((a,b)=>a.index-b.index).map(x=>x.line), approach, next };
}

export function captureNote({element,field,add,approach,next,existing}) {
  const section=element('details');section.className='checkpoint-capture';
  section.append(element('summary','Capture commitments from a conversation note'),
    element('p','Paste a shareable note. Bullets, numbered lines and Task labels become suggestions. Use Approach or Next followed by a colon for context. Nothing leaves this page until you save the reviewed fields.'));
  const note=field(section,'note','Conversation note',true,false);note.maxLength=16000;
  const preview=element('button','Preview commitments');preview.type='button';
  const result=element('p');result.setAttribute('role','status');
  const leftover=element('pre');leftover.style.whiteSpace='pre-wrap';
  preview.onclick=()=>{
    const d=previewNote(note.value);
    const titles=add.value.split(/\r?\n/).map(t=>t.trim()).filter(Boolean);
    const seen=new Set([...titles,...existing].map(t=>t.toLowerCase()));
    const fresh=d.tasks.filter(t=>!seen.has(t.toLowerCase()));
    const manual=[...d.remaining];
    for(const [box,text] of [[approach,d.approach],[next,d.next]])if(text){
      if(!box.value.trim())box.value=text;
      else if(box.value.trim()!==text)manual.push(text);
    }
    add.value=[...titles,...fresh].join('\n');
    result.textContent=fresh.length+' new suggestion(s) added to the editable fields below. '+manual.length+' line(s) need manual review. Remove anything you did not agree to before saving.';
    leftover.textContent=manual.join('\n');
  };
  section.append(preview,result,leftover);return section;
}

// Browser-only bookmark. The board still rechecks access and supplies every row.
export function reviewCursor(storage,entryId,now=Date.now()) {
  const key='as.checkpoint.review.'+entryId;
  return {
    read(revision) {
      try {
        const data=JSON.parse(storage?.getItem(key)??'null');
        if(data?.until>now && Number.isSafeInteger(data.r) && data.r>0 && data.r<=revision)return data.r;
        storage?.removeItem(key);
      } catch { /* Private browsing and unavailable storage are supported. */ }
      return 0;
    },
    mark(revision,expiresAt) {
      try { if(!storage)return false;
        storage.setItem(key,JSON.stringify({r:revision,until:Math.min(expiresAt,now+30*86400000)}));return true;
      } catch {return false;}
    }
  };
}
