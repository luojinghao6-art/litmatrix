import { useEffect, useRef, useState } from 'react';
import type { Paper, PaperField } from '../types';
import { safeExternalUrl } from '../url';

interface Props {
  paper: Paper;
  onClose: () => void;
  onChange: (id: string, field: PaperField, value: string) => void;
  /** 请求删除（由 App 弹二次确认） */
  onDelete: () => void;
}

const isEditingElement = () => {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable);
};

const SOURCE_LABEL: Record<Paper['source'], string> = {
  sample: '内置样例',
  pdf: 'PDF 解析',
  manual: '手动录入',
};

/** 抽取方式展示：AI 优先，其次按来源区分，PDF 解析兜底 */
function extractModeLabel(p: Paper): string {
  if (p.extractMode === 'ai') return 'AI 增强抽取';
  if (p.source === 'sample') return '人工整理样例';
  if (p.source === 'manual') return '手动录入';
  return '本地规则 / PDF 解析';
}

/** 链接只展示「域名 + 路径」，过长截断；相对路径原样 */
const displayUrl = (href: string) => {
  let label = href;
  try {
    const u = new URL(href);
    label = u.hostname + u.pathname.replace(/\/$/, '');
  } catch {
    /* 相对路径保持原样 */
  }
  return label.length > 52 ? `${label.slice(0, 52)}…` : label;
};

const ABS_TRUNCATE = 300;

/** 抽取依据：等宽小字，默认 6 行，超出才出现「展开」 */
function NoteBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    setOverflow(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);

  return (
    <>
      <p
        ref={ref}
        className={`mt-1 whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-[#6b6b64] ${
          open ? '' : 'line-clamp-6'
        }`}
      >
        {text}
      </p>
      {(overflow || open) && (
        <button
          type="button"
          className="mt-1 text-[11.5px] text-[#3d5afe] hover:underline"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? '收起' : '展开'}
        </button>
      )}
    </>
  );
}

/** 一个可编辑字段：点击进入编辑态，失焦保存并短暂显示「已保存」 */
function FieldBlock({
  label,
  value,
  rows = 2,
  onCommit,
}: {
  label: string;
  value: string;
  rows?: number;
  onCommit: (v: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const startEdit = () => {
    setDraft(value);
    setEditing(true);
    window.setTimeout(() => taRef.current?.focus(), 0);
  };

  const commit = () => {
    setEditing(false);
    if (draft !== value) onCommit(draft);
    setSaved(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSaved(false), 1200);
  };

  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8f8f88]">{label}</span>
        <span
          aria-live="polite"
          className={`text-[11px] text-[#3d5afe] transition-opacity ${saved ? 'opacity-100' : 'opacity-0'}`}
        >
          已保存
        </span>
      </div>
      {editing ? (
        <textarea
          ref={taRef}
          rows={rows}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          aria-label={label}
          className="w-full resize-none rounded-lg border-2 border-[#3d5afe] bg-white px-3 py-2 text-[13.5px] leading-[1.65] text-[#33332f] outline-none"
        />
      ) : (
        <button
          type="button"
          onClick={startEdit}
          aria-label={`${label}：点击编辑`}
          className="w-full whitespace-pre-wrap break-words rounded-lg border border-transparent px-3 py-2 text-left text-[13.5px] leading-[1.65] text-[#33332f] transition hover:border-[#e9e7e1] hover:bg-[#faf9f6]"
        >
          {value || <span className="text-[#a3a29a]">待填写 · 点击编辑</span>}
        </button>
      )}
    </div>
  );
}

/** 详情面板：桌面右侧 480px 抽屉，手机全屏页；9 个字段直接可编辑 */
export default function DetailPanel({ paper, onClose, onChange, onDelete }: Props) {
  const set = (field: PaperField) => (v: string) => onChange(paper.id, field, v);
  const sourceHref = safeExternalUrl(paper.sourceUrl);
  const [absOpen, setAbsOpen] = useState(false);
  const abstract = paper.abstract ?? '';
  const absLong = abstract.length > ABS_TRUNCATE;

  // Esc 关闭；正在输入时不关闭（避免打断编辑）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isEditingElement()) onClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 hidden bg-black/20 md:block" onClick={onClose} />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`论文详情：${paper.title || '未命名论文'}`}
        className="thin-scroll absolute inset-0 flex flex-col overflow-y-auto bg-white md:inset-y-0 md:left-auto md:right-0 md:w-[480px] md:border-l md:border-[#e9e7e1]"
      >
        <header className="sticky top-0 z-10 flex items-start gap-2 border-b border-[#e9e7e1] bg-white px-4 py-3">
          <button
            className="mt-0.5 shrink-0 rounded-md px-2 py-1 text-sm text-[#4a4a44] hover:bg-[#f3f2ee] md:hidden"
            onClick={onClose}
            aria-label="返回列表"
          >
            ← 返回
          </button>
          <h2 className="min-w-0 flex-1 text-[15px] font-semibold leading-snug text-[#22221f]">
            {paper.title || <span className="text-[#a3a29a]">（未命名论文，可在下方补全题目）</span>}
          </h2>
          <button
            data-autofocus
            className="hidden shrink-0 rounded-md px-2 py-1 text-[#8f8f88] hover:bg-[#f3f2ee] hover:text-[#22221f] md:block"
            aria-label="关闭"
            onClick={onClose}
          >
            ✕
          </button>
        </header>

        <div className="flex-1 space-y-5 px-4 pt-4 pb-24">
          <FieldBlock label="题目" value={paper.title} onCommit={set('title')} />
          <div className="grid grid-cols-2 gap-3">
            <FieldBlock label="年份" rows={1} value={paper.year} onCommit={set('year')} />
            <FieldBlock label="作者" rows={1} value={paper.authors} onCommit={set('authors')} />
          </div>
          <FieldBlock label="研究问题" value={paper.researchQuestion} onCommit={set('researchQuestion')} />
          <FieldBlock label="方法" value={paper.method} onCommit={set('method')} />
          <FieldBlock label="数据集" value={paper.dataset} onCommit={set('dataset')} />
          <FieldBlock label="指标与结果" value={paper.metrics} onCommit={set('metrics')} />
          <FieldBlock label="主要结论" value={paper.conclusion} onCommit={set('conclusion')} />
          <FieldBlock label="局限" value={paper.limitations} onCommit={set('limitations')} />

          <section className="rounded-lg border border-[#f1efe8] bg-[#faf9f6] p-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#8f8f88]">来源与依据</h3>
            <div className="mt-2 space-y-3 text-[12.5px] leading-relaxed text-[#4a4a44]">
              <div className="flex items-center gap-2">
                <span className="text-[#8f8f88]">来源</span>
                <span className="inline-flex h-5 items-center rounded-full bg-[#f3f2ee] px-2 text-[11px] leading-none text-[#6b6b64]">
                  {SOURCE_LABEL[paper.source]}
                </span>
              </div>

              {sourceHref && (
                <div className="flex gap-2">
                  <span className="shrink-0 text-[#8f8f88]">原文链接</span>
                  <a
                    href={sourceHref}
                    target="_blank"
                    rel="noreferrer noopener"
                    title={sourceHref}
                    className="min-w-0 break-all text-[#3d5afe] hover:underline"
                  >
                    {displayUrl(sourceHref)} ↗
                  </a>
                </div>
              )}

              <div className="flex items-center gap-2">
                <span className="text-[#8f8f88]">抽取方式</span>
                {paper.extractMode === 'ai' ? (
                  <span className="inline-flex h-5 items-center rounded-full bg-[#eef1ff] px-2 text-[11px] font-medium leading-none text-[#3d5afe]">
                    {extractModeLabel(paper)}
                  </span>
                ) : (
                  <span>{extractModeLabel(paper)}</span>
                )}
              </div>

              <div>
                <span className="text-[#8f8f88]">抽取依据</span>
                {paper.extractNote ? (
                  <NoteBlock text={paper.extractNote} />
                ) : (
                  <p className="mt-1 text-[#a3a29a]">
                    {paper.source === 'sample'
                      ? '内置样例为人工整理数据，没有自动抽取片段'
                      : paper.source === 'manual'
                        ? '手动录入，没有抽取依据'
                        : '本次解析未记录原文片段'}
                  </p>
                )}
              </div>

              {abstract && (
                <div>
                  <span className="text-[#8f8f88]">原文摘要</span>
                  <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[#6b6b64]">
                    {absLong && !absOpen ? `${abstract.slice(0, ABS_TRUNCATE)}…` : abstract}
                  </p>
                  {absLong && (
                    <button
                      type="button"
                      className="mt-1 text-[11.5px] text-[#3d5afe] hover:underline"
                      onClick={() => setAbsOpen((o) => !o)}
                    >
                      {absOpen ? '收起' : '展开全文'}
                    </button>
                  )}
                </div>
              )}
            </div>
            <p className="mt-3 border-t border-[#f1efe8] pt-2 text-[11px] text-[#a3a29a]">
              所有字段点一下即可改写，失焦自动保存
            </p>
          </section>
        </div>

        <footer className="sticky bottom-0 border-t border-[#e9e7e1] bg-white px-4 py-3">
          <button
            className="w-full rounded-lg border border-[#f0c9c9] px-3 py-2 text-sm font-medium text-[#c0392b] transition hover:bg-[#fdf3f2]"
            onClick={onDelete}
          >
            删除这篇论文
          </button>
        </footer>
      </aside>
    </div>
  );
}
