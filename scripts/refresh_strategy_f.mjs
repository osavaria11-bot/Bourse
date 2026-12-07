import {readFile, rename, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {TICKERS, calculate, expected, nowNY, session, yahooChart} from '../js/strategy-f-engine.mjs';
import {validPublicHistory, validPublicPlan} from '../js/strategy-f-public.mjs';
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
  const h={schema_version:1,as_of:plan.close_date,rows};
  if(!validPublicHistory(h))throw Error('Historique public non valide.');
  return h;
}
async function readExisting(file){
  try{return JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return null;}
}
async function save(file,object){
  const temp=new URL(file.href+'.tmp');await writeFile(temp,JSON.stringify(object,null,2)+'\n');await rename(temp,file);
}
async function run(){
  const date=expected(),file=new URL('../data/strategy-f.json',import.meta.url),historyFile=new URL('../data/strategy-f-history.json',import.meta.url);
  const [old,history]=await Promise.all([readExisting(file),readExisting(historyFile)]);
  const same=validPublicPlan(old)&&old.close_date===date;
  if(validPublicPlan(old)&&old.close_date>date)throw Error('Clôture publiée en avance sur la séance attendue.');
  if(same&&validPublicHistory(history)&&history.as_of===date){
    console.log('Clôture et historique déjà confirmés : '+date);
    return;
  }
  const responses=Object.fromEntries(await Promise.all(TICKERS.map(async ticker=>{
    const res=await fetch('https://query1.finance.yahoo.com/v8/finance/chart/'+ticker+'?range=6mo&interval=1d&includePrePost=false&events=div%2Csplits',{
      headers:{Accept:'application/json','User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(10000)
    });
    if(!res.ok)throw Error('Source indisponible : '+ticker+' HTTP '+res.status);
    return [ticker,await res.json()];
  })));
  const market=parseSeries(responses);
  const data=same?old:planAt(market,date,new Date().toISOString());
  const nextHistory=projectHistory(market,data,history);
  if(!same)await save(file,data);
  await save(historyFile,nextHistory);
  console.log('Clôture publiée : '+data.close_date+'; prochaine séance : '+data.trade_date);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1});
