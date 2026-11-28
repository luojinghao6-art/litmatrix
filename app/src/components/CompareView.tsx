import type { Paper } from '../types';
import { COLUMNS } from '../types';
import { exportCsv } from '../exports';

interface Props {
  papers: Paper[];
  onClose: () => void;
}

/** 全屏并排对比：列 = 论文，行 = 字段；顶部可导出对比 CSV */
export default function CompareView({ papers, onClose }: Props) {
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#f6f5f1]">
      <header className="flex items-center gap-3 border-b border-[#e9e7e1] bg-white px-4 py-3">
        <button
          className="rounded-lg border border-[#e9e7e1] px-3 py-1.5 text-sm text-[#4a4a44] hover:border-[#d5d2c9]"
          onClick={onClose}
          data-autofocus
        >
          ← 返回
        </button>
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-[#22221f]">并排对比</h2>
          <p className="text-xs text-[#8f8f88]">
            {papers.length} 篇论文 · {COLUMNS.length} 个维度
          </p>
        </div>
        <button
          className="ml-auto rounded-lg bg-[#3d5afe] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#2f49e0]"
          onClick={() => exportCsv(papers)}
        >
          导出对比表（CSV）
        </button>
      </header>

      <div className="thin-scroll flex-1 overflow-auto p-4 md:p-6">
        <table className="w-full min-w-[640px] border-collapse bg-white text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-30 w-24 min-w-[96px] border-b border-[#e9e7e1] bg-white px-3 py-3 text-left align-bottom text-[11px] font-semibold uppercase tracking-wider text-[#8f8f88] [will-change:transform]">
                字段
              </th>
              {papers.map((p) => (
                <th
                  key={p.id}
                  className="sticky top-0 z-20 min-w-[200px] border-b border-[#e9e7e1] bg-white px-4 py-3 text-left align-top"
                >
                  <span className="line-clamp-2 text-[14px] font-semibold leading-snug text-[#22221f]">
                    {p.title || <span className="font-normal text-[#a3a29a]">（未命名论文）</span>}
                  </span>
                  <span className="mt-1 block text-[12px] font-normal text-[#8f8f88]">
                    {p.year || '—'} · {p.dataset || '—'}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {COLUMNS.filter((c) => c.key !== 'title').map((c) => (
              <tr key={c.key} className="align-top">
                <td className="sticky left-0 z-10 w-24 min-w-[96px] whitespace-nowrap border-b border-[#f1efe8] bg-white px-3 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#8f8f88] [will-change:transform]">
                  {c.label}
                </td>
                {papers.map((p) => (
                  <td
                    key={p.id}
                    className={`border-b border-[#f1efe8] px-4 py-3 text-[13.5px] text-[#33332f] ${
                      c.key === 'metrics' ? 'font-medium leading-[1.8] tabular-nums' : 'leading-[1.65]'
                    }`}
                  >
                    {String(p[c.key] ?? '') || <span className="text-[#a3a29a]">—</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
