import {readFile,rename,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {expected,finitePrice,nowNY,session,yahooChart} from '../js/strategy-f-engine.mjs';

const tickers=['SOXX','SOXL','SOXS','QQQ'];
const destination=new URL('../data/strategy-k-h4-indicators.json',import.meta.url);
export function collectIndicators(responses,now=new Date()){
 const close=expected(now);
 const dates=[close];
 for(let i=0;i<50;i++)dates.unshift(session(dates[0],-1));
 const prices=Object.fromEntries(tickers.map(symbol=>{
  const body=responses[symbol],result=body?.chart?.result?.[0];
  if(result?.meta?.dataGranularity!=='1d'||result.meta.exchangeTimezoneName!=='America/New_York')
   throw Error('Barres quotidiennes non vérifiées : '+symbol);
  const {rows}=yahooChart(body,symbol);
  const byDate=new Map();
  rows.forEach((row,i)=>{
   if(nowNY(new Date(result.timestamp[i]*1000)).t!=='09:30'||!dates.includes(row.d))return;
   if(byDate.has(row.d))throw Error('Clôture en double : '+symbol+' '+row.d);
   byDate.set(row.d,row.c);
  });
  return [symbol,dates.map(day=>{
   const price=byDate.get(day);
   if(!finitePrice(price))throw Error('Clôture manquante : '+symbol+' '+day);
   return price; // Yahoo daily Close is split-adjusted, without a total-return adjustment.
  })];
 }));
 const c=(t,lag=0)=>prices[t].at(-1-lag);
 const ret=(t,n,lag=0)=>c(t,lag)/c(t,lag+n)-1;
 const mm=lag=>prices.SOXX.slice(1-lag,51-lag).reduce((a,b)=>a+b,0)/50;
 return {schema_version:1,kind:'kh4_indicators',close_date:close,verified_at:now.toISOString(),source:'Yahoo Finance',
  metrics:{soxx:c('SOXX'),sma50:mm(0),ret1:ret('SOXX',1),ret2:ret('SOXX',2),ret3:ret('SOXX',3),
   prior_ret5:ret('SOXX',5,1),prior_vs50:c('SOXX',1)/mm(1)-1,soxl3:ret('SOXL',3),soxs3:ret('SOXS',3),
   prior_rs3:ret('SOXX',3,1)-ret('QQQ',3,1)}};
}
async function yahoo(symbol,day){
 let failure;
 for(const host of ['query1','query2']){
  try{
   const url='https://'+host+'.finance.yahoo.com/v8/finance/chart/'+symbol+'?range=6mo&interval=1d&includePrePost=false&events=div%2Csplits';
   const r=await fetch(url,{headers:{Accept:'application/json','User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(12000)});
   if(!r.ok)throw Error(symbol+' HTTP '+r.status);
   const body=await r.json(), {rows}=yahooChart(body,symbol);
   if(!rows.some(x=>x.d===day&&finitePrice(x.c)))throw Error('Clôture non publiée : '+symbol+' '+day);
   return [symbol,body];
  }catch(e){failure=e;}
 }
 throw failure;
}
async function run(now=new Date()){
 const close=expected(now);
 if(process.env.GITHUB_EVENT_NAME==='schedule'&&nowNY(now).d!==close){
  console.log('Pas de nouvelle clôture attendue.');return;
 }
 let prior;
 try{prior=JSON.parse(await readFile(destination,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 if(prior&&prior.close_date>close)throw Error('Relevé existant plus récent que la collecte.');
 if(prior?.close_date===close&&process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'){
  console.log('Clôture déjà validée : '+close);return;
 }
 const responses=Object.fromEntries(await Promise.all(tickers.map(t=>yahoo(t,close))));
 const snapshot=collectIndicators(responses,now);
 if(prior?.close_date===close&&JSON.stringify(prior.metrics)===JSON.stringify(snapshot.metrics)){
  console.log('Clôture et chiffres déjà validés : '+close);return;
 }
 const tmp=new URL(destination.href+'.tmp');
 await writeFile(tmp,JSON.stringify(snapshot,null,2)+'\n');
 await rename(tmp,destination);
 console.log('Quatre séries validées, clôture du '+close+'. Aucun signal, ordre ou alerte.');
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)run().catch(e=>{console.error(e.message);process.exitCode=1;});
