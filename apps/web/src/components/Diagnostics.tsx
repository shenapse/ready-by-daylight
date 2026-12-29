import React from 'react';
import type { DiagnosticCode, ValidationDiagnostic } from '@rbd/core';
import { ExternalLink } from 'lucide-react';
import { useI18n } from '../i18n';
import { docsUrl } from '../lib/site';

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

/** Validation errors, warnings and notes with their file, line, and diagnostic code doc link. */
export function Diagnostics({ items }: { items: ValidationDiagnostic[] }): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <ul className="max-h-72 space-y-1.5 overflow-y-auto text-xs">
      {items.map((item, index) => (
        <li
          key={index}
          className={`rounded-lg border px-3 py-2 ${
            item.severity === 'error'
              ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
              : item.severity === 'warning'
                ? 'border-amber-500/40 bg-amber-950/25 text-amber-200'
                : 'border-sky-500/40 bg-sky-950/25 text-sky-200'
          }`}
        >
          <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
            <span className="font-mono">
              {item.file}
              {item.line ? `:${item.line}` : ''}
            </span>
            <DiagnosticCodeLink code={item.code} />
          </div>
          <p className="leading-relaxed">{item.message}</p>
          {item.suggestions && item.suggestions.length > 0 && (
            <span className="mt-1 block font-mono text-xs opacity-75">→ {item.suggestions.join(' / ')}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
