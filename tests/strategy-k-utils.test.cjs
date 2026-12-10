const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const engine=import('../js/strategy-k-engine.mjs'), calendar=import('../js/strategy-f-engine.mjs');
const d='2026-12-09',stamp='2026-12-09T22:30:00Z',day='2026-12-10';
const m=(x={})=>({soxx:100,sma50:100,ret1:0,ret2:0,ret3:0,soxl3:0,soxs3:0,prior_ret5:0,prior_vs50:0,qqq3:0,...x});
const publicData=name=>JSON.parse(fs.readFileSync(path.join(__dirname,'../data',name),'utf8'));
test('K four allocations use their own tested boundaries and strict inequalities',async()=>{
 const k=await engine;
 const a=(id,x)=>k.ruleProgress(m(x)).find(v=>v.id===id);
 assert.equal(a('MOM_SOXL',{ret2:.035,prior_ret5:.05}).allocation_pct,0);
 assert.equal(a('MOM_SOXL',{ret2:.035,prior_ret5:.10}).allocation_pct,50);
 assert.equal(a('MOM_SOXL',{ret2:.034999}).triggered,false);
 assert.equal(a('MOM_SOXS',{ret2:-.04,prior_vs50:-.06}).allocation_pct,100);
 assert.equal(a('MOM_SOXS',{ret2:-.04,prior_vs50:-.03}).allocation_pct,0);
 assert.equal(a('MOM_SOXS',{ret2:-.04,prior_vs50:-.06}).triggered,true);
 assert.equal(a('REB_SOXL',{soxx:100.01,ret1:-.006,soxl3:-.01}).triggered,true);
 assert.equal(a('REB_SOXL',{soxx:100,ret1:-.006,soxl3:-.01}).triggered,false);
 assert.equal(a('REB_SOXL',{soxx:105,ret1:-.006,soxl3:-.01}).allocation_pct,50);
 assert.equal(a('REB_SOXL',{soxx:104.99,ret1:-.006,soxl3:-.01}).allocation_pct,100);
 assert.equal(a('REB_SOXS',{soxx:99,ret1:.012,soxs3:-.01,ret3:-.005,qqq3:-.006}).allocation_pct,50);
 assert.equal(a('REB_SOXS',{soxx:99,ret1:.012,soxs3:-.01,ret3:-.005,qqq3:-.005}).allocation_pct,50);
 assert.equal(a('REB_SOXS',{soxx:99,ret1:.012,soxs3:-.01,ret3:-.005,qqq3:-.004}).allocation_pct,100);
 assert.equal(a('REB_SOXS',{soxx:99,ret1:.012,soxs3:0}).triggered,false);
});
test('Same direction is conditional on MOM (including 0%), opposite blocked, total at most 100%',async()=>{
 const k=await engine;
 const same=m({soxx:101,ret1:-.01,ret2:.05,soxl3:-.01});
 const closes={SOXL:52,SOXS:40};
 let orders=k.intendedOrders(same,day,closes,{});
 assert.deepEqual(orders.map(o=>[o.id,o.mode,o.allocation_pct,o.allocation_cap_pct,o.requires_mom_fill]),
 [['MOM_SOXL','primary',50,50,false],['REB_SOXL','conditional',100,50,true]]);
 assert.equal(orders[0].trigger.limit,50.7);
 assert.equal(orders[0].exit.type,'MOO');
 orders=k.intendedOrders({...same,prior_ret5:.06},day,closes,{});
 assert.deepEqual(orders.map(o=>[o.mode,o.allocation_cap_pct]),[['virtual',0],['conditional',100]]);
 const rx=m({soxx:96,ret1:.022,ret2:.044,soxs3:-.01});
 orders=k.intendedOrders(rx,day,closes,{});
 assert.deepEqual(orders.map(o=>[o.mode,o.allocation_cap_pct]),[['primary',50],['blocked_opposite',0]]);
 orders=k.intendedOrders(m({soxx:96,ret1:.022,ret2:-.044,soxs3:-.01,prior_vs50:-.055}),day,closes,{});
 assert.deepEqual(orders.map(o=>[o.mode,o.allocation_cap_pct]),[['primary',100],['blocked_capital',0]]);
 assert.equal(orders[0].stop_loss_pct,8);assert.equal(orders[0].exit.type,'MOC');
 assert.equal(k.rebThreshold('44,78'),46.13);
 assert.equal(k.rebThreshold('1e4'),null);
 orders=k.intendedOrders(same,day,closes,{SOXL:'splits'});
 assert.deepEqual(orders.map(o=>o.mode),['corporate_action','corporate_action']);
 assert.equal(orders[0].trigger.limit,null);
});
test('K aligns 51 sessions; prior five excludes signal date, prior MM50 uses previous 50 only',async()=>{
 const [k,e]=await Promise.all([engine,calendar]);
 const dates=[d];while(dates.length<51)dates.unshift(e.session(dates[0],-1));
 const data=Object.fromEntries(k.TICKERS.map(t=>[t,dates.map((d,i)=>({d,c:i+75,a:i+70}))]));
 const result=k.calculate(data,d,stamp);
 assert.equal(result.strategy_version,'K');
 assert.equal(result.metrics.prior_ret5,119/114-1);
 assert.equal(result.metrics.prior_vs50,119/94.5-1);
 assert.equal(result.metrics.sma50,95.5);
 assert.equal(result.metrics.ret3,120/117-1);
 assert.equal(result.metrics.qqq3,120/117-1);
 assert.equal(k.validPublicPlan(result),true);
 assert.equal(k.validPublicPlan({...result,private_account:1}),false);
 assert.equal(k.validPublicPlan({...result,calculated_at:'2026-12-09T20:30:00Z'}),false);
 data.QQQ.pop();
 assert.throws(()=>k.calculate(data,d,stamp),/QQQ/);
});
test('K published plan/history agree; F archive stays separate',async()=>{
 const k=await engine,p=publicData('strategy-f.json'),h=publicData('strategy-f-history.json'),c=publicData('strategy-f-curve.json');
 assert.equal(k.validPublicPlan(p),true);assert.equal(k.validPublicHistory(h),true);
 assert.equal(p.close_date,h.as_of);assert.equal(c.strategy_version,'K');assert.equal(c.status,'unavailable');
 assert.equal(k.validPublicPlan(publicData('strategy-f-archive-plan.json')),false);
 assert.equal(k.validPublicHistory(publicData('strategy-f-archive-history.json')),false);
 assert.equal(h.rows.some(x=>Object.hasOwn(x,'transactions')),false);
});
test('K minute simulation uses post-MOM window, virtual/unfilled reason and MOO reference',async()=>{
 const [k,{simulate}]=await Promise.all([engine,import('../scripts/refresh_strategy_k.mjs')]);
 const orders=k.intendedOrders(m({soxx:101,ret1:-.01,ret2:.05,soxl3:-.01,prior_ret5:.06}),day,{SOXL:50},{});
 const plan={trade_date:day,cutoff:'15:55',orders}, make=(open,high=open,low=open)=>({open,high,low});
 const bars=new Map([[day+' 09:30',make(50)],[day+' 09:35',make(50,54,48)],[day+' 09:36',make(52)],
 ['2026-12-11 09:30',make(55)]]);
 const market={SOXL:{actions:[],rows:[]}};
 const r=simulate(plan,'2026-12-11',{SOXL:bars},market);
 assert.deepEqual(r,[{status:'virtual_confirmed'},{status:'closed',entry:52,exit:55,return_pct:55/52-1,exit_type:'MOO'}]);
 for(let m=9*60+35;m<15*60+55;m++)bars.set(day+' '+String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'),make(60));
 assert.deepEqual(simulate(plan,'2026-12-11',{SOXL:bars},market),[{status:'unfilled'},{status:'blocked_mom'}]);
});
test('MOM SOXS stop derives from actual entry; missing pre-exit minutes do not invent a result',async()=>{
 const [k,{simulate}]=await Promise.all([engine,import('../scripts/refresh_strategy_k.mjs')]);
 const orders=k.intendedOrders(m({soxx:96,ret2:-.044,prior_vs50:-.04}),day,{SOXS:50},{});
 const plan={trade_date:day,cutoff:'15:55',orders};
 const bars=new Map([[day+' 09:35',{open:47.5,low:47,high:48}],[day+' 09:36',{open:40,low:39,high:42}]]);
 const market={SOXS:{actions:[],rows:[{d:day,c:41}]}};
 assert.deepEqual(simulate(plan,day,{SOXS:bars},market),[{status:'closed',entry:47.5,exit:40,return_pct:40/47.5-1,exit_type:'STOP_LOSS'}]);
 bars.delete(day+' 09:36');
 assert.deepEqual(simulate(plan,day,{SOXS:bars},market),[{status:'unavailable'}]);
 for(let m=9*60+36;m<16*60;m++)bars.set(day+' '+String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'),{open:47,low:46,high:48});
 assert.deepEqual(simulate(plan,day,{SOXS:bars},market),[{status:'closed',entry:47.5,exit:41,return_pct:41/47.5-1,exit_type:'MOC'}]);
});
test('K latest 20 preserve completed simulations across no-signal sessions; ignore virtual and open orders',async()=>{
 const [k,e]=await Promise.all([engine,calendar]);
 const days=['2026-12-09'];while(days.length<76)days.push(e.session(days.at(-1),1));
 const trade=(i,signal='MOM_SOXL')=>({signal,entry_date:days[i],exit_date:days[i+1],entry:10,exit:12,return_pct:12/10-1,exit_type:'MOO'});
 const prior={schema_version:1,strategy_version:'K',as_of:days[23],trades:Array.from({length:20},(_,i)=>trade(22-i))};
 const rowsForDay=(j,virt=false)=>{
  const ds=days.slice(j-50,j+1);
  const data=Object.fromEntries(k.TICKERS.map(t=>[t,ds.map((d,i)=>{
   const v=t==='SOXX'?(i===50?104:i===44&&virt?94:100):50;
   return {d,c:v,a:v};
  })]));
  return k.calculate(data,days[j],days[j]+'T22:30:00Z');
 };
 const executed=rowsForDay(56), virtual=rowsForDay(57,true), pending=rowsForDay(60);
 assert.equal(virtual.orders[0]?.mode,'virtual');
 const history={schema_version:3,strategy_version:'K',as_of:pending.close_date,rows:[
  {plan:pending,results:[{status:'pending'}]},
  {plan:virtual,results:[{status:'virtual_confirmed'}]},
  {plan:executed,results:[{status:'closed',entry:10,exit:12,return_pct:12/10-1,exit_type:'MOO'}]},
 ]};
 assert.equal(k.validPublicHistory(history),true);
 const current=k.collectRecentTrades(history,prior);
 assert.equal(k.validRecentTrades(current),true);
 assert.equal(current.as_of,days[60]);assert.equal(current.trades.length,20);
 assert.deepEqual(current.trades[0],trade(57));assert.deepEqual(current.trades.at(-1),trade(4));
 assert.deepEqual(k.collectRecentTrades(history,current),current);
 assert.equal(k.validRecentTrades({...current,trades:[current.trades[0],current.trades[0]]}),false);
 assert.equal(k.validRecentTrades({...current, strategy_version:'F'}),false);
 assert.equal(k.validRecentTrades({...current,trades:[{...current.trades[0],journal_account:1}]}),false);
 const live=publicData('strategy-k-trades.json');
 assert.equal(k.validRecentTrades(live),true);
 assert.equal(live.as_of,publicData('strategy-f-history.json').as_of);
});
test('K daily rollover advances the plan, history and latest-trades feed across a closed trade',async()=>{
 const [k,e,runner]=await Promise.all([engine,calendar,import('../scripts/refresh_strategy_k.mjs')]);
 const s='2026-12-10',firstTrade='2026-12-11',exitDate='2026-12-14',last='2026-12-15';
 const dates=[s];while(dates.length<52)dates.unshift(e.session(dates[0],-1));
 dates.push(firstTrade,exitDate,last);
 const closes=boom=>Object.fromEntries(k.TICKERS.map(t=>[t,dates.map(d=>{
  const v=t==='SOXX'?(boom&&d>=firstTrade?104:100):50;
  return {d,c:v,a:v};
 })]));
 const market=boom=>Object.fromEntries(Object.entries(closes(boom)).map(([t,rows])=>[t,{rows,actions:[]}]));
 const stamped=d=>d+'T22:30:00Z';
 const initial=runner.planAt(market(false),d,stamped(d));
 const seed={schema_version:3,strategy_version:'K',as_of:d,rows:[{plan:initial,results:[]}]};
 const day1=runner.planAt(market(false),s,stamped(s));
 assert.equal(day1.signal,null);
 const h1=await runner.projectHistory(market(false),day1,seed,async()=>({}));
 let feed=k.collectRecentTrades(h1,k.collectRecentTrades(seed));
 assert.equal(h1.as_of,s);assert.equal(feed.as_of,s);assert.deepEqual(feed.trades,[]);
 const day2=runner.planAt(market(true),firstTrade,stamped(firstTrade));
 assert.equal(day2.signal,'MOM_SOXL');
 const h2=await runner.projectHistory(market(true),day2,h1,async()=>({}));
 feed=k.collectRecentTrades(h2,feed);
 assert.equal(h2.rows[0].results[0].status,'pending');assert.deepEqual(feed.trades,[]);
 const bars=new Map([[exitDate+' 09:35',{open:48,high:48,low:48}],
  [last+' 09:30',{open:52,high:52,low:52}]]);
 const day3=runner.planAt(market(true),last,stamped(last));
 const h3=await runner.projectHistory(market(true),day3,h2,async requests=>{
  assert.ok(requests.SOXL.has(exitDate));assert.ok(requests.SOXL.has(last));return {SOXL:bars};
 });
 feed=k.collectRecentTrades(h3,feed);
 assert.equal(h3.as_of,last);assert.equal(feed.as_of,last);
 assert.deepEqual(feed.trades,[{signal:'MOM_SOXL',entry_date:exitDate,exit_date:last,entry:48,exit:52,
  return_pct:52/48-1,exit_type:'MOO'}]);
 assert.deepEqual(k.collectRecentTrades(h3,feed),feed);
});

test('K Yahoo snapshot has 20 nonzero signals, separate from prospective trades', async () => {
 const {validYahooSignals}=await import('../js/strategy-k-public.mjs');
 const feed=JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname,'../data/strategy-k-yahoo-signals.json'),'utf8'));
 assert.equal(validYahooSignals(feed),true);
 assert.equal(feed.rows.filter(r=>r.status==='closed').length,10);
 assert.equal(feed.rows.filter(r=>r.status==='blocked_opposite').length,6);
 assert.equal(feed.rows.filter(r=>r.status==='unfilled').length,4);
 assert.equal(validYahooSignals({...feed,rows:[{...feed.rows[0],allocation_pct:0},...feed.rows.slice(1)]}),false);
 assert.equal(validYahooSignals({...feed,rows:[feed.rows[0],...feed.rows.slice(0,19)]}),false);
});
