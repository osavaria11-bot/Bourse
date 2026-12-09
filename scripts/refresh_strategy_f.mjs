import {readFile, rename, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {TICKERS, calculate, cutoff, expected, finitePrice, nowNY, session, shift, yahooChart} from '../js/strategy-f-engine.mjs';
import {validPublicHistory, validPublicPlan} from '../js/strategy-f-public.mjs';
import {fetchMinutes, simulate} from './strategy-f-returns.mjs';
import {parseCurveSeries, projectCurve} from './strategy-f-curve.mjs';
import {validPublicCurve} from '../js/strategy-f-chart.mjs';
const SOURCE='Yahoo Finance';
function parseSeries(responses){
  const market={};
  for(const ticker of TICKERS){
    const body=responses[ticker], result=body?.chart?.result?.[0];
    if(result?.meta?.dataGranularity!=='1d'||result.meta.exchangeTimezoneName!=='America/New_York') throw Error('Barres quotidiennes non vérifiées : '+ticker);
    const parsed=yahooChart(body,ticker);
    market[ticker]={rows:parsed.rows.filter((_,i)=>nowNY(new Date(result.timestamp[i]*1000)).t==='09:30'),actions:parsed.actions};
  }
  return market;
}
function planAt(market,date,checkedAt){
  const series={},actions={},nextSession=session(date,1);
  for(const t of TICKERS){
    series[t]=market[t].rows;
    actions[t]=market[t].actions.find(e=>e.d===nextSession)?.kind||null;
  }
  const {d,next,signal,limit,corporateAction,cutoff,exit,x}=calculate(series,date,actions);
  // Strict public allowlist; only market-derived values. No Site reads or account data.
  const data={schema_version:1,close_date:d,trade_date:next,calculated_at:checkedAt,source:SOURCE,currency:'USD',signal,limit,corporate_action:corporateAction,cutoff,exit,metrics:x};
  if(!validPublicPlan(data))throw Error('Sortie publique non valide.');
  return data;
}
export function project(responses,date,checkedAt){
  return planAt(parseSeries(responses),date,checkedAt);
}
export function projectHistory(market,plan,previous){
  const stored=new Map((validPublicHistory(previous)?previous.rows:[]).map(row=>[row.close_date,row]));
  const rows=[];
  for(let date=plan.close_date;rows.length<20;date=session(date,-1)){
    if(date===plan.close_date){
      rows.push({close_date:date,trade_date:plan.trade_date,signal:plan.signal,kind:'official'});
    } else if(stored.has(date)){
      rows.push(stored.get(date));
    } else {
      try{
        const p=planAt(market,date,plan.calculated_at);
        rows.push({close_date:date,trade_date:p.trade_date,signal:p.signal,kind:'reconstructed'});
      }catch{break;}
    }
  }
  const h={schema_version:1,as_of:plan.close_date,rows:rows.map(({close_date,trade_date,signal,kind})=>({close_date,trade_date,signal,kind}))};
  if(!validPublicHistory(h))throw Error('Historique public non valide.');
  return h;
}
const terminal=new Set(['closed','unfilled','no_signal','corporate_action']);
export async function addReturns(market,plan,history,previous,minutesLoader=fetchMinutes){
  const stored=new Map((validPublicHistory(previous)?previous.rows:[]).map(row=>[row.close_date,row]));
  const requests={SOXL:new Set(),SOXS:new Set()}, work=new Map();
  for(const row of history.rows){
    const old=stored.get(row.close_date);
    if(old?.signal===row.signal&&terminal.has(old.simulation?.status))continue;
    if(!row.signal)continue;
    try{
      const p=row.close_date===plan.close_date?plan:planAt(market,row.close_date,plan.calculated_at);
      if(p.signal!==row.signal)continue; // Never invent an entry for a changed archived signal.
      if(p.signal.startsWith('MOM')&&finitePrice(old?.entry_limit)&&!p.corporate_action) p.limit=old.entry_limit;
      const symbol=p.signal.split('_')[1],actions=market[symbol].actions;
      work.set(row.close_date,{p,symbol,actions});
      if(row.trade_date<=history.as_of&&!p.corporate_action&&!actions.some(x=>x.d>=p.trade_date&&x.d<=p.exit.d)){
        requests[symbol].add(p.trade_date);
        if(p.exit.d<=history.as_of)requests[symbol].add(p.exit.d);
      }
    }catch{ /* The archived signal remains visible without a return. */ }
  }
  const intraday=await minutesLoader(requests,history.as_of);
  const rows=history.rows.map(row=>{
    const old=stored.get(row.close_date), input=work.get(row.close_date);
    if(old?.signal===row.signal&&terminal.has(old.simulation?.status))
      return {...row,entry_limit:old.entry_limit,simulation:old.simulation};
    const entry_limit=input?.p.limit??old?.entry_limit??null;
    const simulation=!row.signal?{status:'no_signal'}:input?
      simulate(input.p,history.as_of,intraday[input.symbol],input.actions):{status:'unavailable'};
    return {...row,entry_limit,simulation};
  });
  const output={...history,schema_version:2,rows};
  if(!validPublicHistory(output))throw Error('Rendements publics non valides.');
  return output;
}
async function readExisting(file){
  try{return JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return null;}
}
async function save(file,object){
  const temp=new URL(file.href+'.tmp');await writeFile(temp,JSON.stringify(object,null,2)+'\n');await rename(temp,file);
}
// A historical range sometimes leaves the latest daily close blank even when
// Yahoo's bounded daily query has published the full regular-session bar.
export function fillDailyClose(history, scoped, ticker, date, now=new Date()){
  const r=history?.chart?.result?.[0], t=scoped?.chart?.result?.[0];
  const validMeta=x=>x?.meta?.symbol===ticker&&x.meta.currency==='USD'&&x.meta.dataGranularity==='1d'&&x.meta.exchangeTimezoneName==='America/New_York';
  const err=()=>Error('Clôture quotidienne ciblée non vérifiée : '+ticker+' '+date);
  if(!validMeta(r)||!validMeta(t)||!Array.isArray(r.timestamp)||!Array.isArray(t.timestamp)||expected(now)!==date)throw err();
  const q=r.indicators?.quote?.[0], aq=r.indicators?.adjclose?.[0]?.adjclose;
  const sq=t.indicators?.quote?.[0], sa=t.indicators?.adjclose?.[0]?.adjclose;
  const reg=t.meta.currentTradingPeriod?.regular, end=nowNY(new Date((reg?.end??0)*1000));
  const closeTime=cutoff(date)==='12:55'?'13:00':'16:00';
  if(end.d!==date||end.t!==closeTime||reg.end*1000>now.getTime()||t.meta.regularMarketTime!==reg.end||r.meta.regularMarketTime!==reg.end)throw err();
  const ri=r.timestamp.map((v,i)=>[nowNY(new Date(v*1000)),i]).filter(([w])=>w.d===date&&w.t==='09:30');
  const si=t.timestamp.map((v,i)=>[nowNY(new Date(v*1000)),i]).filter(([w])=>w.d===date&&(w.t==='09:30'||w.t===closeTime));
  if(ri.length!==1||si.length!==1||!q||!aq||!sq||!sa)throw err();
  const i=ri[0][1], j=si[0][1], keys=['open','high','low','close','volume'];
  if(!keys.every(k=>Array.isArray(q[k])&&(k==='volume'?Number.isSafeInteger(sq[k]?.[j])&&sq[k][j]>0:finitePrice(sq[k]?.[j])))||!finitePrice(sa[j]))throw err();
  const c=sq.close[j], l=sq.low[j], h=sq.high[j], o=sq.open[j];
  if(l>Math.min(o,c)||h<Math.max(o,c)||![r.meta.regularMarketPrice,t.meta.regularMarketPrice].every(v=>finitePrice(v)&&Math.abs(v-c)<.005))throw err();
  if(keys.some(k=>q[k][i]!=null&&Math.abs(q[k][i]-sq[k][j])>(k==='volume'?0:.005))||aq[i]!=null&&Math.abs(aq[i]-sa[j])>.005)throw err();
  // Require the same corporate-action basis. Never splice across a split or distribution.
  for(const kind of ['splits','dividends']){
    const onDay=x=>Object.values(x.events?.[kind]??{}).some(e=>nowNY(new Date(e.date*1000)).d===date);
    if(onDay(r)||onDay(t))throw err();
  }
  const output=structuredClone(history), out=output.chart.result[0].indicators;
  for(const k of keys)out.quote[0][k][i]=sq[k][j];
  out.adjclose[0].adjclose[i]=sa[j];
  return output;
}
async function chart(ticker,host,window,timeout){
  const r=await fetch('https://'+host+'.finance.yahoo.com/v8/finance/chart/'+ticker+'?'+window+'&interval=1d&includePrePost=false&events=div%2Csplits',{
    headers:{Accept:'application/json','User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(timeout)
  });
  if(!r.ok)throw Error('Source indisponible : '+ticker+' HTTP '+r.status);
  return r.json();
}
async function fetchDaily(range,date){
  const seconds=d=>Date.parse(d+'T00:00:00Z')/1000;
  const scope='period1='+seconds(date)+'&period2='+(seconds(shift(date,1))+21*3600);
  return Object.fromEntries(await Promise.all(TICKERS.map(async ticker=>{
    const hosts=['query1','query2']; let lastError;
    for(const host of hosts){
      try{
        const history=await chart(ticker,host,'range='+range,range==='5y'?23000:12000);
        const row=yahooChart(history,ticker).rows.find(x=>x.d===date);
        if(finitePrice(row?.c)&&finitePrice(row?.a))return [ticker,history];
        const scoped=await chart(ticker,host,scope,12000);
        return [ticker,fillDailyClose(history,scoped,ticker,date)];
      }catch(error){lastError=error;}
    }
    throw lastError;
  })));
}
async function run(){
  const date=expected(),file=new URL('../data/strategy-f.json',import.meta.url),historyFile=new URL('../data/strategy-f-history.json',import.meta.url);
  const curveFile=new URL('../data/strategy-f-curve.json',import.meta.url);
  const [old,history,curve]=await Promise.all([readExisting(file),readExisting(historyFile),readExisting(curveFile)]);
  const sameCurve=validPublicCurve(curve)&&curve.as_of===date;
  const same=validPublicPlan(old)&&old.close_date===date;
  if(validPublicPlan(old)&&old.close_date>date)throw Error('Clôture publiée en avance sur la séance attendue.');
  if(same&&Number.isFinite(old.metrics.ret3)&&sameCurve&&validPublicHistory(history)&&history.schema_version===2&&history.as_of===date&&
    !history.rows.some(r=>r.simulation.status==='unavailable'&&r.trade_date>=shift(nowNY().d,-29))){
    console.log('Clôture et historique déjà confirmés : '+date);
    return;
  }
  const long=!sameCurve?fetchDaily('5y',date).then(responses=>({responses}),error=>({error})):null;
  const responses=await fetchDaily('6mo',date);
  const market=parseSeries(responses);
  let data=same?old:planAt(market,date,new Date().toISOString());
  if(same&&!Number.isFinite(old.metrics.ret3)){
    const computed=planAt(market,date,new Date().toISOString());
    const agrees=['ret1','ret2'].every(k=>Math.abs(computed.metrics[k]-old.metrics[k])<1e-7);
    if(agrees)data={...old,metrics:{...old.metrics,ret3:computed.metrics.ret3}};
    else console.warn('SOXX sur trois séances en attente : les clôtures ne correspondent pas au signal déjà publié.');
  }
  const nextHistory=await addReturns(market,data,projectHistory(market,data,history),history);
  if(data!==old)await save(file,data);
  if(JSON.stringify(history)!==JSON.stringify(nextHistory))await save(historyFile,nextHistory);
  if(!sameCurve){
    try{
      const attempt=await long;
      if(attempt.error)throw attempt.error;
      const nextCurve=projectCurve(parseCurveSeries(attempt.responses),date,new Date().toISOString());
      await save(curveFile,nextCurve);
    }catch(e){console.warn('Courbe historique conservée : '+e.message);}
  }
  console.log('Clôture publiée : '+data.close_date+'; prochaine séance : '+data.trade_date);
}
// Archive-only following K adoption. Do not execute against the active feed.
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){console.error("F est archivée. Utiliser refresh_strategy_k.mjs.");process.exitCode=1;}
