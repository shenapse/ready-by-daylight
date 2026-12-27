import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, type LucideIcon } from 'lucide-react';

export interface ActionMenuItem {
  key: string;
  label: string;
  icon: LucideIcon;
  /** Either runs something or, with `href`, downloads a file. */
  onSelect?: () => void;
  href?: string;
  /** The `href` is a page, opened in a new tab, rather than a file. */
  external?: boolean;
  /** Sets the item apart from those before it. */
  divided?: boolean;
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
  /** Marks the button as a menu, where its label alone would not. */
  chevron?: boolean;
  /** Where the list is, how wide, and above what. */
  listClass?: string;
}

const ITEM_CLASS =
  'flex w-full items-center gap-2.5 px-3.5 py-3 text-left text-sm font-medium hover:bg-slate-800 focus-visible:bg-slate-800';

/**
 * A button that opens a list of less common actions, for screens too narrow to show them all. The
 * list takes the width of the nearest positioned ancestor, usually the row of buttons.
 */
export function ActionMenu({ label, icon: Icon, items, className = '', chevron = false, listClass = 'inset-x-0 z-30' }: ActionMenuProps): React.JSX.Element {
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
        {chevron && <ChevronDown className="h-3.5 w-3.5 opacity-75" aria-hidden="true" />}
      </button>
      {open && (
        <ul
          id={listId}
          className={`absolute top-full mt-1.5 overflow-hidden rounded-xl border border-slate-700 bg-[#0f1420] shadow-2xl shadow-black/80 ${listClass}`}
        >
          {items.map(({ key, label: itemLabel, icon: ItemIcon, onSelect, href, external, divided, disabled, hint, danger }) => (
            <li key={key} className={`border-slate-800/80 ${divided ? 'border-t-4' : 'not-first:border-t'}`}>
              {href && !disabled ? (
                <a
                  href={href}
                  {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : { download: true })}
                  onClick={() => setOpen(false)} className={`${ITEM_CLASS} text-slate-200`}
                >
                  <ItemIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {itemLabel}
                  {external && <ExternalLink className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />}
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
