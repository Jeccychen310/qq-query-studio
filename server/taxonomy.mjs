import { createHash } from 'node:crypto';
export const TAXONOMY = {
  A1: { name: 'QQ功能/服务', color: '#2f7e70', subs: ['邮箱','天气','文件与传输','空间相册','账号安全与设置','支付与会员','频道/群/小程序','智能助手','等级与权益','QQ内互动玩法'] },
  A2: { name: '游戏', color: '#7a8ec4', subs: ['射击','MOBA/竞技','二次元/乙女','休闲小游戏','棋牌','沙盒生存','MMO/怀旧','游戏服务与账号'] },
  A3: { name: '二次元', color: '#b48ac5', subs: ['二次元'] },
  A4: { name: '其他兴趣/社交概念', color: '#d0a351', subs: ['交友扩列','恋爱婚恋','附近','校园社交','找群','吃瓜','文体兴趣','影音阅读','追星','学习教育','文字扮演','玄学','财经','萌宠','亲子','生活方式','圈子社交','疑似风险社交'] },
  A5: { name: '地域/地点', color: '#6caaa2', subs: null },
  A6: { name: '内容/素材', color: '#ce8e79', subs: ['头像','表情包','壁纸图片','文案/网名/签名','软件/下载','链接/网站/网盘','学习资料','剪辑素材','风险内容'] },
  A7: { name: '其他明确实体/概念', color: '#7d9ab4', subs: ['学校/机构','外部App','公共服务','其他专名','灰产服务'] },
  A8: { name: '网络黑话/圈层暗号', color: '#a49968', subs: ['资源/软件暗号','平台/社区代称','色情擦边暗号','灰产暗号','圈子/身份暗号','流行梗/主播代称','含义待确认'] },
  B: { name: '通用词/昵称两用', color: '#94a887', subs: ['食物饮品','动植物','自然天象','情绪/抽象','称谓/关系','其他通用名词','通用词'] },
  C: { name: '昵称特征较强', color: '#ad99a1', subs: ['疑似真实姓名','叠字/前缀型','名称+数字装饰','个性化网名短语','英文名/英文串','未识别名称'] },
  D: { name: '账号/ID表达', color: '#9fa4ac', subs: ['q+数字','字母+数字','带符号号码'] },
  E: { name: '未识别/无有效语义', color: '#b6bbc0', subs: ['噪声'] },
  X: { name: '剔除', color: '#d7dade', subs: ['空词/纯数字'] }
};
export const MODEL_CODES = Object.keys(TAXONOMY).filter(k => k !== 'X');
export const RISKS = ['', '色情低俗', '灰产违规', '敏感圈子', '疑似风险'];
export const norm = s => String(s ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
export const keyOf = s => createHash('sha256').update(norm(s)).digest('hex');
export function validateLabel(r) {
  const l1 = String(r.l1 || '').split(' ')[0];
  const l2 = String(r.l2 || '').trim();
  if (!TAXONOMY[l1] || !l2 || l2.length > 80 || (TAXONOMY[l1].subs && !TAXONOMY[l1].subs.includes(l2))) throw new Error(`非法分类：${l1}/${l2}`);
  if (!RISKS.includes(r.risk_label || '')) throw new Error('非法风险标签');
  return { ...r, l1, l2, risk_label: r.risk_label || '', reason: String(r.reason || '').slice(0, 240), needs_review: Boolean(r.needs_review) };
}
export function deterministic(raw) {
  const q = norm(raw);
  const result = (l1,l2) => ({l1,l2,risk_label:'',needs_review:false,reason:'固定格式规则'});
  if (!q || /^[0-9\s]+$/.test(q)) return result('X','空词/纯数字');
  if (/^q{1,2}\d{5,11}$/.test(q)) return result('D','q+数字');
  const digits = q.replace(/\D/g,'').length;
  if (/^[\d\W_]+$/u.test(q) && !/[\u4e00-\u9fff]/u.test(q) && digits >= 5 && digits <= 12) return result('D','带符号号码');
  if (/^[a-z0-9]{6,16}$/.test(q) && /[a-z]/.test(q) && digits >= 3) return result('D','字母+数字');
  if (/^[^\p{L}\p{N}]+$/u.test(q) || (Array.from(q).length === 1 && !'黄色骚性片约涩h'.includes(q)) || /^[a-z]{1,4}'[a-z]{0,4}$/.test(q) || q.length > 25 || /^[\u4e00-\u9fff]\d$/.test(q) || /^[a-z]\d{1,3}$/.test(q)) return result('E','噪声');
  return null;
}
