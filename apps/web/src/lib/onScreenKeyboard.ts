import { useEffect, useState, type KeyboardEvent, type RefObject } from 'react';

/** What covers at least this much of the page is the on-screen keyboard, not a browser bar. */
const MIN_KEYBOARD_PX = 120;

/** Whether focusing a field opens an on-screen keyboard, as far as one can know. */
export function isTouchDevice(): boolean {
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * Whether a key belongs to an IME conversion. Safari reports the Enter that accepts one after the conversion
 * has ended, and only its key code tells it apart.
 */
export function isImeKey({ isComposing, keyCode }: { isComposing: boolean; keyCode: number }): boolean {
  return isComposing || keyCode === 229;
}

/** Whether this is Enter itself and not the one that accepts an IME conversion. */
export function isPlainEnter({ key, nativeEvent }: KeyboardEvent): boolean {
  return key === 'Enter' && !isImeKey(nativeEvent);
}

export interface CoveredArea {
  /** Pixels of the element that are out of view at its top and bottom. */
  top: number;
  bottom: number;
  isKeyboardOpen: boolean;
}

const NOTHING_COVERED: CoveredArea = { top: 0, bottom: 0, isKeyboardOpen: false };

/**
 * How much of an element that fills the window is out of view. The on-screen keyboard lies over the page in
 * iOS Safari and Chrome for Android: neither `dvh` nor fixed positions follow it, only the visual viewport.
 */
export function useCoveredArea(ref: RefObject<HTMLElement | null>, isActive: boolean): CoveredArea {
  const [area, setArea] = useState(NOTHING_COVERED);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!isActive || !viewport) return;
    const measure = () => {
      const height = ref.current?.clientHeight ?? 0;
      // Zoomed in, the visible part is a detail that the user moves around.
      const isZoomed = Math.abs(viewport.scale - 1) > 0.01;
      const top = isZoomed ? 0 : Math.max(0, Math.round(viewport.offsetTop));
      const covered = isZoomed ? 0 : Math.max(0, Math.round(height - viewport.height));
      const next = {
        top,
        bottom: Math.max(0, covered - top),
        isKeyboardOpen: covered >= MIN_KEYBOARD_PX,
      };
      setArea((last) =>
        last.top === next.top && last.bottom === next.bottom && last.isKeyboardOpen === next.isKeyboardOpen
          ? last
          : next,
      );
    };
    measure();
    viewport.addEventListener('resize', measure);
    viewport.addEventListener('scroll', measure);
    return () => {
      viewport.removeEventListener('resize', measure);
      viewport.removeEventListener('scroll', measure);
      setArea(NOTHING_COVERED);
    };
  }, [ref, isActive]);

  return area;
}
