import { type RefObject, useLayoutEffect, useRef } from 'react';
import type { PreviewSearch } from './projectPreview';

/** What the author view has open; a scroll position means nothing anywhere else. */
export const authorPlace = ({ tab, category, entity, killer, section, group }: PreviewSearch): string =>
  [tab, category, entity, tab === 'killers' ? killer : undefined, section, group].join('|');

/**
 * The two views differ widely in length: the player view starts from its top, and coming back returns to
 * where the author was.
 */
export function useModeScroll(root: RefObject<HTMLElement | null>, search: PreviewSearch): void {
  const player = search.mode === 'player';
  const place = authorPlace(search);
  const left = useRef<{ place: string; y: number } | null>(null);
  const wasPlayer = useRef(player);
  useLayoutEffect(() => {
    if (wasPlayer.current === player) return;
    wasPlayer.current = player;
    if (!player && left.current?.place === place) window.scrollTo({ top: left.current.y });
    // Its scroll margin is the room that the site's header takes.
    else if (root.current && root.current.getBoundingClientRect().top < parseFloat(getComputedStyle(root.current).scrollMarginTop)) {
      root.current.scrollIntoView({ block: 'start' });
    }
  }, [player, place, root]);
  // Recorded while the author view is there: once it is gone, the browser has already moved the page.
  useLayoutEffect(() => {
    if (player) return;
    const record = () => {
      left.current = { place, y: window.scrollY };
    };
    record();
    window.addEventListener('scroll', record, { passive: true });
    return () => window.removeEventListener('scroll', record);
  }, [player, place]);
}
