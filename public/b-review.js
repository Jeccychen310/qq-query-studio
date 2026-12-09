import {guest,masked} from './guest-view.js';
import {CATEGORY_NAMES} from './taxonomy-v24.js';
const n=v=>guest&&v==null?masked:Number(v||0).toLocaleString('zh-CN');
const strata=['风险评估异常','已有风险线索','含义或分类待确认','普通词高频段','普通词长尾段'];
export function createBReviewUI({$,el,api,action,toast,table,stat,refresh,riskText,editRisk,showHistory}){
 let root,data=null,offset=0,view='changed',loading=false,request=0;
 const makeButton=(text,id,fn)=>{const b=el('button',text);b.id=id;b.type='button';b.onclick=()=>action(fn);return b;};
 async function init(){
  if(root)return;
  root=el('section',undefined,'card');root.id='b-review-panel';
  root.append(el('h2','B 类专项复审'),el('p','B 收紧为“日常概念 / 表达（需求未明）”。主要含义不可靠归 E，明确需求归对应业务类，风险独立判断。'));
  const metrics=el('div',undefined,'stats');metrics.id='b-review-metrics';root.append(metrics);
  const controls=el('div',undefined,'filters');
  controls.append(makeButton('修复已保存的试审结果','b-review-replay',async()=>{const d=await api('/v24/b-review/replay',{});toast('已本地回放 '+n(d.replayed)+' 词，0 次模型调用');await load();await refresh();}),makeButton('预览 B 类范围','b-review-refresh',load),makeButton('分层试审 100 词','b-review-trial',()=>start('trial')),makeButton('完成剩余 B 类复审','b-review-all',()=>start('all')));
  controls.append(makeButton('校验已保存结果（不调用模型）','b-review-validate',async()=>{let d,total=0;do{d=await api('/v24/b-review/validate',{});total+=d.changed;toast('本地校验已调整 '+n(total)+' 词，剩余 '+n(d.remaining));}while(d.remaining);await load();await refresh();}));
  const jobControls=el('div');jobControls.id='b-review-jobs';root.append(jobControls);
  const report=el('a','下载复审统计','button');report.id='b-review-report';report.href='/api/v2/v24/b-review/report';controls.append(report);root.append(controls);
  root.append(el('p','预览不调用模型；开始复审才计费。原标签留快照，人工确认优先，试审过的词在剩余复审中自动跳过。','muted'));
  const note=el('p',undefined,'notice');note.id='b-review-note';root.append(note);
  const groups=el('div',undefined,'insight-grid');groups.id='b-review-groups';root.append(groups);
  const filter=el('select');filter.id='b-review-view';filter.setAttribute('aria-label','B类复审结果筛选');
  for(const [value,name] of [['changed','已迁移到其他主类'],['all','全部已复审结果'],['B','复审后保留 B'],['review','仍需人工复核'],['unassessed','风险评估异常']]){const opt=el('option',name);opt.value=value;filter.append(opt);}
  filter.onchange=()=>action(async()=>{view=filter.value;offset=0;await loadWords();});root.append(filter);
  const words=el('div',undefined,'table-wrap');words.id='b-review-words';root.append(words);
  const pages=el('div',undefined,'pagination'),total=el('span');total.id='b-review-total';pages.append(total,makeButton('上一页','b-review-prev',async()=>{offset=Math.max(0,offset-50);await loadWords();}),makeButton('下一页','b-review-next',async()=>{offset+=50;await loadWords();}));root.append(pages);
  $('jobs').closest('section').before(root);
  const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){observer.disconnect();action(load);}}, {rootMargin:'240px'});
  observer.observe(root);
 }
 async function start(mode){
  $('b-review-trial').disabled=true;$('b-review-all').disabled=true;
  try{const d=await api('/v24/b-review',{mode});toast(d.reused?'已找到原复审任务，沿用保存进度':'已启动 B 类复审 '+n(d.total)+' 词');await load();await refresh();}finally{await load();}
 }
 async function load(){
  if(loading||!root)return;loading=true;
  try{data=await api('/v24/b-review');const r=data.review,busy=r?.jobs.some(j=>['queued','running','paused'].includes(j.status));
   stat($('b-review-metrics'),r?[['复审前 B 类',n(r.total),'本次固定范围'],['已完成复审',n(r.reviewed),'试审与后续任务去重'],['尚待复审',n(r.remaining),'从当前进度继续'],['仍需人工确认',n(r.needs_review),'业务、黑话或风险']]:[['当前 B 类',n(data.current.total),'跨月去重'],['风险评估异常',n(data.current.unassessed),'优先纳入复审'],['待人工确认',n(data.current.review),'包含含义与风险'],['人工业务标签',n(data.current.manual),'原判断优先保留']]);
   $('b-review-validate').disabled=!r||!r.reviewed||r.jobs.some(j=>['queued','running'].includes(j.status));
   $('b-review-jobs').replaceChildren();for(const j of r?.jobs||[]){const box=el('div',undefined,'notice');box.append(el('strong',({queued:'排队中',running:'处理中',paused:'已暂停',error:'已中断',completed:'已完成',cancelled:'已停止'}[j.status]||j.status)+' · '+n(j.processed)+' / '+n(j.total_words)+' 词'));if(j.error)box.append(el('p','中断原因：'+j.error));const change=type=>async()=>{await api('/jobs/'+j.id+'/action',{action:type});await load();};if(['queued','running'].includes(j.status))box.append(makeButton('暂停此复审任务','',change('pause')));if(['paused','error','cancelled'].includes(j.status)&&j.processed<j.total_words)box.append(makeButton('从已保存进度继续','',change('resume')));$('b-review-jobs').append(box);}
   $('b-review-replay').disabled=!r||busy||!r.reviewed||!!r.replay_revision;$('b-review-trial').disabled=!!r||!data.current.total;$('b-review-all').disabled=!r||busy||!r.remaining;
   $('b-review-note').textContent=r?`分层范围：${r.strata.map(s=>strata[s.stratum]+' '+n(s.count)+' 词').join('；')}。${r.jobs[0]?.status==='error'?'任务已中断，请在处理记录中从当前进度继续。':''}`:'先分层试审 100 词，核对后继续剩余范围。';
   $('b-review-groups').replaceChildren();for(const g of r?.groups||[]){const box=el('div',undefined,'insight-card');box.append(el('strong','B → '+g.category+' '+CATEGORY_NAMES[g.category]),el('p',n(g.count)+' 词 · '+n(g.qv)+' QV'));$('b-review-groups').append(box);}
   if(r)$('b-review-note').textContent+=` 复审前风险评估异常 ${n(r.risks.before_unassessed)} 词；已复审结果中风险评估异常 ${n(r.risk_unassessed)} 词。`;
   await loadWords();if(guest){$('b-review-note').textContent='登录后可查看工作区的完整复审结果。';$('b-review-total').textContent='复审历史已隐藏';}
  }finally{loading=false;}
 }
 async function loadWords(){
  const seq=++request;if(!data?.review){table($('b-review-words'),['搜索词','复审结果'],[]);$('b-review-total').textContent='尚未开始复审';$('b-review-prev').disabled=true;$('b-review-next').disabled=true;return;}
  const d=await api('/v24/b-review/words?'+new URLSearchParams({view,offset}));if(seq!==request)return;
  table($('b-review-words'),['搜索词','原主类 → 复审结果','含义与待确认原因','独立风险','历史 / 人工处理'],d.rows.map(r=>{const a=r.after_label,controls=el('div');controls.append(makeButton('标签历史','',()=>showHistory(a)),makeButton('复核风险','',async()=>editRisk(await api('/label/'+r.query_key))));return [a.query,'B → '+a.category+' '+(a.category_l2||''),el('span',[a.meaning,a.review_reason].filter(Boolean).join('；'),'review-reason'),el('span',riskText(a),'rule-text'),controls];}));
  $('b-review-total').textContent=`${n(d.total)} 词 · ${d.total?offset+1:0}–${Math.min(offset+50,d.total)}（复审保存时的结果）`;$('b-review-prev').disabled=!offset;$('b-review-next').disabled=offset+50>=d.total;
 }
 const timer=setInterval(()=>{if(data?.review?.jobs.some(j=>['queued','running'].includes(j.status)))action(load);},30000);
 return {init,load};
}
