import {finitePrice,nowNY,isSession,session,calculate,TICKERS,tick} from '../js/strategy-f-engine.mjs';
import {monthsBefore,validPublicCurve} from '../js/strategy-f-chart.mjs';

// Yahoo OHLC already incorporates splits. Translate back to the session's nominal basis
// when rounding limit/stop ticks. Keep all valuation and simulated fills on one split-adjusted basis.
export function parseCurveSeries(responses){
  return Object.fromEntries(TICKERS.map(symbol=>{
    const r=responses[symbol]?.chart?.result?.[0],meta=r?.meta,q=r?.indicators?.quote?.[0],a=r?.indicators?.adjclose?.[0]?.adjclose;
    if(meta?.symbol!==symbol||meta.currency!=='USD'||meta.exchangeTimezoneName!=='America/New_York'||meta.dataGranularity!=='1d'||!Array.isArray(r.timestamp)||!q||!a)throw Error('Historique quotidien non vérifié : '+symbol);
    const splits=Object.values(r.events?.splits??{}).map(v=>({d:nowNY(new Date(v.date*1000)).d,ratio:Number(v.numerator)/Number(v.denominator)}));
    if(splits.some(s=>!Number.isFinite(s.ratio)||s.ratio<=0))throw Error('Fractionnement non vérifié : '+symbol);
    const actions=new Set([...splits.map(x=>x.d),...Object.values(r.events?.dividends??{}).map(v=>nowNY(new Date(v.date*1000)).d)]);
    const rows=new Map();
    for(const [i,t] of r.timestamp.entries()){
      const {d,t:time}=nowNY(new Date(t*1000));
      if(time!=='09:30'||!isSession(d))continue;
      const [o,h,l,c]=['open','high','low','close'].map(k=>q[k]?.[i]);
      if(rows.has(d))throw Error('Clôture en double : '+symbol+' '+d);
      if(![o,h,l,c,a[i]].every(finitePrice)||l>Math.min(o,c)||h<Math.max(o,c))continue;
      const scale=splits.filter(x=>x.d>d).reduce((f,s)=>f*s.ratio,1);
      rows.set(d,{d,o,h,l,c,a:a[i],scale,action:actions.has(d)});
    }
    return [symbol,rows];
  }));
}

export function approximateFill({signal,base},bar){
  if(!signal||bar.action)return null;
  if(signal.startsWith('MOM')){
    const limit=tick(base*.975*bar.scale,false)/bar.scale;
    return bar.o<=limit?bar.o:bar.l<=limit?limit:null;
  }
  const stop=tick(bar.o*bar.scale*1.03,true)/bar.scale;
  return bar.h>=stop?stop:null;
}

export function projectCurve(market,asOf,generatedAt){
  const anchor=monthsBefore(asOf,36),start=isSession(anchor)?anchor:session(anchor,-1);
  let warmup=start;
  for(let i=0;i<50;i++)warmup=session(warmup,-1);
  const dates=[];
  for(let d=warmup;d<=asOf;d=session(d,1))dates.push(d);
  const series=Object.fromEntries(TICKERS.map(t=>[t,dates.map(d=>{
    const row=market[t].get(d);
    if(!row)throw Error('Cours historique manquant : '+t+' '+d);
    return row;
  })]));
  let equity=100,holding=null;
  const output=[[start,100]];
  for(let i=51;i<dates.length;i++){
    const d=dates[i];
    if(holding){equity+=holding.units*series[holding.symbol][i].o;holding=null;}
    const lookback=Object.fromEntries(TICKERS.map(t=>[t,series[t].slice(i-50,i)]));
    const p=calculate(lookback,dates[i-1]);
    if(p.symbol){
      const bar=series[p.symbol][i], entry=approximateFill(p,bar);
      if(entry&&entry>0){
        const units=equity*.5/entry;
        equity-=units*entry;
        if(p.signal==='MOM_SOXS')equity+=units*bar.c;
        else holding={symbol:p.symbol,units};
      }
    }
    const value=equity+(holding?holding.units*series[holding.symbol][i].c:0);
    output.push([d,+value.toFixed(6)]);
  }
  const data={schema_version:1,as_of:asOf,generated_at:generatedAt,source:'Yahoo Finance',method:'daily_ohlc_proxy',series:output};
  if(!validPublicCurve(data))throw Error('Courbe publique non valide.');
  return data;
}
