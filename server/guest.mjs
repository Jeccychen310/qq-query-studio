import express from 'express';
import {keyOf} from './taxonomy.mjs';
import {CATEGORY_NAMES, CATEGORY_RULES, INTERESTS, RISK_LEVELS, V24_PROMPT} from '../public/taxonomy-v24.js';
import {currentLabel, matchesRisk, riskSummary} from './v24.mjs';
import {REASONS, FEATURES, featuresOf, reasonsOf, reviewFilters, reviewInsights} from './review.mjs';

// Only these public, generic terms may appear in the anonymous word list.
// Display text always comes from this list, never from an uploaded query or model response.
const terms = new Map(('天气 QQ天气 QQ邮箱 邮箱 QQ农场 宠物 游戏 游戏攻略 王者荣耀 和平精英 动漫 漫画 小说 音乐 摄影 画画 羽毛球 旅行 美食 交友 搭子 北京 上海 广州 深圳 杭州 壁纸 表情包 图片 视频 文档 学习资料 浏览器 翻译 苹果 牛奶 小猫 公园 跑步 篮球 舞蹈 手工 吉他 古诗 动画 头像 地图 公交 电影 电影票 歌词 乐谱 新闻 天气预报 图书馆 自习室 成都 武汉 西安 苏州'.split(' ')).map(term => [keyOf(term), term]));
const knownCategory = value => Object.hasOwn(CATEGORY_NAMES, value) ? value : 'pending';
const band = value => value >= 0.25 ? '主要' : value >= 0.10 ? '较多' : value >= 0.03 ? '适中' : '较少';
const cleanMonth = month => /^20\d\d-(0[1-9]|1[0-2])$/.test(month);

// Neither query selects private text, source filenames, prompts, evidence, or raw model output.
async function snapshot(db) {
  const volumes = (await db.query(`
    WITH monthly AS (
      SELECT f.month, COALESCE(l.category,'pending') category, SUM(i.search_qv) qv, SUM(i.search_uv) uv
      FROM studio_files f JOIN studio_items i ON i.file_id=f.id
      LEFT JOIN studio_labels l ON l.query_key=i.query_key AND ${currentLabel()}
      WHERE f.state='ready' GROUP BY f.month,l.category
    )
    SELECT month,category,qv,uv FROM monthly
    UNION ALL SELECT '',category,SUM(qv),SUM(uv) FROM monthly GROUP BY category
  `)).rows;
  const groups = new Map();
  for (const r of volumes) {
    if (r.month && !cleanMonth(r.month)) continue;
    if (!groups.has(r.month)) groups.set(r.month, new Map());
    const bucket = groups.get(r.month), code = knownCategory(r.category);
    const pair = bucket.get(code) || {qv:0, uv:0};
    pair.qv += Number(r.qv); pair.uv += Number(r.uv); bucket.set(code,pair);
  }
  const distribution = {};
  for (const [month, bucket] of groups) {
    const total = [...bucket.values()].reduce((sum, pair) => ({qv:sum.qv+pair.qv,uv:sum.uv+pair.uv}),{qv:0,uv:0});
    distribution[month] = [...bucket].sort((a,b) => b[1].qv-a[1].qv).map(([category,pair]) => ({
      category, qvBand: total.qv ? band(pair.qv/total.qv) : '无数据', uvBand: total.uv ? band(pair.uv/total.uv) : '无数据'
    }));
  }
  const months = [...groups.keys()].filter(Boolean).sort();
  const records = (await db.query(`
    SELECT i.query_key, array_agg(DISTINCT f.month ORDER BY f.month) months, l.category, l.category_l2,
           l.needs_review,l.risk_assessed,l.risk_review,l.confidence,l.is_slang,
           ARRAY(SELECT DISTINCT concat(r->>'risk_code',':',r->>'risk_status',':',r->>'risk_level')
                 FROM jsonb_array_elements(COALESCE(l.risks,'[]'::jsonb)) r
                 WHERE COALESCE(r->>'review_status','') <> '人工排除') risk_codes
    FROM studio_items i JOIN studio_files f ON i.file_id=f.id AND f.state='ready'
    LEFT JOIN studio_labels l ON i.query_key=l.query_key AND ${currentLabel()}
    WHERE i.query_key=ANY($1::text[])
    GROUP BY i.query_key,l.query_key
    ORDER BY i.query_key
  `,[[...terms.keys()]])).rows;
  const words = records.map(r => {
    const category=knownCategory(r.category);
    const risks = (r.risk_codes||[]).map(value=>value.split(':')).filter(([c,s,l])=>
      ['R1','R2'].includes(c) && ['confirmed','suspected'].includes(s) && Object.hasOwn(RISK_LEVELS,l)
    ).map(([risk_code,risk_status,risk_level])=>({risk_code,risk_status,risk_level,risk_subtype:'',risk_reason:'',review_status:'',review_priority:'normal'}));
    return {query_key:r.query_key, query:terms.get(r.query_key), months:r.months.filter(cleanMonth), category:category==='pending'?null:category,
      category_l2:INTERESTS.includes(r.category_l2)?r.category_l2:'', needs_review:!!r.needs_review,
      risk_assessed:!!r.risk_assessed,risk_review:!!r.risk_review,risks,
      confidence:['high','medium','low'].includes(r.confidence)?r.confidence:'',is_slang:['Y','N','?'].includes(r.is_slang)?r.is_slang:'',
      meaning:CATEGORY_RULES[category]||'',source:'public',rule_version:'',evidence:{},qv:null};
  }).sort((a,b)=>a.query.localeCompare(b.query,'zh-CN'));
  return {months,distribution,words};
}

export function guestRoutes(db) {
  const router=express.Router();
  let value, expires=0, pending;
  async function read() {
    if (value && Date.now()<expires) return value;
    if (!pending) pending=snapshot(db).then(data=>{value=data;expires=Date.now()+300000;return data;}).finally(()=>{pending=null;});
    return pending;
  }
  const page=(rows,q)=>{const offset=Math.max(0,Math.trunc(Number(q.offset)||0));return {rows:rows.slice(offset,offset+50),total:rows.length};};
  const scope=(s,q)=>s.words.filter(r=>!q.month||r.months.includes(q.month));
  router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if (!['GET','HEAD'].includes(req.method)) return res.status(403).json({error:'请输入口令后修改工作区'});
    next();
  });
  router.get('/overview',async(req,res)=>{
    const s=await read();
    res.json({active:true,rule_version:'2.4',files:s.months.map(month=>({id:month,month,name:month+' 月度词表',state:'ready'})),
      jobs:[],archive:[],counts:{},library:{},model:{label:'访客浏览',configured:false}});
  });
  router.get('/filters',async(req,res)=>res.json({months:(await read()).months}));
  router.get('/distribution',async(req,res)=>{const key=String(req.query.month||''), data=(await read()).distribution;res.json({groups:Object.hasOwn(data,key)?data[key]:[]});});
  router.get('/distribution/trend',async(req,res)=>{
    const {months,distribution}=await read();res.json({months,series:months.flatMap(month=>distribution[month].map(row=>({month,...row})))});
  });
  router.get('/items',async(req,res)=>{
    const f=reviewFilters(req.query), rows=scope(await read(),f).filter(r=>r.query.toLowerCase().includes(f.q.toLowerCase())&&(!f.category||(r.category||'pending')===f.category))
      .flatMap(r=>r.months.filter(m=>!f.month||f.month===m).map(month=>({...r,month})));
    res.json(page(rows,req.query));
  });
  router.get('/review/words',async(req,res)=>{
    const f=reviewFilters(req.query), rows=scope(await read(),f).filter(r=>r.category &&
      r.query.toLowerCase().includes(f.q.toLowerCase()) && (!f.category||r.category===f.category) && (!f.subtype||f.subtype===r.category_l2)
      && (!f.review||r.needs_review) && (!f.reason||reasonsOf(r).includes(f.reason)) && (!f.feature||featuresOf(r.query).includes(f.feature))
      && (!f.slang||r.is_slang===f.slang) && matchesRisk(r,f));
    res.json(page(rows,req.query));
  });
  router.get('/label/:key',async(req,res)=>{
    const word=(await read()).words.find(r=>r.query_key===req.params.key);
    return word?res.json(word):res.status(404).json({error:'未找到公开词条'});
  });
  router.get('/review/insights',async(req,res)=>{
    const rows=scope(await read(),req.query).filter(r=>r.category);
    res.json({...reviewInsights(rows),changes:[]});
  });
  router.get('/v24/risks/summary',async(req,res)=>{
    const rows=scope(await read(),req.query);res.json(riskSummary(rows,rows.length,null));
  });
  router.get('/review/meta',(req,res)=>res.json({reasons:REASONS,features:FEATURES}));
  router.get('/v24/meta',(req,res)=>res.json({enabled:true}));
  router.get('/state',(req,res)=>res.json({active:true,prompt:V24_PROMPT}));
  router.get('/jobs/progress',(req,res)=>res.json({jobs:[]}));
  router.get('/review/batches',(req,res)=>res.json({batches:[]}));
  router.get('/review/notes',(req,res)=>res.json({notes:[]}));
  router.get('/v24/b-review',async(req,res)=>res.json({current:{total:null,unassessed:null,review:null,manual:null},review:null}));
  router.use((req,res)=>res.status(403).json({error:'请输入口令后查看完整工作区'}));
  router.use((err,req,res,next)=>{console.warn('Guest workspace read failed:',err.code||err.name);res.status(503).json({error:'暂时无法读取访客视图，请稍后重试'});});
  return router;
}
