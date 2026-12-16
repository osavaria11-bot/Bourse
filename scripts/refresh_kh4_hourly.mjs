import {readFile} from 'node:fs/promises';
import {cutoff,finitePrice,nowNY,session,shift,yahooChart} from '../js/strategy-f-engine.mjs';
import {finalStates,hhmm,instant,makePlan,marketClock,minutes,validFeed} from '../js/strategy-k-h4-rules.mjs';
import {collectIndicators} from './refresh_kh4_indicators.mjs';
import {appendPlan,fromLegacy,settle} from './kh4-paper.mjs';
import {parseMinutes} from './strategy-f-returns.mjs';

export const FILE='strategy-k-h4.json';
const tickerList=['SOXX','SOXL','SOXS','QQQ'];
const read=async suffix=>JSON.parse(await readFile(new URL('../data/strategy-k-h4-'+suffix+'.json',import.meta.url),'utf8'));
export async function seed(){
 const plan=await read('session'),rows=fromLegacy(await read('alert-history'));
 return {schema_version:1,kind:'kh4_hourly',checked_at:plan.verified_at,plan,rows};
}
// The existing SAVY quote publisher runs independently of an open browser.
// Check on the first pass of every hour and just after material session events.
export function due(previous,now){
 if(!previous)return true;
 const last=Date.parse(previous.checked_at);
 if(last>=+now)return false;
 if(Math.floor(last/3600000)!==Math.floor(+now/3600000))return true;
 const {d,t,trading,end,preliminary}=marketClock(now);
 if(!trading)return false;
 const times=['09:31','09:46',hhmm(minutes(end)+1),preliminary,'17:00'];
 const prior=nowNY(new Date(last));
 if(times.some(time=>prior.t<time&&t>=time))return true;
 return (previous.daily_pending||previous.rows.some(r=>r.status==='missing'&&r.trade_date>=shift(d,-7)))&&+now-last>=10*60000;
}
const epoch=d=>Date.parse(d+'T00:00Z')/1000;
async function request(symbol,params,signal){
 const res=await fetch('https://'+params.host+'.finance.yahoo.com/v8/finance/chart/'+symbol+'?'+params.range+
  '&interval='+params.interval+'&includePrePost=false&events=div%2Csplits',{
   headers:{'User-Agent':'Mozilla/5.0','Accept':'application/json'},
   signal:AbortSignal.any([signal,AbortSignal.timeout(7500)])
  });
 if(!res.ok)throw Error(symbol+' HTTP '+res.status);
 return res.json();
}
// The dated regular-session print is for display only. It never feeds a
// signal, opening anchor, trigger or simulated fill.
export function sessionQuotes(market,now){
 const {d,t,trading,preliminary}=marketClock(now);
 if(!trading||t<'09:30'||t>=preliminary)return [];
 const quotes=[];
 for(const symbol of tickerList){
  const meta=market[symbol]?.raw?.chart?.result?.[0]?.meta;
  const ts=meta?.regularMarketTime,price=meta?.regularMarketPrice;
  if(!Number.isSafeInteger(ts)||ts*1000>+now||!finitePrice(price))continue;
  const print=new Date(ts*1000),local=nowNY(print);
  if(local.d!==d||local.t<'09:30'||local.t>hhmm(minutes(cutoff(d))+5))continue;
  quotes.push({symbol,price,at:print.toISOString()});
 }
 return quotes;
}
function dailyData(raw,symbol,day,now){
 const r=raw?.chart?.result?.[0],meta=r?.meta;
 if(meta?.dataGranularity!=='1d'||meta.exchangeTimezoneName!=='America/New_York')throw Error('Série invalide');
 const {rows,actions}=yahooChart(raw,symbol);
 const opens=new Map(),closes=new Map(),today=nowNY(now).d;
 for(const [i,row] of rows.entries()){
  const time=nowNY(new Date(r.timestamp[i]*1000)).t;
  // During regular hours the last 1d candle can be timestamped at the latest
  // print. Its Open is usable, never its unfinished Close.
  if(time!=='09:30'&&!(row.d===today&&time>='09:30'&&time<=(cutoff(today)==='12:55'?'13:00':'16:00')))continue;
  if(opens.has(row.d))throw Error('Ouverture ambiguë '+symbol);
  opens.set(row.d,r.indicators.quote[0].open?.[i]);
  if(row.d>day)continue;
  if(time!=='09:30'){
   const end=Date.parse(instant(row.d,cutoff(row.d)==='12:55'?'13:00':'16:00'))/1000;
   if(r.timestamp[i]!==end||meta.regularMarketTime!==end||!finitePrice(meta.regularMarketPrice)||
    Math.abs(meta.regularMarketPrice-row.c)>.005)continue;
   r.timestamp[i]=Date.parse(instant(row.d,'09:30'))/1000;
  }
  if(finitePrice(row.c))closes.set(row.d,row.c);
 }
 return {raw,closes,opens,actions,dailyOK:true,bars:new Map()};
}
export async function loadDaily(symbol,day,now,signal,fetchChart=request){
 let fallback=null;
 for(const host of ['query1','query2']){
  for(const range of ['range=6mo','period1='+epoch(shift(day,-185))+'&period2='+epoch(shift(nowNY(now).d,1))]){
   try{
    const parsed=dailyData(await fetchChart(symbol,{host,range,interval:'1d'},signal),symbol,day,now);
    if(parsed.closes.has(day))return parsed;
    fallback=parsed;
   }catch{if(signal.aborted)return null;}
  }
 }
 return fallback;
}
export async function loadBars(symbol,days,now,signal,fetchChart=request){
 const wanted=[...days].sort(),result=new Map();
 while(wanted.length&&!signal.aborted){
  const start=wanted.shift(),max=shift(start,6);
  let end=start;
  while(wanted.length&&wanted[0]<=max)end=wanted.shift();
  const range='period1='+epoch(start)+'&period2='+epoch(shift(end,1));
  for(const host of ['query1','query2']){
   try{
    const raw=await fetchChart(symbol,{host,range,interval:'1m'},signal);
    const source=raw?.chart?.result?.[0];
    const bars=parseMinutes(raw,symbol);
    // Reject duplicates, broken OHLC and candles that have not yet ended.
    const checked=new Set();
    for(const [i,ts] of source.timestamp.entries()){
     if(!Number.isSafeInteger(ts)||ts%60||(ts+60)*1000>+now)continue;
     const {d,t}=nowNY(new Date(ts*1000)),key=d+' '+t;
     if(!days.has(d)||t<'09:30'||t>cutoff(d))continue;
     const b=bars.get(key),last=source.indicators.quote[0].close?.[i];
     if(checked.has(key)||!b||!finitePrice(last)||last<b.low-.0001||last>b.high+.0001)result.delete(key);
     else result.set(key,b);
     checked.add(key);
    }
    if(checked.size)break;
   }catch{if(signal.aborted)break;}
  }
 }
 return result;
}
async function addMinutes(market,rows,now,signal,fetchChart){
 const today=nowNY(now).d,earliest=shift(today,-29);
 const required={SOXL:new Set(),SOXS:new Set()};
 for(const r of rows){
  if(finalStates.includes(r.status)||r.trade_date>today)continue;
  const dates=required[r.rule.slice(4)];
  if(r.trade_date>=earliest&&(!r.entry||r.rule==='MOM SOXS'))dates.add(r.trade_date);
  const exit=nowNY(new Date(r.scheduled_exit_at)).d;
  if(exit<=today&&exit>=earliest)dates.add(exit);
 }
 await Promise.all(Object.entries(required).map(async ([symbol,days])=>{
  if(days.size&&market[symbol])market[symbol].bars=await loadBars(symbol,days,now,signal,fetchChart);
 }));
}
export async function refresh(previous,now=new Date(),fetchChart=request){
 const signal=AbortSignal.timeout(35000);
 const old=previous??await seed();
 if(!validFeed(old,now))throw Error('Journal K-H4 invalide ou plus récent');
 const clock=marketClock(now);
 if(clock.d>'2028-12-29')throw Error('Calendrier K-H4 à revalider');
 if(clock.confirmed<old.plan.close_date)throw Error('Clôture en avance sur le calendrier');
 const rows=structuredClone(old.rows);
 const market=Object.fromEntries(await Promise.all(tickerList.map(async symbol=>
  [symbol,await loadDaily(symbol,clock.close,now,signal,fetchChart)])));
 const raw=Object.fromEntries(tickerList.map(symbol=>[symbol,market[symbol]?.raw]));
 function planAt(day,preview=false){
  const snapshot=collectIndicators(raw,now,day);
  const closes=Object.fromEntries(['SOXL','SOXS'].map(t=>[t,market[t].closes.get(day)]));
  return makePlan(snapshot,closes,preview);
 }
 let plan=old.plan,preview=null;
 // Process missed confirmations in trading-day order. A saved plan's levels
 // and any fills already measured are immutable, even if the provider revises history.
 for(let day=session(plan.close_date,1);day<=clock.confirmed;day=session(day,1)){
  try{
   plan=planAt(day);
   appendPlan(rows,plan,now);
  }catch{break;}
 }
 if(clock.close>clock.confirmed){
  try{preview=planAt(clock.close,true);}catch{ /* wait for the complete close */ }
 }
 await addMinutes(market,rows,now,signal,fetchChart);
 const result={schema_version:1,kind:'kh4_hourly',checked_at:now.toISOString(),
  daily_pending:plan.close_date<clock.confirmed||(!preview&&clock.close>clock.confirmed),
  plan,preview,quotes:sessionQuotes(market,now),rows:settle(rows,now,market)};
 if(!validFeed(result,now))throw Error('État K-H4 incohérent');
 return result;
}
export async function updateFile({github,repo,parent,core,now,run=refresh}){
 let previous;
 try{
  const file=(await github.rest.repos.getContent({...repo,path:FILE,ref:parent})).data;
  previous=JSON.parse(Buffer.from(file.content,'base64').toString('utf8'));
  if(!validFeed(previous,now))throw Error('Historique existant non vérifié');
 }catch(e){
  if(e.status!==404)throw e;
  // Confirm that this is a first publication, never reset an existing journal.
  const tree=(await github.rest.git.getTree({...repo,tree_sha:parent})).data;
  if(tree.truncated||tree.tree.some(f=>f.path===FILE))throw Error('Lecture du journal interrompue');
 }
 if(!due(previous,now))return null;
 const next=await run(previous,now);
 if(!validFeed(next,now))throw Error('Données K-H4 non publiables');
 const pending=next.rows.filter(r=>r.status==='missing').length;
 if(next.daily_pending||pending)core.warning('K-H4 en attente de données. Clôture en attente = '+next.daily_pending+', lignes à vérifier = '+pending);
 core.info('K-H4 '+next.checked_at+' · clôture '+next.plan.close_date+' · '+next.rows.length+' alertes paper');
 return {path:FILE,mode:'100644',type:'blob',content:JSON.stringify(next)+'\n'};
}
