const svgNS='http://www.w3.org/2000/svg';
const full=n=>Number(n||0).toLocaleString('zh-CN');
const short=n=>new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:1}).format(n);
const make=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
const svg=(tag,attrs={})=>{const node=document.createElementNS(svgNS,tag);for(const [key,value] of Object.entries(attrs))node.setAttribute(key,String(value));return node;};
const colors=['#0072B2','#D55E00','#009E73','#7B4AB8','#B8860B','#CC4C7A','#008B8B','#8C564B','#2E4372','#6B8E23','#59636E'];
const months=Array.from({length:11},(_,i)=>`2026-${String(i+1).padStart(2,'0')}`);

function overviewChart(data,categories,names,metric,mode,focus,highlight){
 const available=new Set(data.rows.map(r=>r.month)),byKey=new Map(data.rows.map(r=>[`${r.category}:${r.month}`,r]));
 const series=categories.map((key,index)=>{const values=months.map(month=>Number(byKey.get(`${key}:${month}`)?.[metric]||0));const base=values[0];return {key,name:names[key]||key,color:colors[index%colors.length],values,base,plotted:mode==='index'&&base>0?values.map(value=>value/base*100):values};});
 const valid=series.filter(s=>mode!=='index'||s.base>0),maximum=Math.max(1,...valid.flatMap(s=>s.plotted));
 const wrap=make('div',undefined,'trend-overview'),plot=svg('svg',{viewBox:'0 0 620 310',role:'img','aria-label':`2026年1月至11月11个分类的${metric==='qv'?'搜索QV':'词条UV加总'}${mode==='index'?'相对变化':'原始数值'}折线图`});
 const left=65,right=605,top=16,bottom=265;
 for(let step=0;step<=4;step++){const y=bottom-(bottom-top)*step/4;plot.append(svg('line',{x1:left,y1:y,x2:right,y2:y,stroke:'#e7ece5','stroke-width':1}));const label=svg('text',{x:56,y:y+4,'text-anchor':'end',class:'trend-axis'});label.textContent=mode==='index'?`${Math.round(maximum*step/4)}`:short(maximum*step/4);plot.append(label);}
 if(mode==='index'&&maximum>=100){const y=bottom-100/maximum*(bottom-top);plot.append(svg('line',{x1:left,y1:y,x2:right,y2:y,stroke:'#a7baa5','stroke-width':1.5,'stroke-dasharray':'3 4'}));}
 if(highlight&&months.includes(highlight)){const x=left+months.indexOf(highlight)*(right-left)/10;plot.append(svg('line',{x1:x,y1:top,x2:x,y2:bottom,stroke:'#b8c9b1','stroke-width':1.5,'stroke-dasharray':'4 4'}));}
 for(let i=0;i<11;i++){const axis=svg('text',{x:left+i*(right-left)/10,y:293,'text-anchor':'middle',class:'trend-axis'});axis.textContent=`${i+1}月`;plot.append(axis);}
 for(const s of valid){const faded=focus&&focus!==s.key,points=[];for(let i=0;i<11;i++){if(!available.has(months[i])){points.push(null);continue;}points.push([left+i*(right-left)/10,bottom-s.plotted[i]/maximum*(bottom-top)]);}let segment=[];const draw=()=>{if(segment.length>1)plot.append(svg('path',{d:segment.map(([x,y],i)=>`${i?'L':'M'}${x},${y}`).join(' '),fill:'none',stroke:s.color,'stroke-width':faded?1.5:2.8,'stroke-opacity':faded?.16:1,'stroke-linecap':'round','stroke-linejoin':'round'}));segment=[];};for(const point of points){if(point)segment.push(point);else draw();}draw();for(let i=0;i<11;i++){if(!points[i])continue;const [x,y]=points[i],dot=svg('circle',{cx:x,cy:y,r:faded?2:3.3,fill:s.color,opacity:faded?.18:1,tabindex:0,'aria-label':`${s.name} ${i+1}月 ${metric.toUpperCase()} ${full(s.values[i])}`});const title=svg('title');title.textContent=`${s.name} · 2026年${i+1}月 · ${metric.toUpperCase()} ${full(s.values[i])}${mode==='index'?` · 指数 ${s.plotted[i].toFixed(1)}`:''}`;dot.append(title);plot.append(dot);}}
 wrap.append(plot);return {wrap,series};
}

function chart(rows,monthSet,category,metric,highlight){
 const title=metric==='qv'?'搜索 QV':'词条 UV 加总',color=metric==='qv'?'#577f55':'#5d789e';
 const card=make('section',undefined,'trend-chart'),heading=make('div',undefined,'trend-chart-heading');
 heading.append(make('strong',title),make('span',`1–11 月合计 ${full(rows.reduce((sum,row)=>sum+Number(row?.[metric]||0),0))}`));card.append(heading);
 const plot=svg('svg',{viewBox:'0 0 520 180',role:'img','aria-label':`${category} 2026年1月至11月${title}折线图`});
 const left=50,right=505,top=12,bottom=143,maximum=Math.max(1,...rows.map(r=>Number(r?.[metric]||0)));
 for(let step=0;step<=2;step++){
  const y=bottom-(bottom-top)*step/2;
  plot.append(svg('line',{x1:left,y1:y,x2:right,y2:y,stroke:'#e8ece5','stroke-width':1}));
  const label=svg('text',{x:42,y:y+4,'text-anchor':'end',class:'trend-axis'});label.textContent=short(maximum*step/2);plot.append(label);
 }
 if(highlight&&/^2026-(0[1-9]|1[01])$/.test(highlight)){
  const x=left+(Number(highlight.slice(5))-1)*(right-left)/10;
  plot.append(svg('line',{x1:x,y1:top,x2:x,y2:bottom,stroke:'#c7d5ba','stroke-width':1.5,'stroke-dasharray':'4 4'}));
 }
 let path=[];
 for(let i=0;i<11;i++){
  const month=`2026-${String(i+1).padStart(2,'0')}`,x=left+i*(right-left)/10;
  const axis=svg('text',{x,y:164,'text-anchor':'middle',class:'trend-axis'});axis.textContent=String(i+1);plot.append(axis);
  if(!monthSet.has(month)){path=[];continue;}
  const value=Number(rows[i]?.[metric]||0),y=bottom-value/maximum*(bottom-top);
  plot.append(svg('path',{d:`${path.length?'M'+path.join(' L')+' L':'M'}${x},${y}`,fill:'none',stroke:color,'stroke-width':2.5,'stroke-linecap':'round','stroke-linejoin':'round'}));
  path.push(`${x},${y}`);
  const point=svg('circle',{cx:x,cy:y,r:4.5,fill:color,stroke:'#fff','stroke-width':1.5,tabindex:0,'aria-label':`${i+1}月 ${title} ${full(value)}`});
  const tooltip=svg('title');tooltip.textContent=`2026年${i+1}月 · ${title}：${full(value)}`;point.append(tooltip);plot.append(point);
 }
 card.append(plot);return card;
}

export function createDistributionTrendUI({root,select,names,api}){
 let data=null,category='',highlight='',pending=null,metric='qv',scale='absolute';
 function render(){
  if(!data)return;
  const available=new Set(data.rows.map(r=>r.month)),totals=new Map();
  for(const row of data.rows)if(row.category!=='pending')totals.set(row.category,(totals.get(row.category)||0)+Number(row.qv));
  const categories=[...totals.keys()].sort((a,b)=>totals.get(b)-totals.get(a));
  if(category&&!categories.includes(category))category='';
  select.replaceChildren();const all=make('option',`全部 ${categories.length} 类`);all.value='';select.append(all);for(const key of categories){const option=make('option',names[key]||key);option.value=key;select.append(option);}select.value=category;select.disabled=!categories.length;
  root.replaceChildren();if(!categories.length){root.append(make('p','暂无 2026 年月度分类数据。'));return;}
  const controls=make('div',undefined,'trend-controls');
  for(const [value,label] of [['qv','搜索 QV'],['uv','词条 UV 加总']]){const button=make('button',label,metric===value?'active':'');button.type='button';button.setAttribute('aria-pressed',String(metric===value));button.onclick=()=>{metric=value;render();};controls.append(button);}
  const divider=make('span','·','trend-divider');controls.append(divider);
  for(const [value,label] of [['absolute','原始数值'],['index','1月=100']]){const button=make('button',label,scale===value?'active':'');button.type='button';button.setAttribute('aria-pressed',String(scale===value));button.onclick=()=>{scale=value;render();};controls.append(button);}
  root.append(controls);
  const {wrap,series}=overviewChart(data,categories,names,metric,scale,category,highlight);root.append(wrap);
  const legend=make('div',undefined,'trend-legend');for(const item of series){const button=make('button',undefined,`trend-legend-item${category===item.key?' active':''}`);button.type='button';button.title=`${item.name}：点击${category===item.key?'取消聚焦':'聚焦曲线并查看明细'}`;button.onclick=()=>{category=category===item.key?'':item.key;render();};const swatch=make('span',undefined,'trend-swatch');swatch.style.background=item.color;const label=make('span',item.name,'trend-legend-label'),start=item.values[0],end=item.values[10],change=start?((end/start-1)*100):null;const delta=make('strong',change===null?'—':`${change>=0?'↑':'↓'}${Math.abs(change).toFixed(1)}%`,change===null?'':change>=0?'trend-up':'trend-down');button.append(swatch,label,delta);legend.append(button);}root.append(legend);
  if(scale==='index'&&series.some(item=>!item.base))root.append(make('p','1月为 0 的分类无法计算相对指数，图中暂不绘制该线。','trend-note'));
  if(!category)return;
  const monthly=months.map(month=>data.rows.find(r=>r.month===month&&r.category===category));
  const details=make('details',undefined,'trend-details'),summary=make('summary',`查看 ${names[category]||category} 的单独曲线与每月数值`),charts=make('div',undefined,'trend-charts');charts.append(chart(monthly,available,names[category]||category,'qv',highlight),chart(monthly,available,names[category]||category,'uv',highlight));details.append(summary,charts);
  const table=make('table'),head=make('thead'),header=make('tr');for(const name of ['月份','搜索 QV','词条 UV 加总','词条行数'])header.append(make('th',name));head.append(header);table.append(head);
  const body=make('tbody');for(let i=0;i<11;i++){const row=make('tr'),values=[`${i+1}月`,available.has(months[i])?full(monthly[i]?.qv):'未导入',available.has(months[i])?full(monthly[i]?.uv):'未导入',available.has(months[i])?full(monthly[i]?.rows):'未导入'];for(const value of values)row.append(make('td',value));body.append(row);}table.append(body);details.append(table);root.append(details);
 }
 async function load(){
  try{const cached=JSON.parse(localStorage.getItem('studio-distribution-trend-2026'));if(cached?.rows){data=cached;render();}}catch{}
  if(pending)return pending;
  pending=api('/distribution/trend?year=2026').then(result=>{data=result;try{localStorage.setItem('studio-distribution-trend-2026',JSON.stringify(result));}catch{}render();}).catch(error=>{if(!data)root.replaceChildren(make('p',`趋势加载失败：${error.message}`));}).finally(()=>{pending=null;});
  return pending;
 }
 select.addEventListener('change',()=>{category=select.value;render();});
 return {load,selectCategory:key=>{category=key;render();},highlight:month=>{highlight=month;render();}};
}
