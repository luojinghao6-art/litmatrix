import { memo, useCallback, useEffect, useRef } from 'react';
import type { ChangeEvent } from 'react';
import type { Paper, PaperField } from '../types';
import { COLUMNS, TABLE_MIN_WIDTH } from '../types';

interface Props {
  papers: Paper[];
  selected: Set<string>;
  highlightId: string | null;
  onChange: (id: string, field: PaperField, value: string) => void;
  onToggleSelect: (id: string) => void;
  onOpenDetail: (id: string) => void;
  onDelete: (id: string) => void;
}

interface CellProps {
  value: string;
  rowId: string;
  field: PaperField;
  label: string;
  /** 年份这类短值不允许折行（否则 2021 会被挤成「202 / 1」） */
  nowrap?: boolean;
  onChange: (id: string, field: PaperField, value: string) => void;
}

/** 单元格输入框：自动增高（上限 120px，超出才内部滚动），即改即存；memo 抗整表重渲染 */
const Cell = memo(function Cell({ value, rowId, field, label, nowrap, onChange }: CellProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    // border-box：scrollHeight 不含上下边框，补上 offset-client 的差值，避免末行被裁 2px
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + border, 120)}px`;
  }, [value]);
  const handle = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => onChange(rowId, field, e.target.value),
    [onChange, rowId, field]
  );
  return (
    <textarea
      ref={ref}
      className={nowrap ? 'cell-input whitespace-nowrap' : 'cell-input'}
      rows={1}
      value={value}
      aria-label={`${label}（点击编辑）`}
      placeholder="点击填写…"
      onChange={handle}
    />
  );
});

interface RowProps {
  p: Paper;
  selected: boolean;
  highlight: boolean;
  onChange: (id: string, field: PaperField, value: string) => void;
  onToggleSelect: (id: string) => void;
  onOpenDetail: (id: string) => void;
  onDelete: (id: string) => void;
}

const Row = memo(function Row({
  p,
  selected,
  highlight,
  onChange,
  onToggleSelect,
  onOpenDetail,
  onDelete,
}: RowProps) {
  return (
    <tr
      id={`row-${p.id}`}
      data-selected={selected ? 'true' : 'false'}
      className={`matrix-row border-b border-slate-100 align-top last:border-0 ${
        highlight ? 'animate-pulse bg-amber-50' : ''
      }`}
    >
      <td className="sticky left-0 z-10 bg-white px-2 py-2 text-center">        <input
          type="checkbox"
          className="h-4 w-4 accent-indigo-600"
          checked={selected}
          onChange={() => onToggleSelect(p.id)}
          aria-label={`勾选《${p.title || '未命名论文'}》加入对比`}
        />
      </td>
      {COLUMNS.map((c, i) => (
        <td
          key={c.key}
          className={`relative px-1 py-1 ${
            i === 0 ? 'sticky left-10 z-[9] border-r border-slate-200 bg-white' : ''
          } ${c.key === 'year' ? 'min-w-[76px] whitespace-nowrap' : ''}`}
        >
          <Cell
            value={String(p[c.key] ?? '')}
            rowId={p.id}
            field={c.key}
            label={c.label}
            nowrap={c.key === 'year'}
            onChange={onChange}
          />
          {i === 0 && (
            <>
              {/* 悬停出现铅笔，提示「这里可以编辑」 */}
              <span className="pencil pointer-events-none absolute right-2 top-1.5 text-xs text-slate-500">
                ✎
              </span>
              <div className="flex gap-1 px-2 pb-1 pt-0.5 text-xs">
                <button
                  className="min-h-[26px] rounded px-2 py-1 text-slate-600 transition hover:bg-indigo-50 hover:text-indigo-700"
                  onClick={() => onOpenDetail(p.id)}
                >
                  详情
                </button>
                <button
                  className="min-h-[26px] rounded px-2 py-1 text-rose-600 transition hover:bg-rose-50"
                  onClick={() => onDelete(p.id)}
                >
                  删除
                </button>
              </div>
            </>
          )}
        </td>
      ))}
    </tr>
  );
});

export default function MatrixTable({
  papers,
  selected,
  highlightId,
  onChange,
  onToggleSelect,
  onOpenDetail,
  onDelete,
}: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  // 底部常驻横向滚动条：与表格滚动区双向同步，长表不用滚到底才能横移
  useEffect(() => {
    const box = boxRef.current;
    const bar = barRef.current;
    if (!box || !bar) return;
    let lock = false;
    const sync = (from: HTMLElement, to: HTMLElement) => () => {
      if (lock) return;
      lock = true;
      to.scrollLeft = from.scrollLeft;
      requestAnimationFrame(() => {
        lock = false;
      });
    };
    const a = sync(box, bar);
    const b = sync(bar, box);
    box.addEventListener('scroll', a);
    bar.addEventListener('scroll', b);
    return () => {
      box.removeEventListener('scroll', a);
      bar.removeEventListener('scroll', b);
    };
  }, []);

  return (
    <div className="hidden md:block">
      <div
        ref={boxRef}
        className="thin-scroll overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm"
      >
        <table className="table-fixed border-collapse text-left" style={{ width: TABLE_MIN_WIDTH }}>
          <colgroup>
            <col style={{ width: 40 }} />
            {COLUMNS.map((c) => (
              <col key={c.key} style={{ width: c.width }} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
              <th className="sticky left-0 z-20 bg-slate-50 px-2 py-3">
                <span className="sr-only">勾选对比</span>
                ☑
              </th>
              {COLUMNS.map((c, i) => (
                <th key={c.key} className={`px-3 py-3 ${i === 0 ? 'sticky left-10 z-20 border-r border-slate-200 bg-slate-50' : ''} ${c.key === 'year' ? 'min-w-[76px] whitespace-nowrap' : ''}`}>
                  <span className="whitespace-nowrap">{c.label}</span>
                  {i === 0 && <span className="mt-0.5 block whitespace-normal text-[11px] font-normal text-slate-500">点击单元格编辑</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {papers.map((p) => (
              <Row
                key={p.id}
                p={p}
                selected={selected.has(p.id)}
                highlight={highlightId === p.id}
                onChange={onChange}
                onToggleSelect={onToggleSelect}
                onOpenDetail={onOpenDetail}
                onDelete={onDelete}
              />
            ))}
            {papers.length === 0 && (
              <tr>
                <td colSpan={COLUMNS.length + 1} className="px-4 py-16 text-center text-sm text-slate-500">
                  没有匹配的论文，试试调整搜索关键词，或点击「添加论文」导入 PDF。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div
        ref={barRef}
        aria-hidden="true"
        className="thin-scroll sticky bottom-0 z-30 -mt-px overflow-x-auto rounded-b-xl border-t border-slate-200 bg-white/95 backdrop-blur"
      >
        <div style={{ width: TABLE_MIN_WIDTH, height: 12 }} />
      </div>
    </div>
  );
}
