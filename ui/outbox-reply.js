// A download prepared by a human. No file handle, provider, upload or send path.
export function makeReply({name,subject,body,day,number,language}){
 if(!/^[a-zA-Z0-9._-]{1,240}\.md$/i.test(name)||!name.endsWith(name.trim())||
    !/^[a-zA-Z0-9_-]{1,60}$/.test(subject)||!/^\d{2}$/.test(number)||!/^\d{4}-\d\d-\d\d$/.test(day)||
    !Number.isFinite(Date.parse(day))||!new Date(day).toISOString().startsWith(day)||
    !['lv','en'].includes(language)||!body.trim()||body.length>10000)
   throw Error('Check the original filename, two-digit sequence, date and short topic. Use letters, numbers, underscores and hyphens in the topic.');
 const header=language==='lv'?['Statuss: jauns','Atbilde uz: '+name,'Termiņš: -']:['Status: new','Reply to: '+name,'Deadline: -'];
 return {filename:day+'_'+number+'_'+subject+'.md',text:header.join('\n')+'\n\n'+body.trim()+'\n'};
}
export function replyComposer(box,{name}){
 if(box.querySelector('textarea')?.value&&!window.confirm('Replace your current unsaved reply draft?'))return;
 box.hidden=false;
 box.innerHTML='<h2>Prepare a reply</h2><p class="eco-parent"></p><p>Save a local draft. Review its contents and check the next free sequence in your outbox before moving it into the shared folder. A download does not confirm delivery.</p><form><div class="eco-line"><label>Header language<select name="language"><option value="en">English</option><option value="lv">Latviešu</option></select></label><label>Date<input type="date" name="day" required></label><label>Sequence<input name="number" maxlength="2" placeholder="01" pattern="[0-9]{2}" required></label><label>Short topic<input name="subject" maxlength="60" placeholder="review-answer" required></label></div><label>Reply<textarea name="body" rows="5" maxlength="10000" required></textarea></label><pre></pre><div class="eco-line"><button class="eco-primary">Download reply draft</button><button type="button">Cancel</button></div></form><p role="status"></p>';
 box.querySelector('.eco-parent').textContent='Replying to '+name;
 const f=box.querySelector('form'),preview=box.querySelector('pre'),alert=box.querySelector('[role=status]');
 const now=new Date();f.elements.day.value=new Date(+now-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
 const data=()=>makeReply({name,...Object.fromEntries(new FormData(f))});
 f.oninput=()=>{alert.textContent='';try{const x=data();preview.textContent=x.filename+'\n\n'+x.text}catch{preview.textContent=''}};
 f.onsubmit=e=>{
   e.preventDefault();
   try{
     const x=data(),a=document.createElement('a');a.href=URL.createObjectURL(new Blob([x.text],{type:'text/markdown;charset=utf-8'}));
     a.download=x.filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
     alert.textContent='Download requested. No message was sent.';
   }catch(e){alert.textContent=e.message}
 };
 f.querySelector('[type=button]').onclick=()=>{box.replaceChildren();box.hidden=true};
 box.scrollIntoView({block:'start'});f.elements.number.focus();
}
