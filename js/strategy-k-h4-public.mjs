import {metricFields,ruleProgress,allocationFigures,decision,validFeed,marketClock} from './strategy-k-h4-rules.mjs';
export {ruleProgress};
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
function fact(label,value){
 const item=el('div');
 const text=el('dd');
 text.append(value);
 item.append(el('dt',label),text);
 return item;
}
function table(headers,rows,className){
 const wrap=el('div',undefined,'kh4-table-wrap');
 const t=el('table',undefined,className),head=el('thead'),tr=el('tr'),body=el('tbody');
 // Explicit roles keep the table navigable when its rows become cards on mobile.
 t.setAttribute('role','table');
 head.setAttribute('role','rowgroup');
 body.setAttribute('role','rowgroup');
 tr.setAttribute('role','row');
 for(const h of headers){
  const cell=el('th',h);
  cell.scope='col';
  cell.setAttribute('role','columnheader');
  tr.append(cell);
 }
 head.append(tr);
 for(const row of rows){
  const r=el('tr');
  r.setAttribute('role','row');
  row.forEach((value,i)=>{
   const cell=el(i?'td':'th');
   cell.append(value);
   if(!i)cell.scope='row';
   cell.setAttribute('role',i?'cell':'rowheader');
   cell.dataset.label=headers[i];
   r.append(cell);
  });
  body.append(r);
 }
 t.append(head,body);wrap.append(t);return wrap;
}
const simulationDates=new Intl.DateTimeFormat('fr-CA',{day:'numeric',month:'short',timeZone:'UTC'});
const simulationPrice=new Intl.NumberFormat('fr-CA',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:2});
const simulationPct=new Intl.NumberFormat('fr-CA',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'});
const renderDay=(date,time)=>simulationDates.format(new Date(date+'T12:00Z'))+(time?' · '+time.replace(':',' h '):'');
const fullDay=date=>renderDay(date)+' '+date.slice(0,4);
const percent=value=>Number.isFinite(value)?simulationPct.format(value):'N/D';
const tone=value=>value>0?'up':value<0?'down':'flat';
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
 const box=el('section',undefined,'kh4-panel kh4-history'), body=el('div');
 const head=el('header',undefined,'kh4-section-head');
 head.append(el('h3','Historique simulé K-H4'),el('span','Version prudente','kh4-tag'));
 box.id='strategie-k-h4-historique';
 box.tabIndex=-1;
 box.append(head,body);
 body.append(el('p','Chargement de la simulation…','kh4-meta'));
 fetch(new URL('data/strategy-k-h4-prudent.json?v=20261211',document.baseURI))
  .then(r=>{if(!r.ok)throw Error('Historique indisponible');return r.json();})
  .then(feed=>{
   if(!validPrudentHistory(feed))throw Error('Historique non vérifié');
   const summary=el('dl',undefined,'kh4-history-stats');
   const closed=feed.rows.filter(row=>row.status==='closed').length;
   summary.append(fact('Rendement composé après frais simulés',returnValue(feed.compound_net_pct/100)),
    fact('Trades simulés',String(closed)),fact('Ordre non exécuté',String(feed.rows.length-closed)));
   const rows=[...feed.rows].reverse().map(row=>{
    const closed=row.status==='closed';
    const gross=closed?row.exit/row.entry-1:null;
    return [
     renderDay(row.entry_date,row.entry_time),
     row.rule,
     row.allocation_pct+' %',
     closed?simulationPrice.format(row.entry)+' → '+simulationPrice.format(row.exit):
      el('span','Non exécuté · '+row.reason,'kh4-unfilled'),
     closed?renderDay(row.exit_date,row.exit_time):'—',
     returnValue(gross),
     returnValue(closed?gross*row.allocation_pct/100:null),
    ];
   });
   body.replaceChildren(
    el('p',renderDay(feed.rows[0].entry_date)+' au '+fullDay(feed.as_of)+' · Yahoo Finance, données intrajournalières et estimations quotidiennes.','kh4-meta'),
    summary,
    el('p','Brut = rendement du trade. Net portefeuille = brut × allocation, avant frais.','kh4-meta'),
    table(['Entrée · HE','Règle','Allocation','Prix d’entrée → sortie (USD)','Sortie · HE','Brut du trade','Net portefeuille'],rows,'kh4-trade-table'));
  }).catch(()=>body.replaceChildren(el('p','Historique simulé momentanément indisponible.','kh4-meta')));
 return box;
}
function returnValue(value){
 const cell=el('span',value===null?'—':percent(value),'kh4-return');
 cell.dataset.tone=tone(value);
 return cell;
}
function sessionIndicators(session){
 const m=session.metrics,box=el('section',undefined,'kh4-panel kh4-market');
 const head=el('header',undefined,'kh4-section-head'),title=el('div');
 title.append(el('h3','Indicateurs de séance'),el('p','Clôture du '+fullDay(session.close_date),'kh4-meta'));
 const verification=new Intl.DateTimeFormat('fr-CA',{
  timeZone:'America/Toronto',day:'numeric',month:'short',hour:'numeric',minute:'2-digit',hourCycle:'h23',
 }).format(new Date(session.verified_at));
 head.append(title,el('span','Vérifié le '+verification+' (HE)','kh4-meta'));
 box.append(head,
  metricGrid('kh4-primary-metrics',[
   ['SOXX · 1 séance',m.ret1],['SOXX · 2 séances',m.ret2],['SOXX · 3 séances',m.ret3],
  ]),
  metricGrid('kh4-secondary-metrics',[
   ['Clôture SOXX',m.soxx,simulationPrice],['MM50 SOXX',m.sma50,simulationPrice],
   ['SOXX vs MM50',m.soxx/m.sma50-1],['SOXX vs MM50 à T−1',m.prior_vs50],
   ['SOXX · 5 séances à T−1',m.prior_ret5],['SOXL · 3 séances',m.soxl3],['SOXS · 3 séances',m.soxs3],['SOXX − QQQ · 3 séances à T−1',m.prior_rs3],
  ]));
 return box;
}
function metricGrid(className,metrics){
 const list=el('dl',undefined,className);
 for(const [label,value,formatter] of metrics){
  const cell=fact(label,formatter?formatter.format(value):percent(value));
  if(!formatter)cell.dataset.tone=tone(value);
  list.append(cell);
 }
 return list;
}
const ruleDisplay={
 'MOM SOXL':{checks:[['SOXX · 2 séances','≥ +3,50 %']],basis:'SOXX · 5 séances à T−1'},
 'MOM SOXS':{checks:[['SOXX · 2 séances','≤ −4,00 %']],basis:'SOXX vs MM50 à T−1'},
 'REB SOXL':{checks:[['SOXX vs MM50','> 0 %'],['SOXX · 1 séance','≤ −0,60 %'],['SOXL · 3 séances','< 0 %']],basis:'SOXX vs MM50'},
 'REB SOXS':{checks:[['SOXX vs MM50','< 0 %'],['SOXX · 1 séance','≥ +1,20 %'],['SOXS · 3 séances','< 0 %']],basis:'SOXX − QQQ · 3 séances à T−1'},
};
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
export function validIndicatorSnapshot(feed,now=new Date()){
 return feed?.schema_version===1&&feed.kind==='kh4_indicators'&&isoDay(feed.close_date)&&
  feed.source==='Yahoo Finance'&&typeof feed.verified_at==='string'&&
  Date.parse(feed.close_date+'T00:00:00Z')<=Date.parse(feed.verified_at)&&Date.parse(feed.verified_at)<=+now&&
  Number.isFinite(feed.metrics?.ret3)&&ruleProgress(feed.metrics)!==null;
}
export function chooseIndicators(manual,automatic,now=new Date()){
 const a=validIndicatorSnapshot(automatic,now)?automatic:null;
 const m=validSnapshot(manual,now)?manual:null;
 if(!m)return a;
 if(!a||m.close_date>a.close_date)return m;
 return a.close_date>m.close_date||Date.parse(a.verified_at)>=Date.parse(m.verified_at)?a:m;
}
export function matchesPaperSnapshot(indicators,manual){
 return indicators!==null&&manual!=null&&indicators.close_date===manual.close_date&&
   [...metricFields,'ret3'].every(key=>indicators.metrics[key]===manual.metrics[key]);
}
// The header and rule cards share one verified close. A paper plan still needs
// an independently verified, matching and unexpired paper session.
export function ruleDisplaySnapshot(session,automatic,asOf){
 const figures=chooseIndicators(session,automatic,asOf);
 return {
  figures,
  progress:figures?ruleProgress(figures.metrics):null,
  allocations:figures?allocationFigures(figures.metrics):null,
 };
}
const tradeStates={
 eligible:'Entrée admissible',active:'Seuil en attente',simulated_fill:'Exécution simulée',
 open:'Position ouverte',closed:'Position fermée',unfilled:'Seuil non touché',
 waiting_mom:'En attente du MOM',blocked_mom:'MOM non exécuté',waiting_capital:'Capital occupé',
 missing:'Données à compléter',corporate_action:'Opération sur titre à vérifier',
};
function ruleCard([name,,allocation,entry,exit]){
 const {checks,basis}=ruleDisplay[name];
 const row=el('article',undefined,'kh4-rule'),head=el('header',undefined,'kh4-rule-head');
 const badge=el('span','Non évaluée','kh4-rule-status');
 head.append(el('h4',name),badge);
 const progress=el('div',undefined,'kh4-rule-progress');
 progress.setAttribute('aria-hidden','true');
 const list=el('ul',undefined,'kh4-checks');
 const conditions=checks.map(([label,threshold])=>{
  const segment=el('span'),item=el('li'),icon=el('span','—','kh4-check-icon');
  icon.setAttribute('aria-hidden','true');
  const description=el('div'),status=el('span','Non évaluée','kh4-visually-hidden');
  const observed=el('strong','—','kh4-observed');
  description.append(el('strong',label),el('small','Seuil '+threshold),status);
  item.append(icon,description,observed);
  progress.append(segment);
  list.append(item);
  return {item,icon,observed,status,segment};
 });
 const allocationValue=el('strong','—','kh4-allocation-value');
 const allocationBasis=el('small',basis);
 const sizing=el('div',undefined,'kh4-rule-sizing'),sizingLabel=el('div');
 sizingLabel.append(el('span','Allocation si signal'),allocationBasis);
 sizing.append(sizingLabel,allocationValue);
 const order=el('details',undefined,'kh4-details'),parameters=el('dl',undefined,'kh4-facts');
 parameters.append(fact('Allocation',allocation),fact('Entrée',entry),fact('Sortie',exit));
 if(name==='REB SOXL')parameters.append(fact('Protection du capital',
  'Quantité = arrondi inférieur du capital alloué disponible ÷ (prix STOP × 1,05). Le prix STOP reste identique.'));
 order.append(el('summary','Paramètres d’ordre'),parameters);
 row.append(head,progress,list,sizing);
 if(name==='REB SOXS')row.append(el('p','Super alerte informative · SOXX ≥ +2 % sur 1 séance et 3 conditions remplies','kh4-super-alert'));
 row.append(order);
 return {row,badge,conditions,allocationValue,allocationBasis};
}
function updateRuleCard(name,card,checks,[basis,allocation]){
 const matched=checks.filter(check=>check.met).length;
 card.badge.textContent=matched+' / '+checks.length+' validée'+(matched>1?'s':'');
 card.row.dataset.state=matched===checks.length?'active':checks.some(check=>check.near)?'near':'neutral';
 card.allocationValue.textContent=allocation===null?'—':allocation+' %';
 card.allocationBasis.textContent=ruleDisplay[name].basis+' · '+percent(basis);
 checks.forEach((check,i)=>{
  const {item,icon,observed,status,segment}=card.conditions[i];
  const state=check.met?'met':check.near?'near':'neutral';
  item.dataset.state=state;
  segment.dataset.state=state;
  icon.textContent=check.met?'✓':check.near?'≈':'○';
  observed.textContent=percent(check.value);
  status.textContent=check.met?' · Condition validée':check.near?' · Proche du seuil':' · Condition non validée';
 });
}
function sessionTradeCard(trade,metrics){
 const [name,conditions,,entry,exit]=rules.find(([name])=>name===trade.rule);
 const card=el('article',undefined,'kh4-rule kh4-order'),head=el('header',undefined,'kh4-rule-head');
 card.dataset.state=['missing','corporate_action'].includes(trade.status)?'near':'active';
 head.append(el('h4',name),el('span',tradeStates[trade.status],'kh4-rule-status'));
 const list=el('ul',undefined,'kh4-checks');
 for(const condition of conditions){
  const row=el('li'),check=el('span','✓','kh4-check-icon');
  check.setAttribute('aria-hidden','true');row.dataset.state='met';
  row.append(check,el('strong',condition));list.append(row);
 }
 const execution=el('dl',undefined,'kh4-facts');
 if(name==='REB SOXS'&&metrics.ret1>=.02-1e-10)
  list.append(el('li','Super alerte · SOXX '+percent(metrics.ret1)+' en une séance','kh4-super-active'));
 if(trade.level)execution.append(fact(name.startsWith('MOM')?'LIMIT':'STOP MARKET',simulationPrice.format(trade.level)+
  ' · '+(name.startsWith('MOM')?'Clôture ':'Ouverture ')+simulationPrice.format(trade.reference)));
 if(trade.entry)execution.append(fact('Entrée simulée',simulationPrice.format(trade.entry)+' à '+trade.entry_time.replace(':',' h ')));
 if(trade.conditional&&!trade.entry)execution.append(fact('Priorité','Cette entrée attend l’exécution du MOM et la disponibilité du capital.'));
 execution.append(fact('Allocation paper',trade.allocation_pct+' % du capital, dans la limite du capital disponible.'),
  fact('Activation',entry+' À partir de '+(trade.activate_at||'09:31').replace(':',' h ')+', dès que le capital est disponible.'),
  fact('Sortie',trade.scheduled_exit_at?paperExitFormat.format(new Date(trade.scheduled_exit_at))+' HE'+
    (name==='MOM SOXS'?' · Stop de protection à −8 % dès l’achat.':''):exit));
 if(Number.isFinite(trade.entry_price)&&trade.entry_price>0)execution.append(fact('Niveau paper validé',simulationPrice.format(trade.entry_price)));
 if(Number.isFinite(trade.stop_loss_price)&&trade.stop_loss_price>0&&name==='MOM SOXS')
  execution.append(fact('Stop-loss paper validé',simulationPrice.format(trade.stop_loss_price)));
 if(name==='REB SOXL')execution.append(fact('Protection du capital','Quantité calculée avec le STOP majoré de 5 %. Le seuil STOP reste identique.'));
 card.append(head,list,execution);
 return card;
}
// Keep the sizing calculation in exact integer arithmetic so an exact boundary
// never loses a share to floating-point error. Inputs are manually supplied USD.
const calculatorAmount=text=>{
 const value=String(text).trim().replace(/[\s\u00a0\u202f]/g,'').replace(',','.');
 if(!/^\d{1,9}(?:\.\d{1,4})?$/.test(value))return null;
 const [whole,dec='']=value.split('.');
 const units=BigInt(whole)*10000n+BigInt(dec.padEnd(4,'0'));
 return units>0n?units:null;
};
export function calculatePaperOrder(rule,reference,budget){
 if(!rules.some(([name])=>name===rule))return null;
 const ref=calculatorAmount(reference),capital=calculatorAmount(budget);
 if(ref===null||capital===null)return null;
 const momentum=rule.startsWith('MOM');
 const level=ref*(momentum?975n:1030n);
 const buffer=rule==='REB SOXL'?105n:100n;
 const shares=capital*100000n/(level*buffer);
 return {type:momentum?'LIMIT':'STOP MARKET',threshold:Number(level)/1e7,
  shares:Number(shares),sizingPrice:Number(level*buffer)/1e9,bufferApplied:buffer>100n};
}
function paperCalculator(){
 const box=el('section',undefined,'kh4-panel');
 box.id='strategie-k-h4-calculateur';box.tabIndex=-1;
 const heading=el('header',undefined,'kh4-section-head');
 heading.append(el('h3','Calculateur d’entrée'),el('p','Saisis ton prix de référence et le budget déjà alloué à cette entrée, en dollars US. Les montants ne sont pas enregistrés.','kh4-meta'));
 const form=el('form',undefined,'kh4-rule-grid');
 form.addEventListener('submit',e=>e.preventDefault());
 const rule=el('select'),reference=el('input'),budget=el('input');
 const choose=el('option','Choisir une règle');choose.value='';rule.append(choose);
 for(const [name] of rules){const option=el('option',name);option.value=name;rule.append(option);}
 for(const [input,placeholder] of [[reference,'Ex. 45,00'],[budget,'Ex. 1 000']]){
  input.type='text';input.inputMode='decimal';input.placeholder=placeholder;input.maxLength=20;
  input.autocomplete='off';
 }
 const referenceLabel=el('strong','Prix de référence ($ US)');
 function field(label,input){
  const n=el('label');n.style.cssText='display:grid;gap:5px;min-width:0';
  input.className='button quiet';input.style.cssText='width:100%;min-width:0;box-sizing:border-box;text-align:left;font:inherit';
  n.append(typeof label==='string'?el('strong',label):label,input);return n;
 }
 form.append(field('Règle',rule),field(referenceLabel,reference),field('Budget alloué ($ US)',budget));
 const result=el('p','Choisis une règle et saisis les deux montants.');
 result.setAttribute('role','status');result.setAttribute('aria-atomic','true');
 const note=el('p','Calcul indicatif uniquement. Un stop au marché ne garantit ni le prix payé ni le respect du budget. Ne valide ni un signal ni une exécution.','kh4-meta');
 const usd=new Intl.NumberFormat('fr-CA',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:9});
 function draw(){
  referenceLabel.textContent=!rule.value?'Prix de référence ($ US)':rule.value.startsWith('MOM')
   ?'Clôture précédente de '+rule.value.slice(4)+' ($ US)':'Ouverture officielle de '+rule.value.slice(4)+' à 9 h 30 ($ US)';
  const value=calculatePaperOrder(rule.value,reference.value,budget.value);
  if(!value){result.textContent=rule.value&&reference.value&&budget.value?'Entre deux montants valides, supérieurs à zéro.':'Choisis une règle et saisis les deux montants.';return;}
  result.replaceChildren(el('strong',value.type+' : '+usd.format(value.threshold)),
   document.createTextNode(' · '),el('strong',value.shares+' action'+(value.shares===1?'':'s')+' entière'+(value.shares===1?'':'s')),
   document.createTextNode(value.bufferApplied?' · Quantité calculée à '+usd.format(value.sizingPrice)+' par action (STOP + 5 %).':''));
 }
 form.addEventListener('input',draw);form.addEventListener('change',draw);
 box.append(heading,form,result,note);
 return box;
}
function jumpButton(label,target){
 const button=el('button',label,'button quiet');
 button.type='button';
 button.addEventListener('click',()=>{
  target.scrollIntoView({block:'start'});
  target.focus({preventScroll:true});
 });
 return button;
}
// The paper alert ledger contains plans, not evidence of fills or actual positions.
export function paperAlertHistory(feed,asOf=new Date()){
 if(feed?.schema_version!==1||feed.kind!=='kh4_paper_alert_history'||!Array.isArray(feed.rows))return null;
 const unique=new Set(), rows=[];
 for(const r of feed.rows){
  const exit=Date.parse(r?.scheduled_exit_at);
  if(!isoDay(r?.close_date)||!isoDay(r?.trade_date)||r.close_date>=r.trade_date||
    !rules.some(([name])=>name===r.rule)||![50,100].includes(r.allocation_pct)||
    typeof r.scheduled_exit_at!=='string'||!r.scheduled_exit_at.endsWith('Z')||
    !Number.isFinite(exit)||exit<Date.parse(r.trade_date+'T00:00:00Z'))return null;
  const key=r.trade_date+'|'+r.rule;
  if(unique.has(key))return null;
  unique.add(key);
  rows.push({...r, status:+asOf>=exit?'Exécution non confirmée':'Sortie planifiée'});
 }
 return rows.sort((a,b)=>b.trade_date.localeCompare(a.trade_date)||a.rule.localeCompare(b.rule));
}
const paperExitFormat=new Intl.DateTimeFormat('fr-CA',{timeZone:'America/Toronto',
 day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'numeric',hourCycle:'h23'});
const CACHE='savy:kh4:hourly:v1';
const LIVE='https://raw.githubusercontent.com/osavaria11-bot/Bourse/savy-live-quotes/strategy-k-h4.json';
const shortTime=new Intl.DateTimeFormat('fr-CA',{timeZone:'America/Toronto',day:'numeric',month:'short',hour:'numeric',minute:'2-digit',hourCycle:'h23'});
const stamp=iso=>shortTime.format(new Date(iso));
const reasons={
 opposite:'Direction opposée au MOM', capital:'Capital réservé au MOM',
};
function exclusions(metrics){
 const {excluded}=decision(metrics);
 return excluded.map(({rule,reason})=>{
  if(reason!=='zero')return rule+' · '+reasons[reason];
  return rule+' à 0 % · '+(rule==='MOM SOXS'?
   'SOXX à '+percent(metrics.prior_vs50)+' de la MM50 à T−1, hors de la plage de −6 % inclus à −3 % exclu.':
   'SOXX à '+percent(metrics.prior_ret5)+' sur cinq séances à T−1, dans la plage de +5 % inclus à +10 % exclu.');
 }).join(' ');
}
function rowLabel(r){
 if(r.status==='closed'&&r.exit_kind==='stop')return r.same_minute_stop?'Stop dès la minute d’achat':'Stop de protection';
 if(r.status==='active'&&r.scanned_until)return 'Seuil en attente à '+r.scanned_until.replace(':',' h ');
 return tradeStates[r.status]||r.status;
}
function paperNet(r){
 return (r.exit/r.entry*.999/1.001-1)*r.allocation_pct/100;
}
function recordTable(rows){
 const display=rows.map(r=>{
  const closed=r.status==='closed';
  const cell=el('div'),status=el('span',rowLabel(r),'kh4-row-state');
  if(['missing','corporate_action'].includes(r.status))status.dataset.tone='warning';
  const quote=x=>simulationPrice.format(x);
  const prices=r.entry?quote(r.entry)+(closed?' → '+quote(r.exit):''):
   r.level?(r.rule.startsWith('MOM')?'LIMIT ':'STOP ')+quote(r.level):'';
  cell.append(status);
  if(prices)cell.append(el('div',prices));
  if(r.reconstructed&&r.entry)cell.append(el('small','Reconstitution · 1 min','kh4-meta'));
  if(r.entry&&r.level){
   const details=el('details',undefined,'kh4-fill');
   const kind=r.rule.startsWith('MOM')?'LIMIT':'STOP';
   details.append(el('summary','Détail du seuil'),el('p','Signal du '+fullDay(r.close_date)+' · '+
    (kind==='LIMIT'?'Clôture ':'Ouverture ')+quote(r.reference)+' · '+kind+' '+quote(r.level)+
    (r.activate_at?' · Activation à '+r.activate_at.replace(':',' h '):'')));
   cell.append(details);
  }
  const exit=closed?stamp(r.exit_at):['unfilled','blocked_mom'].includes(r.status)?'—':'Prévue le '+stamp(r.scheduled_exit_at);
  return [renderDay(r.trade_date,r.entry_time),r.rule,r.allocation_pct+' %',cell,exit,
   returnValue(closed?r.exit/r.entry-1:null),returnValue(closed?paperNet(r):null)];
 });
 return table(['Séance · HE','Signal','Allocation','État et prix en USD','Sortie · HE','Brut du trade','Net portefeuille'],display,'kh4-trade-table');
}
function displayJournal(host,rows){
 if(!rows?.length){host.replaceChildren(el('p','Aucune alerte disponible pour le moment.','kh4-meta'));return;}
 const latest=[...rows].sort((a,b)=>b.trade_date.localeCompare(a.trade_date)||a.rule.localeCompare(b.rule));
 const nodes=[];
 if(!latest.some(r=>r.entry))nodes.push(el('p','Aucune transaction K-H4 validée pour le moment. Une alerte ne confirme pas une entrée.','kh4-meta'));
 nodes.push(recordTable(latest.slice(0,20)));
 if(latest.length>20){
  const history=el('details',undefined,'kh4-details');
  history.append(el('summary','Alertes précédentes ('+(latest.length-20)+')'),recordTable(latest.slice(20)));
  nodes.push(history);
 }
 host.replaceChildren(...nodes);
}
export function liveView(feed,asOf){
 const clock=marketClock(asOf),plan=feed.plan;
 const preview=feed.preview?.close_date===clock.close&&clock.close!==clock.confirmed?feed.preview:null;
 const late=clock.trading&&clock.t>='09:31'&&+asOf-Date.parse(feed.checked_at)>75*60000;
 const aligned=plan.close_date===clock.confirmed;
 const usable=!preview&&!late&&aligned&&+asOf<Date.parse(plan.valid_until);
 const orders=usable?feed.rows.filter(r=>r.trade_date===plan.trade_date&&
  !['closed','unfilled','blocked_mom'].includes(r.status)):[];
 return {orders,preview,late,aligned,usable};
}
export function mountStrategy(panel,{paperSession=null,now=()=>new Date()}={}){
 panel.classList.add('kh4');
 const intro=el('header',undefined,'kh4-intro'),group=el('div'),title=el('h2','Stratégie K-H4');
 title.id='strategyFTitle';panel.setAttribute('aria-labelledby',title.id);
 group.append(el('p','SOXL / SOXS','kh4-instruments'),title);

 const sessionArea=el('div');
 sessionArea.id='strategie-k-h4-plan';
 sessionArea.hidden=true;
 const indicators=el('div');indicators.id='strategie-k-h4-indicateurs';
 indicators.append(el('p','Chargement des indicateurs de séance…','kh4-panel kh4-meta'));
 let shownIndicators=null;
 const quoteStrip=el('div',undefined,'kh4-strip');quoteStrip.hidden=true;
 const monitor=el('div',undefined,'kh4-monitor');
 monitor.id='strategy-k-h4-monitor';
 monitor.setAttribute('role','status');
 const sessionStatus=el('strong','Suivi paper'),sessionDate=el('span','En attente du relevé');
 const reason=el('p',undefined,'kh4-call-reason'),tracking=el('div',undefined,'kh4-tracking');
 const sync=el('span','Chargement du suivi horaire…','kh4-meta');
 const lastTrade=el('div',undefined,'kh4-last');lastTrade.hidden=true;
 monitor.append(sessionStatus,sessionDate,reason);
 tracking.append(sync,lastTrade);
 const section=el('section',undefined,'kh4-rules');
 section.id='strategie-k-h4-regles';
 section.tabIndex=-1;
 const heading=el('header',undefined,'kh4-section-head'),grid=el('div',undefined,'kh4-rule-grid'),cards=new Map();
 heading.append(el('h3','Les quatre règles'),el('p','Signal à la clôture · Entrée à la séance suivante','kh4-meta'));
 for(const rule of rules){
  const card=ruleCard(rule);
  grid.append(card.row);
  cards.set(rule[0],card);
 }
 const priorities=el('details',undefined,'kh4-details');
 priorities.append(el('summary','Priorité MOM / REB et capital'),
  el('p','Un MOM à 0 % ne crée ni ordre ni exécution virtuelle. Un REB de même direction suit ses propres conditions. Un REB opposé reste bloqué.'),
  el('p','Si le MOM reçoit du capital, le REB de même direction attend son exécution et utilise le capital restant. Un REB opposé reste bloqué. Si le LIMIT MOM ne s’exécute pas, la séance se termine sans REB.'),
  el('p','Exposition maximale de 100 %, sans marge. Le reste demeure en liquidités. Deux positions de même direction peuvent coexister et chaque sortie est indépendante.'));
 const definitions=el('details',undefined,'kh4-details');
 definitions.append(el('summary','Méthode de calcul'),
  el('p','La MM50 couvre 50 clôtures. Les rendements composés utilisent les prix historiques ajustés pour les fractionnements jusqu’à la date du signal. Les prix d’ordre suivent les niveaux cotés.'),
  el('p','Rendement SOXX sur 5 séances avant le signal = clôture(T−1) / clôture(T−6) − 1. La performance relative soustrait le rendement de QQQ de celui de SOXX, de T−4 à T−1.'),
  el('p','Tolérance de calcul de 1e−10. Le symbole ≈ indique une proximité de 0,15 point ou moins. Le plan exige des données complètes et à jour.'));
 const references=el('div',undefined,'kh4-references');
 references.append(priorities,definitions);
 section.append(heading,grid,references);

 const routine=el('details',undefined,'kh4-details kh4-schedule');
 const times=el('dl',undefined,'kh4-facts');
 for(const [time,action] of schedule)times.append(fact(time,action));
 routine.append(el('summary','Horaire de séance'),el('p','Heure du Québec · Aucun take-profit.','kh4-meta'),times,
  el('p','Si le capital est occupé, attendre sa libération effective. Les niveaux LIMIT et STOP restent identiques. Seuls les prix touchés après activation comptent.','kh4-meta'));

 const paperJournal=el('section',undefined,'kh4-panel kh4-journal');
 paperJournal.tabIndex=-1;
 paperJournal.id='strategy-k-h4-trades';
 const alertHistory=el('div');
 const journalTitle=el('header',undefined,'kh4-section-head');
 journalTitle.append(el('h3','Journal des alertes et des trades'),el('span','Paper uniquement','kh4-tag'));
 const method=el('details',undefined,'kh4-details');
 method.append(el('summary','Comment lire le journal'),
  el('p','Chaque alerte a sa propre ligne. Les prix proviennent des barres d’une minute de Yahoo Finance. Une donnée manquante suspend la simulation jusqu’à sa récupération.'),
  el('p','Le seuil LIMIT est arrondi au tick inférieur et le STOP au tick supérieur. Une ouverture au-delà du seuil est prise au prix d’ouverture de la minute. Après un MOM, le REB conditionnel attend la minute suivante.'),
  el('p','La sortie se fait à l’ouverture de la minute prévue. Un stop touché dans la minute d’achat est compté et indiqué. Si la Bourse ferme à 13 h, les entrées cessent et MOM SOXS sort à 12 h 55.'),
  el('p','Le brut mesure la variation du prix. Le net du portefeuille tient compte de l’allocation et de frais simulés de 0,10 % à l’achat et à la vente. Aucune opération n’est transmise à un courtier.'));
 paperJournal.append(journalTitle,el('p','Heure du Québec · Simulation à la minute · Rendement net pondéré après frais','kh4-meta'),alertHistory,method);
 const calculator=paperCalculator(),historical=historicalSimulation(),actions=el('nav',undefined,'kh4-actions');
 actions.setAttribute('aria-label','Navigation Stratégie K-H4');
 actions.append(jumpButton('Règles',section),jumpButton('Transactions',paperJournal),jumpButton('Simulation',historical));
 intro.append(group,actions);
 panel.replaceChildren(intro,monitor,tracking,sessionArea,indicators,paperJournal,section,calculator,historical);
 let saved=null,automatic=null,pending=null,live=null,legacy=null,shownRows='',unreachable=false;
 if(!paperSession){
  try{
   const cached=JSON.parse(localStorage.getItem(CACHE));
   if(validFeed(cached,now())){live=cached;unreachable=true;}
  }catch{ /* The remote feed is also usable without browser storage. */ }
 }
 function draw(session,asOf,auto=null){
  const view=live?liveView(live,asOf):null;
  const preview=view?.preview;
  if(preview)auto={...preview,kind:'kh4_indicators',schema_version:1};
  const known=validSnapshot(session,asOf);
  const {figures,progress,allocations}=ruleDisplaySnapshot(session,auto,asOf);
  const aligned=known&&matchesPaperSnapshot(figures,session);
  const current=aligned&&+asOf<Date.parse(session.valid_until)&&(!view||view.usable);
  const trades=current?(view?view.orders:eligiblePaperTrades(session,asOf)).filter(t=>progress[t.rule]?.every(c=>c.met)):[];
  if(figures&&shownIndicators!==figures){
   indicators.replaceChildren(sessionIndicators(figures));shownIndicators=figures;
   for(const [name,card] of cards)updateRuleCard(name,card,progress[name],allocations[name]);
  }
  const {trading,d,t,preliminary}=marketClock(asOf);
  const showQuotes=!!live&&trading&&t>='09:31'&&t<preliminary;
  quoteStrip.hidden=!showQuotes;
  if(showQuotes){
   const values=el('dl',undefined,'kh4-secondary-metrics');
   for(const symbol of ['SOXX','SOXL','SOXS','QQQ']){
    const q=live?.quotes?.find(x=>x.symbol===symbol&&marketClock(new Date(x.at)).d===d);
    const time=q?marketClock(new Date(q.at)).t.replace(':',' h '):'';
    values.append(fact(symbol+(q?' · '+time:''),q?simulationPrice.format(q.price):'—'));
   }
   quoteStrip.replaceChildren(el('p','Cours en séance · HE · Les signaux restent basés sur la clôture.','kh4-meta'),values);
   indicators.firstElementChild?.append(quoteStrip);
  }
  const rows=live?.rows??paperAlertHistory(legacy,asOf);
  const key=JSON.stringify(rows);
  if(key!==shownRows){displayJournal(alertHistory,rows);shownRows=key;}
  const last=rows?.filter(r=>r.entry||r.status==='missing'||r.status==='corporate_action').at(-1);
  lastTrade.hidden=!last;
  if(last){
   const closed=last.status==='closed';
   lastTrade.replaceChildren(el('strong',last.rule+' · '+renderDay(last.trade_date)),el('span',rowLabel(last)));
   if(last.entry)lastTrade.append(el('span',simulationPrice.format(last.entry)+(closed?' → '+simulationPrice.format(last.exit):'')));
   if(closed)lastTrade.append(el('span','Net portefeuille'),returnValue(paperNet(last)));
   else if(last.status==='open')lastTrade.append(el('span','Sortie prévue le '+stamp(last.scheduled_exit_at)));
  }
  sync.textContent=live?(view.late?'Suivi en retard':unreachable?'Dernier relevé reçu':'Suivi horaire')+' · '+stamp(live.checked_at)+' HE':
   'Flux horaire indisponible · Dernier relevé vérifié';
  monitor.dataset.state=current?'current':'stale';
  reason.textContent='';
  if(preview){
   const signals=preview.trades.map(r=>r.rule+' à '+r.allocation_pct+' %');
   sessionStatus.textContent='Provisoire · '+(signals.join(' et ')||'Aucune entrée');
   sessionDate.textContent='Confirmation prévue à 17 h HE';
   reason.textContent=exclusions(preview.metrics);
  }else if(current){
   const complete=session.trades.length&&!trades.length;
   sessionStatus.textContent=trades.length?trades.map(t=>t.rule+' · '+t.allocation_pct+' %').join(' / '):
    complete?'Suivi terminé pour la séance':'Aucune entrée';
   sessionDate.textContent='Séance du '+fullDay(session.trade_date);
   reason.textContent=exclusions(session.metrics)||(!session.trades.length?'Aucune des quatre règles ne remplit toutes ses conditions.':'');
  }else if(figures){
   sessionStatus.textContent=view?.late?'Suivi en retard · Entrées suspendues':
    !aligned||live?.daily_pending||view&&!view.aligned?'Confirmation en attente':'Séance terminée';
   sessionDate.textContent='Dernière clôture du '+fullDay(figures.close_date);
   reason.textContent=live?.daily_pending?'Les données nécessaires au nouveau calcul sont incomplètes.':'';
  }
  reason.hidden=!reason.textContent;
  sessionArea.hidden=!trades.length;
  if(!trades.length){sessionArea.replaceChildren();return;}
  const plan=el('section',undefined,'kh4-plan'),hero=el('header',undefined,'kh4-plan-banner');
  hero.append(el('h3','Plan de séance'),el('span','Paper uniquement','kh4-tag'),el('p','Séance du '+fullDay(session.trade_date)));
  const execution=el('div',undefined,'kh4-execution');
  for(const trade of trades)execution.append(sessionTradeCard(trade,session.metrics));
  plan.append(hero,execution,routine);
  sessionArea.replaceChildren(plan);
 }
 return ()=>{
  if(paperSession){draw(paperSession(),now());return;}
  if(live||saved||automatic)draw(live?.plan??saved,now(),automatic);
  if(pending)return pending;
  const read=path=>fetch(new URL(path,document.baseURI),{cache:'no-store',signal:AbortSignal.timeout(12000)})
   .then(r=>r.ok?r.json():null).catch(()=>null);
  pending=Promise.all([
   read('data/strategy-k-h4-session.json?v=20261215-kh4-auto'),
   read('data/strategy-k-h4-indicators.json'),
   read('data/strategy-k-h4-alert-history.json'),
   read(LIVE+'?v='+Math.floor(+now()/60000)),
  ]).then(([paper,feed,ledger,hourly])=>{
   const time=now(), fresher=(a,b)=>!b||a.close_date>b.close_date||
     a.close_date===b.close_date&&Date.parse(a.verified_at)>=Date.parse(b.verified_at);
   if(paperAlertHistory(ledger,time))legacy=ledger;
   if(validSnapshot(paper,time)&&fresher(paper,saved))saved=paper;
   if(validIndicatorSnapshot(feed,time)&&fresher(feed,automatic))automatic=feed;
   unreachable=!validFeed(hourly,time);
   if(!unreachable&&(!live||Date.parse(hourly.checked_at)>=Date.parse(live.checked_at)&&
       hourly.plan.close_date>=live.plan.close_date)){
    live=hourly;
    try{localStorage.setItem(CACHE,JSON.stringify(live));}catch{ /* Keep in memory for this visit. */ }
   }
   if(live||saved||automatic)draw(live?.plan??saved,time,automatic);
   else{
    sync.textContent='Suivi horaire indisponible';
    sessionDate.textContent='Aucun relevé vérifié';
    indicators.replaceChildren(el('p','Indicateurs de séance indisponibles.','kh4-panel kh4-meta'));
   }
  }).finally(()=>{pending=null;});
  return pending;
 };
}
