import {isIso,isSession,session} from './strategy-f-engine.mjs';

export function monthsBefore(iso,months){
  const [y,m,d]=iso.split('-').map(Number), base=new Date(Date.UTC(y,m-1-months,1));
  const lastDay=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+1,0)).getUTCDate();
  base.setUTCDate(Math.min(d,lastDay));
  return base.toISOString().slice(0,10);
}
const keys=(o,n)=>o&&typeof o==='object'&&Object.keys(o).length===n.length&&n.every(k=>Object.hasOwn(o,k));
export function validPublicCurve(data){
  if(!keys(data,['schema_version','as_of','generated_at','source','method','series'])||data.schema_version!==1||
    !isIso(data.as_of)||!isSession(data.as_of)||data.source!=='Yahoo Finance'||data.method!=='daily_ohlc_proxy'||
    typeof data.generated_at!=='string'||!Number.isFinite(Date.parse(data.generated_at))||
    !Array.isArray(data.series)||data.series.length<730||data.series.length>770)return false;
  const at=monthsBefore(data.as_of,36), rows=data.series;
  return rows[0]?.[0]===(isSession(at)?at:session(at,-1))&&rows[0][1]===100&&rows.at(-1)?.[0]===data.as_of&&
    rows.every((r,i)=>Array.isArray(r)&&r.length===2&&isIso(r[0])&&isSession(r[0])&&
      (i===0||r[0]===session(rows[i-1][0],1))&&Number.isFinite(r[1])&&r[1]>0&&r[1]<1e8);
}
export function curvePeriod(series,months){
  const first=monthsBefore(series.at(-1)[0],months);
  const i=series.findIndex(([d])=>d>=first);
  const start=i<=0?0:series[i][0]===first?i:i-1;
  const points=series.slice(start).map(([d,l])=>({d,value:l/series[start][1]-1}));
  let peak=0,drawdown=0;
  for(const {value} of points){peak=Math.max(peak,1+value);drawdown=Math.min(drawdown,(1+value)/peak-1);}
  return {points,total:points.at(-1).value,drawdown};
}

export function mountCurve(section){
  const el=(t,s,c)=>{const n=document.createElement(t);if(s!==undefined)n.textContent=s;if(c)n.className=c;return n;};
  const svg=(t,attrs)=>{const n=document.createElementNS('http://www.w3.org/2000/svg',t);Object.entries(attrs).forEach(([k,v])=>n.setAttribute(k,String(v)));return n;};
  const dateFormat=new Intl.DateTimeFormat('fr-CA',{dateStyle:'medium',timeZone:'UTC'});
  const shortFormat=new Intl.DateTimeFormat('fr-CA',{month:'short',year:'2-digit',timeZone:'UTC'});
  const signed=new Intl.NumberFormat('fr-CA',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'});
  const axisFormat=new Intl.NumberFormat('fr-CA',{style:'percent',maximumFractionDigits:1});
  const dt=(s,f=dateFormat)=>f.format(new Date(s+'T12:00Z'));
  const title=el('h3','Rendement de la stratégie'), intro=el('div',undefined,'sf-section-head');
  intro.append(title,el('span','SIMULATION QUOTIDIENNE','sf-model-badge'));
  const periods=el('div',undefined,'sf-periods'), stats=el('div',undefined,'sf-curve-stats');
  periods.setAttribute('role','group');periods.setAttribute('aria-label','Période du graphique');
  const plot=el('div',undefined,'sf-plot'), inspect=el('label','Explorer par date','sf-explore'), slider=el('input'), output=el('output');
  slider.type='range';slider.min='0';slider.step='1';inspect.append(slider,output);
  const subtitle=el('p',undefined,'meta'), warning=el('p','Estimation sur les cours quotidiens : 50 % du capital simulé par entrée, hors frais, écart acheteur-vendeur et distributions. Les hauts et bas de la séance estiment les déclenchements; l’ouverture et la clôture remplacent les prix de 9 h 35 et 15 h 55. Ce graphique ne reproduit pas le backtest à la minute ni tes transactions.','meta');
  let data=null,months=36,canvas,read,points=[];
  const buttons=new Map();
  for(const [m,label] of [[1,'1 M'],[3,'3 M'],[6,'6 M'],[12,'1 A'],[36,'3 A']]){
    const b=el('button',label,'button quiet');b.type='button';b.setAttribute('aria-pressed',String(m===months));
    b.addEventListener('click',()=>{months=m;draw();});periods.append(b);buttons.set(m,b);
  }
  section.append(intro,subtitle,periods,stats,plot,inspect,warning);
  slider.addEventListener('input',()=>read?.(+slider.value));
  function draw(){
    for(const [m,b] of buttons){b.setAttribute('aria-pressed',String(m===months));b.disabled=!data;}
    stats.replaceChildren();plot.replaceChildren();inspect.hidden=!data;warning.hidden=!data;
    if(!data){subtitle.textContent='Historique de rendement indisponible.';return;}
    const p=curvePeriod(data.series,months);
    points=p.points;
    subtitle.textContent=dt(points[0].d)+' au '+dt(points.at(-1).d)+' · Valeur aux clôtures';
    for(const [name,value] of [['Rendement sur la période',p.total],['Repli maximal sur la période',p.drawdown]]){
      const stat=el('div'),number=el('strong',signed.format(value));
      if(value>0)number.dataset.tone='up';if(value<0)number.dataset.tone='down';
      stat.append(el('span',name,'meta'),number);stats.append(stat);
    }
    const width=Math.max(240,Math.min(1200,plot.clientWidth||600)), height=220, left=50,right=13,top=10,bottom=27;
    const ys=points.map(v=>v.value), rawLow=Math.min(0,...ys), rawHigh=Math.max(0,...ys);
    const pad=Math.max((rawHigh-rawLow)*.09,.004);
    const low=rawLow-pad, high=rawHigh+pad, w=width-left-right,h=height-top-bottom;
    const x=i=>left+w*i/(points.length-1);
    const y=v=>top+h*(high-v)/(high-low);
    canvas=svg('svg',{viewBox:`0 0 ${width} ${height}`,height,role:'img','aria-label':'Courbe du rendement simulé, '+subtitle.textContent});
    const grid=svg('g',{class:'sf-grid'});canvas.append(grid);
    for(const val of [rawLow,rawLow+(rawHigh-rawLow)/2,rawHigh].filter((v,i,a)=>i===0||Math.abs(v-a[i-1])>.001)){
      grid.append(svg('line',{x1:left,x2:width-right,y1:y(val),y2:y(val)}));
      const tx=svg('text',{x:left-6,y:y(val)+4,'text-anchor':'end'});tx.textContent=axisFormat.format(val);grid.append(tx);
    }
    const indices=[0,Math.round((points.length-1)/2),points.length-1];
    for(const [i,idx] of indices.entries()){
      const t=svg('text',{x:x(idx),y:height-6,'text-anchor':['start','middle','end'][i]});
      t.textContent=dt(points[idx].d,months===1?dateFormat:shortFormat);grid.append(t);
    }
    const path=points.map((p,i)=>(i?'L':'M')+x(i).toFixed(2)+','+y(p.value).toFixed(2)).join(' ');
    canvas.append(svg('path',{d:path+` L${x(points.length-1)},${y(0)} L${x(0)},${y(0)} Z`,class:'sf-chart-area'}));
    canvas.append(svg('path',{d:path,class:'sf-chart-line',fill:'none'}));
    const cursor=svg('g',{class:'sf-chart-cursor'});const vline=svg('line',{y1:top,y2:height-bottom}), dot=svg('circle',{r:4});cursor.append(vline,dot);canvas.append(cursor);
    slider.max=String(points.length-1);
    read=i=>{
      slider.value=String(i);
      const point=points[i], pos=x(i);
      output.textContent=dt(point.d)+' · '+signed.format(point.value);
      slider.setAttribute('aria-valuetext',output.textContent);
      vline.setAttribute('x1',pos);vline.setAttribute('x2',pos);dot.setAttribute('cx',pos);dot.setAttribute('cy',y(point.value));
    };
    read(points.length-1);
    canvas.addEventListener('pointerdown',select);
    canvas.addEventListener('pointermove',e=>{if(e.pointerType==='mouse')select(e);});
    function select(e){
      const box=canvas.getBoundingClientRect(), px=(e.clientX-box.left)*width/box.width;
      read(Math.max(0,Math.min(points.length-1,Math.round((px-left)*(points.length-1)/w))));
    }
    plot.append(canvas);
  }
  let lastWidth=0;
  const observer=new ResizeObserver(([e])=>{const w=Math.round(e.contentRect.width);if(w!==lastWidth&&w>0){lastWidth=w;draw();}});
  observer.observe(plot);
  return next=>{if(next===data)return;data=next;draw();};
}
