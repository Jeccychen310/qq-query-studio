import {randomUUID} from 'node:crypto';
import {modelConfig} from './model.mjs';
import {VERSION} from '../public/taxonomy-v24.js';

export const B_REVIEW_REVISION='b-review-2026-12-04-v1';
export const B_VALIDATION_REVISION='b-boundary-validation-2026-12-04-v2';
export const B_BOUNDARY_RULES=`【${B_VALIDATION_REVISION}】普通人群、称谓、亲属关系、服饰和身体部位本身不等于兴趣需求，不应仅凭这类词归A4其他兴趣。存在两个不同主类的候选解释时归E待确认；Q不能直接等于QQ功能，黄、黄色、成人不能直接补造成色情资源需求。学院是教育机构泛类A7。不得根据性别、亲属、性取向、服饰或体型推断色情，不能把QQ场景当作点击目标证据。用户完整词约、sm、黑丝的风险锚点保持独立生效。稳定普通词且没有业务方向可B，未知不能说无意义。`;
export const B_REVIEW_RULES=`【B类专项复审规则 ${B_REVIEW_REVISION}】
这些query之前被归B，但旧分类不是事实，不要照抄旧判断。继续遵守上文11个互斥主类和13列输出协议。
B收紧为“日常概念/表达（需求未明）”：主要词义能够可靠解释，且确实没有A1—A7、名称C、账号D的明确指向。汉字可读、词典可释、是普通名词/动词，都不是充分的B类依据。
先按QQ搜索语境、已确认业务锚点和完整表达判断实际目标。功能、工具、社交、内容、资源等泛需求也有分类，不必指定具体对象。不能把主要含义待确认、普通缩写但不知所指、未知代号、猜测的昵称等归B；应归E，写候选解释并low。不得把正常英文、短词、低UV直接认定为无效。
不能把人群、亲属关系、服饰、身体部位直接当作“其他兴趣”，也不能从颜色、年龄词或单字补造色情资源需求；黄、黄色、成人有多义，Q不等于QQ功能。QQ背景不是点击目标证据。学院属于机构泛类A7。主解释含两个不同主类的候选时先E待确认；未知不是无意义。
日常事物、称谓、情绪或祝福表达，如果词义可靠但没有明确业务方向，可以保留B，写明具体主题及需求未明确的原因；例如福气、普通日常动物主题。不要凭日常词义抹掉已有依据支持的圈层含义。
明确聊天、交友或邀约关系需求归A4交友兴趣；例如聊骚、约炮作为邀约/交流表达仍按交友需求分类，并独立检查R1。只有明确性交易服务目标才归A7服务，不臆测有交易。
未指定其他明确兴趣主题的色情视频/成人资源获取归A6并检查R1；明确游戏、动漫、小说等主题仍分别归A2/A3/A4，同时保留风险，不能把所有风险词一律归A6。
字面主题、圈层指代和实际需求都不可靠的归E待确认，不能强行猜成普通词。只有明确编码损坏或误输入等依据才能写无效输入；技术输出异常不是用户输入无意义。
R1/R2与主类独立：B不等于无风险，E也可能有风险。小圈、绿帽、原味等多义或圈层候选需结合实际语义，证据不足suspected并说明依据；不知道意思时不能编造色情/政治含义。夫妻、妈妈、少妇、同志、男男、丝袜等不能仅凭亲属、人群、性别、性取向或服饰名称判色情。
保留约、sm、黑丝的完整词业务风险锚点。黑话Y仍要求语义依据及已有行为门槛；语义说明称其暗语却is_slang=N时要重新检查表达属性，证据不足用?，不抹去可靠主类。
B不可同时写specificity=含义待确认，meaning不可只写“普通缩写/普通词/待确认”。每个B必须说明稳定可理解的主题。不能为了减少B数量而猜测业务、昵称或风险。
风险字段严格使用原协议允许的完整子类名称。不要改写或合并子类；例如性邀约/性交易线索、性相关圈层暗语/代称。risk列为none时对应原因空白，不要省略其他列。每词恰好13列，原样返回query。`;

const schema=`
ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS review_id TEXT NOT NULL DEFAULT '';
ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS review_category TEXT NOT NULL DEFAULT '';
ALTER TABLE studio_v24_queue ADD COLUMN IF NOT EXISTS priority INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS studio_v24_queue_priority ON studio_v24_queue(job_id,state,priority DESC,qv DESC,query_key);
CREATE TABLE IF NOT EXISTS studio_b_review_runs(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,revision TEXT NOT NULL,before_prompt TEXT NOT NULL,prompt TEXT NOT NULL,created_at TIMESTAMPTZ DEFAULT now(),UNIQUE(run_id,revision));
ALTER TABLE studio_b_review_runs ADD COLUMN IF NOT EXISTS replay_revision TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS studio_b_review_words(review_id TEXT NOT NULL REFERENCES studio_b_review_runs(id),query_key TEXT NOT NULL,input JSONB NOT NULL,before_label JSONB NOT NULL,qv BIGINT NOT NULL,stratum INTEGER NOT NULL,after_label JSONB,applied_at TIMESTAMPTZ,last_job_id TEXT,PRIMARY KEY(review_id,query_key));
ALTER TABLE studio_b_review_words ADD COLUMN IF NOT EXISTS validation_revision TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS studio_b_review_remaining ON studio_b_review_words(review_id,applied_at,stratum,qv DESC);
`;
export async function ensureBReview(db){for(const sql of schema.split(';').map(s=>s.trim()).filter(Boolean))await db.query(sql);}

export function checkBReviewLabels(labels,job){
 if(!job.review_id&&!job.prompt?.includes(B_REVIEW_REVISION))return labels;
 for(const r of labels){
  r.b_review_technical_error=(r.validation_issues||[]).some(s=>/字段数|主分类或字段不在|兴趣子方向不在|模型漏返回|模型重复返回/.test(s));
  if(r.category==='B'&&(r.confidence==='low'||r.specificity==='含义待确认'||/待确认|含义不明|未知缩写|普通缩写|单字母.*表达|^(普通(概念|词|表达)|日常(概念|词|表达))$/.test(r.meaning))){
   r.category='E';r.category_l2='';r.confidence='low';r.specificity='含义待确认';r.classification_review=true;
   r.class_review_reason=[r.class_review_reason,'B复审：主要含义不可靠，转E待确认'].filter(Boolean).join('；');
  }
  if(r.is_slang==='N'&&/暗语|黑话|圈层代称/.test(r.meaning)){r.is_slang='?';r.classification_review=true;r.class_review_reason=[r.class_review_reason,'表达属性与含义不一致，黑话属性待确认'].filter(Boolean).join('；');}
  if(r.category==='A7'&&r.specificity==='主题明确意图不明'&&/亦涉|或指|可能|含义待确认/.test(r.meaning)){r.category='E';r.category_l2='';r.confidence='low';r.specificity='含义待确认';r.classification_review=true;r.class_review_reason=[r.class_review_reason,'业务指向只有候选解释，需人工确认'].filter(Boolean).join('；');}
  guardBusinessInference(r);
  for(const risk of r.risks||[]){if(risk.evidence_source!=='manual_anchor'&&risk.risk_status==='confirmed'&&/可能|疑似|常指|常涉|或指|或为|亦涉|可能性/.test(risk.risk_reason)){risk.risk_status='suspected';risk.risk_confidence='low';r.risk_review=true;r.risk_review_reason=[r.risk_review_reason,'风险依据为候选解释，调整为疑似待复核'].filter(Boolean).join('；');}}
  r.needs_review=r.classification_review||r.risk_review;r.review_reason=[r.class_review_reason,r.risk_review_reason].filter(Boolean).join('；');
 }
 return labels;
}

// These are observed ambiguous review cases, not substring risk rules.
const ordinaryThemes=new Map(Object.entries({夫妻:'夫妻关系',美女:'外貌称谓',丝袜:'服饰',母子:'亲属关系',少妇:'人群称谓',熟女:'人群称谓',足:'身体部位',bbw:'体型称谓'}));
const uncertainTargets=new Set(['q','黄','黄色','成人','绿','女王','交换','飞机','调教','私密','绅士','原味']);
function guardBusinessInference(r){
 const q=String(r.query).normalize('NFKC').trim().toLowerCase();
 const reason=s=>{r.classification_review=true;r.class_review_reason=[r.class_review_reason,s].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join('；');};
 const pending=()=>{r.category='E';r.category_l2='';r.specificity='含义待确认';r.confidence='low';reason('B复审：业务目标存在多义候选，不能补造需求，请人工确认');};
 if(uncertainTargets.has(q)&&/^A[13467]$/.test(r.category))pending();
 else if(r.category==='A4'&&r.category_l2==='其他兴趣'&&ordinaryThemes.has(q)){
  r.category='B';r.category_l2='';r.specificity='主题明确意图不明';r.meaning=ordinaryThemes.get(q)+'，仅凭该词尚无明确兴趣需求；原模型解释保留在标签历史';reason('B复审：普通主题不能直接推断为兴趣需求');
 }else if(/^A[3467]$/.test(r.category)&&/或(?:指|为|颜色|圈层|称谓|色情|自慰|训练)|亦涉|含义待确认/.test(r.meaning))pending();
 if(q==='学院'&&r.category==='B'){r.category='A7';r.category_l2='';r.specificity='泛类需求';r.meaning='教育机构泛类，未指定具体学院';reason('B复审：机构类型归A7，具体机构未明确');}
 for(const risk of r.risks||[]){
  if(risk.risk_code==='R1'&&risk.evidence_source!=='manual_anchor'&&(ordinaryThemes.has(q)||uncertainTargets.has(q))&&risk.risk_status==='confirmed'){
   risk.risk_status='suspected';risk.risk_confidence='low';r.risk_review=true;
   r.risk_review_reason=[r.risk_review_reason,'单独词面不足确认色情指向，保留原候选线索待人工复核'].filter(Boolean).join('；');
  }
 }
}

export function protectBReviewResult(value,old,job){
 if(!job.review_id||!old)return value;
 const v=value;
 if(v.b_review_technical_error){
  for(const k of ['category','category_l2','meaning','confidence','specificity','is_slang','entity','is_variant','source'])v[k]=old[k];
  v.classification_review=true;v.class_review_reason='复审输出技术异常，暂保留原业务标签；'+(v.class_review_reason||'');
 }
 if(old.source==='manual')v.specificity=old.specificity||v.specificity;
 if(old.risk_source!=='manual'){
  const active=(old.risks||[]).filter(r=>r.review_status!=='人工排除');
  const missing=active.filter(r=>!(v.risks||[]).some(x=>x.risk_code===r.risk_code));
  if(missing.length){v.risks=[...(v.risks||[]),...missing.map(r=>({...r,review_status:'待复核'}))];v.risk_review=true;v.risk_review_reason=[v.risk_review_reason,'复审拟撤销旧风险标记，暂保留原标记待人工确认'].filter(Boolean).join('；');}
 }
 return v;
}

const current="l.rule_version='2.4' AND l.run_id=(SELECT active_run_id FROM studio_state WHERE id=1)";
export async function bReviewSummary(db){
 const currentB=(await db.query(`SELECT count(*)::integer total,count(*) FILTER(WHERE NOT risk_assessed)::integer unassessed,count(*) FILTER(WHERE needs_review)::integer review,count(*) FILTER(WHERE source='manual')::integer manual FROM studio_labels l WHERE ${current} AND category='B'`)).rows[0];
 const run=(await db.query('SELECT id,revision,replay_revision,created_at FROM studio_b_review_runs WHERE run_id=(SELECT active_run_id FROM studio_state WHERE id=1) ORDER BY created_at DESC LIMIT 1')).rows[0];
 if(!run)return {current:currentB,review:null};
 const counts=(await db.query(`SELECT count(*)::integer total,count(*) FILTER(WHERE applied_at IS NOT NULL)::integer reviewed,count(*) FILTER(WHERE applied_at IS NULL)::integer remaining,count(*) FILTER(WHERE after_label->>'needs_review'='true')::integer needs_review,count(*) FILTER(WHERE after_label->>'risk_assessed'='false')::integer risk_unassessed FROM studio_b_review_words WHERE review_id=$1`,[run.id])).rows[0];
 const groups=(await db.query(`SELECT after_label->>'category' category,count(*)::integer count,COALESCE(sum(qv),0) qv FROM studio_b_review_words WHERE review_id=$1 AND applied_at IS NOT NULL GROUP BY after_label->>'category' ORDER BY count(*) DESC`,[run.id])).rows;
 const strata=(await db.query('SELECT stratum,count(*)::integer count FROM studio_b_review_words WHERE review_id=$1 GROUP BY stratum ORDER BY stratum',[run.id])).rows;
 const jobs=(await db.query('SELECT id,status,limit_words,processed,total_words,error,updated_at FROM studio_jobs WHERE review_id=$1 ORDER BY created_at DESC',[run.id])).rows;
 const risks=(await db.query(`SELECT count(*) FILTER(WHERE before_label->>'risk_assessed'='false')::integer before_unassessed,count(*) FILTER(WHERE applied_at IS NOT NULL AND jsonb_array_length(COALESCE(after_label->'risks','[]'))>0)::integer after_risk,count(*) FILTER(WHERE jsonb_array_length(COALESCE(before_label->'risks','[]'))>0)::integer before_risk FROM studio_b_review_words WHERE review_id=$1`,[run.id])).rows[0];
 return {current:currentB,review:{...run,...counts,groups,strata,jobs,risks}};
}

export async function createBReviewJob(db,body={}){
 if(!['trial','all'].includes(body.mode))throw Error('请选择分层试审或完成剩余复审');
 const config=modelConfig();if(config.provider!=='deepseek'||!config.key)throw Error('请先配置DeepSeek接口');
 return db.transaction(async tx=>{
  const state=(await tx.query('SELECT * FROM studio_state WHERE id=1 FOR UPDATE')).rows[0];if(!state.active||state.rule_version!==VERSION)throw Error('请先启用v2.4工作区');
  let run=(await tx.query('SELECT * FROM studio_b_review_runs WHERE run_id=$1 AND revision=$2',[state.active_run_id,B_REVIEW_REVISION])).rows[0];
  const active=(await tx.query("SELECT id,review_id,status,total_words FROM studio_jobs WHERE status IN ('queued','running','paused') LIMIT 1 FOR UPDATE")).rows[0];
  if(active){if(run&&active.review_id===run.id)return {...active,reused:true};throw Error('已有进行中任务，请先完成或暂停处理当前任务');}
  if((await tx.query("SELECT b.id FROM studio_batches b JOIN studio_jobs j ON j.id=b.job_id WHERE j.rule_version=$1 AND b.lease_until>now() LIMIT 1",[VERSION])).rows.length)throw Error('仍有批次在入库，请等待保存后再开始复审');
  if(!run){
   const prompt=state.prompt.includes(B_REVIEW_REVISION)?state.prompt:state.prompt+'\n\n'+B_REVIEW_RULES;
   run=(await tx.query('INSERT INTO studio_b_review_runs(id,run_id,revision,before_prompt,prompt) VALUES($1,$2,$3,$4,$5) RETURNING *',[randomUUID(),state.active_run_id,B_REVIEW_REVISION,state.prompt,prompt])).rows[0];
   await tx.query(`WITH volumes AS (SELECT i.query_key,sum(i.search_qv) qv FROM studio_items i JOIN studio_files f ON f.id=i.file_id WHERE f.state='ready' GROUP BY i.query_key), best AS (SELECT DISTINCT ON(i.query_key) i.*,f.month FROM studio_items i JOIN studio_files f ON f.id=i.file_id WHERE f.state='ready' ORDER BY i.query_key,i.search_qv DESC,f.month DESC,i.row_no), candidates AS (SELECT l.query_key,to_jsonb(l) before_label,to_jsonb(b) input,v.qv,ntile(2) OVER(ORDER BY v.qv DESC,l.query_key) bucket FROM studio_labels l JOIN best b ON b.query_key=l.query_key JOIN volumes v ON v.query_key=l.query_key WHERE l.rule_version=$2 AND l.run_id=$3 AND l.category='B') INSERT INTO studio_b_review_words(review_id,query_key,input,before_label,qv,stratum) SELECT $1,query_key,input,before_label,qv,CASE WHEN before_label->>'risk_assessed'='false' THEN 0 WHEN jsonb_array_length(COALESCE(before_label->'risks','[]'))>0 THEN 1 WHEN before_label->>'classification_review'='true' OR before_label->>'confidence'='low' OR before_label->>'specificity'='含义待确认' OR before_label->>'is_slang'='?' THEN 2 WHEN bucket=1 THEN 3 ELSE 4 END FROM candidates`,[run.id,VERSION,state.active_run_id]);
   await tx.query('INSERT INTO studio_prompt_history(note_id,before_prompt,after_prompt) VALUES($1,$2,$3)',[B_REVIEW_REVISION,state.prompt,prompt]);
   await tx.query('UPDATE studio_state SET prompt=$1,updated_at=now() WHERE id=1',[prompt]);
  }
  const unfinished=(await tx.query("SELECT id FROM studio_jobs WHERE review_id=$1 AND status IN ('error','cancelled') AND processed<total_words LIMIT 1",[run.id])).rows[0];if(unfinished)throw Error('已有中断复审任务，请从原任务进度继续');
  if(body.mode==='trial'){const previous=(await tx.query('SELECT id,status,total_words FROM studio_jobs WHERE review_id=$1 AND limit_words=100 ORDER BY created_at DESC LIMIT 1',[run.id])).rows[0];if(previous)return {...previous,reused:true,review_id:run.id};}
  const remaining=Number((await tx.query('SELECT count(*) n FROM studio_b_review_words WHERE review_id=$1 AND applied_at IS NULL',[run.id])).rows[0].n);if(!remaining)return {review_id:run.id,reused:true,total:0};
  const id=randomUUID(),limit=body.mode==='trial'?100:null;
  await tx.query("INSERT INTO studio_jobs(id,limit_words,prompt,model,provider,api_base,rule_version,run_id,review_id,review_category) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'B')",[id,limit,run.prompt,config.model,config.provider,config.base,VERSION,state.active_run_id,run.id]);
  const selection=limit?'SELECT *,row_number() OVER(PARTITION BY stratum ORDER BY qv DESC,query_key) sample_rank FROM studio_b_review_words WHERE review_id=$2 AND applied_at IS NULL':'SELECT *,0::bigint sample_rank FROM studio_b_review_words WHERE review_id=$2 AND applied_at IS NULL';
  await tx.query(`INSERT INTO studio_v24_queue(job_id,query_key,input,qv,priority) SELECT $1,query_key,input,qv,5-stratum FROM (${selection}) s ORDER BY sample_rank,stratum,qv DESC,query_key LIMIT $3`,[id,run.id,limit]);
  const total=Number((await tx.query('SELECT count(*) n FROM studio_v24_queue WHERE job_id=$1',[id])).rows[0].n);await tx.query('UPDATE studio_jobs SET total_words=$2 WHERE id=$1',[id,total]);
  return {id,review_id:run.id,total,reused:false};
 });
}

export function registerBReviewRoutes(app,db,{decode,save}={}){
 app.get('/api/v2/v24/b-review',async(req,res)=>res.json(await bReviewSummary(db)));
 app.post('/api/v2/v24/b-review/validate',async(req,res)=>{
  let checked=0,changed=0,remaining=0;
  await db.transaction(async tx=>{
   const run=(await tx.query('SELECT * FROM studio_b_review_runs WHERE run_id=(SELECT active_run_id FROM studio_state WHERE id=1) ORDER BY created_at DESC LIMIT 1 FOR UPDATE')).rows[0];if(!run)throw Error('尚未开始B类复审');
   if((await tx.query("SELECT id FROM studio_jobs WHERE review_id=$1 AND status IN ('queued','running') LIMIT 1",[run.id])).rows.length)throw Error('请先暂停复审，再校验已保存结果');
   if((await tx.query("SELECT b.id FROM studio_batches b JOIN studio_jobs j ON j.id=b.job_id WHERE j.review_id=$1 AND b.lease_until>now() LIMIT 1",[run.id])).rows.length)throw Error('请等待在途批次保存后再校验');
   if(!run.prompt.includes(B_VALIDATION_REVISION)){
    const prompt=run.prompt+'\n\n'+B_BOUNDARY_RULES;
    const state=(await tx.query('SELECT prompt FROM studio_state WHERE id=1 FOR UPDATE')).rows[0];
    const globalPrompt=state.prompt.includes(B_VALIDATION_REVISION)?state.prompt:state.prompt+'\n\n'+B_BOUNDARY_RULES;
    await tx.query('INSERT INTO studio_prompt_history(note_id,before_prompt,after_prompt) VALUES($1,$2,$3)',[B_VALIDATION_REVISION,state.prompt,globalPrompt]);
    await tx.query('UPDATE studio_state SET prompt=$1 WHERE id=1',[globalPrompt]);
    await tx.query('UPDATE studio_b_review_runs SET prompt=$2 WHERE id=$1',[run.id,prompt]);
    await tx.query("UPDATE studio_jobs SET prompt=$2 WHERE review_id=$1 AND status IN ('paused','error','cancelled')",[run.id,prompt]);run.prompt=prompt;
   }
   const rows=(await tx.query('SELECT w.query_key,to_jsonb(l) label FROM studio_b_review_words w JOIN studio_labels l ON l.query_key=w.query_key AND l.run_id=$3 WHERE w.review_id=$1 AND w.applied_at IS NOT NULL AND w.validation_revision<>$2 ORDER BY w.query_key LIMIT 100 FOR UPDATE OF w,l',[run.id,B_VALIDATION_REVISION,run.run_id])).rows;
   const fields=['category','category_l2','meaning','confidence','specificity','classification_review','class_review_reason','is_slang','risks','risk_review','risk_review_reason'];
   for(const row of rows){const before=row.label,next=checkBReviewLabels([structuredClone(before)],{review_id:run.id})[0];checked++;
    if(fields.some(k=>JSON.stringify(next[k])!==JSON.stringify(before[k]))){next.model_result=before.raw_label;next.evidence={...before.evidence,b_validation_revision:B_VALIDATION_REVISION};await save(tx,[next],{run_id:run.run_id,review_id:run.id,prompt:run.prompt,model:before.model},{batch_id:B_VALIDATION_REVISION+':'+randomUUID()});changed++;}
    await tx.query('UPDATE studio_b_review_words w SET after_label=to_jsonb(l),validation_revision=$3 FROM studio_labels l WHERE w.review_id=$1 AND w.query_key=$2 AND w.query_key=l.query_key',[run.id,row.query_key,B_VALIDATION_REVISION]);
   }
   remaining=Number((await tx.query('SELECT count(*) n FROM studio_b_review_words WHERE review_id=$1 AND applied_at IS NOT NULL AND validation_revision<>$2',[run.id,B_VALIDATION_REVISION])).rows[0].n);
  });res.json({checked,changed,remaining,model_calls:0});
 });
 app.post('/api/v2/v24/b-review/replay',async(req,res)=>{
  const run=(await db.query('SELECT * FROM studio_b_review_runs WHERE run_id=(SELECT active_run_id FROM studio_state WHERE id=1) ORDER BY created_at DESC LIMIT 1')).rows[0];if(!run)throw Error('尚未开始B类复审');
  const revision='b-response-repair-2026-12-04-v1';let repaired=0;
  await db.transaction(async tx=>{
   const locked=(await tx.query('SELECT replay_revision FROM studio_b_review_runs WHERE id=$1 FOR UPDATE',[run.id])).rows[0];if(locked.replay_revision===revision)return;
   if((await tx.query("SELECT id FROM studio_jobs WHERE status IN ('queued','running','paused') LIMIT 1")).rows.length)throw Error('请等待当前任务结束，再本地回放保存响应');
   const batches=(await tx.query("SELECT b.*,to_jsonb(j) job FROM studio_batches b JOIN studio_jobs j ON j.id=b.job_id WHERE j.review_id=$1 AND b.state='applied' AND b.response IS NOT NULL ORDER BY b.batch_no",[run.id])).rows;
   for(const batch of batches){const labels=checkBReviewLabels(decode(batch.response.choices?.[0]?.message?.content,batch.input_rows).labels,batch.job);const saved=(await tx.query('SELECT query_key,after_label FROM studio_b_review_words WHERE review_id=$1 AND last_job_id=$2',[run.id,batch.job_id])).rows,map=new Map(saved.map(w=>[w.query_key,w.after_label]));
    const chosen=labels.filter(r=>map.has(batch.input_rows.find(i=>i.query===r.query)?.query_key));
    for(const r of chosen){const input=batch.input_rows.find(i=>i.query===r.query);r.evidence={...map.get(input.query_key).evidence,validation_issues:r.validation_issues,local_replay:revision};}
    if(chosen.length){await save(tx,chosen,batch.job,{model:batch.response.model||batch.job.model,batch_id:'b-local-replay:'+randomUUID()});await tx.query('UPDATE studio_b_review_words w SET after_label=to_jsonb(l) FROM studio_labels l WHERE w.review_id=$1 AND w.query_key=l.query_key AND w.query_key=ANY($2::text[])',[run.id,batch.input_rows.map(r=>r.query_key)]);repaired+=chosen.length;}
   }
   await tx.query("UPDATE studio_jobs j SET review_count=(SELECT count(*) FROM studio_b_review_words w WHERE w.last_job_id=j.id AND w.after_label->>'needs_review'='true'),last_warning='已本地回放保存响应，未额外调用模型' WHERE j.review_id=$1",[run.id]);
   await tx.query('UPDATE studio_b_review_runs SET replay_revision=$2 WHERE id=$1',[run.id,revision]);
  });res.json({replayed:repaired,model_calls:0});
 });
 app.get('/api/v2/v24/b-review/report',async(req,res)=>{res.set({'Content-Type':'application/json; charset=utf-8','Content-Disposition':'attachment; filename="b-review-summary.json"'});res.json(await bReviewSummary(db));});
 app.post('/api/v2/v24/b-review',async(req,res)=>res.json(await createBReviewJob(db,req.body)));
 app.get('/api/v2/v24/b-review/words',async(req,res)=>{
  const run=(await db.query('SELECT id FROM studio_b_review_runs WHERE run_id=(SELECT active_run_id FROM studio_state WHERE id=1) ORDER BY created_at DESC LIMIT 1')).rows[0];if(!run)return res.json({total:0,rows:[]});
  const view=String(req.query.view||'all'),offset=Math.max(0,Number(req.query.offset)||0);if(!['all','changed','B','review','unassessed'].includes(view))throw Error('复审结果筛选无效');
  const condition={all:'TRUE',changed:"after_label->>'category'<>'B'",B:"after_label->>'category'='B'",review:"after_label->>'needs_review'='true'",unassessed:"after_label->>'risk_assessed'='false'"}[view];
  const where=`review_id=$1 AND applied_at IS NOT NULL AND (${condition})`,total=Number((await db.query('SELECT count(*) n FROM studio_b_review_words WHERE '+where,[run.id])).rows[0].n);
  const rows=(await db.query('SELECT query_key,qv,before_label,after_label FROM studio_b_review_words WHERE '+where+' ORDER BY qv DESC,query_key LIMIT 50 OFFSET $2',[run.id,offset])).rows;
  res.json({total,rows});
 });
}
