const el=(tag,text,cls)=>{
 const n=document.createElement(tag);
 if(text!==undefined)n.textContent=text;
 if(cls)n.className=cls;
 return n;
};
const rules=[
 ['MOM SOXL',['SOXX sur 2 séances ≥ +3,5 %'],'0 % si SOXX sur les 5 séances jusqu’à T−1 est dans [+5 %, +10 %); 50 % autrement.','LIMIT : clôture précédente de SOXL × 0,975.','9 h 45 à la séance suivante. Aucun stop-loss.'],
 ['MOM SOXS',['SOXX sur 2 séances ≤ −4 %'],'100 % si SOXX est à une distance de sa MM50 dans [−6 %, −3 %) à T−1; 0 % autrement.','LIMIT : clôture précédente de SOXS × 0,975.','15 h 55 le jour même. Stop-loss MARKET à −8 % du prix exécuté, actif uniquement après l’achat.'],
 ['REB SOXL',['SOXX au-dessus de sa MM50','SOXX sur 1 séance ≤ −0,6 %','SOXL sur 3 séances < 0 %'],'100 % si SOXX est à moins de +5 % au-dessus de sa MM50; 50 % à partir de +5 %.','STOP MARKET : ouverture officielle de SOXL × 1,03.','9 h 45 à la séance suivante. Aucun stop-loss.'],
 ['REB SOXS',['SOXX sous sa MM50','SOXX sur 1 séance ≥ +1,2 %','SOXS sur 3 séances < 0 %'],'100 % si SOXX sous-performe QQQ sur 3 séances jusqu’à T−1; 50 % autrement.','STOP MARKET : ouverture officielle de SOXS × 1,03.','9 h 45 à la séance suivante. Aucun stop-loss.'],
];
const schedule=[
 ['9 h 30','Relever les cours officiels d’ouverture de SOXL et SOXS.'],
 ['9 h 31','Activer les entrées admissibles si le capital est disponible.'],
 ['9 h 45','Sortir les positions gardées depuis la veille.'],
 ['15 h 55','Sortir MOM SOXS et annuler les entrées non exécutées.'],
 ['16 h 05','Calculer les signaux et allocations de la prochaine séance.'],
 ['17 h 00','Confirmer les signaux.'],
];
function line(label,text,cls){
 const n=el('p',undefined,cls);
 n.append(el('strong',label+' : '),text);
 return n;
}
function table(headers,rows){
 const wrap=el('div',undefined,'table-wrap sf-table-wrap'),t=el('table'),head=el('thead'),tr=el('tr'),body=el('tbody');
 for(const h of headers){const cell=el('th',h);cell.scope='col';tr.append(cell);}
 head.append(tr);
 for(const row of rows){
  const r=el('tr');
  row.forEach((value,i)=>{const cell=el(i?'td':'th',value);if(!i)cell.scope='row';r.append(cell);});
  body.append(r);
 }
 t.append(head,body);wrap.append(t);return wrap;
}
const simulationDates=new Intl.DateTimeFormat('fr-CA',{day:'numeric',month:'short',timeZone:'UTC'});
const simulationPrice=new Intl.NumberFormat('fr-CA',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:2});
const simulationPct=new Intl.NumberFormat('fr-CA',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'});
const renderDay=(date,time)=>simulationDates.format(new Date(date+'T12:00Z'))+(time?' · '+time.replace(':',' h '):'');
const isoDay=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
export function validPrudentHistory(data){
 if(data?.strategy!=='K-H4'||data.method!=='conservative_0935'||data.simulated!==true||
    data.fee_bps_per_side!==10||!isoDay(data.as_of)||!isoDay(data.edition)||data.edition<data.as_of||
    !Number.isFinite(data.compound_net_pct)||data.rows?.length!==20||!Array.isArray(data.rows))return false;
 const counts={daily:0,'1m':0,'5m':0};
 let closed=0,skipped=0;
 const pos=n=>Number.isFinite(n)&&n>0;
 const time=t=>typeof t==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(t);
 for(const [i,r] of data.rows.entries()){
  if(!r||r.id!==i+1||!rules.some(([name])=>name===r.rule)||!isoDay(r.signal_date)||!isoDay(r.entry_date)||
     r.signal_date>=r.entry_date||r.entry_date>data.as_of||![50,100].includes(r.allocation_pct)||
     (i>0&&r.entry_date<data.rows[i-1].entry_date)||!Object.hasOwn(counts,r.resolution))return false;
  if(r.status==='unfilled'){
   if(!r.reason||r.entry!=null||r.exit!=null||r.net_pct!=null)return false;
   skipped++;continue;
  }
  if(r.status!=='closed'||!isoDay(r.exit_date)||r.exit_date<r.entry_date||r.exit_date>data.as_of||
     !pos(r.entry)||!pos(r.exit)||!Number.isFinite(r.net_pct)||
     Math.abs((r.exit/r.entry*0.999/1.001-1)*100-r.net_pct)>.02)return false;
  if(r.resolution==='daily'?(r.entry_time!==null||r.exit_time!==null):
    (!time(r.entry_time)||!time(r.exit_time)||r.entry_time<(r.resolution==='5m'?'09:35':'09:31')))return false;
  closed++;counts[r.resolution]++;
 }
 return closed===19&&skipped===1&&counts['1m']===6&&counts['5m']===10&&counts.daily===3;
}
function historicalSimulation(){
 const box=el('section',undefined,'sf-history'), title=el('h3','Historique simulé · K-H4'), body=el('div');
 box.id='strategie-k-h4-historique';
 box.append(title,el('p','Version prudente · Distincte du registre paper.','meta'),body);
 body.append(el('p','Chargement de la simulation…','meta'));
 fetch(new URL('data/strategy-k-h4-prudent.json?v=20261211',document.baseURI))
  .then(r=>{if(!r.ok)throw Error('Historique indisponible');return r.json();})
  .then(feed=>{
   if(!validPrudentHistory(feed))throw Error('Historique non vérifié');
   const summary=el('p');summary.append(el('strong','19 trades simulés · 1 ordre non exécuté'), ' · ',
    el('strong',simulationPct.format(feed.compound_net_pct/100)),' de rendement historique composé après frais simulés.');
   const rows=[...feed.rows].reverse().map(r=>[
    renderDay(r.entry_date,r.entry_time),r.rule,r.allocation_pct+' %',
    r.status==='closed'?simulationPrice.format(r.entry)+' → '+simulationPrice.format(r.exit):'Non exécuté · '+r.reason,
    r.status==='closed'?renderDay(r.exit_date,r.exit_time):'—',
    r.status==='closed'?simulationPct.format(r.exit/r.entry-1):'—',
    r.status==='closed'?simulationPct.format((r.exit/r.entry-1)*r.allocation_pct/100):'—',
   ]);
   body.replaceChildren(summary,
    el('p','Simulation au '+renderDay(feed.as_of)+' '+feed.as_of.slice(0,4)+' (Yahoo Finance, intrajournalier et estimations quotidiennes). Brut : rendement du trade. Net : brut × allocation, avant frais.','meta'),
    table(['Séance d’entrée · HE','Règle','Allocation','Prix d’entrée → sortie (USD)','Sortie · HE','Brut du trade','Net portefeuille'],rows));
  }).catch(()=>body.replaceChildren(el('p','Historique simulé momentanément indisponible.','meta')));
 return box;
}
const metricFields=['soxx','sma50','ret1','ret2','soxl3','soxs3','prior_ret5','prior_vs50','prior_rs3'];
const eps=1e-10, near=.0015;
export function ruleProgress(m){
 if(!m||!metricFields.every(k=>Number.isFinite(m[k]))||m.soxx<=0||m.sma50<=0)return null;
 const vs=m.soxx/m.sma50-1;
 const checks=[
  [[m.ret2,.035,'ge']],
  [[m.ret2,-.04,'le']],
  [[vs,0,'gt'],[m.ret1,-.006,'le'],[m.soxl3,0,'lt']],
  [[vs,0,'lt'],[m.ret1,.012,'ge'],[m.soxs3,0,'lt']],
 ];
 return Object.fromEntries(checks.map((items,i)=>[rules[i][0],items.map(([value,threshold,operator])=>{
  const delta=value-threshold;
  const met=operator==='ge'?delta>=-eps:operator==='le'?delta<=eps:operator==='gt'?delta>eps:delta<-eps;
  return {value,met,near:!met&&Math.abs(delta)<=near+eps};
 })]));
}
function sessionIndicators(session){
 const m=session.metrics, box=el('section',undefined,'sf-history');
 const time=new Intl.DateTimeFormat('fr-CA',{timeZone:'America/Toronto',day:'numeric',month:'short',hour:'numeric',minute:'2-digit',hourCycle:'h23'}).format(new Date(session.verified_at));
 const percent=(v)=>Number.isFinite(v)?simulationPct.format(v):'N/D';
 const price=(v)=>simulationPrice.format(v);
 box.append(el('h3','Indicateurs de séance'),
  el('p','Clôture du '+renderDay(session.close_date)+' '+session.close_date.slice(0,4)+' · Vérifié le '+time+' (Québec)','meta'));
 const groups=[
  [['SOXX · 1 séance',m.ret1],['SOXX · 2 séances',m.ret2],['SOXX · 3 séances',m.ret3],['SOXX · 5 séances à T−1',m.prior_ret5]],
  [['Clôture SOXX',m.soxx,price],['MM50 SOXX',m.sma50,price],['SOXX vs MM50',m.soxx/m.sma50-1],['SOXX vs MM50 à T−1',m.prior_vs50]],
  [['SOXL · 3 séances',m.soxl3],['SOXS · 3 séances',m.soxs3],['SOXX − QQQ · 3 séances à T−1',m.prior_rs3]],
 ];
 for(const group of groups){
  const row=el('dl',undefined,'sf-metrics');
  for(const [label,value,format=percent] of group){
   const cell=el('div');
   if(format===percent&&Number.isFinite(value)&&value!==0)cell.dataset.tone=value>0?'up':'down';
   cell.append(el('dt',label),el('dd',format(value)));row.append(cell);
  }
  box.append(row);
 }
 const progress=ruleProgress(m), above=m.soxx/m.sma50-1;
 const inRange=(v,min,max)=>v>=min-eps&&v<max-eps;
 const comparisons=[
  ['MOM SOXL', [
   ['SOXX · 2 séances',m.ret2,'≥ +3,50 %'],
   ['Allocation · SOXX 5 séances à T−1',m.prior_ret5,'0 % si de +5 % à moins de +10 %; sinon 50 %',inRange(m.prior_ret5,.05,.10)?0:50],
  ]],
  ['MOM SOXS', [
   ['SOXX · 2 séances',m.ret2,'≤ −4,00 %'],
   ['Allocation · SOXX vs MM50 à T−1',m.prior_vs50,'100 % si de −6 % à moins de −3 %; sinon 0 %',inRange(m.prior_vs50,-.06,-.03)?100:0],
  ]],
  ['REB SOXL', [
   ['SOXX vs MM50',above,'> 0 %'],
   ['SOXX · 1 séance',m.ret1,'≤ −0,60 %'],
   ['SOXL · 3 séances',m.soxl3,'< 0 %'],
   ['Allocation · SOXX vs MM50',above,'100 % si au-dessus et à moins de +5 %; sinon 50 %',above>eps?(above<.05-eps?100:50):null],
  ]],
  ['REB SOXS', [
   ['SOXX vs MM50',above,'< 0 %'],
   ['SOXX · 1 séance',m.ret1,'≥ +1,20 %'],
   ['SOXS · 3 séances',m.soxs3,'< 0 %'],
   ['Allocation · SOXX − QQQ à T−1',m.prior_rs3,'100 % si < 0 %; sinon 50 %',m.prior_rs3< -eps?100:50],
  ]],
 ];
 const summary=el('div',undefined,'strategy-f-rules');summary.id='strategie-k-h4-chiffres-regles';
 box.append(el('h3','Valeurs et seuils des quatre règles'),summary);
 for(const [name,rows] of comparisons){
  const checks=progress[name], met=checks.filter(c=>c.met).length;
  const card=el('article',undefined,'strategy-f-rule');card.dataset.state=met===checks.length?'active':checks.some(c=>c.near)?'near':'neutral';
  card.append(el('h4',name+' · '+met+'/'+checks.length));
  for(const [i,[label,value,threshold,allocation]] of rows.entries()){
   const check=checks[i];
   const tag=check?(check.met?'✓ ':check.near?'≈ ':'○ '):'';
   card.append(line(tag+label,percent(value)+' · '+threshold,'meta'));
   if(allocation!=null)card.append(el('p','Allocation si signal : '+allocation+' %','meta'));
  }
  if(name==='REB SOXS')card.append(line('Super alerte',percent(m.ret1)+' · ≥ +2 % avec les 3 conditions remplies','meta'));
  summary.append(card);
 }
 return box;
}
function validSnapshot(session,now){
 return session?.strategy_version==='K-H4'&&session.mode==='paper'&&session.status==='verified'&&
   isoDay(session.close_date)&&isoDay(session.trade_date)&&session.close_date<session.trade_date&&
   Number.isFinite(Date.parse(session.valid_until))&&Date.parse(session.verified_at)<=+now&&
   Array.isArray(session.trades)&&ruleProgress(session.metrics)!==null;
}
export function eligiblePaperTrades(session,now=new Date()){
 if(session?.strategy_version!=='K-H4'||session.mode!=='paper'||session.status!=='verified'||
    !Array.isArray(session.trades)||!/^\d{4}-\d{2}-\d{2}$/.test(session.trade_date??'')||
    !(Date.parse(session.verified_at)<=+now&&+now<Date.parse(session.valid_until)))return [];
 return session.trades.filter(t=>rules.some(([name])=>name===t?.rule)&&
    [50,100].includes(t.allocation_pct)&&['eligible','active','simulated_fill'].includes(t.status));
}
const tradeStates={eligible:'Entrée admissible',active:'Ordre paper actif',simulated_fill:'Exécution simulée'};
function sessionTradeCard(trade){
 const [name,conditions,,entry,exit]=rules.find(([name])=>name===trade.rule);
 const card=el('article',undefined,'strategy-f-rule sf-k-order'),head=el('div',undefined,'sf-rule-head');
 card.dataset.state='active';
 head.append(el('h4',name),el('span',tradeStates[trade.status],'sf-rule-badge'));
 const list=el('ul');
 for(const condition of conditions){
  const row=el('li'),check=el('span','✓','sf-condition-icon');
  check.setAttribute('aria-hidden','true');row.dataset.state='met';
  row.append(check,el('strong',condition));list.append(row);
 }
 card.append(head,list,line('Allocation paper',trade.allocation_pct+' % du capital; plafonnée au capital disponible.'),
  line('À partir de 9 h 31',entry+' Activer seulement si le capital est libéré. Aucun remplissage rétroactif.'),
  line('Sortie',exit));
 if(Number.isFinite(trade.entry_price)&&trade.entry_price>0)card.append(line('Niveau paper validé',simulationPrice.format(trade.entry_price)));
 if(Number.isFinite(trade.stop_loss_price)&&trade.stop_loss_price>0&&name==='MOM SOXS')
  card.append(line('Stop-loss paper validé',simulationPrice.format(trade.stop_loss_price)));
 if(name==='REB SOXL')card.append(line('Protection du capital','Quantité calculée avec le STOP majoré de 5 %, sans modifier le seuil STOP.','meta'));
 return card;
}
export function mountStrategy(panel,{paperSession=null,now=()=>new Date()}={}){
 const intro=el('header',undefined,'sf-intro'), group=el('div'),title=el('h2','Stratégie K-H4');
 const jump=el('button','Transactions ↓','button quiet sf-jump');
 title.id='strategyFTitle';panel.setAttribute('aria-labelledby',title.id);
 group.append(el('p','SAVY / SEMI-CONDUCTEURS · 11 DÉC. 2026','eyebrow'),title);
 intro.append(group,jump);

 const sessionArea=el('div');
 sessionArea.id='strategie-k-h4-plan';
 sessionArea.hidden=true;
 const indicators=el('div');indicators.id='strategie-k-h4-indicateurs';
 indicators.append(el('p','Chargement des indicateurs de séance…','meta'));
 let shownIndicators=null;
 const monitor=el('p','Suivi paper · Calcul automatique non activé','meta');
 monitor.id='strategy-k-h4-monitor';
 const detail=el('div',undefined,'strategy-f-detail'), section=el('section',undefined,'sf-rules-section');
 const heading=el('div',undefined,'sf-section-head'),grid=el('div',undefined,'strategy-f-rules'), cards=new Map();
 heading.append(el('h3','Les quatre règles'),el('p','Signal à la clôture (T), entrée à la séance suivante.','meta'));
 for(const [[name,signal,allocation,entry,exit],i] of rules.map((r,i)=>[r,i])){
  const row=el('article',undefined,'strategy-f-rule'), head=el('div',undefined,'sf-rule-head'),label=el('div');
  label.append(el('span',('0'+(i+1))+' / '+(i<2?'IMPULSION':'REBOND'),'sf-rule-index'),el('h4',name));
  const badge=el('span','Non évalué','sf-rule-badge');
  head.append(label,badge);
  const dots=el('div',undefined,'sf-rule-progress'), conditions=el('ul');
  dots.setAttribute('aria-hidden','true');
  for(const test of signal){
   dots.append(el('span'));
   const item=el('li'),dot=el('span','○','sf-condition-icon');
   dot.setAttribute('aria-hidden','true');
   item.append(dot,el('strong',test));conditions.append(item);
  }
  row.append(head,dots,conditions,line('Allocation',allocation,'meta'),line('Entrée',entry,'meta'),line('Sortie',exit,'meta'));
  if(i===2)row.append(line('Protection du capital', 'Quantité = arrondi inférieur du capital alloué disponible ÷ (prix STOP × 1,05). Le prix STOP ne change pas.','meta'));
  if(i===3)row.append(line('Super alerte', 'SOXX ≥ +2 % sur une séance si les autres conditions sont remplies. Informative; ne change pas l’allocation.','meta'));
  grid.append(row);
  cards.set(name,{row,badge,dots,conditions});
 }
 const priorities=el('details',undefined,'sf-k-routine');
 priorities.append(el('summary','Priorité MOM / REB et capital'),
  el('p','MOM à 0 % : aucun ordre. Un REB de même direction peut entrer sans attendre le LIMIT MOM, et un REB opposé reste bloqué.'),
  el('p','MOM à allocation positive : REB opposé bloqué; REB de même direction seulement après exécution MOM, à concurrence du capital restant. Si le LIMIT MOM ne s’exécute pas, aucun REB de remplacement.'),
  el('p','Exposition maximale de 100 %, sans marge. Le reste demeure en cash. Deux positions de même direction peuvent coexister; chaque sortie est indépendante.'));
 const definitions=el('details',undefined,'sf-k-routine');
 definitions.append(el('summary','Calcul des signaux et données'),
  el('p','MM50 : 50 clôtures. Rendements cumulés composés, avec prix historiques ajustés pour les fractionnements. Prix d’ordre aux niveaux effectivement cotés. Aucun recours à des données futures.'),
  el('p','SOXX sur 5 séances avant le signal : clôture(T−1) / clôture(T−6) − 1. Performance relative : rendement SOXX moins rendement QQQ, chacun calculé de T−4 à T−1.'),
  el('p','Tolérance de calcul : 1e−10. Proximité de 0,15 point : informative seulement. Aucune instruction si les données sont périmées, incomplètes ou manquantes.'));
 section.append(heading,grid,priorities,definitions);

 const routine=el('section',undefined,'sf-history');
 routine.append(el('h3','Horaire de séance'),el('p','Heure du Québec · Aucun take-profit.','meta'),
  table(['Heure','Action'],schedule),
  line('Si le capital est occupé','Attendre sa libération effective avant d’activer la nouvelle entrée. Les niveaux LIMIT et STOP restent inchangés. Aucun remplissage rétroactif.','meta'));

 const history=el('section',undefined,'sf-history');
 history.id='strategy-k-h4-trades';history.tabIndex=-1;
 history.append(el('h3','20 dernières transactions K-H4'),
  el('p','Aucune transaction K-H4 validée dans SAVY. Les résultats de l’ancienne stratégie K ne sont pas mélangés au suivi paper.','meta'));
 jump.type='button';jump.addEventListener('click',()=>{history.scrollIntoView({block:'start'});history.focus({preventScroll:true});});
 detail.append(section);
 panel.replaceChildren(intro,monitor,indicators,sessionArea,detail,history,historicalSimulation(),el('p','Les signaux théoriques, les ordres autorisés ou soumis, les simulations et les transactions confirmées par un courtier sont distincts. Aucun ordre transmis depuis SAVY.','meta strategy-f-note'));
 let saved=null,pending=null;
 function draw(session,asOf){
  const known=validSnapshot(session,asOf), evaluated=known?ruleProgress(session.metrics):null;
  const current=known&&+asOf<Date.parse(session.valid_until);
  if(known){
   if(shownIndicators!==session){indicators.replaceChildren(sessionIndicators(session));indicators.hidden=false;shownIndicators=session;}
   const when=renderDay(session.close_date)+' '+session.close_date.slice(0,4);
   const status=current?(session.trades.length?'Séance paper publiée':'Aucune entrée paper validée'):'Dernière clôture évaluée; plan périmé';
   monitor.textContent=status+' · Clôture du '+when+' · Évaluation ponctuelle, sans automatisation.';
  }
  for(const [name,c] of cards){
   const checks=evaluated?.[name];
   if(!checks)continue;
   const pass=checks.filter(x=>x.met).length,close=checks.some(x=>x.near);
   c.badge.textContent=pass+' / '+checks.length+' validée'+(pass>1?'s':'');
   c.row.dataset.state=pass===checks.length?'active':close?'near':'neutral';
   checks.forEach((x,i)=>{
    const state=x.met?'met':x.near?'near':'neutral',item=c.conditions.children[i],icon=item.firstChild;
    c.dots.children[i].dataset.state=state;item.dataset.state=state;icon.textContent=x.met?'✓':x.near?'≈':'○';
    item.setAttribute('aria-label',item.children[1].textContent+': '+(x.met?'validée':x.near?'proche':'non validée'));
    if(item.children[2])item.children[2].textContent=simulationPct.format(x.value);
    else item.append(el('b',simulationPct.format(x.value),'sf-observation'));
   });
  }
  const trades=eligiblePaperTrades(session,asOf).filter(t=>!evaluated||evaluated[t.rule]?.every(c=>c.met));
  sessionArea.hidden=!trades.length;
  if(!trades.length){sessionArea.replaceChildren();return;}
  const hero=el('section',undefined,'sf-hero'),summary=el('div',undefined,'sf-summary');
  hero.dataset.state='active';
  summary.append(el('h3',trades.map(t=>t.rule).join(' / '),'strategy-f-signal'),el('span','PAPER UNIQUEMENT','sf-hero-badge'));
  hero.append(el('p','PLAN DE SÉANCE · K-H4','sf-kicker'),summary,
   el('p','Séance du '+session.trade_date+' · Aucun ordre transmis au courtier.','sf-status'));
  const execution=el('section',undefined,'sf-execution'),plans=el('div',undefined,'strategy-f-rules');
  for(const trade of trades)plans.append(sessionTradeCard(trade));
  execution.append(el('h3','Règles du trade'),plans);
  sessionArea.replaceChildren(hero,execution,routine);
 }
 return ()=>{
  if(paperSession){draw(paperSession(),now());return;}
  draw(saved,now());
  if(pending)return pending;
  pending=fetch(new URL('data/strategy-k-h4-session.json?v=20261211-k-h4-chiffres',document.baseURI),{cache:'no-store'})
   .then(r=>r.ok?r.json():null).then(feed=>{
    if(!validSnapshot(feed,now()))throw Error('Relevé non vérifié');
    saved=feed;draw(saved,now());
   }).catch(()=>{if(!saved)indicators.replaceChildren(el('p','Indicateurs indisponibles : aucun relevé vérifié à afficher.','meta'));}).finally(()=>{pending=null;});
  return pending;
 };
}
