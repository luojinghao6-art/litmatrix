import { useEffect, useRef } from 'react';

/** 弹层内可获得焦点的元素选择器 */
const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * 弹层无障碍（评审第 4 条）：
 * - Esc 关闭
 * - 打开后焦点自动进入弹层（优先 [data-autofocus]，否则第一个可聚焦元素）
 * - Tab / Shift+Tab 焦点锁在弹层内循环
 * - 关闭时焦点归还给打开前的元素
 * 用法：把返回的 ref 挂在 role="dialog" 的容器上。
 */
export function useModal<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T>(null);
  // onClose 每次渲染都是新函数，用 ref 持有，保证副作用只在挂载时跑一次（否则焦点会被反复抢走）
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const node = ref.current;
    const opener = document.activeElement as HTMLElement | null;

    const list = () =>
      node
        ? Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
            (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
          )
        : [];

    const timer = window.setTimeout(() => {
      const target = node?.querySelector<HTMLElement>('[data-autofocus]') ?? list()[0];
      target?.focus();
    }, 0);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab' || !node) return;
      const items = list();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const cur = document.activeElement;
      if (!node.contains(cur)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && cur === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && cur === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKey, true);
      opener?.focus?.(); // 焦点归还
    };
  }, []);

  return ref;
}
