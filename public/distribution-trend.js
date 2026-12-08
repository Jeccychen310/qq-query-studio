const svgNS='http://www.w3.org/2000/svg';
const full=n=>Number(n||0).toLocaleString('zh-CN');
const short=n=>new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:1}).format(n);
const make=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
const svg=(tag,attrs={})=>{const node=document.createElementNS(svgNS,tag);for(const [key,value] of Object.entries(attrs))node.setAttribute(key,String(value));return node;};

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
 let data=null,category='',highlight='',pending=null;
 function render(){
  if(!data)return;
  const available=new Set(data.rows.map(r=>r.month)),totals=new Map();
  for(const row of data.rows)totals.set(row.category,(totals.get(row.category)||0)+Number(row.qv));
  const categories=[...totals.keys()].sort((a,b)=>totals.get(b)-totals.get(a));
  if(!categories.includes(category))category=categories[0]||'';
  select.replaceChildren();for(const key of categories){const option=make('option',names[key]||key);option.value=key;select.append(option);}select.value=category;select.disabled=!category;
  root.replaceChildren();if(!category){root.append(make('p','暂无 2026 年月度数据。'));return;}
  const months=Array.from({length:11},(_,i)=>`2026-${String(i+1).padStart(2,'0')}`);
  const monthly=months.map(month=>data.rows.find(r=>r.month===month&&r.category===category));
  const charts=make('div',undefined,'trend-charts');charts.append(chart(monthly,available,names[category]||category,'qv',highlight),chart(monthly,available,names[category]||category,'uv',highlight));root.append(charts);
  const details=make('details',undefined,'trend-details'),summary=make('summary','查看每月准确数值'),table=make('table');
  const head=make('thead'),header=make('tr');for(const name of ['月份','搜索 QV','词条 UV 加总','词条行数'])header.append(make('th',name));head.append(header);table.append(head);
  const body=make('tbody');for(let i=0;i<11;i++){const row=make('tr'),values=[`${i+1}月`,available.has(months[i])?full(monthly[i]?.qv):'未导入',available.has(months[i])?full(monthly[i]?.uv):'未导入',available.has(months[i])?full(monthly[i]?.rows):'未导入'];for(const value of values)row.append(make('td',value));body.append(row);}table.append(body);details.append(summary,table);root.append(details);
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
