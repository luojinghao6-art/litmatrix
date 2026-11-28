import { useCallback, useId, useMemo, useState } from 'react';
import type { Paper } from '../types';
import { useModal } from '../hooks/useModal';
import { saveMatrix, ApiError } from '../api';
import { shareLink } from '../config';
import { idempotencyKeyFor } from '../share';

interface Props {
  papers: Paper[];
  onClose: () => void;
}

type Phase = 'idle' | 'saving' | 'done' | 'error';

/** 后端语义码 → 用户可读文案 */
function messageOf(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'network_error') return '后端不可达，请先启动 Go 服务（默认 http://127.0.0.1:8788）';
    if (err.code === 'timeout') return '保存超时，请重试（重试不会产生重复数据）';
    if (err.code === 'unauthorized') {
      return '后端拒绝写入（401）：它配了 API_TOKEN，但这份构建没带令牌——构建时注入 VITE_API_TOKEN，或让反向代理代为添加 Authorization 头';
    }
    if (err.code === 'rate_limited') return '请求太频繁，请稍等一分钟再试';
    if (err.code === 'body_too_large') return '矩阵过大（请求体超过 1MB），请删减长文本后再分享';
    if (err.code === 'too_many_papers') return '篇数超出上限（单次最多 500 篇），请分批分享';
    if (err.status === 400) return '数据格式不被接受，请检查内容后重试';
    return `保存失败：${err.code}`;
  }
  return '保存失败，请重试';
}

/** 复制：优先 Clipboard API，不可用（非安全上下文）时退回临时 textarea + execCommand */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 落到兜底 */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export default function ShareDialog({ papers, onClose }: Props) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [code, setCode] = useState('');
  // 后端返回的 url 仍是 /s/CODE（Qoder Sites 这类静态站会 404），这里只当「取码兜底」用，不直接当链接
  const [backendUrl, setBackendUrl] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  // 幂等键 = 内容哈希 + 标签页会话：同一份矩阵重开弹窗、失败重试都复用同一个键，
  // 后端直接回放第一次的结果，不会存出第二份（见 share.ts）
  const shareKey = useMemo(() => idempotencyKeyFor(papers), [papers]);
  const labelId = useId();
  const descId = useId();

  const link = code ? shareLink(code, backendUrl) : '';

  // 保存中禁止任何关闭方式（Esc / 遮罩 / ✕ / 取消），否则码还没回来弹窗就没了
  const requestClose = useCallback(() => {
    if (phase === 'saving') return;
    onClose();
  }, [phase, onClose]);
  const ref = useModal<HTMLDivElement>(requestClose);

  const doSave = useCallback(async () => {
    setPhase('saving');
    setError('');
    try {
      const res = await saveMatrix(papers, shareKey);
      setCode(res.code);
      setBackendUrl(res.url ?? '');
      setPhase('done');
    } catch (err) {
      setError(messageOf(err));
      setPhase('error');
    }
  }, [papers, shareKey]);

  const doCopy = useCallback(
    async (what: 'link' | 'code') => {
      const text = what === 'link' ? link : code;
      const ok = await copyText(text);
      setCopied(ok ? (what === 'link' ? '链接已复制' : '分享码已复制') : '复制失败，请手动选中复制');
      window.setTimeout(() => setCopied(''), 2500);
    },
    [link, code]
  );

  const btn =
    'min-h-[36px] rounded-lg px-4 py-1.5 text-sm transition disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={requestClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        aria-describedby={descId}
        className="thin-scroll max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id={labelId} className="text-lg font-semibold text-slate-800">
            保存并分享
          </h2>
          <button
            data-autofocus
            className="rounded-md px-2 py-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
            aria-label="关闭"
            onClick={requestClose}
          >
            ✕
          </button>
        </div>

        <p id={descId} className="text-sm text-slate-600">
          当前矩阵共 <strong className="text-slate-800">{papers.length}</strong> 篇。保存后会上传 9 个字段和内部 id
          到后端 SQLite（不含 PDF 文件），并生成 10 位分享码；拿到链接的人只能<strong className="text-slate-800">只读</strong>查看，不能改动你自己的矩阵。
        </p>
        <p className="mt-2 text-xs text-slate-500">
          注意：矩阵内容会离开本机。含未公开数据或版权受限的摘要请谨慎分享。本地 localStorage 数据不受影响。
        </p>

        {phase === 'idle' && (
          <div className="mt-5 flex justify-end gap-2">
            <button className={`${btn} text-slate-600 hover:bg-slate-100`} onClick={requestClose}>
              取消
            </button>
            <button
              className={`${btn} bg-indigo-600 font-medium text-white shadow hover:bg-indigo-700`}
              onClick={doSave}
            >
              保存到云端并生成链接
            </button>
          </div>
        )}

        {phase === 'saving' && (
          <div className="mt-5 flex items-center gap-3 text-sm text-indigo-700">
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-indigo-300 border-t-indigo-700" />
            正在保存…
          </div>
        )}

        {(phase === 'done' || phase === 'error') && (
          <div className="mt-5 space-y-3">
            {phase === 'error' ? (
              <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>
            ) : (
              <>
                <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4">
                  <p className="text-xs text-indigo-700">分享码</p>
                  <div className="mt-1 flex items-center gap-2">
                    <code
                      className="text-[16px] font-bold tracking-[0.3em] text-indigo-800"
                      data-testid="share-code"
                    >
                      {code}
                    </code>
                    <button
                      className="rounded-md border border-indigo-200 bg-white px-2 py-1 text-xs text-indigo-700 hover:bg-indigo-100"
                      onClick={() => doCopy('code')}
                    >
                      复制码
                    </button>
                  </div>
                  <label className="mt-3 block text-xs text-indigo-700" htmlFor="share-link">
                    只读链接
                  </label>
                  <div className="mt-1 flex gap-2">
                    <input
                      id="share-link"
                      readOnly
                      value={link}
                      onFocus={(e) => e.target.select()}
                      className="w-full rounded-lg border border-indigo-200 bg-white px-2 py-1.5 text-[16px] text-slate-800 outline-none md:text-xs"
                    />
                    <button
                      className={`${btn} shrink-0 bg-indigo-600 text-white hover:bg-indigo-700`}
                      onClick={() => doCopy('link')}
                    >
                      复制链接
                    </button>
                  </div>
                </div>
                {copied && <p className="text-xs text-emerald-700">{copied}</p>}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <a
                    href={link}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm text-indigo-700 underline underline-offset-2 hover:text-indigo-800"
                  >
                    打开分享页看看 →
                  </a>
                  <button className={`${btn} text-slate-600 hover:bg-slate-100`} onClick={requestClose}>
                    完成
                  </button>
                </div>
              </>
            )}
            {phase === 'error' && (
              <div className="flex justify-end gap-2">
                <button className={`${btn} text-slate-600 hover:bg-slate-100`} onClick={requestClose}>
                  关闭
                </button>
                <button
                  className={`${btn} bg-indigo-600 font-medium text-white shadow hover:bg-indigo-700`}
                  onClick={doSave}
                >
                  重试（同一密钥，不会存出重复数据）
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
