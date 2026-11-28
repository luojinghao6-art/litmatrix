/**
 * 后端地址：构建时用 VITE_API_BASE 注入。
 *
 * 关键约定（十方审计第 4 条）：
 * · 开发环境（vite dev）没配 VITE_API_BASE 时，默认指向本机 Go 服务 http://127.0.0.1:8788，方便联调。
 * · 生产构建（import.meta.env.PROD）没配时**绝不**静默回退 localhost——静态站点发给
 *   访客的机器上是连不通的，只会得到一堆超时。此时 API_BASE 为空、API_CONFIGURED=false，
 *   界面把「AI 增强抽取」「保存并分享」标记为未配置后端并禁用，本地功能完全不受影响。
 */
const raw = (import.meta.env as Record<string, string | undefined> | undefined)?.VITE_API_BASE?.trim();
const PROD = Boolean((import.meta.env as Record<string, unknown> | undefined)?.PROD);
const DEV_DEFAULT = 'http://127.0.0.1:8788';

/** 真正使用的后端地址；生产未配置时为 '' （此时 API_CONFIGURED 为 false） */
export const API_BASE: string = (raw ?? (PROD ? '' : DEV_DEFAULT)).replace(/\/+$/, '');

/** 云端能力（AI 抽取 / 保存分享）是否可用 */
export const API_CONFIGURED: boolean = API_BASE !== '';

/**
 * 写接口令牌（可选，来自 VITE_API_TOKEN）。
 * · 后端配了 API_TOKEN 时，POST /api/matrix 与 POST /api/extract 必须带 `Authorization: Bearer <token>`；
 * · 留空时一个鉴权头都不加——本机开发（后端未配 API_TOKEN，按回环放行）和纯本地模式都照常工作；
 * · 它只进请求头，不进日志、不进分享链接。GET 分享页是公开只读，任何情况下都不带这个头。
 */
export const API_TOKEN: string =
  (import.meta.env as Record<string, string | undefined> | undefined)?.VITE_API_TOKEN?.trim() ?? '';

/** 写接口请求头：配了令牌才带 Authorization */
export function writeHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return API_TOKEN ? { ...extra, Authorization: `Bearer ${API_TOKEN}` } : extra;
}

/** 给界面展示的配置来源说明 */
export const API_SOURCE: 'env' | 'dev-default' | 'unconfigured' = raw ? 'env' : PROD ? 'unconfigured' : 'dev-default';

/** 分享链接前缀：默认同域（分享链接走 ?s=CODE，纯静态站也能打开） */
export const SHARE_ORIGIN: string =
  (import.meta.env as Record<string, string | undefined> | undefined)?.VITE_SHARE_BASE?.replace(/\/+$/, '') ??
  (typeof window !== 'undefined' ? window.location.origin : '');

/**
 * 分享链接（审计第 3 条）：一律用 `?s=CODE`，不用 `/s/CODE`。
 * Qoder Sites 这类纯静态托管没有 SPA history 回退，/s/CODE 会 404；
 * 查询参数走同一个 index.html，任何静态站都能打开。后端仍会返回 /s/CODE，这里只当兜底。
 */
export function shareLink(code: string, backendUrl?: string): string {
  const origin = SHARE_ORIGIN || (typeof window !== 'undefined' ? window.location.origin : '');
  const path = typeof window !== 'undefined' ? window.location.pathname : '/';
  if (!code) return '';
  // 老数据/后端返回的 /s/CODE 只用来兜底取码，真正拼出来的一定是 ?s=
  const fromUrl = /\/s\/([A-HJ-NP-Z2-9]{10})/i.exec(backendUrl ?? '')?.[1];
  const finalCode = code || fromUrl || '';
  return `${origin}${path || '/'}?s=${encodeURIComponent(finalCode.toUpperCase())}`;
}
