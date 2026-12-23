// Reservations live on the original Ask / handoff attempt. One durable
// Store.save commits the duplicate fence and the allowance before any call.
// Only live objects can be pending. A recovered reservation is uncertain.
import {isDirectApi} from './api-answer.mjs';

const maximum={dailyCalls:10_000,dailyPaidCalls:10_000,dailyOutputTokens:20_000_000};
const defaults={dailyCalls:null,dailyPaidCalls:null,dailyOutputTokens:null};
const live=new WeakSet();
const dayMs=86_400_000;
const count=n=>Number.isSafeInteger(n)&&n>=0;
const dollars=n=>Number.isFinite(n)&&n>=0;
const dayStart=time=>Math.floor(time/dayMs)*dayMs;
const paid=provider=>isDirectApi(provider)||provider==='claude';

function validate(settings){
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||!Object.keys(settings).length)
    throw Error('Choose at least one usage limit.');
  for(const [key,value] of Object.entries(settings)){
    if(!Object.hasOwn(maximum,key))throw Error('Unknown usage limit.');
    if(value!==null&&(!count(value)||value>maximum[key]))
      throw Error(key+' must be a whole number from 0 to '+maximum[key]+', or null for unlimited.');
  }
}
function settingsFor(store){
  const saved=store.data.usageLimits;
  if(saved===undefined)return {...defaults};
  try{validate(saved);return {...defaults,...saved};}
  catch{return {dailyCalls:0,dailyPaidCalls:0,dailyOutputTokens:0};}
}
function persist(store,object,key,value){
  if(store.batching)throw Error('Usage reservations require an immediate durable save.');
  const prior=object[key];
  object[key]=value;
  try{store.save();}
  catch(error){
    if(prior===undefined)delete object[key];else object[key]=prior;
    throw error;
  }
}
export function changeUsageControls(engine,patch){
  validate(patch);
  const settings={...settingsFor(engine.store),...patch};
  persist(engine.store,engine.store.data,'usageLimits',settings);
  return usageControls(engine);
}

// Keep only verified numeric metrics. Invalid or partial reports never buy
// back an allowance. Subscription tokens are not a dollar price.
function metrics(usage){
  const {inputTokens,outputTokens,costUsd}=usage??{};
  const known=usage?.known===true&&count(inputTokens)&&count(outputTokens)&&count(inputTokens+outputTokens);
  return {...(known?{inputTokens,outputTokens}:{}),...(dollars(costUsd)?{costUsd}:{})};
}
export function usageControls(engine){
  const start=dayStart(engine.clock()),data=engine.store.data;
  const settings=settingsFor(engine.store);
  const result={settings,day:new Date(start).toISOString().slice(0,10),resetsAt:start+dayMs,
    calls:0,paidCalls:0,pending:0,uncertain:0,knownUsageCalls:0,unknownUsageCalls:0,
    inputTokens:0,outputTokens:0,reservedOutputTokens:0,reportedCostUsd:null,reservedCostUsd:null,
    unknownCostCalls:0,unpricedCalls:0,
    scope:'Desktop Ask and review steps admitted today (UTC). API calls include direct APIs and Claude API-mode Ask. Other native billing may vary. Unknown output holds the requested maximum. Cost reservations use explicit API caps only. Excludes peer wakes and independent native work.'};
  function add(row,review){
    const entry=row.allowance;
    const at=entry?.at??(review?row.at:Date.parse(row.at));
    if(!(at>=start&&at<result.resetsAt))return;
    if(review?row.status==='not-sent':row.state==='failed-before-dispatch'||row.result?.fixture||row.dispatchCounted===false)return;
    result.calls++;
    // Legacy receipts may have been redacted before upgrade. Keep a place
    // for a possible API call and the old largest output offer in that case.
    if(entry?.paid??(!review&&(!row.result?.provider||paid(row.result.provider))))result.paidCalls++;
    const pending=live.has(row);
    if(pending)result.pending++;
    else if(review?row.status!=='returned':row.state==='uncertain')result.uncertain++;
    const usage=entry??metrics(row.result?.usage);
    if(count(usage.inputTokens)&&count(usage.outputTokens)){
      result.inputTokens+=usage.inputTokens;result.outputTokens+=usage.outputTokens;
      result.knownUsageCalls++;
    }else{
      if(!pending)result.unknownUsageCalls++;
      result.reservedOutputTokens+=entry?.maxOutputTokens??(review?1000:2000);
    }
    if(dollars(usage.costUsd))result.reportedCostUsd=(result.reportedCostUsd??0)+usage.costUsd;
    else {
      result.unknownCostCalls++;
      if(dollars(entry?.maxCostUsd))result.reservedCostUsd=(result.reservedCostUsd??0)+entry.maxCostUsd;
      else result.unpricedCalls++;
    }
  }
  for(const row of Object.values(data.askReceipts??{}))add(row,false);
  for(const row of Object.values(data.handoffAttempts??{}))add(row,true);
  const remaining=(key,used)=>settings[key]===null?null:Math.max(0,settings[key]-used);
  result.remaining={dailyCalls:remaining('dailyCalls',result.calls),
    dailyPaidCalls:remaining('dailyPaidCalls',result.paidCalls),
    dailyOutputTokens:remaining('dailyOutputTokens',result.outputTokens+result.reservedOutputTokens)};
  return result;
}
function admit(engine,entry,alreadyReserved){
  const totals=usageControls(engine);
  const extra=alreadyReserved?0:1;
  for(const [key,used,label] of [
    ['dailyCalls',totals.calls+extra,'daily call'],
    ['dailyPaidCalls',entry.paid?totals.paidCalls+extra:0,'daily API call'],
    ['dailyOutputTokens',totals.outputTokens+totals.reservedOutputTokens+extra*entry.maxOutputTokens,'daily output token'],
  ]){
    const limit=totals.settings[key];
    if(limit!==null&&used>limit)
      throw Object.assign(Error('Not sent. The '+label+' limit would be exceeded. Adjust usage limits or wait until 00:00 UTC.'),{uncertainOutcome:false});
  }
}
export function reserveAnswer(engine,{rows,key,receipt,provider,budget,review=false}){
  const entry={at:engine.clock(),paid:!review&&paid(provider),maxOutputTokens:budget.maxOutputTokens};
  if(!review&&provider==='claude'&&dollars(budget.maxCostUsd)&&budget.maxCostUsd>0&&budget.maxCostUsd<=5)
    entry.maxCostUsd=budget.maxCostUsd;
  admit(engine,entry,false);
  receipt.allowance=entry;
  persist(engine.store,rows,key,receipt);
  live.add(receipt);
  let dispatched=false;
  return {
    beforeDispatch(){
      if(dispatched||!live.has(receipt))throw Error('This call has already been admitted.');
      // Preflight can cross midnight or a preference change. Recheck only
      // before dispatch. Never interrupt a native turn already in progress.
      const at=engine.clock(),sameDay=dayStart(at)===dayStart(entry.at);
      admit(engine,entry,sameDay);
      if(!sameDay)persist(engine.store,entry,'at',at);
      dispatched=true;
    },
    observe(usage){Object.assign(entry,metrics(usage));},
    finish(){live.delete(receipt);},
  };
}
