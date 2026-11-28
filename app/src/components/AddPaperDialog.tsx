import { useEffect, useId, useRef, useState } from 'react';
import type { Paper } from '../types';
import { useModal } from '../hooks/useModal';
import { enhancePaper, aiFileKey } from '../enhance';

interface Props {
  onClose: () => void;
  /** 成功解析的论文 + 解析失败的文件名；opts.openDetail 指定入库后直接打开哪篇的详情 */
  onAdd: (papers: Paper[], failedNames: string[], opts?: { openDetail?: string }) => void;
  aiEnabled: boolean;
  onAiNotice: (message: string) => void;
}

/** 单篇 AI 的完整时间预算：与 api.ts 的单请求 100s、后端 90s 硬超时对齐 */
const AI_PER_PAPER_MS = 100000;
/** 一批文件允许「发起」AI 请求的总时长：第一篇拿满 100s，每多一篇加 20s 排队余量，封顶 10 分钟 */
const AI_BATCH_MAX_MS = 600000;
const AI_BATCH_STEP_MS = 20000;

function batchAiWindowMs(fileCount: number): number {
  return Math.min(AI_BATCH_MAX_MS, AI_PER_PAPER_MS + Math.max(0, fileCount - 1) * AI_BATCH_STEP_MS);
}

const inputCls =
  'w-full rounded-lg border border-[#e9e7e1] px-3 py-2 text-[16px] outline-none focus:border-[#3d5afe] focus:ring-2 focus:ring-[#3d5afe]/15 md:text-sm';

/** 添加论文抽屉：桌面右侧滑出 / 手机底部弹起；支持拖入 PDF 与粘贴摘要 */
export default function AddPaperDialog({ onClose, onAdd, aiEnabled, onAiNotice }: Props) {
  const [drag, setDrag] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [titleText, setTitleText] = useState('');
  const [authorsText, setAuthorsText] = useState('');
  const [abstractText, setAbstractText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [aiRunning, setAiRunning] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const cancelledRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const skipAiRef = useRef(false);
  const ref = useModal<HTMLDivElement>(onClose);
  const labelId = useId();

  useEffect(
    () => () => {
      cancelledRef.current = true;
      abortRef.current?.abort();
    },
    []
  );

  const skipAI = () => {
    skipAiRef.current = true;
    abortRef.current?.abort();
  };

  const loadParser = async () => {
    try {
      return await import('../parsePdf');
    } catch {
      setError('解析模块加载失败，请刷新页面');
      return null;
    }
  };

  const handleFiles = async (files: FileList | File[]) => {
    const pdfs = [...files].filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (pdfs.length === 0) {
      setError('请拖入 PDF 文件');
      return;
    }
    setError('');
    const parser = await loadParser();
    if (!parser || cancelledRef.current) return;
    const { parsePdfDetailed } = parser;

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    skipAiRef.current = false;
    const aiWindowEnd = Date.now() + batchAiWindowMs(pdfs.length);
    const result: Paper[] = [];
    const failed: string[] = [];
    let notice = '';
    if (aiEnabled) setAiRunning(true);
    try {
      for (let i = 0; i < pdfs.length; i++) {
        if (cancelledRef.current) return;
        const f = pdfs[i];
        setProgress(`正在解析（${i + 1}/${pdfs.length}）${f.name} …${aiEnabled ? ' 含 AI 增强' : ''}`);
        try {
          const { paper, text } = await parsePdfDetailed(f);
          if (cancelledRef.current) return;
          if (!aiEnabled || skipAiRef.current || Date.now() >= aiWindowEnd) {
            result.push(paper);
            continue;
          }
          const enh = await enhancePaper(paper, text, {
            fileKey: aiFileKey(f),
            signal: ctrl.signal,
            budgetLeftMs: AI_PER_PAPER_MS,
          });
          if (cancelledRef.current) return;
          if (enh.aborted) {
            skipAiRef.current = true;
            result.push(paper);
            continue;
          }
          result.push(enh.paper);
          if (!enh.aiUsed && enh.aiNotice) {
            notice = enh.aiNotice;
            if (enh.aiNotice.includes('AI 抽取超时')) skipAiRef.current = true;
          }
        } catch {
          if (cancelledRef.current) return;
          failed.push(f.name);
        }
      }
    } finally {
      abortRef.current = null;
      setAiRunning(false);
      setProgress('');
    }
    if (cancelledRef.current) return;
    if (result.length === 0) {
      setError(`以下 ${failed.length} 个文件解析失败（可能是扫描件或超出页数），可手动填写：\n${failed.join('\n')}`);
      if (notice) onAiNotice(notice);
      return;
    }
    if (notice) onAiNotice(notice);
    onAdd(result, failed);
  };

  const submitPaste = async () => {
    if (submitting) return;
    const abstract = abstractText.trim();
    if (!titleText.trim() && abstract.length < 30) {
      setError('请至少填写题目，或粘贴不少于 30 字的摘要');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const parser = await loadParser();
      if (!parser || cancelledRef.current) return;
      const paper = parser.prefillFromText(abstract || ' ');
      if (titleText.trim()) paper.title = titleText.trim();
      if (authorsText.trim()) paper.authors = authorsText.trim();
      paper.source = 'manual';
      // 识别不出题名也直接入库：题名留空，并打开详情让用户补全
      const openDetail = paper.title ? undefined : paper.id;

      if (!aiEnabled) {
        onAdd([paper], [], openDetail ? { openDetail } : undefined);
        return;
      }
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      skipAiRef.current = false;
      setProgress('AI 增强中…');
      setAiRunning(true);
      try {
        const enh = await enhancePaper(paper, abstract || ' ', { title: titleText.trim(), signal: ctrl.signal });
        if (cancelledRef.current) return;
        if (enh.aborted) {
          onAdd([paper], [], openDetail ? { openDetail } : undefined);
          return;
        }
        if (!enh.aiUsed && enh.aiNotice) onAiNotice(enh.aiNotice);
        const finalPaper = enh.paper;
        onAdd([finalPaper], [], !finalPaper.title ? { openDetail: finalPaper.id } : undefined);
      } finally {
        abortRef.current = null;
        setAiRunning(false);
        setProgress('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/25" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        className="thin-scroll absolute inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto rounded-t-2xl bg-white p-5 md:inset-y-0 md:left-auto md:right-0 md:w-[440px] md:max-h-none md:rounded-none md:border-l md:border-[#e9e7e1]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id={labelId} className="text-[15px] font-semibold text-[#22221f]">
            添加论文
          </h2>
          <button
            data-autofocus
            className="rounded-md px-2 py-1 text-[#8f8f88] hover:bg-[#f3f2ee] hover:text-[#22221f]"
            aria-label="关闭"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition ${
            drag ? 'border-[#3d5afe] bg-[#eef1ff]' : 'border-[#d9d7d0] bg-[#faf9f6] hover:border-[#b9b5a9]'
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDrag(true);
          }}
          onDragLeave={(e) => {
            e.stopPropagation();
            setDrag(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDrag(false);
            handleFiles(e.dataTransfer.files);
          }}
          onClick={() => fileRef.current?.click()}
        >
          <input
            ref={fileRef}
            type="file"
            accept=".pdf"
            multiple
            className="hidden"
            onChange={(e) => e.target.files && handleFiles(e.target.files)}
          />
          <div className="text-2xl">📄</div>
          <p className="mt-2 text-sm font-medium text-[#33332f]">拖入论文 PDF，或点击选择文件</p>
          <p className="mt-1 text-xs text-[#8f8f88]">
            {aiEnabled
              ? 'PDF 在本机解析；AI 增强已开启，解析出的文本（前 6 页）会发送到后端，PDF 文件本身不上传'
              : '支持多选 · 本地解析（pdf.js），单文件 ≤ 20MB，不上传服务器'}
          </p>
          {progress && <p className="mt-3 animate-pulse text-sm text-[#3d5afe]">{progress}</p>}
        </div>
        {aiRunning && (
          <div className="mt-2 flex justify-end">
            <button
              className="min-h-[32px] rounded-lg border border-[#e9e7e1] px-3 py-1 text-xs text-[#4a4a44] hover:bg-[#f3f2ee]"
              onClick={skipAI}
            >
              跳过 AI，直接本地填
            </button>
          </div>
        )}

        <div className="my-4 flex items-center gap-3 text-xs text-[#8f8f88]">
          <span className="h-px flex-1 bg-[#e9e7e1]" /> 或粘贴摘要 <span className="h-px flex-1 bg-[#e9e7e1]" />
        </div>
        <div className="space-y-2">
          <input
            value={titleText}
            onChange={(e) => setTitleText(e.target.value)}
            placeholder="题目（可留空，识别不出也能先入库再补）"
            aria-label="题目"
            className={inputCls}
          />
          <input
            value={authorsText}
            onChange={(e) => setAuthorsText(e.target.value)}
            placeholder="作者（如：Jieneng Chen 等，可留空）"
            aria-label="作者"
            className={inputCls}
          />
          <textarea
            value={abstractText}
            onChange={(e) => setAbstractText(e.target.value)}
            rows={5}
            placeholder="粘贴论文摘要（中英文均可），将按规则抽取年份、方法、数据集、指标等字段"
            aria-label="摘要"
            className={inputCls}
          />
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button className="min-h-[36px] rounded-lg px-4 py-1.5 text-sm text-[#6b6b64] hover:bg-[#f3f2ee]" onClick={onClose}>
            取消
          </button>
          <button
            className="min-h-[36px] rounded-lg bg-[#3d5afe] px-4 py-1.5 text-sm font-medium text-white hover:bg-[#2f49e0] disabled:cursor-not-allowed disabled:opacity-60"
            disabled={submitting}
            onClick={submitPaste}
          >
            录入矩阵
          </button>
        </div>
        {error && (
          <p className="mt-3 whitespace-pre-line rounded-lg bg-[#fdf3f2] p-2 text-xs text-[#c0392b]">{error}</p>
        )}
      </div>
    </div>
  );
}
