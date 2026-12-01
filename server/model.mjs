import { MODEL_CODES, RISKS, validateLabel } from './taxonomy.mjs';
export const modelName = () => process.env.OPENAI_MODEL || 'gpt-6.1-terra';
export function requestBody(prompt, items) {
  return {
    model: modelName(), store: false,
    input: [{role:'system',content:prompt},{role:'user',content:JSON.stringify(items.map(r=>({id:Number(r.row_no),query:r.query})))}],
    max_output_tokens: 16000,
    text: {format: {type:'json_schema',name:'query_classification',strict:true,schema:{
      type:'object',additionalProperties:false,required:['results'],properties:{results:{type:'array',items:{
        type:'object',additionalProperties:false,required:['id','l1','l2','risk_label','needs_review','reason'],properties:{
          id:{type:'integer'},l1:{type:'string',enum:MODEL_CODES},l2:{type:'string'},risk_label:{type:'string',enum:RISKS},needs_review:{type:'boolean'},reason:{type:'string'}
        }
      }}}
    }}}
  };
}
export async function apiFetch(path, options={}) {
  if(!process.env.OPENAI_API_KEY) throw new Error('请先在 Render 环境变量中配置 OPENAI_API_KEY。');
  const base=(process.env.OPENAI_BASE_URL||'https://api.openai.com/v1').replace(/\/$/,'');
  if(!base.startsWith('https://') && process.env.NODE_ENV==='production') throw new Error('模型接口必须使用 HTTPS。');
  const response = await fetch(base+path,{...options,headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`,...options.headers},signal:options.signal||AbortSignal.timeout(180000)});
  if(!response.ok){const text=await response.text();let msg='';try{msg=JSON.parse(text).error?.message||'';}catch{}throw new Error(`模型接口 HTTP ${response.status}${msg?'：'+msg.slice(0,250):''}`);}
  return response;
}
export async function apiJson(path, body, headers={}) {
  return (await apiFetch(path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})})).json();
}
export function decodeResults(response, items) {
  if(response.status && response.status!=='completed') throw new Error(`模型未完成：${response.status}`);
  const output=(response.output||[]).flatMap(o=>o.content||[]);
  if(output.some(o=>o.type==='refusal')) throw new Error('模型拒绝了本批请求；已保留待处理词，请缩小批次并人工审核。');
  const text=output.filter(o=>o.type==='output_text').map(o=>o.text).join('') || response.output_text;
  let data; try{data=JSON.parse(text);}catch{throw new Error('模型返回的 JSON 无法解析，本批未写入标签。');}
  if(!Array.isArray(data.results)||data.results.length!==items.length) throw new Error('模型返回数量与输入不一致，本批未写入标签。');
  const expected=new Map(items.map(r=>[Number(r.row_no),r]));const seen=new Set();
  return data.results.map(r=>{if(!Number.isInteger(r.id)||!expected.has(r.id)||seen.has(r.id))throw new Error('模型返回了缺失、额外或重复的 id。');seen.add(r.id);const item=expected.get(r.id);const label=validateLabel(r);return {...label,query:item.query,query_key:item.query_key,source:'ai',model:response.model||modelName()};});
}
