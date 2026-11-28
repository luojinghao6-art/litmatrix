import type { Paper, SortKey } from './types';
import { emptyPaper } from './types';
import { SAMPLE_PAPERS } from './samples';

export const PAPERS_KEY = 'litmatrix.papers.v1';
export const SORT_KEY = 'litmatrix.sort.v1';

const TEXT_FIELDS = [
  'title',
  'year',
  'authors',
  'researchQuestion',
  'method',
  'dataset',
  'metrics',
  'conclusion',
  'limitations',
] as const;

/** 把任意 JSON 值安全转成字符串（数字转字符串，其余给默认） */
const asText = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';

/**
 * 运行时校验单条记录：非法元素返回 null（丢弃），合法/部分合法的补齐默认值。
 * 目的：即使 localStorage 被别的版本/手工改坏，也不会白屏。
 */
export function coercePaper(raw: unknown): Paper | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const base = emptyPaper('pdf');
  const id = asText(r.id) || base.id;
  const p: Paper = { ...base, id };
  for (const f of TEXT_FIELDS) p[f] = asText(r[f]);
  const optional = (f: 'abstract' | 'sourceUrl' | 'extractNote') => {
    const v = asText(r[f]);
    if (v) p[f] = v;
  };
  optional('abstract');
  optional('sourceUrl');
  optional('extractNote');
  p.updatedAt = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : undefined;
  p.source = r.source === 'sample' || r.source === 'pdf' || r.source === 'manual' ? r.source : 'pdf';
  // 旧数据没有该字段：按本地规则处理，不影响读取
  p.extractMode = r.extractMode === 'ai' ? 'ai' : 'rule';
  return p;
}

/** 校验整个数组；结构不可用时返回 null，由调用方回退样例 */
export function parsePapers(rawJson: string | null): Paper[] | null {
  if (!rawJson) return null;
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return null;
    const list = parsed.map(coercePaper).filter((x): x is Paper => x !== null);
    return list;
  } catch {
    return null;
  }
}

export function loadPapers(): Paper[] {
  const list = parsePapers(safeGet());
  return list && list.length > 0 ? list : SAMPLE_PAPERS;
}

function safeGet(): string | null {
  try {
    return localStorage.getItem(PAPERS_KEY);
  } catch {
    return null;
  }
}

/** 保存成功返回 null；失败返回提示语（配额满 / 隐私模式） */
export function savePapers(papers: Paper[]): string | null {
  try {
    localStorage.setItem(PAPERS_KEY, JSON.stringify(papers));
    return null;
  } catch (e) {
    const quota =
      e instanceof DOMException &&
      (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED');
    return quota ? '保存失败：浏览器存储已满' : '保存失败：浏览器存储不可用（可能处于隐私模式）';
  }
}

/** 多标签页合并：按 id 取并集，同 id 冲突时保留 updatedAt 更新的一方；顺序沿用本地 */
export function mergeById(local: Paper[], remote: Paper[]): Paper[] {
  const remoteById = new Map(remote.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const merged: Paper[] = [];
  for (const l of local) {
    const r = remoteById.get(l.id);
    seen.add(l.id);
    if (!r) {
      merged.push(l);
      continue;
    }
    const lt = l.updatedAt ?? 0;
    const rt = r.updatedAt ?? 0;
    merged.push(rt > lt ? r : l);
  }
  for (const r of remote) if (!seen.has(r.id)) merged.push(r);
  return merged;
}

export function resetToSamples(): Paper[] {
  try {
    localStorage.removeItem(PAPERS_KEY);
  } catch {
    /* 忽略：隐私模式下无法删除也不影响恢复样例 */
  }
  return SAMPLE_PAPERS;
}

/* ---------- 排序偏好持久化 ---------- */

const VALID_SORTS: SortKey[] = ['default', 'yearDesc', 'yearAsc', 'method'];

export function loadSort(): SortKey {
  try {
    const v = localStorage.getItem(SORT_KEY);
    return v && (VALID_SORTS as string[]).includes(v) ? (v as SortKey) : 'default';
  } catch {
    return 'default';
  }
}

export function saveSort(s: SortKey): void {
  try {
    localStorage.setItem(SORT_KEY, s);
  } catch {
    /* 偏好写不进去不影响使用 */
  }
}

/* ---------- AI 增强抽取开关（默认关闭，保证纯本地模式优先） ---------- */

export const AI_KEY = 'litmatrix.ai.v1';

export function loadAiEnabled(): boolean {
  try {
    return localStorage.getItem(AI_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveAiEnabled(on: boolean): void {
  try {
    localStorage.setItem(AI_KEY, on ? '1' : '0');
  } catch {
    /* 忽略 */
  }
}
