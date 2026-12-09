import {CATEGORY_NAMES} from './taxonomy-v24.js';

export const guest = new URLSearchParams(location.search).get('view') === 'guest';
export const masked = '•••';
const $ = id => document.getElementById(id);
const names = {...CATEGORY_NAMES, pending:'未标注'};
const widths = {'主要':95,'较多':68,'适中':44,'较少':22,'无数据':0};
function node(tag,text,cls) {
  const n=document.createElement(tag);
  if (text!==undefined) n.textContent=text;
  if (cls) n.className=cls;
  return n;
}

export function showGuestDistribution(data,selectCategory) {
  const root=$('distribution');root.replaceChildren();
  if (!data.groups.length) root.append(node('p','所选月份暂无分类数据。'));
  for (const row of data.groups) {
    const line=node('div',undefined,'distribution-row');
    const name=node('button',names[row.category],'distribution-name');
    name.onclick=()=>selectCategory(row.category);
    const track=node('div',undefined,'progress'),fill=node('i');
    fill.style.width=widths[row.qvBand]+'%';track.append(fill);
    line.append(name,track,node('span',row.qvBand));root.append(line);
  }
}

export function createGuestTrend(api) {
  let selection='',highlight='',metric='qvBand',data;
  const select=$('trend-category'),root=$('distribution-trend');
  function render() {
    if (!data) return;
    const categories=[...new Set(data.series.map(r=>r.category))];
    if (!categories.includes(selection)) selection=categories.find(c=>c!=='pending')||categories[0];
    select.replaceChildren(...categories.map(key=>new Option(names[key],key)));
    select.value=selection||'';
    root.replaceChildren();
    if (!categories.length) {root.append(node('p','还没有已导入月份。'));return;}
    const controls=node('div',undefined,'trend-controls');
    for(const [key,title] of [['qvBand','搜索次数 QV'],['uvBand','搜索人数 UV 加总']]) {
      const b=node('button',title,key===metric?'active':'');
      b.setAttribute('aria-pressed',String(key===metric));b.onclick=()=>{metric=key;render();};controls.append(b);
    }
    const figure=node('figure',undefined,'guest-trend'),chart=node('div',undefined,'guest-columns');
    for(const month of data.months) {
      const row=data.series.find(r=>r.category===selection&&r.month===month),level=row?.[metric]||'无数据';
      const col=node('div',undefined,'guest-column'+(month===highlight?' current':''));
      col.title=month+' · '+names[selection]+' · '+level;
      const track=node('div',undefined,'guest-track'),fill=node('i');
      fill.style.height=widths[level]+'%';track.append(fill);
      col.append(node('small',level),track,node('span',String(Number(month.slice(-2)))+'月'));
      chart.append(col);
    }
    figure.append(node('figcaption',names[selection]+' · 各月占比档位'),chart);
    root.append(controls,figure);
  }
  select.onchange=()=>{selection=select.value;render();};
  return {load:async()=>{if(!data)data=await api('/distribution/trend');render();},
    selectCategory:key=>{selection=key;render();},highlight:month=>{highlight=month;render();}};
}

export function prepareGuest(unlock) {
  document.body.classList.add('guest-mode');
  $('logout').textContent='返回入口';
  const banner=node('section',undefined,'guest-banner');
  const message=node('div');message.append(node('strong','访客模式'),node('span','可切换月份、查看趋势和筛选词库。••• 表示已隐藏的业务数字。'));
  const open=node('button','输入口令，查看完整数据');open.onclick=unlock;
  banner.append(message,open);document.querySelector('main').prepend(banner);
  $('analysis').querySelector('.page-heading p').textContent='按月份比较分类，再点进搜索词查看标签。';
  $('months').previousElementSibling.querySelector('p').textContent='按实际导入月份展示，搜索量和词数已隐藏。';
  $('distribution-month').closest('.section-heading').querySelector('p').textContent='分类按搜索次数排序，条形长度表示占比档位。';
  const trend=$('trend-category').closest('.trend-heading');
  trend.querySelector('h3').textContent='月度分类趋势';trend.querySelector('p').textContent='切换分类和指标，可比较它在不同月份的占比档位。';
  $('items').closest('section').querySelector('.section-heading p').textContent='只列出词表中可公开展示的通用词，搜索量、人数、活跃天数和点击率已打码。';
  $('library').querySelector('.page-heading p').textContent='可搜索公开词条、筛选分类并查看标签。修改正式词库需要口令。';
  $('risks').querySelector('.page-heading p').textContent='浏览公开词条的风险状态，并按风险类型和月份筛选。';
  $('insights').querySelector('.page-heading p').textContent='下方分组基于可公开展示的词条，可进入词库继续筛选。';
  $('settings').querySelector('h1').textContent='分类规则与 Prompt';
  $('risk-words').closest('section').querySelector('p').textContent='统计和筛选范围为可公开展示的通用词。';
  $('insights').querySelector('section.card p').textContent='按原因归纳可公开展示的词条，同一词可能命中多个原因。';
  $('unknown-words').closest('section').querySelector('p').textContent='展示公开词条中仍待确认的标签。';
  $('library').querySelector('.bulk-bar > p').textContent='可勾选公开词条。批量修改共享标签需要口令。';
  $('prompt').readOnly=true;
  $('prompt').closest('section').querySelector('h2').textContent='公开版分类 Prompt';
  $('prompt').closest('section').querySelector('p').textContent='这里展示项目公开的基础规则。口令登录后可以查看和编辑工作区当前使用的版本。';
  $('review-sort').replaceChildren(new Option('公开词按名称排序','name'));
  $('library').querySelector('a[href*="export"]').textContent='登录后导出完整词库';
  $('analysis').querySelector('.run-card .muted').textContent='提交任务需要口令，成功提交后才会调用模型。';
  // Use the same form and dialogs for both roles. Privileged actions lead to the password input.
  const gates=['.page-heading label:has(#files)','#trial','#run-all','#accept-ai-preview','#accept-ai-apply',
    '#bulk-preview','#bulk-apply','#label-form button.primary','#risk-form button.primary','#save-prompt','#note-form button.primary',
    '#restore','#v24-repair','#v24-rerun','#v24-activate','#b-review-replay','#b-review-validate','#b-review-trial','#b-review-all',
    'a[href^="/api/"]'];
  document.addEventListener('click',e=>{
    if (e.target.closest(gates.join(','))) {e.preventDefault();e.stopImmediatePropagation();unlock();}
  },true);
  for(const form of ['label-form','risk-form','note-form']) $(form).addEventListener('submit',e=>{
    e.preventDefault();e.stopImmediatePropagation();unlock();
  },true);
  $('app').querySelector('footer').textContent='Query Studio · 访客浏览';
}
