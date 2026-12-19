import React, { useId, useState } from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { useI18n } from '../i18n';
import { chooseLanguage, textLanguages, type ChangelogView } from '../lib/changelog';
import { LanguageTabs, languageTabId } from './LanguageTabs';
import { Markdown } from './Markdown';

export interface ChangelogCardProps {
  entry: ChangelogView;
  gameLocale: string;
  /** Highlights the version whose rules are on screen. */
  isCurrent?: boolean;
}

export function ChangelogCard({
  entry,
  gameLocale,
  isCurrent = false,
}: ChangelogCardProps): React.JSX.Element {
  const { t, locale: uiLocale } = useI18n();
  const id = useId();
  // Null until the reader picks a tab, so that the default keeps following the app language.
  const [chosen, setChosen] = useState<string | null>(null);

  const languages = textLanguages(entry.body);
  const language =
    chosen && languages.includes(chosen)
      ? chosen
      : chooseLanguage(languages, [gameLocale, uiLocale]);
  const hasTabs = languages.length > 1 && language !== undefined;
  const body =
    typeof entry.body === 'string' ? entry.body : language ? (entry.body[language] ?? '') : '';
  const title = resolveLocalizedText(entry.title, hasTabs ? language : gameLocale);
  const panelId = `${id}-panel`;

  return (
    <article
      className={`rounded-2xl border bg-[#111623] p-5 ${
        isCurrent ? 'border-rose-500/30' : 'border-slate-800'
      }`}
    >
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            className={`rounded bg-slate-800 px-2 py-0.5 font-mono text-xs font-bold ${
              isCurrent ? 'text-rose-300' : 'text-slate-100'
            }`}
          >
            {entry.version}
          </span>
          {title && (
            <span className="min-w-0 break-words text-sm font-semibold text-slate-200">
              {title}
            </span>
          )}
        </h2>
        <div className="flex items-center gap-2 text-xs">
          {isCurrent && (
            <span className="text-slate-400">{t('explorer.changelog.current')}</span>
          )}
          {entry.date && <span className="font-mono text-slate-500">{entry.date}</span>}
        </div>
      </header>

      {hasTabs && (
        <div className="mb-3">
          <LanguageTabs
            idPrefix={id}
            panelId={panelId}
            label={t('explorer.changelog.languages')}
            languages={languages}
            selected={language}
            onSelect={setChosen}
          />
        </div>
      )}

      <div
        id={panelId}
        {...(hasTabs && { role: 'tabpanel', 'aria-labelledby': languageTabId(id, language) })}
      >
        <Markdown text={body} lang={language} />
      </div>
    </article>
  );
}
