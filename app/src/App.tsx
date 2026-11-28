import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Paper, PaperField, SortKey } from './types';
import { COLUMNS } from './types';
import {
  PAPERS_KEY,
  loadAiEnabled,
  loadPapers,
  loadSort,
  mergeById,
  parsePapers,
  resetToSamples,
  saveAiEnabled,
  savePapers,
  saveSort,
} from './storage';
import { exportCsv, exportMarkdown, exportBibtex } from './exports';
import { API_BASE, API_CONFIGURED } from './config';
import Toolbar from './components/Toolbar';
import MatrixTable from './components/MatrixTable';
import PaperCards, { missingCount } from './components/PaperCards';
import CompareView from './components/CompareView';
import DetailPanel from './components/DetailPanel';
import ConfirmDialog from './components/ConfirmDialog';
import ShareDialog from './components/ShareDialog';
import AiNotice from './components/AiNotice';
import { useMediaQuery } from './hooks/useMediaQuery';

// pdf.js 体积很大：添加抽屉按需加载，解析器再在其内部按需 import，主包不含 pdf.js
const AddPaperDialog = lazy(() => import('./components/AddPaperDialog'));
// 只读分享视图：只有 URL 里带分享码时才会用到
const SharedView = lazy(() => import('./components/SharedView'));

const DATA_KEYS = COLUMNS.map((c) => c.key);

const HERO_STEPS = ['导入论文', '提取 9 个研究字段', '并排比较并导出'];

const yearNum = (p: Paper): number | null => {
  const n = Number.parseInt(p.year, 10);
  return Number.isNaN(n) ? null : n;
};

function detectShareCode(href: string): string | null {
  try {
    const u = new URL(href);
    const inPath = u.pathname.match(/^\/s\/([A-Za-z0-9]{3,10})\/?$/)?.[1];
    const raw =
      inPath ??
      u.searchParams.get('s') ??
      u.searchParams.get('share') ??
      u.hash.match(/^#?s=([A-Za-z0-9]{3,10})/i)?.[1];
    if (!raw) return null;
    const code = raw.toUpperCase();
    return /^[A-Z0-9]{3,10}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

function stripShareFromUrl(): string {
  const u = new URL(window.location.href);
  u.pathname = u.pathname.replace(/^\/s\/[^/]+\/?$/, '/');
  u.searchParams.delete('s');
  u.searchParams.delete('share');
  u.hash = '';
  const q = u.searchParams.toString();
  return `${u.pathname}${q ? `?${q}` : ''}`;
}

interface ConfirmState {
  title: string;
  description?: string;
  confirmText?: string;
  danger?: boolean;
  run: () => void;
}

export default function App() {
  const [papers, setPapers] = useState<Paper[]>(() => loadPapers());
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>(() => loadSort());
  const [view, setView] = useState<'cards' | 'table'>('cards');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [addOpen, setAddOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [parsing, setParsing] = useState('');
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [saveError, setSaveError] = useState('');
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [aiEnabled, setAiEnabled] = useState<boolean>(() => loadAiEnabled());
  const [shareOpen, setShareOpen] = useState(false);
  const [aiNotice, setAiNotice] = useState('');
  const [shareCode, setShareCode] = useState<string | null>(() => detectShareCode(window.location.href));
  const toastTimer = useRef<number | undefined>(undefined);
  const isDesktop = useMediaQuery('(min-width: 768px)');

  const notifyAi = useCallback((msg: string) => setAiNotice(msg), []);
  const dismissAi = useCallback(() => setAiNotice(''), []);
  const retryAi = useCallback(() => {
    import('./enhance')
      .then((m) => m.clearAiCooldown())
      .catch(() => undefined);
    setAiNotice('');
    showToast('已解除 AI 冷却，重新添加论文会再次请求 /api/extract');
  }, []);

  useEffect(() => {
    const onPop = () => setShareCode(detectShareCode(window.location.href));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const changeAi = useCallback((v: boolean) => {
    setAiEnabled(v);
    saveAiEnabled(v);
  }, []);

  useEffect(() => {
    if (shareCode) return;
    setSaveError(savePapers(papers) ?? '');
  }, [papers, shareCode]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== PAPERS_KEY) return;
      const remote = parsePapers(e.newValue);
      if (!remote) return;
      setPapers((prev) => {
        const next = mergeById(prev, remote);
        return next.length === prev.length && next.every((p, i) => p === prev[i]) ? prev : next;
      });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const showToast = (msg: string) => {
    window.clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = window.setTimeout(() => setToast(''), 4000);
  };

  /** 新卡片高亮 1 秒 */
  useEffect(() => {
    if (!highlightId) return;
    const t = window.setTimeout(() => setHighlightId(null), 1000);
    return () => window.clearTimeout(t);
  }, [highlightId]);

  const shown = useMemo(() => {
    let list = papers;
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((p) => DATA_KEYS.some((k) => String(p[k] ?? '').toLowerCase().includes(q)));
    }
    if (sort !== 'default') {
      list = [...list];
      const nullsLast = (a: number | null, b: number | null, dir: 1 | -1) => {
        if (a === null && b === null) return 0;
        if (a === null) return 1;
        if (b === null) return -1;
        return (a - b) * dir;
      };
      if (sort === 'yearDesc') list.sort((p1, p2) => nullsLast(yearNum(p1), yearNum(p2), -1));
      if (sort === 'yearAsc') list.sort((p1, p2) => nullsLast(yearNum(p1), yearNum(p2), 1));
      if (sort === 'method') list.sort((a, b) => (a.method || '').localeCompare(b.method || '', 'zh'));
    }
    return list;
  }, [papers, search, sort]);

  const changeSort = useCallback((s: SortKey) => {
    setSort(s);
    saveSort(s);
  }, []);

  const update = useCallback((id: string, field: PaperField, value: string) => {
    setPapers((prev) =>
      prev.map((p) => (p.id === id ? { ...p, [field]: value, updatedAt: Date.now() } : p))
    );
  }, []);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else if (n.size >= 3) {
        setToast('对比最多支持 3 篇，请先取消勾选一篇');
        return prev;
      } else n.add(id);
      return n;
    });
  }, []);

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  const remove = useCallback((id: string) => {
    setPapers((prev) => prev.filter((p) => p.id !== id));
    setSelected((prev) => {
      const n = new Set(prev);
      n.delete(id);
      return n;
    });
    setDetailId((d) => (d === id ? null : d));
  }, []);

  const requestDelete = useCallback(
    (id: string) => {
      const target = papers.find((p) => p.id === id);
      setConfirmState({
        title: '删除这篇论文？',
        description: `「${(target?.title || '未命名论文').slice(0, 40)}」将从矩阵中移除，此操作不可撤销。`,
        confirmText: '删除',
        danger: true,
        run: () => remove(id),
      });
    },
    [papers, remove]
  );

  const openDetail = useCallback((id: string) => setDetailId(id), []);
  const closeDetail = useCallback(() => setDetailId(null), []);

  /** 新论文置顶 + 1 秒高亮；opts.openDetail 指定入库后直接打开详情 */
  const addPapers = useCallback((list: Paper[], failedNames: string[] = [], opts?: { openDetail?: string }) => {
    if (list.length) {
      const stamped = list.map((p) => ({ ...p, updatedAt: Date.now() }));
      setPapers((prev) => [...stamped, ...prev]);
      setHighlightId(stamped[0].id);
    }
    setAddOpen(false);
    if (opts?.openDetail) setDetailId(opts.openDetail);
    if (failedNames.length) {
      showToast(`${list.length} 篇成功，${failedNames.length} 篇失败：${failedNames.join('、')}`);
    } else if (list.length) {
      showToast(`已添加 ${list.length} 篇`);
    }
  }, []);

  const handleDrop = useCallback(
    async (files: FileList) => {
      const pdfs = [...files].filter((f) => f.name.toLowerCase().endsWith('.pdf'));
      if (pdfs.length === 0) return;
      const { parsePdfDetailed } = await import('./parsePdf');
      const { enhancePaper, aiFileKey } = await import('./enhance');
      const result: Paper[] = [];
      const failed: string[] = [];
      let notice = '';
      for (let i = 0; i < pdfs.length; i++) {
        setParsing(`正在解析（${i + 1}/${pdfs.length}）${pdfs[i].name}${aiEnabled ? ' · AI 增强中' : ''}`);
        try {
          const { paper, text } = await parsePdfDetailed(pdfs[i]);
          if (!aiEnabled) {
            result.push(paper);
            continue;
          }
          const enh = await enhancePaper(paper, text, { fileKey: aiFileKey(pdfs[i]) });
          result.push(enh.paper);
          if (!enh.aiUsed && enh.aiNotice) notice = enh.aiNotice;
        } catch {
          failed.push(pdfs[i].name);
        }
      }
      setParsing('');
      if (notice) notifyAi(notice);
      if (result.length === 0 && failed.length) {
        showToast(`解析失败：${failed.join('、')}`);
      } else {
        addPapers(result, failed);
      }
    },
    [addPapers, aiEnabled, notifyAi]
  );

  const exitShare = useCallback(() => {
    window.history.pushState({}, '', stripShareFromUrl());
    setShareCode(null);
  }, []);

  const doExport = useCallback(
    (fmt: 'csv' | 'md' | 'bib') => {
      if (shown.length === 0) return;
      if (fmt === 'csv') exportCsv(shown);
      if (fmt === 'md') exportMarkdown(shown);
      if (fmt === 'bib') exportBibtex(shown);
    },
    [shown]
  );

  const restoreSamples = useCallback(() => {
    setConfirmState({
      title: '恢复内置样例？',
      description: '当前矩阵里的修改（含导入的 PDF 结果）会被清除，恢复为内置 8 篇样例。',
      confirmText: '恢复样例',
      run: () => {
        setPapers(resetToSamples());
        setSelected(new Set());
        setDetailId(null);
      },
    });
  }, []);

  const comparePapers = useMemo(() => papers.filter((p) => selected.has(p.id)), [papers, selected]);
  const detail = useMemo(() => papers.find((p) => p.id === detailId) ?? null, [papers, detailId]);
  const completeCount = useMemo(() => papers.filter((p) => missingCount(p) === 0).length, [papers]);

  if (shareCode) {
    return (
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-[#f6f5f1] text-sm text-[#6b6b64]">
            正在加载分享视图…
          </div>
        }
      >
        <SharedView code={shareCode} onExit={exitShare} />
      </Suspense>
    );
  }

  const wide = isDesktop && view === 'table';

  return (
    <div
      className="min-h-screen bg-[#f6f5f1] text-[#22221f]"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.target === e.currentTarget) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        handleDrop(e.dataTransfer.files);
      }}
    >
      {dragOver && (
        <div className="pointer-events-none fixed inset-4 z-[60] flex items-center justify-center rounded-2xl border-2 border-dashed border-[#3d5afe] bg-[#3d5afe]/10 text-lg font-medium text-[#3d5afe]">
          松开鼠标即可解析 PDF
        </div>
      )}
      {parsing && (
        <div className="fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-full bg-[#22221f] px-5 py-2 text-sm text-white">
          <span className="mr-2 inline-block h-3 w-3 animate-spin rounded-full border-2 border-white/40 border-t-white align-middle" />
          {parsing}
        </div>
      )}
      {toast && (
        <div className="fixed left-1/2 top-5 z-[60] -translate-x-1/2 rounded-lg bg-[#22221f] px-5 py-2.5 text-sm text-white">
          {toast}
        </div>
      )}

      <header className="border-b border-[#e9e7e1] bg-white">
        <div className={`mx-auto px-4 py-4 sm:px-6 ${wide ? 'max-w-[1600px]' : 'max-w-[960px]'}`}>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-xl font-bold tracking-tight text-[#22221f]">
              文献矩阵 <span className="text-[#3d5afe]">LitMatrix</span>
            </h1>
            <p className="text-sm text-[#8f8f88]">把一堆论文 PDF 变成一张可横向对比的矩阵表</p>
            <button
              className="ml-auto rounded-md px-2 py-1 text-xs text-[#8f8f88] underline-offset-2 transition hover:bg-[#f3f2ee] hover:text-[#3d5afe] hover:underline"
              onClick={restoreSamples}
            >
              恢复样例数据
            </button>
          </div>
        </div>
      </header>

      <main className={`mx-auto space-y-3 px-4 py-5 sm:px-6 ${wide ? 'max-w-[1600px]' : 'max-w-[960px]'}`}>
        <section className="rounded-xl border border-[#e9e7e1] border-l-[3px] border-l-[#3d5afe] bg-white p-4 sm:p-5">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:gap-6">
            <div className="min-w-0 flex-1">
              <h2 className="text-[15px] font-semibold leading-snug text-[#22221f] sm:text-[16px]">
                {papers.length === 0
                  ? '先从第一篇论文开始，搭起你的研究矩阵'
                  : '把论文 PDF 变成可编辑、可对比、可导出的研究矩阵'}
              </h2>
              <p className="mt-1 text-[13px] leading-relaxed text-[#6b6b64]">
                {papers.length === 0
                  ? '上传 PDF 或粘贴摘要，自动抽出 9 个研究字段；添加后即可并排对比、导出。'
                  : '上传 PDF 或粘贴摘要，自动抽出 9 个研究字段，勾选 2–3 篇就能并排看差异'}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[12.5px] text-[#4a4a44]">
                {HERO_STEPS.map((s, i) => (
                  <Fragment key={s}>
                    {i > 0 && (
                      <span aria-hidden="true" className="text-[#c9c5ba]">
                        →
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#eef1ff] text-[10px] font-semibold text-[#3d5afe]">
                        {i + 1}
                      </span>
                      {s}
                    </span>
                  </Fragment>
                ))}
              </div>
            </div>
            <div className="shrink-0 rounded-lg bg-[#faf9f6] px-3 py-2 md:min-w-[160px] md:text-right">
              <p className="text-[13px] text-[#4a4a44]">
                <span className="text-[15px] font-semibold tabular-nums text-[#22221f]">{papers.length} 篇论文</span>
                <span className="mx-1.5 text-[#d5d2c9]">·</span>
                <span className="tabular-nums font-medium text-[#3d5afe]">{completeCount} 篇字段完整</span>
              </p>
            </div>
          </div>
        </section>
        {aiNotice && (
          <div data-testid="ai-notice">
            <AiNotice message={aiNotice} onDismiss={dismissAi} onRetry={retryAi} />
          </div>
        )}
        <Toolbar
          search={search}
          onSearch={setSearch}
          sort={sort}
          onSort={changeSort}
          onAdd={() => setAddOpen(true)}
          onExport={doExport}
          view={view}
          onViewChange={setView}
          total={papers.length}
          shown={shown.length}
          aiEnabled={aiEnabled}
          onAiChange={changeAi}
          onShare={() => setShareOpen(true)}
          cloudReady={API_CONFIGURED}
        />
        <p className="text-xs text-[#8f8f88]">
          提示：点任意卡片打开右侧详情，字段点一下即可编辑、失焦自动保存 · 勾选 2–3 篇可在底部进入并排对比
          <br />
          AI 增强抽取与保存分享需要本机 Go 后端{API_BASE ? `（默认 ${API_BASE}）` : ''}；后端没启动或模型未配置时会自动回退本地规则，不影响使用。
        </p>
        {saveError && (
          <p className="rounded-lg border border-[#f0c9c9] bg-[#fdf3f2] px-3 py-2 text-sm text-[#c0392b]">
            {saveError}，当前修改只在本次会话中有效，请导出 CSV / Markdown 备份后清理浏览器站点数据。
          </p>
        )}
        {wide ? (
          <MatrixTable
            papers={shown}
            selected={selected}
            highlightId={highlightId}
            onChange={update}
            onToggleSelect={toggleSelect}
            onOpenDetail={openDetail}
            onDelete={requestDelete}
          />
        ) : (
          <PaperCards
            papers={shown}
            selected={selected}
            highlightId={highlightId}
            onToggleSelect={toggleSelect}
            onOpen={openDetail}
            onAdd={() => setAddOpen(true)}
          />
        )}
      </main>

      <footer className="mx-auto max-w-[900px] space-y-1 px-4 pb-24 text-center text-xs text-[#8f8f88] sm:px-6">
        <p>
          默认纯本地：数据只存在本机浏览器 localStorage，PDF 由浏览器内 pdf.js 解析，不会上传到任何服务器。
          仅当你打开「AI 增强抽取」或主动点「分享」时，相关文本才会发往你配置的后端。
        </p>
        <p>内置样例整理自公开论文，指标取自论文正文结果表，引用请以原文为准。</p>
      </footer>

      {selected.size >= 2 && !compareOpen && (
        <div className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1 rounded-full bg-[#3d5afe] pl-1 pr-1 text-white shadow-lg">
          <button
            className="rounded-full px-4 py-2 text-sm font-medium hover:bg-[#2f49e0]"
            onClick={() => setCompareOpen(true)}
          >
            已选 {selected.size} 篇 · 并排对比
          </button>
          <button
            className="rounded-full p-2 text-white/80 hover:bg-[#2f49e0] hover:text-white"
            aria-label="清空已选"
            onClick={clearSelection}
          >
            ✕
          </button>
        </div>
      )}

      {detail && (
        <DetailPanel
          paper={detail}
          onClose={closeDetail}
          onChange={update}
          onDelete={() => requestDelete(detail.id)}
        />
      )}
      {addOpen && (
        <Suspense fallback={null}>
          <AddPaperDialog onClose={() => setAddOpen(false)} onAdd={addPapers} aiEnabled={aiEnabled} onAiNotice={notifyAi} />
        </Suspense>
      )}
      {shareOpen && <ShareDialog papers={papers} onClose={() => setShareOpen(false)} />}
      {compareOpen && comparePapers.length >= 2 && (
        <CompareView papers={comparePapers} onClose={() => setCompareOpen(false)} />
      )}
      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          description={confirmState.description}
          confirmText={confirmState.confirmText}
          danger={confirmState.danger}
          onCancel={() => setConfirmState(null)}
          onConfirm={() => {
            confirmState.run();
            setConfirmState(null);
          }}
        />
      )}
    </div>
  );
}
