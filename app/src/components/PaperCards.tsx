import { memo } from 'react';
import type { Paper } from '../types';
import { COLUMNS } from '../types';
import { safeExternalUrl } from '../url';

interface Props {
  papers: Paper[];
  selected: Set<string>;
  highlightId: string | null;
  onToggleSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onAdd: () => void;
}

const FIELDS = COLUMNS.map((c) => c.key);

const SOURCE_LABEL: Record<Paper['source'], string> = {
  sample: '内置样例',
  pdf: 'PDF',
  manual: '手动录入',
};

/** 纯占位符号（- — – 及其组合）与空串都算缺失 */
export const isBlankValue = (v: unknown) => {
  const s = String(v ?? '').trim();
  return s === '' || /^[-—–]+$/.test(s);
};

/** 9 个字段中仍缺失的数量（App 的完整度统计共用此判断） */
export const missingCount = (p: Paper) => FIELDS.filter((k) => isBlankValue(p[k])).length;

const Card = memo(function Card({
  p,
  checked,
  highlight,
  onToggleSelect,
  onOpen,
}: {
  p: Paper;
  checked: boolean;
  highlight: boolean;
  onToggleSelect: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const missing = missingCount(p);
  return (
    <article
      id={`row-${p.id}`}
      data-selected={checked ? 'true' : 'false'}
      onClick={() => onOpen(p.id)}
      className={`group relative cursor-pointer rounded-xl border bg-white p-3 transition md:p-3.5 ${
        highlight
          ? 'border-[#3d5afe] ring-2 ring-[#3d5afe]/25'
          : checked
            ? 'border-[#3d5afe]'
            : 'border-[#e9e7e1] hover:-translate-y-0.5 hover:border-[#c9c5ba]'
      }`}
    >
      <label
        className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center md:left-3 md:right-auto md:top-3"
        onClick={(e) => e.stopPropagation()}
        title="勾选加入对比"
      >
        <input
          type="checkbox"
          className="h-4 w-4 accent-[#3d5afe]"
          checked={checked}
          onChange={() => onToggleSelect(p.id)}
          aria-label={`勾选《${p.title || '未命名论文'}》加入对比`}
        />
      </label>

      <div className="min-w-0 pr-8 md:pl-7 md:pr-0">
        <h3 className="line-clamp-2 text-[15px] font-semibold leading-[1.3] text-[#22221f]">
          {p.title || <span className="text-[#a3a29a]">（未命名论文，点开补全）</span>}
        </h3>
        <p className="mt-1 truncate text-[12.5px] leading-4 text-[#8f8f88]">
          {p.year || '—'} · {p.dataset || '—'}
        </p>
        <p className="mt-1.5 line-clamp-2 text-[14.5px] font-semibold leading-[1.45] tabular-nums text-[#33332f]">
          {p.metrics || <span className="font-normal text-[#a3a29a]">指标待填写</span>}
        </p>
        <p className="mt-1 line-clamp-1 text-[12.5px] leading-4 text-[#8f8f88]">
          {p.limitations ? `局限：${p.limitations}` : '局限待补'}
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-1">
          <span className="inline-flex h-5 items-center rounded-full bg-[#f3f2ee] px-2 text-[11px] leading-none text-[#6b6b64]">
            {SOURCE_LABEL[p.source]}
          </span>
          {missing === 0 ? (
            <span className="inline-flex h-5 items-center rounded-full bg-[#e8f5ec] px-2 text-[11px] leading-none text-[#2e7d4f]">
              字段完整
            </span>
          ) : (
            <span className="inline-flex h-5 items-center rounded-full bg-[#f3f2ee] px-2 text-[11px] leading-none text-[#8f8f88]">
              待补 {missing} 项
            </span>
          )}
          {(p.extractNote || safeExternalUrl(p.sourceUrl)) && (
            <span className="inline-flex h-5 items-center rounded-full bg-[#eef1ff] px-2 text-[11px] leading-none text-[#3d5afe]">
              可核对原文
            </span>
          )}
        </div>
      </div>
    </article>
  );
});

/** 默认视图：论文卡片纵向列表；点卡片打开右侧详情面板 */
export default function PaperCards({ papers, selected, highlightId, onToggleSelect, onOpen, onAdd }: Props) {
  return (
    <div className="space-y-3">
      {papers.map((p) => (
        <Card
          key={p.id}
          p={p}
          checked={selected.has(p.id)}
          highlight={highlightId === p.id}
          onToggleSelect={onToggleSelect}
          onOpen={onOpen}
        />
      ))}
      {papers.length === 0 && (
        <div className="rounded-xl border border-[#e9e7e1] bg-white px-4 py-14 text-center">
          <p className="text-sm text-[#8f8f88]">
            没有匹配的论文，试试调整搜索关键词，或点击「＋ 添加论文」导入 PDF / 粘贴摘要。
          </p>
          <button
            className="mt-4 inline-flex min-h-[36px] items-center rounded-lg bg-[#3d5afe] px-4 py-1.5 text-sm font-medium text-white transition hover:bg-[#2f49e0]"
            onClick={onAdd}
          >
            ＋ 添加第一篇论文
          </button>
        </div>
      )}
    </div>
  );
}
