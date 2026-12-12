const {test}=require('node:test');
const assert=require('node:assert/strict');

async function input(){
 const calc=await import('../scripts/refresh_kh4_indicators.mjs');
 const {session}=await import('../js/strategy-f-engine.mjs');
 const dates=['2026-12-14','2026-12-11'];
 while(dates.length<53)dates.push(session(dates.at(-1),-1));
 const timestamps=[...dates].reverse().map(d=>Date.parse(d+(d<'2026-11-01'?'T13:30:00Z':'T14:30:00Z'))/1000);
 const prices={SOXX:dates.map((_,i)=>200-2*i),SOXL:dates.map((_,i)=>95-i),SOXS:dates.map((_,i)=>100+i),
  QQQ:dates.map((_,i)=>150-i)};
 const feeds=Object.fromEntries(Object.entries(prices).map(([t,close])=>[t,{chart:{result:[{
  meta:{symbol:t,currency:'USD',exchangeTimezoneName:'America/New_York',dataGranularity:'1d'},
  timestamp:timestamps,
  indicators:{quote:[{close:[...close].reverse()}],adjclose:[{adjclose:[...close].reverse().map(x=>x*.9)}]},
 }]}}]));
 return {calc,feeds};
}
test('calculates only K-H4 indicators on the last completed session with exact T−1 windows',async()=>{
 const {calc,feeds}=await input();
 const a=calc.collectIndicators(feeds,new Date('2026-12-14T20:05:00Z'));
 assert.equal(a.close_date,'2026-12-11'); // Monday's still-open bar is ignored.
 assert.equal(a.kind,'kh4_indicators');assert.equal(a.trades,undefined);
 assert.equal(a.metrics.soxx,198);assert.equal(a.metrics.sma50,(198+100)/2);
 assert.equal(a.metrics.ret3,198/192-1);
 assert.equal(a.metrics.prior_ret5,196/186-1);
 assert.equal(a.metrics.prior_vs50,196/((196+98)/2)-1);
 assert.equal(a.metrics.prior_rs3,(196/190-1)-(148/145-1));
 assert.equal(calc.collectIndicators(feeds,new Date('2026-12-14T22:00:00Z')).close_date,'2026-12-14');
});
test('refuses a missing, invalid or duplicate close rather than publishing partial figures',async()=>{
 const {calc,feeds}=await input(),now=new Date('2026-12-14T22:00:00Z');
 assert.throws(()=>calc.collectIndicators({...feeds,QQQ:undefined},now),/QQQ/);
 const r=feeds.SOXX.chart.result[0],q=r.indicators.quote[0].close,last=q.at(-1);
 q[q.length-1]=null;assert.throws(()=>calc.collectIndicators(feeds,now),/manquante/);
 q[q.length-1]=last;r.timestamp.push(r.timestamp.at(-1));q.push(last);
 assert.throws(()=>calc.collectIndicators(feeds,now),/double/);
});
test('the top uses the newest verified figures without promoting an old plan or trading on a correction',async()=>{
 const {calc,feeds}=await input(), ui=await import('../js/strategy-k-h4-public.mjs');
 const now=new Date('2026-12-14T22:00:00Z'),fresh=calc.collectIndicators(feeds,now);
 const stale=calc.collectIndicators(feeds,new Date('2026-12-11T22:00:00Z'));
 const manual={...stale,strategy_version:'K-H4',status:'verified',mode:'paper',trade_date:'2026-12-14',
  valid_until:'2026-12-15T00:00:00Z',trades:[{rule:'REB SOXS',status:'eligible',allocation_pct:50}]};
 assert.equal(ui.chooseIndicators(manual,fresh,now),fresh);
 assert.equal(ui.matchesPaperSnapshot(fresh,manual),false);
 const corrected={...stale,metrics:{...stale.metrics,ret1:99}};
 assert.equal(ui.matchesPaperSnapshot(corrected,manual),false);
 assert.equal(ui.matchesPaperSnapshot(stale,manual),true);
 for(const bad of [{...fresh,verified_at:'2026-12-15T22:00:00Z'},{...fresh,metrics:{...fresh.metrics,ret3:null}}]){
  assert.equal(ui.chooseIndicators(manual,bad,now),manual);
 }
});
