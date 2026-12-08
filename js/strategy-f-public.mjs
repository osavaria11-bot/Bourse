import {finitePrice, isIso, isSession, session, cutoff, flags, nowNY, tick, expected, ruleProgress} from './strategy-f-engine.mjs';

import {mountCurve,validPublicCurve} from './strategy-f-chart.mjs';

const keys=(object, names)=>object && typeof object==='object' && !Array.isArray(object) && Object.keys(object).length===names.length && names.every(key=>Object.hasOwn(object,key));
const signalKeys=['MOM_SOXL','MOM_SOXS','REB_SOXL','REB_SOXS'];
export function validPublicPlan(p){
  if(!keys(p,['schema_version','close_date','trade_date','calculated_at','source','currency','signal','limit','corporate_action','cutoff','exit','metrics'])||
    p.schema_version!==1||p.source!=='Yahoo Finance'||p.currency!=='USD'||
    !isIso(p.close_date)||!isSession(p.close_date)||p.trade_date!==session(p.close_date,1)||p.cutoff!==cutoff(p.trade_date)||
    typeof p.calculated_at!=='string'||!Number.isFinite(Date.parse(p.calculated_at))||nowNY(new Date(p.calculated_at)).d<p.close_date||
    !keys(p.metrics,['soxx','sma50','ret1','ret2','soxl3','soxs3',...(p.metrics?.ret3===undefined?[]:['ret3'])])||
    !finitePrice(p.metrics.soxx)||!finitePrice(p.metrics.sma50)||
    !['ret1','ret2','soxl3','soxs3',...(p.metrics?.ret3===undefined?[]:['ret3'])].every(k=>Number.isFinite(p.metrics[k])&&p.metrics[k]>-1)||
    ![null,'splits','dividends'].includes(p.corporate_action)) return false;
  const f=flags(p.metrics);
  if(p.signal!==(signalKeys.find(k=>f[k])||null))return false;
  if(!p.signal)return p.limit===null&&p.exit===null&&p.corporate_action===null;
  if(p.signal.startsWith('MOM')&&!p.corporate_action ? !finitePrice(p.limit) : p.limit!==null)return false;
  const same=p.signal==='MOM_SOXS';
  return keys(p.exit,['d','t'])&&p.exit.d===(same?p.trade_date:session(p.trade_date,1))&&p.exit.t===(same?p.cutoff:'09:35');
}

export function rebThreshold(value){
  if(typeof value!=='string'||!/^\d{1,6}(?:[.,]\d{1,4})?$/.test(value.trim()))return null;
  const p=Number(value.trim().replace(',','.'));
  return finitePrice(p) ? tick(p*1.03,true) : null;
}

export function validPublicHistory(h){
  return keys(h,['schema_version','as_of','rows']) && [1,2].includes(h.schema_version) && isIso(h.as_of) &&
    Array.isArray(h.rows) && h.rows.length>0 && h.rows.length<=20 && h.rows[0]?.close_date===h.as_of &&
    h.rows.every((r,i)=>keys(r,['close_date','trade_date','signal','kind',...(h.schema_version===2?['entry_limit','simulation']:[])])&&isIso(r.close_date)&&isSession(r.close_date)&&
      r.trade_date===session(r.close_date,1)&&(i===0||r.close_date===session(h.rows[i-1].close_date,-1))&&
      (r.signal===null||signalKeys.includes(r.signal))&&['official','reconstructed'].includes(r.kind)&&
      (h.schema_version===1||validSimulation(r,h.as_of)));
}
function validSimulation(row,asOf){
  const {signal,simulation:s,entry_limit:limit}=row;
  if(limit!==null&&(!signal?.startsWith('MOM')||!finitePrice(limit)))return false;
  if(s?.status==='closed')return signal!==null&&
    (signal==='MOM_SOXS'?row.trade_date:session(row.trade_date,1))<=asOf&&
    keys(s,['status','entry','exit','return_pct'])&&finitePrice(s.entry)&&finitePrice(s.exit)&&
    s.return_pct===s.exit/s.entry-1;
  return keys(s,['status'])&&(signal?
    ['pending','unavailable','unfilled','corporate_action'].includes(s.status)&&(s.status!=='unfilled'||row.trade_date<=asOf):
    s.status==='no_signal');
}

export function superAlertActive(plan,now){
  return plan?.signal==='REB_SOXS' && plan.corporate_action===null &&
    Number.isFinite(plan.metrics?.ret1) && plan.metrics.ret1>=0.02-1e-12 &&
    publicFreshness(plan,now)==='current';
}

export function mountStrategy(panel,{url=new URL('data/strategy-f.json',document.baseURI),now=()=>new Date()}={}){
  const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const title=el('h2','Stratégie F'), status=el('p','Chargement du dernier signal…','sf-status');
  const intro=el('header',undefined,'sf-intro'), snapshot=el('section',undefined,'sf-hero'), detail=el('div',undefined,'strategy-f-detail');
  const history=el('section',undefined,'sf-history'),curve=el('section',undefined,'sf-history sf-curve');
  const displayCurve=mountCurve(curve);
  title.id='strategyFTitle';panel.setAttribute('aria-labelledby',title.id);status.setAttribute('role','status');
  const introLabel=el('div'), jump=el('button','Historique ↓','button quiet sf-jump');
  introLabel.append(el('p','SAVY / SEMI-CONDUCTEURS','eyebrow'),title);
  jump.type='button';
  history.tabIndex=-1;
  jump.addEventListener('click',()=>{history.scrollIntoView({block:'start'});history.focus({preventScroll:true});});
  intro.append(introLabel,jump);
  const updated=el('p',undefined,'sf-updated');
  snapshot.append(el('p','SIGNAL DE SÉANCE','sf-kicker'),el('div',undefined,'sf-summary'),status,updated);
  const alert=el('section',undefined,'sf-super-alert');
  const alertState=el('p','Signal non vérifié','sf-super-state');
  alertState.setAttribute('role','status');
  alert.setAttribute('aria-labelledby','sfSuperTitle');
  const alertTitle=el('h3','Super alerte · REB SOXS');
  alertTitle.id='sfSuperTitle';
  const alertStats=el('dl',undefined,'sf-super-stats');
  for(const [name,value] of [['Trades gagnants','92,9 %'],['Moyenne par trade','+9,47 %'],['Pire trade','−7,26 %']]){
    const cell=el('div');
    cell.append(el('dt',name),el('dd',value));alertStats.append(cell);
  }
  alert.append(alertTitle,alertState,el('p','Active seulement si REB SOXS est le signal retenu et que SOXX a gagné au moins 2 % sur une séance.'),alertStats,
    el('p','Simulation sur cours journaliers, 2023–2026 : 13 gains sur 14 trades exécutés, avant frais. Rendements du trade, pas du portefeuille. Petit échantillon, pas une probabilité de gain future.','sf-super-note'));
  function drawAlert(plan,now){
    const active=superAlertActive(plan,now);
    alert.dataset.state=active?'active':'idle';
    alertState.textContent=active?'ACTIVE · pour le '+date(plan.trade_date):
      plan&&publicFreshness(plan,now)==='current'?'Non déclenchée':'Signal non vérifié';
  }
  history.setAttribute('aria-label','Historique des signaux');
  panel.replaceChildren(intro,snapshot,alert,detail,curve,history,el('p','Clôtures régulières USD : Yahoo Finance · Vérifications vers 18 h 30 et 21 h 30 HE · Aucun ordre automatique.','meta strategy-f-note'));
  const summary=snapshot.querySelector('.sf-summary');
  const usd=new Intl.NumberFormat('fr-CA',{style:'currency',currency:'USD',maximumFractionDigits:4});
  const pct=new Intl.NumberFormat('fr-CA',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'});
  const plainDate=new Intl.DateTimeFormat('fr-CA',{dateStyle:'long',timeZone:'UTC'});
  const compactDate=new Intl.DateTimeFormat('fr-CA',{day:'numeric',month:'short',timeZone:'UTC'});
  const date=d=>plainDate.format(new Date(d+'T12:00:00Z'));
  const refreshFormat=new Intl.DateTimeFormat('fr-CA',{day:'numeric',month:'long',hour:'numeric',minute:'2-digit',timeZone:'America/Toronto'});
  const time=t=>t.replace(':',' h ');
  const label=id=>id?.replace('_',' ')??'Aucun signal';
  const op={'<':'<','>':'>','<=':'≤','>=':'≥'};
  let result=null,inFlight=null,paint='',historyData=null,historyPaint='',expanded=false;
  function draw(){
    if(!result)return;
    const moment=now(), f=publicFreshness(result,moment), key=f+JSON.stringify(result);
    if(key===paint)return;
    paint=key;drawAlert(result,moment);detail.replaceChildren();summary.replaceChildren();
    updated.textContent='Dernière mise à jour du signal : '+refreshFormat.format(new Date(result.calculated_at))+' (heure du Québec)';
    snapshot.dataset.state=f==='current'?(result.signal?'active':'neutral'):'waiting';
    const current=f==='current';
    if(!current){
      summary.append(el('h3','Signal en attente','strategy-f-signal'));
      status.textContent=f==='stale'?'Dernière clôture vérifiée : '+date(result.close_date)+'. Analyse de la clôture du '+date(expected(now()))+' à venir.':'Signal non confirmé pour la séance attendue.';
      if(f!=='stale')return;
    }else{
      summary.append(el('h3',label(result.signal),'strategy-f-signal'),el('span',result.signal?(result.corporate_action?'SIGNAL · PRIX À VALIDER':'SIGNAL CONFIRMÉ'):'Pas de nouvelle entrée','sf-hero-badge'));
      status.textContent='Pour la séance du '+date(result.trade_date)+' · Clôtures du '+date(result.close_date)+'.';
    }
    if(current&&result.signal){
      const execution=el('section',undefined,'sf-execution');
      execution.append(el('h3','Plan de séance'));
      if(result.corporate_action){
        execution.append(el('p','Opération sur le FNB signalée par la source. Confirmer les prix et les conditions avant toute entrée.'));
      }else if(result.limit!==null){
        execution.append(el('p','Entrée limite : '+usd.format(result.limit)+' à partir de 9 h 35.'));
      }else{
        execution.append(el('p','Seuil : ouverture officielle du FNB × 1,03, arrondi au tick supérieur. Pas d’entrée avant 9 h 35.'));
        const field=el('label','Ouverture officielle (USD) '),input=el('input'),output=el('output');
        input.type='text';input.inputMode='decimal';input.maxLength=11;input.autocomplete='off';input.placeholder='Ex. 44,78';field.append(input);
        output.setAttribute('aria-live','polite');
        input.addEventListener('input',()=>{const value=rebThreshold(input.value);output.textContent=value===null?'':'Seuil indicatif : '+usd.format(value);});
        execution.append(field,output);
      }
      if(result.exit&&!result.corporate_action){
        execution.append(el('p','Si exécuté : sortie le '+date(result.exit.d)+' à '+time(result.exit.t)+'. Annulation de l’ordre non exécuté à '+time(result.cutoff)+'.'));
      }
      detail.append(execution);
    }
    const metrics=el('dl',undefined,'sf-metrics');
    const m=result.metrics;
    for(const [name,value] of [['SOXX · 1 séance',m.ret1],['SOXX vs MM50',m.soxx/m.sma50-1],['SOXX · 2 séances',m.ret2],['SOXX · 3 séances',m.ret3]]){
      const x=el('div');x.dataset.tone=value<0?'down':value>0?'up':'flat';
      x.append(el('dt',name),el('dd',Number.isFinite(value)?pct.format(value):'N/D'));metrics.append(x);
    }
    const section=el('section',undefined,'sf-rules-section'),heading=el('div',undefined,'sf-section-head');
    heading.append(el('h3','Les quatre règles'),el('p',current?'Conditions évaluées à la clôture.':'Lecture historique · clôture du '+date(result.close_date)+'.','meta'));
    const grid=el('div',undefined,'strategy-f-rules');
    for(const [i,rule] of ruleProgress(m).entries()){
      const row=el('article',undefined,'strategy-f-rule');
      const met=rule.conditions.filter(c=>c.met).length, selected=rule.id===result.signal, all=met===rule.conditions.length, close=rule.conditions.some(c=>c.near);
      row.dataset.state=current&&selected?'active':all?'met':close?'near':'neutral';
      const head=el('div',undefined,'sf-rule-head'), name=el('div');
      name.append(el('span',String(i+1).padStart(2,'0')+' / '+(rule.id.startsWith('MOM')?'IMPULSION':'REBOND'),'sf-rule-index'),el('h4',label(rule.id)));
      const badge=el('span',selected?(current?'Retenu':'Retenu à cette clôture'):all?'Bloqué par priorité':close?'Près d’un seuil':met+' / '+rule.conditions.length+' remplies','sf-rule-badge');head.append(name,badge);
      const bar=el('div',undefined,'sf-rule-progress');bar.setAttribute('aria-hidden','true');
      const list=el('ul');
      for(const c of rule.conditions){
        const segment=el('span');segment.dataset.state=c.met?'met':c.near?'near':'neutral';bar.append(segment);
        const li=el('li'), icon=el('span',c.met?'✓':c.near?'≈':'○','sf-condition-icon');icon.setAttribute('aria-hidden','true');
        li.dataset.state=segment.dataset.state;
        const text=el('span');text.append(el('strong',c.label),el('small','Seuil '+op[c.op]+' '+pct.format(c.target)+' · '+(c.met?'Remplie':c.near?'Proche':'Non remplie')));
        li.append(icon,text,el('b',pct.format(c.value),'sf-observation'));list.append(li);
      }
      row.append(head,bar,list);grid.append(row);
    }
    if(!current)detail.append(el('p','Derniers chiffres vérifiés · '+date(result.close_date),'meta sf-last-metrics'));
    section.append(heading,grid);detail.append(metrics,section);
  }
  function drawHistory(){
    const key=String(expanded)+JSON.stringify(historyData);
    if(key===historyPaint)return;
    historyPaint=key;history.replaceChildren();
    const heading=el('div',undefined,'sf-section-head');heading.append(el('h3','Historique des signaux'));
    if(historyData)heading.append(el('p',historyData.rows.length+' séances · simulation, pas des transactions','meta'));
    history.append(heading);
    if(!historyData){history.append(el('p','Historique momentanément indisponible.','meta'));return;}
    const table=el('table'),head=el('thead'),headRow=el('tr'),body=el('tbody');
    for(const name of ['Séance','Signal','Rendement simulé','Origine']){const th=el('th',name);th.scope='col';headRow.append(th);}
    head.append(headRow);
    for(const r of historyData.rows.slice(0,expanded?20:6)){
      const tr=el('tr'), th=el('th',compactDate.format(new Date(r.trade_date+'T12:00Z')));th.scope='row';th.title=date(r.trade_date);
      const signal=el('td',label(r.signal));signal.dataset.signal=r.signal??'none';
      const sim=r.simulation, state=sim?.status??(r.signal?'unavailable':'no_signal');
      const display={pending:'En attente',unfilled:'Non exécuté',unavailable:'N/D',corporate_action:'Non calculé',no_signal:'—'};
      const performance=el('td',state==='closed'?pct.format(sim.return_pct):display[state],'sf-return');
      performance.dataset.tone=state!=='closed'?'flat':sim.return_pct>0?'up':sim.return_pct<0?'down':'flat';
      if(state==='closed')performance.title='Entrée simulée : '+usd.format(sim.entry)+' · Sortie simulée : '+usd.format(sim.exit);
      if(state==='unfilled')performance.append(el('small',r.signal.startsWith('MOM')?'Prix limite non atteint':'Seuil d’achat non atteint','sf-unfilled-reason'));
      if(state==='unavailable')performance.title='Données intrajournalières insuffisantes';
      if(state==='corporate_action')performance.title='Opération sur le FNB';
      tr.append(th,signal,performance,el('td',r.kind==='official'?'Publié':'Recalculé'));body.append(tr);
    }
    table.append(head,body);history.append(table);
    if(historyData.rows.length>6){
      const more=el('button',expanded?'Voir moins':'Voir les '+historyData.rows.length+' séances','button quiet sf-more');
      more.type='button';more.setAttribute('aria-expanded',String(expanded));
      more.addEventListener('click',()=>{expanded=!expanded;drawHistory();history.querySelector('.sf-more')?.focus({preventScroll:true});});
      history.append(more);
    }
    history.append(el('p','Rendement brut du FNB entre l’entrée et la sortie simulées, pas celui du portefeuille. Cours à la minute (Yahoo Finance), sans frais ni écart acheteur-vendeur. L’ouverture de 9 h 30 sert d’estimation pour REB. N/D : données insuffisantes.','meta'));
  }
  async function fetchValid(path,validate){
    const response=await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error();
    const x=await response.json();if(!validate(x))throw Error();return x;
  }
  return async function refresh(){
    if(inFlight)return inFlight;
    draw();
    inFlight=Promise.all([
      fetchValid(url,validPublicPlan).then(p=>{result=p;draw();}).catch(()=>{
        result=null;paint='';drawAlert(null,now());detail.replaceChildren();summary.replaceChildren(el('h3','Données indisponibles','strategy-f-signal'));
        snapshot.dataset.state='waiting';updated.textContent='';status.textContent='Signal non vérifié. Aucun plan affiché.';
      }),
      fetchValid(new URL('strategy-f-curve.json',url),validPublicCurve).then(displayCurve).catch(()=>displayCurve(null)),
      fetchValid(new URL('strategy-f-history.json',url),validPublicHistory).then(h=>{historyData=h;drawHistory();}).catch(()=>{historyData=null;drawHistory();})
    ]).finally(()=>{inFlight=null;});
    return inFlight;
  };
}

export function publicFreshness(plan,now){
  try{
    const d=expected(now);
    return plan.close_date===d?'current':plan.close_date<d?'stale':'unverified';
  }catch{return 'unverified';}
}
