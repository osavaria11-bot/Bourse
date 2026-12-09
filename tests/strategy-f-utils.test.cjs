const {test}=require('node:test'), assert=require('node:assert/strict');
const read=require('node:fs').readFileSync;
const modules=Promise.all([import('../js/strategy-f-engine.mjs'),import('../js/strategy-f-public.mjs'),import('../scripts/refresh_strategy_f.mjs')]);
test('Public strategy uses NY market dates, the same four rules, and adjusted daily levels',async()=>{
  const [e,v,c]=await modules;
  const day='2026-12-04', now='2026-12-07T14:39:47Z', dates=[day];
  for(let i=1;i<50;i++)dates.unshift(e.session(dates[0],-1));
  const stamps=dates.map(d=>{const t=Date.parse(d+'T13:30Z');return (e.nowNY(new Date(t)).t==='09:30'?t:t+3600000)/1000;});
  function fixture(id,last){
    const a=Array(50).fill(100);a[49]=last;
    return {chart:{result:[{meta:{symbol:id,currency:'USD',exchangeTimezoneName:'America/New_York',dataGranularity:'1d'},timestamp:stamps,
      indicators:{quote:[{close:Array(50).fill(40)}],adjclose:[{adjclose:a}]}}]}};
  }
  const raw={SOXX:fixture('SOXX',104),SOXL:fixture('SOXL',99),SOXS:fixture('SOXS',98)};
  const plan=c.project(raw,day,now);
  assert.deepEqual([plan.signal,plan.limit,plan.trade_date,plan.exit],['MOM_SOXL',39,'2026-12-07',{d:'2026-12-08',t:'09:35'}]);
  assert.ok(v.validPublicPlan(plan));
  assert.ok(Math.abs(plan.metrics.ret3-.04)<1e-12);
  assert.deepEqual(e.flags({...plan.metrics,ret3:-.9}),e.flags(plan.metrics),'SOXX 3-day is informational only');
  assert.equal(v.validPublicPlan({...plan,metrics:{...plan.metrics,ret3:null}}),false);
  const {ret3,...legacyMetrics}=plan.metrics;
  assert.ok(v.validPublicPlan({...plan,metrics:legacyMetrics}));
  assert.equal(v.validPublicPlan({...plan,transactions:[]}),false);
  assert.equal(v.validPublicPlan({...plan,signal:'REB_SOXS'}),false);
  assert.equal(v.publicFreshness(plan,new Date('2026-12-07T20:01Z')),'current');
  assert.equal(v.publicFreshness(plan,new Date('2026-12-07T23:30Z')),'stale');
  assert.equal(v.publicFreshness(plan,new Date('2026-12-04T15:00Z')),'unverified');
  raw.SOXL.chart.result[0].indicators.adjclose[0].adjclose[49]=null;
  assert.throws(()=>c.project(raw,day,now),/Clôture absente ou invalide/);
  assert.equal(v.rebThreshold('44,78'),46.13);
  assert.equal(v.rebThreshold('0.7578'),0.7806);
  for(const s of ['','NaN','-1','1e4','0'])assert.equal(v.rebThreshold(s),null);
  assert.equal(e.expected(new Date('2026-12-25T23:30Z')),'2026-12-24');
  assert.equal(e.expected(new Date('2026-12-24T18:15Z')),'2026-12-24');
  assert.equal(e.cutoff('2026-12-24'),'12:55');
  assert.ok(v.validPublicPlan(JSON.parse(read('data/strategy-f-archive-plan.json','utf8'))));
});
test('Public history contains only consecutive, labeled market signals and no personal records',async()=>{
 const [e,v]=await modules;
 const plan=JSON.parse(read('data/strategy-f-archive-plan.json','utf8')), h=JSON.parse(read('data/strategy-f-archive-history.json','utf8'));
 assert.ok(v.validPublicHistory(h));
 assert.equal(h.rows.length,20);
 assert.equal(h.as_of,plan.close_date);
 const {entry_limit,simulation,...first}=h.rows[0];
 assert.deepEqual(first,{close_date:plan.close_date,trade_date:plan.trade_date,signal:plan.signal,kind:'official'});
 assert.ok(h.rows.some(r=>r.kind==='reconstructed')||h.rows.every(r=>r.kind==='official'));
 assert.equal(v.validPublicHistory({...h,rows:h.rows.map((r,i)=>i===0?{...r,trades:[]}:r)}),false);
 assert.equal(v.validPublicHistory({...h,rows:[h.rows[0],h.rows[2]]}),false);
 if(h.schema_version===2){
   assert.equal(v.validPublicHistory({...h,rows:h.rows.map((r,i)=>i===0?{...r,simulation:{...r.simulation,account:'private'}}:r)}),false);
   const closed=h.rows.find(r=>r.simulation.status==='closed');
   if(closed)assert.equal(v.validPublicHistory({...h,rows:h.rows.map(r=>r===closed?{...r,simulation:{...r.simulation,return_pct:0.5}}:r)}),false);
 }
});
test('Returns use actual minute windows, not the closing price or unfilled signals',async()=>{
 const {simulate,parseMinutes}=await import('../scripts/strategy-f-returns.mjs');
 const d='2026-11-27', next='2026-11-30';
 const mom={trade_date:d,signal:'MOM_SOXS',limit:39,cutoff:'12:55',exit:{d,t:'12:55'}};
 const overnight={...mom,signal:'MOM_SOXL',exit:{d:next,t:'09:35'}};
 const reb={...overnight,signal:'REB_SOXL',limit:null};
 const b=(open,high=open,low=open)=>({open,high,low});
 const bars=new Map([[d+' 09:29',b(30)],[d+' 09:30',b(40)],[d+' 09:34',b(38)],[d+' 09:35',b(40,41,39)],[d+' 12:55',b(43)],[next+' 09:35',b(42)]]);
 assert.deepEqual(simulate(mom,d,bars),{status:'closed',entry:39,exit:43,return_pct:43/39-1});
 assert.deepEqual(simulate(overnight,d,bars),{status:'pending'});
 assert.deepEqual(simulate(overnight,next,bars),{status:'closed',entry:39,exit:42,return_pct:42/39-1});
 assert.deepEqual(simulate(overnight,next,bars,[{d:next,kind:'splits'}]),{status:'corporate_action'});
 bars.set(d+' 09:35',b(43));
 assert.deepEqual(simulate(reb,next,bars),{status:'closed',entry:43,exit:42,return_pct:42/43-1});
 bars.set(d+' 09:35',b(40,41.20));
 assert.deepEqual(simulate(reb,next,bars),{status:'closed',entry:41.2,exit:42,return_pct:42/41.2-1});
 assert.deepEqual(simulate(mom,d,bars),{status:'unavailable'});
 for(let m=9*60+35;m<12*60+55;m++)bars.set(d+' '+String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'),b(42));
 bars.set(d+' 12:55',b(37)); // The order was already cancelled at 12:55.
 assert.deepEqual(simulate(mom,d,bars),{status:'unfilled'});
 const j={chart:{result:[{meta:{symbol:'SOXS',currency:'USD',exchangeTimezoneName:'America/New_York',dataGranularity:'1m'},
   timestamp:[Date.parse(d+'T14:35Z')/1000],indicators:{quote:[{open:[42],high:[43],low:[41]}]}}]}};
 assert.deepEqual(parseMinutes(j,'SOXS').get(d+' 09:35'),b(42,43,41));
 assert.throws(()=>parseMinutes(j,'SOXL'),/non vérifiées/);
});
test('Three-year return series uses known sessions, has a zero baseline, and rebases each period',async()=>{
 const [e]=await modules;
 const {monthsBefore,validPublicCurve,curvePeriod}=await import('../js/strategy-f-chart.mjs');
 const {approximateFill}=await import('../scripts/strategy-f-curve.mjs');
 assert.equal(monthsBefore('2026-03-31',1),'2026-02-28');
 assert.equal(monthsBefore('2024-02-29',36),'2021-02-28');
 assert.equal(e.isSession('2025-01-09'),false);
 assert.equal(e.cutoff('2024-11-29'),'12:55');
 const c=JSON.parse(read('data/strategy-f-archive-curve.json','utf8'));
 assert.ok(validPublicCurve(c));
 assert.equal(c.series[0][1],100);
 assert.equal(curvePeriod(c.series,36).points.length,c.series.length);
 for(const m of [1,3,6,12,36]){
   const p=curvePeriod(c.series,m);
   assert.equal(p.points[0].value,0);
   assert.equal(p.points.at(-1).d,c.as_of);
   assert.ok(p.drawdown<=0);
   assert.ok(p.points[0].d<=monthsBefore(c.as_of,m));
 }
 assert.equal(validPublicCurve({...c,account:{}}),false);
 assert.equal(validPublicCurve({...c,series:c.series.filter((_,i)=>i!==10)}),false);
 assert.equal(approximateFill({signal:'MOM_SOXL',base:50},{o:49,l:47,h:58,c:54,scale:1}),48.75);
 assert.equal(approximateFill({signal:'MOM_SOXL',base:50},{o:45,l:44,h:58,c:54,scale:1}),45);
 assert.equal(approximateFill({signal:'REB_SOXL'},{o:40,h:41.19,scale:1}),null);
 assert.equal(approximateFill({signal:'REB_SOXS'},{o:40,h:41.2,scale:1}),41.2);
 assert.equal(approximateFill({signal:'REB_SOXS'},{o:40,h:41.2,scale:1,action:true}),null);
});

test('A missing range close can use a corroborated, dated regular-session daily bar',async()=>{
 const [, , {fillDailyClose}]=await modules;
 const date='2026-12-07', now=new Date('2026-12-08T01:30:00Z');
 const start=Date.parse(date+'T14:30:00Z')/1000,end=Date.parse(date+'T21:00:00Z')/1000;
 const data=blank=>({chart:{result:[{
   meta:{symbol:'SOXX',currency:'USD',dataGranularity:'1d',exchangeTimezoneName:'America/New_York',regularMarketPrice:100,regularMarketTime:end,currentTradingPeriod:{regular:{start,end}}},
   timestamp:[blank?start:end],indicators:{quote:[{open:[101],high:[102],low:[99],close:[blank?null:100],volume:[2000000]}],adjclose:[{adjclose:[blank?null:100]}]}
 }]}});
 const hist=data(true), scoped=data(false);
 const augmented=fillDailyClose(hist,scoped,'SOXX',date,now).chart.result[0];
 assert.equal(augmented.timestamp[0],start);assert.equal(augmented.indicators.quote[0].close[0],100);
 assert.equal(hist.chart.result[0].indicators.quote[0].close[0],null);
 assert.throws(()=>fillDailyClose(hist,scoped,'SOXX',date,new Date(date+'T21:01:00Z')),/non vérifiée/);
 const conflict=data(false);conflict.chart.result[0].meta.regularMarketPrice=99;
 assert.throws(()=>fillDailyClose(hist,conflict,'SOXX',date,now),/non vérifiée/);
 const split=data(false);split.chart.result[0].events={splits:{now:{date:start,numerator:2,denominator:1}}};
 assert.throws(()=>fillDailyClose(hist,split,'SOXX',date,now),/non vérifiée/);
});

test('super alert requires a fresh official REB SOXS selection and a +2% daily SOXX move', async()=>{
  const {superAlertActive}=await import('../js/strategy-f-public.mjs');
  const now=new Date('2026-12-08T15:00:00Z');
  const plan={close_date:'2026-12-07',signal:'REB_SOXS',corporate_action:null,metrics:{ret1:.02}};
  assert.equal(superAlertActive(plan,now),true);
  assert.equal(superAlertActive({...plan,metrics:{ret1:.01999}},now),false);
  assert.equal(superAlertActive({...plan,signal:'MOM_SOXL'},now),false);
  assert.equal(superAlertActive({...plan,corporate_action:'splits'},now),false);
  assert.equal(superAlertActive(plan,new Date('2026-12-08T22:00:00Z')),false);
  assert.equal(superAlertActive(null,now),false);
});
