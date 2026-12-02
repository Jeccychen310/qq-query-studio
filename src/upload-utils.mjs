export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_FILES = 100;
export const delimiterOf = file => /\.tsv$/i.test(file.name) ? '\t' : ',';

export function checkFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return list;
  if (list.length > MAX_FILES) throw new Error(`一次最多选择 ${MAX_FILES} 个文件`);
  for (const file of list) {
    if (!/\.(csv|tsv)$/i.test(file.name)) throw new Error(`${file.name}：请选择 CSV 或 TSV 文件`);
    if (file.size === 0) throw new Error(`${file.name}：文件为空`);
    if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name}：文件不能超过 50 MB`);
  }
  return list;
}

// Read only the first CSV/TSV record. Retain the BOM while counting UTF-8
// bytes so Blob.slice() never cuts into the first data row or a multibyte char.
export async function readHeader(file, delimiter = delimiterOf(file)) {
  const bytes = await file.slice(0, 65536).arrayBuffer();
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  const fields = [];
  let value = '', quoted = false, end = text.length, finished = false;
  for (let i = text[0] === '\ufeff' ? 1 : 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else if (quoted || !value.trim()) quoted = !quoted;
      else throw new Error(`${file.name}：表头引号格式不正确`);
    } else if (!quoted && char === delimiter) {
      fields.push(value.trim().toLowerCase()); value = '';
    } else if (!quoted && (char === '\r' || char === '\n')) {
      end = i + (char === '\r' && text[i + 1] === '\n' ? 2 : 1);
      finished = true; break;
    } else value += char;
  }
  if (quoted || (!finished && file.size > 65536)) throw new Error(`${file.name}：无法读取有效表头`);
  fields.push(value.trim().toLowerCase());
  if (!fields.includes('query')) throw new Error(`${file.name}：缺少 query 列`);
  if (fields.some(f => !f) || new Set(fields).size !== fields.length) throw new Error(`${file.name}：表头存在空列名或重复列名`);
  return { fields, bodyOffset: new TextEncoder().encode(text.slice(0, end)).length };
}

export async function mergeFiles(files, onPrepared = () => {}) {
  const list = checkFiles(files);
  if (!list.length) throw new Error('请选择文件');
  const delimiter = delimiterOf(list[0]);
  let columns;
  const parts = [];
  const sizes = [];
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    if (delimiterOf(file) !== delimiter) throw new Error(`${file.name}：合并文件必须使用相同格式；混合 CSV/TSV 请选“分别导入”`);
    const header = await readHeader(file, delimiter);
    if (columns && (columns.length !== header.fields.length || columns.some((c, j) => c !== header.fields[j]))) {
      throw new Error(`${file.name}：列名或顺序与第一个文件不同，请选择“分别导入”`);
    }
    columns ||= header.fields;
    const size = file.size - header.bodyOffset;
    if (sizes.reduce((n,s)=>n+s,0)+size+1+new TextEncoder().encode(columns.join(delimiter)+'\n').length > MAX_FILE_BYTES) {
      throw new Error('合并后文件超过 50 MB，请选择“分别导入”或减少文件数量');
    }
    // Snapshot each shard into an independent byte buffer before combining,
    // so file-backed Blob slices do not share a backing read during upload.
    const body = new Uint8Array(await file.slice(header.bodyOffset).arrayBuffer()).slice();
    parts.push(body, '\n'); sizes.push(body.byteLength + 1);
    onPrepared(i);
  }
  const quote = s => /["\r\n,\t]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  const header = columns.map(quote).join(delimiter) + '\n';
  const headerBytes = new TextEncoder().encode(header).length;
  const body = new Blob([header, ...parts], { type: 'text/csv;charset=utf-8' });
  if (body.size > MAX_FILE_BYTES) throw new Error('合并后文件超过 50 MB，请选择“分别导入”或减少文件数量');
  return {
    body, sizes, headerBytes, delimiter,
    name: list.length === 1 ? list[0].name : `${list[0].name.replace(/\.(csv|tsv)$/i, '')}等${list.length}个文件.${delimiter === '\t' ? 'tsv' : 'csv'}`
  };
}

export function partProgress(sizes, loaded, headerBytes = 0) {
  let offset = headerBytes;
  return sizes.map(size => {
    const progress = Math.max(0, Math.min(100, Math.floor((loaded - offset) / Math.max(1, size) * 100)));
    offset += size;
    return progress;
  });
}

export async function runQueue(entries, send, onChange) {
  const results = entries.map(entry => ({ ...entry }));
  for (let i = 0; i < results.length; i++) {
    if (results[i].status === 'success') continue;
    results[i] = { ...results[i], status: 'uploading', progress: 0, error: '' };
    onChange(i, results[i]);
    try {
      const data = await send(results[i].file, progress => {
        results[i] = { ...results[i], progress, status: progress === 100 ? 'processing' : 'uploading' };
        onChange(i, results[i]);
      });
      results[i] = { ...results[i], data, status: 'success', progress: 100 };
    } catch (error) {
      results[i] = { ...results[i], status: 'error', error: error.message || '上传失败' };
    }
    onChange(i, results[i]);
  }
  return results;
}
