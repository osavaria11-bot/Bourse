import {readFile, rename, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {TICKERS, calculate, expected, finitePrice, nowNY, session, yahooChart} from '../js/strategy-f-engine.mjs';
import {validPublicPlan} from '../js/strategy-f-public.mjs';
const SOURCE='Yahoo Finance';
export function project(responses,date,checkedAt){
  const series={}, actions={};
  for(const ticker of TICKERS){
    const body=responses[ticker], result=body?.chart?.result?.[0];
    if(result?.meta?.dataGranularity!=='1d'||result.meta.exchangeTimezoneName!=='America/New_York') throw Error('Barres quotidiennes non vérifiées : '+ticker);
    const parsed=yahooChart(body,ticker);
    series[ticker]=parsed.rows.filter((b,i)=>b.d<=date && nowNY(new Date(result.timestamp[i]*1000)).t==='09:30');
    actions[ticker]=parsed.actions.find(e=>e.d===session(date,1))?.kind||null;
  }
  const {d,next,signal,limit,corporateAction,cutoff,exit,x}=calculate(series,date,actions);
  // Strict public allowlist; only market-derived values. No Site reads or account data.
  const data={schema_version:1,close_date:d,trade_date:next,calculated_at:checkedAt,source:SOURCE,currency:'USD',signal,limit,corporate_action:corporateAction,cutoff,exit,metrics:x};
  if(!validPublicPlan(data))throw Error('Sortie publique non valide.');
  return data;
}
async function run(){
  const now=new Date(), date=expected(now), file=new URL('../data/strategy-f.json',import.meta.url);
  let old;
  try {old=JSON.parse(await readFile(file,'utf8'));} catch(e){if(e.code!=='ENOENT')throw e;}
  if(validPublicPlan(old)&&old.close_date>=date){
    console.log('Clôture déjà confirmée : '+old.close_date);
    return;
  }
  const responses=Object.fromEntries(await Promise.all(TICKERS.map(async ticker=>{
    const res=await fetch('https://query1.finance.yahoo.com/v8/finance/chart/'+ticker+'?range=6mo&interval=1d&includePrePost=false&events=div%2Csplits',{
      headers:{Accept:'application/json','User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(10000)
    });
    if(!res.ok)throw Error('Source indisponible : '+ticker+' HTTP '+res.status);
    return [ticker,await res.json()];
  })));
  const data=project(responses,date,new Date().toISOString());
  const temp=new URL('../data/.strategy-f.tmp',import.meta.url);
  await writeFile(temp,JSON.stringify(data,null,2)+'\n');
  await rename(temp,file);
  console.log('Clôture publiée : '+data.close_date+'; prochaine séance : '+data.trade_date);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1});
