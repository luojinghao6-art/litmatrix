import type { Paper } from './types';
import { COLUMNS } from './types';

/** BOM 仅用于 CSV（Excel 中文需要）；Markdown / BibTeX 输出纯净文本 */
function download(filename: string, content: string, mime: string, bom = false) {
  const blob = new Blob(bom ? ['\uFEFF' + content] : [content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------- CSV ---------- */

/**
 * 防公式注入：以 = + - @ 及制表符/回车开头的值前置单引号，
 * 避免被 Excel 当成 =cmd|... 之类的公式执行。
 */
function csvCell(raw: unknown): string {
  let v = String(raw ?? '');
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return `"${v.replace(/"/g, '""')}"`;
}

export function exportCsv(papers: Paper[]) {
  const header = COLUMNS.map((c) => csvCell(c.label)).join(',');
  const rows = papers.map((p) => COLUMNS.map((c) => csvCell(p[c.key])).join(','));
  download('文献矩阵.csv', [header, ...rows].join('\r\n'), 'text/csv', true);
}

/* ---------- Markdown ---------- */

const mdCell = (s: string | undefined) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function exportMarkdown(papers: Paper[]) {
  const header = `| ${COLUMNS.map((c) => c.label).join(' | ')} |`;
  const sep = `| ${COLUMNS.map(() => '---').join(' | ')} |`;
  const rows = papers.map((p) => `| ${COLUMNS.map((c) => mdCell(p[c.key])).join(' | ')} |`);
  download('文献矩阵.md', ['# 文献矩阵', '', header, sep, ...rows].join('\n'), 'text/markdown');
}

/* ---------- BibTeX ---------- */

/** 只转义 % _ # { }（含未配对花括号）；引号不做 \" 转义 */
const bibEscape = (s: unknown) => String(s ?? '').replace(/([%_#{}])/g, '\\$1');

const ARXIV_RE = /arxiv\.org\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5})(v\d+)?/i;

/** 依据题名/方法关键词粗分条目类型；综述走 @article */
function entryTypeOf(p: Paper): 'inproceedings' | 'article' {
  const hay = `${p.title} ${p.method} ${p.extractNote ?? ''}`;
  if (/miccai|ipmi|neurips|\bnips\b|icml|iccv|cvpr|eccv|acm mm|conference|proceedings|workshop|symposium/i.test(hay))
    return 'inproceedings';
  return 'article';
}

function bibKey(p: Paper, i: number) {
  const first = (p.authors || 'anon').split(/[,，;；\s]+/)[0].replace(/[^A-Za-z]/g, '') || 'anon';
  return `${first.toLowerCase()}${p.year || ''}${i + 1}`;
}

export function exportBibtex(papers: Paper[]) {
  const entries = papers.map((p, i) => {
    const type = entryTypeOf(p);
    const arxiv = p.sourceUrl?.match(ARXIV_RE);
    const eprint = arxiv ? arxiv[1] + (arxiv[2] ?? '') : '';
    const preprintVenue = eprint ? `arXiv preprint arXiv:${eprint}` : '';
    const doi = p.sourceUrl && /doi\.org\//i.test(p.sourceUrl) ? p.sourceUrl.replace(/^.*doi\.org\//i, '') : '';

    const fields: [string, string][] = [
      ['title', p.title],
      ['author', p.authors], // 保留原样，不额外拼接「等」
      ['year', p.year],
      type === 'inproceedings' ? ['booktitle', preprintVenue] : ['journal', preprintVenue],
      ['doi', doi],
      ['url', p.sourceUrl ?? ''],
      ['eprint', eprint],
      ['archivePrefix', eprint ? 'arXiv' : ''],
      ['abstract', p.abstract ?? ''], // 只放真正的原文摘要
      ['note', p.conclusion], // 主要结论放 note，不冒充 abstract
    ];

    const body = fields
      .filter(([, v]) => v && String(v).trim())
      .map(([k, v]) => `  ${k} = {${bibEscape(v)}}`)
      .join(',\n');
    return `@${type}{${bibKey(p, i)},\n${body}\n}`;
  });
  download('文献矩阵.bib', entries.join('\n\n') + '\n', 'application/x-bibtex');
}
