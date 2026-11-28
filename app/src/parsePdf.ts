import * as pdfjsLib from 'pdfjs-dist';
import type { Paper } from './types.ts';
import { emptyPaper } from './types.ts';

const MAX_BYTES = 20 * 1024 * 1024;
const TITLE_MAX = 200;

// worker 只做一次按需注入：浏览器里动态 import ./pdfWorker（带 ?url 副作用），
// Node 自测环境没有 window，跳过即可，保证本模块仍可被直接导入。
let workerReady = false;
async function ensureWorker() {
  if (workerReady || typeof window === 'undefined') return;
  await import('./pdfWorker.ts');
  workerReady = true;
}

/** 首页按 (baseline, 字号) 聚合出的一行文本 + 该行最大字号 pt + 纵向位置（越大越靠上） */
export interface PdfLine {
  text: string;
  size: number;
  y: number;
}

interface PdfPayload {
  full: string;
  firstPage: string;
  sizeLines: PdfLine[];
  metaTitle?: string;
  metaAuthor?: string;
}

/**
 * 用 pdf.js 提取文本（最多前 6 页）：hasEOL 还原换行 + 首页按字号聚行 + 优先读 metadata。
 * worker 通过 ensureWorker() 按需动态导入，本模块只在真正解析时才把 pdf.js 拉进内存（利于分包）。
 */
export async function extractPdf(
  file: { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> },
  onPage?: (done: number, total: number) => void
): Promise<PdfPayload> {
  if (file.size > MAX_BYTES) throw new Error('文件超过 20MB，请压缩后再试');
  await ensureWorker();
  const data = await file.arrayBuffer();
  const doc = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
  let metaTitle: string | undefined;
  let metaAuthor: string | undefined;
  const pages: string[] = [];
  let sizeLines: PdfLine[] = [];
  try {
    try {
      const meta = await doc.getMetadata();
      const info = meta.info as { Title?: string; Author?: string } | undefined;
      metaTitle = info?.Title?.trim() || undefined;
      metaAuthor = info?.Author?.trim() || undefined;
    } catch {
      /* metadata 缺失不影响解析 */
    }
    const total = Math.min(doc.numPages, 6);
    for (let i = 1; i <= total; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let text = '';
      // 首页：按 (y, 字号) 聚成视觉行，记录每行最大字号
      const lineMap = new Map<string, { parts: { x: number; s: string }[]; size: number; y: number }>();
      for (const it of content.items) {
        const item = it as { str?: string; hasEOL?: boolean; transform?: number[] };
        if (typeof item.str !== 'string') continue;
        text += item.str + (item.hasEOL ? '\n' : ' ');
        if (i === 1 && item.transform && item.str.trim()) {
          const [a, b, c, d, e, f] = item.transform;
          const size = Math.max(Math.hypot(a, b), Math.hypot(c, d)); // 抗旋转（含 arXiv 竖排水印）
          const key = `${Math.round(f)}|${size.toFixed(1)}`;
          let ln = lineMap.get(key);
          if (!ln) {
            ln = { parts: [], size, y: f }; // f 越大越靠上
            lineMap.set(key, ln);
          }
          ln.size = Math.max(ln.size, size);
          ln.parts.push({ x: e, s: item.str });
        }
      }
      if (i === 1) {
        sizeLines = [...lineMap.values()]
          .map((ln) => ({
            text: clean(ln.parts.sort((p, q) => p.x - q.x).map((p) => p.s).join(' ')),
            size: Math.round(ln.size * 100) / 100,
            y: ln.y,
          }))
          .sort((l1, l2) => l2.y - l1.y); // 自上而下
      }
      pages.push(text);
      onPage?.(i, total);
    }
  } finally {
    await doc.destroy();
  }
  return { full: pages.join('\n'), firstPage: pages[0] ?? '', sizeLines, metaTitle, metaAuthor };
}

/* ---------------- 规则 + 关键词预填 ---------------- */

// 命中即跳过的噪声行（不区分大小写）；页眉水印、授权声明、竖排 arXiv ID 等
const TITLE_BLACKLIST: RegExp[] = [
  /arxiv/i,
  /provided proper attribution/i,
  /permission to/i,
  /copyright/i,
  /all rights reserved/i,
  /proceedings of/i,
  /preprint/i,
  /under review/i,
  /licen[cs]e/i,
  /creative commons/i,
  /\bdoi\b/i,
  /correspondence/i,
  /^\d+$/,
  /^\s*$/,
];

const isBlacklistLine = (l: string) => TITLE_BLACKLIST.some((re) => re.test(l));

// 单位/致谢行特征，避免把机构行当作者
const AFFILIATION_RE =
  /research|university|institute|department|laborator|brain|mountain view|google|facebook|microsoft|work performed|equally|contributed|abstract|introduction|keywords/i;

const YEAR4 = /\b(19|20)\d{2}\b/;
const VENUE_RE =
  /conference|proceedings|workshop|symposium|neurips|\bnips\b|icml|iccv|cvpr|eccv|miccai|copyright|©|transactions|international journal/i;

/**
 * 首页年份：会议/版权信息行 > arXiv 水印日期行 > 首页出现最多的年份 > 首个年份。
 * 始终返回完整 4 位（match[0]），不会出现 "20"。
 */
export function pickYear(pageText: string, orderedLines: string[]): { year: string; note: string } {
  const venueLine = orderedLines.find(
    (l) => YEAR4.test(l) && VENUE_RE.test(l) && !/arxiv:|preprint|under review/i.test(l)
  );
  if (venueLine) {
    const m = venueLine.match(YEAR4)![0];
    return { year: m, note: `年份命中：会议/版权信息行「${clean(venueLine).slice(0, 120)}」` };
  }
  const stampLine = orderedLines.find((l) => /arxiv:\d{4}\.\d{4,5}/i.test(l));
  if (stampLine) {
    const ys = stampLine.match(/\b(19|20)\d{2}\b/g);
    if (ys?.length) return { year: ys[ys.length - 1], note: `年份命中：arXiv 水印日期「${clean(stampLine).slice(0, 120)}」` };
  }
  const all: string[] = pageText.match(/\b(19|20)\d{2}\b/g) ?? [];
  if (all.length === 0) return { year: '', note: '' };
  const freq = new Map<string, number>();
  for (const y of all) freq.set(y, (freq.get(y) ?? 0) + 1);
  let best: string = all[0];
  let bestCount = 0;
  for (const [y, c] of freq) {
    if (c > bestCount) {
      best = y;
      bestCount = c;
    }
  }
  return { year: best, note: `年份命中：首页最高频四位年份「${best}」（出现 ${bestCount} 次 / 共 ${all.length} 个年份）` };
}

const METHOD_RULES: [RegExp, string][] = [
  [/\b(vision transformer|vit)\b/i, 'Vision Transformer (ViT)'],
  [/\bswin\b/i, 'Swin Transformer'],
  [/\btransunet\b/i, 'TransUNet'],
  [/\bunetr\b/i, 'UNETR'],
  [/\btransformer\b/i, 'Transformer'],
  [/\battention\b/i, '注意力机制'],
  [/\bu-?net\b/i, 'U-Net'],
  [/\bcnn|convolutional\b/i, '卷积神经网络'],
  [/\bresnet\b/i, 'ResNet'],
  [/\bgan\b/i, '生成对抗网络'],
  [/\bclip\b/i, 'CLIP'],
  [/\bself-?supervised\b/i, '自监督学习'],
  [/\bfew-?shot\b/i, '小样本学习'],
  [/\bsegmentation\b/i, '图像分割'],
  [/\bclassificat/i, '图像分类'],
  [/\bdetect/i, '目标检测'],
  [/\bregistration\b/i, '图像配准'],
];

const DATASET_CANDIDATES = [
  'CVC-ClinicDB', 'MIMIC-III', 'ChestX-ray', 'ChestXray', 'HAM10000', 'FastMRI',
  'MedMNIST', 'BraTS', 'CheXpert', 'ISIC', 'ACDC', 'ADNI', 'LUNA16', 'LUNA',
  'BTCV', 'Synapse', 'Kvasir', 'IDRID', 'APTOS', 'ISLES', 'LiTS', 'GlaS',
  'PH2', 'OCTA', 'OCT', 'CVC', 'MIMIC', 'ImageNet', 'MSD',
];

const METRIC_PATTERN =
  /\b(Dice|AUC|Acc(?:uracy)?|Sensitivity|Specificity|IoU|mIoU|mAP|F1[- ]score|Precision|Recall)\b[^.\n]{0,24}?(\d{1,3}(?:\.\d+)?\s?%?)/gi;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 按字号取标题：元数据 Title 优先，否则取首页字号最大且非黑名单的（连续）行 */
export function pickTitleFromSizeLines(
  lines: PdfLine[],
  metaTitle?: string
): { title: string; note: string } {
  if (metaTitle)
    return { title: clean(metaTitle).slice(0, TITLE_MAX), note: `题名取自 PDF 元数据 Title：「${clean(metaTitle)}」` };
  const good = lines.filter((l) => l.text.length >= 2 && !isBlacklistLine(l.text));
  if (good.length === 0) return { title: '', note: '' };
  const maxSize = Math.max(...good.map((l) => l.size));
  const titleLines: PdfLine[] = [];
  let started = false;
  for (const l of good) {
    const sameSize = l.size >= maxSize - 0.6;
    if (!started) {
      if (sameSize) {
        started = true;
        titleLines.push(l);
      }
      continue;
    }
    if (sameSize && titleLines.length < 3) titleLines.push(l);
    else break;
  }
  if (titleLines.length === 0) return { title: '', note: '' };
  const title = clean(titleLines.map((l) => l.text).join(' ')).slice(0, TITLE_MAX);
  return {
    title,
    note: `题名命中：首页字号最大行（约 ${maxSize.toFixed(1)}pt${titleLines.length > 1 ? `，合并 ${titleLines.length} 行` : ''}）「${title}」`,
  };
}

interface PrefillOpts {
  firstPageText?: string;
  metaTitle?: string;
  metaAuthor?: string;
  fileName?: string;
  /** 已由字号规则算好的题名候选（PDF 路径传入，优先于整行启发式） */
  titleCandidate?: string;
  /** 首页按视觉顺序（自上而下）的行，用于年份/作者定位 */
  orderedLines?: string[];
  extractNote?: string;
}

/** 从纯文本用规则预填字段，抽不到的留空 */
export function prefillFromText(text: string, opts: PrefillOpts = {}): Paper {
  const paper = emptyPaper('pdf');
  const lines = text
    .split(/\n/)
    .map((l) => clean(l))
    .filter(Boolean);
  const notes: string[] = [];
  if (opts.extractNote) notes.push(opts.extractNote);

  // 题目：字号候选 > 元数据 > 首部长行（过滤黑名单、限长）> 文件名
  if (opts.titleCandidate) {
    paper.title = opts.titleCandidate;
  } else if (opts.metaTitle) {
    paper.title = clean(opts.metaTitle).slice(0, TITLE_MAX);
  } else {
    const titleLine = lines.find(
      (l, i) =>
        i < 25 &&
        l.length >= 15 &&
        l.length <= TITLE_MAX &&
        !isBlacklistLine(l) &&
        /[A-Za-z一-龥]{4,}/.test(l)
    );
    paper.title = titleLine ? clean(titleLine).slice(0, TITLE_MAX) : opts.fileName?.replace(/\.pdf$/i, '') ?? '';
  }

  // 年份：只在首页找。优先级 会议/版权行 > arXiv 水印日期 > 首页最高频年份；一律取完整 4 位
  const yearSource = opts.firstPageText ?? text;
  const yearLines = opts.orderedLines && opts.orderedLines.length ? opts.orderedLines : lines;
  const yearHit = pickYear(yearSource, yearLines);
  if (yearHit.year) {
    paper.year = yearHit.year;
    if (yearHit.note) notes.push(yearHit.note);
  }

  // 作者：优先元数据；否则在标题下方 1–3 行找人名行（逗号/and 或 >=2 个人名 token）
  if (opts.metaAuthor) {
    paper.authors = clean(opts.metaAuthor).slice(0, 160);
    notes.push(`作者取自 PDF 元数据 Author：「${clean(opts.metaAuthor)}」`);
  } else {
    const nameTokens = (l: string) => (l.match(/\b[A-Z][a-z]{1,14}\b/g) ?? []).length;
    const ordered = opts.orderedLines && opts.orderedLines.length ? opts.orderedLines : lines;
    const tKey = paper.title.slice(0, 15);
    const tIdx = Math.max(
      ordered.findIndex((l) => tKey && l.includes(tKey)),
      -1
    );
    const from = tIdx >= 0 ? tIdx + 1 : 1;
    for (let i = from; i < Math.min(from + 4, ordered.length); i++) {
      const l = ordered[i];
      const nt = nameTokens(l);
      if (
        l.length < 150 &&
        !isBlacklistLine(l) &&
        !AFFILIATION_RE.test(l) &&
        !/\d{4}/.test(l) &&
        nt >= 2 &&
        (/,|;|\band\b|等/.test(l) || nt >= 3)
      ) {
        paper.authors = clean(l).slice(0, 160);
        notes.push(`作者命中：${tIdx >= 0 ? `标题下方第 ${i - tIdx} 行` : `首页第 ${i + 1} 行`}「${paper.authors}」`);
        break;
      }
    }
  }

  // 方法：关键词命中
  paper.method = METHOD_RULES.filter(([re]) => re.test(text))
    .map(([, name]) => name)
    .slice(0, 4)
    .join('、');

  // 数据集：词边界匹配候选名并归一，剔除被更长候选包含的短名
  const hit = DATASET_CANDIDATES.filter((name) => new RegExp(`\\b${esc(name)}\\b`, 'i').test(text));
  const dedup = hit.filter(
    (name) => !hit.some((other) => other !== name && other.toLowerCase().includes(name.toLowerCase()))
  );
  paper.dataset = dedup.slice(0, 4).join('、');

  // 指标与结果
  const metricHits: string[] = [];
  let m: RegExpExecArray | null;
  METRIC_PATTERN.lastIndex = 0;
  while ((m = METRIC_PATTERN.exec(yearSource + '\n' + text)) && metricHits.length < 4) {
    metricHits.push(`${m[1]} ${m[2].trim()}`);
  }
  paper.metrics = [...new Set(metricHits)].join('；');

  // 摘要：先按行定位 Abstract 段（截到 Keywords / Introduction 之前），再退回整段正则
  const rawLines = text.split('\n');
  const absStart = rawLines.findIndex((l) => /^\s*(abstract|摘要)\b/i.test(l));
  let abstractText = '';
  if (absStart >= 0) {
    const absStop = rawLines.findIndex(
      (l, i) =>
        i > absStart &&
        /^\s*(?:keywords|index terms|ccs concepts|introduction|引言|1[\s.．、]*(?:introduction|引言))/i.test(l.trim())
    );
    abstractText = clean(
      rawLines
        .slice(absStart, absStop > absStart ? absStop : absStart + 30)
        .join('\n')
        .replace(/^\s*(abstract|摘要)\s*[—:.]?\s*/i, '')
    ).slice(0, 2000);
  }
  if (abstractText.length < 80) {
    const absMatch = text.match(
      /abstract\s*[—:.]?\s*([\s\S]{100,1500}?)(?:\n\s*(?:keywords|index terms|1[\s.．、]*(?:introduction|引言))|$)/i
    );
    if (absMatch) abstractText = clean(absMatch[1]);
  }
  if (abstractText.length >= 40) paper.abstract = abstractText;

  const splitSentences = (s: string) =>
    clean(s)
      .split(/(?<=[.。!?！？])\s+/)
      .map((x) => clean(x))
      .filter((x) => x.length > 25);
  // 噪声句（版权声明、水印、页码…）不参与兜底，否则会把「granted permission…」当研究问题
  const isNoiseSentence = (s: string) => isBlacklistLine(s) || /^\d+$/.test(s);

  let absSentences = splitSentences(abstractText).filter((s) => !isNoiseSentence(s));
  if (absSentences.length === 0) {
    // 抽不到 Abstract 段时退回首页正文前部，仍能给出可核对的出处
    absSentences = splitSentences(yearSource).filter((s) => !isNoiseSentence(s)).slice(0, 40);
  }

  // 句子级兜底：只填空字段，规则已命中的值一律不覆盖；来源句子写进 extractNote 供用户核对
  type Fillable = 'researchQuestion' | 'conclusion' | 'metrics' | 'limitations';
  const FIELDS: Record<Fillable, string> = {
    researchQuestion: '研究问题',
    conclusion: '主要结论',
    metrics: '指标与结果',
    limitations: '局限',
  };
  const readField = (k: Fillable) => paper[k];
  const writeField = (k: Fillable, v: string) => {
    if (k === 'researchQuestion') paper.researchQuestion = v;
    else if (k === 'conclusion') paper.conclusion = v;
    else if (k === 'metrics') paper.metrics = v;
    else paper.limitations = v;
  };
  const FALLBACK_RULES: [Fillable, RegExp, number][] = [
    [
      'researchQuestion',
      /we propose|we present|we develop|we study|this paper|in this paper|本文提出|我们提出|本文研究|针对/i,
      200,
    ],
    ['conclusion', /outperform|improve|achiev|results? show|experiments? (?:show|demonstrate)|demonstrat|实验表明|结果表明|优于|提升/i, 200],
    [
      'metrics',
      /\b(?:dice|iou|accuracy|auc|bleu|psnr|sensitivity|specificity|precision|recall|f1)\b|\d+(?:\.\d+)?\s?%/i,
      160,
    ],
    // 局限只认明确的负面/不足表述，命不中就留空，不做猜测
    ['limitations', /limitation|have not|has not|remains|尚未|不足|难以/i, 200],
  ];
  const usedSentences = new Set<string>();
  for (const [field, re, cap] of FALLBACK_RULES) {
    if (readField(field)) continue;
    const sent = absSentences.find((s) => !usedSentences.has(s) && re.test(s));
    if (sent) {
      usedSentences.add(sent); // 同一句不复用到两个字段，避免结论与指标雷同
      const quote = sent.length > 90 ? `${sent.slice(0, 90)}…` : sent;
      writeField(field, sent.slice(0, cap));
      notes.push(`${FIELDS[field]} ← 摘要句「${quote}」`);
    }
  }

  if (!paper.limitations) {
    const lim = text.match(/(?:limitation|future work)[^.]{10,220}\./i);
    if (lim) {
      paper.limitations = clean(lim[0]).slice(0, 220);
      notes.push(`局限 ← 正文「${clean(lim[0]).slice(0, 90)}…」`);
    }
  }

  if (notes.length) paper.extractNote = notes.join('；');
  return paper;
}

/** 解析一个 PDF，同时返回提取到的全文（AI 增强时复用文本，不必二次解析） */
export async function parsePdfDetailed(
  file: { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> },
  onPage?: (done: number, total: number) => void
): Promise<{ paper: Paper; text: string }> {
  const payload = await extractPdf(file, onPage);
  if (!payload.full.trim()) throw new Error(`${file.name} 未能提取到文本（可能是扫描件）`);
  const cand = pickTitleFromSizeLines(payload.sizeLines, payload.metaTitle);
  const paper = prefillFromText(payload.full, {
    firstPageText: payload.firstPage,
    metaAuthor: payload.metaAuthor,
    fileName: file.name,
    titleCandidate: cand.title,
    orderedLines: payload.sizeLines.map((l) => l.text).filter(Boolean),
    extractNote: cand.note,
  });
  paper.source = 'pdf';
  return { paper, text: payload.full };
}

/** 解析一个 PDF 文件为 Paper（失败抛错由调用方处理） */
export async function parsePdfFile(
  file: { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> },
  onPage?: (done: number, total: number) => void
): Promise<Paper> {
  const { paper } = await parsePdfDetailed(file, onPage);
  return paper;
}
