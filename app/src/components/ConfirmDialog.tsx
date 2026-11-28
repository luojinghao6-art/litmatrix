import { useId } from 'react';
import { useModal } from '../hooks/useModal';

interface Props {
  title: string;
  description?: string;
  confirmText?: string;
  cancelText?: string;
  /** 危险操作（删除）用 rose 主按钮 */
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 应用内确认框：替代 window.confirm，样式统一且可键盘操作 */
export default function ConfirmDialog({
  title,
  description,
  confirmText = '确定',
  cancelText = '取消',
  danger,
  onConfirm,
  onCancel,
}: Props) {
  const ref = useModal<HTMLDivElement>(onCancel);
  const labelId = useId();
  const descId = useId();

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 p-4" onClick={onCancel}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        aria-describedby={description ? descId : undefined}
        className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={labelId} className="text-base font-semibold text-slate-800">
          {title}
        </h2>
        {description && (
          <p id={descId} className="mt-2 text-sm leading-relaxed text-slate-600">
            {description}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="min-h-[32px] rounded-lg px-4 py-1.5 text-sm text-slate-600 hover:bg-slate-100"
            onClick={onCancel}
          >
            {cancelText}
          </button>
          <button
            data-autofocus
            className={`min-h-[32px] rounded-lg px-4 py-1.5 text-sm font-medium text-white shadow transition ${
              danger ? 'bg-rose-600 hover:bg-rose-700' : 'bg-indigo-600 hover:bg-indigo-700'
            }`}
            onClick={onConfirm}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
