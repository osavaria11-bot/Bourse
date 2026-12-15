const assert=require('node:assert/strict');
const {test}=require('node:test');
test('K-H4 only shows the session plan for verified, current paper entries with nonzero capital',async()=>{
 const {eligiblePaperTrades}=await import('../js/strategy-k-h4-public.mjs');
 const now=new Date('2026-12-11T14:30:00Z');
 const trade={rule:'REB SOXL',allocation_pct:50,status:'eligible'};
 const verified={strategy_version:'K-H4',status:'verified',mode:'paper',trade_date:'2026-12-11',
   verified_at:'2026-12-10T22:00:00Z',valid_until:'2026-12-11T20:55:00Z',trades:[trade]};
 for(const value of [null,{...verified,strategy_version:'K'},{...verified,status:'pending'},
   {...verified,trade_date:undefined},{...verified,mode:'live'},{...verified,trades:[]},
   {...verified,verified_at:'2026-12-11T15:00:00Z'},{...verified,valid_until:now.toISOString()},
   {...verified,trades:[{...trade,allocation_pct:0},{...trade,status:'blocked'},{...trade,status:'unfilled'}]}]){
  assert.deepEqual(eligiblePaperTrades(value,now),[]);
 }
 assert.deepEqual(eligiblePaperTrades(verified,now),[trade]);
});

test('the prudent history is separate from paper, with 19 simulations and one unfilled trade',async()=>{
 const {validPrudentHistory}=await import('../js/strategy-k-h4-public.mjs');
 const feed=require('../data/strategy-k-h4-prudent.json');
 assert.ok(validPrudentHistory(feed));
 assert.equal(feed.compound_net_pct,69.75);
 assert.equal(feed.rows[3].status,'unfilled');
 assert.deepEqual(feed.rows.slice(0,3).map(x=>x.resolution),['daily','daily','daily']);
 assert.equal(feed.rows[4].entry,147.78);
 assert.equal(feed.rows[13].net_pct,14.27);
 assert.equal(feed.rows.at(-1).entry_date,'2026-12-04');
 const invalid=structuredClone(feed);invalid.rows[4].entry_time='09:30';
 assert.equal(validPrudentHistory(invalid),false);
});

test('progress validates each H4 condition independently and uses frozen signs and cutoffs',async()=>{
 const {ruleProgress}=await import('../js/strategy-k-h4-public.mjs');
 // Fixed Dec. 10 fixture, independent of the live daily snapshot.
 const metrics={"soxx":128.74000549316406,"sma50":156.22613342285158,"ret1":-0.05023974478254678,"ret2":-0.016876605624906005,"soxl3":-0.08393288648622932,"soxs3":0.045194561568407954,"prior_ret5":-0.039742139875400206,"prior_vs50":-0.13904946854365974,"prior_rs3":-0.013798094368806857,"ret3":-0.023661421983510622};
 const checks=ruleProgress(metrics);
 assert.deepEqual(checks['REB SOXL'].map(x=>x.met),[false,true,true]);
 assert.deepEqual(checks['REB SOXS'].map(x=>x.met),[true,false,false]);
 assert.deepEqual(checks['MOM SOXL'].map(x=>x.met),[false]);
 assert.deepEqual(checks['MOM SOXS'].map(x=>x.met),[false]);
 const near=ruleProgress({...metrics,ret1:-.0059,soxx:metrics.sma50});
 assert.equal(near['REB SOXL'][0].met,false);
 assert.equal(near['REB SOXS'][0].met,false);
 assert.equal(near['REB SOXL'][1].near,true);
 assert.equal(near['REB SOXL'][1].met,false);
 const exact=ruleProgress({...metrics,ret1:-.006,ret2:.035});
 assert.ok(exact['REB SOXL'][1].met&&exact['MOM SOXL'][0].met);
 assert.equal(ruleProgress({...metrics,soxx:null}),null);
});

test('calculator sizes whole shares from the supplied USD budget and protects REB SOXL only', async()=>{
 const {calculatePaperOrder: calc}=await import('../js/strategy-k-h4-public.mjs');
 assert.deepEqual(calc('REB SOXS','45,00','1 000'),{type:'STOP MARKET',threshold:46.35,shares:21,sizingPrice:46.35,bufferApplied:false});
 assert.deepEqual(calc('REB SOXL','45','1000'),{type:'STOP MARKET',threshold:46.35,shares:20,sizingPrice:48.6675,bufferApplied:true});
 assert.deepEqual(calc('MOM SOXL','45','1000'),{type:'LIMIT',threshold:43.875,shares:22,sizingPrice:43.875,bufferApplied:false});
 assert.equal(calc('MOM SOXS','10','1000').shares,102);
 assert.equal(calc('REB SOXS','45','46,35').shares,1);
 assert.equal(calc('REB SOXS','45','46,3499').shares,0);
 for(const v of ['','x','-1','0','1e3','12,3.5'])assert.equal(calc('REB SOXS','45',v),null);
});

test('header, rule checks and indicative allocations use the same verified close',async()=>{
 const ui=await import('../js/strategy-k-h4-public.mjs');
 const asOf=new Date('2026-12-14T23:00:00Z');
 const old={strategy_version:'K-H4',mode:'paper',status:'verified',close_date:'2026-12-11',trade_date:'2026-12-14',
  verified_at:'2026-12-11T22:00:00Z',valid_until:'2026-12-14T21:00:00Z',trades:[{rule:'REB SOXS',status:'eligible',allocation_pct:100}],
  metrics:{soxx:133.75,sma50:154,ret1:.0389,ret2:.01,ret3:-.04,soxl3:.04,soxs3:-.0914,prior_ret5:-.01,prior_vs50:-.1,prior_rs3:-.02}};
 const latest={schema_version:1,kind:'kh4_indicators',source:'Yahoo Finance',close_date:'2026-12-14',verified_at:'2026-12-14T22:00:00Z',
  metrics:{...old.metrics,soxx:129.36,ret1:-.0328,soxs3:.1228,prior_rs3:.01}};
 const view=ui.ruleDisplaySnapshot(old,latest,asOf);
 assert.equal(view.figures.close_date,'2026-12-14');
 assert.deepEqual(view.progress['REB SOXS'].map(c=>c.met),[true,false,false]);
 assert.deepEqual(view.allocations['REB SOXS'],[.01,50]);
 assert.equal(ui.matchesPaperSnapshot(view.figures,old),false);
 assert.deepEqual(ui.eligiblePaperTrades(old,asOf),[]);
 const unexpired={...old,valid_until:'2026-12-14T23:55:00Z'};
 assert.equal(ui.matchesPaperSnapshot(ui.ruleDisplaySnapshot(unexpired,latest,asOf).figures,unexpired),false);
 assert.equal(ui.matchesPaperSnapshot(ui.ruleDisplaySnapshot(unexpired,null,asOf).figures,unexpired),true);
 assert.deepEqual(ui.eligiblePaperTrades(unexpired,asOf),old.trades);
 const missing=ui.ruleDisplaySnapshot(old,null,asOf);
 assert.equal(missing.figures.close_date,'2026-12-11');
 assert.deepEqual(missing.progress['REB SOXS'].map(c=>c.met),[true,true,true]);
 assert.equal(ui.ruleDisplaySnapshot(null,latest,asOf).figures,latest);
 assert.deepEqual(ui.ruleDisplaySnapshot(null,null,asOf),{figures:null,progress:null,allocations:null});
});

test('paper alert history preserves the plan after exit without making up a fill',async()=>{
 const {paperAlertHistory}=await import('../js/strategy-k-h4-public.mjs');
 const fixture={schema_version:1,kind:'kh4_paper_alert_history',rows:[{
  close_date:'2026-12-11',trade_date:'2026-12-14',rule:'REB SOXS',allocation_pct:100,scheduled_exit_at:'2026-12-15T14:45:00Z'}]};
 assert.equal(paperAlertHistory(fixture,new Date('2026-12-15T14:44:59Z'))[0].status,'Sortie planifiée');
 const expired=paperAlertHistory(fixture,new Date('2026-12-15T14:45:00Z'))[0];
 assert.equal(expired.status,'Exécution non confirmée');
 assert.equal(expired.entry_price,undefined);
 assert.equal(expired.exit_price,undefined);
 assert.equal(paperAlertHistory({...fixture,rows:[...fixture.rows,...fixture.rows]}),null);
 assert.equal(paperAlertHistory({...fixture,rows:[{...fixture.rows[0],allocation_pct:0}]}),null);
});
