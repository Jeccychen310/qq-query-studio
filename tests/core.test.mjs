import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { openDatabase,ruleId,saveLabels } from '../server/db.mjs';
import { DEFAULT_PROMPT } from '../server/prompt.mjs';
import { createApp } from '../server/app.mjs';
import { decodeResults,requestBody,modelConfig,apiFetch } from '../server/model.mjs';
import { processJob,pendingItems,claimItems } from '../server/jobs.mjs';
import { deterministic,norm,keyOf } from '../server/taxonomy.mjs';
import {mergeFiles} from '../src/upload-utils.mjs';

process.env.TEST_DATABASE='1';
let db,app,agent;const rule=ruleId(DEFAULT_PROMPT);
before(async()=>{db=await openDatabase('');app=createApp(db,{password:'testing-password',secret:'test-only-long-session-secret-12345'});agent=request.agent(app);await agent.post('/api/login').send({password:'testing-password'}).expect(200);});
after(async()=>{await db.close();});
test('所有数据路由需要登录；拒绝跨站写操作',async()=>{await request(app).get('/api/init').expect(401);await request(app).post('/api/login').set('Origin','https://other.example').send({password:'testing-password'}).expect(403);await agent.get('/api/init').expect(200);});
test('归一化及格式规则保留单字风险词',()=>{assert.equal(norm(' ＱＱ邮箱  '),'qq邮箱');assert.equal(deterministic('qq12345678').l1,'D');assert.equal(deterministic('3751053820）').l1,'D');assert.equal(deterministic('猫').l1,'E');assert.equal(deterministic('黄'),null);assert.equal(deterministic('1234').l1,'X');});
let dataset;
test('CSV支持引号、BOM、重复归一化聚合，未标注QV保留在分母',async()=>{
  const upload=await agent.post(`/api/datasets?rule=${rule}&name=test.csv&reference=1000`).set('Content-Type','text/csv').send('\ufeffquery,search_qv,search_uv,click_qv\n苹果,100,10,40\n"苹果",50,5,20\nＱＱ邮箱,200,30,170\n"猫,狗",20,10,8\nq12345678,10,2,5\n刷量词,50,1,0\n').expect(200);
  dataset=upload.body.id;assert.equal(upload.body.uniqueRows,5);assert.equal(upload.body.qv,430);
  await saveLabels(db,rule,[{query_key:'苹果',query:'苹果',l1:'B',l2:'食物饮品',source:'manual'}]);
  const {body}=await agent.get(`/api/datasets/${dataset}/summary`).expect(200);assert.equal(body.totals.qv,430);assert.equal(Number(body.pending.qv),270);assert.equal(Number(body.groups.find(x=>x.l1==='B').qv),150);
  const demand=await agent.get(`/api/datasets/${dataset}/summary?scope=demand`).expect(200);assert.equal(demand.body.totals.qv,370);assert.equal(demand.body.excludedQv,60);
});
test('已有标签跨文件复用；人工修正不被AI覆盖，保留修改历史',async()=>{
  await agent.post('/api/library/label').send({rule,query:'苹果',l1:'B',l2:'食物饮品',reason:'人工确认',needs_review:false}).expect(200);
  const inserted=await saveLabels(db,rule,[{query_key:'苹果',query:'苹果',l1:'C',l2:'未识别名称',source:'ai'}]);assert.equal(inserted,0);
  const out=await agent.post(`/api/datasets?rule=${rule}&name=again.csv`).set('Content-Type','text/csv').send('query,qv\n苹果,20\n').expect(200);
  const {body}=await agent.get(`/api/datasets/${out.body.id}/summary`).expect(200);assert.equal(Number(body.pending.qv),0);assert.equal(body.groups[0].l1,'B');
  assert.equal((await db.query('SELECT count(*) n FROM label_history')).rows[0].n,1);
});
test('规则新版本隔离缓存，不混用旧标签',async()=>{
  const created=await agent.post('/api/rules').send({name:'v2',prompt:DEFAULT_PROMPT+'\n补充测试规则。'}).expect(200);assert.notEqual(created.body.id,rule);
  const out=await agent.post(`/api/datasets?rule=${created.body.id}&name=new.csv`).set('Content-Type','text/csv').send('query,qv\n苹果,20\n').expect(200);
  const {body}=await agent.get(`/api/datasets/${out.body.id}/summary`).expect(200);assert.equal(Number(body.pending.qv),20);
});
test('TSV导入词库兼容完整一级名称，已有标签跳过',async()=>{
  const r=await agent.post(`/api/library/import?rule=${rule}&delimiter=tab`).set('Content-Type','text/csv').send('query\tl1\tl2\n苹果\tC 昵称特征较强\t未识别名称\n窗寒雪\tC 昵称特征较强\t未识别名称\n').expect(200);assert.equal(r.body.added,1);assert.equal(r.body.skipped,1);
  await agent.post('/api/library/label').send({rule,query:'错误',l1:'A1',l2:'不存在分类'}).expect(400);
});
test('模型结果严格校验ID一一对应、合法二级、拒绝和截断',()=>{
  const items=[{row_no:1,query:'苹果',query_key:'苹果'},{row_no:2,query:'南梁',query_key:'南梁'}];
  const result=rows=>({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({results:rows})}]}]});
  const a={id:1,l1:'B',l2:'食物饮品',risk_label:'',needs_review:false,reason:'日常词'},b={id:2,l1:'A8',l2:'含义待确认',risk_label:'',needs_review:true,reason:'确认黑话'};
  assert.equal(decodeResults(result([b,a]),items)[0].query,'南梁');
  assert.throws(()=>decodeResults(result([a,a]),items),/重复/);assert.throws(()=>decodeResults(result([a]),items),/数量/);assert.throws(()=>decodeResults(result([a,{...b,l2:'自造类目'}]),items),/非法分类/);assert.throws(()=>decodeResults({status:'incomplete'},items),/未完成/);
});
test('实时任务只发送词文本，保存结果后断点续跑，记录用量',async()=>{
  const oldFetch=globalThis.fetch,oldKey=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='test-only-key';
  const id='job-test';await db.query("INSERT INTO jobs(id,dataset_id,rule_id,mode,max_queries) VALUES($1,$2,$3,'realtime',100)",[id,dataset,rule]);
  try{
    globalThis.fetch=async(url,options)=>{const body=JSON.parse(options.body);const items=JSON.parse(body.input[1].content);assert.equal(Object.keys(items[0]).sort().join(','),'id,query');return Response.json({status:'completed',model:'test',usage:{input_tokens:20,output_tokens:10},output:[{content:[{type:'output_text',text:JSON.stringify({results:items.map(r=>({id:r.id,l1:'C',l2:'未识别名称',risk_label:'',needs_review:true,reason:'测试结果'}))})}]}]});};
    let j=(await db.query('SELECT * FROM jobs WHERE id=$1',[id])).rows[0];const before=await pendingItems(db,j);assert.ok(before.length>0);await processJob(db,j);
    j=(await db.query('SELECT * FROM jobs WHERE id=$1',[id])).rows[0];assert.equal(j.processed,before.length);assert.equal(Number(j.input_tokens),20);assert.equal((await pendingItems(db,j)).length,0);await processJob(db,j);assert.equal((await db.query('SELECT status FROM jobs WHERE id=$1',[id])).rows[0].status,'completed');
  }finally{globalThis.fetch=oldFetch;if(oldKey)process.env.OPENAI_API_KEY=oldKey;else delete process.env.OPENAI_API_KEY;}
});
test('导出包含完整分类和规则版本；防护表格公式，缺失指标不补零',async()=>{
  const x=await agent.post(`/api/datasets?rule=${rule}&name=formula.csv`).set('Content-Type','text/csv').send('query,qv\n=1+1,1\n').expect(200);
  const r=await agent.get('/api/export?dataset='+x.body.id).expect(200);assert.match(r.text,/rule_version/);assert.match(r.text,/'=1\+1/);assert.match(r.text,/待标注/);
  const lib=await agent.get('/api/export?rule='+rule).expect(200);assert.match(lib.text,/食物饮品/);
});
test('缺少query、负数、错误基数明确失败；无密钥不创建计费任务',async()=>{
  await agent.post(`/api/datasets?rule=${rule}`).set('Content-Type','text/csv').send('word,qv\na,2\n').expect(400);
  await agent.post(`/api/datasets?rule=${rule}`).set('Content-Type','text/csv').send('query,qv\n苹果,-1\n').expect(400);
  await agent.post(`/api/datasets?rule=${rule}&reference=1`).set('Content-Type','text/csv').send('query,qv\n苹果,2\n').expect(400);
  const reused=await agent.post('/api/jobs').send({dataset,mode:'batch'}).expect(200);assert.equal(reused.body.reused,true);
  const fresh=await agent.post(`/api/datasets?rule=${rule}&name=no-key-fresh.csv`).set('Content-Type','text/csv').send('query,qv\n未标注的新词样本,1\n').expect(200);
  await agent.post('/api/jobs').send({dataset:fresh.body.id,mode:'batch'}).expect(503);
});
test('缺失UV和点击数不会误判异常或导致入库失败',async()=>{
  const r=await agent.post(`/api/datasets?rule=${rule}&name=missing.csv`).set('Content-Type','text/csv').send('query,qv,clk\n缺失用户,100,20\n缺失点击,100,\n').expect(200);
  const items=(await agent.get(`/api/datasets/${r.body.id}/items`).expect(200)).body.rows;
  assert.ok(items.every(r=>r.anomaly===false&&r.uv===null));
});
test('批量TSV合并后只保留一份表头，跨文件同词合并且QV不丢失',async()=>{
  const merged=await mergeFiles([
    new File(['\ufeffquery\tsearch_qv\tsearch_uv\tclick_qv\r\n苹果\t10\t2\t1\r\nＱＱ邮箱\t20\t3\t2'],'batch_001.tsv'),
    new File(['\ufeffQUERY\tSEARCH_QV\tSEARCH_UV\tCLICK_QV\n苹果\t30\t4\t3\nqq邮箱\t40\t5\t4\n'],'batch_002.tsv')
  ]);
  const out=await agent.post(`/api/datasets?rule=${rule}&delimiter=tab&name=batch-merged.tsv`).set('Content-Type','text/csv').send(await merged.body.text()).expect(200);
  assert.equal(out.body.inputRows,4);assert.equal(out.body.uniqueRows,2);assert.equal(out.body.qv,100);
  const items=(await agent.get(`/api/datasets/${out.body.id}/items`).expect(200)).body.rows;
  assert.equal(Number(items.find(r=>r.query_key===keyOf('qq邮箱')).qv),60);
  assert.equal(Number(items.find(r=>r.query_key===keyOf('苹果')).qv),40);
  const summary=(await agent.get(`/api/datasets/${out.body.id}/summary`).expect(200)).body;
  assert.equal(summary.totals.qv,100);
});
test('TSV搜索词里的未转义引号原样保存，CSV仍按标准引号解析',async()=>{
  const out=await agent.post(`/api/datasets?rule=${rule}&delimiter=tab&name=literal.tsv`).set('Content-Type','text/csv').send('query\tqv\nBad  "King\t15\n"昵称"\t20\n另一"个名字\t10\n').expect(200);
  assert.equal(out.body.qv,45);
  const items=(await agent.get(`/api/datasets/${out.body.id}/items`).expect(200)).body.rows;
  assert.ok(items.some(r=>r.query==='Bad  "King'));assert.ok(items.some(r=>r.query==='"昵称"'));assert.ok(items.some(r=>r.query==='另一"个名字'));
});
test('全量批处理提交、结果按ID回收、重启重入不重复覆盖',async()=>{
  const upload=await agent.post(`/api/datasets?rule=${rule}&name=batch.csv`).set('Content-Type','text/csv').send('query,qv\n批处理词甲,12\n批处理词乙,8\n').expect(200);
  const jobId='batch-lifecycle-test';await db.query("INSERT INTO jobs(id,dataset_id,rule_id,mode) VALUES($1,$2,$3,'batch')",[jobId,upload.body.id,rule]);
  const old=globalThis.fetch,key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='test-only-key';let submitted=0,uploaded=0;
  try{
    globalThis.fetch=async(url,options)=>{
      if(url.endsWith('/files')){uploaded++;return Response.json({id:'file_input'});}
      if(url.includes('/batches?'))return Response.json({data:[]});
      if(url.endsWith('/batches')){submitted++;const body=JSON.parse(options.body);assert.equal(body.endpoint,'/v1/responses');assert.equal(body.completion_window,'24h');return Response.json({id:'batch_remote',status:'validating'});}
      if(url.endsWith('/batches/batch_remote'))return Response.json({id:'batch_remote',status:'completed',output_file_id:'file_output'});
      if(url.endsWith('/files/file_output/content')){
        const chunk=(await db.query('SELECT * FROM batch_chunks WHERE job_id=$1',[jobId])).rows[0];
        const result={custom_id:chunk.custom_id,response:{status_code:200,body:{status:'completed',usage:{input_tokens:100,output_tokens:50},output:[{content:[{type:'output_text',text:JSON.stringify({results:chunk.item_ids.map(id=>({id,l1:'C',l2:'未识别名称',risk_label:'',needs_review:true,reason:'批处理回收'}))})}]}]}}};return new Response(JSON.stringify(result)+'\n');
      }
      throw new Error('unexpected '+url);
    };
    let j=(await db.query('SELECT * FROM jobs WHERE id=$1',[jobId])).rows[0];await processJob(db,j);assert.equal(uploaded,1);assert.equal(submitted,1);
    j=(await db.query('SELECT * FROM jobs WHERE id=$1',[jobId])).rows[0];assert.equal(j.remote_id,'batch_remote');await processJob(db,j);
    const completed=(await db.query('SELECT * FROM jobs WHERE id=$1',[jobId])).rows[0];assert.equal(completed.status,'completed');assert.equal(completed.processed,2);assert.equal(Number(completed.input_tokens),100);
    await agent.post('/api/library/label').send({rule,query:'批处理词甲',l1:'B',l2:'其他通用名词',reason:'人工改正'}).expect(200);
    await processJob(db,j);assert.equal((await db.query('SELECT l1 FROM labels WHERE rule_id=$1 AND query_key=$2',[rule,keyOf('批处理词甲')])).rows[0].l1,'B');
  }finally{globalThis.fetch=old;if(key)process.env.OPENAI_API_KEY=key;else delete process.env.OPENAI_API_KEY;}
});

test('按数据月份上传，月汇总跨文件去重累计QV，隔离月份和规则版本',async()=>{
  const upload=async(name,month,text,version=rule)=>agent.post(`/api/datasets?rule=${version}&name=${name}&month=${month}&reference=1000`).set('Content-Type','text/csv').send(text).expect(200);
  const a=(await upload('oct-a.csv','2026-10','query,qv,uv,clk\n月度苹果,10,1,0\n月度梨子,50,1,0\n')).body;
  const b=(await upload('oct-b.csv','2026-10','query,qv,uv,clk\n月度苹果,30,2,3\n月度梨子,50,1,0\n')).body;
  await upload('nov.csv','2026-11','query,qv\n月度苹果,90\n');
  const version=(await agent.post('/api/rules').send({name:'month-v2',prompt:DEFAULT_PROMPT+'\n月度隔离规则测试。'})).body.id;
  await upload('other-version.csv','2026-10','query,qv\n另版苹果,700\n',version);
  const scope=`month:2026-10:${rule}`;
  const summary=(await agent.get(`/api/datasets/${scope}/summary`).expect(200)).body;
  assert.equal(summary.dataset.monthly,true);assert.equal(Number(summary.dataset.file_count),2);
  assert.equal(Number(summary.dataset.input_rows),4);assert.equal(Number(summary.dataset.unique_rows),2);
  assert.equal(Number(summary.dataset.reference_qv),1000);assert.equal(summary.totals.qv,140);assert.equal(summary.totals.count,2);
  const demand=(await agent.get(`/api/datasets/${scope}/summary?scope=demand`).expect(200)).body;
  assert.equal(demand.totals.qv,140); // Same word's two UV=1 rows sum to 2, so it is not anomalous.
  const list=(await agent.get(`/api/datasets/${scope}/items?q=苹果`).expect(200)).body;
  assert.equal(list.total,1);assert.equal(Number(list.rows[0].qv),40);
  await agent.post('/api/library/label').send({rule,query:'月度苹果',l1:'B',l2:'食物饮品',reason:'月度共享标签'}).expect(200);
  const labelled=(await agent.get(`/api/datasets/${scope}/summary`).expect(200)).body;
  assert.equal(Number(labelled.groups.find(g=>g.l1==='B').qv),40);
  assert.equal((await agent.get(`/api/datasets/${scope}/items?l1=B`)).body.total,1);
  const exported=await agent.get('/api/export?dataset='+scope).expect(200);assert.match(exported.text,/data_month/);assert.match(exported.text,/2026-10/);assert.equal(exported.text.trim().split('\n').length,3);
  await agent.post('/api/datasets/month').send({ids:[a.id,b.id],month:'2026-09'}).expect(200);
  await agent.get(`/api/datasets/${scope}/summary`).expect(404);
  assert.equal((await agent.get(`/api/datasets/month:2026-09:${rule}/summary`)).body.totals.qv,140);
  assert.equal((await agent.get(`/api/datasets/${a.id}/summary`)).body.dataset.data_month,'2026-09');
});
test('旧文件可补月份，归档可反复修改；无效月份或不存在的文件原子拒绝',async()=>{
  const id=(await agent.post(`/api/datasets?rule=${rule}&name=old.csv`).set('Content-Type','text/csv').send('query,qv\n旧文件词,7\n').expect(200)).body.id;
  for(const invalid of ['2026-00','2026-13','26-11','2026-1','2026-11-01']){
    await agent.post('/api/datasets/month').send({ids:[id],month:invalid}).expect(400);
    await agent.post(`/api/datasets?rule=${rule}&month=${invalid}`).set('Content-Type','text/csv').send('query,qv\n错误,1\n').expect(400);
  }
  await agent.post('/api/datasets/month').send({ids:[id,'nonexistent'],month:'2026-08'}).expect(400);
  assert.equal((await agent.get(`/api/datasets/${id}/summary`)).body.dataset.data_month,null);
  await request(app).post('/api/datasets/month').send({ids:[id],month:'2026-08'}).expect(401);
  await agent.post('/api/datasets/month').send({ids:[id,id],month:'2026-08'}).expect(200);
  const first=(await agent.get(`/api/datasets/month:2026-08:${rule}/summary`)).body;
  assert.equal(first.totals.count,1);assert.equal(first.totals.qv,7);
  await agent.post('/api/datasets/month').send({ids:[id],month:'2026-08'}).expect(200);
  assert.equal((await agent.get(`/api/datasets/month:2026-08:${rule}/summary`)).body.totals.qv,7);
  const init=(await agent.get('/api/init')).body;assert.equal(init.datasets.find(d=>d.id===id).data_month,'2026-08');
});

test('文件移出月份后保留明细和标签，可重新归档，不重复计入月汇总',async()=>{
  const out=await agent.post(`/api/datasets?rule=${rule}&name=archive-clear.csv&month=2026-07`).set('Content-Type','text/csv').send('query,qv\n月度苹果,9\n').expect(200);
  const id=out.body.id;await agent.post('/api/datasets/month').send({ids:[id],month:null}).expect(200);
  await agent.get(`/api/datasets/month:2026-07:${rule}/summary`).expect(404);
  const file=(await agent.get(`/api/datasets/${id}/summary`).expect(200)).body;
  assert.equal(file.dataset.data_month,null);assert.equal(file.totals.qv,9);assert.equal(file.groups[0].l1,'B');
  await agent.post('/api/datasets/month').send({ids:[id],month:'2026-07'}).expect(200);
  assert.equal((await agent.get(`/api/datasets/month:2026-07:${rule}/summary`)).body.totals.qv,9);
});

function withEnv(values,fn){const before=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));for(const [k,v]of Object.entries(values)){if(v===undefined)delete process.env[k];else process.env[k]=v;}return Promise.resolve().then(fn).finally(()=>{for(const [k,v]of Object.entries(before)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});}
const chatResult=items=>({model:'deepseek-flash',usage:{prompt_tokens:17,completion_tokens:23},choices:[{finish_reason:'stop',message:{content:JSON.stringify({results:items.map(i=>({id:i.id,l1:'C',l2:'未识别名称',risk_label:'',needs_review:true,reason:'测试名称'}))})}}]});
test('DeepSeek/Qwen请求关闭思考、仅发query，严格校验Chat JSON完整性和类型',async()=>{
  const items=[{row_no:1,query:'测试词',query_key:keyOf('测试词'),qv:100}];
  await withEnv({MODEL_PROVIDER:'deepseek',DEEPSEEK_API_KEY:'test-deepseek-only'},async()=>{
    const c=modelConfig(),body=requestBody(DEFAULT_PROMPT,items,c);assert.equal(c.model,'deepseek-flash');assert.equal(body.thinking.type,'disabled');assert.equal(body.response_format.type,'json_object');
    assert.deepEqual(JSON.parse(body.messages[1].content),[{id:1,query:'测试词'}]);assert.match(body.messages[0].content,/JSON/);
    assert.equal(decodeResults(chatResult([{id:1}]),items,c)[0].model,'deepseek-flash');
    const compact={choices:[{finish_reason:'stop',message:{content:JSON.stringify({results:[[1,'B','食物饮品','',false,'常见词']]})}}]};assert.equal(decodeResults(compact,items,c)[0].l1,'B');
    assert.throws(()=>decodeResults({choices:[{finish_reason:'length',message:{content:'{}'}}]},items,c),/未完成/);
    assert.throws(()=>decodeResults({choices:[{finish_reason:'stop',message:{content:' '}}]},items,c),/JSON/);
    const bad=chatResult([{id:1}]);bad.choices[0].message.content=JSON.stringify({results:[{id:1,l1:'C',l2:'未识别名称',risk_label:'',needs_review:'false',reason:'错误类型'}]});assert.throws(()=>decodeResults(bad,items,c),/字段类型/);
  });
  await withEnv({MODEL_PROVIDER:'qwen',DASHSCOPE_API_KEY:'test-qwen-only'},async()=>{const c=modelConfig(),body=requestBody(DEFAULT_PROMPT,items,c);assert.equal(c.model,'qwen4-max');assert.equal(body.enable_thinking,false);assert.equal(body.response_format.json_schema.strict,true);assert.equal(c.batch,true);});
  await withEnv({MODEL_PROVIDER:'qwen',QWEN_BASE_URL:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'},async()=>assert.equal(modelConfig().batch,false));
});
test('跨月份、文件和模型共用同规则词库，只向DeepSeek发送新词并保存用量',async()=>{
  await withEnv({MODEL_PROVIDER:'deepseek',DEEPSEEK_API_KEY:'test-deepseek-only',OPENAI_API_KEY:'test-must-not-use-gpt'},async()=>{
    const upload=async(name,month,text)=>(await agent.post(`/api/datasets?rule=${rule}&name=${name}&month=${month}`).set('Content-Type','text/csv').send(text).expect(200)).body.id;
    await agent.post('/api/library/label').send({rule,query:'CacheExisting',l1:'B',l2:'其他通用名词',reason:'旧词库保留'}).expect(200);
    const a=await upload('increment-oct.csv','2026-10','query,qv\nＣａｃｈｅＥｘｉｓｔｉｎｇ,9\n增量甲词,3\n增量乙词,4\n');
    const b=await upload('increment-nov.csv','2026-11','query,qv\ncacheexisting,1\n增量甲词,2\n增量丙词,5\n');
    const ja=(await agent.post('/api/jobs').send({dataset:a,mode:'batch'}).expect(200)).body;
    const jb=(await agent.post('/api/jobs').send({dataset:b,mode:'all'}).expect(200)).body;
    assert.equal(ja.mode,'realtime');assert.equal(ja.model,'deepseek-flash');
    let jobA=(await db.query('SELECT * FROM jobs WHERE id=$1',[ja.id])).rows[0],jobB=(await db.query('SELECT * FROM jobs WHERE id=$1',[jb.id])).rows[0];
    assert.equal(jobA.max_queries,null);assert.equal(jobA.provider,'deepseek');
    const old=globalThis.fetch,calls=[];globalThis.fetch=async(url,options)=>{assert.equal(url,'https://api.deepseek.com/chat/completions');assert.equal(options.headers.Authorization,'Bearer test-deepseek-only');const body=JSON.parse(options.body);assert.equal(body.thinking.type,'disabled');const list=JSON.parse(body.messages[1].content);calls.push(list.map(r=>r.query));return Response.json(chatResult(list));};
    try{
      await processJob(db,jobA);jobA=(await db.query('SELECT * FROM jobs WHERE id=$1',[ja.id])).rows[0];assert.equal(jobA.processed,2);assert.equal(Number(jobA.input_tokens),17);assert.equal(Number(jobA.output_tokens),23);
      // A running job retains the provider/model snapshot even when defaults change.
      process.env.MODEL_PROVIDER='qwen';await processJob(db,jobB);await processJob(db,jobA);
      assert.deepEqual(calls,[['增量甲词','增量乙词'],['增量丙词']]);
      const before=(await db.query('SELECT count(*) n FROM jobs')).rows[0].n;
      const reused=(await agent.post('/api/jobs').send({dataset:b,mode:'all'}).expect(200)).body;
      assert.equal(reused.reused,true);assert.equal((await db.query('SELECT count(*) n FROM jobs')).rows[0].n,before);
      const items=(await agent.get(`/api/datasets/${b}/items`).expect(200)).body.rows;assert.ok(items.every(r=>r.l1));assert.equal(items.find(r=>r.query==='cacheexisting').source,'manual');
      const init=(await agent.get('/api/init')).body;assert.equal(init.modelConfig.provider,'qwen');assert.ok(!JSON.stringify(init).includes('test-deepseek-only'));
    }finally{globalThis.fetch=old;}
  });
});
test('同规则并行文件抢占同一个新词，后续任务等待词库；失败后可重新领取',async()=>{
  const upload=async name=>(await agent.post(`/api/datasets?rule=${rule}&name=${name}`).set('Content-Type','text/csv').send('query,qv\n并发唯一新词,3\n').expect(200)).body.id;
  const a=await upload('claim-a.csv'),b=await upload('claim-b.csv');
  await db.query("INSERT INTO jobs(id,dataset_id,rule_id,mode) VALUES('claim-job-a',$1,$3,'realtime'),('claim-job-b',$2,$3,'realtime')",[a,b,rule]);
  const ja=(await db.query("SELECT * FROM jobs WHERE id='claim-job-a'")).rows[0],jb=(await db.query("SELECT * FROM jobs WHERE id='claim-job-b'")).rows[0];
  assert.equal((await claimItems(db,ja)).length,1);assert.equal((await claimItems(db,jb)).length,0);
  await processJob(db,jb);const waiting=(await db.query("SELECT * FROM jobs WHERE id='claim-job-b'")).rows[0];assert.notEqual(waiting.status,'completed');assert.match(waiting.error,/等待/);
  await db.query("UPDATE jobs SET status='error' WHERE id='claim-job-a'");assert.equal((await claimItems(db,jb)).length,1);
  await agent.post('/api/library/label').send({rule,query:'并发唯一新词',l1:'B',l2:'其他通用名词',reason:'已人工入库'}).expect(200);
  await processJob(db,jb);assert.equal((await db.query("SELECT status FROM jobs WHERE id='claim-job-b'")).rows[0].status,'completed');
});
test('新平台缺少Key时不回退GPT、不创建任务，平台错误不输出密钥',async()=>{
  await withEnv({MODEL_PROVIDER:'deepseek',DEEPSEEK_API_KEY:undefined,OPENAI_API_KEY:'test-old-gpt-key'},async()=>{
    const d=(await agent.post(`/api/datasets?rule=${rule}&name=no-new-key.csv`).set('Content-Type','text/csv').send('query,qv\n新平台未配置词,3\n').expect(200)).body.id;
    const r=await agent.post('/api/jobs').send({dataset:d,mode:'all'}).expect(503);assert.match(r.body.error,/DEEPSEEK_API_KEY/);
    await assert.rejects(apiFetch('/chat/completions'),/DEEPSEEK_API_KEY/);
  });
  await withEnv({MODEL_PROVIDER:'deepseek',DEEPSEEK_API_KEY:'test-secret-redact'},async()=>{const old=globalThis.fetch;globalThis.fetch=async()=>Response.json({error:{message:'wrong test-secret-redact'}},{status:401});try{await assert.rejects(apiFetch('/chat/completions'),e=>!e.message.includes('test-secret-redact')&&e.httpStatus===401);}finally{globalThis.fetch=old;}});
});
test('Qwen折扣Batch使用chat端点与非思考JSON Schema，结果回收到共用词库',async()=>{
  await withEnv({MODEL_PROVIDER:'qwen',DASHSCOPE_API_KEY:'test-qwen-only'},async()=>{
    const d=(await agent.post(`/api/datasets?rule=${rule}&name=qwen-batch.csv`).set('Content-Type','text/csv').send('query,qv\n千问批处理新词,8\n').expect(200)).body.id;
    const id=(await agent.post('/api/jobs').send({dataset:d,mode:'batch'}).expect(200)).body.id;
    let job=(await db.query('SELECT * FROM jobs WHERE id=$1',[id])).rows[0];assert.equal(job.mode,'batch');
    const old=globalThis.fetch;globalThis.fetch=async(url,options)=>{
      assert.ok(url.startsWith('https://dashscope.aliyuncs.com/compatible-mode/v1/'));
      if(url.endsWith('/files')){const lines=(await options.body.get('file').text()).trim().split('\n').map(JSON.parse);assert.equal(lines[0].url,'/v1/chat/completions');assert.equal(lines[0].body.enable_thinking,false);assert.equal(lines[0].body.response_format.type,'json_schema');return Response.json({id:'qwen-input'});}
      if(url.includes('/batches?'))return Response.json({data:[]});
      if(url.endsWith('/batches')){assert.equal(JSON.parse(options.body).endpoint,'/v1/chat/completions');return Response.json({id:'qwen-remote',status:'validating'});}
      if(url.endsWith('/batches/qwen-remote'))return Response.json({status:'completed',output_file_id:'qwen-output'});
      if(url.endsWith('/files/qwen-output/content')){const chunk=(await db.query('SELECT * FROM batch_chunks WHERE job_id=$1',[id])).rows[0];return new Response(JSON.stringify({custom_id:chunk.custom_id,response:{status_code:200,body:{...chatResult(chunk.item_ids.map(id=>({id}))),model:'qwen4-max'}}})+'\n');}
      throw new Error('Unexpected '+url);
    };
    try{await processJob(db,job);job=(await db.query('SELECT * FROM jobs WHERE id=$1',[id])).rows[0];await processJob(db,job);const done=(await db.query('SELECT * FROM jobs WHERE id=$1',[id])).rows[0];assert.equal(done.status,'completed');assert.equal(done.processed,1);assert.equal(Number(done.input_tokens),17);assert.equal((await pendingItems(db,job)).length,0);}finally{globalThis.fetch=old;}
  });
});
