/**
 * 分享页创建时间的唯一格式化入口（抽成独立模块，方便 Node 直接自测）。
 *
 * 契约：后端 matrices.created_at 存的是毫秒（time.Now().UnixMilli()），
 * 接口返回的 createdAt 也必须是 13 位毫秒。历史上前端把它当秒又乘了 1000，
 * 于是显示成 58862/8/6 05:20:21。这里只做「明显是 10 位秒级」的兜底换算，
 * 其余一律按毫秒解析；任何算不出正常年份的值统一返回「未知时间」。
 */
export function formatCreatedAt(raw: unknown): string {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return '未知时间';
  const ms = raw < 1e11 ? raw * 1000 : raw; // < 1e11 只可能是秒级时间戳（1970~5138），按毫秒的一律不动
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '未知时间';
  // 兜底：万一还是算出离谱年份，就说明这个值不可信
  if (d.getFullYear() < 1990 || d.getFullYear() > 2100) return '未知时间';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
