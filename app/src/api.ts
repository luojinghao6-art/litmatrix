import type { Paper, PaperField } from './types';
import { coercePaper } from './storage';
import { API_BASE, API_CONFIGURED, writeHeaders } from './config';

/** /api/extract 的返回结构 */
export interface ExtractResult {
  fields: Partial<Record<PaperField, string>>;
  confidence: number;
  evidence: Partial<Record<PaperField, string>>;
}

export interface SharedMatrix {
  code: string;
  papers: Paper[];
  createdAt: number;
  views: number;
}

/** 统一错误：code 是后端语义码（llm_unavailable / rate_limited …），前端据此决定提示与回退 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** 429 的 Retry-After（秒）；后端没给就是 0，由调用方决定默认退避 */
  readonly retryAfter: number;

  constructor(status: number, code: string, message?: string, retryAfter = 0) {
    super(message ?? code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export interface RequestOptions {
  /** 外部取消信号（用户关弹窗 / 点「跳过 AI」时真正 abort 在途请求） */
  signal?: AbortSignal;
}

async function request<T>(
  path: string,
  init: RequestInit,
  timeoutMs: number,
  opts: RequestOptions = {}
): Promise<T> {
  // 生产构建没注入 VITE_API_BASE：直接明确报错，不拿 localhost 去撞运气
  if (!API_CONFIGURED) {
    throw new ApiError(0, 'backend_not_configured', '未配置后端地址（构建时注入 VITE_API_BASE）');
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  const onExternalAbort = () => ctrl.abort();
  opts.signal?.addEventListener('abort', onExternalAbort);
  try {
    let res: Response;
    try {
      res = await fetch(API_BASE + path, { ...init, signal: ctrl.signal });
    } catch {
      // 区分三种失败：调用方主动取消 / 前端超时 / 后端根本连不上
      if (opts.signal?.aborted) throw new ApiError(0, 'aborted', '已取消');
      if (ctrl.signal.aborted) throw new ApiError(0, 'timeout', '请求超时');
      throw new ApiError(0, 'network_error', '后端不可达（请确认 Go 服务已启动）');
    }
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new ApiError(res.status, 'bad_response', '后端返回了非 JSON 内容');
      }
    }
    if (!res.ok) {
      const code = (data as { error?: string } | null)?.error ?? `http_${res.status}`;
      const ra = Number.parseInt(res.headers.get('Retry-After') ?? '', 10);
      throw new ApiError(res.status, code, undefined, Number.isFinite(ra) && ra > 0 ? ra : 0);
    }
    return data as T;
  } finally {
    window.clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
  }
}

/** AI 抽取：100s（后端 90s 硬超时 + 10s 余量）；批量场景由调用方传总预算与 signal */
export function extractWithAI(
  text: string,
  title = '',
  opts: RequestOptions = {},
  timeoutMs = 100000
) {
  return request<ExtractResult>(
    '/api/extract',
    {
      method: 'POST',
      headers: writeHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text, title }),
    },
    timeoutMs,
    opts
  );
}

/** 保存矩阵，拿 10 位分享码；同 key 重试不会产生两份数据 */
export function saveMatrix(papers: Paper[], idempotencyKey: string, opts: RequestOptions = {}) {
  return request<{ code: string; url: string }>(
    '/api/matrix',
    {
      method: 'POST',
      headers: writeHeaders({ 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }),
      body: JSON.stringify({ papers }),
    },
    20000,
    opts
  );
}

/**
 * 读取分享矩阵：后端唯一的公开只读接口，任何情况下都不带 Authorization 头
 * （所以访客不需要 VITE_API_TOKEN 也能打开分享页）。
 * 逐条走 coercePaper 校验，脏数据不会让页面白屏。
 */
export async function getMatrix(code: string): Promise<SharedMatrix> {
  const rawCode = code.trim().toUpperCase();
  const data = await request<{ code?: string; papers?: unknown; createdAt?: number; views?: number }>(
    `/api/matrix/${encodeURIComponent(rawCode)}`,
    { method: 'GET' },
    15000
  );
  const list = Array.isArray(data.papers) ? data.papers : [];
  return {
    code: data.code ?? rawCode,
    papers: list.map((p) => coercePaper(p)).filter((p): p is Paper => p !== null),
    createdAt: typeof data.createdAt === 'number' ? data.createdAt : 0,
    views: typeof data.views === 'number' ? data.views : 0,
  };
}
