import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const LONG_PRESS_MS = 450;
/** Moving a finger further than this is scrolling, not a long press. */
const MOVE_TOLERANCE_PX = 10;
const VIEWPORT_MARGIN_PX = 8;
const TOOLTIP_GAP_PX = 6;

/** Closes the open tooltip. Focus and hover can be on two icons at once, but only one shows. */
let dismissCurrent: (() => void) | null = null;

export interface IconButtonProps
  extends Pick<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    'className' | 'children' | 'tabIndex' | 'aria-pressed' | 'aria-haspopup' | 'aria-disabled'
  > {
  'data-slot'?: string;
  'data-picker-option'?: string;
  'data-stop'?: string;
  /**
   * Names the icon: shown on hover, keyboard focus and long press, and read by screen readers without a `label`.
   * Left out where the icon says it all. The button then needs a `label`.
   */
  tooltip?: React.ReactNode;
  /** For screen readers in place of the tooltip, and with more than it where the place of an icon says something. */
  label?: string;
  /** Without an action, a tap shows the tooltip too. */
  onClick?: () => void;
}

/** A button that shows only an icon, with its name in a tooltip that also works on touchscreens. */
export function IconButton({
  tooltip,
  label,
  onClick,
  className = '',
  children,
  ...aria
}: IconButtonProps): React.JSX.Element {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const hasTooltip = Boolean(tooltip);
  const press = useRef({ isTouch: false, isLong: false, x: 0, y: 0, timer: 0 });

  const cancelLongPress = () => window.clearTimeout(press.current.timer);
  useEffect(() => cancelLongPress, []);
  const dismiss = useCallback(() => setIsOpen(false), []);

  return (
    <button
      ref={buttonRef}
      type="button"
      {...aria}
      aria-label={label}
      className={`icon-button relative shrink-0 ${className}`}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') setIsOpen(hasTooltip);
      }}
      onPointerLeave={(e) => {
        cancelLongPress();
        if (e.pointerType !== 'touch') setIsOpen(false);
      }}
      onPointerDown={(e) => {
        cancelLongPress();
        const isTouch = e.pointerType === 'touch';
        press.current = { isTouch, isLong: false, x: e.clientX, y: e.clientY, timer: 0 };
        // Without a tooltip to show, a long press is a tap like any other.
        if (!isTouch || !hasTooltip) return;
        press.current.timer = window.setTimeout(() => {
          press.current.isLong = true;
          setIsOpen(true);
        }, LONG_PRESS_MS);
      }}
      onPointerMove={(e) => {
        const { x, y } = press.current;
        if (Math.hypot(e.clientX - x, e.clientY - y) > MOVE_TOLERANCE_PX) cancelLongPress();
      }}
      onPointerUp={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onContextMenu={(e) => {
        // A long press would open the browser's own menu over the tooltip.
        if (press.current.isTouch) e.preventDefault();
      }}
      onFocus={(e) => {
        if (e.currentTarget.matches(':focus-visible')) setIsOpen(hasTooltip);
      }}
      onBlur={() => setIsOpen(false)}
      onClick={(e) => {
        const { isTouch, isLong } = press.current;
        const isKeyboard = e.detail === 0;
        // Releasing a long press must not act as a tap.
        if (isLong && !isKeyboard) return;
        if (onClick) {
          setIsOpen(false);
          onClick();
        } else {
          setIsOpen((open) => hasTooltip && (!isTouch || isKeyboard || !open));
        }
      }}
    >
      {children}
      {label === undefined && hasTooltip && <span className="sr-only">{tooltip}</span>}
      {isOpen && hasTooltip && (
        <Tooltip anchorRef={buttonRef} onDismiss={dismiss}>
          {tooltip}
        </Tooltip>
      )}
    </button>
  );
}

interface TooltipProps {
  anchorRef: React.RefObject<HTMLElement | null>;
  onDismiss: () => void;
  children: React.ReactNode;
}

/** Whether a tooltip would point at something in view, and not at a bar or dialog in front of it. */
function isInView(anchor: Element, { left, top, width, height }: DOMRect): boolean {
  const front = document.elementFromPoint(left + width / 2, top + height / 2);
  return front !== null && (anchor.contains(front) || front.contains(anchor));
}

/** Rendered into the body, so that scrolling containers don't cut it off. */
function Tooltip({ anchorRef, onDismiss, children }: TooltipProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);

  // After every render, because the content may have changed its size.
  useLayoutEffect(() => {
    const place = () => {
      const button = anchorRef.current;
      const tooltip = ref.current;
      if (!button || !tooltip) return;
      const anchor = button.getBoundingClientRect();
      tooltip.style.visibility = isInView(button, anchor) ? '' : 'hidden';
      const { offsetWidth: width, offsetHeight: height } = tooltip;
      const maxLeft = document.documentElement.clientWidth - width - VIEWPORT_MARGIN_PX;
      const left = anchor.left + anchor.width / 2 - width / 2;
      const above = anchor.top - height - TOOLTIP_GAP_PX;
      const top = above >= VIEWPORT_MARGIN_PX ? above : anchor.bottom + TOOLTIP_GAP_PX;
      tooltip.style.left = `${Math.max(VIEWPORT_MARGIN_PX, Math.min(left, maxLeft))}px`;
      tooltip.style.top = `${top}px`;
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  });

  useEffect(() => {
    dismissCurrent?.();
    dismissCurrent = onDismiss;
    return () => {
      if (dismissCurrent === onDismiss) dismissCurrent = null;
    };
  }, [onDismiss]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!anchorRef.current?.contains(e.target as Node)) onDismiss();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // The dialog around the icon stays open: Escape has answered here.
      if (document.activeElement === anchorRef.current) e.preventDefault();
      onDismiss();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [anchorRef, onDismiss]);

  // Hidden from screen readers, which read the same text in the button.
  return createPortal(
    <div ref={ref} aria-hidden="true" className="icon-tooltip">
      {children}
    </div>,
    document.body,
  );
}
