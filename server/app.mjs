import express from 'express';
import {guestRoutes} from './guest.mjs';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createHash,createHmac,randomUUID,timingSafeEqual } from 'node:crypto';
import { parse } from 'csv-parse';
import { once } from 'node:events';
import { TAXONOMY,norm,keyOf,deterministic,validateLabel } from './taxonomy.mjs';
import { ruleId,saveLabels } from './db.mjs';
import { apiJson,modelName,modelConfig,publicModelConfig } from './model.mjs';
import { registerTrialRoutes } from './prompt-trials.mjs';
import { registerStudioRoutes } from './studio.mjs';

const validMonth=value=>typeof value==='string'&&/^(20\d{2})-(0[1-9]|1[0-2])$/.test(value);
const MAX_BYTES=50*1024*1024;
const safeEqual=(a,b)=>timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
const num=(value,name,optional=false)=>{
  if((value==null||value==='')&&optional)return null;
  const n=Number(value);if(!Number.isSafeInteger(n)||n<0)throw new Error(`${name} 必须是非负整数`);return n;
};
const csvCell=x=>{let s=String(x??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
const rowCsv=r=>r.map(csvCell).join(',')+'\r\n';
export function createApp(db,options={}) {
  const app=express();app.disable('x-powered-by');app.set('trust proxy',1);
  app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'"],imgSrc:["'self'","data:"],connectSrc:["'self'"],fontSrc:["'self'"],objectSrc:["'none'"],frameAncestors:["'none'"]}}}));
  app.use(express.json({limit:'3mb'}));
  const prod=process.env.NODE_ENV==='production';
  const password=options.password||process.env.ADMIN_PASSWORD||(prod?'':'local-demo');
  const secret=options.secret||process.env.SESSION_SECRET||(prod?'':'local-development-secret-change-on-render');
  if(prod&&(!password||password.length<12||secret.length<32))throw new Error('生产环境需要 ADMIN_PASSWORD（至少12位）和 SESSION_SECRET（至少32位）。');
  const sign=s=>createHmac('sha256',secret).update(s).digest('base64url');
  function authed(req){const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('qs_session='))?.slice(11);if(!token)return false;const [expiry,signature]=token.split('.');return Number(expiry)>Date.now()&&!!signature&&safeEqual(sign(expiry),signature);}
  app.get('/api/health',async(req,res)=>{try{await db.query('SELECT 1');res.json({ok:true});}catch{res.status(503).json({ok:false});}});
  app.use('/api',(req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method)&&req.get('origin')&&new URL(req.get('origin')).host!==req.get('host'))return res.status(403).json({error:'请求来源不匹配'});next();});
  app.use('/api',(req,res,next)=>{res.set('Cache-Control','no-store');next();});
  app.use('/api/guest',guestRoutes(db));
  app.get('/api/session',(req,res)=>res.json({authenticated:authed(req),local:!prod}));
  app.post('/api/login',rateLimit({windowMs:15*60*1000,limit:15,standardHeaders:'draft-8',legacyHeaders:false}), (req,res)=>{
    if(typeof req.body?.password!=='string'||!safeEqual(req.body.password,password))return res.status(401).json({error:'访问口令不正确'});
    const expiry=String(Date.now()+7*24*60*60*1000);res.cookie('qs_session',expiry+'.'+sign(expiry),{httpOnly:true,secure:prod,sameSite:'strict',path:'/',maxAge:7*24*60*60*1000});res.json({ok:true});
  });
  app.post('/api/logout',(req,res)=>{res.clearCookie('qs_session',{path:'/'});res.json({ok:true});});
  app.use('/api',(req,res,next)=>{res.set('Cache-Control','no-store');if(!authed(req))return res.status(401).json({error:'请先登录'});next();});
  registerStudioRoutes(app,db,options);
  const dataset=async id=>{
    if(id.startsWith('month:')){
      const [,month,rule,...rest]=id.split(':');if(!validMonth(month)||!rule||rest.length)throw new Error('月份或规则版本不正确');
      const meta=(await db.query(`SELECT count(*) file_count,COALESCE(sum(input_rows),0) input_rows,COALESCE(sum(total_qv),0) total_qv,CASE WHEN count(reference_qv)=count(*) AND count(DISTINCT reference_qv)=1 THEN max(reference_qv) ELSE NULL END reference_qv FROM datasets WHERE data_month=$1 AND rule_id=$2 AND state='ready'`,[month,rule])).rows[0];
      if(!Number(meta.file_count))throw Object.assign(new Error('该月没有此规则版本的可用文件'),{status:404});
      const unique=(await db.query(`SELECT count(DISTINCT i.query_key) n FROM items i JOIN datasets d ON d.id=i.dataset_id WHERE d.data_month=$1 AND d.rule_id=$2 AND d.state='ready'`,[month,rule])).rows[0];
      return {...meta,id,name:month+' 月汇总',data_month:month,rule_id:rule,state:'ready',unique_rows:Number(unique.n),monthly:true};
    }
    const r=(await db.query('SELECT * FROM datasets WHERE id=$1',[id])).rows[0];if(!r)throw Object.assign(new Error('文件不存在'),{status:404});return r;
  };
  // Monthly views aggregate existing files without copying rows or double-counting
  // normalized words. Rule versions remain separate throughout the analysis.
  const itemPrefix=d=>!d.monthly?'':`WITH grouped AS (
    SELECT i.query_key,min(i.row_no) row_no,min(i.query) query,sum(i.qv)::bigint qv,
      CASE WHEN count(i.uv)=count(*) THEN sum(i.uv)::bigint END uv,
      CASE WHEN count(i.clk)=count(*) THEN sum(i.clk)::bigint END clk,
      CASE WHEN count(i.click_uv)=count(*) THEN sum(i.click_uv)::bigint END click_uv
    FROM items i JOIN datasets d ON d.id=i.dataset_id
    WHERE d.data_month=split_part($1,':',2) AND d.rule_id=$2 AND d.state='ready' GROUP BY i.query_key
  ), month_items AS (SELECT $1::text dataset_id,*,COALESCE((uv=1 AND qv>=50 AND clk IS NOT NULL AND clk::numeric/NULLIF(qv,0)<0.1),false) anomaly FROM grouped) `;
  const itemTable=d=>d.monthly?'month_items':'items';
  async function parser(req){
    if(Number(req.get('content-length')||0)>MAX_BYTES)throw new Error('文件不能超过50MB');
    const isTsv=req.query.delimiter==='tab';
    // The supplied TSV shards are literal tab-separated text: quotes inside
    // queries are data, not CSV escape characters. CSV keeps standard quoting.
    const stream=parse({bom:true,quote:isTsv?false:'"',columns:headers=>headers.map(s=>{let name=s.trim();if(isTsv&&name.startsWith('"')&&name.endsWith('"'))name=name.slice(1,-1).replaceAll('""','"');return name.trim().toLowerCase();}),delimiter:isTsv?'\t':',',skip_empty_lines:true,max_record_size:1024*1024});
    let bytes=0;req.on('data',chunk=>{bytes+=chunk.length;if(bytes>MAX_BYTES){req.unpipe(stream);stream.destroy(new Error('文件不能超过50MB'));req.resume();}});
    req.on('aborted',()=>stream.destroy(new Error('上传已中断')));req.on('error',e=>stream.destroy(e));return req.pipe(stream);
  }
  app.get('/api/init',async(req,res)=>{
    const [rules,datasets,library,jobs]=await Promise.all([
      db.query('SELECT * FROM rules ORDER BY created_at DESC'),
      db.query('SELECT * FROM datasets ORDER BY created_at DESC LIMIT 500'),
      db.query('SELECT rule_id,count(*) count,count(*) FILTER(WHERE needs_review) review FROM labels GROUP BY rule_id'),
      db.query('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 50')
    ]);
    res.json({rules:rules.rows,datasets:datasets.rows,library:library.rows,jobs:jobs.rows,taxonomy:TAXONOMY,model:modelName(),modelConfig:publicModelConfig(),apiConfigured:publicModelConfig().configured});
  });
  app.post('/api/rules',async(req,res)=>{
    const prompt=String(req.body.prompt||'').trim(),name=String(req.body.name||'自定义规则').trim().slice(0,80);
    if(prompt.length<80||prompt.length>30000)throw new Error('分类规则需要80至30000个字符');const id=ruleId(prompt);
    await db.query('INSERT INTO rules(id,name,prompt) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[id,name,prompt]);res.json({id});
  });
  app.post('/api/datasets/month',async(req,res)=>{
    const {ids,month}=req.body;
    if(month!==null&&!validMonth(month))throw new Error('请选择有效的数据月份（YYYY-MM）');
    if(!Array.isArray(ids)||!ids.length||ids.length>500||ids.some(id=>typeof id!=='string'))throw new Error('请选择需要归档的文件');
    const unique=[...new Set(ids)];
    await db.transaction(async tx=>{
      const found=(await tx.query('SELECT id FROM datasets WHERE id=ANY($1::text[])', [unique])).rows;
      if(found.length!==unique.length)throw new Error('部分文件不存在，请刷新列表');
      await tx.query('UPDATE datasets SET data_month=$2 WHERE id=ANY($1::text[])',[unique,month]);
    });res.json({updated:unique.length,month});
  });
  app.post('/api/datasets',async(req,res)=>{ 
    const rule=String(req.query.rule||'');if(!(await db.query('SELECT id FROM rules WHERE id=$1',[rule])).rows.length)throw new Error('请先选择规则版本');
    const name=String(req.query.name||'未命名文件.csv').slice(0,180);const reference=req.query.reference?num(req.query.reference,'全量QV'):null;const id=randomUUID();
    const month=req.query.month||null;if(month!==null&&!validMonth(month))throw new Error('请选择有效的数据月份（YYYY-MM）');
    await db.query('INSERT INTO datasets(id,name,rule_id,reference_qv,data_month) VALUES($1,$2,$3,$4,$5)',[id,name,rule,reference,month]);
    let inputRows=0;let buffer=new Map(),known=new Map();
    async function flush(){
      if(!buffer.size)return;
      await db.transaction(async tx=>{
        await tx.query(`INSERT INTO items(dataset_id,query_key,row_no,query,qv,uv,clk,click_uv,anomaly)
        SELECT $1,x.query_key,x.row_no,x.query,x.qv,x.uv,x.clk,x.click_uv,x.anomaly FROM jsonb_to_recordset($2::jsonb) AS x(query_key TEXT,row_no INTEGER,query TEXT,qv BIGINT,uv BIGINT,clk BIGINT,click_uv BIGINT,anomaly BOOLEAN)
        ON CONFLICT(dataset_id,query_key) DO UPDATE SET qv=items.qv+EXCLUDED.qv,uv=CASE WHEN items.uv IS NULL OR EXCLUDED.uv IS NULL THEN NULL ELSE items.uv+EXCLUDED.uv END,clk=CASE WHEN items.clk IS NULL OR EXCLUDED.clk IS NULL THEN NULL ELSE items.clk+EXCLUDED.clk END,click_uv=CASE WHEN items.click_uv IS NULL OR EXCLUDED.click_uv IS NULL THEN NULL ELSE items.click_uv+EXCLUDED.click_uv END,anomaly=false`,[id,JSON.stringify([...buffer.values()])]);
        await saveLabels(tx,rule,[...known.values()]);
      });buffer=new Map();known=new Map();
    }
    try{
      const stream=await parser(req);
      for await(const r of stream){
        if(!Object.hasOwn(r,'query'))throw new Error('缺少 query 列，请上传带表头的 CSV 或 TSV');
        const query=String(r.query),normalized=norm(query);if(!normalized)continue;if(normalized.length>20000)throw new Error('单条搜索词长度不能超过20000字符');const key=keyOf(query);
        if(++inputRows>1000000)throw new Error('单文件最多支持100万行');
        const qv=num(r.search_qv??r.qv??1,'QV'),uv=num(r.search_uv??r.uv,'UV',true),clk=num(r.click_qv??r.clk,'点击数',true),clickUv=num(r.click_uv,'点击UV',true);
        const item={query_key:key,query,row_no:inputRows,qv,uv,clk,click_uv:clickUv,anomaly:uv===1&&qv>=50&&clk!==null&&clk/qv<0.1};
        const old=buffer.get(key);if(old){old.qv+=qv;for(const c of ['uv','clk','click_uv'])old[c]=old[c]===null||item[c]===null?null:old[c]+item[c];old.anomaly=false;}else buffer.set(key,item);
        const fixed=deterministic(query);if(fixed)known.set(key,{...fixed,query_key:key,query,source:'rule',model:''});
        if(buffer.size>=1000)await flush();
      }
      await flush();
      // Recompute anomaly after aggregating duplicate normalized queries.
      await db.query('UPDATE items SET anomaly=COALESCE((uv=1 AND qv>=50 AND clk IS NOT NULL AND clk::numeric/NULLIF(qv,0)<0.1),false) WHERE dataset_id=$1',[id]);
      const totals=(await db.query('SELECT count(*) n,COALESCE(sum(qv),0) qv FROM items WHERE dataset_id=$1',[id])).rows[0];
      if(!Number(totals.n))throw new Error('没有可用的搜索词');
      if(reference!==null&&reference<Number(totals.qv))throw new Error('全量QV不能小于上传文件的QV合计');
      await db.query("UPDATE datasets SET state='ready',input_rows=$2,unique_rows=$3,total_qv=$4 WHERE id=$1",[id,inputRows,totals.n,totals.qv]);res.json({id,inputRows,uniqueRows:Number(totals.n),qv:Number(totals.qv)});
    }catch(e){await db.query("UPDATE datasets SET state='error',error=$2 WHERE id=$1",[id,e.message.slice(0,500)]);throw e;}
  });
  app.get('/api/datasets/:id/summary',async(req,res)=>{
    const d=await dataset(req.params.id);const demand=req.query.scope==='demand';
    const where=demand?"AND NOT i.anomaly AND COALESCE(l.l1,'') NOT IN ('D','X')":'';
    const groups=(await db.query(itemPrefix(d)+`SELECT COALESCE(l.l1,'pending') l1,count(*) count,COALESCE(sum(i.qv),0) qv,count(*) FILTER(WHERE l.needs_review) review FROM ${itemTable(d)} i LEFT JOIN labels l ON l.query_key=i.query_key AND l.rule_id=$2 WHERE i.dataset_id=$1 ${where} GROUP BY l.l1`,[d.id,d.rule_id])).rows;
    const secondary=(await db.query(itemPrefix(d)+`SELECT l.l1,l.l2,count(*) count,COALESCE(sum(i.qv),0) qv FROM ${itemTable(d)} i JOIN labels l ON l.query_key=i.query_key AND l.rule_id=$2 WHERE i.dataset_id=$1 ${where} GROUP BY l.l1,l.l2 ORDER BY sum(i.qv) DESC`,[d.id,d.rule_id])).rows;
    const totals=groups.reduce((a,g)=>({qv:a.qv+Number(g.qv),count:a.count+Number(g.count)}),{qv:0,count:0});
    const pending=groups.find(g=>g.l1==='pending')||{count:0,qv:0};
    res.json({dataset:d,groups,secondary,totals,pending,excludedQv:Number(d.total_qv)-totals.qv});
  });
  app.get('/api/datasets/:id/items',async(req,res)=>{
    const d=await dataset(req.params.id);let args=[d.id,d.rule_id],where='';
    if(req.query.q){args.push('%'+String(req.query.q).slice(0,100)+'%');where+=` AND i.query ILIKE $${args.length}`;}
    if(req.query.l1){args.push(req.query.l1);where+=` AND COALESCE(l.l1,'pending')=$${args.length}`;}
    if(req.query.review==='1')where+=' AND l.needs_review=true';
    const from=`FROM ${itemTable(d)} i LEFT JOIN labels l ON l.rule_id=$2 AND l.query_key=i.query_key WHERE i.dataset_id=$1 ${where}`;
    const total=(await db.query(itemPrefix(d)+'SELECT count(*) count '+from,args)).rows[0].count;
    const offset=Math.min(1000000,Math.max(0,Number(req.query.offset)||0));args.push(offset);
    const rows=(await db.query(itemPrefix(d)+`SELECT i.*,l.l1,l.l2,l.risk_label,l.needs_review,l.reason,l.source,l.model ${from} ORDER BY i.qv DESC,i.row_no LIMIT 50 OFFSET $${args.length}`,args)).rows;res.json({rows,total:Number(total)});
  });
  app.get('/api/library',async(req,res)=>{
    const args=[String(req.query.rule||'')];let where='rule_id=$1';
    if(req.query.q){args.push('%'+String(req.query.q).slice(0,100)+'%');where+=` AND query ILIKE $${args.length}`;}
    if(req.query.l1){args.push(req.query.l1);where+=` AND l1=$${args.length}`;}
    if(req.query.review==='1')where+=' AND needs_review=true';
    const total=(await db.query('SELECT count(*) count FROM labels WHERE '+where,args)).rows[0].count;
    args.push(Math.min(1000000,Math.max(0,Number(req.query.offset)||0)));
    const rows=(await db.query(`SELECT * FROM labels WHERE ${where} ORDER BY updated_at DESC,query_key LIMIT 50 OFFSET $${args.length}`,args)).rows;res.json({rows,total:Number(total)});
  });
  app.post('/api/library/import',async(req,res)=>{
    const rule=String(req.query.rule||'');if(!(await db.query('SELECT id FROM rules WHERE id=$1',[rule])).rows.length)throw new Error('规则版本不存在');
    const values=new Map();let n=0,added=0;
    const stream=await parser(req);
    for await(const r of stream){
      if(!Object.hasOwn(r,'query')||!r.l1||!r.l2)throw new Error('词库文件需要 query、l1、l2 三列');
      if(!norm(r.query))continue;const key=keyOf(r.query);
      const v=validateLabel({...r,needs_review:r.needs_review==='true'||r.needs_review==='1'});
      values.set(key,{...v,query:r.query,query_key:key,source:'import',model:r.model||''});n++;
      if(values.size>=1000){added+=await saveLabels(db,rule,[...values.values()]);values.clear();}
    }
    added+=await saveLabels(db,rule,[...values.values()]);res.json({input:n,added,skipped:n-added});
  });
  app.post('/api/library/label',async(req,res)=>{
    const rule=String(req.body.rule||''),query=String(req.body.query||''),normalized=norm(query),key=keyOf(query);if(!normalized||normalized.length>20000)throw new Error('搜索词为空或过长');
    if(!(await db.query('SELECT id FROM rules WHERE id=$1',[rule])).rows.length)throw new Error('规则版本不存在');
    const value={...validateLabel(req.body),query,query_key:key,source:'manual',model:''};
    await db.transaction(async tx=>{const before=(await tx.query('SELECT * FROM labels WHERE rule_id=$1 AND query_key=$2',[rule,key])).rows[0];await saveLabels(tx,rule,[value],true);await tx.query('INSERT INTO label_history(rule_id,query_key,before_label,after_label) VALUES($1,$2,$3::jsonb,$4::jsonb)',[rule,key,before?JSON.stringify(before):null,JSON.stringify(value)]);});res.json({ok:true});
  });
  app.post('/api/jobs',async(req,res)=>{
    const config=modelConfig();
    const d=await dataset(req.body.dataset);if(d.monthly)throw new Error('请在文件选择框中选择具体文件，再启动打标；结果会自动同步月汇总');if(d.state!=='ready')throw new Error('文件尚未上传完成');
    const missing=(await db.query(`SELECT count(*) n FROM items i LEFT JOIN labels l ON l.query_key=i.query_key AND l.rule_id=$2 WHERE i.dataset_id=$1 AND l.query_key IS NULL`,[d.id,d.rule_id])).rows[0];
    if(!Number(missing.n))return res.json({id:null,reused:true,message:'所有词已有同规则标签，已直接复用，无需调用模型'});
    if(!config.key)return res.status(503).json({error:`尚未配置 ${config.keyName}；请到 Render 环境变量中设置后重新部署。`});
    const full=['batch','all'].includes(req.body.mode),mode=full&&config.batch&&req.body.mode==='batch'?'batch':'realtime';
    const max=full?null:Math.min(10000,Math.max(1,num(req.body.limit||100,'试跑条数'))),id=randomUUID();
    try{await db.query('INSERT INTO jobs(id,dataset_id,rule_id,mode,max_queries,provider,model,api_base) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,d.id,d.rule_id,mode,max,config.provider,config.model,config.base]);}catch(e){if(e.code==='23505')throw new Error('这个文件已有进行中的任务，请先完成或取消');throw e;}res.json({id,provider:config.provider,model:config.model,mode,pending:Number(missing.n)});
  });
  app.post('/api/jobs/:id/action',async(req,res)=>{
    const j=(await db.query('SELECT * FROM jobs WHERE id=$1',[req.params.id])).rows[0];if(!j)throw new Error('任务不存在');
    const action=req.body.action;
    if(action==='pause'&&j.mode==='realtime'&&['queued','running'].includes(j.status))await db.query("UPDATE jobs SET status='paused',updated_at=now() WHERE id=$1",[j.id]);
    else if(action==='resume'&&j.status==='paused')await db.query("UPDATE jobs SET status='queued',next_run=now(),updated_at=now() WHERE id=$1",[j.id]);
    else if(action==='cancel'&&['queued','running','paused'].includes(j.status)){
      if(j.lease_until&&new Date(j.lease_until)>new Date()&&!j.remote_id)throw new Error('当前批次正在提交，请稍后重试取消。');
      if(j.remote_id){await apiJson(`/batches/${encodeURIComponent(j.remote_id)}/cancel`,{},{},modelConfig(j));await db.query("UPDATE jobs SET status='cancelling',next_run=now(),updated_at=now() WHERE id=$1",[j.id]);}
      else await db.query("UPDATE jobs SET status='cancelled',updated_at=now() WHERE id=$1",[j.id]);
    }else throw new Error('当前任务状态不支持此操作');res.json({ok:true});
  });
  app.get('/api/export',async(req,res)=>{
    const d=req.query.dataset?await dataset(String(req.query.dataset)):null;const rule=d?d.rule_id:String(req.query.rule||'');
    res.set({'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${d?'query-results':'label-library'}.csv"`});res.write('\ufeff');
    res.write(rowCsv(d?['query','search_qv','search_uv','click_qv','click_uv','l1','l2','risk_label','needs_review','reason','source','model','rule_version','is_anomaly','data_month']:['query','l1','l2','risk_label','needs_review','reason','source','model','rule_version']));
    let after='';
    for(;;){
      if(req.destroyed)break;
      const rows=d?(await db.query(itemPrefix(d)+`SELECT i.*,l.l1,l.l2,l.risk_label,l.needs_review,l.reason,l.source,l.model FROM ${itemTable(d)} i LEFT JOIN labels l ON l.rule_id=$2 AND l.query_key=i.query_key WHERE i.dataset_id=$1 AND i.query_key>$3 ORDER BY i.query_key LIMIT 2000`,[d.id,rule,after])).rows:(await db.query('SELECT * FROM labels WHERE rule_id=$1 AND query_key>$2 ORDER BY query_key LIMIT 2000',[rule,after])).rows;
      if(!rows.length)break;
      for(const r of rows){const label=r.l1?`${r.l1} ${TAXONOMY[r.l1].name}`:'待标注';const values=d?[r.query,r.qv,r.uv,r.clk,r.click_uv,label,r.l2,r.risk_label,r.needs_review,r.reason,r.source,r.model,rule,r.anomaly,d.data_month]:[r.query,label,r.l2,r.risk_label,r.needs_review,r.reason,r.source,r.model,rule];if(!res.write(rowCsv(values)))await once(res,'drain');}
      after=rows.at(-1).query_key;
    }res.end();
  });
  registerTrialRoutes(app,db);
  if(options.staticDir)app.use(express.static(options.staticDir));
  app.get('/{*splat}',(req,res)=>options.staticDir?res.sendFile(options.staticDir+'/index.html'):res.status(404).end());
  app.use((err,req,res,next)=>{if(res.headersSent)return next(err);const status=err.status||400;res.status(status).json({error:status>=500?'服务暂时不可用，请稍后重试':String(err.message||'操作失败').slice(0,700)});});
  return app;
}
