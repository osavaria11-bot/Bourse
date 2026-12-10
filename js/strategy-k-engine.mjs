import {cutoff, expected, finitePrice, isIso, isSession, nowNY, session, tick} from './strategy-f-engine.mjs';

export const STRATEGY_VERSION='K';
export const VERSION_DATE='2026-12-09';
export const TICKERS=['SOXX','SOXL','SOXS','QQQ'];
export const IDS=['MOM_SOXL','MOM_SOXS','REB_SOXL','REB_SOXS'];
const EPS=1e-12;
const defs=[
 [['SOXX sur 2 séances','ret2','>=',.035]],
 [['SOXX sur 2 séances','ret2','<=',-.04]],
 [['SOXX vs MM50','vs50','>',0],['SOXX sur 1 séance','ret1','<=',-.006],['SOXL sur 3 séances','soxl3','<',0]],
 [['SOXX vs MM50','vs50','<',0],['SOXX sur 1 séance','ret1','>=',.012],['SOXS sur 3 séances','soxs3','<',0]],
];
export const METRICS=['soxx','sma50','ret1','ret2','ret3','soxl3','soxs3','prior_ret5','prior_vs50','qqq3'];
function compare(x,op,y){
 const d=x-y;
 return op==='>'?d>EPS:op==='<'?d< -EPS:op==='>='?d>=-EPS:d<=EPS;
}
function band(v,a,b){return compare(v,'>=',a)&&compare(v,'<',b)}
export function ruleProgress(m){
 const values={...m,vs50:m.soxx/m.sma50-1};
 const caps=[
  band(m.prior_ret5,.05,.10)?0:50,
  band(m.prior_vs50,-.06,-.03)?100:0,
  compare(values.vs50,'<',.05)?100:50,
  compare(m.ret3,'<',m.qqq3)?100:50,
 ];
 return IDS.map((id,i)=>{
  const conditions=defs[i].map(([label,k,op,target])=>{
   const value=values[k],met=compare(value,op,target);
   return {label,op,target,value,met,near:!met&&Math.abs(value-target)<=.0015+EPS};
  });
  return {id,conditions,allocation_pct:caps[i],triggered:conditions.every(x=>x.met)};
 });
}
export function intendedOrders(metrics,tradeDate,closes,actions){
 const hits=ruleProgress(metrics).filter(x=>x.triggered), primary=hits[0];
 return hits.map((r,i)=>{
  const [kind,symbol]=r.id.split('_'),mom=kind==='MOM',first=i===0;
  const opposite=!first&&symbol!==primary.id.split('_')[1];
  const limitAction=actions?.[symbol]??null;
  const allocation_pct=r.allocation_pct;
  const allocation_cap_pct=opposite?0:first?allocation_pct:Math.min(allocation_pct,100-primary.allocation_pct);
  const mode=opposite?'blocked_opposite':limitAction?'corporate_action':first?(allocation_pct===0?'virtual':'primary'):
    actions?.[symbol]?'corporate_action':allocation_cap_pct>0?'conditional':'blocked_capital';
  const close=mom?closes?.[symbol]??null:null;
  return {
   id:r.id, symbol, mode, allocation_pct, allocation_cap_pct,
   requires_mom_fill:mode==='conditional',
   trigger: mom?{type:'LIMIT',close,limit:limitAction||!finitePrice(close)?null:tick(close*.975,false)}:{type:'BUY_STOP_MARKET',open_multiplier:1.03},
   exit:r.id==='MOM_SOXS'?{type:'MOC',date:tradeDate}:{type:'MOO',date:session(tradeDate,1)},
   stop_loss_pct:r.id==='MOM_SOXS'?8:null, corporate_action:limitAction,
  };
 });
}
export function calculate(data,d,checkedAt,corporateActions={}){
 if(!isIso(d)||!isSession(d))throw Error('Clôture non admissible : '+d);
 const dates=[d];for(let i=1;i<51;i++)dates.unshift(session(dates[0],-1));
 const wanted=new Set(dates), snap={};
 for(const t of TICKERS){
  if(!Array.isArray(data?.[t]))throw Error('Série absente : '+t);
  const rows=new Map();
  for(const x of data[t])if(wanted.has(x?.d)){
   if(rows.has(x.d))throw Error('Date en double : '+t+' '+x.d);
   rows.set(x.d,x);
  }
  snap[t]=dates.map(day=>{const r=rows.get(day);
   if(!finitePrice(r?.c)||!finitePrice(r?.a))throw Error('Clôture absente ou invalide : '+t+' '+day);
   return r;
  });
 }
 const so=snap.SOXX.map(x=>x.a), at=(s,n)=>snap[s].at(-1-n).a;
 const r=(s,n)=>at(s,0)/at(s,n)-1;
 const sma=(start)=>so.slice(start,start+50).reduce((a,b)=>a+b,0)/50;
 const metrics={soxx:at('SOXX',0),sma50:sma(1),ret1:r('SOXX',1),ret2:r('SOXX',2),ret3:r('SOXX',3),
  soxl3:r('SOXL',3),soxs3:r('SOXS',3),prior_ret5:at('SOXX',1)/at('SOXX',6)-1,
  prior_vs50:at('SOXX',1)/sma(0)-1,qqq3:r('QQQ',3)};
 const trade_date=session(d,1);
 const orders=intendedOrders(metrics,trade_date,Object.fromEntries(['SOXL','SOXS'].map(s=>[s,snap[s].at(-1).c])),corporateActions);
 return {schema_version:3,strategy_version:STRATEGY_VERSION,version_date:VERSION_DATE,status:'verified',close_date:d,trade_date,
  calculated_at:checkedAt,source:'Yahoo Finance',currency:'USD',cutoff:cutoff(trade_date),signal:orders[0]?.id??null,orders,metrics,
  super_alert:orders.some(x=>x.id==='REB_SOXS')&&compare(metrics.ret1,'>=',.02)};
}
const keys=(o,n)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===n.length&&n.every(k=>Object.hasOwn(o,k));
const same=(a,b)=>typeof a!=='object'||a===null||typeof b!=='object'||b===null?a===b:keys(a,Object.keys(b))&&Object.keys(b).every(k=>same(a[k],b[k]));
export function validPublicPlan(p){
 if(!p||p.schema_version!==3||p.strategy_version!==STRATEGY_VERSION||p.version_date!==VERSION_DATE)return false;
 if(p.status==='waiting')return keys(p,['schema_version','strategy_version','version_date','status','close_date','trade_date','signal','orders'])&&
  p.close_date===null&&p.trade_date===null&&p.signal===null&&Array.isArray(p.orders)&&p.orders.length===0;
 if(!keys(p,['schema_version','strategy_version','version_date','status','close_date','trade_date','calculated_at','source','currency','cutoff','signal','orders','metrics','super_alert'])||
    p.status!=='verified'||p.source!=='Yahoo Finance'||p.currency!=='USD'||!isIso(p.close_date)||p.close_date<VERSION_DATE||!isSession(p.close_date)||
    p.trade_date!==session(p.close_date,1)||p.cutoff!==cutoff(p.trade_date)||
    typeof p.calculated_at!=='string'||!Number.isFinite(Date.parse(p.calculated_at))||
    !keys(p.metrics,METRICS)||!METRICS.every(k=>Number.isFinite(p.metrics[k])&&p.metrics[k]>-1)||
    !finitePrice(p.metrics.soxx)||!finitePrice(p.metrics.sma50)||!Array.isArray(p.orders)||p.orders.length>2)return false;
 try{
  if(p.close_date>expected(new Date(p.calculated_at)))return false;
  const close={},actions={};
  for(const o of p.orders){
   if(!['SOXL','SOXS'].includes(o?.symbol)||![null,'splits','dividends'].includes(o?.corporate_action))return false;
   if(o.trigger?.type==='LIMIT'){if(!finitePrice(o.trigger.close))return false;close[o.symbol]=o.trigger.close;}
   if(Object.hasOwn(actions,o.symbol)&&actions[o.symbol]!==o.corporate_action)return false;
   actions[o.symbol]=o.corporate_action;
  }
  const orders=intendedOrders(p.metrics,p.trade_date,close,actions);
  return p.signal===(orders[0]?.id??null)&&p.orders.length===orders.length&&orders.every((o,i)=>same(p.orders[i],o))&&
    p.super_alert===(orders.some(o=>o.id==='REB_SOXS')&&compare(p.metrics.ret1,'>=',.02));
 }catch{return false}
}
export function publicFreshness(p,now=new Date()){
 try{const d=expected(now);return p?.status!=='verified'?'waiting':p.close_date===d?'current':p.close_date<d?'stale':'unverified'}catch{return 'unverified'}
}
export function rebThreshold(s){
 if(typeof s!=='string'||!/^\d{1,6}(?:[.,]\d{1,4})?$/.test(s.trim()))return null;
 const v=Number(s.trim().replace(',','.'));
 return finitePrice(v)?tick(v*1.03,true):null;
}

const emptyStates=['pending','unavailable','unfilled','blocked_opposite','blocked_capital','blocked_mom','corporate_action','virtual_confirmed'];
function validResult(s,order,asOf,tradeDate){
 if(emptyStates.includes(s?.status))return keys(s,['status'])&&
  (s.status!=='virtual_confirmed'||order.mode==='virtual'&&asOf>=tradeDate)&&
  (!['unfilled','blocked_mom'].includes(s.status)||asOf>=tradeDate);
 if(!keys(s,['status','entry','exit','return_pct','exit_type'])||s.status!=='closed'||!finitePrice(s.entry)||!finitePrice(s.exit)||
    s.return_pct!==s.exit/s.entry-1||!(order.allocation_cap_pct>0)||order.mode==='corporate_action')return false;
 return (s.exit_type===order.exit.type&&asOf>=order.exit.date)||(s.exit_type==='STOP_LOSS'&&order.stop_loss_pct===8&&asOf>=tradeDate);
}
export function validPublicHistory(h){
 if(!keys(h,['schema_version','strategy_version','as_of','rows'])||h.schema_version!==3||h.strategy_version!==STRATEGY_VERSION||
    !Array.isArray(h.rows)||h.rows.length>20||h.as_of!==(h.rows[0]?.plan?.close_date??null))return false;
 return h.rows.every((r,i)=>keys(r,['plan','results'])&&r.plan?.status==='verified'&&validPublicPlan(r.plan)&&
  (i===0||r.plan.close_date<h.rows[i-1].plan.close_date)&&Array.isArray(r.results)&&r.results.length===r.plan.orders.length&&
  r.results.every((s,j)=>validResult(s,r.plan.orders[j],h.as_of,r.plan.trade_date)));
}

export const RECENT_TRADES_LIMIT=20;
const tradeKey=t=>t.entry_date+'/'+t.signal;
const byMostRecent=(a,b)=>b.exit_date.localeCompare(a.exit_date)||b.entry_date.localeCompare(a.entry_date)||IDS.indexOf(a.signal)-IDS.indexOf(b.signal);
export function validRecentTrades(feed){
 if(!keys(feed,['schema_version','strategy_version','as_of','trades'])||feed.schema_version!==1||
    feed.strategy_version!==STRATEGY_VERSION||!isIso(feed.as_of)||feed.as_of<VERSION_DATE||
    !isSession(feed.as_of)||!Array.isArray(feed.trades)||feed.trades.length>RECENT_TRADES_LIMIT)return false;
 const seen=new Set();
 return feed.trades.every((t,i)=>{
  if(!keys(t,['signal','entry_date','exit_date','entry','exit','return_pct','exit_type'])||!IDS.includes(t.signal)||
     !isIso(t.entry_date)||!isIso(t.exit_date)||t.entry_date<=VERSION_DATE||t.exit_date>feed.as_of||
     !isSession(t.entry_date)||!isSession(t.exit_date)||!finitePrice(t.entry)||!finitePrice(t.exit)||
     t.return_pct!==t.exit/t.entry-1||(i&&byMostRecent(feed.trades[i-1],t)>0)||seen.has(tradeKey(t)))return false;
  seen.add(tradeKey(t));
  return t.signal==='MOM_SOXS'?t.exit_date===t.entry_date&&['MOC','STOP_LOSS'].includes(t.exit_type):
   t.exit_type==='MOO'&&t.exit_date===session(t.entry_date,1);
 });
}
export function collectRecentTrades(history,previous=null){
 if(!validPublicHistory(history)||!history.as_of)throw Error('Historique K non vérifié.');
 if(previous!==null&&(!validRecentTrades(previous)||previous.as_of>history.as_of))throw Error('Registre des transactions K non vérifié.');
 const rows=new Map((previous?.trades??[]).map(t=>[tradeKey(t),t]));
 for(const {plan,results} of history.rows)for(const [i,o] of plan.orders.entries()){
  const r=results[i];
  if(r.status!=='closed'||!['primary','conditional'].includes(o.mode))continue;
  const t={signal:o.id,entry_date:plan.trade_date,exit_date:r.exit_type==='STOP_LOSS'?plan.trade_date:o.exit.date,
   entry:r.entry,exit:r.exit,return_pct:r.return_pct,exit_type:r.exit_type};
  const key=tradeKey(t);
  if(!rows.has(key))rows.set(key,t);
 }
 const feed={schema_version:1,strategy_version:STRATEGY_VERSION,as_of:history.as_of,
  trades:[...rows.values()].sort(byMostRecent).slice(0,RECENT_TRADES_LIMIT)};
 if(!validRecentTrades(feed))throw Error('Transactions publiques K non valides.');
 return feed;
}
