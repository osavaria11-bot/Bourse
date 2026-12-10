import {readFile,rename,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {cutoff,expected,finitePrice,nowNY,session,shift,yahooChart} from '../js/strategy-f-engine.mjs';
import {TICKERS,VERSION_DATE,calculate,collectRecentTrades,validRecentTrades,validPublicHistory,validPublicPlan} from '../js/strategy-k-engine.mjs';
import {fillDailyClose} from './refresh_strategy_f.mjs';
import {fetchMinutes} from './strategy-f-returns.mjs';

export function parseSeries(responses){
 const market={};
 for(const symbol of TICKERS){
  const body=responses[symbol], result=body?.chart?.result?.[0],meta=result?.meta;
  if(meta?.dataGranularity!=='1d'||meta.exchangeTimezoneName!=='America/New_York')throw Error('Barres quotidiennes non vérifiées : '+symbol);
  const parsed=yahooChart(body,symbol);
  market[symbol]={rows:parsed.rows.filter((_,i)=>nowNY(new Date(result.timestamp[i]*1000)).t==='09:30'),actions:parsed.actions};
 }
 return market;
}
export function planAt(market,d,checkedAt){
 const tradeDate=session(d,1);
 const closes={},actions={};
 for(const t of TICKERS){
  closes[t]=market[t].rows;
  actions[t]=market[t].actions.find(e=>e.d===tradeDate)?.kind??null;
 }
 const plan=calculate(closes,d,checkedAt,actions);
 if(!validPublicPlan(plan))throw Error('Plan public K non valide.');
 return plan;
}
async function chart(symbol,host,window,timeout=14000){
 const response=await fetch('https://'+host+'.finance.yahoo.com/v8/finance/chart/'+symbol+'?'+window+'&interval=1d&includePrePost=false&events=div%2Csplits',{
  headers:{Accept:'application/json','User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(timeout)
 });
 if(!response.ok)throw Error(symbol+' HTTP '+response.status);
 return response.json();
}
export async function fetchDaily(date,now=new Date()){
 const epoch=d=>Date.parse(d+'T00:00:00Z')/1000;
 const scope='period1='+epoch(date)+'&period2='+(epoch(shift(date,1))+21*3600);
 return Object.fromEntries(await Promise.all(TICKERS.map(async t=>{
  let failure;
  for(const host of ['query1','query2']){
   try{
    const raw=await chart(t,host,'range=6mo'), row=yahooChart(raw,t).rows.find(x=>x.d===date);
    if(finitePrice(row?.c)&&finitePrice(row?.a))return [t,raw];
    return [t,fillDailyClose(raw,await chart(t,host,scope),t,date,now)];
   }catch(e){failure=e;}
  }
  throw failure;
 })));
}

const minute=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
const stamp=(d,m)=>d+' '+String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
const STATE=(status)=>({status});
function executionWindow(plan,o,start,bars){
 const get=m=>bars?.get(stamp(plan.trade_date,m));
 if(o.mode==='blocked_opposite'||o.mode==='blocked_capital'||o.mode==='corporate_action')return {status:o.mode};
 const open=get(minute('09:30'))?.open;
 // REB open×1.03 rounded upwards at the same venue price scale as the previous strategy.
 const threshold=o.trigger.type==='LIMIT'?o.trigger.limit:
  finitePrice(open)?rebReference(open):null;
 if(!finitePrice(threshold))return {status:'unavailable'};
 const limit=o.trigger.type==='LIMIT', end=minute(plan.cutoff);
 for(let m=start;m<end;m++){
  const b=get(m);if(!b)return {status:'unavailable'};
  if(limit?b.open<=threshold:b.open>=threshold)return {status:'filled',m,price:b.open,atOpen:true};
  if(limit?b.low<=threshold:b.high>=threshold)return {status:'filled',m,price:threshold,atOpen:false};
 }
 return {status:'unfilled'};
}
import {tick} from '../js/strategy-f-engine.mjs';
const rebReference=(p)=>tick(p*1.03,true);

export function simulate(plan,asOf,intraday,market){
 let primary=null;
 return plan.orders.map(o=>{
  const get=(d,m)=>intraday[o.symbol]?.get(stamp(d,m));
  const actions=market[o.symbol].actions;
  if(['blocked_opposite','blocked_capital','corporate_action'].includes(o.mode))return STATE(o.mode);
  if(actions.some(x=>x.d>=plan.trade_date&&x.d<=o.exit.date))return STATE('corporate_action');
  if(plan.trade_date>asOf)return STATE('pending');
  if(o.requires_mom_fill&&primary?.status!=='filled')return STATE(primary?.status==='unfilled'?'blocked_mom':primary?.status==='corporate_action'?'corporate_action':'unavailable');
  // Same direction is contingent on actual/virtual MOM execution, not on retrospective touches.
  // With minute data the conditional order first becomes eligible at the next minute.
  const start=o.requires_mom_fill?primary.m+1:minute('09:35');
  const fill=executionWindow(plan,o,start,intraday[o.symbol]);
  if(o.id.startsWith('MOM'))primary=fill;
  if(fill.status!=='filled')return STATE(fill.status);
  if(o.mode==='virtual')return STATE('virtual_confirmed');
  const close=(x,exit_type)=>({status:'closed',entry:fill.price,exit:x,return_pct:x/fill.price-1,exit_type});
  if(o.stop_loss_pct){
   const stop=fill.price*(1-o.stop_loss_pct/100);
   const last=cutoff(plan.trade_date)==='12:55'?13*60:16*60;
   for(let m=fill.m;m<last;m++){
    const b=get(plan.trade_date,m);if(!b)return STATE('unavailable');
    if((m>fill.m||fill.atOpen)&&b.open<=stop)return close(b.open,'STOP_LOSS');
    if(b.low<=stop)return close(stop,'STOP_LOSS');
   }
  }
  if(o.exit.date>asOf)return STATE('pending');
  const row=market[o.symbol].rows.find(x=>x.d===o.exit.date);
  const exit=o.exit.type==='MOC'?row?.c:get(o.exit.date,minute('09:30'))?.open;
  return finitePrice(exit)?close(exit,o.exit.type):STATE('unavailable');
 });
}
const terminal=new Set(['closed','unfilled','blocked_opposite','blocked_capital','blocked_mom','corporate_action','virtual_confirmed']);
export async function projectHistory(market,plan,previous,minuteLoader=fetchMinutes){
 const old=validPublicHistory(previous)?previous.rows:[];
 const rows=[{plan,results:[]},...old.filter(r=>r.plan.close_date<plan.close_date)].slice(0,20);
 const byDate=new Map(old.map(r=>[r.plan.close_date,r]));
 const requests={SOXL:new Set(),SOXS:new Set()};
 for(const r of rows){
  const {plan:p}=r, prior=byDate.get(p.close_date);
  if(prior&&prior.results.every(x=>terminal.has(x.status)))continue;
  for(const o of p.orders){
   if(p.trade_date>plan.close_date||['blocked_opposite','blocked_capital','corporate_action'].includes(o.mode))continue;
   requests[o.symbol].add(p.trade_date);
   if(o.exit.type==='MOO'&&o.exit.date<=plan.close_date)requests[o.symbol].add(o.exit.date);
  }
 }
 const intraday=await minuteLoader(requests,plan.close_date);
 for(const r of rows){
  const prior=byDate.get(r.plan.close_date);
  if(prior&&prior.results.every(x=>terminal.has(x.status)))r.results=prior.results;
  else{
   const simulation=simulate(r.plan,plan.close_date,intraday,market);
   r.results=simulation.map((s,i)=>prior&&terminal.has(prior.results[i]?.status)?prior.results[i]:s);
  }
 }
 const history={schema_version:3,strategy_version:'K',as_of:plan.close_date,rows};
 if(!validPublicHistory(history)||!validRecentTrades(trades)||trades.as_of>history.as_of)throw Error('Historique public K non valide.');
 return history;
}
const read=async url=>JSON.parse(await readFile(url,'utf8'));
async function save(url,value){const temp=new URL(url.href+'.tmp');await writeFile(temp,JSON.stringify(value,null,2)+'\n');await rename(temp,url);}
export async function refresh(now=new Date(),from=fetchDaily){
 const d=expected(now);
 if(d<VERSION_DATE){console.log('K : première clôture autorisée le '+VERSION_DATE);return;}
 const f=new URL('../data/strategy-f.json',import.meta.url),h=new URL('../data/strategy-f-history.json',import.meta.url), t=new URL('../data/strategy-k-trades.json',import.meta.url);
 const [old,history,trades]=await Promise.all([read(f),read(h),read(t)]);
 if(!validPublicPlan(old)||!validPublicHistory(history)||!validRecentTrades(trades)||trades.as_of>history.as_of)throw Error('Versions publiques en place non reconnues; aucun écrasement.');
 if(old.close_date>d)throw Error('Clôture publique en avance sur le calendrier.');
 if(old.close_date===d&&history.as_of===d&&!history.rows.some(r=>r.plan.trade_date<=d&&r.results.some(s=>s.status==='unavailable'))){
  const recovered=collectRecentTrades(history,trades);
  if(JSON.stringify(trades)!==JSON.stringify(recovered))await save(t,recovered);
  console.log('Clôture K vérifiée : '+d);return;
 }
 const market=parseSeries(await from(d,now));
 const plan=old.close_date===d?old:planAt(market,d,now.toISOString());
 const next=await projectHistory(market,plan,history);
 if(next.rows[0].plan.close_date!==plan.close_date)throw Error('Clôtures K désalignées.');
 const recent=collectRecentTrades(next,trades);
 if(old!==plan)await save(f,plan);
 if(JSON.stringify(history)!==JSON.stringify(next))await save(h,next);
 if(JSON.stringify(trades)!==JSON.stringify(recent))await save(t,recent);
 console.log('K : clôture '+plan.close_date+'; séance '+plan.trade_date+'; '+(plan.signal??'aucun signal'));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)refresh().catch(e=>{console.error(e.message);process.exitCode=1});
