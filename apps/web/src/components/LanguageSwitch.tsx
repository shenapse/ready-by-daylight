import React from 'react';
import { useI18n } from '../i18n';
import { SELECTED_SEGMENT } from './ui';

export function LanguageSwitch({ onChange }: { onChange: (locale: string) => void }): React.JSX.Element {
  const { t, locale, locales } = useI18n();
  return (
    <div
      className="inline-flex items-center rounded-lg border border-slate-800 bg-[#111623] p-0.5 text-xs font-bold"
      role="group"
      aria-label={t('nav.language')}
    >
      {locales.map(({ code, shortName }) => (
        <button
          key={code}
          type="button"
          aria-pressed={locale === code}
          onClick={() => onChange(code)}
          className={`rounded-md px-2 py-1 transition ${locale === code ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'}`}
        >
          {shortName}
        </button>
      ))}
    </div>
  );
}
