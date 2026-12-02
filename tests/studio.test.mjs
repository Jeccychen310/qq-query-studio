import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {openDatabase} from '../server/db.mjs';
import {createApp} from '../server/app.mjs';
import {parseStudioFile,processStudioJob,studioPending,saveStudioLabels} from '../server/studio.mjs';
import {FIELDS} from '../server/prompt-trials.mjs';
const header='query\tsearch_qv\tsearch_uv\tactive_days\tclick_rate\n';
test('月度天数按真实月份校验，原始变体、QV和UV均保留',()=>{
 const d=parseStudioFile(header+'QQ邮箱\t100\t80\t30\t0.5\nqq邮箱\t20\t15\t3\t0.1','2026-09');assert.equal(d.input_rows,2);assert.equal(d.unique_words,1);assert.equal(d.total_qv,120);assert.deepEqual(d.items.map(r=>r.active_days),[30,3]);
 assert.throws(()=>parseStudioFile(header+'词\t1\t1\t31\t0','2026-09'),/天数/);assert.throws(()=>parseStudioFile(header+'词\t1\t1\t\t0','2026-09'),/缺少active_days/);
});
test('旧工作区可恢复归档，三月原始输入与共享词库隔离，重复文件幂等',async()=>{
 process.env.TEST_DATABASE='1';const db=await openDatabase(),app=createApp(db),a=request.agent(app);
 try{
  await request(app).get('/api/v2/overview').expect(401);await a.post('/api/login').send({password:'local-demo'}).expect(200);
  const old=(await a.get('/api/init')).body;await a.post('/api/v2/activate').send({}).expect(200);await a.get('/api/init').expect(410);assert.equal((await db.query('SELECT count(*) n FROM rules')).rows[0].n,old.rules.length);
  const files=[['2026-09','天气\t100\t50\t30\t0.4\n苹果\t20\t10\t3\t0.2'],['2026-10','天气\t200\t70\t31\t0.5\n苹果\t30\t12\t8\t0.1\nQQ邮箱\t70\t40\t25\t0.5'],['2026-11','天气\t150\t60\t30\t0.3\nqq邮箱\t80\t30\t22\t0.6']];
  for(const [month,body] of files){await a.post('/api/v2/import?month='+month+'&name=query_'+month+'.tsv').set('Content-Type','text/tab-separated-values').send(header+body).expect(202);}
  let o;for(let i=0;i<100;i++){o=(await a.get('/api/v2/overview')).body;if(o.files.every(f=>f.state==='ready'))break;await new Promise(r=>setTimeout(r,10));}
  assert.equal(o.files.length,3);assert.equal(o.files.reduce((n,f)=>n+f.input_rows,0),7);assert.equal(o.counts.total,3);assert.equal(o.counts.pending,2);assert.equal(o.library.total,1);assert.equal(o.files.reduce((n,f)=>n+Number(f.total_qv),0),650);
  const duplicate=await a.post('/api/v2/import?month=2026-09').set('Content-Type','text/tab-separated-values').send(header+files[0][1]).expect(200);assert.equal(duplicate.body.reused,true);
  await a.post('/api/v2/import?month=2026-09').set('Content-Type','text/tab-separated-values').send(header+'新词\t1\t1\t1\t0').expect(400);
  const rows=(await a.get('/api/v2/items?month=2026-10')).body.rows;assert.equal(rows.find(r=>r.query==='天气').active_days,31);assert.equal(Number(rows.find(r=>r.query==='苹果').search_uv),12);
  await a.post('/api/v2/restore').send({}).expect(200);await a.get('/api/init').expect(200);assert.equal(Number((await db.query('SELECT count(*) n FROM studio_items')).rows[0].n),7);
 }finally{delete process.env.TEST_DATABASE;await db.close();}
});
test('三月同词只向DeepSeek发送一次，使用完整月度证据，原子入库后跳过；人工标签优先',async()=>{
 process.env.TEST_DATABASE='1';process.env.MODEL_PROVIDER='deepseek';process.env.DEEPSEEK_API_KEY='test-key';const db=await openDatabase(),a=request.agent(createApp(db)),oldFetch=globalThis.fetch;let calls=0;
 try{
  await a.post('/api/login').send({password:'local-demo'});await a.post('/api/v2/activate').send({});
  for(const month of ['2026-09','2026-10','2026-11'])await a.post('/api/v2/import?month='+month).set('Content-Type','text/tab-separated-values').send(header+'苹果\t100\t60\t20\t0.3\nQQ邮箱\t200\t80\t22\t0.5').expect(202);
  for(let i=0;i<100;i++){if((await a.get('/api/v2/overview')).body.files.every(f=>f.state==='ready'))break;await new Promise(r=>setTimeout(r,10));}
  const created=await a.post('/api/v2/jobs').send({mode:'trial'}).expect(200);const job=(await db.query('SELECT * FROM studio_jobs WHERE id=$1',[created.body.id])).rows[0];
  await a.post('/api/v2/jobs').send({mode:'trial'}).expect(400);
  const rows=await studioPending(db,job);assert.equal(rows.length,2);
  globalThis.fetch=async(url,opt)=>{calls++;const body=JSON.parse(opt.body);assert.match(body.messages[1].content,/active_days/);assert.match(body.messages[1].content,/苹果\t100\t60\t20\t0.3/);return Response.json({model:'deepseek-flash',usage:{prompt_tokens:500,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:FIELDS.join('\t')+'\n'+rows.map(r=>[r.query,'N','N','N',r.query==='苹果'?'B':'A1','','明确含义','high'].join('\t')).join('\n')}}]});};
  await processStudioJob(db,job);assert.equal(calls,1);assert.equal((await studioPending(db,job)).length,0);const reuse=await a.post('/api/v2/jobs').send({mode:'all'}).expect(200);assert.equal(reuse.body.reused,true);
  const o=(await a.get('/api/v2/overview')).body;assert.equal(o.library.total,2);assert.equal(o.counts.pending,0);assert.ok(o.files.every(f=>f.tagged_words===2));
  await a.post('/api/v2/label').send({query:'苹果',is_slang:'N',entity:'N',is_variant:'N',category:'B',category_l2:'',meaning:'人工确认水果',confidence:'high'}).expect(200);
  await saveStudioLabels(db,[{query:'苹果',is_slang:'N',entity:'N',is_variant:'N',category:'A7',category_l2:'',meaning:'错误覆盖',confidence:'high',needs_review:false}],{source:'ai',model:'deepseek-flash',prompt:'x'});
  const lib=(await a.get('/api/v2/library?q=苹果')).body.rows[0];assert.equal(lib.source,'manual');assert.equal(lib.meaning,'人工确认水果');
 }finally{globalThis.fetch=oldFetch;delete process.env.TEST_DATABASE;delete process.env.MODEL_PROVIDER;delete process.env.DEEPSEEK_API_KEY;await db.close();}
});
