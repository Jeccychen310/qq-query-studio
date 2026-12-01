import { randomUUID } from 'node:crypto';
import { createWriteStream, openAsBlob } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { apiFetch, apiJson, requestBody, decodeResults } from './model.mjs';
import { saveLabels } from './db.mjs';

export async function pendingItems(db,job,limit=100,after=0) {
  return (await db.query(`SELECT i.row_no,i.query,i.query_key FROM items i LEFT JOIN labels l ON l.rule_id=$2 AND l.query_key=i.query_key WHERE i.dataset_id=$1 AND l.query_key IS NULL AND i.row_no>$3 ORDER BY i.row_no LIMIT $4`,[job.dataset_id,job.rule_id,after,limit])).rows;
}
async function submitBatch(db,job,prompt) {
  let fileId=job.input_file_id;
  if(!fileId) {
    await db.query('DELETE FROM batch_chunks WHERE job_id=$1',[job.id]);
    const path=join(tmpdir(),`query-studio-${randomUUID()}.jsonl`);
    const writer=createWriteStream(path,{mode:0o600}); let writerError;
    writer.on('error',e=>{writerError=e;});
    let after=0,count=0;
    try {
      for(;;){
        const page=await pendingItems(db,job,2000,after);if(!page.length)break;
        for(let p=0;p<page.length;p+=100){
          const rows=page.slice(p,p+100);const customId=`${job.id}:${count++}`;
          await db.query('INSERT INTO batch_chunks(job_id,custom_id,item_ids) VALUES($1,$2,$3::jsonb)',[job.id,customId,JSON.stringify(rows.map(r=>Number(r.row_no)))]);
          const line=JSON.stringify({custom_id:customId,method:'POST',url:'/v1/responses',body:requestBody(prompt,rows)})+'\n';
          if(writerError)throw writerError;if(!writer.write(line))await once(writer,'drain');
        }
        after=Number(page.at(-1).row_no);
        await db.query("UPDATE jobs SET lease_until=now()+interval '10 minutes' WHERE id=$1",[job.id]);
      }
      writer.end();await once(writer,'finish');
      if(count===0){await db.query("UPDATE jobs SET status='completed',lease_until=NULL,updated_at=now() WHERE id=$1",[job.id]);return;}
      const form=new FormData();form.set('purpose','batch');form.set('file',await openAsBlob(path),'queries.jsonl');
      const uploaded=await (await apiFetch('/files',{method:'POST',body:form})).json();fileId=uploaded.id;
      if(!fileId)throw new Error('批处理输入文件上传失败。');
      await db.query('UPDATE jobs SET input_file_id=$2 WHERE id=$1',[job.id,fileId]);
    }finally{writer.destroy();await unlink(path).catch(()=>{});}
  }
  // Recover a previous ambiguous submit before creating another billable batch.
  const recent=await apiJson('/batches?limit=100');
  let batch=recent.data?.find(b=>b.metadata?.query_studio_job===job.id);
  if(!batch) batch=await apiJson('/batches',{input_file_id:fileId,endpoint:'/v1/responses',completion_window:'24h',metadata:{query_studio_job:job.id}},{'Idempotency-Key':job.id});
  if(!batch.id)throw new Error('模型接口未返回批处理任务编号。');
  await db.query("UPDATE jobs SET remote_id=$2,remote_status=$3,lease_until=NULL,next_run=now()+interval '30 seconds',updated_at=now() WHERE id=$1",[job.id,batch.id,batch.status]);
}
async function importBatchFile(db,job,fileId) {
  const response=await apiFetch(`/files/${encodeURIComponent(fileId)}/content`);
  const lines=createInterface({input:Readable.fromWeb(response.body),crlfDelay:Infinity});
  let n=0;
  for await(const line of lines){
    if(!line.trim())continue;
    const out=JSON.parse(line);
    const manifest=(await db.query('SELECT * FROM batch_chunks WHERE job_id=$1 AND custom_id=$2',[job.id,out.custom_id])).rows[0];
    if(!manifest)throw new Error('批处理结果包含未知请求编号。');
    if(manifest.status==='completed'||manifest.status==='failed')continue;
    try {
      if(out.error||out.response?.status_code!==200)throw new Error(out.error?.message||`请求失败：${out.response?.status_code}`);
      const items=(await db.query('SELECT row_no,query,query_key FROM items WHERE dataset_id=$1 AND row_no=ANY($2::integer[])',[job.dataset_id,manifest.item_ids])).rows;
      if(items.length!==manifest.item_ids.length)throw new Error('原始词条与批处理清单不一致。');
      const labels=decodeResults(out.response.body,items);const usage=out.response.body.usage||{};
      await db.transaction(async tx=>{await saveLabels(tx,job.rule_id,labels);await tx.query("UPDATE batch_chunks SET status='completed',processed=$3,input_tokens=$4,output_tokens=$5 WHERE job_id=$1 AND custom_id=$2",[job.id,out.custom_id,labels.length,usage.input_tokens||0,usage.output_tokens||0]);});
    }catch(e){await db.query("UPDATE batch_chunks SET status='failed',error=$3 WHERE job_id=$1 AND custom_id=$2",[job.id,out.custom_id,e.message.slice(0,500)]);}
    if(++n%20===0)await db.query("UPDATE jobs SET lease_until=now()+interval '10 minutes',updated_at=now() WHERE id=$1",[job.id]);
  }
}
export async function processJob(db,job) {
  const rule=(await db.query('SELECT prompt FROM rules WHERE id=$1',[job.rule_id])).rows[0];
  if(!rule)throw new Error('规则版本不存在。');
  if(job.mode==='batch') {
    if(!job.remote_id){await submitBatch(db,job,rule.prompt);return;}
    const batch=await apiJson(`/batches/${encodeURIComponent(job.remote_id)}`);
    const terminal=['completed','failed','expired','cancelled'].includes(batch.status);
    if(!terminal){await db.query("UPDATE jobs SET remote_status=$2,lease_until=NULL,next_run=now()+interval '30 seconds',updated_at=now() WHERE id=$1",[job.id,batch.status]);return;}
    if(batch.output_file_id)await importBatchFile(db,job,batch.output_file_id);
    if(batch.error_file_id)await importBatchFile(db,job,batch.error_file_id);
    const stats=(await db.query("SELECT COALESCE(sum(processed),0) processed,COALESCE(sum(input_tokens),0) input_tokens,COALESCE(sum(output_tokens),0) output_tokens,count(*) FILTER(WHERE status<>'completed') failed FROM batch_chunks WHERE job_id=$1",[job.id])).rows[0];
    const errors=Number(stats.failed);
    const error=errors?`${errors} 个批次未完成，可创建新任务仅重试未标注词。${batch.errors?.data?.[0]?.message||''}`:null;
    await db.query('UPDATE jobs SET status=$2,remote_status=$3,processed=$4,input_tokens=$5,output_tokens=$6,error=$7,lease_until=NULL,updated_at=now() WHERE id=$1',[job.id,batch.status==='cancelled'?'cancelled':errors||batch.status!=='completed'?'error':'completed',batch.status,stats.processed,stats.input_tokens,stats.output_tokens,error|| (batch.status!=='completed'?`批处理状态：${batch.status}`:null)]);
    return;
  }
  const remaining=job.max_queries?Number(job.max_queries)-Number(job.processed):100;
  const items=remaining>0?await pendingItems(db,job,Math.min(100,remaining)):[];
  if(!items.length){await db.query("UPDATE jobs SET status='completed',lease_until=NULL,updated_at=now() WHERE id=$1",[job.id]);return;}
  const response=await apiJson('/responses',requestBody(rule.prompt,items),{'Idempotency-Key':`${job.id}:${job.processed}`});
  const labels=decodeResults(response,items);
  await db.transaction(async tx=>{
    await saveLabels(tx,job.rule_id,labels);
    await tx.query("UPDATE jobs SET processed=processed+$2,input_tokens=input_tokens+$3,output_tokens=output_tokens+$4,lease_until=NULL,next_run=now()+interval '1 second',updated_at=now() WHERE id=$1",[job.id,items.length,response.usage?.input_tokens||0,response.usage?.output_tokens||0]);
  });
}
export function startWorker(db) {
  let busy=false,stopped=false;
  async function tick(){
    if(busy||stopped)return;busy=true;
    let job;
    try {
      job=await db.transaction(async tx=>{
        const selected=(await tx.query("SELECT * FROM jobs WHERE status IN ('queued','running','cancelling') AND next_run<=now() AND (lease_until IS NULL OR lease_until<now()) ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED")).rows[0];
        if(!selected)return null;
        await tx.query("UPDATE jobs SET status=CASE WHEN status='queued' THEN 'running' ELSE status END,lease_until=now()+interval '10 minutes',updated_at=now() WHERE id=$1",[selected.id]);return selected;
      });
      if(job)await processJob(db,job);
    }catch(e){if(job)await db.query("UPDATE jobs SET status='error',error=$2,lease_until=NULL,updated_at=now() WHERE id=$1",[job.id,String(e.message).slice(0,700)]).catch(()=>{});console.error('Job error:',e.message);}
    finally{busy=false;}
  }
  const timer=setInterval(tick,1500);timer.unref();tick();return ()=>{stopped=true;clearInterval(timer);};
}
