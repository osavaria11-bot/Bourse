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
  assert.ok(v.validPublicPlan(JSON.parse(read('data/strategy-f.json','utf8'))));
});
test('Public history contains only consecutive, labeled market signals and no personal records',async()=>{
 const [e,v]=await modules;
 const plan=JSON.parse(read('data/strategy-f.json','utf8')), h=JSON.parse(read('data/strategy-f-history.json','utf8'));
 assert.ok(v.validPublicHistory(h));
 assert.equal(h.rows.length,20);
 assert.equal(h.as_of,plan.close_date);
 assert.deepEqual(h.rows[0],{close_date:plan.close_date,trade_date:plan.trade_date,signal:plan.signal,kind:'official'});
 assert.ok(h.rows.some(r=>r.kind==='reconstructed')||h.rows.every(r=>r.kind==='official'));
 assert.equal(v.validPublicHistory({...h,rows:h.rows.map((r,i)=>i===0?{...r,trades:[]}:r)}),false);
 assert.equal(v.validPublicHistory({...h,rows:[h.rows[0],h.rows[2]]}),false);
});
