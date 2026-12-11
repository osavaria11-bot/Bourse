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
