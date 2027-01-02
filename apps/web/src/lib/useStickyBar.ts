import { type RefObject, useLayoutEffect, useRef } from 'react';

function scrollParent(element: HTMLElement): Element {
  for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return document.scrollingElement ?? document.documentElement;
}

/**
 * Another filter shows another list, which starts at its top: scrolls that to right below the bar if it is
 * behind it. Above that, nothing moves.
 */
export function useListTop(bar: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, filter: string): void {
  const last = useRef(filter);
  useLayoutEffect(() => {
    if (last.current === filter) return;
    last.current = filter;
    if (!bar.current || !list.current) return;
    const hidden = list.current.getBoundingClientRect().top - bar.current.getBoundingClientRect().bottom;
    // A little room, as between the bar and the list at the top of the page.
    if (hidden < 0) scrollParent(list.current).scrollBy({ top: hidden - 8, behavior: 'instant' });
  }, [bar, list, filter]);
}

/** Tells everything beside the bar how high it is, as `--bar-height`: it can have a second row on phones. */
export function useBarHeight(bar: RefObject<HTMLElement | null>, isShown: boolean): void {
  useLayoutEffect(() => {
    const element = bar.current;
    const around = element?.parentElement;
    if (!element || !around) return;
    const observer = new ResizeObserver(() => around.style.setProperty('--bar-height', `${element.offsetHeight}px`));
    observer.observe(element);
    return () => {
      observer.disconnect();
      around.style.removeProperty('--bar-height');
    };
  }, [bar, isShown]);
}
