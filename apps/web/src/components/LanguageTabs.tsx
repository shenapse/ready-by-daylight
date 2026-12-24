import React, { useRef } from 'react';
import { nativeLanguageName } from '../lib/changelog';
import { SELECTED_SEGMENT } from './ui';

export interface LanguageTabsProps {
  /** Prefix for tab ids; the panel should be labelled by `languageTabId(idPrefix, selected)`. */
  idPrefix: string;
  panelId: string;
  label: string;
  languages: readonly string[];
  selected: string;
  onSelect: (language: string) => void;
}

export function languageTabId(idPrefix: string, language: string): string {
  return `${idPrefix}-tab-${language}`;
}

export function LanguageTabs({
  idPrefix,
  panelId,
  label,
  languages,
  selected,
  onSelect,
}: LanguageTabsProps): React.JSX.Element {
  const listRef = useRef<HTMLDivElement | null>(null);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const last = languages.length - 1;
    const index = languages.indexOf(selected);
    const next =
      e.key === 'ArrowRight'
        ? index === last ? 0 : index + 1
        : e.key === 'ArrowLeft'
          ? index === 0 ? last : index - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null;
    if (next === null) return;
    e.preventDefault();
    onSelect(languages[next]!);
    listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      onKeyDown={handleKeyDown}
      className="inline-flex flex-wrap gap-1 rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5"
    >
      {languages.map((language) => {
        const active = language === selected;
        return (
          <button
            key={language}
            id={languageTabId(idPrefix, language)}
            type="button"
            role="tab"
            lang={language}
            aria-selected={active}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(language)}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              active ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {nativeLanguageName(language)}
          </button>
        );
      })}
    </div>
  );
}
