import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** The first section that is not wholly behind the bar. Below all of them, the last one. */
export function topKiller(sections: ReadonlyArray<{ killer: string; bottom: number }>, barBottom: number): string | null {
  return (sections.find(({ bottom }) => bottom > barBottom) ?? sections.at(-1))?.killer ?? null;
}

/**
 * Whose builds a reader looks at: the Killer of the topmost section below a sticky bar. Sections carry
 * `data-killer`. Null until it is measured, and while `isOn` is false.
 */
export function useTopKiller(
  bar: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
  isOn: boolean,
  /** Another value whenever the list may have other sections or sizes. */
  layout: unknown,
): string | null {
  const [killer, setKiller] = useState<string | null>(null);
  const measure = useRef(() => {
    if (!bar.current || !list.current) return;
    const sections = [...list.current.querySelectorAll<HTMLElement>('[data-killer]')].map((section) => ({
      killer: section.dataset.killer!,
      bottom: section.getBoundingClientRect().bottom,
    }));
    setKiller(topKiller(sections, bar.current.getBoundingClientRect().bottom));
  });
  useLayoutEffect(() => {
    if (isOn) measure.current();
  }, [isOn, layout]);
  useEffect(() => {
    if (!isOn) return;
    let frame = 0;
    const schedule = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        measure.current();
      });
    };
    // While capturing, because the preview scrolls inside its dialog and that event does not bubble.
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, [isOn]);
  return isOn ? killer : null;
}
