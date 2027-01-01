"use strict";
// Exercise the portal as a user. No automatic navigation helper and no private owner data.
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), http = require("node:http");
const {chromium, webkit} = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = path.resolve(__dirname, ".."), R = require("../js/portal-utils.js");
const fnbData=JSON.parse(fs.readFileSync(path.join(root,"data/fnb-analysis.json"),"utf8"));
const fnbOwn=require('../js/fnb-decision-utils.js').own(fnbData);
const fnbDefaultBenchmarks=['VBAL','VGRO','VEQT',...(fnbData.results.VFV?['VFV']:[])],fnbDefaultChartCount=4+fnbDefaultBenchmarks.length;
const fnbBeta=new Intl.NumberFormat("fr-CA",{minimumFractionDigits:2,maximumFractionDigits:2}).format(fnbData.pairwise.find(p=>p.portfolio==="10"&&p.comparable==="VBAL").beta_vs_comparable);
const types = {".html":"text/html", ".js":"text/javascript", ".mjs":"text/javascript", ".css":"text/css", ".json":"application/json", ".pdf":"application/pdf", ".png":"image/png"};
const server = http.createServer((req, res) => {
  const name = new URL(req.url, "http://localhost").pathname;
  const file = path.resolve(root, "." + (name === "/" ? "/index.html" : name));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {res.writeHead(404); res.end(); return;}
  res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream"); fs.createReadStream(file).pipe(res);
});
async function check(browser, engine) {
  const context = await browser.newContext({viewport: {width: 1440, height: 900}}), page = await context.newPage(), errors = [], requests = [];
  page.on("pageerror", error => errors.push(error.message)); page.on("request", req => requests.push(req.url()));
  await page.route("https://**", route => route.abort());
  // Exercise the no-entry case without depending on today's changing market snapshot.
  const noEntrySnapshot={
    strategy_version:'K-H4',mode:'paper',status:'verified',close_date:'2026-12-10',trade_date:'2026-12-11',
    verified_at:'2026-12-10T22:00:00Z',valid_until:'2026-12-11T20:55:00Z',
    metrics:{soxx:99,sma50:100,ret1:-.01,ret2:-.02,ret3:-.02,soxl3:-.03,soxs3:.03,
      prior_ret5:-.02,prior_vs50:-.02,prior_rs3:-.01},trades:[]
  };
  // Explicitly isolate the external hourly JSON, including its cache key.
  // The separate test below injects a fully verified hourly plan and ledger.
  await page.route("**/savy-live-quotes/strategy-k-h4.json*",route=>route.fulfill({status:404,body:"Fixture: no hourly feed"}));
  await page.route("**/data/strategy-k-h4-indicators.json",route=>route.fulfill({status:404,body:"Fixture: no indicator feed"}));
  await page.route("**/data/strategy-k-h4-session.json*",route=>route.fulfill({contentType:"application/json",json:noEntrySnapshot}));
  await page.route("**/data/committee-reports.json",route=>route.fulfill({contentType:"application/json",body:JSON.stringify({schema_version:1,editions:[]})}));
  const url = "http://127.0.0.1:" + server.address().port;
  await page.goto(url); await page.waitForFunction(() => document.querySelectorAll("#homeMarkets a").length === 6 && document.querySelectorAll(".indicator-card").length > 30);
  const go = async (section, tab) => {
    await page.locator('.portal-nav [data-page="' + section + '"]').click();
    if (tab) await page.locator('#page-' + section + ' .portal-tabs [data-tab="' + tab + '"]').click();
    assert.equal(await page.locator(".portal-page:visible").count(), 1);
    assert.equal(await page.locator('.portal-nav [aria-current="page"]').getAttribute("data-page"), section);
  };
  const shot = async name => {if (process.env.QA_SCREENSHOTS_DIR) {fs.mkdirSync(process.env.QA_SCREENSHOTS_DIR, {recursive:true}); await page.screenshot({path:path.join(process.env.QA_SCREENSHOTS_DIR, engine + "-" + name + ".png"),fullPage:true});}};
  assert.equal(await page.locator("#page-accueil").isVisible(), true);
  await page.waitForFunction(() => document.querySelectorAll("#homeNews .portal-headline").length > 0);
  await page.waitForFunction(() => document.querySelector("#fearGreedValue").textContent !== "—");
  await page.evaluate(() => document.fonts.ready);
  const home = await page.locator("#kpis").boundingBox();
  assert.ok(home.y + home.height <= 900, "The desktop first screen includes news, sentiment, analyses and macro readings: " + (home.y + home.height));
  const navPages = await page.locator(".portal-nav a").evaluateAll(items=>items.map(item=>item.dataset.page));
  assert.deepEqual(navPages,Object.keys(R.PAGES));
  assert.equal(navPages[navPages.indexOf("analyses")+1],"strategie-f");
  assert.equal(await page.locator(".portal-nav a").last().getAttribute("data-page"), "dashboard"); await shot("home-petrol");
  assert.equal(await page.locator("#fundAnalysisFrame").getAttribute("src"), null, "The report is not loaded on Home");
  await go("strategie-f");
  await page.locator("#strategyFTitle").waitFor();
  assert.equal(await page.locator("#strategyFTitle").textContent(),"Stratégie K-H4");
  await page.getByText("Les quatre règles",{exact:true}).waitFor();
  assert.equal(await page.locator("#strategie-k-h4-regles .kh4-check-icon").count(),8);
  await page.getByText('2 / 3 validées',{exact:true}).waitFor();
  await page.getByText('1 / 3 validée',{exact:true}).waitFor();
  assert.equal(await page.locator("#strategie-k-h4-regles li[data-state='met']").count(),3);

  assert.equal(await page.getByText("Horaire de séance",{exact:true}).count(),0);
  assert.equal(await page.getByRole("heading",{name:"Plan de séance"}).count(),0);
  const rebound=page.locator('#strategie-k-h4-regles article').filter({has:page.getByRole('heading',{name:'REB SOXL',exact:true})});
  await rebound.getByText('Seuil ≤ −0,60 %',{exact:true}).waitFor();
  await rebound.getByText('Paramètres d’ordre').click();
  await rebound.getByText('Protection du capital',{exact:true}).waitFor();
  await rebound.getByText('Paramètres d’ordre').click();
  const plan=await page.evaluate(async()=>{
    const {mountStrategy}=await import(new URL('js/strategy-k-h4-public.mjs',document.baseURI));
    const snapshot=await fetch(new URL('data/strategy-k-h4-session.json',document.baseURI)).then(r=>r.json());
    const panel=document.createElement('div');
    const paper={...snapshot,
      verified_at:'2026-12-10T22:00:00Z',valid_until:'2026-12-11T20:55:00Z',
      metrics:{...snapshot.metrics,soxx:101,sma50:100,ret1:-.008,soxl3:-.02},
      trades:[{rule:'REB SOXL',allocation_pct:50,status:'eligible'}]};
    const refresh=mountStrategy(panel,{paperSession:()=>paper,now:()=>new Date('2026-12-11T14:30:00Z')});
    refresh();
    const order=panel.querySelector('.kh4-execution .kh4-order');
    const result={title:order.querySelector('h4').textContent,checks:order.querySelectorAll('li[data-state="met"]').length,text:order.textContent,
      planFirst:panel.querySelector('#strategie-k-h4-plan').nextElementSibling.id==='strategie-k-h4-indicateurs'};
    paper.trades=[];refresh();result.hidden=!panel.querySelector('.kh4-execution');
    return result;
  });
  assert.equal(plan.title,'REB SOXL');
  assert.equal(plan.checks,3);
  assert.match(plan.text,/50 %.*STOP MARKET.*9 h 45.*5 %/);
  assert.ok(plan.planFirst&&plan.hidden);
  // Show a dated, closed paper position independently of static indicators.
  const hourly = await page.evaluate(async()=>{
    const {mountStrategy}=await import(new URL('js/strategy-k-h4-public.mjs',document.baseURI));
    const {makePlan}=await import(new URL('js/strategy-k-h4-rules.mjs',document.baseURI));
    const metrics={soxx:96,sma50:100,ret1:-.01,ret2:-.04,ret3:-.02,soxl3:-.03,soxs3:.03,
      prior_ret5:-.02,prior_vs50:-.14,prior_rs3:-.01};
    const plan=makePlan({source:'Yahoo Finance',close_date:'2026-12-15',verified_at:'2026-12-15T22:03:00Z',metrics});
    const row={rule:'REB SOXS',trade_date:'2026-12-14',close_date:'2026-12-11',allocation_pct:100,
      status:'closed',scheduled_exit_at:'2026-12-15T14:45:00.000Z',reference:10,level:10.3,
      entry_time:'09:37',entry:10.3,exit:11,exit_at:'2026-12-15T14:45:00.000Z',exit_kind:'scheduled'};
    const feed={schema_version:1,kind:'kh4_hourly',plan,checked_at:'2026-12-15T23:02:00Z',rows:[row]};
    const panel=document.createElement('div'),original=window.fetch;
    try{
      window.fetch=(url,options)=>String(url).includes('savy-live-quotes/strategy-k-h4.json')?
        Promise.resolve(new Response(JSON.stringify(feed))):original(url,options);
      const refresh=mountStrategy(panel,{now:()=>new Date('2026-12-15T23:03:00Z')});
      await refresh();await refresh();
      return {calls:panel.querySelector('#strategy-k-h4-monitor').textContent,
        tracking:panel.querySelector('.kh4-tracking').textContent,
        count:panel.querySelectorAll('#strategy-k-h4-trades tbody tr').length};
    }finally{window.fetch=original;}
  });
  assert.match(hourly.calls,/MOM SOXS à 0 %/);
  assert.match(hourly.tracking,/Suivi horaire.*REB SOXS.*Position fermée.*Net portefeuille/);
  assert.equal(hourly.count,1);


  await page.getByRole("button",{name:"Transactions",exact:true}).click();
  assert.equal(await page.locator('#strategy-k-h4-trades').evaluate(node=>node===document.activeElement),true);
  await page.getByRole("button",{name:"Simulation",exact:true}).click();
  await page.getByRole("heading",{name:"Historique simulé K-H4"}).waitFor();
  await page.getByText(/Aucune transaction K-H4 validée/).waitFor();
  const simulation=page.locator('#strategie-k-h4-historique');
  assert.equal(await simulation.evaluate(node=>node===document.activeElement),true);
  await simulation.getByText('Version prudente',{exact:true}).waitFor();
  const format=new Intl.NumberFormat("fr-CA",{style:"percent",minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:"exceptZero"});
  const history=JSON.parse(fs.readFileSync(path.join(root,"data/strategy-k-h4-prudent.json"),"utf8"));
  await simulation.locator('.kh4-history-stats').waitFor();
  assert.deepEqual(await simulation.locator('.kh4-history-stats dd').allTextContents(),[format.format(history.compound_net_pct/100),'19','1']);
  assert.equal(await simulation.locator('tbody tr').count(),20);
  assert.equal(await simulation.getByText('Non exécuté · Limite non retouchée',{exact:true}).count(),1);

  assert.equal(await page.locator("#strategie-k-archive").count(),0);
  const indicators=page.locator("#strategie-k-h4-indicateurs");
  assert.equal(await indicators.getByRole("heading",{name:"Indicateurs de séance"}).count(),1);
  assert.equal(await indicators.locator("dt").count(),11);
  assert.equal(await indicators.getByText("SOXX · 3 séances",{exact:true}).count(),1);
  for(const [i,row] of [...history.rows].reverse().entries()){
    const values=await simulation.locator("tbody tr").nth(i).locator("td").allTextContents();
    const gross=row.status==="closed"?row.exit/row.entry-1:null;
    assert.deepEqual(values.slice(-2),gross===null?["—","—"]:[format.format(gross),format.format(gross*row.allocation_pct/100)]);
  }
  assert.equal(await page.getByText("Backtests de K",{exact:true}).count(),0);
  assert.equal(await page.getByText("Archives · ancienne stratégie F",{exact:true}).count(),0);
  assert.equal(await page.locator("#fundAnalysisFrame").getAttribute("src"),null);
  assert.equal(await page.locator("#page-strategie-f a[href*='chatgpt.site']").count(),0);
  await go("analyses");
  const fundReport = page.frameLocator("#fundAnalysisFrame");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "petrol", "The new appearance is the default");
  assert.equal(await page.locator('[data-theme-choice="petrol"]').getAttribute("aria-pressed"), "true");
  await fundReport.locator('html[data-theme="petrol"]').waitFor();
  assert.equal(await fundReport.locator('html').evaluate(n=>getComputedStyle(n).backgroundColor), "rgb(247, 246, 242)");
  await shot("fnb-petrol");
  await page.locator('[data-theme-choice="dark"]').click();
  await fundReport.locator('html[data-theme="dark"]').waitFor();
  await shot("fnb-dark");
  assert.equal(await fundReport.locator('html').evaluate(n=>getComputedStyle(n).backgroundColor), "rgb(11, 16, 22)");
  await page.locator('[data-theme-choice="light"]').click();
  await fundReport.locator('html[data-theme="light"]').waitFor();
  await shot("fnb-light");
  assert.equal(await fundReport.locator('html').evaluate(n=>getComputedStyle(n).backgroundColor), "rgb(245, 246, 247)");
  await page.locator('[data-theme-choice="petrol"]').click();
  await fundReport.locator('html[data-theme="petrol"]').waitFor();
  await fundReport.locator('html[data-ready="true"]').waitFor();
  assert.equal(await fundReport.locator('.nav [data-tab]').first().textContent(), "Vue d’ensemble");
  assert.equal(await fundReport.locator("#allPortfolios").isVisible(), true);
  const additions=['prospective-2026-11-valeur-fcuv','prospective-2026-11-momentum-fcmo'];
  assert.match(await page.locator('#fundAnalysisFrame').getAttribute('src'),/v=20261106-portfolio-lists/);
  assert.deepEqual(await fundReport.locator('#allPortfolioBody [data-open-portfolio]').evaluateAll(ns=>ns.slice(0,2).map(n=>n.dataset.openPortfolio)),additions);
  for(const selector of ['summaryFocus','sectorFocus','ficheFocus']){
    assert.deepEqual(await fundReport.locator('#'+selector+' option:not([value="all"])').evaluateAll(ns=>ns.slice(0,2).map(n=>n.value)),additions);
  }
  await fundReport.locator('.nav [data-tab="decision"]').click();
  assert.deepEqual(await fundReport.locator('[data-decision-choice]').first().locator('option').evaluateAll(ns=>ns.slice(0,2).map(n=>n.value)),additions);
  for(const id of additions){
    await fundReport.locator('.nav [data-tab="portfolios"]').click();
    await fundReport.locator('#ficheFocus').selectOption(id);
    assert.equal(await fundReport.locator('[data-fiche="'+id+'"]').isVisible(),true);
    await fundReport.locator('.nav [data-tab="exposures"]').click();
    assert.equal(await fundReport.locator('#sectorFocus').inputValue(),id);
    await fundReport.locator('.nav [data-tab="overview"]').click();
    assert.equal(await fundReport.locator('#summaryFocus').inputValue(),id);
  }
  await fundReport.locator('#summaryFocus').selectOption('2');
  const priorSource=await page.locator('#fundAnalysisFrame').getAttribute('src');
  await page.route('**/data/fnb-analysis.json',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({...fnbData,order:[...fnbData.order,'new-publication']})}));
  await page.locator('#refreshButton').click();
  await page.waitForFunction(previous=>document.getElementById('fundAnalysisFrame').getAttribute('src')!==previous,priorSource);
  assert.match(await page.locator('#fundAnalysisFrame').getAttribute('src'),/refresh=/);
  await page.waitForFunction(()=>{const f=document.getElementById('fundAnalysisFrame');return f?.contentDocument?.documentElement?.dataset.ready==='true'&&f.contentWindow.location.href===new URL(f.getAttribute('src'),location.href).href;});
  await fundReport.locator('html[data-ready="true"]').waitFor();
  await page.unroute('**/data/fnb-analysis.json');

  assert.equal(await fundReport.locator('#decisionBody tr').count(),4);
  await fundReport.locator('.nav [data-tab="decision"]').click();
  assert.equal(await fundReport.locator('#decision .horizon-columns [data-open-portfolio]:visible').count(),15);
  await fundReport.locator('#decisionGoal').selectOption('balance');
  await fundReport.locator('#decisionDetails>summary').click();
  const riskSnapshot=require('../data/fnb-daily-risk.json'),sessions=riskSnapshot.daily_series.session_indices;
  const continuous=sessions.length>=252&&sessions.at(-1)-sessions[0]===sessions.length-1;
  assert.match(await fundReport.locator('#decisionPeriod').innerText(),continuous?/Backtest quotidien/:/Backtest mensuel/);
  assert.match(await fundReport.locator('#decisionSensitivity').innerText(),continuous?/variantes/:/Non estimable/);
  if(riskSnapshot.status==='stale')assert.match(await fundReport.locator('#decisionDataStatus').innerText(),/Données de risque en retard/);
  assert.match(await fundReport.locator('#decisionSources').innerText(),/2008/);
  await fundReport.locator('#decisionDetails>summary').click();
  await fundReport.locator('#decisionGoal').selectOption('');
  await fundReport.locator('.nav [data-tab="allPortfolios"]').click();
  assert.equal(await fundReport.locator("#allPortfolioBody tr").count(), fnbOwn.length+fnbDefaultBenchmarks.length);
  assert.equal(await fundReport.locator("#allPortfolioBody [data-open-portfolio]").count(), fnbOwn.length);
  assert.equal(await fundReport.locator("#monthlyTitle").count(),0);
  assert.equal(await fundReport.locator("[data-preference]").count(), fnbData.preference_ranking.entries.length);
  assert.equal(await fundReport.locator('[data-preference="5"]').first().textContent().then(t=>t.includes("Élan")), true);
  assert.equal(await fundReport.locator('[data-preference="10"], [data-preference="11"]').count(), 0);
  await fundReport.locator("#referenceSelect").selectOption("VBAL");
  assert.equal(await fundReport.locator('#decisionBody tr').count(),2,'60/40 comparisons stay in their own mandate');
  assert.equal(await fundReport.locator('#allPortfolioBody tr').filter({has:fundReport.locator('[data-open-portfolio="10"]')}).locator('td').nth(3).textContent(), fnbBeta);
  await fundReport.locator("#referenceSelect").selectOption("VEQT");
  await fundReport.locator('[data-overview-benchmark="FBAL"]').check();
  assert.equal(await fundReport.locator("#allPortfolioBody tr").count(), fnbOwn.length+fnbDefaultBenchmarks.length+1);
  await fundReport.locator('[data-overview-benchmark="FBAL"]').uncheck();
  await fundReport.locator('[data-all-sort="cagr"]').click();
  assert.equal(await fundReport.locator("#allPortfolioBody [data-open-portfolio]").first().getAttribute("data-open-portfolio"), [...fnbOwn].sort((a,b)=>fnbData.results[b].cagr-fnbData.results[a].cagr)[0]);
  await fundReport.locator('[data-all-sort="rank"]').click();
  assert.equal(await fundReport.locator("#allPortfolioBody [data-open-portfolio]").first().getAttribute("data-open-portfolio"), fnbData.preference_ranking.entries[0].id);
  await fundReport.locator('#allPortfolioBody [data-open-portfolio="2"]').click();
  assert.equal(await fundReport.locator('[data-fiche="2"] .holdings-section').isVisible(), true);
  for (let id=1;id<=11;id++) {
    assert.equal(await fundReport.locator('[data-fiche="'+id+'"] .holdings-section tbody tr').count(), 10);
    assert.ok((await fundReport.locator('[data-fiche="'+id+'"] .holdings-count').textContent()).includes("sociétés"));
  }
  assert.equal(await fundReport.locator('[data-fiche="1"] [data-fund="FEQT"] .fund-name').textContent(),"Fidelity All-in-One Equity ETF");
  assert.equal(await fundReport.locator('[data-fiche="1"] [data-fund="FEQT"] .fund-description').textContent(),"Actions mondiales");
  assert.equal(await fundReport.locator('.source-table [data-fund] .fund-name').count(),Object.keys(fnbData.fund_labels).length);
  await fundReport.locator('.nav [data-tab="portfolios"]').click();
  await fundReport.locator("#ficheFocus").selectOption("all");
  assert.equal(await fundReport.locator(".portfolio-card:visible").count(),fnbOwn.length);
  assert.ok(await fundReport.locator('.portfolio-card:visible [data-fund] .fund-name').count()>40);
  await shot("fnb-fund-grid");
  for(const width of [768,320]) {
    await page.setViewportSize({width,height:900});
    assert.ok(await fundReport.locator('html').evaluate(n=>n.scrollWidth<=n.clientWidth),"Fund identities fit at "+width);
  }
  await shot("fnb-fund-grid-mobile");
  await page.setViewportSize({width:1440,height:900});

  await fundReport.locator('.nav [data-tab="overview"]').click();
  const fundNames = ["Horizon", "Équilibre", "Tempo", "Latitude", "Élan", "Synergie", "Conviction", "Dynamique 110", "Audace 120", "60/40", "80/20"];
  for (const [index, name] of fundNames.entries()) {
    const id = String(index + 1);
    assert.equal(await fundReport.locator('[data-fiche="' + id + '"] h3').textContent(), "SAVY " + name);
    assert.ok((await fundReport.locator('#ficheFocus option[value="' + id + '"]').textContent()).includes("SAVY " + name));
    for (const chart of ["risk", "growth"]) {
      assert.ok((await fundReport.locator('#' + chart + '-series-' + id).getAttribute("aria-label")).includes("SAVY " + name));
    }
  }
  assert.ok((await fundReport.locator('#statsBody [data-open-portfolio="2"]').textContent()).includes("Équilibre"));
  assert.ok((await fundReport.locator('#growthReadout [data-portfolio="11"]').textContent()).includes("80/20"));
  assert.equal(await fundReport.locator("#riskSvg .risk-point:visible").count(), fnbDefaultChartCount);
  for (const ticker of fnbDefaultBenchmarks) {
    assert.equal(await fundReport.locator('#compass .benchmark-controls [data-series="' + ticker + '"]').isVisible(), true);
    assert.equal(await fundReport.locator('#capital .benchmark-controls [data-series="' + ticker + '"]').isVisible(), true);
  }
  await fundReport.locator("#compass .chart-chooser summary").click();
  await fundReport.locator("#risk-series-6").check();
  await fundReport.locator("#compass .chart-chooser summary").click();
  assert.equal(await fundReport.locator("#riskSvg .risk-point:visible").count(), fnbDefaultChartCount+1);
  assert.equal(await fundReport.locator("#growthSvg .wealth-line:visible").count(), fnbDefaultChartCount, "Each report chart keeps its own selection");
  await fundReport.locator("#summaryFocus").selectOption("10");
  await fundReport.locator("#referenceSelect").selectOption("VBAL");
  assert.equal(await fundReport.locator("#summaryMetrics .kpi").nth(3).locator("strong").textContent(), fnbBeta);
  await fundReport.locator('#compass .benchmark-controls [data-series="VGRO"]').uncheck();
  assert.equal(await fundReport.locator('#capital .benchmark-controls [data-series="VGRO"]').isChecked(), true);
  await fundReport.locator('#compass .benchmark-controls [data-series="VGRO"]').check();
  await fundReport.locator("#capitalInput").fill("12 500,50");
  assert.equal(await fundReport.locator("#capitalError").isVisible(), false);
  await fundReport.locator('.nav [data-tab="exposures"]').click();
  assert.equal(await fundReport.locator("#exposures").isVisible(), true);
  assert.equal(await fundReport.locator('#riskSnapshotTitle').isVisible(),true);
  assert.equal(await fundReport.locator('.risk-snapshot-metrics>div').count(),4);
  assert.equal(await fundReport.locator('[data-risk-contribution]').count(),4);
  assert.equal(await fundReport.locator("#overview").isVisible(), false);
  await fundReport.locator("#sectorFocus").selectOption("11");
  assert.equal(await fundReport.locator("#geoValues tr").count(), 9);
  await fundReport.locator('.nav [data-tab="portfolios"]').click();
  await fundReport.locator("#ficheFocus").selectOption("10");
  assert.equal(await fundReport.locator('[data-fiche="10"]').isVisible(), true);
  assert.ok((await fundReport.locator('[data-fiche="10"] .asset-mix').textContent()).includes("Actions"));
  await fundReport.locator('.nav [data-tab="overview"]').click();
  await go("accueil"); await go("analyses");
  assert.equal(await fundReport.locator("#risk-series-6").isChecked(), true, "Returning preserves report choices");
  await go("accueil");
  await page.locator('#kpis .kpi[data-id="VIXCLS"] button').click();
  assert.match(await page.locator('#detailCategory').textContent(), /VIXCLS/); await page.keyboard.press("Escape");
  await page.locator('[data-theme-choice="light"]').click(); assert.equal(await page.locator("html").getAttribute("data-theme"), "light"); await shot("home-light");
  await page.locator("#homeNews a").first().click(); assert.equal(await page.locator("#briefingCard").isVisible(), true);
  assert.equal(await page.locator("#briefingAudio").isVisible(), true);
  await go("marches", "breadth");
  await page.waitForSelector('#breadthGrid .breadth-card svg');
  assert.equal(await page.locator('#breadthGrid .breadth-card').count(),4);
  assert.equal(await page.locator('#breadthGrid [data-breadth-sma]').count(),16);
  const breadthFirst=page.locator('#breadthGrid svg').first();
  const breadthReading=page.locator('.breadth-reading').first();
  const latestBreadth=await breadthReading.innerText();await breadthFirst.press('Home');
  assert.notEqual(await breadthReading.innerText(),latestBreadth,'Keyboard selection changes the actual historical observation');
  await breadthFirst.press('End');
  for(const period of ['1M','3M','6M','1Y','ALL']){await page.locator('[data-breadth-period="'+period+'"]').click();assert.equal(await page.locator('#breadthGrid .breadth-card svg').count(),4);}
  assert.equal(await page.locator('[data-breadth-rsi="14"]').count(),4);
  assert.equal(await page.locator('.breadth-card').filter({hasText:'RSI affiché au'}).count(),4,'RSI provenance identifies the date of the displayed observation');
  assert.equal(await page.locator('[data-rsi-threshold="30"]').count(),4);
  assert.equal(await page.locator('[data-rsi-threshold="70"]').count(),4);
  await page.locator('#breadthSmaChoice').selectOption('200');assert.equal(await page.locator('[data-breadth-sma]').count(),4);
  await page.locator('#breadthMarketChoice').selectOption('emerging');assert.equal(await page.locator('.breadth-card').count(),1);
  await page.locator('[data-breadth-period="10Y"]').click();
  // Derive the calendar window from the dated snapshot, not a fixed year.
  // The first traded date can advance at year-end or after a holiday.
  const emerging=JSON.parse(fs.readFileSync(path.join(root,"data/market-breadth.json"),"utf8")).markets.find(m=>m.id==="emerging");
  const breadthDates=[...new Set([...emerging.history,...(emerging.preliminary||[])].map(p=>p.date))].sort();
  const endDate=breadthDates.at(-1), [endYear,endMonth,endDay]=endDate.split("-").map(Number);
  const cutoffDate=new Date(Date.UTC(endYear-10,endMonth-1,Math.min(endDay,new Date(Date.UTC(endYear-10,endMonth,0)).getUTCDate()))).toISOString().slice(0,10);
  const startDate=breadthDates.find(d=>d>=cutoffDate);
  assert.ok(startDate&&startDate<endDate,"The ten-year window contains dated history");
  const [firstLabel,lastLabel]=await page.evaluate(dates=>dates.map(d=>new Date(d+"T12:00:00Z").toLocaleDateString("fr-CA",{month:"short",year:"2-digit",timeZone:"America/Toronto"})),[startDate,endDate]);
  assert.equal(await page.locator('.breadth-card svg text.breadth-axis[text-anchor="start"]').textContent(),firstLabel,"Ten-year axis starts at the first observed session within its rolling window");
  assert.ok((await page.locator('.breadth-card svg text.breadth-axis[text-anchor="end"]').allTextContents()).includes(lastLabel),"Ten-year axis ends at the latest dated observation");
  await page.locator('#breadthMarketChoice').selectOption('ALL');await page.locator('#breadthSmaChoice').selectOption('ALL');
  await shot("market-breadth");
  await go("marches", "rates");
  const oddsNow = new Date().toISOString(), oddsDay = oddsNow.slice(0,10), oddsMeeting = new Date(Date.now()+14*86400000).toISOString().slice(0,10);
  let oddsMode = "new";
  const newOdds = {schema_version:1,kind:"rate_odds",generated_at:oddsNow,decisions:["fed","canada"].map(id=>({id,meeting_date:oddsMeeting,as_of:oddsDay,hike:20,hold:75,cut:5,status:"fresh",methodology:id==="fed"?"SOFR OIS":"CORRA OIS"}))};
  await page.route("**/data/rate-odds.json?*", route => oddsMode === "offline" ? route.fulfill({status:503,body:"{}"}) : route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(oddsMode === "older" ? {...newOdds,generated_at:new Date(Date.parse(oddsNow)-60000).toISOString(),decisions:newOdds.decisions.map(row=>({...row,hike:99,hold:1,cut:0}))} : newOdds)}));
  const refresh = async () => {await page.locator("#refreshButton").click();await page.waitForFunction(()=>!document.getElementById("refreshButton").disabled);};
  await refresh();
  assert.equal(await page.locator("#rateOdds .odds-line strong").first().textContent(), "20 %");
  oddsMode = "offline";await refresh();
  assert.equal(await page.locator("#rateOdds .odds-line strong").first().textContent(), "20 %");
  assert.match(await page.locator("#rateOdds").innerText(),/dernière valeur conservée/);
  oddsMode = "older";await refresh();
  assert.equal(await page.locator("#rateOdds .odds-line strong").first().textContent(), "20 %");
  await page.unroute("**/data/rate-odds.json?*");
  await shot("rates");
  await go("marches", "indices");
  await page.locator("#marketSelect").selectOption("FEQT");
  await page.locator("#marketShowAll").click();
  assert.equal(await page.locator(".market-card:visible").count(), 6);
  await page.locator('#marketRanges [data-range="1Y"]').click();
  assert.equal(await page.locator(".market-card:visible").count(), 6, "Range changes retain the full view");
  await shot("all-indices");
  await page.locator("#marketShowAll").click();
  assert.equal(await page.locator(".market-card:visible").count(), 1);
  assert.equal(await page.locator("#marketSelect").inputValue(), "FEQT", "Returning retains the chosen index");
  await page.locator('#marketRanges [data-range="1M"]').click();
  assert.equal(await page.locator(".market-card:visible").count(), 1);
  assert.equal(await page.locator('.market-card[data-id="FEQT"] svg').isVisible(), true);
  await page.locator("#marketExpand").click(); assert.equal(await page.locator("#expandDialog").evaluate(n=>n.open), true);
  await page.locator('#expandDialog #marketRanges [data-range="3M"]').click();
  assert.equal(await page.locator('#expandDialog .market-card[data-id="FEQT"] svg').isVisible(), true);
  await page.locator("#closeExpand").click();
  assert.equal(await page.locator('#marketRanges [data-range="3M"]').getAttribute("aria-pressed"), "true"); await shot("markets");
  await go("marches", "economy");
  const count = await page.locator(".indicator-card").count();
  assert.equal(count, 42); assert.equal(await page.locator(".indicator-card:visible").count(), count);
  const recession = page.locator('.indicator-card[data-id="NYFEDRECPROB"]');
  assert.equal(await recession.isVisible(), true);
  assert.match(await recession.locator(".observation-date").textContent(), /Calcul : .+ · Horizon :/);
  assert.equal(await recession.locator(".card-bottom a").getAttribute("href"), "https://www.newyorkfed.org/research/capital_markets/ycfaq");
  assert.equal(await page.locator("#indicatorSelect,#macroCompare,#macroPaging").count(), 0);
  for (const id of ["DGS10", "VIXCLS", "INDPRO", "NASDAQXAU", "VXEEMCLS", "DTWEXBGS", "DCOILWTICO", "URANIUMSPOT"]) {
    await page.locator('.indicator-card[data-id="' + id + '"]').scrollIntoViewIfNeeded();
    await page.locator('.indicator-card[data-id="' + id + '"] svg').waitFor({state: "visible"});
  }
  await page.locator('.indicator-card[data-id="DGS10"] .detail-button').click();
  for (const key of ["1D", "1W", "1M", "3M", "6M", "YTD", "1Y", "2Y", "5Y"]) assert.equal(await page.locator('#detailRanges [data-range="' + key + '"]').isVisible(), true);
  await page.locator('#detailRanges [data-range="6M"]').click(); await page.keyboard.press("Escape");
  await shot("economy");
  const sentimentNode = await page.locator("#fearGreed").elementHandle();
  await go("dashboard");
  assert.equal(await page.locator(".market-card:visible").count(), 6);
  assert.equal(await page.locator(".indicator-card:visible").count(), count);
  for (const selector of ["#kpis", "#fearGreed", ".policy-odds", "#briefingCard", "#portfolio", "#yieldCurves", "#indicators", ".resources", "#polymarket", "#propertyReport", "#weeklyReports"]) {
    assert.equal(await page.locator(selector).isVisible(), true, "Full dashboard shows " + selector);
    assert.equal(await page.locator(selector).count(), 1, "One live component for " + selector);
  }
  assert.equal(await page.evaluate(node=>node===document.getElementById("fearGreed"), sentimentNode), true);
  await page.locator('#marketRanges [data-range="1M"]').click();
  assert.equal(await page.locator(".market-card:visible").count(), 6, "Refresh keeps all markets visible");
  await page.locator('#rangeControls [data-range="1Y"]').click();
  assert.equal(await page.locator(".indicator-card:visible").count(), count, "Refresh keeps all macro charts visible");
  await shot("dashboard");
  await go("marches", "indices"); assert.equal(await page.locator(".market-card:visible").count(), 1);
  assert.equal(await page.locator("#marketSelect").inputValue(), "FEQT");
  await go("marches", "economy"); assert.equal(await page.locator(".indicator-card:visible").count(), count);
  await go("accueil"); assert.equal(await page.locator("#fearGreed").isVisible(), true);
  assert.equal(await page.evaluate(node=>node===document.getElementById("fearGreed"), sentimentNode), true);
  await page.goto(url + "/#view=dashboard&tab=overview"); await page.reload();
  await page.waitForFunction(()=>document.querySelectorAll(".indicator-card").length>30).catch(async error=>{
    console.error("Dashboard reload diagnostics",JSON.stringify({errors,state:await page.evaluate(()=>({cards:document.querySelectorAll('.indicator-card').length,status:document.getElementById('updated')?.textContent,ready:document.readyState,search:document.getElementById('searchInput')?.value,body:document.body.dataset.page}))}));throw error;
  });
  assert.equal(await page.locator(".indicator-card:visible").count(), count, "Direct dashboard bookmarks open every chart");
  await go("accueil"); await sentimentNode.dispose();
  await go("immobilier"); assert.equal(await page.locator('#propertyReportsGrid [data-report-kind="real_estate"]').isVisible(), true);
  await go("recherche"); assert.equal(await page.locator('#weeklyReportsGrid [data-report-kind="stocks"]').isVisible(), true);
  assert.equal(await page.locator("#researchPlan").isVisible(),true);
  assert.equal(await page.locator("#researchPlan .research-schedule-card").count(),2);
  assert.deepEqual(await page.locator("#researchPlan .research-time").allTextContents(), ["Mercredi · 22 h", "Mercredi · 22 h"]);
  assert.match(await page.locator("#researchPlan").innerText(),/une seule livraison.*Toronto/s);
  assert.doesNotMatch(await page.locator("#researchPlan").innerText(),/22 h UTC|16 h 30/);
  assert.equal(await page.locator('#page-recherche [data-tab="strategies"]').count(),0);
  await page.locator("#researchStrategies summary").click();
  assert.match(await page.locator("#researchStrategies").innerText(),/30 % · 25 % · 20 % · 15 % · 10 %/);
  await page.locator("#researchStrategies summary").click();
  await page.locator(".weekly-stock summary").first().click(); assert.equal(await page.locator(".weekly-stock-details").first().getAttribute("open"), ""); await shot("research");
  await go("recherche", "archives"); assert.ok(await page.locator('#page-recherche .portal-archives a').count() >= 1);
  for (const anchor of await page.locator(".portal-archives a").all()) {const response = await page.request.get(url + "/" + await anchor.getAttribute("href")); assert.equal(response.status(), 200); assert.match(response.headers()["content-type"], /pdf/);}
  await go("polymarket"); assert.equal(await page.locator("#polymarket").isVisible(), true); await shot("polymarket");
  await page.goBack(); assert.equal(await page.locator("#panel-recherche-archives").isVisible(), true); await page.goForward(); assert.equal(await page.locator("#polymarket").isVisible(), true);
  await page.keyboard.press("Control+k"); assert.equal(await page.locator("#searchInput").evaluate(n=>n===document.activeElement), true);

  // Synthetic import exercises the real private positions path, with no owner holdings.
  const positions = {positions:[{ticker:"FEQT",quantity:2,average_cost:10}]};
  await page.goto(url + "/#positions=" + Buffer.from(JSON.stringify(positions)).toString("base64url"));
  await page.reload();
  await page.waitForFunction(()=>!document.querySelector("#portfolioContent").hidden);
  assert.equal(await page.locator("#page-portefeuilles").isVisible(), true); assert.ok(!page.url().includes("positions="));
  await page.locator('#portfolioRanges [data-range="1M"]').click();
  await page.locator("#portfolioExpand").click(); assert.equal(await page.locator("#expandDialog #portfolioChart svg").isVisible(), true); await page.keyboard.press("Escape");
  await go("portefeuilles", "positions"); await page.locator("#portfolioPositionsToggle").click(); assert.equal(await page.locator("#portfolioPositions").isVisible(), true);
  await go("portefeuilles", "allocations"); await page.locator("#portfolioHeatmapTiles button").first().waitFor({state:"visible"});
  await go("portefeuilles", "performance"); assert.equal(await page.locator("#portfolioRisk").isVisible(), true);
  await go("portefeuilles", "transactions"); assert.match(await page.locator("#panel-portefeuilles-transactions").innerText(), /Aucun journal/);
  const portfolioTabs = page.locator("#page-portefeuilles .portal-tabs [data-tab]");
  assert.deepEqual((await portfolioTabs.evaluateAll(tabs => tabs.map(tab => tab.dataset.tab))).slice(-2), ["transactions", "analysis"]);
  await go("portefeuilles", "analysis");
  assert.equal(await page.locator("#panel-portefeuilles-analysis").isVisible(), true);
  assert.match(await page.locator("#panel-portefeuilles-analysis").innerText(), /Analyse du portefeuille/);
  assert.equal(await page.locator("#portfolioBriefingCards .portfolio-briefing-card").count(), 3);
  assert.equal(await page.locator("#portfolio .portfolio-choice").isVisible(), false);
  assert.equal(await page.locator("#portfolio .portfolio-overview").isVisible(), false);
  assert.equal(await page.locator('.committee-nav [role="tab"]').count(), 7);
  assert.match(await page.locator(".portfolio-briefing-cadence").innerText(), /jeudi.*3 h/);
  await page.locator('#portfolioBriefingCards [data-committee-section="os"]').click();
  assert.equal(await page.locator("#portfolioBriefingPanel-os").isVisible(), true);
  assert.equal(await page.locator("#portfolioBriefingPanel-summary").isVisible(), false);
  await page.locator('#portfolioBriefingTab-summary').click();
  assert.match(await page.locator("#portfolioBriefingStatus").innerText(), /Aucune édition/);
  assert.match(await page.locator("#portfolioBriefingArchives").innerText(), /Aucune édition/);
  const saveBriefing = async () => {
    await page.locator("#portfolioBriefingSave").click();
    await page.waitForFunction(()=>/Édition enregistrée|Enregistrement impossible/.test(
      document.getElementById("portfolioBriefingFormStatus").textContent));
    const message = await page.locator("#portfolioBriefingFormStatus").textContent();
    assert.match(message, /Édition enregistrée/, "Review form did not save: " + message);
  };
  await page.locator("#portfolioBriefingAdd").click();
  await page.locator("#portfolioBriefingDate").fill("2026-11-03");
  await page.locator("#portfolioBriefingText").fill("Synthèse des changements.\\nOS : allocation.\\nJMC : risque.\\nMCL : résultats.");
  await saveBriefing();
  assert.match(await page.locator("#portfolioBriefingLatestTitle").innerText(), /3 novembre 2026/);
  assert.match(await page.locator("#portfolioBriefingContent").innerText(), /OS : allocation/);
  assert.equal(await page.locator("#portfolioBriefingArchives .portfolio-briefing-archive-row").count(), 1);
  await page.locator("#portfolioBriefingAdd").click();
  const committeeFixture={schema_version:1,date:"2026-11-05",data_date:"2026-11-04",finviz_date:"2026-11-04",
    pdf_url:"https://chatgpt.com/library?file_id=libfile_test_committee_report&account_id=personal",
    sections:{summary:"ÉDITION SYNTHÉTIQUE DE TEST.\n\n<img src=x onerror=alert(1)>",os:"### Valorisation\n\nAnalyse OS de test.",jmc:"Analyse JMC de test.",mcl:"Analyse MCL de test.",
      comparison:"Comparaison de test.",optimization:"Scénarios de test.",recommendations:"| Actif | Décision |\n| --- | --- |\n| TEST | Conserver |",follow_up:"Suivi de test.",outlook:"Catalyseurs de test.",methodology:"Source de test."}};
  await page.locator("#portfolioBriefingImport").setInputFiles({name:"comite-test-2026-11-05.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(committeeFixture))});
  await page.waitForFunction(()=>document.getElementById("portfolioBriefingDate").value==="2026-11-05"
    && document.getElementById("portfolioBriefingFormStatus").textContent.includes("Rapport chargé"));
  await saveBriefing();
  assert.match(await page.locator("#portfolioBriefingLatestTitle").innerText(), /5 novembre 2026/);
  assert.match(await page.locator("#portfolioBriefingMeta").innerText(), /4 novembre 2026/);
  assert.equal(await page.locator("#portfolioBriefingContent img").count(), 0);
  assert.equal(await page.locator("#portfolioBriefingPdf").getAttribute("href"),committeeFixture.pdf_url);
  await page.locator("#portfolioBriefingTab-os").click();
  assert.match(await page.locator("#portfolioBriefingPanel-os").innerText(), /Analyse OS de test/);
  assert.equal(await page.locator("#portfolioBriefingPanel-jmc").isVisible(), false);
  await page.locator("#portfolioBriefingTab-jmc").click();
  await page.locator('#portfolioBriefingPanel-jmc a[data-committee-portfolio="2"]').first().click();
  assert.equal(await page.locator('.portfolio-choice [data-portfolio-id="2"]').getAttribute("aria-pressed"),"true");
  assert.equal(await page.locator("#panel-portefeuilles-positions").isVisible(),true);
  assert.equal(await page.locator("#portfolioBriefingTab-os").textContent(),"OS · FEQT");
  await go("portefeuilles","analysis");
  await page.locator("#portfolioBriefingTab-os").click();
  await page.locator('#portfolioBriefingPanel-os a[data-committee-portfolio="1"]').first().click();
  assert.equal(await page.locator('.portfolio-choice [data-portfolio-id="1"]').getAttribute("aria-pressed"),"true");
  await go("portefeuilles","analysis");
  await page.locator("#portfolioBriefingTab-decisions").click();
  assert.equal(await page.locator("#portfolioBriefingPanel-decisions table").count(),1);
  await page.locator("#portfolioBriefingTab-reports").click();
  assert.equal(await page.locator("#portfolioBriefingArchives .portfolio-briefing-archive-row").count(),2);
  await page.locator('#portfolioBriefingArchives [data-briefing-date="2026-11-03"]').click();
  assert.match(await page.locator("#portfolioBriefingContent").innerText(), /MCL : résultats/);
  await page.reload();
  await page.locator('.portal-nav [data-page="portefeuilles"]').click();
  await page.locator('#page-portefeuilles .portal-tabs [data-tab="analysis"]').click();
  assert.match(await page.locator("#portfolioBriefingLatestTitle").innerText(), /5 novembre 2026/);
  assert.equal(await page.locator("#portfolioBriefingArchives .portfolio-briefing-archive-row").count(), 2);
  await page.locator("#portfolioBriefingEdition").selectOption("2026-11-03");
  assert.match(await page.locator("#portfolioBriefingContent").innerText(), /MCL : résultats/);
  await page.evaluate(() => localStorage.removeItem("savy:portfolio-private-briefings:v1"));
  await page.reload();
  await page.locator('.portal-nav [data-page="portefeuilles"]').click();
  await page.locator('#page-portefeuilles .portal-tabs [data-tab="analysis"]').click();
  assert.match(await page.locator("#portfolioBriefingStatus").innerText(), /Aucune édition/);
  assert.equal(await page.locator("#panel-portefeuilles-transactions").isVisible(), false);
  assert.equal(await page.locator("#page-portefeuilles .portal-tabs [data-tab='analysis']").getAttribute("aria-current"), "page");
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("tab"), "analysis");
  await go("dashboard");
  for (const tab of Object.keys(R.PAGES.portefeuilles.tabs)) assert.equal(await page.locator("#panel-portefeuilles-" + tab).isVisible(), true);
  await page.locator('#portfolioRanges [data-range="1M"]').click();
  await page.locator("#portfolioChart svg").waitFor({state: "visible"});
  assert.equal(await page.locator("#portfolioChart svg").isVisible(), true);
  await page.locator("#portfolioExpand").click(); assert.equal(await page.locator("#expandDialog #portfolioRisk").isVisible(), true); await page.keyboard.press("Escape");
  await go("portefeuilles", "positions"); assert.equal(await page.locator("#panel-portefeuilles-allocations").isVisible(), false);
  await go("portefeuilles"); await shot("portfolio");
  const syntheticKey = "synthetic-test-key-never-a-real-credential";
  await page.goto(url + "/#portfolio-key=" + syntheticKey + "&portfolio=2");
  await page.reload();
  await go("immobilier", "archives"); assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("portfolio-key"), syntheticKey);
  await page.reload(); assert.equal(await page.locator("#panel-immobilier-archives").isVisible(), true);
  assert.ok(requests.every(value=>!value.includes(syntheticKey) && !value.includes("positions=")), "Private fragments never reach requests");
  for (const width of [375, 320]) {
    await page.setViewportSize({width, height:812});
    for (const [section, config] of Object.entries(R.PAGES)) {
      await go(section);
      for (const tab of Object.keys(config.tabs)) {
        if (Object.keys(config.tabs).length > 1) await page.locator('#page-' + section + ' .portal-tabs [data-tab="' + tab + '"]').click();
        // Measure after the resized page and its chart observers have painted.
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        const overflow = await page.evaluate(()=>({width:innerWidth, scroll:document.documentElement.scrollWidth,
          root:{client:document.documentElement.clientWidth,offset:document.documentElement.offsetWidth},body:{client:document.body.clientWidth,scroll:document.body.scrollWidth},viewport:visualViewport?.width,focused:document.activeElement?.id,
          scrollers:document.documentElement.scrollWidth <= innerWidth ? [] : [...document.querySelectorAll("body *")].filter(n=>n.clientWidth>0 && n.scrollWidth>n.clientWidth+1).slice(0,20).map(n=>({tag:n.tagName,id:n.id,classes:String(n.className),width:n.clientWidth,scroll:n.scrollWidth,overflow:getComputedStyle(n).overflowX})),
          offenders:document.documentElement.scrollWidth <= innerWidth ? [] : [...document.querySelectorAll("body *")].filter(n=>n.getBoundingClientRect().right>innerWidth+.5 && n.getBoundingClientRect().width>0).slice(0,15).map(n=>({tag:n.tagName,id:n.id,classes:String(n.className),text:n.textContent.slice(0,80),parent:n.parentElement?.className,right:n.getBoundingClientRect().right,width:n.getBoundingClientRect().width}))}));
        if (overflow.scroll > overflow.width) console.log("PORTAL_OVERFLOW_IMAGE " + (await page.screenshot()).toString("base64"));
        assert.equal(overflow.scroll > overflow.width, false, engine + " overflow " + width + " " + section + "/" + tab + " " + JSON.stringify(overflow));
        const nav = await page.locator(".portal-nav").boundingBox(); assert.ok(nav.y >= 700 && nav.y + nav.height <= 813, "iPhone navigation stays on screen");
      }
    }
    await go("accueil"); await shot("mobile-" + width);
    await go("analyses");
    for(const view of ["allPortfolios","overview","exposures","portfolios","performance","frontier","decision","methods"]){
      await fundReport.locator('.nav [data-tab="'+view+'"]').click();
      if(view==="performance")await fundReport.locator('#performance[data-ready="true"]').waitFor();
      if(view==="frontier")await fundReport.locator('#frontier[data-ready="true"]').waitFor({timeout:90000});
      await page.waitForFunction(()=>{
        const f=document.getElementById("fundAnalysisFrame"),content=f.contentDocument?.querySelector(".wrap");
        return content&&Math.abs(f.clientHeight-(Math.ceil(content.getBoundingClientRect().height)+1))<2;
      });
      assert.equal(await page.locator("#fundAnalysisFrame").evaluate(n=>getComputedStyle(n).borderTopWidth),"0px");
      assert.ok(await fundReport.locator("html").evaluate(n=>n.scrollHeight<=n.clientHeight+2),"FNB has no second vertical page "+width+" "+view);
      assert.ok(await fundReport.locator(".nav").evaluate(n=>n.scrollWidth<=n.clientWidth),"All FNB tabs fit without horizontal navigation "+width);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    }
    await fundReport.locator('.nav [data-tab="allPortfolios"]').click();
    await page.waitForFunction(()=>{const f=document.getElementById("fundAnalysisFrame");return Math.abs(f.clientHeight-(Math.ceil(f.contentDocument.querySelector(".wrap").getBoundingClientRect().height)+1))<2;});
    await shot("fnb-mobile-"+width);
  }
  assert.deepEqual(errors, []);
  console.log(engine + ": nine sections, compact home and complete dashboard, charts/periods/expansion, reports/archives, all portfolio views, keyboard/back/reload, fragment privacy and 375/320px layouts passed.");
  await context.close();
}
(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  for (const [engine, type] of [["chromium", chromium], ...(process.env.PORTAL_WEBKIT === "1" ? [["webkit", webkit]] : [])]) {
    const browser = await type.launch({headless:true}); try {await check(browser, engine);} finally {await browser.close();}
  }
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>server.close());
