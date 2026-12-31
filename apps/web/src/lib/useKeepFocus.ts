import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Keeps the keyboard in `root` when the control that had the focus goes away, such as the button of a step that is
 * done: `root` itself takes the focus then. It never takes the focus from anything that is still there.
 */
export function useKeepFocus(root: RefObject<HTMLElement | null>): void {
  const held = useRef<Element | null>(null);
  useEffect(() => {
    const track = ({ type, target }: Event) => {
      const inside = target instanceof Element && root.current?.contains(target);
      if (!inside) held.current = null;
      else if (type === 'focusin') held.current = target;
    };
    document.addEventListener('focusin', track);
    document.addEventListener('pointerdown', track, true);
    return () => {
      document.removeEventListener('focusin', track);
      document.removeEventListener('pointerdown', track, true);
    };
  }, [root]);
  // After every render, as any of them may take the control away.
  useLayoutEffect(() => {
    if (!held.current || held.current.isConnected) return;
    held.current = null;
    if (document.activeElement === document.body) root.current?.focus({ preventScroll: true });
  });
}
