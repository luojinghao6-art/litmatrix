import type { Paper, PaperField } from './types.ts';
import { COLUMNS } from './types.ts';
import { extractWithAI, ApiError } from './api.ts';
import type { ExtractResult } from './api.ts';
import { API_CONFIGURED } from './config.ts';

/** AI 增强的结果：paper 一定可用（成功=本地+AI 合并，失败=纯本地） */
export interface EnhanceResult {
  paper: Paper;
  /** 本次是否真的用上了 AI 字段 */
  aiUsed: boolean;
  /** AI 不可用/失败/冷却跳过时给界面提示用的文案；成功时为空 */
  aiNotice: string;
  /** 是否因为冷却而没发请求（冷却期不发请求，也就不会每次等超时） */
  skippedByCooldown: boolean;
  /** 是否被调用方主动取消（关弹窗 / 点「跳过 AI」）；取消不计冷却 */
  aborted: boolean;
}

const AI_FIELD_KEYS = COLUMNS.map((c) => c.key);

/** 提示条统一文案（评审第 2 条要求原文） */
export const AI_UNAVAILABLE_NOTICE = 'AI 抽取不可用（未配置或请求失败），本次已用本地规则';

/** 生产构建没注入 VITE_API_BASE：不试、不等，直接说明 */
export const AI_NOT_CONFIGURED_NOTICE = '未配置后端地址（VITE_API_BASE），AI 增强不可用，本次已用本地规则';

/** 合并进 toast 的短文案（审计第 5 条：光靠横幅容易滚出视口看不见） */
export const AI_FALLBACK_SHORT = 'AI 不可用，已用本地规则';

/** 同一个文件失败后 5 分钟内不再重复请求，避免每次上传都干等 30s 超时 */
export const AI_COOLDOWN_MS = 5 * 60 * 1000;
/** 429 限流的退避：后端给了 Retry-After 就用它，否则约 60 秒，绝不套 5 分钟（审计第 11 条） */
export const RATE_LIMIT_BACKOFF_MS = 60 * 1000;

interface CooldownEntry {
  at: number;
  ms: number;
}
const failedAt = new Map<string, CooldownEntry>();

/** 文件指纹：名字 + 大小 + 修改时间足够区分「同一个文件」，内容改动会换 key */
export function aiFileKey(f: { name: string; size: number; lastModified?: number }): string {
  return `${f.name}|${f.size}|${f.lastModified ?? 0}`;
}

/** 文本兜底指纹（粘贴摘要这种没有文件的场景） */
function textKey(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return `paste:${text.length}:${h.toString(36)}`;
}

function cooldownLeftMs(key: string, now = Date.now()): number {
  const e = failedAt.get(key);
  if (!e) return 0;
  const left = e.ms - (now - e.at);
  if (left > 0) return left;
  failedAt.delete(key); // 过期即清理，Map 不会无限增长
  return 0;
}

/** 记一次冷却（默认 5 分钟；429 只记退避时长） */
function armCooldown(key: string, ms = AI_COOLDOWN_MS): void {
  failedAt.set(key, { at: Date.now(), ms });
}

/** 清空冷却（提示条上的「重试」用），不传 key 就全清 */
export function clearAiCooldown(key?: string): void {
  if (key) failedAt.delete(key);
  else failedAt.clear();
}

/** 当前处于冷却中的文件数（测试与调试用） */
export function aiCooldownCount(): number {
  return failedAt.size;
}

/** 后端语义码 → 详细原因（进提示条括号与 extractNote） */
function detailOf(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'aborted') return '已取消';
    if (err.code === 'backend_not_configured') return '未配置后端地址';
    if (err.code === 'llm_unavailable') return '后端 AI 不可用（未配置或上游不通）';
    if (err.status === 401 || err.code === 'unauthorized') return '后端拒绝请求（401）：它要求 API_TOKEN，这份构建没带 VITE_API_TOKEN';
    if (err.code === 'extract_rate_limited' || err.status === 429) return 'AI 抽取被限流（10 次/分钟）';
    if (err.code === 'timeout') return 'AI 抽取超时';
    if (err.code === 'network_error') return '后端不可达';
    if (err.status === 503) return '后端 AI 不可用';
    return `AI 抽取失败（${err.code}）`;
  }
  return 'AI 抽取异常';
}

/**
 * 把 AI 结果合并进本地规则结果：
 * · AI 非空字段覆盖本地值（AI 看到的是全文语义，通常更准）
 * · AI 空字段保留本地值，绝不清空已有内容
 * · 逐字段把依据原句写进 extractNote，方便用户在详情抽屉核对
 * 任何异常都不抛出，返回本地 paper + 提示文案，保证不阻断新增流程。
 * 真发过请求并失败 → 该 key 进入冷却；429 按 Retry-After 退避；用户取消不计冷却。
 */
export async function enhancePaper(
  local: Paper,
  text: string,
  opts: { title?: string; fileKey?: string; signal?: AbortSignal; budgetLeftMs?: number } = {}
): Promise<EnhanceResult> {
  const key = opts.fileKey ?? textKey(text || local.title);

  // 没配后端：一次都不试，也不计冷却（否则改了配置还要白等 5 分钟）
  if (!API_CONFIGURED) {
    return { paper: local, aiUsed: false, aiNotice: AI_NOT_CONFIGURED_NOTICE, skippedByCooldown: false, aborted: false };
  }
  if (opts.signal?.aborted) {
    return { paper: local, aiUsed: false, aiNotice: '', skippedByCooldown: false, aborted: true };
  }

  const left = cooldownLeftMs(key);
  if (left > 0) {
    const mins = Math.ceil(left / 60000);
    return {
      paper: local,
      aiUsed: false,
      aiNotice: `${AI_UNAVAILABLE_NOTICE}（该文件 ${mins} 分钟内不再重复请求）`,
      skippedByCooldown: true,
      aborted: false,
    };
  }

  // 批量场景共享总预算：剩余时间不足就直接走本地规则，不再排队等 100 秒
  if (opts.budgetLeftMs !== undefined && opts.budgetLeftMs < 3000) {
    return {
      paper: local,
      aiUsed: false,
      aiNotice: `${AI_UNAVAILABLE_NOTICE}（本批 AI 预算已用完，其余文件直接走本地规则）`,
      skippedByCooldown: false,
      aborted: false,
    };
  }

  let result: ExtractResult;
  try {
    if (!text.trim()) {
      return {
        paper: local,
        aiUsed: false,
        aiNotice: '没有可送给 AI 的文本，本次已用本地规则',
        skippedByCooldown: false,
        aborted: false,
      };
    }
    const timeout = opts.budgetLeftMs === undefined ? 100000 : Math.min(100000, Math.max(3000, opts.budgetLeftMs));
    result = await extractWithAI(text, opts.title ?? local.title ?? '', { signal: opts.signal }, timeout);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'aborted') {
      // 用户主动取消（关弹窗 / 跳过 AI）：不该被记成「AI 不可用」
      return { paper: local, aiUsed: false, aiNotice: '', skippedByCooldown: false, aborted: true };
    }
    const limited = err instanceof ApiError && (err.status === 429 || err.code === 'extract_rate_limited');
    // 限流按 Retry-After（或 60s）退避；其余失败才是 5 分钟冷却
    armCooldown(key, limited ? (err as ApiError).retryAfter * 1000 || RATE_LIMIT_BACKOFF_MS : AI_COOLDOWN_MS);
    return {
      paper: local,
      aiUsed: false,
      aiNotice: `${AI_UNAVAILABLE_NOTICE}（${detailOf(err)}）`,
      skippedByCooldown: false,
      aborted: false,
    };
  }

  const merged: Paper = { ...local };
  const notes: string[] = local.extractNote ? [local.extractNote] : [];
  const fills: string[] = [];
  const ev = result.evidence ?? {};

  for (const key2 of AI_FIELD_KEYS) {
    const ai = (result.fields?.[key2] ?? '').trim();
    if (!ai) continue; // AI 没抽到 → 保留本地规则结果
    const before = merged[key2 as keyof Paper];
    const label = COLUMNS.find((c) => c.key === key2)?.label ?? key2;
    merged[key2] = ai;
    const quote = (ev[key2 as PaperField] ?? '').trim();
    fills.push(
      `${label}${typeof before === 'string' && before ? '（覆盖本地）' : ''} ← ${quote ? `原句「${truncate(quote, 70)}」` : 'AI 判定'}`
    );
  }

  if (fills.length === 0) {
    // AI 通了但什么都没抽到：也计入冷却，否则每次上传都要白等一轮
    armCooldown(key);
    return {
      paper: local,
      aiUsed: false,
      aiNotice: `${AI_UNAVAILABLE_NOTICE}（模型未返回可用字段）`,
      skippedByCooldown: false,
      aborted: false,
    };
  }

  failedAt.delete(key); // 成功一次就解除冷却
  notes.push(`AI 抽取（置信度 ${Math.round(clamp01(result.confidence) * 100)}%）：${fills.join('；')}`);
  merged.extractNote = notes.join('；');
  merged.extractMode = 'ai';
  merged.updatedAt = Date.now();
  return { paper: merged, aiUsed: true, aiNotice: '', skippedByCooldown: false, aborted: false };
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function clamp01(n: number): number {
  if (typeof n !== 'number' || Number.isNaN(n)) return 0;
  return Math.min(1, Math.max(0, n));
}
