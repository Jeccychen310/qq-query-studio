import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { DEFAULT_PROMPT } from './prompt.mjs';
import { keyOf } from './taxonomy.mjs';
import { ensureStudio } from './studio.mjs';
export const schema = `
CREATE TABLE IF NOT EXISTS rules (id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS datasets (id TEXT PRIMARY KEY, name TEXT NOT NULL, rule_id TEXT NOT NULL REFERENCES rules(id), state TEXT NOT NULL DEFAULT 'uploading', reference_qv BIGINT, input_rows INTEGER DEFAULT 0, unique_rows INTEGER DEFAULT 0, total_qv BIGINT DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now(), error TEXT);
ALTER TABLE datasets ADD COLUMN IF NOT EXISTS data_month TEXT;
CREATE INDEX IF NOT EXISTS datasets_month ON datasets(data_month,rule_id) WHERE state='ready';
CREATE TABLE IF NOT EXISTS items (dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE, query_key TEXT NOT NULL, row_no INTEGER NOT NULL, query TEXT NOT NULL, qv BIGINT NOT NULL, uv BIGINT, clk BIGINT, click_uv BIGINT, anomaly BOOLEAN NOT NULL DEFAULT false, PRIMARY KEY(dataset_id,query_key));
CREATE UNIQUE INDEX IF NOT EXISTS items_row ON items(dataset_id,row_no);
CREATE INDEX IF NOT EXISTS items_qv ON items(dataset_id,qv DESC);
CREATE TABLE IF NOT EXISTS labels (rule_id TEXT NOT NULL REFERENCES rules(id), query_key TEXT NOT NULL, query TEXT NOT NULL, l1 TEXT NOT NULL, l2 TEXT NOT NULL, risk_label TEXT NOT NULL DEFAULT '', needs_review BOOLEAN NOT NULL DEFAULT false, reason TEXT NOT NULL DEFAULT '', source TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(rule_id,query_key));
CREATE INDEX IF NOT EXISTS labels_review ON labels(rule_id,needs_review);
CREATE TABLE IF NOT EXISTS label_history (id BIGSERIAL PRIMARY KEY, rule_id TEXT NOT NULL, query_key TEXT NOT NULL, before_label JSONB, after_label JSONB NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE, rule_id TEXT NOT NULL REFERENCES rules(id), mode TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', max_queries INTEGER, processed INTEGER NOT NULL DEFAULT 0, input_tokens BIGINT NOT NULL DEFAULT 0, output_tokens BIGINT NOT NULL DEFAULT 0, input_file_id TEXT, remote_id TEXT, remote_status TEXT, error TEXT, lease_until TIMESTAMPTZ, next_run TIMESTAMPTZ DEFAULT now(), created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now());
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'openai';
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS api_base TEXT;
CREATE TABLE IF NOT EXISTS label_claims (rule_id TEXT NOT NULL REFERENCES rules(id), query_key TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, created_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(rule_id,query_key));
CREATE INDEX IF NOT EXISTS label_claims_job ON label_claims(job_id);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_job ON jobs(dataset_id) WHERE status IN ('queued','running','paused','cancelling');
CREATE TABLE IF NOT EXISTS batch_chunks (job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, custom_id TEXT NOT NULL, item_ids JSONB NOT NULL, status TEXT DEFAULT 'pending', error TEXT, input_tokens BIGINT DEFAULT 0, output_tokens BIGINT DEFAULT 0, processed INTEGER DEFAULT 0, PRIMARY KEY(job_id,custom_id));
`;
export function ruleId(prompt) { return createHash('sha256').update('taxonomy-v1\n'+prompt).digest('hex').slice(0,16); }
export async function openDatabase(url = process.env.DATABASE_URL) {
  let db;
  if (url) {
    const { Pool } = await import('pg');
    const pool = new Pool({ connectionString: url, max: 8, connectionTimeoutMillis: 10000 });
    pool.on('error',err=>console.error('Idle database connection error:',err.code||'unknown')); // pg removes failed idle clients; keep HTTP process alive for recovery.
    db = {query:(...a)=>pool.query(...a), close:()=>pool.end(), transaction:async fn=>{ const c=await pool.connect();try{await c.query('BEGIN');const result=await fn(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}};
  } else {
    if (process.env.NODE_ENV === 'production') throw new Error('生产环境必须配置 DATABASE_URL，不能使用临时文件保存词库。');
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = process.env.TEST_DATABASE ? undefined : 'work/local-db';
    if(dir) await mkdir('work',{recursive:true});
    const p = new PGlite(dir); await p.waitReady;
    db = {query:(...a)=>p.query(...a),close:()=>p.close(),transaction:fn=>p.transaction(fn)};
  }
  for(const statement of schema.split(';').map(s=>s.trim()).filter(Boolean)) await db.query(statement);
  await db.query('INSERT INTO rules(id,name,prompt) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[ruleId(DEFAULT_PROMPT),'QQ 搜索分类 · v1',DEFAULT_PROMPT]);
  await ensureStudio(db);
  return db;
}
export async function saveLabels(db, rule, values, overwrite = false) {
  if(!values.length) return 0;
  const sql = `INSERT INTO labels(rule_id,query_key,query,l1,l2,risk_label,needs_review,reason,source,model)
  SELECT $1, x.query_key,x.query,x.l1,x.l2,COALESCE(x.risk_label,''),COALESCE(x.needs_review,false),COALESCE(x.reason,''),x.source,COALESCE(x.model,'') FROM jsonb_to_recordset($2::jsonb) AS x(query_key TEXT,query TEXT,l1 TEXT,l2 TEXT,risk_label TEXT,needs_review BOOLEAN,reason TEXT,source TEXT,model TEXT)
  ON CONFLICT(rule_id,query_key) ${overwrite ? 'DO UPDATE SET l1=EXCLUDED.l1,l2=EXCLUDED.l2,risk_label=EXCLUDED.risk_label,needs_review=EXCLUDED.needs_review,reason=EXCLUDED.reason,source=EXCLUDED.source,model=EXCLUDED.model,updated_at=now()' : 'DO NOTHING'} RETURNING query_key`;
  const result = await db.query(sql,[rule,JSON.stringify(values.map(r=>({...r,query_key:keyOf(r.query)})))]); return result.rows.length;
}
