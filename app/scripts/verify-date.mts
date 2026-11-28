// 分享页创建时间格式化的边界自测（纯 Node，不需要浏览器）
// 用法：node --experimental-strip-types --no-warnings scripts/verify-date.mts
import { formatCreatedAt } from '../src/formatDate.ts';

const cases: Array<[string, unknown, string | RegExp]> = [
  ['13 位毫秒（现在的契约）', 1795357712455, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/],
  ['10 位秒（旧数据兜底换算）', 1795357712, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/],
  ['毫秒与秒结果一致', 1795357712455, formatCreatedAt(1795357712)],
  ['0', 0, '未知时间'],
  ['负数', -5, '未知时间'],
  ['NaN', Number.NaN, '未知时间'],
  ['Infinity', Number.POSITIVE_INFINITY, '未知时间'],
  ['null', null, '未知时间'],
  ['undefined', undefined, '未知时间'],
  ['字符串', '1795357712455', '未知时间'],
  ['超出 Date 上限', 1e17, '未知时间'],
  ['公元 9999 年（离谱年份）', 253402300800000, '未知时间'],
  ['1970 年（同样离谱）', 1, '未知时间'],
];

let bad = 0;
for (const [name, input, expect] of cases) {
  const got = formatCreatedAt(input);
  const ok = expect instanceof RegExp ? expect.test(got) : got === expect;
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  in=${String(input)} → out=${got}`);
}
// 顺手打印一次真实时间，肉眼核对不是 58862 年
console.log(`\n示例：1795357712455 → ${formatCreatedAt(1795357712455)}`);
console.log(`合计 ${cases.length} 例，失败 ${bad}`);
process.exit(bad ? 1 : 0);
