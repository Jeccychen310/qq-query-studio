import {parse} from 'csv-parse/sync';
import {decodeTrial,FIELDS} from './prompt-trials.mjs';
import {norm} from './taxonomy.mjs';

// Recover individual bad rows without discarding good labels or repeatedly
// billing the same word. Structural failures with no identifiable input still
// stop the job, with the response retained for inspection/recovery.
export function decodeStudioBatch(text,inputs,extraSubtypes=[]){
  if(typeof text!=='string'||!text.trim())throw new Error('模型未返回可用内容；本批响应已保存，请检查接口或Prompt后继续');
  const clean=text.trim().replace(/^```(?:tsv|text)?\s*\n/i,'').replace(/\n```\s*$/,'');
  const lines=parse(clean,{bom:true,delimiter:'\t',quote:false,relax_column_count:true,skip_empty_lines:true});
  const byKey=new Map(inputs.map(r=>[norm(r.query),r])),matches=new Map();let extra=0;
  for(const cells of lines){if(cells[0]==='query'&&cells[1]==='is_slang')continue;const input=byKey.get(norm(cells[0]));if(!input){extra++;continue;}const key=norm(input.query);if(!matches.has(key))matches.set(key,[]);matches.get(key).push(cells);}
  if(!matches.size)throw new Error('整批输出无法对应任何输入词；原始响应已保存，任务已停止，请检查输出格式后从当前进度继续');
  const labels=inputs.map(input=>{
    const candidates=matches.get(norm(input.query))||[],issues=[];let label,raw=null;
    try{
      if(!candidates.length)throw new Error('模型漏返回该词');
      if(candidates.length>1)throw new Error(`模型重复返回该词${candidates.length}次`);
      const cells=candidates[0];raw=Object.fromEntries(FIELDS.map((k,i)=>[k,cells[i]??'']));
      if(cells.length!==8)throw new Error(`模型字段数应为8列，实际${cells.length}列`);
      if(cells[0]!==input.query)issues.push('模型改写了query，已按规范化文本匹配原词');
      const normalized=[input.query,...cells.slice(1)];
      const custom=cells[4]==='A8'&&extraSubtypes.includes(cells[5]);
      if(custom)normalized[5]='含义待确认';
      label=decodeTrial(FIELDS.join('\t')+'\n'+normalized.join('\t'),[input])[0];
      if(custom&&label.category==='A8')label.category_l2=cells[5];
      issues.push(...label.validation_issues);
      if(label.category==='A8'&&label.is_slang!=='Y')issues.push('A8分类与黑话标记不一致，需人工确认');
      if(Number(input.search_uv)>Number(input.search_qv))issues.push('源数据搜索UV大于QV，需人工核查');
    }catch(e){
      let reason=e.message;if(reason==='模型输出了未定义的黑话子类')reason=`未定义的黑话子类：${candidates[0]?.[5]||'空值'}`;
      issues.push(reason);
      label={query:input.query,is_slang:'?',entity:raw?.entity||'N',is_variant:['Y','N'].includes(raw?.is_variant)?raw.is_variant:'N',category:'E',category_l2:'',meaning:'待确认',confidence:'low',needs_review:true};
    }
    const reasons=[...new Set(issues)];return {...label,query:input.query,needs_review:reasons.length>0||label.needs_review,review_reason:reasons.join('；'),validation_issues:reasons,model_result:candidates.length===1?raw:{rows:candidates,missing:!candidates.length}};
  });
  return {labels,review_count:labels.filter(r=>r.needs_review).length,warning:extra?`模型额外返回${extra}条无对应输入的内容，未采纳`:''};
}
