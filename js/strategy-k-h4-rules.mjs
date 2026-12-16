import {cutoff, finitePrice, isIso, isSession, nowNY, session, tick} from './strategy-f-engine.mjs';

// One frozen calculation for both the SAVY cards and the hourly paper journal.
export const names=['MOM SOXL','MOM SOXS','REB SOXL','REB SOXS'];
export const metricFields=['soxx','sma50','ret1','ret2','soxl3','soxs3','prior_ret5','prior_vs50','prior_rs3'];
const eps=1e-10, near=.0015;
export function ruleProgress(m){
 if(!m||!metricFields.every(k=>Number.isFinite(m[k]))||m.soxx<=0||m.sma50<=0)return null;
 const vs=m.soxx/m.sma50-1;
 const checks=[
  [[m.ret2,.035,'ge']],
  [[m.ret2,-.04,'le']],
  [[vs,0,'gt'],[m.ret1,-.006,'le'],[m.soxl3,0,'lt']],
  [[vs,0,'lt'],[m.ret1,.012,'ge'],[m.soxs3,0,'lt']],
 ];
 return Object.fromEntries(checks.map((items,i)=>[names[i],items.map(([value,threshold,operator])=>{
  const delta=value-threshold;
  const met=operator==='ge'?delta>=-eps:operator==='le'?delta<=eps:operator==='gt'?delta>eps:delta<-eps;
  return {value,met,near:!met&&Math.abs(delta)<=near+eps};
 })]));
}
export function allocationFigures(m){
 const above=m.soxx/m.sma50-1;
 const inRange=(v,min,max)=>v>=min-eps&&v<max-eps;
 return {
  'MOM SOXL':[m.prior_ret5,inRange(m.prior_ret5,.05,.10)?0:50],
  'MOM SOXS':[m.prior_vs50,inRange(m.prior_vs50,-.06,-.03)?100:0],
  'REB SOXL':[above,above>eps?(above<.05-eps?100:50):null],
  'REB SOXS':[m.prior_rs3,m.prior_rs3< -eps?100:50],
 };
}

// Ignore zero weights for exposure but keep MOM direction even at 0%.
export function decision(metrics){
 const checks=ruleProgress(metrics);
 if(!checks||!Number.isFinite(metrics.ret3))throw Error('Indicateurs K-H4 incomplets');
 const sizing=allocationFigures(metrics), orders=[], excluded=[];
 let mom=null,used=0;
 for(const rule of names){
  if(!checks[rule].every(x=>x.met))continue;
  const reb=rule.startsWith('REB'), weight=sizing[rule][1];
  if(!reb)mom=rule;
  if(reb&&mom&&mom.slice(4)!==rule.slice(4))excluded.push({rule,reason:'opposite'});
  else if(!weight)excluded.push({rule,reason:'zero'});
  else if(used===100)excluded.push({rule,reason:'capital'});
  else{
   const allocation_pct=Math.min(weight,100-used);
   orders.push({rule,allocation_pct,conditional:reb&&used>0});
   used+=allocation_pct;
  }
 }
 return {orders,excluded};
}
export function instant(day,time){
 // Convert a regular-session wall time using the offset on that specific date.
 const utc=Date.parse(day+'T'+time+':00Z');
 for(const hours of [4,5]){
  const date=new Date(utc+hours*3600000),here=nowNY(date);
  if(here.d===day&&here.t===time)return date.toISOString();
 }
 throw Error('Heure de séance invalide');
}
export const minutes=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
export const hhmm=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
export function marketClock(now){
 const {d,t}=nowNY(now), trading=isSession(d), end=cutoff(d), preliminary=hhmm(minutes(end)+10);
 const close=trading&&t>=preliminary?d:session(d,-1);
 return {d,t,trading,end,preliminary,close,confirmed:close===d&&t<'17:00'?session(d,-1):close};
}
export function exitAt(rule,day){
 return rule==='MOM SOXS'?instant(day,cutoff(day)):instant(session(day,1),'09:45');
}
export function makePlan(snapshot,closes={},preview=false){
 const {close_date,metrics,verified_at,source}=snapshot;
 if(!isIso(close_date)||!isSession(close_date)||source!=='Yahoo Finance'||!Number.isFinite(Date.parse(verified_at)))throw Error('Relevé K-H4 invalide');
 const trade_date=session(close_date,1);
 const {orders,excluded}=decision(metrics);
 const trades=orders.map(order=>{
  const trade={...order,status:'eligible',scheduled_exit_at:exitAt(order.rule,trade_date)};
  if(order.rule.startsWith('MOM')){
   const price=closes[order.rule.slice(4)];
   if(!finitePrice(price))throw Error('Référence MOM manquante');
   trade.reference=Number(price.toFixed(4));
   trade.level=tick(trade.reference*.975,false);
  }
  return trade;
 });
 return {strategy_version:'K-H4',mode:'paper',status:preview?'preview':'verified',close_date,trade_date,
  verified_at,valid_until:instant(trade_date,cutoff(trade_date)),source,metrics,trades,excluded};
}
export const finalStates=['closed','unfilled','blocked_mom'];
export const rowStates=[...finalStates,'eligible','waiting_mom','waiting_capital','active','open','missing','corporate_action'];
const day=d=>isIso(d)&&isSession(d);
export function validPlan(p,checked,preview=false){
 try{
  if(p?.strategy_version!=='K-H4'||p.mode!=='paper'||p.status!==(preview?'preview':'verified')||
    p.source!=='Yahoo Finance'||!day(p.close_date)||p.trade_date!==session(p.close_date,1)||
    Date.parse(p.valid_until)!==Date.parse(instant(p.trade_date,cutoff(p.trade_date)))||
    !(Date.parse(p.verified_at)<=checked)||!finitePrice(p.metrics?.soxx)||!finitePrice(p.metrics?.sma50))return false;
  const verify=marketClock(new Date(p.verified_at));
  if(p.close_date>(preview?verify.close:verify.confirmed))return false;
  const {orders,excluded}=decision(p.metrics);
  return orders.length===p.trades.length&&JSON.stringify(excluded)===JSON.stringify(p.excluded)&&
   orders.every(({rule,allocation_pct,conditional},i)=>{
    const r=p.trades[i];
    return r.rule===rule&&r.allocation_pct===allocation_pct&&r.conditional===conditional&&
     r.status==='eligible'&&r.scheduled_exit_at===exitAt(rule,p.trade_date)&&
     (!rule.startsWith('MOM')||(finitePrice(r.reference)&&tick(r.reference*.975,false)===r.level));
   });
 }catch{return false;}
}
export function validFeed(feed,now=new Date()){
 const checked=Date.parse(feed?.checked_at);
 if(feed?.schema_version!==1||feed.kind!=='kh4_hourly'||!(checked<=+now)||!validPlan(feed.plan,checked)||
  (feed.preview&&(!validPlan(feed.preview,checked,true)||feed.preview.close_date<=feed.plan.close_date))||
  !Array.isArray(feed.rows))return false;
 if(feed.quotes!=null&&(!Array.isArray(feed.quotes)||feed.quotes.length>4||
  feed.quotes.some(q=>!['SOXX','SOXL','SOXS','QQQ'].includes(q?.symbol)||!finitePrice(q.price)||!(Date.parse(q.at)<=checked))))return false;
 const seen=new Set(), byDay=new Map();
 for(const r of feed.rows){
  if(!day(r?.close_date)||r.trade_date!==session(r.close_date,1)||r.close_date>feed.plan.close_date||
   !names.includes(r.rule)||![50,100].includes(r.allocation_pct)||!rowStates.includes(r.status)||
   Date.parse(r.scheduled_exit_at)!==Date.parse(exitAt(r.rule,r.trade_date))||
   (r.rule.startsWith('MOM')&&(!finitePrice(r.reference)||tick(r.reference*.975,false)!==r.level))||
   (r.rule.startsWith('REB')&&r.level!=null&&(!finitePrice(r.reference)||tick(r.reference*1.03,true)!==r.level)))return false;
  const key=r.trade_date+'|'+r.rule;
  if(seen.has(key))return false;
  seen.add(key);
  const prev=byDay.get(r.trade_date);
  if((prev&&(prev.rule.slice(4)!==r.rule.slice(4)||prev.allocation_pct+r.allocation_pct>100))||
   !!r.conditional!==!!prev||(prev&&(!prev.rule.startsWith('MOM')||!r.rule.startsWith('REB'))))return false;
  byDay.set(r.trade_date,r);
  if(r.entry!=null){
   if(!finitePrice(r.entry)||!finitePrice(r.level)||!['open','closed','missing','corporate_action'].includes(r.status)||
     !/^\d\d:[0-5]\d$/.test(r.entry_time)||r.entry_time<'09:31'||r.entry_time>=cutoff(r.trade_date)||
     Date.parse(instant(r.trade_date,r.entry_time))>checked)return false;
  }else if(['open','closed'].includes(r.status))return false;
  if(r.status==='closed'){
   if(!finitePrice(r.exit)||!(Date.parse(r.exit_at)<=checked)||Date.parse(r.exit_at)>Date.parse(r.scheduled_exit_at)||
    Date.parse(r.exit_at)<Date.parse(instant(r.trade_date,r.entry_time))||
    (r.exit_kind==='stop'?r.rule!=='MOM SOXS':r.exit_at!==r.scheduled_exit_at))return false;
  }else if(r.exit!=null||r.exit_at!=null)return false;
 }
 if(feed.rows.filter(r=>r.trade_date===feed.plan.trade_date).length!==feed.plan.trades.length)return false;
 return feed.plan.trades.every(t=>feed.rows.some(r=>r.trade_date===feed.plan.trade_date&&
  r.rule===t.rule&&r.allocation_pct===t.allocation_pct&&r.conditional===t.conditional&&
  (!r.rule.startsWith('MOM')||r.level===t.level)));
}
