import {finitePrice, nowNY, shift, tick} from '../js/strategy-f-engine.mjs';

const status=(value)=>({status:value});
const minute=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
const stamp=(d,m)=>d+' '+String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
export function parseMinutes(j,symbol){
  const r=j?.chart?.result?.[0], meta=r?.meta,q=r?.indicators?.quote?.[0];
  if(meta?.symbol!==symbol||meta.currency!=='USD'||meta.exchangeTimezoneName!=='America/New_York'||meta.dataGranularity!=='1m'||!Array.isArray(r.timestamp)||!q)throw Error('Minutes non vérifiées : '+symbol);
  const bars=new Map();
  // The formatter is shared across bars and requests.
  const format=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',dateStyle:'short',timeStyle:'short',hourCycle:'h23'});
  for(const [i,t] of r.timestamp.entries()){
    if(!Number.isSafeInteger(t)||t%60!==0)continue;
    const id=format.format(new Date(t*1000));
    const [open,high,low]=['open','high','low'].map(k=>q[k]?.[i]);
    if(bars.has(id)){bars.set(id,null);continue;}
    if([open,high,low].every(finitePrice)&&low<=open&&open<=high)bars.set(id,{open:+open.toFixed(4),high:+high.toFixed(4),low:+low.toFixed(4)});
  }
  return bars;
}

export function simulate(plan,asOf,bars,actions=[]){
  if(!plan.signal)return status('no_signal');
  if(plan.corporate_action||actions.some(x=>x.d>=plan.trade_date&&x.d<=plan.exit.d))return status('corporate_action');
  if(plan.trade_date>asOf)return status('pending');
  const get=(d,m)=>bars?.get(stamp(d,m));
  const start=minute('09:35'), stop=minute(plan.cutoff);
  const mom=plan.signal.startsWith('MOM');
  const opening=get(plan.trade_date,minute('09:30'))?.open;
  const trigger=mom?plan.limit:finitePrice(opening)?tick(opening*1.03,true):null;
  if(!finitePrice(trigger))return status('unavailable');
  let entry=null;
  for(let m=start;m<stop;m++){
    const b=get(plan.trade_date,m);
    if(!b)return status('unavailable');
    if(mom){
      if(b.open<=trigger){entry=b.open;break;}
      if(b.low<=trigger){entry=trigger;break;}
    }else{
      if(b.open>=trigger){entry=b.open;break;}
      if(b.high>=trigger){entry=trigger;break;}
    }
  }
  if(entry===null)return status('unfilled');
  if(plan.exit.d>asOf)return status('pending');
  const exit=get(plan.exit.d,minute(plan.exit.t))?.open;
  if(!finitePrice(exit))return status('unavailable');
  return {status:'closed',entry,exit,return_pct:exit/entry-1};
}

export async function fetchMinutes(requests,asOf,fetchData=fetch){
  const market={SOXL:new Map(),SOXS:new Map()}, today=nowNY().d;
  for(const [symbol,days] of Object.entries(requests)){
    const sorted=[...days].filter(d=>d>=shift(today,-29)&&d<=asOf).sort();
    const batches=[];
    while(sorted.length){
      const first=sorted.shift(), lastAllowed=shift(first,6);
      let last=first;
      while(sorted.length&&sorted[0]<=lastAllowed)last=sorted.shift();
      batches.push([first,shift(last,1)]);
    }
    // A failed minute request must not suppress an independently verified daily signal.
    for(const [first,end] of batches){
      try{
        const epoch=d=>Date.parse(d+'T00:00Z')/1000;
        const query='?period1='+epoch(first)+'&period2='+epoch(end)+'&interval=1m&includePrePost=false';
        const response=await fetchData('https://query1.finance.yahoo.com/v8/finance/chart/'+symbol+query,{
          headers:{Accept:'application/json','User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(8000)
        });
        if(!response.ok)throw Error('HTTP '+response.status);
        for(const [key,bar] of parseMinutes(await response.json(),symbol))market[symbol].set(key,bar);
      }catch(e){console.warn('Minutes '+symbol+' '+first+' à '+end+' : '+e.message);}
    }
  }
  return market;
}
