import React, { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Search, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { SearchInput } from '../SearchInput';
import { FOCUS_OUTLINE, SELECTED_TAB } from '../ui';

/** The search of the filter bar. On phones it is a button, or what is searched for, and covers the row while in use. */
export function GallerySearchField({ value, onChange }: { value: string; onChange: (value: string) => void }): React.JSX.Element {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const label = t('gallery.filter.search');
  const open = () => {
    // Within the same tap, or iPhones would not open the keyboard.
    flushSync(() => setIsOpen(true));
    field.current?.querySelector('input')?.focus();
  };
  return (
    <>
      <div className={`flex h-9 min-w-0 shrink-0 items-center rounded-xl border text-xs font-semibold sm:hidden ${value ? `max-w-14 ${SELECTED_TAB}` : 'border-slate-700 bg-[#0b0f19] text-slate-200'}`}>
        <button
          ref={button}
          type="button"
          aria-label={value ? `${label} ${value}` : label}
          title={label}
          onClick={open}
          className={`flex h-full min-w-0 items-center gap-1 rounded-xl px-1.5 ${FOCUS_OUTLINE}`}
        >
          {value ? <span className="truncate">{value}</span> : <Search className="h-4 w-4" aria-hidden="true" />}
        </button>
        {value && (
          <button
            type="button"
            aria-label={t('common.clearSearch')}
            title={t('common.clearSearch')}
            onClick={() => {
              onChange('');
              button.current?.focus();
            }}
            className={`flex h-full shrink-0 items-center rounded-xl pr-1.5 ${FOCUS_OUTLINE}`}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      <div
        ref={field}
        // A tap on the button that clears the text must not take the focus, which would close the field first.
        onPointerDown={(e) => {
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
        onMouseDown={(e) => {
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setIsOpen(false);
        }}
        onKeyDown={(e) => {
          // With a text, the field itself takes Escape to clear it.
          if (!isOpen || e.nativeEvent.isComposing || e.defaultPrevented || (e.key !== 'Escape' && e.key !== 'Enter')) return;
          e.preventDefault();
          flushSync(() => setIsOpen(false));
          button.current?.focus();
        }}
        className={`min-w-0 sm:flex-1 ${
          isOpen ? 'max-sm:absolute max-sm:inset-0 max-sm:z-10 max-sm:flex max-sm:items-center max-sm:rounded-2xl max-sm:bg-[#111623] max-sm:px-2' : 'max-sm:hidden'
        }`}
      >
        <SearchInput value={value} onChange={onChange} placeholder={label} className="w-full" />
      </div>
    </>
  );
}
