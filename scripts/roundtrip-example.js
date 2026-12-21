// In-memory demonstration only. The Desktop app uses its authenticated signed work board.
function exampleBoard(record){
  const requests=[];
  return async (op,input)=>{
    if(op==='returns')return {requests:structuredClone(requests),partial:false};
    if(op==='track'){
      const text=handoff(record,input.draft);
      if(text!==input.expected)throw Error('Example draft changed');
      let r=requests.find(x=>x.text===text);
      if(!r){r={text,id:'demo-request-'+(requests.length+1),currentHash:'demo-work',stale:false,question:input.draft.question,replies:[]};requests.unshift(r);}
      return {entryId:r.id};
    }
    const r=requests.find(x=>x.id===input.requestId);if(!r)throw Error('Choose an example request.');
    if(op==='reply'){
      if(!input.source.trim()||!input.answer.trim())throw Error('Enter a source and an answer.');
      const existing=r.replies.find(a=>['source','answer','evidence','disputes'].every(k=>a[k]===input[k]));
      if(!existing){r.replies.push({id:'demo-reply-'+r.replies.length,hash:'demo-digest',origin:'Owner-entered',source:input.source,answer:input.answer,evidence:input.evidence,disputes:input.disputes,decision:null});}
    }else if(op==='decide'){
      const a=r.replies.find(x=>x.id===input.replyId);if(!a||!input.reason.trim())throw Error('Choose an answer and a review reason.');
      a.decision={outcome:input.outcome,reason:input.reason};
    }else throw Error('Unsupported example action');
  };
}
