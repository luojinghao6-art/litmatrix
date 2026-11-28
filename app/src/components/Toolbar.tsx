import { useEffect, useRef, useState } from 'react';
import type { SortKey } from '../types';

interface Props {
  search: string;
  onSearch: (v: string) => void;
  sort: SortKey;
  onSort: (v: SortKey) => void;
  onAdd: () => void;
  onExport: (fmt: 'csv' | 'md' | 'bib') => void;
  /** 卡片 / 表格 视图切换（手机端不显示切换，固定卡片） */
  view: 'cards' | 'table';
  onViewChange: (v: 'cards' | 'table') => void;
  total: number;
  shown: number;
  aiEnabled: boolean;
  onAiChange: (v: boolean) => void;
  onShare: () => void;
  cloudReady: boolean;
}

const btn = 'inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-3 py-1.5 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3d5afe]/30 disabled:cursor-not-allowed disabled:opacity-40';
const btnQuiet = `${btn} border-[#e9e7e1] bg-white text-[#4a4a44] hover:border-[#d5d2c9] hover:text-[#3d5afe]`;
const btnPrimary = `${btn} border-[#3d5afe] bg-[#3d5afe] font-medium text-white hover:bg-[#2f49e0]`;

const FORMATS = [
  { key: 'csv', label: 'CSV' },
  { key: 'md', label: 'Markdown' },
  { key: 'bib', label: 'BibTeX' },
] as const;

/** 顶部工作栏：搜索 / 排序 / 添加 / 视图切换 / 导出菜单 / AI 开关 / 分享 */
export default function Toolbar({
  search,
  onSearch,
  sort,
  onSort,
  onAdd,
  onExport,
  view,
  onViewChange,
  total,
  shown,
  aiEnabled,
  onAiChange,
  onShare,
  cloudReady,
}: Props) {
  const [exportOpen, setExportOpen] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);
  const empty = shown === 0;

  useEffect(() => {
    if (!exportOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!exportRef.current?.contains(e.target as Node)) setExportOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [exportOpen]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        value={search}
        onChange={(e) => onSearch(e.target.value)}
        placeholder="搜索题目 / 方法 / 数据集…"
        aria-label="搜索论文"
        className="w-52 rounded-lg border border-[#e9e7e1] bg-white px-3 py-1.5 text-[16px] outline-none placeholder:text-[#a3a29a] focus:border-[#3d5afe] focus:ring-2 focus:ring-[#3d5afe]/15 md:w-56 md:text-sm"
      />
      <select
        value={sort}
        onChange={(e) => onSort(e.target.value as SortKey)}
        aria-label="排序方式"
        className="rounded-lg border border-[#e9e7e1] bg-white px-2 py-1.5 text-[16px] text-[#4a4a44] outline-none focus:border-[#3d5afe] md:text-sm"
      >
        <option value="default">默认排序</option>
        <option value="yearDesc">年份 ↓ 新在前</option>
        <option value="yearAsc">年份 ↑ 旧在前</option>
        <option value="method">按方法排序</option>
      </select>
      <button className={btnPrimary} onClick={onAdd}>
        ＋ 添加论文
      </button>

      <div className="hidden overflow-hidden rounded-lg border border-[#e9e7e1] bg-white md:flex" role="group" aria-label="视图切换">
        {(['cards', 'table'] as const).map((v) => (
          <button
            key={v}
            onClick={() => onViewChange(v)}
            aria-pressed={view === v}
            className={`px-3 py-1.5 text-sm transition ${
              view === v ? 'bg-[#3d5afe] font-medium text-white' : 'text-[#4a4a44] hover:bg-[#f3f2ee]'
            }`}
          >
            {v === 'cards' ? '卡片' : '表格'}
          </button>
        ))}
      </div>

      <div ref={exportRef} className="relative">
        <button
          className={btnQuiet}
          disabled={empty}
          aria-haspopup="menu"
          aria-expanded={exportOpen}
          title={empty ? '当前没有可导出的行' : ''}
          onClick={() => setExportOpen((o) => !o)}
        >
          导出 ▾
        </button>
        {exportOpen && (
          <div
            role="menu"
            className="absolute right-0 top-full z-30 mt-1 w-32 overflow-hidden rounded-lg border border-[#e9e7e1] bg-white py-1 shadow-lg"
          >
            {FORMATS.map((f) => (
              <button
                key={f.key}
                role="menuitem"
                className="block w-full px-3 py-2 text-left text-sm text-[#4a4a44] hover:bg-[#f3f2ee]"
                onClick={() => {
                  setExportOpen(false);
                  onExport(f.key);
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <button
        className={btnQuiet}
        onClick={onShare}
        disabled={empty || !cloudReady}
        title={
          !cloudReady
            ? '未配置后端（构建时注入 VITE_API_BASE），分享已禁用；本地导出与编辑不受影响'
            : empty
              ? '当前没有可分享的行'
              : '保存当前矩阵到后端，生成 10 位分享码'
        }
      >
        分享
      </button>

      <span className="flex items-center gap-2 text-xs text-[#6b6b64]" role="group" aria-label="AI 增强抽取开关">
        <button
          type="button"
          role="switch"
          aria-checked={cloudReady && aiEnabled}
          disabled={!cloudReady}
          aria-label="AI 增强抽取：新增论文时调用后端 /api/extract，失败自动回退本地规则"
          title={!cloudReady ? '未配置后端地址，AI 增强不可用' : ''}
          onClick={() => onAiChange(!aiEnabled)}
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3d5afe]/40 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 ${
            aiEnabled && cloudReady ? 'bg-[#3d5afe]' : 'bg-[#d9d7d0]'
          }`}
        >
          <span
            className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform${
              aiEnabled && cloudReady ? ' translate-x-4' : ''
            }`}
          />
        </button>
        <span className="whitespace-nowrap">
          AI
          <span className={`ml-1 ${!cloudReady ? 'text-[#a3a29a]' : aiEnabled ? 'text-[#3d5afe]' : 'text-[#8f8f88]'}`}>
            {!cloudReady ? '未配置' : aiEnabled ? '开' : '关'}
          </span>
        </span>
      </span>

      <span className="ml-auto text-xs text-[#8f8f88]">
        共 {total} 篇{shown !== total ? ` · 显示 ${shown} 篇` : ''}
      </span>
    </div>
  );
}
