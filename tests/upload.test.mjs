import test from 'node:test';
import assert from 'node:assert/strict';
import {parse} from 'csv-parse/sync';
import {checkFiles,readHeader,mergeFiles,partProgress,runQueue,MAX_FILE_BYTES} from '../src/upload-utils.mjs';

const file=(name,text)=>new File([text],name);
test('批量文件限制兼容56个TSV分片，并明确拒绝空文件、错误格式或超限文件',()=>{
  assert.equal(checkFiles(Array.from({length:56},(_,i)=>file(`batch_${i}.tsv`,'query\tqv\n苹果\t1'))).length,56);
  assert.throws(()=>checkFiles([file('empty.tsv','')]),/文件为空/);
  assert.throws(()=>checkFiles([file('data.xlsx','query')]),/CSV 或 TSV/);
  assert.throws(()=>checkFiles([{name:'large.tsv',size:MAX_FILE_BYTES+1}]),/50 MB/);
  assert.throws(()=>checkFiles(Array.from({length:101},()=>file('a.tsv','query'))),/100/);
});
test('UTF-8 BOM、中文列名和CRLF均使用正确字节偏移，不截断第一行',async()=>{
  const source=file('first.tsv','\ufeffquery\tsearch_qv\t备注\r\n苹果\t10\t中文\r\n');
  const h=await readHeader(source);assert.deepEqual(h.fields,['query','search_qv','备注']);
  assert.equal(await source.slice(h.bodyOffset).text(),'苹果\t10\t中文\r\n');
});
test('合并多个带BOM、不同换行或无末尾换行的TSV，重复表头不会成为词条',async()=>{
  const merged=await mergeFiles([
    file('batch_001.tsv','\ufeffquery\tsearch_qv\r\n苹果\t10'),
    file('batch_002.TSV','\ufeffQUERY\tSEARCH_QV\n牛奶\t20\n')
  ]);
  const records=parse(await merged.body.text(),{columns:true,delimiter:'\t',skip_empty_lines:true});
  assert.deepEqual(records,[{query:'苹果',search_qv:'10'},{query:'牛奶',search_qv:'20'}]);
  assert.match(merged.name,/2个文件\.tsv$/);
});
test('合并CSV保留引号、内嵌逗号与多行query',async()=>{
  const merged=await mergeFiles([
    file('one.csv','"query","qv"\n"猫,狗",10'),
    file('two.csv','query,qv\n"多行\n名称",20\n')
  ]);
  const records=parse(await merged.body.text(),{columns:true,skip_empty_lines:true});
  assert.equal(records[0].query,'猫,狗');assert.equal(records[1].query,'多行\n名称');assert.equal(records.length,2);
});
test('异构表头、重复列和混合分隔符明确拒绝合并，避免错位统计',async()=>{
  await assert.rejects(mergeFiles([file('a.tsv','query\tqv\n苹果\t1'),file('b.tsv','qv\tquery\n2\t牛奶')]),/列名或顺序/);
  await assert.rejects(mergeFiles([file('a.tsv','query\tqv\n苹果\t1'),file('b.csv','query,qv\n牛奶,2')]),/分别导入/);
  await assert.rejects(readHeader(file('bad.tsv','query\tquery\n苹果\t1')),/重复列/);
  await assert.rejects(readHeader(file('bad.tsv','word\tqv\n苹果\t1')),/缺少 query/);
});
test('传输进度按每个文件的真实字节范围计算',()=>{
  assert.deepEqual(partProgress([100,200],60,10),[50,0]);
  assert.deepEqual(partProgress([100,200],210,10),[100,50]);
  assert.deepEqual(partProgress([100,200],999,10),[100,100]);
});
test('分别导入失败后继续其余文件，重试只发送未成功项',async()=>{
  const files=['a.tsv','b.tsv','c.tsv'].map(name=>({file:file(name,'query\n苹果'),status:'pending'}));
  const calls=[];const updates=[];
  const first=await runQueue(files,async(f,progress)=>{calls.push(f.name);progress(100);if(f.name==='b.tsv')throw new Error('错误表头');return{id:f.name};},(i,r)=>updates.push([i,r.status]));
  assert.deepEqual(calls,['a.tsv','b.tsv','c.tsv']);assert.deepEqual(first.map(r=>r.status),['success','error','success']);
  const retried=[];const second=await runQueue(first,async f=>{retried.push(f.name);return{id:'retried'};},()=>{});
  assert.deepEqual(retried,['b.tsv']);assert.ok(second.every(r=>r.status==='success'));assert.ok(updates.some(r=>r[1]==='processing'));
});
