import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {openDatabase} from '../server/db.mjs';
import {createApp} from '../server/app.mjs';
import {processStudioJob,studioPending} from '../server/studio.mjs';
import {decodeStudioBatch} from '../server/studio-decoder.mjs';
import {FIELDS} from '../server/prompt-trials.mjs';
const head=FIELDS.join('\t');
const input=q=>({query:q,search_qv:100,search_uv:60,active_days:20,click_rate:0.5});
test('未知子类、漏词、重复词和缺列逐词转人工，正常词不受影响',()=>{
 const inputs=['正常词','新黑话','漏词','重复词','缺列'].map(input);
 const text=[head,'正常词\tN\tN\tN\tB\t\t日常词\thigh','新黑话\tY\t新实体\tN\tA8\t模型自创子类\t模型推断\thigh','重复词\tN\tN\tN\tB\t\t词语\thigh','重复词\tN\tN\tN\tC\t\t昵称\tlow','缺列\tN'].join('\n');
 const result=decodeStudioBatch(text,inputs);assert.equal(result.labels.length,5);assert.equal(result.review_count,4);assert.equal(result.labels[0].category,'B');assert.equal(result.labels[0].needs_review,false);
 assert.match(result.labels[1].review_reason,/模型自创子类/);assert.equal(result.labels[1].model_result.category_l2,'模型自创子类');assert.equal(result.labels[1].category,'E');assert.match(result.labels[2].review_reason,/漏返回/);assert.match(result.labels[3].review_reason,/重复/);assert.match(result.labels[4].review_reason,/8列/);
 assert.throws(()=>decodeStudioBatch('这不是TSV输出',inputs),/整批输出无法对应/);
});
async function fixture(count=2){
 process.env.TEST_DATABASE='1';process.env.MODEL_PROVIDER='deepseek';process.env.DEEPSEEK_API_KEY='test-key';
 const db=await openDatabase(),a=request.agent(createApp(db));await a.post('/api/login').send({password:'local-demo'});await a.post('/api/v2/activate').send({});
 const body='query\tsearch_qv\tsearch_uv\tactive_days\tclick_rate\n'+Array.from({length:count},(_,i)=>`测试词${i}\t${1000-i}\t60\t20\t0.5`).join('\n');
 await a.post('/api/v2/import?month=2026-11').set('Content-Type','text/tab-separated-values').send(body).expect(202);
 for(let i=0;i<100;i++){if((await a.get('/api/v2/overview')).body.files.every(f=>f.state==='ready'))break;await new Promise(r=>setTimeout(r,10));}
 const created=await a.post('/api/v2/jobs').send({mode:'all'}).expect(200);
 return {db,a,id:created.body.id,job:async()=>(await db.query('SELECT * FROM studio_jobs WHERE id=$1',[created.body.id])).rows[0]};
}
function responseFor(options,invalid=false){const rows=JSON.parse(options.body).messages[1].content.split('\n').slice(1).map(s=>s.split('\t')[0]);return Response.json({model:'deepseek-flash',usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:[head,...rows.map((q,i)=>invalid&&i===0?[q,'Y','实体','N','A8','未定义子类','推断','high'].join('\t'):[q,'N','N','N','B','','通用词','high'].join('\t'))].join('\n')}}]});}
const cleanup=async db=>{delete process.env.TEST_DATABASE;delete process.env.MODEL_PROVIDER;delete process.env.DEEPSEEK_API_KEY;await db.close();};
test('坏词入库待处理后继续后续批次，人工确认清除待处理原因且不再次调用模型',async()=>{
 const {db,a,job}=await fixture(103),old=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,options)=>responseFor(options,++calls===1);
 try{
  await processStudioJob(db,await job());let j=await job();assert.equal(j.processed,100);assert.equal(j.review_count,1);assert.equal((await studioPending(db,j)).length,3);
  const review=(await a.get('/api/v2/library?review=1')).body;assert.equal(review.total,1);const r=review.rows[0];assert.match(r.review_reason,/未定义子类/);assert.equal(r.raw_label.category_l2,'未定义子类');
  const detail=(await a.get('/api/v2/label/'+r.query_key).expect(200)).body;assert.equal(detail.review_reason,r.review_reason);const monthRows=(await a.get('/api/v2/items?category=E')).body.rows;assert.equal(monthRows[0].review_reason,r.review_reason);
  await processStudioJob(db,j);await processStudioJob(db,await job());j=await job();assert.equal(j.processed,103);assert.equal(j.status,'completed');assert.equal(calls,2);assert.equal(j.input_tokens,200);assert.equal(Number((await db.query("SELECT count(*) n FROM studio_batches WHERE state='applied'")).rows[0].n),2);
  await a.post('/api/v2/label').send({query:r.query,is_slang:'N',entity:'N',is_variant:'N',category:'B',category_l2:'',meaning:'人工确认词语',confidence:'high'}).expect(200);
  assert.equal((await a.get('/api/v2/library?review=1')).body.total,0);const revised=(await a.get('/api/v2/library?q='+encodeURIComponent(r.query))).body.rows[0];assert.equal(revised.review_reason,'');assert.equal(revised.source,'manual');assert.equal(calls,2);
 }finally{globalThis.fetch=old;await cleanup(db);}
});
test('收到模型响应后数据库写入中断，继续时本地重放不重复计费或累计tokens',async()=>{
 const {db,a,id,job}=await fixture(),old=globalThis.fetch;let calls=0;const originalTx=db.transaction;let txCalls=0;
 globalThis.fetch=async(url,opt)=>{calls++;return responseFor(opt);};
 try{
  db.transaction=async fn=>{if(++txCalls===2)throw new Error('模拟响应已保存后的入库中断');return originalTx(fn);};
  await assert.rejects(processStudioJob(db,await job()),/入库中断/);db.transaction=originalTx;
  assert.equal((await job()).processed,0);assert.equal((await job()).input_tokens,100);assert.equal((await db.query('SELECT state FROM studio_batches')).rows[0].state,'received');
  await db.query("UPDATE studio_jobs SET status='error',error='模拟停止' WHERE id=$1",[id]);
  await a.post('/api/v2/jobs/'+id+'/action').send({action:'resume'}).expect(200);const resumed=await job();assert.equal(resumed.status,'queued');assert.equal(resumed.last_error,'模拟停止');assert.equal(resumed.resume_count,1);
  await processStudioJob(db,resumed);assert.equal(calls,1);assert.equal((await job()).processed,2);assert.equal((await job()).input_tokens,100);
  const o=(await a.get('/api/v2/overview')).body;assert.equal(o.jobs[0].last_error,'模拟停止');assert.equal(o.jobs[0].resume_count,1);
 }finally{db.transaction=originalTx;globalThis.fetch=old;await cleanup(db);}
});
test('整批无法识别时原因及响应被保留，恢复保留既有进度并只重新请求未入库词',async()=>{
 const {db,a,id,job}=await fixture(),old=globalThis.fetch;let calls=0;
 try{
  globalThis.fetch=async()=>{calls++;return Response.json({usage:{prompt_tokens:80,completion_tokens:10},choices:[{finish_reason:'stop',message:{content:'不符合输入格式的响应'}}]});};
  await assert.rejects(processStudioJob(db,await job()),/整批输出无法对应/);
  const saved=(await db.query('SELECT * FROM studio_batches')).rows[0];assert.equal(saved.state,'decode_error');assert.equal(saved.response.choices[0].message.content,'不符合输入格式的响应');
  await db.query("UPDATE studio_jobs SET status='error',error=$2 WHERE id=$1",[id,saved.error]);await a.post('/api/v2/jobs/'+id+'/action').send({action:'resume'}).expect(200);
  globalThis.fetch=async(url,opt)=>{calls++;return responseFor(opt);};await processStudioJob(db,await job());assert.equal(calls,2);assert.equal((await job()).processed,2);assert.equal((await job()).input_tokens,180);assert.equal(Number((await db.query('SELECT count(*) n FROM studio_batches')).rows[0].n),2);
 }finally{globalThis.fetch=old;await cleanup(db);}
});
