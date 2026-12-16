import {cutoff,finitePrice,nowNY,session,tick} from '../js/strategy-f-engine.mjs';
import {exitAt,finalStates,hhmm,instant,minutes} from '../js/strategy-k-h4-rules.mjs';

// The public ledger contains simulated trades only, denominated in USD.
// Never use a daily high/low or a coarser bar as a substitute for a missing minute.
export function appendPlan(rows,plan,now){
 if(plan.status!=='verified')throw Error('Plan non confirmé');
 const {close_date,trade_date}=plan;
 for(const trade of plan.trades){
  if(rows.some(r=>r.trade_date===trade_date&&r.rule===trade.rule))continue;
  rows.push({...trade,close_date,trade_date,reconstructed:+now>=Date.parse(instant(trade_date,'09:31'))});
 }
}
export function fromLegacy(ledger){
 if(ledger?.kind!=='kh4_paper_alert_history'||!Array.isArray(ledger.rows))throw Error('Historique indisponible');
 return ledger.rows.map(({rule,close_date,trade_date,allocation_pct,scheduled_exit_at})=>{
  if(Date.parse(scheduled_exit_at)!==Date.parse(exitAt(rule,trade_date)))throw Error('Sortie incohérente');
  return {rule,close_date,trade_date,allocation_pct,scheduled_exit_at:exitAt(rule,trade_date),
   conditional:false,status:'eligible',reconstructed:true};
 });
}
const terminal=r=>finalStates.includes(r.status);
function readiness(r,prior,day,minute){
 const mom=prior.find(x=>x.trade_date===r.trade_date&&x.rule.startsWith('MOM'));
 let start=571; // 09:31
 if(r.conditional){
  if(mom?.status==='unfilled')return {status:'blocked_mom'};
  if(!mom?.entry)return {status:!mom||mom.status==='missing'?'missing':'waiting_mom'};
  // No use of a pre-MOM touch within its fill minute.
  start=Math.max(start,minutes(mom.entry_time)+1);
 }
 const overnight=prior.filter(x=>x.trade_date===session(r.trade_date,-1)&&x.rule!=='MOM SOXS'&&
   x.status!=='unfilled'&&x.status!=='blocked_mom');
 const required=r.allocation_pct+(r.conditional?mom.allocation_pct:0);
 const tied=overnight.reduce((s,x)=>s+x.allocation_pct,0);
 if(required+tied>100){
  start=Math.max(start,585); // 09:45, only after the prior sale
  if(overnight.some(x=>x.status!=='closed'))
   return {status:day===r.trade_date&&minute<=585?'waiting_capital':'missing',start};
 }
 return {start};
}
function close(r,price,at,kind){
 r.exit=price;r.exit_at=at;r.exit_kind=kind;r.status='closed';
 r.gross=price/r.entry-1;
 r.net=(price/r.entry*.999/1.001-1)*r.allocation_pct/100;
 return r;
}
function project(row,prior,now,market){
 const {d:today,t}=nowNY(now),day=row.trade_date;
 if(terminal(row)||day>today)return row;
 const through=day===today?minutes(t):1440; // exclusive of the unfinished minute
 const end=minutes(cutoff(day)),symbol=row.rule.slice(4),mom=row.rule.startsWith('MOM');
 if(through<=570)return row;
 const r={...row}, data=market[symbol];
 const get=(d,m)=>data?.bars.get(d+' '+hhmm(m));
 const missing=()=>({...r,status:'missing'});
 const exitDate=nowNY(new Date(r.scheduled_exit_at)).d;
 if(!data?.dailyOK)return missing();
 if(data.actions.some(x=>x.d>=day&&x.d<=exitDate&&x.d<=today))return {...r,status:'corporate_action'};
 if(!mom&&!r.level){
  // Yahoo's daily Open anchors the threshold; 09:30 is not an executable entry.
  const reference=data.opens.get(day);
  if(!finitePrice(reference)||!get(day,570))return missing();
  r.reference=Number(reference.toFixed(4));
  r.level=tick(r.reference*1.03,true);
 }
 if(!r.entry){
  const ready=readiness(r,prior,today,through);
  if(ready.start!=null)r.activate_at=hhmm(ready.start);
  if(ready.status)return {...r,status:ready.status};
  const start=Math.max(ready.start,r.scanned_until?minutes(r.scanned_until)+1:0);
  for(let m=start;m<Math.min(through,end);m++){
   const b=get(day,m);
   if(!b)return missing();
   r.scanned_until=hhmm(m);
   if(mom?b.low<=r.level:b.high>=r.level){
    r.entry=mom?Math.min(r.level,b.open):Math.max(r.level,b.open);
    r.entry_time=hhmm(m);
    if(row.rule==='MOM SOXS')r.stop_loss_price=Number((r.entry*.92).toFixed(6));
    break;
   }
  }
  if(!r.entry)return {...r,status:through>=end?'unfilled':'active'};
 }
 if(r.rule==='MOM SOXS'){
  const bought=minutes(r.entry_time);
  for(let m=r.protected_until?minutes(r.protected_until)+1:bought;m<Math.min(through,end);m++){
   const b=get(day,m);
   if(!b)return missing();
   r.protected_until=hhmm(m);
   if(b.low<=r.stop_loss_price){
    if(m===bought)r.same_minute_stop=true;
    return close(r,Math.min(b.open,r.stop_loss_price),instant(day,hhmm(m)),'stop');
   }
  }
 }
 if(+now<Date.parse(r.scheduled_exit_at)+60000)return {...r,status:'open'};
 const exit=get(exitDate,r.rule==='MOM SOXS'?end:585);
 return exit?close(r,exit.open,r.scheduled_exit_at,'scheduled'):missing();
}
export function settle(rows,now,market){
 const out=[];
 for(const r of [...rows].sort((a,b)=>a.trade_date.localeCompare(b.trade_date)||a.rule.localeCompare(b.rule)))
  out.push(project(r,out,now,market));
 return out;
}
