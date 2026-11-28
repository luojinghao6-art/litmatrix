import { useId } from 'react';

interface Props {
  message: string;
  /** 仅关闭提示，冷却照常生效 */
  onDismiss: () => void;
  /** 解除 5 分钟冷却（改了后端配置想马上验证时用） */
  onRetry: () => void;
}

/**
 * AI 抽取不可用时的一次性提示条（本地联调问题 2）：
 * 顶部常驻、可关闭、不阻断任何操作；role="status" + aria-live 让读屏也能感知到「发生了回退」。
 * 文案由 enhance.ts 统一给出，冷却剩余时间已经拼在里面。
 */
export default function AiNotice({ message, onDismiss, onRetry }: Props) {
  const id = useId();
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-900"
    >
      <span aria-hidden className="mt-0.5 text-base leading-none">
        ⚠️
      </span>
      <p id={id} className="min-w-[16rem] flex-1 leading-5">
        <strong className="font-semibold">{message}</strong>
        <span className="mt-0.5 block text-xs text-amber-800">
          本地规则抽取不受影响，数据照常入库。同一文件失败后 5 分钟内不会再请求 AI（免得每次都等超时）。
        </span>
      </p>
      <div className="flex shrink-0 gap-2">
        <button
          type="button"
          onClick={onRetry}
          className="min-h-[28px] rounded-md border border-amber-300 bg-white px-2 py-1 text-xs text-amber-900 transition hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
        >
          解除冷却，立即重试
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="min-h-[28px] rounded-md px-2 py-1 text-xs text-amber-900 transition hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
        >
          知道了
        </button>
      </div>
    </div>
  );
}
