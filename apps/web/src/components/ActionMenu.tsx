import React, { useEffect, useId, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface ActionMenuItem {
  key: string;
  label: string;
  icon: LucideIcon;
  /** Either runs something or, with `href`, downloads a file. */
  onSelect?: () => void;
  href?: string;
  disabled?: boolean;
  /** Why it is disabled. */
  hint?: string;
  /** Takes something away. */
  danger?: boolean;
}

export interface ActionMenuProps {
  label: string;
  icon: LucideIcon;
  items: readonly ActionMenuItem[];
  className?: string;
}

const ITEM_CLASS =
  'flex w-full items-center gap-2.5 px-3.5 py-3 text-left text-sm font-medium hover:bg-slate-800 focus-visible:bg-slate-800';

/**
 * A button that opens a list of less common actions, for screens too narrow to show them all. The
 * list takes the width of the nearest positioned ancestor, usually the row of buttons.
 */
export function ActionMenu({ label, icon: Icon, items, className = '' }: ActionMenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={className}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((current) => !current)}
        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
        <span>{label}</span>
      </button>
      {open && (
        <ul
          id={listId}
          className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-xl border border-slate-700 bg-[#0f1420] shadow-2xl shadow-black/80"
        >
          {items.map(({ key, label: itemLabel, icon: ItemIcon, onSelect, href, disabled, hint, danger }) => (
            <li key={key} className="border-b border-slate-800/80 last:border-b-0">
              {href && !disabled ? (
                <a href={href} download onClick={() => setOpen(false)} className={`${ITEM_CLASS} text-slate-200`}>
                  <ItemIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {itemLabel}
                </a>
              ) : (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setOpen(false);
                    onSelect?.();
                  }}
                  className={`${ITEM_CLASS} ${danger ? 'text-rose-200' : 'text-slate-200'} disabled:text-slate-400 disabled:hover:bg-transparent`}
                >
                  <ItemIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {itemLabel}
                    {disabled && hint && <span className="block text-xs font-normal">{hint}</span>}
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
