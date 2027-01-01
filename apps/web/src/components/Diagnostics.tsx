import React from 'react';
import type { DiagnosticCode, ValidationDiagnostic } from '@rbd/core';
import { ExternalLink } from 'lucide-react';
import { useI18n } from '../i18n';
import { summarizeFinding } from '../lib/findings';
import { docsUrl } from '../lib/site';
import { EntityTag, KillerTags } from './EntityTag';
import { MoreList } from './MoreList';
import { FindingBody, FindingOutcome } from './RuleSources';
import { SEVERITY_STYLE } from './ui';

/** Entries that stay in view of a long list. */
const ENTITIES = 8;

/** Deep link to the documentation entry for a compiler/validator diagnostic code. */
export const diagnosticDocUrl = (code: DiagnosticCode, locale?: string): string =>
  docsUrl(`reference/diagnostics/#${code}`, locale);

/** Monospace badge linking directly to the documentation for a diagnostic code. */
export function DiagnosticCodeLink({
  code,
  className = '',
}: {
  code: DiagnosticCode;
  className?: string;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const label = t('diagnostics.viewDocs', { code });
  return (
    <a
      href={diagnosticDocUrl(code, locale)}
      target="_blank"
      rel="noopener noreferrer"
      title={label}
      aria-label={label}
      className={`inline-flex items-center gap-1 rounded bg-black/30 px-1.5 py-0.5 font-mono text-xs underline-offset-2 transition hover:bg-black/50 hover:text-white hover:underline ${className}`}
    >
      <span>{code}</span>
      <ExternalLink className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
    </a>
  );
}

/**
 * Validation errors, warnings and notes: what is wrong, where, and which rules cause it. `locale` is that of
 * the names of perks and the like, by default the language of the page.
 */
export function Diagnostics({ items, locale: gameLocale, onOpen }: { items: readonly ValidationDiagnostic[]; locale?: string; /** Makes the position a link to the line. */ onOpen?: (file: string, line?: number) => void }): React.JSX.Element | null {
  const { t, locale: pageLocale } = useI18n();
  const locale = gameLocale ?? pageLocale;
  if (items.length === 0) return null;
  return (
    <ul className="max-h-96 space-y-1.5 overflow-y-auto text-xs">
      {items.map(({ severity: level, code, file, line, message, suggestions, affected }, index) => {
        const severity = level === 'info' ? 'notice' : level;
        const { icon: Icon, text, border } = SEVERITY_STYLE[severity];
        const { killers = [], entities = [], category, blockedBy = [] } = affected ?? {};
        const item = { message, suggestions, category, entities, blockedBy };
        const { structured } = summarizeFinding(code, item);
        return (
          <li key={index} className={`space-y-1.5 rounded-lg border bg-[#0b0f19] px-3 py-2 text-slate-300 ${border}`}>
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="flex min-w-0 items-center gap-1.5 font-bold text-slate-100">
                <Icon className={`h-4 w-4 shrink-0 ${text}`} aria-label={t(`studio.severity.${severity}`)} />
                {t(`studio.code.${code}`)}
              </span>
              <DiagnosticCodeLink code={code} className="text-slate-300" />
            </div>
            <p className="wrap-anywhere font-mono text-slate-400">
              {onOpen && file ? (
                <button type="button" onClick={() => onOpen(file, line)} className="text-left text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">
                  {line ? `${file}:${line}` : file}
                </button>
              ) : (
                <>
                  {file}
                  {line ? `:${line}` : ''}
                </>
              )}
            </p>
            <FindingOutcome code={code} item={item} />
            {structured && category && entities.length > 0 && (
              <MoreList items={entities} limit={ENTITIES} keyOf={(slug) => slug} label={t(`explorer.category.${category}`)}>
                {(slug) => <EntityTag category={category} slug={slug} locale={locale} />}
              </MoreList>
            )}
            <FindingBody code={code} item={item} locale={locale} />
            {structured && killers.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-400">{t('studio.health.affected')}</span>
                <KillerTags slugs={killers} locale={locale} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
