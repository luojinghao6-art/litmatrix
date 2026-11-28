import { useEffect, useMemo, useState } from 'react';
import type { Paper, PaperField } from '../types';
import { COLUMNS, TABLE_MIN_WIDTH } from '../types';
import { getMatrix, ApiError } from '../api';
import { exportCsv, exportMarkdown, exportBibtex } from '../exports';
import { formatCreatedAt } from '../formatDate';

interface Props {
  code: string;
  /** 返回本地矩阵（由 App 清掉地址栏里的分享路由） */
  onExit: () => void;
}

const labelOf = (k: PaperField) => COLUMNS.find((c) => c.key === k)?.label ?? k;

/** 后端语义码 → 可读提示 */
function messageOf(err: unknown, code: string): string {
  if (err instanceof ApiError) {
    if (err.code === 'matrix_not_found') return `没有找到分享码 ${code}，请确认 10 位码是否正确（不区分大小写）`;
    if (err.code === 'network_error') return '后端不可达，请确认 Go 服务已启动后再刷新';
    if (err.code === 'timeout') return '读取超时，请刷新重试';
    if (err.code === 'rate_limited') return '请求太频繁，请稍一分钟再刷新';
    if (err.code === 'invalid_code' || err.code === 'bad_code') return '分享码格式不对：应为 10 位字母数字（不含 0/O/1/I）';
    return `读取失败：${err.code}`;
  }
  return '读取失败，请刷新重试';
}

const cellText = 'whitespace-pre-line break-words align-top px-3 py-2 text-[13px] leading-5 text-slate-700';

/**
 * 只读分享视图：全部字段用纯文本渲染（没有 textarea、没有勾选框、没有删除），
 * 不读写 localStorage，所以不会污染或覆盖访问者自己的矩阵。
 */
export default function SharedView({ code, onExit }: Props) {
  const [papers, setPapers] = useState<Paper[] | null>(null);
  const [meta, setMeta] = useState<{ createdAt: number; views: number }>({ createdAt: 0, views: 0 });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setError('');
    setPapers(null);
    getMatrix(code)
      .then((data) => {
        if (dead) return;
        setPapers(data.papers);
        setMeta({ createdAt: data.createdAt, views: data.views });
      })
      .catch((err) => {
        if (!dead) setError(messageOf(err, code.trim().toUpperCase()));
      })
      .finally(() => {
        if (!dead) setLoading(false);
      });
    return () => {
      dead = true;
    };
  }, [code]);

  const createdAtText = useMemo(() => formatCreatedAt(meta.createdAt), [meta.createdAt]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600">
        <span className="mr-2 inline-block h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600" />
        正在读取分享矩阵 {code.trim().toUpperCase()} …
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <p className="text-lg font-semibold text-slate-800">打不开这个分享</p>
          <p className="mt-2 text-sm text-slate-600">{error}</p>
          <button
            className="mt-4 min-h-[36px] rounded-lg bg-indigo-600 px-4 py-1.5 text-sm text-white hover:bg-indigo-700"
            onClick={onExit}
          >
            返回我的矩阵
          </button>
        </div>
      </div>
    );
  }

  const list = papers ?? [];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      <header className="border-b border-amber-200 bg-amber-50">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 sm:px-6">
          <span className="rounded-full bg-amber-200/80 px-3 py-1 text-xs font-semibold text-amber-900">
            来自分享 · 只读
          </span>
          <p className="text-sm text-amber-900">
            分享码 <strong className="font-mono tracking-widest">{code.trim().toUpperCase()}</strong>
            <span className="mx-2 hidden sm:inline">·</span>
            <span className="hidden sm:inline">
              {list.length} 篇 · 创建于 {createdAtText} · 已被查看 {meta.views} 次
            </span>
          </p>
          <button
            className="ml-auto min-h-[32px] rounded-lg border border-amber-300 bg-white px-3 py-1 text-sm text-amber-900 transition hover:bg-amber-100"
            onClick={onExit}
          >
            ← 返回我的矩阵
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] space-y-3 px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-bold tracking-tight text-slate-900">文献矩阵 · 分享副本</h1>
          <span className="ml-auto flex gap-2">
            <button
              className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-3 py-1 text-sm text-slate-700 hover:border-indigo-300 hover:text-indigo-700 disabled:opacity-40"
              onClick={() => exportCsv(list)}
              disabled={list.length === 0}
            >
              导出 CSV
            </button>
            <button
              className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-3 py-1 text-sm text-slate-700 hover:border-indigo-300 hover:text-indigo-700 disabled:opacity-40"
              onClick={() => exportMarkdown(list)}
              disabled={list.length === 0}
            >
              Markdown
            </button>
            <button
              className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-3 py-1 text-sm text-slate-700 hover:border-indigo-300 hover:text-indigo-700 disabled:opacity-40"
              onClick={() => exportBibtex(list)}
              disabled={list.length === 0}
            >
              BibTeX
            </button>
          </span>
        </div>
        <p className="text-xs text-slate-500">
          这是他人保存的副本，不能编辑。想自己维护矩阵请点右上角「返回我的矩阵」——本机数据存在浏览器里，没有被这次访问改动。
        </p>

        {list.length === 0 ? (
          <p className="rounded-lg border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
            这份分享里没有可显示的记录。
          </p>
        ) : (
          <>
            {/* 桌面：只读表格（无勾选列、无操作列、无输入框） */}
            <div className="thin-scroll hidden overflow-auto rounded-xl border border-slate-200 bg-white md:block">
              <table className="table-fixed border-collapse text-sm" style={{ width: TABLE_MIN_WIDTH }}>
                <colgroup>
                  {COLUMNS.map((c) => (
                    <col key={c.key} style={{ width: c.width }} />
                  ))}
                </colgroup>
                <thead>
                  <tr className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
                    {COLUMNS.map((c, i) => (
                      <th
                        key={c.key}
                        scope="col"
                        className={`border-b border-slate-200 px-3 py-2 whitespace-nowrap${
                          i === 0 ? ' sticky left-0 z-10 bg-slate-50' : ''
                        }`}
                      >
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.map((p, idx) => (
                    <tr key={p.id || idx} className="align-top odd:bg-slate-50/60">
                      {COLUMNS.map((c, i) => (
                        <td
                          key={c.key}
                          className={`border-b border-slate-100 align-top${
                            i === 0 ? ' sticky left-0 z-10 bg-white odd:bg-slate-50' : ''
                          }`}
                        >
                          {i === 0 ? (
                            <div className="px-3 py-2">
                              <span className="block text-[13px] font-medium leading-5 text-slate-800">
                                {p[c.key] || '（未填）'}
                              </span>
                              {p.abstract ? (
                                <p className="mt-1 line-clamp-2 text-xs leading-4 text-slate-500">{p.abstract}</p>
                              ) : null}
                            </div>
                          ) : (
                            <div className={cellText}>{p[c.key] || <span className="text-slate-400">—</span>}</div>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* 小屏：只读卡片 */}
            <div className="space-y-3 md:hidden">
              {list.map((p, idx) => (
                <article key={p.id || idx} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <h2 className="text-[15px] font-semibold leading-6 text-slate-900">{p.title || '（未命名论文）'}</h2>
                  <p className="mt-1 text-xs text-slate-600">
                    {[p.year, p.authors].filter(Boolean).join(' · ') || '年份与作者未填'}
                  </p>
                  <dl className="mt-3 space-y-2">
                    {COLUMNS.filter((c) => c.key !== 'title').map((c) => (
                      <div key={c.key}>
                        <dt className="text-xs font-medium text-slate-500">{labelOf(c.key)}</dt>
                        <dd className="mt-0.5 whitespace-pre-line break-words text-[13px] leading-5 text-slate-700">
                          {p[c.key] || '—'}
                        </dd>
                      </div>
                    ))}
                    {p.abstract && (
                      <div>
                        <dt className="text-xs font-medium text-slate-500">原文摘要</dt>
                        <dd className="mt-0.5 line-clamp-3 text-[13px] leading-5 text-slate-600">{p.abstract}</dd>
                      </div>
                    )}
                  </dl>
                </article>
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
