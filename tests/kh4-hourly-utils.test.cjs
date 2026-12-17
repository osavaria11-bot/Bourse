const test=require('node:test'),assert=require('node:assert/strict');
const modules=Promise.all([import('../js/strategy-k-h4-rules.mjs'),import('../scripts/kh4-paper.mjs'),
 import('../scripts/refresh_kh4_hourly.mjs'),import('../js/strategy-f-engine.mjs')]);
const day='2026-12-14',tomorrow='2026-12-15';
const metrics={soxx:96,sma50:100,ret1:.02,ret2:0,ret3:0,prior_vs50:-.05,prior_ret5:0,prior_rs3:-.01,soxs3:-.01,soxl3:.01};
const at=(time,d=day)=>new Date(d+'T'+time+':00-05:00');
const bar=(open,low=open,high=open)=>({open,high,low});
const prices=(entries=[],open=10)=>({dailyOK:true,actions:[],opens:new Map([[day,open]]),
 bars:new Map([['09:30',bar(open)],...entries].map(([t,b])=>[t.includes(' ')?t:day+' '+t,b]))});
async function fixture(overrides={}){
 const [k,p]=await modules;
 const plan=k.makePlan({source:'Yahoo Finance',metrics:{...metrics,...overrides},close_date:'2026-12-11',
  verified_at:'2026-12-11T22:06:00Z'},{SOXL:40,SOXS:40});
 const rows=[];p.appendPlan(rows,plan,at('08:00'));p.appendPlan(rows,plan,at('08:00'));
 return {plan,rows};
}
test('frozen H4 bands, priority, capped exposure and 0% MOM do not manufacture a fill',async()=>{
 const [k]=await modules;
 const result=m=>k.decision({...metrics,...m});
 assert.equal(result({prior_rs3:0}).orders[0].allocation_pct,50);
 assert.deepEqual(result({ret2:-.04,prior_vs50:-.03}).orders,[{rule:'REB SOXS',allocation_pct:100,conditional:false}]);
 assert.deepEqual(result({ret2:-.04,prior_vs50:-.06}).orders,[{rule:'MOM SOXS',allocation_pct:100,conditional:false}]);
 assert.deepEqual(result({ret2:.035,prior_ret5:.05}).orders,[]);
 assert.equal(result({ret2:.035,prior_ret5:.1}).orders[0].allocation_pct,50);
 assert.deepEqual(result({ret2:.04,ret1:-.006,soxx:103,soxl3:-.01}).orders.map(t=>[t.rule,t.conditional,t.allocation_pct]),
  [['MOM SOXL',false,50],['REB SOXL',true,50]]);
 assert.equal(result({ret2:-.0399,ret1:0}).orders.length,0);
});
test('hourly even without an open tab, plus market milestones, holidays and summer clock',async()=>{
 const [k,,h]=await modules;
 const should=(a,b)=>h.due({checked_at:at(a).toISOString(),rows:[]},at(b));
 assert.ok(!should('10:05','10:59')&&should('10:59','11:00'));
 for(const [a,b] of [['09:30','09:31'],['09:45','09:46'],['15:54','15:56'],['16:02','16:06'],['16:59','17:00']])assert.ok(should(a,b));
 assert.equal(k.marketClock(at('16:05')).confirmed,'2026-12-11');
 assert.equal(k.marketClock(at('17:00')).confirmed,day);
 assert.equal(k.marketClock(at('13:05','2026-12-24')).close,'2026-12-24');
 assert.equal(k.exitAt('MOM SOXS','2026-12-24'),'2026-12-24T17:55:00.000Z');
 assert.equal(k.exitAt('REB SOXL','2026-12-24'),'2026-12-28T14:45:00.000Z');
 assert.equal(k.exitAt('REB SOXS','2027-03-12'),'2027-03-15T13:45:00.000Z');
});
test('REB starts after the opening minute. Missing minutes pause, retry, then exit at 09:45 only once',async()=>{
 const [k,p]=await modules,{rows,plan}=await fixture();
 const market={SOXS:prices([['09:30',bar(10,10,12)],['09:32',bar(10,10,11)]])};
 const run=(input,now)=>p.settle(input,now,market);
 const gap=run(rows,at('10:00'));
 assert.equal(gap[0].status,'missing');assert.equal(gap[0].entry,undefined);
 market.SOXS.bars.set(day+' 09:31',bar(10));
 const active=run(gap,at('09:32'));assert.equal(active[0].status,'active');
 const open=run(active,at('10:00'));
 assert.deepEqual(open.map(x=>[x.entry_time,x.entry,x.status]),[['09:32',10.30,'open']]);
 assert.equal(run(open,at('09:45',tomorrow))[0].status,'open');
 const missing=run(open,at('09:46',tomorrow));assert.equal(missing[0].status,'missing');
 market.SOXS.bars.set(tomorrow+' 09:45',bar(11));
 const exit=run(missing,at('10:00',tomorrow));
 assert.equal(exit[0].exit,11);assert.ok(Math.abs(exit[0].net-(11/10.3*.999/1.001-1))<1e-12);
 assert.deepEqual(p.settle(exit,at('11:00',tomorrow),{}),exit);
 const f={kind:'kh4_hourly',schema_version:1,checked_at:at('10:00',tomorrow).toISOString(),plan,rows:exit};
 assert.ok(k.validFeed(f,at('11:00',tomorrow)));
 assert.ok(!k.validFeed({...f,rows:[...exit,...exit]},at('11:00',tomorrow)));
 assert.ok(!k.validFeed({...f,rows:[{...exit[0],exit:-3}]},at('11:00',tomorrow)));
});
test('a 100% overnight delays the new order to release, respects fixed reference and ignores prior touches',async()=>{
 const [,p]=await modules,{rows}=await fixture();
 const old={trade_date:'2026-12-11',rule:'REB SOXL',allocation_pct:100,status:'closed',exit_at:at('09:45').toISOString()};
 const data={SOXS:prices([['09:32',bar(15)],['09:45',bar(10)],['09:46',bar(11)]])};
 const pos=p.settle([old,...rows],at('10:00'),data)[1];
 assert.deepEqual([pos.entry_time,pos.entry,pos.level,pos.activate_at],['09:46',11,10.3,'09:45']);
});
test('same-direction REB cannot take a high from before MOM execution',async()=>{
 const [,p]=await modules,{rows}=await fixture({soxx:103,ret1:-.01,ret2:.04,soxl3:-.01});
 const SOXL=prices([['09:31',bar(42)],['09:32',bar(40,38,43)],['09:33',bar(40)],['09:34',bar(42)]],40);
 const result=p.settle(rows,at('10:00'),{SOXL});
 assert.deepEqual(result.map(r=>[r.entry_time,r.entry,r.allocation_pct]),[['09:32',39,50],['09:34',42,50]]);
});
test('MOM SOXS applies the -8% stop after actual fill incl. ambiguous same-minute low or a later gap',async()=>{
 const [,p]=await modules,{rows}=await fixture({ret2:-.05});
 const s=p.settle(rows,at('10:00'),{SOXS:prices([['09:31',bar(40,35)]])})[0];
 assert.deepEqual([s.entry,s.exit,s.same_minute_stop,s.exit_kind],[39,35.88,true,'stop']);
 const x=p.settle(rows,at('10:00'),{SOXS:prices([['09:31',bar(38)],['09:32',bar(33)]])})[0];
 assert.deepEqual([x.entry,x.exit,x.exit_kind],[38,33,'stop']);
});
test('unfilled requires every eligible minute and a scheduled MOM SOXS exit uses the 15:55 bar',async()=>{
 const [k,p]=await modules,{rows}=await fixture({ret2:-.05});
 const bars=Array.from({length:955-571},(_,i)=>[k.hhmm(i+571),bar(40)]);
 const data={SOXS:prices(bars)};
 assert.equal(p.settle(rows,at('15:54'),data)[0].status,'active');
 assert.equal(p.settle(rows,at('15:55'),data)[0].status,'unfilled');
 data.SOXS.bars.set(day+' 09:31',bar(38));
 data.SOXS.bars.set(day+' 15:55',bar(41));
 assert.equal(p.settle(rows,at('15:56'),data)[0].exit,41);
 data.SOXS.bars.delete(day+' 10:01');
 assert.equal(p.settle(rows,at('15:56'),data)[0].status,'missing');
});
// Fixed fixtures for simulations evaluated at historical clocks. The published
// plan and alert archive advance independently and are not test inputs.
const seedPlan = {"strategy_version":"K-H4","mode":"paper","status":"verified","close_date":"2026-12-15","trade_date":"2026-12-16","verified_at":"2026-12-15T22:31:46.896Z","valid_until":"2026-12-16T20:55:00.000Z","source":"Yahoo Finance","metrics":{"soxx":128.39999389648438,"sma50":152.35806671142578,"ret1":-0.007421202143921168,"ret2":-0.040000045633761694,"ret3":-0.0026410717894348457,"prior_ret5":-0.018959502414894858,"prior_vs50":-0.15847067146453453,"soxl3":-0.013743458234088513,"soxs3":-0.006385737640008826,"prior_rs3":-0.012178979704689397},"trades":[],"excluded":[{"rule":"MOM SOXS","reason":"zero"}]};
const seedHistory = {"schema_version":1,"kind":"kh4_paper_alert_history","rows":[{"close_date":"2026-12-11","trade_date":"2026-12-14","rule":"REB SOXS","allocation_pct":100,"scheduled_exit_at":"2026-12-15T14:45:00Z"}]};
async function historicalSeed(){
 const [,paper]=await modules;
 return {schema_version:1,kind:'kh4_hourly',checked_at:seedPlan.verified_at,
  plan:structuredClone(seedPlan),rows:paper.fromLegacy(seedHistory)};
}
async function chartFixture(){
 const [k,,,cal]=await modules;
 const dates=['2026-12-16'];
 while(dates.length<62)dates.unshift(cal.session(dates[0],-1));
 const make=(symbol,interval,timestamp,o,c=o,h=c,l=o)=>({chart:{result:[{
  meta:{symbol,dataGranularity:interval,exchangeTimezoneName:'America/New_York',currency:'USD'},
  timestamp,indicators:{quote:[{open:o,close:c,high:h,low:l}],adjclose:[{adjclose:c}]}
 }]}});
 return async (symbol,{interval})=>{
  if(interval==='1d'){
   const prices=dates.map(()=>10);
   if(symbol==='SOXX')prices[prices.length-1]=11;
   return make(symbol,interval,dates.map(d=>Date.parse(k.instant(d,'09:30'))/1000),prices);
  }
  return make(symbol,interval,[at('09:30'),at('09:31'),at('09:45',tomorrow)].map(t=>+t/1000),
    [10,10,11],[10,10,11],[10,10.30,11]);
 };
}
test('round trip from historical seed, final bars, preliminary/confirmed call, resume, no rollback or duplicates',async()=>{
 const [k,,h]=await modules,chart=await chartFixture(),d='2026-12-16';
 const first=await h.refresh(await historicalSeed(),at('20:00',tomorrow),chart);
 assert.equal(first.rows[0].status,'closed');assert.equal(first.rows[0].reconstructed,true);
 const preview=await h.refresh(first,at('16:05',d),chart);
 assert.equal(preview.preview.trades[0].rule,'MOM SOXL');assert.equal(preview.rows.length,1);
 const outage=await h.refresh(preview,at('17:00',d),async()=>null);
 assert.ok(outage.daily_pending);assert.deepEqual(outage.rows,first.rows);
 const next=await h.refresh(outage,at('17:12',d),chart);
 assert.ok(!next.daily_pending&&k.validFeed(next,at('17:13',d)));
 assert.equal(next.rows.length,2);assert.equal(next.plan.trades[0].level,9.75);
 const again=await h.refresh(next,at('18:00',d),chart);
 assert.deepEqual(again.rows,next.rows);assert.equal(again.plan.verified_at,next.plan.verified_at);
});
test('publisher reuses data branch and will not overwrite a malformed ledger',async()=>{
 const [,,h]=await modules,chart=await chartFixture(),now=at('20:00',tomorrow);
 const args={github:{rest:{repos:{},git:{getTree:async()=>({data:{tree:[]}})}}},repo:{},parent:'xyz',core:{info(){},warning(){}},now,run:async (s,when)=>h.refresh(s??await historicalSeed(),when,chart)};
 args.github.rest.repos.getContent=async()=>{throw Object.assign(new Error(),{status:404});};
 const out=await h.updateFile(args);
 assert.equal(out.path,'strategy-k-h4.json');assert.equal(JSON.parse(out.content).rows[0].status,'closed');
 args.github.rest.repos.getContent=async()=>({data:{content:Buffer.from(out.content).toString('base64')}});
 assert.equal(await h.updateFile(args),null);
 args.github.rest.repos.getContent=async()=>({data:{content:'x'}});
 await assert.rejects(h.updateFile(args));
});
test('display distinguishes preliminaries, zero sizing, delayed feed, and a completed position from a new call',async()=>{
 const [k,p,h]=await modules,ui=await import('../js/strategy-k-h4-public.mjs');
 const f=await fixture(),checked_at=at('10:00').toISOString();
 const feed={schema_version:1,kind:'kh4_hourly',...f,checked_at};
 assert.ok(k.validFeed(feed,at('10:01')));
 assert.equal(ui.liveView(feed,at('10:01')).orders.length,1);
 assert.equal(ui.liveView(feed,at('11:16')).orders.length,0);
 assert.equal(ui.liveView(feed,at('11:16')).late,true);
 const chart=await chartFixture(),d='2026-12-16',base=await h.refresh(await historicalSeed(),at('20:05',tomorrow),chart);
 assert.equal(ui.liveView(base,at('20:06',tomorrow)).orders.length,0);
 const preview=await h.refresh(base,at('16:06',d),chart);
 const pending=ui.liveView(preview,at('16:30',d));
 assert.ok(pending.preview&&!pending.usable&&!pending.orders.length);
 assert.equal(ui.liveView(preview,at('17:00',d)).preview,null);
 const final=await h.refresh(preview,at('17:03',d),chart);
 assert.equal(ui.liveView(final,at('17:04',d)).orders[0].rule,'MOM SOXL');
});
test('live publish appends paper data to the quote tree only on a due pass, preserving the base when unavailable',async()=>{
 const [,,h]=await modules,publish=require('../scripts/publish_intraday_quotes.cjs');
 const now=+at('20:07',tomorrow),checked_at=new Date(now-60000).toISOString();
 const payload={schema_version:1,kind:'intraday_quotes',generated_at:new Date(now).toISOString(),quotes:[{
  id:'SPX',quote_symbol:'^GSPC',currency:'USD',price:7000,timestamp:new Date(now-60000).toISOString(),
  fetched_at:new Date(now).toISOString(),exchange_timezone:'America/New_York',session_date:tomorrow,
  market_state:'regular',fetch_status:'fresh'
 }]};
 const current=await h.refresh(await historicalSeed(),new Date(checked_at),await chartFixture());
 let published=null, prior=current, warnings=[];
 const git={
  getRef:async()=>({data:{object:{sha:'before'}}}),getCommit:async()=>({data:{tree:{sha:'tree'}}}),
  createTree:async args=>{published=args;return {data:{sha:'newtree'}};},
  createCommit:async()=>({data:{sha:'next'}}),updateRef:async args=>{assert.ok(!args.force);assert.equal(args.ref,'heads/savy-live-quotes');}
 };
 const repos={getContent:async({path})=>({data:{content:Buffer.from(JSON.stringify(path===h.FILE?prior:{...payload,generated_at:checked_at})).toString('base64')}})};
 const input={github:{rest:{git,repos}},payload,now,core:{info(){},warning(x){warnings.push(x);}},
  context:{repo:{owner:'example',repo:'site'},ref:'refs/heads/main',workflow:'Intraday quotes'}};
 await publish(input);assert.equal(published.tree.length,1);assert.equal(warnings.length,0);
 prior={};await publish(input);assert.equal(warnings.length,1);assert.equal(published.tree.length,1);
 prior={...current,checked_at:at('19:55',tomorrow).toISOString()};
 // No Yahoo network dependency in tests. Return a valid 1d fixture for every symbol.
 const real=global.fetch,chart=await chartFixture();
 try{
  global.fetch=async url=>({ok:true,json:async()=>chart(new URL(url).pathname.split('/').at(-1),{interval:'1d'})});
  await publish(input);
 }finally{global.fetch=real;}
 assert.equal(published.base_tree,'tree');
 assert.deepEqual(published.tree.map(f=>f.path),['intraday-quotes.json',h.FILE]);
 const result=JSON.parse(published.tree[1].content);
 assert.deepEqual(result.rows,prior.rows);assert.equal(result.checked_at,new Date(now).toISOString());
});
test('intraday display ignores yesterday, premarket and future prices',async()=>{
 const [,,h]=await modules;
 const row=t=>({raw:{chart:{result:[{meta:{regularMarketTime:+t/1000,regularMarketPrice:42}}]}}});
 const market={SOXX:row(at('10:10')),SOXL:row(at('09:29')),SOXS:row(at('15:55','2026-12-11')),QQQ:row(at('10:12'))};
 assert.deepEqual(h.sessionQuotes(market,at('10:11')),[{symbol:'SOXX',price:42,at:at('10:10').toISOString()}]);
 assert.deepEqual(h.sessionQuotes(market,at('16:05')),[]);
});
