import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BuildLoadout, BuildSlotRef } from '@rbd/core';
import { canSwapSlots, getSlotContent, getSlotKey, getSlotSlug, parseSlotKey, swapSlots } from '../lib/loadout';
import { EntityIcon } from './EntityIcon';

/** Moving the mouse less than this is a click. */
const DRAG_THRESHOLD_PX = 6;
/** Dragging this close to the top or bottom of the window scrolls the page, faster near the edge. */
const SCROLL_EDGE_PX = 80;
const MAX_SCROLL_STEP_PX = 16;
/** Lets a quick drop on a slot near the edge land before the page moves. */
const SCROLL_DELAY_MS = 300;

function getScrollStep(y: number): number {
  const depth = Math.max(SCROLL_EDGE_PX - y, y - (window.innerHeight - SCROLL_EDGE_PX), 0) / SCROLL_EDGE_PX;
  // Squared, so that a slot at the start of the zone stays easy to hit.
  const step = Math.round(Math.min(depth, 1) ** 2 * MAX_SCROLL_STEP_PX);
  return y < SCROLL_EDGE_PX ? -step : step;
}

export type SlotSwapState =
  /** Its content is being moved. */
  | 'source'
  /** Can trade places with the source. */
  | 'target'
  /** The target under the pointer. */
  | 'over'
  | 'blocked';

export interface SlotSwap {
  /** Swap mode: clicks choose what to swap instead of opening the picker. */
  active: boolean;
  /** Undefined when the slot looks and works as usual. */
  getState: (slotRef: BuildSlotRef) => SlotSwapState | undefined;
}

export interface UseSlotSwapOptions {
  build: BuildLoadout;
  onBuild: (build: BuildLoadout) => void;
  gameLocale: string;
}

/**
 * Trades the contents of two slots: by dragging with a mouse or pen, or with a click on each in swap
 * mode, which also serves touchscreens (where a drag scrolls) and keyboards. Uses pointer events,
 * because Firefox has no native drag and drop for buttons.
 */
export function useSlotSwap({ build, onBuild, gameLocale }: UseSlotSwapOptions) {
  const [active, setActive] = useState(false);
  const [picked, setPicked] = useState<BuildSlotRef | null>(null);
  const [drag, setDrag] = useState<{ source: BuildSlotRef; over: BuildSlotRef | null } | null>(null);
  const press = useRef<{ source: BuildSlotRef; pointerId: number; x: number; y: number } | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const suppressClick = useRef(false);
  const ghostRef = useRef<HTMLDivElement | null>(null);

  // The build may have changed since, such as by a reset.
  const chosen = drag?.source ?? picked;
  const source = chosen && parseSlotKey(build, getSlotKey(chosen)) && getSlotSlug(build, chosen) ? chosen : null;

  const slotOf = useCallback(
    (element: Element | null): BuildSlotRef | null => {
      const key = element?.closest<HTMLElement>('[data-slot]')?.dataset.slot;
      return key ? parseSlotKey(build, key) : null;
    },
    [build],
  );

  const stopDrag = useCallback(() => {
    press.current = null;
    setDrag(null);
  }, []);

  const track = useCallback(() => {
    const { x, y } = pointer.current;
    if (ghostRef.current) ghostRef.current.style.transform = `translate(${x}px, ${y}px)`;
    const over = slotOf(document.elementFromPoint(x, y));
    setDrag((current) => {
      if (!current) return current;
      const target = over && canSwapSlots(build, current.source, over) ? over : null;
      const unchanged = (target && getSlotKey(target)) === (current.over && getSlotKey(current.over));
      return unchanged ? current : { ...current, over: target };
    });
  }, [build, slotOf]);

  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    let frame = 0;
    let edgeSince: number | null = null;
    const tick = (now: number) => {
      const step = getScrollStep(pointer.current.y);
      edgeSince = step ? (edgeSince ?? now) : null;
      if (edgeSince !== null && now - edgeSince >= SCROLL_DELAY_MS) window.scrollBy(0, step);
      // The wheel can also scroll slots under a pointer that rests.
      track();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [dragging, track]);

  const canCancel = dragging || source !== null;
  useEffect(() => {
    if (!canCancel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      stopDrag();
      setPicked(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canCancel, stopDrag]);

  const areaProps: React.HTMLAttributes<HTMLDivElement> = {
    onPointerDown: (e) => {
      suppressClick.current = false;
      press.current = null;
      if (e.pointerType === 'touch' || e.button !== 0) return;
      const slot = slotOf(e.target as Element);
      if (slot && getSlotSlug(build, slot)) {
        press.current = { source: slot, pointerId: e.pointerId, x: e.clientX, y: e.clientY };
      }
    },
    onPointerMove: (e) => {
      const start = press.current;
      if (!start || start.pointerId !== e.pointerId) return;
      pointer.current = { x: e.clientX, y: e.clientY };
      if (dragging || Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_THRESHOLD_PX) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      suppressClick.current = true;
      setPicked(null);
      setDrag({ source: start.source, over: null });
    },
    onPointerUp: (e) => {
      if (drag) {
        const over = slotOf(document.elementFromPoint(e.clientX, e.clientY));
        if (over) onBuild(swapSlots(build, drag.source, over));
      }
      stopDrag();
    },
    onPointerCancel: stopDrag,
    onClickCapture: (e) => {
      if (suppressClick.current) {
        suppressClick.current = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const slot = active ? slotOf(e.target as Element) : null;
      if (!slot) return;
      e.preventDefault();
      e.stopPropagation();
      if (!source) {
        if (getSlotSlug(build, slot)) setPicked(slot);
      } else if (getSlotKey(slot) === getSlotKey(source)) {
        setPicked(null);
      } else if (canSwapSlots(build, source, slot)) {
        onBuild(swapSlots(build, source, slot));
        setPicked(null);
      }
    },
  };

  const getState = (slotRef: BuildSlotRef): SlotSwapState | undefined => {
    if (!source) return active && !getSlotSlug(build, slotRef) ? 'blocked' : undefined;
    const key = getSlotKey(slotRef);
    if (key === getSlotKey(source)) return 'source';
    if (drag?.over && key === getSlotKey(drag.over)) return 'over';
    return canSwapSlots(build, source, slotRef) ? 'target' : 'blocked';
  };

  const content = drag && getSlotContent(build, drag.source, gameLocale);
  const ghost =
    content &&
    createPortal(
      <div
        ref={ghostRef}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-50"
        style={{ transform: `translate(${pointer.current.x}px, ${pointer.current.y}px)` }}
      >
        <EntityIcon
          category={content.category}
          slug={content.slug}
          rarity={content.rarity}
          role={content.role}
          itemType={content.itemType}
          label={content.name}
          alt=""
          className="h-14 w-14 -translate-x-1/2 -translate-y-1/2 opacity-90 drop-shadow-lg"
        />
      </div>,
      document.body,
    );

  return {
    swap: { active, getState } satisfies SlotSwap,
    dragging,
    /** What the next click in swap mode does. */
    step: source ? ('target' as const) : ('source' as const),
    toggle: () => {
      setActive(!active);
      setPicked(null);
    },
    areaProps,
    ghost,
  };
}
