import { MODEL_CODES, RISKS, validateLabel } from './taxonomy.mjs';

const PROVIDERS={
  openai:{label:'OpenAI',model:'gpt-6.1-terra',base:'https://api.openai.com/v1',key:'OPENAI_API_KEY',protocol:'responses'},
  qwen:{label:'通义千问',model:'qwen4-max',base:'https://dashscope.aliyuncs.com/compatible-mode/v1',key:'DASHSCOPE_API_KEY',protocol:'chat'},
  deepseek:{label:'DeepSeek',model:'deepseek-flash',base:'https://api.deepseek.com',key:'DEEPSEEK_API_KEY',protocol:'chat'}
};
export function modelConfig(job) {
  const provider=job?.provider||process.env.MODEL_PROVIDER||'openai';
  const preset=PROVIDERS[provider];if(!preset)throw new Error('MODEL_PROVIDER 需要设置为 qwen、deepseek 或 openai。');
  const prefix=provider==='qwen'?'QWEN':provider.toUpperCase();
  const model=job?.model||process.env[prefix+'_MODEL']||preset.model;
  const base=(job?.api_base||process.env[prefix+'_BASE_URL']||preset.base).replace(/\/+$/,'');
  const url=new URL(base);if(url.username||url.password||url.search||url.hash)throw new Error('模型接口地址不能包含凭据、查询参数或片段。');
  if(url.protocol!=='https:'&&process.env.NODE_ENV==='production')throw new Error('模型接口必须使用 HTTPS。');
  const batch=provider==='openai'||(provider==='qwen'&&url.hostname==='dashscope.aliyuncs.com');
  return {provider,label:preset.label,model,base,keyName:preset.key,key:process.env[preset.key]||'',protocol:preset.protocol,batch,endpoint:preset.protocol==='chat'?'/chat/completions':'/responses'};
}
export const modelName=()=>modelConfig().model;
export function publicModelConfig(){const c=modelConfig();return {provider:c.provider,label:c.label,model:c.model,configured:!!c.key,keyName:c.keyName,batchAvailable:c.batch,thinking:false};}
export function requestBody(prompt,items,config=modelConfig()) {
  const schema={type:'object',additionalProperties:false,required:['results'],properties:{results:{type:'array',items:{type:'object',additionalProperties:false,required:['id','l1','l2','risk_label','needs_review','reason'],properties:{id:{type:'integer'},l1:{type:'string',enum:MODEL_CODES},l2:{type:'string'},risk_label:{type:'string',enum:RISKS},needs_review:{type:'boolean'},reason:{type:'string'}}}}}};
  const messages=[{role:'system',content:prompt},{role:'user',content:JSON.stringify(items.map(r=>({id:Number(r.row_no),query:r.query})))}];
  if(config.protocol==='responses')return {model:config.model,store:false,input:messages,max_output_tokens:16000,text:{format:{type:'json_schema',name:'query_classification',strict:true,schema}}};
  // Keep the stored classification rule unchanged, so changing models does not
  // invalidate labels. The suffix only specifies the JSON transport format.
  messages[0].content+=config.provider==='deepseek'
    ?'\n仅返回紧凑 JSON 对象：{"results":[[1,"B","食物饮品","",false,"日常食物词"]]}。每行数组按顺序包含6项：[id,l1,l2,risk_label,needs_review,reason]，id为整数，needs_review为布尔值，其他项为字符串；每个输入id恰好返回一次。reason不超过16字；不输出思考过程或Markdown。'
    :'\n仅返回 JSON 对象：{"results":[{"id":1,"l1":"B","l2":"食物饮品","risk_label":"","needs_review":false,"reason":"日常食物词"}]}。每个输入id恰好返回一次，字段类型与示例一致；reason简洁，不输出思考过程或Markdown。';
  return {model:config.model,messages,max_tokens:16000,...(config.provider==='qwen'?{enable_thinking:false,response_format:{type:'json_schema',json_schema:{name:'query_classification',strict:true,schema}}}:{thinking:{type:'disabled'},response_format:{type:'json_object'}})};
}
export async function apiFetch(path,options={},config=modelConfig()) {
  if(!config.key)throw new Error(`请先在 Render 环境变量中配置 ${config.keyName}。`);
  const response=await fetch(config.base+path,{...options,headers:{Authorization:`Bearer ${config.key}`,...options.headers},signal:options.signal||AbortSignal.timeout(180000)});
  if(!response.ok){const text=await response.text();let msg='';try{msg=JSON.parse(text).error?.message||'';}catch{}msg=String(msg).replaceAll(config.key,'[已隐藏]');throw Object.assign(new Error(`${config.label} 接口 HTTP ${response.status}${msg?'：'+msg.slice(0,250):''}`),{httpStatus:response.status});}
  return response;
}
export async function apiJson(path,body,headers={},config=modelConfig()) {
  return (await apiFetch(path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})},config)).json();
}
export function usageOf(response){return {input:Number(response.usage?.input_tokens??response.usage?.prompt_tokens??0),output:Number(response.usage?.output_tokens??response.usage?.completion_tokens??0)};}
export function decodeResults(response,items,config=modelConfig()) {
  if(response.status&&response.status!=='completed')throw new Error(`模型未完成：${response.status}`);
  const output=(response.output||[]).flatMap(o=>o.content||[]),choice=response.choices?.[0];
  if(output.some(o=>o.type==='refusal')||choice?.message?.refusal||choice?.finish_reason==='content_filter')throw new Error('模型拒绝了本批请求；已保留待处理词，请缩小批次并人工审核。');
  if(choice&&choice.finish_reason!=='stop')throw new Error(`模型未完成：${choice.finish_reason||'缺少完成状态'}，本批未写入标签。`);
  const text=choice?.message?.content??(output.filter(o=>o.type==='output_text').map(o=>o.text).join('')||response.output_text);
  let data;try{data=JSON.parse(text);}catch{throw new Error('模型返回的 JSON 无法解析，本批未写入标签。');}
  if(!Array.isArray(data?.results)||data.results.length!==items.length)throw new Error('模型返回数量与输入不一致，本批未写入标签。');
  const expected=new Map(items.map(r=>[Number(r.row_no),r])),seen=new Set();
  return data.results.map(value=>{
    if(Array.isArray(value)&&value.length!==6)throw new Error('模型返回的紧凑标签需要6个字段。');
    const r=Array.isArray(value)?Object.fromEntries(['id','l1','l2','risk_label','needs_review','reason'].map((k,i)=>[k,value[i]])):value;
    if(!r||!Number.isInteger(r.id)||!expected.has(r.id)||seen.has(r.id))throw new Error('模型返回了缺失、额外或重复的 id。');
    if(typeof r.needs_review!=='boolean'||['l1','l2','risk_label','reason'].some(k=>typeof r[k]!=='string'))throw new Error('模型返回的标签字段类型不正确，本批未写入标签。');
    seen.add(r.id);const item=expected.get(r.id),label=validateLabel(r);return {...label,query:item.query,query_key:item.query_key,source:'ai',model:response.model||config.model};
  });
}
