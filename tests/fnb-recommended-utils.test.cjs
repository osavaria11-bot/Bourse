"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const D=require('../data/fnb-analysis.json'),H=require('../data/fnb-holdings.json'),rank=require('../scripts/fnb_preferences.cjs'),{consolidate}=require('../scripts/fnb_holdings.cjs');
test('three accepted portfolios have complete look-through, charts, risk data and annual research',()=>{
 const html=fs.readFileSync(require('node:path').join(__dirname,'../reports/portefeuilles-fnb.html'),'utf8');
 assert.equal(D.recommended_order.length,3);
 for(const k of D.recommended_order){
  const q=D.results[k];assert.equal(q.benchmark,'VFV');assert.ok(D.order.includes(k)&&D.exposure_order.includes(k));
  assert.deepEqual(consolidate(q.weights,H.funds),D.lookthrough.results[k]);assert.equal(D.lookthrough.results[k].top10.length,10);
  // The accepted allocations are frozen; live underlying exposures can drift.
  const g=Math.max(...q.geo_equity.map((v,i)=>Math.abs(v-D.universe.ref_geo[i])));
  const sector=Math.max(...q.sectors.map((v,i)=>Math.abs(v-D.universe.ref_sector[i])));
  assert.ok(Math.abs(q.max_geo_gap-g)<1e-8&&Math.abs(q.max_sector_gap-sector)<1e-8);
  assert.ok(q.gold<=.05+1e-8&&q.crypto<=.03+1e-8);
  const archived=D.recommended_selections.flatMap(s=>s.portfolios).find(p=>p.id===k);
  assert.ok(archived,k+' missing original allocation');
  assert.deepEqual(q.weights,archived.weights);
  assert.equal((html.match(new RegExp('data-fiche="'+k+'"','g'))||[]).length,1);
  for(const chart of ['risk','growth'])assert.equal((html.match(new RegExp('id="'+chart+'-series-'+k+'"','g'))||[]).length,1);
  assert.equal(q.historical_backtest.rebalance,'january_targets');assert.equal(q.historical_backtest.periods.after.months,33);
  for(const field of ['sharpe','information','beta','treynor','tracking_error','sortino','max_drawdown'])assert.ok(Number.isFinite(q[field]),k+' '+field);
 }
 assert.match(html,/Backtest long · rééquilibrage annuel en janvier/);assert.match(html,/ce n’est pas un test indépendant/);
});
test('VFV reference and VEQT holding permission are scoped to the three additions',()=>{
 const ranking=rank(D);
 for(const e of ranking.entries)assert.equal(e.benchmark,[...D.recommended_order,...(D.prospective_order||[])].includes(e.id)?'VFV':'VEQT');
 const id=D.recommended_order[2], flags=ranking.entries.find(e=>e.id===id).limit_flags;
 assert.ok(!flags.includes('Benchmark détenu dans l’allocation'));
 assert.ok(!flags.some(f=>f.startsWith('VEQT au-dessus')));
 const bad=structuredClone(D);bad.results[id].weights.VEQT=.401;
 assert.ok(rank(bad).entries.find(e=>e.id===id).limit_flags.some(f=>f.startsWith('VEQT au-dessus')));
 const legacy=structuredClone(D);legacy.results['2'].weights={VEQT:.4,VFV:.3,XEF:.3};
 assert.ok(rank(legacy).entries.find(e=>e.id==='2').limit_flags.includes('Benchmark détenu dans l’allocation'));
});

test('live construction drift is flagged without invalidating the frozen recommendation',()=>{
 const dated=structuredClone(D),id=D.recommended_order[0],q=dated.results[id];
 // Independently impose breaches above either tolerance; the ranking test must detect both.
 dated.universe.ref_geo[0]=q.geo_equity[0]+.11;
 dated.universe.ref_sector[0]=q.sectors[0]+.08;
 const e=rank(dated).entries.find(row=>row.id===id);
 assert.ok(e.limit_flags.includes('Limite géographique dépassée'));
 assert.ok(e.limit_flags.includes('Limite sectorielle dépassée'));
 assert.deepEqual(e.ranking_limit_flags,[]);
 assert.equal(e.score,rank(D).entries.find(row=>row.id===id).score);
});
