import {randomUUID} from 'node:crypto';

export const REASONS={unknown_subtype:'未定义的黑话子类',missing:'模型漏词或重复返回',format:'字段或输出格式异常',evidence:'黑话行为证据不足',contradiction:'分类与黑话标记矛盾',metrics:'源数据指标异常',low_confidence:'模型低置信度',suspected:'疑似黑话，含义待确认',other:'其他人工复核'};
export const FEATURES={short:'1至2字短词',latin:'纯英文串',mixed:'中英文混合',digits:'含数字的名称',symbols:'纯符号或表情',encoded:'链接、编码或入口格式',long:'12字以上长名称',replacement:'含替换字符',decorated:'叠字或装饰型名称'};
const CATEGORIES=['A1','A2','A3','A4','A5','A6','A7','A8','B','C','D','E'];
export function reasonsOf(r){
  const text=[r.review_reason,...(r.original_issues||r.evidence?.validation_issues||[])].filter(Boolean).join('；'),out=[];
  if(/未定义.*子类/.test(text))out.push('unknown_subtype');
  if(/漏返回|漏词|重复返回/.test(text))out.push('missing');
  if(/字段|列|格式|范围|改写了query/.test(text))out.push('format');
  if(/行为证据|证据不齐/.test(text))out.push('evidence');
  if(/不一致|矛盾/.test(text))out.push('contradiction');
  if(/UV大于|UV.*QV|指标异常/.test(text))out.push('metrics');
  if(r.confidence==='low'||r.original_confidence==='low')out.push('low_confidence');
  if(r.is_slang==='?')out.push('suspected');
  if(r.needs_review&&!out.length)out.push('other');return [...new Set(out)];
}
export function featuresOf(query){
  const q=String(query),chars=Array.from(q),out=[];
  if(chars.length<=2)out.push('short');if(/^[a-z]+$/i.test(q))out.push('latin');
  if(/\p{Script=Han}/u.test(q)&&/[a-z]/i.test(q))out.push('mixed');if(/\d/.test(q)&&/\p{L}/u.test(q))out.push('digits');
  if(!/[\p{L}\p{N}]/u.test(q))out.push('symbols');if(/^[@#]|https?:|www\.|%[0-9a-f]{2}/i.test(q))out.push('encoded');
  if(chars.length>=12)out.push('long');if(q.includes('\uFFFD'))out.push('replacement');if(/(.)\1|[♡♥ღ乄꧁꧂]/u.test(q))out.push('decorated');return out;
}
export const reviewSchema=`
ALTER TABLE studio_label_history ADD COLUMN IF NOT EXISTS batch_id TEXT;
CREATE INDEX IF NOT EXISTS studio_label_history_batch ON studio_label_history(batch_id);
ALTER TABLE studio_state ADD COLUMN IF NOT EXISTS extra_subtypes JSONB NOT NULL DEFAULT '[]';
ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS extra_subtypes JSONB NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS studio_review_batches(id TEXT PRIMARY KEY,selection JSONB NOT NULL,snapshot JSONB NOT NULL,operation TEXT NOT NULL,patch JSONB NOT NULL,status TEXT NOT NULL DEFAULT 'preview',affected INTEGER NOT NULL,created_at TIMESTAMPTZ DEFAULT now(),applied_at TIMESTAMPTZ,undone_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS studio_rule_notes(id TEXT PRIMARY KEY,title TEXT NOT NULL,rule_text TEXT NOT NULL,category TEXT NOT NULL DEFAULT '',subtype TEXT NOT NULL DEFAULT '',examples JSONB NOT NULL DEFAULT '[]',status TEXT NOT NULL DEFAULT 'draft',created_at TIMESTAMPTZ DEFAULT now(),updated_at TIMESTAMPTZ DEFAULT now(),applied_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS studio_prompt_history(id BIGSERIAL PRIMARY KEY,note_id TEXT,before_prompt TEXT NOT NULL,after_prompt TEXT NOT NULL,created_at TIMESTAMPTZ DEFAULT now());
`;
export async function ensureReview(db){for(const s of reviewSchema.split(';').map(s=>s.trim()).filter(Boolean))await db.query(s);}
export function reviewFilters(value={}){
  const f={q:String(value.q||'').slice(0,200),category:String(value.category||''),subtype:String(value.subtype||'').slice(0,80),month:String(value.month||''),review:value.review===true||value.review==='1',reason:String(value.reason||''),feature:String(value.feature||'')};
  if(f.category&&!CATEGORIES.includes(f.category))throw new Error('分类筛选无效');if(f.month&&!/^20\d\d-(0[1-9]|1[0-2])$/.test(f.month))throw new Error('月份筛选无效');if(f.reason&&!REASONS[f.reason])throw new Error('复核原因筛选无效');if(f.feature&&!FEATURES[f.feature])throw new Error('词形特征筛选无效');return f;
}
export async function reviewRows(db,filters={}){
  const f=reviewFilters(filters);
  const rows=(await db.query(`WITH volumes AS (SELECT i.query_key,sum(i.search_qv)::bigint qv FROM studio_items i JOIN studio_files f ON f.id=i.file_id WHERE f.state='ready' AND ($1='' OR f.month=$1) GROUP BY i.query_key)
    SELECT l.query_key,l.query,l.category,l.category_l2,l.entity,l.is_slang,l.is_variant,l.meaning,l.confidence,l.needs_review,l.review_reason,l.source,l.updated_at,l.updated_at::text label_version,l.raw_label->>'category' original_category,l.raw_label->>'confidence' original_confidence,l.evidence->'validation_issues' original_issues,COALESCE(v.qv,0) qv
    FROM studio_labels l LEFT JOIN volumes v ON v.query_key=l.query_key WHERE ($1='' OR v.query_key IS NOT NULL) AND l.query ILIKE $2 AND ($3='' OR l.category=$3) AND (NOT $4 OR l.needs_review)`,[f.month,'%'+f.q+'%',f.category,f.review])).rows;
  return rows.filter(r=>(!f.subtype||r.category_l2===f.subtype)&&(!f.reason||reasonsOf(r).includes(f.reason))&&(!f.feature||featuresOf(r.query).includes(f.feature)));
}
function summarize(rows,test){const found=rows.filter(test).sort((a,b)=>Number(b.qv)-Number(a.qv));return {count:found.length,qv:found.reduce((n,r)=>n+Number(r.qv),0),examples:found.slice(0,8).map(r=>({query:r.query,category:r.category,qv:Number(r.qv),reason:r.review_reason||reasonsOf(r).map(k=>REASONS[k]).join('；')}))};}
export function reviewInsights(rows){
  const review=rows.filter(r=>r.needs_review),unknown=rows.filter(r=>r.category==='E');
  const reasons=Object.entries(REASONS).map(([id,name])=>({id,name,...summarize(review,r=>reasonsOf(r).includes(id))})).filter(r=>r.count);
  const features=Object.entries(FEATURES).map(([id,name])=>({id,name,...summarize(unknown,r=>featuresOf(r.query).includes(id))})).filter(r=>r.count);
  const categories=CATEGORIES.map(category=>({category,...summarize(review,r=>r.category===category)})).filter(r=>r.count);
  const unknownKinds=[{id:'output',name:'输出异常暂存为E',...summarize(unknown,r=>reasonsOf(r).some(k=>['unknown_subtype','missing','format'].includes(k)))},{id:'review',name:'E且仍待人工处理',...summarize(unknown,r=>r.needs_review)},{id:'unflagged',name:'E且未标待处理',...summarize(unknown,r=>!r.needs_review)}];
  return {total:rows.length,review:review.length,unknown:unknown.length,unknown_review:unknown.filter(r=>r.needs_review).length,reasons,features,categories,unknownKinds,unknown_examples:summarize(unknown,()=>true).examples};
}
function patchOf(body){
  if(body.operation==='confirm')return {};
  if(body.operation!=='retag')throw new Error('请选择批量确认或批量修改分类');
  const p=body.patch||{};if(!CATEGORIES.includes(p.category))throw new Error('请选择目标分类');
  const patch={category:p.category};
  if(p.category==='A8'){if(typeof p.category_l2!=='string'||!p.category_l2.trim()||p.category_l2.length>80)throw new Error('A8需要填写二级分类');patch.category_l2=p.category_l2.trim();patch.is_slang='Y';}
  else{patch.category_l2='';patch.is_slang='N';patch.entity='N';patch.is_variant='N';}
  if(p.meaning!==undefined&&p.meaning!==''){if(typeof p.meaning!=='string'||p.meaning.length>500||/[\r\n\t]/.test(p.meaning))throw new Error('含义不能超过500字或包含换行');patch.meaning=p.meaning;}
  return patch;
}
const restoreFields=['query','is_slang','entity','is_variant','category','category_l2','meaning','confidence','needs_review','review_reason','source','model','prompt_hash','evidence','raw_label'];
export function registerReviewRoutes(app,db){
  const active=async()=>{if(!(await db.query('SELECT active FROM studio_state WHERE id=1')).rows[0]?.active)throw new Error('请先启用工作区');};
  app.get('/api/v2/review/meta',(req,res)=>res.json({reasons:REASONS,features:FEATURES}));
  app.get('/api/v2/review/words',async(req,res)=>{const rows=await reviewRows(db,req.query),offset=Math.max(0,Math.min(1000000,Number(req.query.offset)||0));rows.sort(req.query.sort==='qv'?(a,b)=>Number(b.qv)-Number(a.qv):(a,b)=>new Date(b.updated_at)-new Date(a.updated_at)||a.query_key.localeCompare(b.query_key));const keys=rows.slice(offset,offset+50).map(r=>r.query_key);const full=(await db.query('SELECT * FROM studio_labels WHERE query_key=ANY($1::text[])',[keys])).rows;const map=new Map(full.map(r=>[r.query_key,r]));res.json({total:rows.length,rows:keys.map(k=>map.get(k))});});
  app.get('/api/v2/review/insights',async(req,res)=>{const rows=await reviewRows(db,{month:req.query.month||''});const changes=(await db.query(`SELECT before_label->>'category' from_category,after_label->>'category' to_category,count(*)::integer count FROM studio_label_history h WHERE before_label->>'category' IS DISTINCT FROM after_label->>'category' AND before_label->>'category' IS NOT NULL AND COALESCE(after_label->>'source','manual')='manual' AND ($1='' OR EXISTS(SELECT 1 FROM studio_items i JOIN studio_files f ON f.id=i.file_id WHERE i.query_key=h.query_key AND f.month=$1 AND f.state='ready')) GROUP BY 1,2 ORDER BY count(*) DESC LIMIT 12`,[String(req.query.month||'')])).rows;res.json({...reviewInsights(rows),changes});});
  app.post('/api/v2/review/preview',async(req,res)=>{
    await active();const patch=patchOf(req.body),selection=req.body.selection||{};let rows;
    if(selection.mode==='keys'){if(!Array.isArray(selection.keys)||!selection.keys.length||selection.keys.length>20000||selection.keys.some(k=>typeof k!=='string'||!/^[a-f0-9]{64}$/.test(k)))throw new Error('请选择有效词条');const keys=[...new Set(selection.keys)];rows=(await db.query('SELECT query_key,query,category,category_l2,meaning,source,updated_at,updated_at::text label_version FROM studio_labels WHERE query_key=ANY($1::text[])',[keys])).rows;if(rows.length!==keys.length)throw new Error('部分词条不存在，请重新选择');}
    else if(selection.mode==='filter')rows=await reviewRows(db,selection.filters);
    else throw new Error('请选择勾选词条或当前筛选的全部词');
    if(!rows.length||rows.length>100000)throw new Error('本次没有匹配词，或超过10万词');
    const id=randomUUID(),snapshot=rows.map(r=>({query_key:r.query_key,updated_at:r.label_version}));const groups={};for(const r of rows)groups[r.category]=(groups[r.category]||0)+1;
    await db.query('INSERT INTO studio_review_batches(id,selection,snapshot,operation,patch,affected) VALUES($1,$2::jsonb,$3::jsonb,$4,$5::jsonb,$6)',[id,JSON.stringify(selection),JSON.stringify(snapshot),req.body.operation,JSON.stringify(patch),rows.length]);
    res.json({id,count:rows.length,manual_count:rows.filter(r=>r.source==='manual').length,categories:groups,operation:req.body.operation,patch,examples:rows.slice(0,15).map(r=>({query:r.query,category:r.category,category_l2:r.category_l2})),note:'只修改本次预览快照中的词；预览后新增的词不包含在内。'});
  });
  app.post('/api/v2/review/apply',async(req,res)=>{await active();const result=await db.transaction(async tx=>{
    const b=(await tx.query('SELECT * FROM studio_review_batches WHERE id=$1 FOR UPDATE',[String(req.body.id||'')])).rows[0];if(!b)throw new Error('预览不存在');if(b.status==='applied')return {affected:b.affected,reused:true};if(b.status!=='preview'||Date.now()-new Date(b.created_at)>1800000)throw new Error('预览已过期，请重新预览');
    const matched=(await tx.query(`SELECT l.query_key FROM studio_labels l JOIN jsonb_to_recordset($1::jsonb) x(query_key TEXT,updated_at TIMESTAMPTZ) ON l.query_key=x.query_key AND l.updated_at=x.updated_at FOR UPDATE OF l`,[JSON.stringify(b.snapshot)])).rows;if(matched.length!==b.snapshot.length)throw Object.assign(new Error('部分标签在预览后已被修改，未执行任何更改；请重新预览'),{status:409});
    const keys=b.snapshot.map(r=>r.query_key);
    await tx.query(`INSERT INTO studio_label_history(query_key,before_label,after_label,batch_id) SELECT query_key,to_jsonb(l),'{}'::jsonb,$2 FROM studio_labels l WHERE query_key=ANY($1::text[])`,[keys,b.id]);
    const columns=['category','category_l2','is_slang','entity','is_variant','meaning'];const assignments=columns.map(k=>`${k}=CASE WHEN $2::jsonb ? '${k}' THEN $2::jsonb->>'${k}' ELSE ${k} END`).join(',');
    await tx.query(`UPDATE studio_labels SET ${assignments},needs_review=false,review_reason='',source='manual',model='',updated_at=now() WHERE query_key=ANY($1::text[])`,[keys,JSON.stringify(b.patch)]);
    await tx.query('UPDATE studio_label_history h SET after_label=to_jsonb(l) FROM studio_labels l WHERE h.batch_id=$1 AND h.query_key=l.query_key',[b.id]);await tx.query("UPDATE studio_review_batches SET status='applied',applied_at=now() WHERE id=$1",[b.id]);return {affected:b.affected,reused:false};
  });res.json(result);});
  app.get('/api/v2/review/batches',async(req,res)=>res.json({batches:(await db.query("SELECT id,operation,patch,status,affected,created_at,applied_at FROM studio_review_batches WHERE status<>'preview' ORDER BY created_at DESC LIMIT 20")).rows}));
  app.post('/api/v2/review/undo',async(req,res)=>{await active();const result=await db.transaction(async tx=>{
    const b=(await tx.query('SELECT * FROM studio_review_batches WHERE id=$1 FOR UPDATE',[String(req.body.id||'')])).rows[0];if(!b)throw new Error('批次不存在');if(b.status==='undone')return {affected:b.affected,reused:true};if(b.status!=='applied')throw new Error('该批次尚未执行');
    const matched=(await tx.query(`SELECT l.query_key FROM studio_labels l JOIN studio_label_history h ON h.query_key=l.query_key WHERE h.batch_id=$1 AND l.updated_at=(h.after_label->>'updated_at')::timestamptz FOR UPDATE OF l`,[b.id])).rows;if(matched.length!==b.affected)throw Object.assign(new Error('部分词之后已再次修改，未撤销任何词，避免覆盖后续更改'),{status:409});
    await tx.query(`INSERT INTO studio_label_history(query_key,before_label,after_label,batch_id) SELECT l.query_key,to_jsonb(l),'{}'::jsonb,$2 FROM studio_labels l JOIN studio_label_history h ON h.query_key=l.query_key AND h.batch_id=$1`,[b.id,b.id+':undo']);
    const set=restoreFields.map(k=>`${k}=${['evidence','raw_label'].includes(k)?`h.before_label->'${k}'`:k==='needs_review'?`(h.before_label->>'${k}')::boolean`:`h.before_label->>'${k}'`}`).join(',');
    await tx.query(`UPDATE studio_labels l SET ${set},updated_at=now() FROM studio_label_history h WHERE h.batch_id=$1 AND h.query_key=l.query_key`,[b.id]);await tx.query('UPDATE studio_label_history h SET after_label=to_jsonb(l) FROM studio_labels l WHERE h.batch_id=$1 AND h.query_key=l.query_key',[b.id+':undo']);await tx.query("UPDATE studio_review_batches SET status='undone',undone_at=now() WHERE id=$1",[b.id]);return {affected:b.affected,reused:false};
  });res.json(result);});
  app.get('/api/v2/review/notes',async(req,res)=>res.json({notes:(await db.query('SELECT * FROM studio_rule_notes ORDER BY created_at DESC LIMIT 100')).rows}));
  app.post('/api/v2/review/notes',async(req,res)=>{await active();const n=req.body,title=String(n.title||'').trim(),rule=String(n.rule_text||'').trim(),category=String(n.category||''),subtype=String(n.subtype||'').trim();if(title.length<2||title.length>100||rule.length<20||rule.length>10000||category&&!CATEGORIES.includes(category)||subtype.length>80||/[\r\n\t]/.test(subtype)||subtype&&category!=='A8')throw new Error('请填写标题、至少20字规则；新增黑话二级类别需选择A8');const examples=Array.isArray(n.examples)?n.examples.slice(0,20).map(x=>String(x).slice(0,200)):[];
    const id=n.id?String(n.id):randomUUID();if(n.id){const changed=await db.query("UPDATE studio_rule_notes SET title=$2,rule_text=$3,category=$4,subtype=$5,examples=$6::jsonb,updated_at=now() WHERE id=$1 AND status='draft' RETURNING id",[id,title,rule,category,subtype,JSON.stringify(examples)]);if(!changed.rows.length)throw new Error('草稿不存在或已应用');}else await db.query('INSERT INTO studio_rule_notes(id,title,rule_text,category,subtype,examples) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[id,title,rule,category,subtype,JSON.stringify(examples)]);res.json({id});
  });
  app.post('/api/v2/review/notes/:id/apply',async(req,res)=>{await active();const result=await db.transaction(async tx=>{const n=(await tx.query('SELECT * FROM studio_rule_notes WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];if(!n)throw new Error('规则草稿不存在');if(n.status==='applied')return {reused:true};const s=(await tx.query('SELECT prompt,extra_subtypes FROM studio_state WHERE id=1 FOR UPDATE')).rows[0];const addition=`\n\n# 人工完善规则：${n.title}\n${n.rule_text}${n.subtype?'\n新增允许的A8二级类别：'+n.subtype:''}${n.examples.length?'\n参考样例（不是额外待打标输入）：'+n.examples.join('、'):''}`;const next=s.prompt+addition;if(next.length>30000)throw new Error('Prompt将超过3万字符，请先整理已有规则');const subtypes=[...new Set([...(s.extra_subtypes||[]),...(n.subtype?[n.subtype]:[])])];await tx.query('INSERT INTO studio_prompt_history(note_id,before_prompt,after_prompt) VALUES($1,$2,$3)',[n.id,s.prompt,next]);await tx.query('UPDATE studio_state SET prompt=$1,extra_subtypes=$2::jsonb,updated_at=now() WHERE id=1',[next,JSON.stringify(subtypes)]);await tx.query("UPDATE studio_rule_notes SET status='applied',applied_at=now(),updated_at=now() WHERE id=$1",[n.id]);return {reused:false};});res.json(result);});
}
