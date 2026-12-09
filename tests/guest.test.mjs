import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {openDatabase} from '../server/db.mjs';
import {createApp} from '../server/app.mjs';
import {keyOf} from '../server/taxonomy.mjs';

test('guest shares the studio with a limited public projection; the session protects full records',async()=>{
  process.env.TEST_DATABASE='1';
  const db=await openDatabase();
  try{
    const app=createApp(db,{password:'guest-test-member'}),visitor=request(app),member=request.agent(app);
    await member.post('/api/login').send({password:'guest-test-member'}).expect(200);
    await member.post('/api/v2/activate').send({}).expect(200);
    await db.query("INSERT INTO studio_files(id,month,name,fingerprint,state,input_rows,unique_words,total_qv) VALUES ('f','2026-10','private-filename','x','ready',2,2,988888)");
    for(const [index,word,qv] of [[1,'天气',765432],[2,'private-history-word',223456]]) {
      await db.query('INSERT INTO studio_items(file_id,row_no,query_key,query,search_qv,search_uv,active_days,click_rate) VALUES ($1,$2,$3,$4,$5,123456,17,0.12345)',['f',index,keyOf(word),word,qv]);
    }
    await visitor.post('/api/login').send({password:'incorrect'}).expect(401);
    const endpoints=['/overview','/items','/review/words','/review/insights','/v24/risks/summary','/distribution','/distribution/trend','/state'];
    for(const url of endpoints){
      const r=await visitor.get('/api/guest'+url).expect(200);
      assert.doesNotMatch(r.text,/private-history-word|private-filename|765432|223456|123456|0\.12345|988888/);
    }
    const items=await visitor.get('/api/guest/items?month=2026-10&q=天气').expect(200);
    assert.deepEqual(items.body.rows.map(r=>r.query),['天气']);
    assert.equal((await visitor.get('/api/guest/items?month=2026-09').expect(200)).body.total,0);
    const trend=(await visitor.get('/api/guest/distribution/trend')).body;
    assert.deepEqual(trend.series,[{month:'2026-10',category:'pending',qvBand:'主要',uvBand:'主要'}]);
    for(const path of ['/api/v2/items','/api/v2/export','/api/v2/state']) await visitor.get(path).expect(401);
    await visitor.post('/api/v2/jobs').send({mode:'trial'}).expect(401);
    await visitor.post('/api/guest/label').send({}).expect(403);
    await visitor.get('/api/guest/export').expect(403);
    const full=await member.get('/api/v2/items').expect(200);
    assert.equal(Number(full.body.rows.find(r=>r.query==='天气').search_qv),765432);
    await member.post('/api/logout').expect(200);
    await member.get('/api/v2/items').expect(401);
  } finally {await db.close();delete process.env.TEST_DATABASE;}
});
