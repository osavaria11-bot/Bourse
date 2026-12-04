(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.MarketBreadthUtils=factory();})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const IDS=['sp500','tsx','europe','emerging'],WINDOWS=[20,50,100,200];
 const validDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
 function normalize(data){
  if(data?.schema_version!==1||JSON.stringify(data.windows)!==JSON.stringify(WINDOWS)||JSON.stringify(data.markets?.map(m=>m.id))!==JSON.stringify(IDS))throw Error('Format des données de participation invalide.');
  for(const m of data.markets){let previous='';if(typeof m.product!=='string'||!/^https:\/\/www\.(?:ishares|blackrock)\.com\//.test(m.product))throw Error('Source de participation invalide.');if(!['current','stale','unavailable'].includes(m.status))throw Error('Statut de participation invalide.');
   for(const p of m.history){if(!validDate(p.date)||p.date<=previous||!Number.isInteger(p.universe)||p.universe<=0)throw Error('Dates ou univers invalides.');previous=p.date;
    for(const w of WINDOWS){const a=p.above[w],n=p.eligible[w],v=p.values[w];if(!Number.isInteger(a)||!Number.isInteger(n)||a<0||a>n||n>p.universe||v!==null&&(!Number.isFinite(v)||v<0||v>100||n<p.universe*.9||Math.abs(v-a/n*100)>.0001))throw Error('Pourcentage ou couverture invalide.');}
   }
   previous=latest(m)?.date||'';for(const p of m.preliminary||[]){
    if(m.id!=='emerging'||!validDate(p.date)||p.date<=previous||p.date>data.expected_cutoff||!validDate(p.composition_date)||!Number.isInteger(p.universe)||p.universe<=0||!Object.keys(p.windows).length)throw Error('Estimation EEM invalide.');previous=p.date;
    for(const [w,v] of Object.entries(p.windows)){const a=v.above,n=v.eligible,l=v.lagged,t=p.universe;
     if(!WINDOWS.includes(Number(w))||![a,n,l].every(Number.isInteger)||a<0||a>n||n>t||l<0||l>n||n<t*.8||n-l<t*.5||[['value',a/n],['lower',a/t],['upper',(a+t-n)/t]].some(([k,x])=>!Number.isFinite(v[k])||Math.abs(v[k]-x*100)>.0001))throw Error('Couverture de l’estimation EEM invalide.');
    }
   }
   previous='';for(const p of m.rsi_history||[]){if(!validDate(p.date)||p.date<=previous||p.value!==null&&(!Number.isFinite(p.value)||p.value<0||p.value>100))throw Error('Historique RSI invalide.');previous=p.date;}
  }return data;
 }
 function range(history,key){if(!history.length||key==='ALL')return history;const days={'1M':31,'3M':93,'6M':186,'1Y':366}[key],years={'3Y':3,'5Y':5,'10Y':10}[key];if(!days&&!years)return history;const cutoff=new Date(history.at(-1).date+'T12:00:00Z');if(years){const year=cutoff.getUTCFullYear()-years,month=cutoff.getUTCMonth(),day=cutoff.getUTCDate();cutoff.setUTCFullYear(year,month,1);cutoff.setUTCDate(Math.min(day,new Date(Date.UTC(year,month+1,0)).getUTCDate()));}else cutoff.setUTCDate(cutoff.getUTCDate()-days);return history.filter(p=>p.date>=cutoff.toISOString().slice(0,10));}
 function latest(m,windows=WINDOWS){return [...m.history].reverse().find(p=>windows.every(w=>p.values[w]!==null))||null;}
 function nearest(history,fraction){if(!history.length)return null;const first=Date.parse(history[0].date),target=first+Math.max(0,Math.min(1,fraction))*(Date.parse(history.at(-1).date)-first);let low=0,high=history.length-1;while(low<high){const mid=Math.floor((low+high)/2);if(Date.parse(history[mid].date)<target)low=mid+1;else high=mid;}return low>0&&target-Date.parse(history[low-1].date)<=Date.parse(history[low].date)-target?history[low-1]:history[low];}
 function rsiAt(m,day){const rows=m.rsi_history||[];let low=0,high=rows.length;while(low<high){const mid=Math.floor((low+high)/2);if(rows[mid].date<=day)low=mid+1;else high=mid;}const p=rows[low-1];return p&&(Date.parse(day)-Date.parse(p.date))/86400000<=3?p:null;}
 function chartRows(m){
  const rows=new Map(m.history.map(p=>[p.date,p]));
  for(const p of m.preliminary||[]){const row=rows.get(p.date);rows.set(p.date,{...(row||{date:p.date,values:Object.fromEntries(WINDOWS.map(w=>[w,null]))}),estimate:p});}
  return [...rows.values()].sort((a,b)=>a.date.localeCompare(b.date));
 }
 // Use the validated value first, then any eligible per-horizon EEM reading.
 // Split styling between segments, not the line itself. An unavailable row
 // breaks both paths, so there is no interpolation across missing readings.
 function lineSeries(rows,w,point){
  const values=rows.map(row=>{
   const value=row.values[w],p=row.estimate,e=p?.windows[w];
   if(Number.isFinite(value))return {row,value,estimated:false};
   if(!e||!Number.isFinite(e.value))return null;
   return {row,value:e.value,estimated:e.eligible<p.universe*.9};
  });
  let solid='',estimated='',lastType=null;
  const isolated=[];
  for(let i=0;i<values.length;i++){
   const current=values[i],prev=values[i-1];
   if(!current){lastType=null;continue;}
   if(!prev){lastType=null;if(!values[i+1]&&current.row.estimate?.windows[w])isolated.push(current);continue;}
   const type=prev.estimated||current.estimated?'estimated':'solid';
   const segment=(type===lastType?'':'M'+point(prev.row,prev.value)+' ')+'L'+point(current.row,current.value)+' ';
   if(type==='estimated')estimated+=segment;else solid+=segment;
   lastType=type;
  }
  return {solid,estimated,isolated};
 }
 return {chartRows,lineSeries,normalize,range,latest,nearest,rsiAt,IDS,WINDOWS};
});
