import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {trialInput,decodeTrial,FIELDS} from '../server/prompt-trials.mjs';
import {openDatabase} from '../server/db.mjs';
import {createApp} from '../server/app.mjs';
const prompt='分类规则 '.repeat(80),tsv='query\tsearch_qv\tsearch_uv\tactive_days\tclick_rate\tstratum\nLK美化\t400\t100\tNA\t0.4\t黑话边界\n';
test('8列严格校验、原词对应与缺失证据降级均保留原始判断',()=>{
  const {rows}=trialInput(prompt,tsv);assert.equal(rows[0].active_days,null);
  const raw=FIELDS.join('\t')+'\nLK美化\tY\tLK美化\tN\tA8\t游戏外挂/皮肤资源\t待确认\tmedium';
  const result=decodeTrial(raw,rows)[0];assert.equal(result.is_slang,'?');assert.equal(result.category,'E');assert.equal(result.model_result.category,'A8');assert.equal(result.needs_review,true);
  const known=decodeTrial(raw,[{...rows[0],active_days:5}])[0];assert.equal(known.category,'A8');
  assert.throws(()=>decodeTrial(raw.replace('LK美化\tY','其他词\tY'),rows),/未知/);
  assert.throws(()=>decodeTrial(raw.replace('\tmedium',''),rows),/8列/);
  assert.throws(()=>trialInput(prompt,tsv+'lk美化\t1\t1\t\t0\t重复'),/重复/);
});
test('试跑认证、证据传入、幂等复用与隔离正式词库',async()=>{
  process.env.TEST_DATABASE='1';process.env.MODEL_PROVIDER='deepseek';process.env.DEEPSEEK_API_KEY='test-key';
  const db=await openDatabase(),app=createApp(db),agent=request.agent(app);const oldFetch=globalThis.fetch;let calls=0,body;
  globalThis.fetch=async(url,options)=>{calls++;body=JSON.parse(options.body);return Response.json({model:'deepseek-flash',choices:[{finish_reason:'stop',message:{content:FIELDS.join('\t')+'\nLK美化\t?\tN\tN\tE\t\t待确认\tlow'}}],usage:{prompt_tokens:100,completion_tokens:20}});};
  try{
    await request(app).get('/api/prompt-trials').expect(401);await agent.post('/api/login').send({password:'local-demo'}).expect(200);
    const first=await agent.post('/api/prompt-trials').send({prompt,tsv}).expect(202);assert.equal(first.body.reused,false);
    let run;for(let i=0;i<40;i++){run=(await agent.get('/api/prompt-trials/'+first.body.id).expect(200)).body;if(run.status!=='running')break;await new Promise(r=>setTimeout(r,10));}
    assert.equal(run.status,'completed');assert.equal(run.summary.count,1);assert.equal(run.summary.review,1);assert.equal(run.input_tokens,100);assert.match(body.messages[1].content,/LK美化\t400\t100\tNA\t0.4/);assert.equal(body.temperature,0);
    const second=await agent.post('/api/prompt-trials').send({prompt,tsv}).expect(200);assert.equal(second.body.id,first.body.id);assert.equal(second.body.reused,true);assert.equal(calls,1);
    assert.equal(Number((await db.query('SELECT count(*) n FROM labels')).rows[0].n),0);
  }finally{globalThis.fetch=oldFetch;delete process.env.TEST_DATABASE;delete process.env.MODEL_PROVIDER;delete process.env.DEEPSEEK_API_KEY;await db.close();}
});
