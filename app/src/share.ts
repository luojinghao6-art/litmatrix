import type { Paper } from './types';
import { COLUMNS } from './types';

/**
 * 与后端 sanitizePaper 完全同一套上限（server/handlers.go：shortFieldMax=2000、textFieldMax=4000、id=64）。
 * 后端是静默截断的——前端先按同样规则截断并告诉用户截了几处，避免「云端和本地不一样」这种暗坑（审计第 12 条）。
 * 长度用码点计数（Array.from），与 Go 的 rune 计数一致，emoji/生僻字不会算错。
 */
export const SHORT_FIELD_MAX = 2000;
export const TEXT_FIELD_MAX = 4000;
export const ID_MAX = 64;

function clip(s: string, max: number): { value: string; cut: boolean } {
  const arr = Array.from(s);
  return arr.length > max ? { value: arr.slice(0, max).join(''), cut: true } : { value: s, cut: false };
}

export interface SharePayload {
  papers: Paper[];
  /** 被截断的字段数量（0 = 一模一样） */
  truncated: number;
  /** 实际上传的字段名，供弹窗文案与自测核对 */
  fields: string[];
}

/**
 * 组装上传载荷（审计第 13 条）：默认只上传 9 个数据列 + 内部 id，
 * **不带** abstract / extractNote / sourceUrl / source / updatedAt，
 * PDF 原文与解析备注始终留在本机。需要分享摘要时由调用方显式打开 withAbstract。
 */
export function buildSharePayload(papers: Paper[], withAbstract = false): SharePayload {
  let truncated = 0;
  const out: Paper[] = papers.map((p) => {
    const base = {} as Paper;
    const id = clip(String(p.id ?? ''), ID_MAX);
    if (id.cut) truncated++;
    base.id = id.value;
    for (const c of COLUMNS) {
      const v = clip(String(p[c.key] ?? ''), SHORT_FIELD_MAX);
      if (v.cut) truncated++;
      base[c.key] = v.value;
    }
    if (withAbstract && p.abstract) {
      const a = clip(p.abstract, TEXT_FIELD_MAX);
      if (a.cut) truncated++;
      base.abstract = a.value;
    }
    return base;
  });
  return {
    papers: out,
    truncated,
    fields: [...COLUMNS.map((c) => c.key), 'id', ...(withAbstract ? ['abstract'] : [])],
  };
}

/** 稳定内容哈希（FNV-1a，32bit）：同样的矩阵内容算出同样的串，用于幂等键 */
export function contentHash(payload: Paper[]): string {
  // 键顺序固定，避免同一份数据因对象键序不同算出不同哈希
  const s = payload
    .map((p) => COLUMNS.map((c) => `${c.key}=${String(p[c.key] ?? '')}`).join('\u001f') + `\u001e${p.abstract ?? ''}`)
    .join('\x00');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const SESSION_KEY = 'litmatrix.shareSession';

/** 一个浏览器标签页会话内稳定的会话号（关掉标签页即换） */
function sessionScope(): string {
  try {
    let v = sessionStorage.getItem(SESSION_KEY);
    if (!v) {
      v = Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem(SESSION_KEY, v);
    }
    return v;
  } catch {
    return 'nosession';
  }
}

/**
 * 幂等键 = 内容哈希 + 会话（审计第 9 条）。
 * 同一份矩阵不论重开弹窗多少次都用同一个键：后端 10 分钟内直接回放第一次的结果，
 * 不会存出第二份，Esc 中断也不会丢码（结果另存在 sessionStorage 里）。
 */
export function idempotencyKeyFor(payload: Paper[]): string {
  return `litmatrix:${contentHash(payload)}:${sessionScope()}`;
}

const CACHE_PREFIX = 'litmatrix.shared.';

/** 保存成功后把码缓存起来，重开弹窗直接展示，不再重复请求 */
export function cacheSharedCode(key: string, code: string): void {
  try {
    sessionStorage.setItem(CACHE_PREFIX + key, code);
  } catch {
    /* 隐私模式写不进去，最多就是重新存一份 */
  }
}

export function readSharedCode(key: string): string {
  try {
    return sessionStorage.getItem(CACHE_PREFIX + key) ?? '';
  } catch {
    return '';
  }
}
