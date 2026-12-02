const $=id=>document.getElementById(id);
let current=null,timer=null;
const fields=['query','is_slang','entity','is_variant','category','category_l2','meaning','confidence'];
const status=s=>{$('status').textContent=s;};
async function api(path,body){const r=await fetch('/api/prompt-trials'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});const data=await r.json();if(!r.ok)throw new Error(data.error||'请求失败');return data;}
function table(target,headers,rows,reviews=[]){target.replaceChildren();const t=document.createElement('table'),tr=document.createElement('tr');for(const h of headers){const th=document.createElement('th');th.textContent=h;tr.append(th);}t.append(tr);rows.forEach((row,i)=>{const tr=document.createElement('tr');if(reviews[i])tr.className='review';for(const v of row){const td=document.createElement('td');td.textContent=String(v??'');tr.append(td);}t.append(tr);});target.append(t);}
function download(name,text,type){const a=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function list(){const data=await api('');$('runs').replaceChildren();for(const r of data.runs){const b=document.createElement('button');b.textContent=`${r.name} · ${r.status} · ${r.model} · ${Number(r.input_tokens)+Number(r.output_tokens)} tokens`;b.onclick=()=>show(r.id).catch(e=>status(e.message));$('runs').append(b);}}
async function show(id){clearTimeout(timer);current=await api('/'+encodeURIComponent(id));location.hash=id;$('run').disabled=current.status==='running';$('result').hidden=false;$('raw').textContent=current.raw_output||'';
  if(current.status==='running'){status('DeepSeek 正在处理本批样本，请稍候。');timer=setTimeout(()=>show(id).catch(e=>status(e.message)),3000);return;}
  if(current.status!=='completed'){status(current.error||'本次试跑需要处理');$('stats').textContent='未完成；不会自动重发模型请求。';return;}
  const s=current.summary;$('stats').textContent=`${s.count} 个词　${s.review} 个待复核　黑话 ${s.slang}　疑似黑话 ${s.suspected}　输入 / 输出 ${current.input_tokens} / ${current.output_tokens} tokens`;
  table($('groups'),['分类','词数','样本词数占比','样本 QV','样本 QV 占比'],s.groups.map(g=>[g.category,g.count,(g.word_share*100).toFixed(2)+'%',g.qv,(g.qv_share*100).toFixed(2)+'%']));
  table($('detail'),['抽样层',...fields,'校验 / 复核'],current.results.map(r=>[r.stratum,...fields.map(k=>r[k]),r.validation_issues.join('；')]),current.results.map(r=>r.needs_review));status('试跑已完成，结果和原始输出已保存。');await list();
}
for(const [input,target] of [['prompt-file','prompt'],['sample-file','sample']])$(input).onchange=async()=>{const f=$(input).files[0];if(f)$(target).value=await f.text();};
$('run').onclick=async()=>{try{$('run').disabled=true;status('正在提交试跑…');const r=await api('',{name:$('name').value,prompt:$('prompt').value,tsv:$('sample').value});status(r.reused?'命中已有试跑，未再次调用模型。':'已提交 DeepSeek。');await show(r.id);}catch(e){status(e.message);$('run').disabled=false;}};
$('refresh').onclick=()=>list().catch(e=>status(e.message));
$('download').onclick=()=>{if(current?.status!=='completed')return;const cell=x=>{let s=String(x??'').replace(/[\t\r\n]/g,' ');return /^[=+\-@]/.test(s)?"'"+s:s;};download('deepseek-stratified-results.tsv','\ufeff'+[fields.join('\t'),...current.results.map(r=>fields.map(k=>cell(r[k])).join('\t'))].join('\n'),'text/tab-separated-values;charset=utf-8');};
$('audit').onclick=()=>{if(current)download('deepseek-stratified-audit.json',JSON.stringify(current,null,2),'application/json');};
list().then(()=>{if(location.hash)return show(location.hash.slice(1));}).catch(e=>status(e.message+'；请先返回分析台登录。'));
