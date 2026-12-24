import React, { useId, useState } from 'react';
import { SUPPORTED_GAME_LOCALES } from '@rbd/catalog';
import { Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { chooseLanguage, nativeLanguageName } from '../lib/changelog';
import { LanguageTabs, languageTabId } from './LanguageTabs';
import { Markdown } from './Markdown';
import { SELECTED_SEGMENT } from './ui';

export interface ChangelogEditorProps {
  /** Markdown drafts keyed by locale; blank drafts are allowed while editing. */
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}

export function ChangelogEditor({ value, onChange }: ChangelogEditorProps): React.JSX.Element {
  const { t, locale: uiLocale } = useI18n();
  const id = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  // With no drafts yet, offer one empty editor in the organizer's own language.
  const drafts = Object.keys(value).length > 0 ? value : { [uiLocale]: '' };
  const languages = Object.keys(drafts);
  const language =
    selected && languages.includes(selected) ? selected : chooseLanguage(languages, [uiLocale])!;
  const text = drafts[language] ?? '';
  const addable = SUPPORTED_GAME_LOCALES.filter((locale) => !languages.includes(locale));
  const panelId = `${id}-panel`;

  const addLanguage = (locale: string) => {
    onChange({ ...drafts, [locale]: '' });
    setSelected(locale);
    setPreviewing(false);
  };

  const removeLanguage = () => {
    const question = t('organizer.publish.changelogRemoveConfirm', {
      language: nativeLanguageName(language),
    });
    if (text.trim() && !window.confirm(question)) return;
    const { [language]: _removed, ...rest } = drafts;
    onChange(rest);
    setSelected(null);
  };

  return (
    <div>
      <div className="mb-1 text-xs font-semibold text-slate-400">
        {t('organizer.publish.changelog')}
      </div>
      <p className="mb-2 text-xs text-slate-500">{t('organizer.publish.changelogHint')}</p>

      <div className="mb-2 flex flex-wrap items-center gap-2">
        <LanguageTabs
          idPrefix={id}
          panelId={panelId}
          label={t('organizer.publish.changelogLanguages')}
          languages={languages}
          selected={language}
          onSelect={setSelected}
        />
        {addable.length > 0 && (
          <select
            aria-label={t('organizer.publish.changelogAddLanguage')}
            value=""
            onChange={(e) => addLanguage(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0b0f19] px-2 py-1.5 text-xs text-slate-300"
          >
            <option value="" disabled>
              + {t('organizer.publish.changelogAddLanguage')}
            </option>
            {addable.map((locale) => (
              <option key={locale} value={locale}>
                {nativeLanguageName(locale)}
              </option>
            ))}
          </select>
        )}
        {languages.length > 1 && (
          <button
            type="button"
            onClick={removeLanguage}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1.5 text-xs text-slate-300 transition hover:border-rose-500/50 hover:text-rose-200"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t('organizer.publish.changelogRemoveLanguage', {
              language: nativeLanguageName(language),
            })}
          </button>
        )}
        <div className="ml-auto inline-flex rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5 text-xs">
          {[false, true].map((isPreview) => (
            <button
              key={String(isPreview)}
              type="button"
              aria-pressed={previewing === isPreview}
              onClick={() => setPreviewing(isPreview)}
              className={`rounded-md px-2.5 py-1 font-semibold ${
                previewing === isPreview
                  ? SELECTED_SEGMENT
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t(isPreview ? 'organizer.publish.changelogPreview' : 'organizer.publish.changelogWrite')}
            </button>
          ))}
        </div>
      </div>

      <div id={panelId} role="tabpanel" aria-labelledby={languageTabId(id, language)}>
        {previewing ? (
          <div className="min-h-36 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2">
            {text.trim() ? (
              <Markdown text={text} lang={language} />
            ) : (
              <p className="text-xs text-slate-500">
                {t('organizer.publish.changelogPreviewEmpty')}
              </p>
            )}
          </div>
        ) : (
          <textarea
            rows={8}
            lang={language}
            aria-label={`${t('organizer.publish.changelog')} (${nativeLanguageName(language)})`}
            value={text}
            onChange={(e) => onChange({ ...drafts, [language]: e.target.value })}
            placeholder={t('organizer.publish.changelogPlaceholder')}
            className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100"
          />
        )}
      </div>
    </div>
  );
}
