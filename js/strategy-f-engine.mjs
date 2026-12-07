export const TICKERS=['SOXX','SOXL','SOXS'];
const TZ='America/New_York';
const holidays=new Set(`2023-01-02 2023-01-16 2023-02-20 2023-04-07 2023-05-29 2023-06-19 2023-07-04 2023-09-04 2023-11-23 2023-12-25
2024-01-01 2024-01-15 2024-02-19 2024-03-29 2024-05-27 2024-06-19 2024-07-04 2024-09-02 2024-11-28 2024-12-25
2025-01-01 2025-01-09 2025-01-20 2025-02-17 2025-04-18 2025-05-26 2025-06-19 2025-07-04 2025-09-01 2025-11-27 2025-12-25
2026-01-01 2026-01-19 2026-02-16 2026-04-03 2026-05-25 2026-06-19 2026-07-03 2026-09-07 2026-11-26 2026-12-25
2027-01-01 2027-01-18 2027-02-15 2027-03-26 2027-05-31 2027-06-18 2027-07-05 2027-09-06 2027-11-25 2027-12-24
2028-01-17 2028-02-21 2028-04-14 2028-05-29 2028-06-19 2028-07-04 2028-09-04 2028-11-23 2028-12-25`.split(/\s+/));
const early=new Set('2023-07-03 2023-11-24 2024-07-03 2024-11-29 2024-12-24 2025-07-03 2025-11-28 2025-12-24 2026-11-27 2026-12-24 2027-11-26 2028-07-03 2028-11-24'.split(' '));
export const cutoff=d=>early.has(d)?'12:55':'15:55';
export const isIso=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T12:00Z').toISOString().slice(0,10)===d;
export const isSession=d=>{const w=new Date(d+'T12:00Z').getUTCDay(); return w>=1&&w<=5&&!holidays.has(d)};
export const shift=(d,n)=>new Date(Date.parse(d+'T12:00Z')+n*86400000).toISOString().slice(0,10);
export function session(d,n){do{d=shift(d,n)}while(!isSession(d));return d}
const nyFormat=new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function nowNY(now=new Date()){
 const f=Object.fromEntries(nyFormat.formatToParts(now).map(p=>[p.type,p.value]));
 return {d:f.year+'-'+f.month+'-'+f.day,t:f.hour+':'+f.minute};
}
export function expected(now=new Date()){
 const {d,t}=nowNY(now); if(d<'2026-01-01'||d>'2028-12-29')throw Error('Calendrier à revérifier avant de calculer un nouveau plan.');
 return isSession(d)&&t>=(early.has(d)?'13:15':'16:15')?d:session(d,-1);
}
export const finitePrice=x=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<1e6;
const tol=1e-12;
const ruleDefs={
 MOM_SOXL:[['SOXX sur 2 séances','ret2','>=',.035]],
 MOM_SOXS:[['SOXX sur 2 séances','ret2','<=',-.04]],
 REB_SOXL:[['SOXX vs moyenne 50 jours','vs50','>',0],['SOXX sur 1 séance','ret1','<=',-.012],['SOXL sur 3 séances','soxl3','<',0]],
 REB_SOXS:[['SOXX vs moyenne 50 jours','vs50','<',0],['SOXX sur 1 séance','ret1','>=',.012],['SOXS sur 3 séances','soxs3','<',0]],
};
export function ruleProgress(x){
 return Object.entries(ruleDefs).map(([id,defs])=>({id,conditions:defs.map(([label,key,op,target])=>{
  const comparison=key==='vs50'?x.soxx-x.sma50:x[key]-target;
  const value=key==='vs50'?x.soxx/x.sma50-1:x[key];
  const met=op==='>'?comparison>tol:op==='<'?comparison< -tol:op==='>='?comparison>=-tol:comparison<=tol;
  const gap=Math.abs(value-target);
  return {label,op,target,value,gap,met,near:!met&&gap<=.0015+tol};
 })}));
}
export function flags(x){return Object.fromEntries(ruleProgress(x).map(({id,conditions})=>[id,conditions.every(c=>c.met)]))}
export function tick(p,up){const scale=p<1?10000:100,u=Math.round(p*scale*1e6)/1e6;return (up?Math.ceil(u):Math.floor(u))/scale}
export function calculate(data,d,corp={}){
 const dates=[d]; for(let i=1;i<50;i++)dates.unshift(session(dates[0],-1));
 const next=session(d,1);
 const snaps=Object.fromEntries(TICKERS.map(t=>{
  if(!Array.isArray(data[t]))throw Error('Données manquantes : '+t);
  const keyed=new Map();
  for(const x of data[t]) if(x&&dates.includes(x.d)){if(keyed.has(x.d))throw Error('Date en double : '+t+' '+x.d); keyed.set(x.d,x)}
  return [t,dates.map(k=>{const v=keyed.get(k);if(!v||!finitePrice(v.c)||!finitePrice(v.a))throw Error('Clôture absente ou invalide : '+t+' '+k);return v})]
 }));
 const so=snaps.SOXX.map(x=>x.a);
 const ret=(key,n)=>snaps[key].at(-1).a/snaps[key].at(-1-n).a-1;
 const x={soxx:so.at(-1),sma50:so.reduce((a,b)=>a+b,0)/50,ret1:ret('SOXX',1),ret2:ret('SOXX',2),ret3:ret('SOXX',3),soxl3:ret('SOXL',3),soxs3:ret('SOXS',3)};
 const f=flags(x),hits=Object.keys(f).filter(k=>f[k]),signal=hits[0]||null;
 const symbol=signal?.split('_')[1]||null, mom=signal?.startsWith('MOM'), same=signal==='MOM_SOXS';
 const base=symbol?snaps[symbol].at(-1).c:null;
 const action=corp[symbol]||null;
 return {d,next,cutoff:cutoff(next),x,f,signal,symbol,hits,base, corporateAction:action,
   limit: mom&&!action?tick(base*.975,false):null,
   exit:signal?{d:same?next:session(next,1),t:same?cutoff(next):'09:35'}:null};
}
export function yahooChart(j,symbol){
 const r=j?.chart?.result?.[0]; if(r?.meta?.symbol!==symbol||r.meta.currency!=='USD')throw Error('Symbole ou devise non vérifié : '+symbol);
 const q=r.indicators?.quote?.[0]?.close,a=r.indicators?.adjclose?.[0]?.adjclose;
 if(!Array.isArray(r.timestamp)||!q||!a)throw Error('Clôtures ajustées indisponibles : '+symbol);
 return {rows:r.timestamp.map((t,i)=>({d:nowNY(new Date(t*1000)).d,c:q[i],a:a[i]})),
   actions:Object.entries(r.events||{}).filter(([k])=>k==='dividends'||k==='splits').flatMap(([k,v])=>Object.values(v).map(e=>({d:nowNY(new Date(e.date*1000)).d,kind:k})))};
}

// Consolidated opening-minute print is a reference, not the NYSE Arca auction.
export function openingReference(j,symbol,d){
 const r=j?.chart?.result?.[0];
 if(r?.meta?.symbol!==symbol||r.meta.currency!=='USD'||!Array.isArray(r.timestamp))return null;
 const period=r.meta.currentTradingPeriod?.regular;
 if(!Number.isFinite(period?.start)||nowNY(new Date(period.start*1000)).d!==d||nowNY(new Date(period.start*1000)).t!=='09:30')return null;
 const i=r.timestamp.indexOf(period.start),price=r.indicators?.quote?.[0]?.open?.[i];
 return i>=0&&finitePrice(price)?{symbol,d,t:'09:30',price,reference:tick(price*1.03,true),source:'Yahoo Finance'}:null;
}
