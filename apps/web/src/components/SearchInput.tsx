import React, { useRef } from 'react';
import { Search, X } from 'lucide-react';
import { useI18n } from '../i18n';

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Also the accessible name. Defaults to "Search by name...". */
  placeholder?: string;
  className?: string;
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  className = '',
}: SearchInputProps): React.JSX.Element {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const label = placeholder ?? t('common.searchByName');
  return (
    <div className={`relative min-w-0 ${className}`}>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
        aria-hidden="true"
      />
      <input
        ref={inputRef}
        type="text"
        role="searchbox"
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault();
            onChange('');
          }
        }}
        className="w-full rounded-xl border border-slate-700/80 bg-[#0b0f19] py-2 pl-9 pr-9 text-sm text-slate-100 placeholder-slate-500 focus:border-rose-500/70 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
      />
      {value && (
        <button
          type="button"
          aria-label={t('common.clearSearch')}
          title={t('common.clearSearch')}
          onClick={() => {
            onChange('');
            inputRef.current?.focus();
          }}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-400 hover:text-slate-100"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
