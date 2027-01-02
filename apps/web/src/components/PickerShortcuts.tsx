import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, PanelRightClose } from 'lucide-react';
import { useI18n } from '../i18n';
import { fitsWatermark, getPickerShortcuts, type PickerCapabilities } from '../lib/pickerShortcuts';

const KEYS_SOLID = 'border-slate-600 bg-slate-800 font-semibold text-slate-100';
const KEYS_FAINT = 'border-slate-700 bg-transparent font-medium text-slate-400';

export function Keys({ children, faint = false }: { children: string; faint?: boolean }): React.JSX.Element {
  return (
    <kbd className={`shrink-0 whitespace-nowrap rounded border px-1.5 font-sans ${faint ? KEYS_FAINT : KEYS_SOLID}`}>
      {children}
    </kbd>
  );
}

export interface ShortcutSheetProps {
  capabilities: PickerCapabilities;
  /** The last pick can be taken back right now. */
  canRevert?: boolean;
  isTrayFocused?: boolean;
  /** `watermark`: in columns and faint, as part of the background. It does not follow what is going on. */
  variant?: 'panel' | 'watermark';
}

/** Every key of the slot picker that does something here, by what it is for. */
export function ShortcutSheet({
  capabilities,
  canRevert = false,
  isTrayFocused = false,
  variant = 'panel',
}: ShortcutSheetProps): React.JSX.Element {
  const { t } = useI18n();
  const faint = variant === 'watermark';
  return (
    <div
      className={
        faint
          ? 'mx-auto grid w-full max-w-3xl grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-x-6 gap-y-2 text-xs text-slate-500'
          : 'space-y-1 text-xs text-slate-300'
      }
    >
      {getPickerShortcuts(capabilities).map(({ group, shortcuts }) => (
        <section
          key={group}
          data-shortcut-group={group}
          className={
            faint ? undefined : `rounded-lg px-2 py-1.5 transition-colors ${group === 'tray' && isTrayFocused ? 'bg-slate-700/60' : ''}`
          }
        >
          <h4 className={`mb-1 font-bold ${faint ? 'text-slate-600' : 'text-slate-400'}`}>{t(`crafter.picker.shortcuts.group.${group}`)}</h4>
          <ul className="space-y-1">
            {shortcuts.map(({ id, keys, labelKey }) => (
              <li
                key={id}
                data-shortcut={id}
                className={`flex items-start justify-between gap-2 transition-opacity ${id === 'revert' && !canRevert && !faint ? 'opacity-50' : ''}`}
              >
                <span className="wrap-anywhere min-w-0">{t(labelKey)}</span>
                <Keys faint={faint}>{keys}</Keys>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** How long the room has to last before the watermark shows, so that it does not flicker while typing. */
const WATERMARK_DELAY_MS = 150;

/**
 * The cheat sheet as a watermark in the room that the results of a search leave. It stands beside the list, not in
 * it, so that it never changes what it measures. Its parent has to be `relative`, with the list up to its bottom.
 */
export function ShortcutWatermark({
  listRef,
  contentRef,
  className = '',
  children,
}: {
  /** What scrolls. */
  listRef: React.RefObject<HTMLElement | null>;
  /** All that is in it. */
  contentRef: React.RefObject<HTMLElement | null>;
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  useEffect(() => {
    const [list, content, box, sheet] = [listRef.current, contentRef.current, boxRef.current, sheetRef.current];
    if (!list || !content || !box || !sheet) return;
    let isShown = false;
    let frame = 0;
    let timer = 0;
    const measure = () => {
      const { paddingTop, paddingBottom } = getComputedStyle(list);
      const free = list.clientHeight - content.offsetHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
      if (!fitsWatermark(free, sheet.offsetHeight, isShown)) {
        window.clearTimeout(timer);
        timer = 0;
        isShown = false;
        setIsVisible(false);
        return;
      }
      box.style.height = `${free}px`;
      if (isShown || timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        isShown = true;
        setIsVisible(true);
      }, WATERMARK_DELAY_MS);
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(list);
    observer.observe(content);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [listRef, contentRef]);
  return (
    <div
      ref={boxRef}
      aria-hidden="true"
      data-shortcut-watermark=""
      // It fades in, but makes way for new results at once.
      className={`pointer-events-none absolute inset-x-0 bottom-0 select-none items-center justify-center px-5 ${
        isVisible ? 'opacity-100 transition-opacity duration-200' : 'opacity-0'
      } ${className}`}
    >
      <div ref={sheetRef} className="w-full">
        {children}
      </div>
    </div>
  );
}

/** Buttons for the mouse leave the focus in the search. */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

/**
 * The cheat sheet beside the window, where the screen has room for it. It is part of the dialog, so a click on it
 * does not close the picker. Its button is out of the Tab order, which goes around the search and the slots.
 */
export function ShortcutRail({
  isOpen,
  onToggle,
  children,
}: {
  isOpen: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const label = t(isOpen ? 'crafter.picker.shortcuts.hide' : 'crafter.picker.shortcuts.show');
  const button = {
    type: 'button',
    tabIndex: -1,
    'aria-expanded': isOpen,
    'aria-label': label,
    title: label,
    onMouseDown: keepFocus,
    onClick: onToggle,
  } as const;
  // Below the rounded corner of the window, so that the two meet. The width (1320px) is in rem like the other
  // breakpoints: Tailwind only sorts those of one unit, and the line below the list has to give way to this.
  const place = 'absolute left-full top-4 hidden border border-l-0 border-slate-700/80 bg-[#0f1420] min-[82.5rem]:flex short:hidden';
  if (!isOpen) {
    return (
      <button {...button} data-shortcut-rail="closed" className={`${place} rounded-r-xl p-2 text-slate-300 transition hover:text-white`}>
        <Keyboard className="h-4 w-4" aria-hidden="true" />
      </button>
    );
  }
  return (
    <aside
      data-shortcut-rail="open"
      aria-label={t('crafter.picker.shortcuts.title')}
      className={`${place} max-h-[calc(100%-2rem)] w-48 flex-col overflow-y-auto rounded-r-2xl p-2 shadow-2xl shadow-black/80`}
    >
      <div className="mb-1 flex items-center gap-1.5 pl-2 text-xs font-bold text-slate-100">
        <Keyboard className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        <h3 className="min-w-0 flex-1">{t('crafter.picker.shortcuts.title')}</h3>
        <button {...button} className="shrink-0 rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100">
          <PanelRightClose className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {children}
    </aside>
  );
}

/** The button of the line below the list that shows the whole cheat sheet over it. */
export function ShortcutPopover({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    if (!isOpen) return;
    // Before the search and the dialog, which Escape would empty or close.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || ref.current?.checkVisibility?.() === false) return;
      e.preventDefault();
      setIsOpen(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setIsOpen(false);
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [isOpen]);
  const label = t(isOpen ? 'crafter.picker.shortcuts.hide' : 'crafter.picker.shortcuts.show');
  return (
    // With more room, the sheet has its place beside the window.
    <div ref={ref} className="shrink-0 min-[82.5rem]:hidden">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-label={label}
        title={label}
        onMouseDown={keepFocus}
        onClick={() => setIsOpen(!isOpen)}
        className={`flex rounded-md p-1 transition hover:bg-slate-800 hover:text-slate-100 ${isOpen ? 'bg-slate-800 text-slate-100' : 'text-slate-400'}`}
      >
        <Keyboard className="h-4 w-4" aria-hidden="true" />
      </button>
      {isOpen && (
        <div
          role="region"
          aria-label={t('crafter.picker.shortcuts.title')}
          className="absolute bottom-full right-2 mb-1.5 max-h-[60dvh] w-64 overflow-y-auto rounded-xl border border-slate-600 bg-[#0f1420] p-2 shadow-2xl shadow-black/80"
        >
          {children}
        </div>
      )}
    </div>
  );
}
