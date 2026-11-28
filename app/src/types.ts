export interface Paper {
  id: string;
  title: string; // 题目
  year: string; // 年份
  authors: string; // 作者
  researchQuestion: string; // 研究问题
  method: string; // 方法
  dataset: string; // 数据集
  metrics: string; // 指标与结果
  conclusion: string; // 主要结论
  limitations: string; // 局限
  abstract?: string; // 原文摘要（解析得到时保留）
  sourceUrl?: string; // 原文链接（如 arXiv）
  extractNote?: string; // 解析命中的原始片段，供用户在详情抽屉核对
  updatedAt?: number; // 最近编辑时间戳，用于多标签页按 id 合并
  source: 'sample' | 'pdf' | 'manual'; // 来源
  extractMode?: 'rule' | 'ai'; // 抽取方式：本地规则 / AI 增强
}

/** 可编辑 / 可导出的 9 个数据列（不含 id、source 及 abstract、updatedAt 等元信息） */
export type PaperField =
  | 'title'
  | 'year'
  | 'authors'
  | 'researchQuestion'
  | 'method'
  | 'dataset'
  | 'metrics'
  | 'conclusion'
  | 'limitations';

export interface ColumnDef {
  key: PaperField;
  label: string;
  width: number; // 建议列宽 px
}

/** 列宽预算：9 列合计 1272px + 勾选列 40px = 1312px（≤1324，1440 视口内可见「局限」列） */
export const TABLE_MIN_WIDTH = 1312;

export const COLUMNS: ColumnDef[] = [
  { key: 'title', label: '题目', width: 200 },
  { key: 'year', label: '年份', width: 76 },
  { key: 'authors', label: '作者', width: 96 },
  { key: 'researchQuestion', label: '研究问题', width: 160 },
  { key: 'method', label: '方法', width: 160 },
  { key: 'dataset', label: '数据集', width: 120 },
  { key: 'metrics', label: '指标与结果', width: 150 },
  { key: 'conclusion', label: '主要结论', width: 160 },
  { key: 'limitations', label: '局限', width: 150 },
];

export type SortKey = 'default' | 'yearDesc' | 'yearAsc' | 'method';

export function emptyPaper(source: Paper['source']): Paper {
  return {
    id: Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
    title: '',
    year: '',
    authors: '',
    researchQuestion: '',
    method: '',
    dataset: '',
    metrics: '',
    conclusion: '',
    limitations: '',
    source,
    extractMode: 'rule',
  };
}
