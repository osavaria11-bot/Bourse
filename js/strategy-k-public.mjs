import {IDS,VERSION_DATE,publicFreshness,rebThreshold,ruleProgress,validPublicHistory,validPublicPlan} from './strategy-k-engine.mjs';
import {validPublicHistory as validArchiveF} from './strategy-f-public.mjs';
import {mountCurve,validPublicCurve} from './strategy-f-chart.mjs';

const add=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
const label=id=>id?.replace('_',' ')??'Aucun signal';
const dateFmt=new Intl.DateTimeFormat('fr-CA',{dateStyle:'long',timeZone:'UTC'});
const datetimeFmt=new Intl.DateTimeFormat('fr-CA',{day:'numeric',month:'long',hour:'numeric',minute:'2-digit',timeZone:'America/Toronto'});
const percent=new Intl.NumberFormat('fr-CA',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'});
const dollars=new Intl.NumberFormat('fr-CA',{style:'currency',currency:'USD',maximumFractionDigits:4});
const date=x=>dateFmt.format(new Date(x+'T12:00Z'));
const p=x=>percent.format(x);
const tm=t=>t.replace(':',' h ');
const op={'<':'<','>':'>','<=':'≤','>=':'≥'};
const modes={primary:'Retenu',virtual:'Virtuel · 0 %',conditional:'Conditionnel',blocked_opposite:'Bloqué · sens opposé',blocked_capital:'Bloqué · capital utilisé',corporate_action:'Prix non vérifié'};
const reasons={pending:'En attente',unavailable:'Données minute insuffisantes',unfilled:'Seuil non atteint',blocked_opposite:'Signal de sens opposé',blocked_capital:'Capital déjà alloué',blocked_mom:'MOM non exécuté',corporate_action:'Opération sur le FNB',virtual_confirmed:'Validé sans achat'};
const config={
 MOM_SOXL:['SOXX sur 2 séances ≥ +3,5 %','0 % si SOXX a gagné de +5 % inclus à +10 % exclu sur les cinq séances précédant le signal; 50 % sinon.','LIMIT −2,5 % · sortie MOO le lendemain'],
 MOM_SOXS:['SOXX sur 2 séances ≤ −4 %','100 % si SOXX était de −6 % inclus à −3 % exclu sous sa MM50 la veille; 0 % sinon.','LIMIT −2,5 % · sortie MOC même jour · stop-loss −8 %'],
 REB_SOXL:['SOXX > MM50, baisse d’au moins 0,6 % sur une séance et SOXL négatif sur trois séances.','100 % à moins de +5 % au-dessus de la MM50 au signal; 50 % à partir de +5 %.','BUY STOP MARKET +3 % · sortie MOO le lendemain'],
 REB_SOXS:['SOXX < MM50, hausse d’au moins 1,2 % sur une séance et SOXS négatif sur trois séances.','100 % si SOXX fait moins bien que QQQ sur trois séances; 50 % sinon.','BUY STOP MARKET +3 % · sortie MOO le lendemain'],
};
const stats=[
 ['CAGR','37,11 %','61,46 %'],['Sharpe','1,49','1,79'],['Sortino','2,65','3,56'],['Calmar','1,86','3,08'],
 ['Drawdown maximal','−19,98 %','−19,97 %'],['Trades gagnants','64,26 %','65,4 %'],['Profit factor','2,97','3,68'],
];
function table(headers,rows){
 const wrap=add('div',undefined,'table-wrap sf-table-wrap'),t=add('table'),head=add('thead'),tr=add('tr'),body=add('tbody');
 for(const x of headers){const h=add('th',x);h.scope='col';tr.append(h);}
 head.append(tr);
 for(const row of rows){
  const r=add('tr');for(const [i,x] of row.entries()){
   const c=add(i===0?'th':'td',typeof x==='string'?x:undefined);
   if(i===0)c.scope='row';
   if(typeof x!=='string')c.append(x);
   r.append(c);
  }body.append(r);
 }
 t.append(head,body);wrap.append(t);return wrap;
}
export function mountStrategy(panel,{url=new URL('data/strategy-f.json',document.baseURI),now=()=>new Date()}={}){
 const title=add('h2','Stratégie K'), intro=add('header',undefined,'sf-intro'), group=add('div'), jump=add('button','Historique ↓','button quiet sf-jump');
 title.id='strategyFTitle';panel.setAttribute('aria-labelledby',title.id);
 group.append(add('p','SAVY / SEMI-CONDUCTEURS · K · 9 DÉC. 2026','eyebrow'),title);
 intro.append(group,jump);
 const snapshot=add('section',undefined,'sf-hero'), summary=add('div',undefined,'sf-summary'), status=add('p','Vérification du dernier signal…','sf-status'), updated=add('p',undefined,'sf-updated');
 status.setAttribute('role','status');snapshot.append(add('p','SIGNAL DE SÉANCE','sf-kicker'),summary,status,updated);
 const detail=add('div',undefined,'strategy-f-detail'), history=add('section',undefined,'sf-history'), study=add('section',undefined,'sf-history sf-k-study'), archive=add('details',undefined,'sf-history sf-k-archive');
 history.tabIndex=-1;
 jump.type='button';jump.addEventListener('click',()=>{history.scrollIntoView({block:'start'});history.focus({preventScroll:true});});
 study.append(add('h3','Backtests de K'),add('p','Résultats historiques fournis, avec hypothèses d’exécution différentes. Ni rendement réel ni garantie.','meta'),table(['Indicateur','QuantConnect','Muse'],stats));
 const studyNote=add('details');
 studyNote.append(add('summary','Simulation conditionnelle à trois ans · Muse'),
  add('p','Doubler : 93,3 % · Tripler : 74,0 % · Terminer en perte : 0,1 % · Drawdown médian : 19,0 %. Probabilités du scénario historique de base uniquement, pas des prévisions.'));
 study.append(studyNote,add('p','Courbe de K non publiée : aucune série de valeurs de portefeuille vérifiée.','meta'));
 const archiveRows=add('div'),curve=add('section',undefined,'sf-curve');
 archive.append(add('summary','Archives · ancienne stratégie F'),add('p','Règles et rendements de l’ancienne version F. Ces données ne sont pas des résultats de K.','meta'),archiveRows,curve);
 const displayArchiveCurve=mountCurve(curve);
 panel.replaceChildren(intro,snapshot,detail,history,study,archive,add('p','USD · Clôtures ajustées pour les signaux; cours du FNB pour les niveaux d’ordre. Vérifications vers 18 h 30 et 21 h 30 HE. Aucun ordre transmis.','meta strategy-f-note'));
 let result=null,historyData=null,inFlight=null,lastKey='',pastLoading=null;
 async function get(path,validate){
  const r=await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(9000)});
  if(!r.ok)throw Error('HTTP '+r.status);
  const value=await r.json();if(!validate(value))throw Error('Format non vérifié');return value;
 }
 function drawArchive(h){
  archiveRows.replaceChildren();
  if(!h){archiveRows.append(add('p','Historique F momentanément indisponible.','meta'));return;}
  archiveRows.append(add('p','Historique des signaux F · clôture du '+date(h.as_of),'meta'),
   table(['Séance F','Signal F','Rendement simulé du FNB'],h.rows.map(r=>[date(r.trade_date),label(r.signal),r.simulation?.status==='closed'?p(r.simulation.return_pct):r.simulation?.status==='unfilled'?'Seuil non atteint':r.signal?'N/D':'—'])));
 }
 archive.addEventListener('toggle',()=>{
  if(!archive.open||pastLoading)return;
  pastLoading=Promise.all([
   get(new URL('strategy-f-archive-history.json',url),validArchiveF).then(drawArchive,()=>drawArchive(null)),
   get(new URL('strategy-f-archive-curve.json',url),validPublicCurve).then(displayArchiveCurve,()=>displayArchiveCurve(null)),
  ]);
 });
 function showOrder(order,plan){
  const card=add('article',undefined,'strategy-f-rule sf-k-order'),title=add('h4',label(order.id)+' · '+modes[order.mode]);
  card.append(title);
  if(order.mode==='blocked_opposite'||order.mode==='blocked_capital'){
   card.append(add('p',order.mode==='blocked_opposite'?'Priorité MOM. Aucun cumul de positions opposées.':'Aucun capital restant après MOM.'));
   return card;
  }
  if(order.mode==='corporate_action'){
   card.append(add('p','Opération sur le FNB. Niveau d’achat suspendu tant que la base de prix n’est pas confirmée.'));
   return card;
  }
  if(order.mode==='virtual')card.append(add('p','0 % du capital : aucune transaction. La limite est suivie uniquement pour la priorité MOM.'));
  else card.append(add('p',(order.requires_mom_fill?'Jusqu’à ':'')+order.allocation_cap_pct+' % du capital'+(order.requires_mom_fill?' restant, après validation de l’exécution MOM (réelle ou virtuelle).':'.')));
  if(order.trigger.type==='LIMIT')card.append(add('p',(order.mode==='virtual'?'Limite virtuelle : ':'LIMIT : ')+dollars.format(order.trigger.limit)+'.'));
  else{
   card.append(add('p','BUY STOP MARKET à l’ouverture officielle du '+order.symbol+' × 1,03.'));
   const field=add('label','Ouverture officielle '+order.symbol+' (USD) '),input=add('input'),out=add('output');
   input.type='text';input.inputMode='decimal';input.maxLength=11;input.autocomplete='off';input.placeholder='Ex. 44,78';field.append(input);out.setAttribute('aria-live','polite');
   input.addEventListener('input',()=>{const threshold=rebThreshold(input.value);out.textContent=threshold===null?'':'Seuil indicatif : '+dollars.format(threshold);});
   card.append(field,out);
  }
  if(order.mode!=='virtual'){
   card.append(add('p','Sortie '+order.exit.type+' : '+(order.exit.type==='MOC'?'à la clôture':'à l’ouverture')+' du '+date(order.exit.date)+'.'));
   if(order.stop_loss_pct)card.append(add('p','Stop-loss : −'+order.stop_loss_pct+' % du prix d’entrée exécuté.'));
  }
  return card;
 }
 function draw(){
  const fresh=publicFreshness(result,now()), key=fresh+JSON.stringify(result);
  if(lastKey===key)return; lastKey=key;
  const current=fresh==='current', verified=result?.status==='verified';
  const orders=current?result.orders:[], primary=orders[0];
  const count=orders.filter(o=>o.mode==='primary'||o.mode==='conditional').length;
  summary.replaceChildren(add('h3',current?label(result.signal):'Signal en attente','strategy-f-signal'));
  snapshot.dataset.state=current?(count?'active':'neutral'):'waiting';
  if(current){
   const badge=result.signal?(count?'SIGNAL CONFIRMÉ':primary?.mode==='virtual'?'AUCUNE ENTRÉE · VIRTUEL':'AUCUNE ENTRÉE VALIDÉE'):'Pas de nouvelle entrée';
   summary.append(add('span',badge,'sf-hero-badge'));
   if(result.super_alert)summary.append(add('span','Super alerte REB SOXS · SOXX ≥ +2 % · informative','sf-hero-badge sf-super-badge'));
   status.textContent='Pour la séance du '+date(result.trade_date)+' · Clôtures du '+date(result.close_date)+'.';
  }else status.textContent=verified?'Dernière clôture K vérifiée : '+date(result.close_date)+'. Aucun plan actuel affiché.':'Aucune clôture K confirmée. Aucun plan affiché.';
  updated.textContent=verified?'Dernière mise à jour du signal : '+datetimeFmt.format(new Date(result.calculated_at))+' (heure du Québec)':'';
  detail.replaceChildren();
  if(current&&orders.length){
   const exec=add('section',undefined,'sf-execution'),orderGrid=add('div',undefined,'strategy-f-rules');
   exec.append(add('h3','Plan théorique de séance'));
   for(const o of orders)orderGrid.append(showOrder(o,result));
   exec.append(orderGrid,add('p','Calculer les seuils à 9 h 30; nouvelles entrées à partir de 9 h 35. Annuler les entrées non exécutées à '+tm(result.cutoff)+'. Le capital disponible et les positions réelles ne sont pas contrôlés.','meta'));
   detail.append(exec);
  }
  const m=verified?result.metrics:null;
  if(m){
   const metrics=add('dl',undefined,'sf-metrics');
   for(const [k,v] of [['SOXX · 1 séance',m.ret1],['SOXX vs MM50',m.soxx/m.sma50-1],['SOXX · 2 séances',m.ret2],['SOXX · 3 séances',m.ret3],['SOXX · 5 séances avant signal',m.prior_ret5],['SOXX vs MM50 · veille',m.prior_vs50],['QQQ · 3 séances',m.qqq3],['SOXX − QQQ · 3 séances',m.ret3-m.qqq3]]){
    const row=add('div');row.dataset.tone=v<0?'down':v>0?'up':'flat';row.append(add('dt',k),add('dd',p(v)));metrics.append(row);
   }
   detail.append(metrics);
  }
  const section=add('section',undefined,'sf-rules-section'),heading=add('div',undefined,'sf-section-head'),grid=add('div',undefined,'strategy-f-rules');
  heading.append(add('h3','Les quatre règles'),add('p',current?'Évaluées à la clôture.':'Règles de K · '+(verified?'dernières clôtures vérifiées':'en attente du premier relevé vérifié')+'.','meta'));
  const progress=m?ruleProgress(m):[];
  for(const [i,id] of IDS.entries()){
   const def=config[id],r=progress[i],order=orders.find(x=>x.id===id),row=add('article',undefined,'strategy-f-rule');
   const head=add('div',undefined,'sf-rule-head'),name=add('div');
   name.append(add('span',String(i+1).padStart(2,'0')+' / '+(id.startsWith('MOM')?'IMPULSION':'REBOND'),'sf-rule-index'),add('h4',label(id)));
   const verdict=r?(order?modes[order.mode]:r.triggered?'Conditions remplies':r.conditions.some(x=>x.near)?'Près d’un seuil':r.conditions.filter(x=>x.met).length+' / '+r.conditions.length+' remplies'):'Règle';
   head.append(name,add('span',verdict,'sf-rule-badge'));row.append(head);
   row.dataset.state=order?.mode==='primary'||order?.mode==='conditional'?'active':r?.conditions.some(x=>x.near)?'near':'neutral';
   if(r){
    const list=add('ul');
    for(const c of r.conditions){
     const li=add('li'),icon=add('span',c.met?'✓':c.near?'≈':'○','sf-condition-icon'),txt=add('span');
     icon.setAttribute('aria-hidden','true');li.dataset.state=c.met?'met':c.near?'near':'neutral';
     txt.append(add('strong',c.label),add('small','Seuil '+op[c.op]+' '+p(c.target)));li.append(icon,txt,add('b',p(c.value),'sf-observation'));list.append(li);
    }row.append(list);
   }else row.append(add('p',def[0]));
   row.append(add('p',def[1],'meta'),add('p',def[2],'meta'));
   if(id==='REB_SOXS')row.append(add('p','Super alerte informative si SOXX ≥ +2 % et conditions remplies.','meta'));
   grid.append(row);
  }
  const operation=add('details',undefined,'sf-k-routine');
  operation.append(add('summary','Priorités et routine (heure du Québec)'),
   add('p','Maximum 100 %, sans emprunt. MOM en premier. Le REB dans le même sens peut utiliser le capital restant seulement après validation de la limite MOM, même si la taille MOM est de 0 %. Si MOM ne déclenche pas, le REB concurrent reste bloqué. Aucune position opposée.'),
   add('p','9 h 30 : relever les ouvertures et sortie MOO. 9 h 35 : confirmer les sorties et préparer les entrées. 15 h 55 : préparer la sortie MOC et annuler les entrées restantes (12 h 55 si fermeture hâtive). 16 h 05 : analyser les clôtures pour la prochaine séance.'),
   add('p','Les heures d’exécution, les types MOO et MOC et leurs délais d’envoi ne sont pas interchangeables. Vérifier l’acceptation et l’exécution chez le courtier. Aucun take-profit.'));
  section.append(heading,grid,operation);detail.append(section);
 }
 function drawHistory(){
  history.replaceChildren(add('h3','Historique des signaux K'));
  if(!historyData||!result||historyData.as_of!==result.close_date){history.append(add('p','Historique non confirmé pour cette clôture.','meta'));return;}
  if(!historyData.rows.length){history.append(add('p','Les séances K s’ajouteront après publication.','meta'));return;}
  const rows=historyData.rows.flatMap(({plan,results})=>plan.orders.length?plan.orders.map((o,i)=>{
   const sim=results[i],msg=sim.status==='closed'?p(sim.return_pct)+(sim.exit_type==='STOP_LOSS'?' · stop':''):reasons[sim.status];
   return [date(plan.trade_date),label(o.id),o.allocation_cap_pct+' %',msg];
  }):[[date(plan.trade_date),'Aucun signal','—','—']]);
  history.append(table(['Séance','Signal','Capital max.','Simulation'],rows),
   add('p','Historique depuis le passage à K. Les rendements sont bruts pour le FNB, avant frais, et ne représentent pas ceux du portefeuille. Les minutes et les ouvertures/clôtures quotidiennes estiment les fills; pour un REB conditionnel, la simulation attend la minute suivante.','meta'));
 }
 return async function refresh(){
  if(inFlight)return inFlight;
  draw();
  inFlight=Promise.all([
   get(url,validPublicPlan).catch(()=>null),
   get(new URL('strategy-f-history.json',url),validPublicHistory).catch(()=>null),
  ]).then(([plan,h])=>{result=plan;historyData=h;draw();drawHistory();}).finally(()=>{inFlight=null;});
  return inFlight;
 };
}
