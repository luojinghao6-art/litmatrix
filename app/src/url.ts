/**
 * 把不可信来源（本地样例、导入数据、AI 结果）里的 URL 变成可渲染的链接前先过一道：
 * 只放行 http:// / https:// 绝对地址和单斜杠开头的站内相对路径，其余协议
 * （javascript:/data:/file:/vbscript:/mailto: 等）和 //host 协议相对地址一律返回空串。
 * 用 URL 解析而不是正则，顺便处理 "java\tscript:" 这类控制字符绕过。
 */
export function safeExternalUrl(raw: string | null | undefined): string {
  const s = (raw ?? '').trim();
  if (!s) return '';

  if (s.startsWith('/') && !s.startsWith('//')) {
    // 反斜杠在不同浏览器里会被当成斜杠，"\/evil.com" 可能变成 //evil.com，直接拒绝
    if (s.includes('\\')) return '';
    try {
      const base = 'https://relative.invalid';
      const u = new URL(s, base);
      return u.origin === base ? s : '';
    } catch {
      return '';
    }
  }

  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return '';
  }
  return u.protocol === 'http:' || u.protocol === 'https:' ? s : '';
}
