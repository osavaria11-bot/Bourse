import {finitePrice, isIso, isSession, session, cutoff, flags, nowNY, tick, expected, ruleProgress} from './strategy-f-engine.mjs';

const keys=(object, names)=>object && typeof object==='object' && !Array.isArray(object) && Object.keys(object).length===names.length && names.every(key=>Object.hasOwn(object,key));
const signalKeys=['MOM_SOXL','MOM_SOXS','REB_SOXL','REB_SOXS'];
export function validPublicPlan(p){
  if(!keys(p,['schema_version','close_date','trade_date','calculated_at','source','currency','signal','limit','corporate_action','cutoff','exit','metrics'])||
    p.schema_version!==1||p.source!=='Yahoo Finance'||p.currency!=='USD'||
    !isIso(p.close_date)||!isSession(p.close_date)||p.trade_date!==session(p.close_date,1)||p.cutoff!==cutoff(p.trade_date)||
    typeof p.calculated_at!=='string'||!Number.isFinite(Date.parse(p.calculated_at))||nowNY(new Date(p.calculated_at)).d<p.close_date||
    !keys(p.metrics,['soxx','sma50','ret1','ret2','soxl3','soxs3'])||
    !finitePrice(p.metrics.soxx)||!finitePrice(p.metrics.sma50)||
    !['ret1','ret2','soxl3','soxs3'].every(k=>Number.isFinite(p.metrics[k])&&p.metrics[k]>-1)||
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

export function mountStrategy(panel,{url=new URL('data/strategy-f.json',document.baseURI), now=()=>new Date()}={}){
  const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const title=el('h2','Stratégie F'), status=el('p','Chargement du dernier signal…','meta');
  const snapshot=el('section',undefined,'strategy-f-card'), detail=el('div',undefined,'strategy-f-detail');
  title.id='strategyFTitle';panel.setAttribute('aria-labelledby',title.id);status.setAttribute('role','status');
  snapshot.append(el('p','SOXX · SOXL · SOXS','eyebrow'),title,status,detail);
  panel.replaceChildren(snapshot,el('p','Calcul sur les clôtures régulières USD de Yahoo Finance. Vérification vers 18 h 30 et 21 h 30 (heure du Québec). Aucun ordre automatique.','meta strategy-f-note'));
  const usd=new Intl.NumberFormat('fr-CA',{style:'currency',currency:'USD',maximumFractionDigits:4});
  const pct=new Intl.NumberFormat('fr-CA',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'});
  const plainDate=new Intl.DateTimeFormat('fr-CA',{dateStyle:'long',timeZone:'UTC'});
  const date=d=>plainDate.format(new Date(d+'T12:00:00Z'));
  const time=t=>t.replace(':',' h ');
  let result=null, inFlight=null;
  function draw(){
    if(!result)return;
    const freshness=publicFreshness(result,now());
    status.textContent=(freshness==='current'?'Séance du '+date(result.trade_date):freshness==='stale'?'Mise à jour en attente. Dernière clôture vérifiée : '+date(result.close_date)+'.':'Signal non confirmé pour la séance attendue.')+
      (freshness==='current'?' · Clôtures du '+date(result.close_date)+'.':'');
    detail.replaceChildren();
    if(freshness!=='current')return;
    const name=result.signal?.replace('_',' ')??'Aucun signal';
    detail.append(el('h3',name,'strategy-f-signal'));
    if(!result.signal){
      detail.append(el('p','Aucune des quatre règles ne déclenche de nouvelle entrée pour cette séance.'));
    } else if(result.corporate_action) {
      detail.append(el('p','Opération sur le FNB signalée par la source. Confirmer les prix et les conditions avant toute entrée.'));
    } else if(result.limit!==null){
      detail.append(el('p','Entrée limite : '+usd.format(result.limit)+' à partir de 9 h 35.'));
    } else {
      detail.append(el('p','Seuil d’entrée : ouverture officielle du FNB × 1,03, arrondi au tick supérieur. Pas d’entrée avant 9 h 35.'));
      const label=el('label','Ouverture officielle (USD) '), input=el('input'), output=el('output');
      input.type='text';input.inputMode='decimal';input.maxLength=11;input.autocomplete='off';input.placeholder='Ex. 44,78';label.append(input);
      output.setAttribute('aria-live','polite');
      input.addEventListener('input',()=>{const threshold=rebThreshold(input.value);output.textContent=threshold===null?'':'Seuil indicatif : '+usd.format(threshold);});
      detail.append(label,output);
    }
    if(result.exit && !result.corporate_action){
      detail.append(el('p','Si exécuté : sortie prévue le '+date(result.exit.d)+' à '+time(result.exit.t)+'. Annuler l’ordre non exécuté à '+time(result.cutoff)+'.'));
    }
    const rules=el('div',undefined,'strategy-f-rules');
    for(const rule of ruleProgress(result.metrics)){
      const row=el('article',undefined,'strategy-f-rule');
      const passed=rule.conditions.every(c=>c.met);
      row.append(el('h4',rule.id.replace('_',' ')),el('p',rule.id===result.signal?'Signal retenu':passed?'Remplie, priorité à un autre signal':rule.conditions.some(c=>c.near)?'Au moins une condition près du seuil':'Non déclenchée','meta'));
      const list=el('ul');
      for(const c of rule.conditions){const op={'<':'<','>':'>','<=':'≤','>=':'≥'}[c.op];list.append(el('li',c.label+' : '+pct.format(c.value)+' ('+op+' '+pct.format(c.target)+') · '+(c.met?'OK':c.near?'près du seuil':'non')));}
      row.append(list);rules.append(row);
    }
    detail.append(rules);
  }
  return async function refresh(){
    if(inFlight)return inFlight;
    draw();
    inFlight=(async()=>{
      try{
        const response=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(8000)});
        if(!response.ok)throw Error();
        const p=await response.json();
        if(!validPublicPlan(p))throw Error();
        result=p;draw();
      }catch{
        result=null;detail.replaceChildren();
        status.textContent='Signal non vérifié : données indisponibles. Aucun plan affiché.';
      }finally{inFlight=null;}
    })();
    return inFlight;
  };
}

export function publicFreshness(plan,now){
  try{
    const d=expected(now);
    return plan.close_date===d?'current':plan.close_date<d?'stale':'unverified';
  }catch{return 'unverified';}
}
