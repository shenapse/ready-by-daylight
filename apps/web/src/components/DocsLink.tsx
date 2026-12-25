import React from 'react';
import { BookOpen, ExternalLink } from 'lucide-react';
import { useI18n } from '../i18n';
import { docsUrl } from '../lib/site';

/** Contextual deep link into the static documentation site, opened in a new tab so edits are not lost. */
export function DocsLink({
  page = '',
  label,
  className = '',
}: {
  page?: string;
  label: string;
  className?: string;
}): React.JSX.Element {
  const { locale } = useI18n();
  return (
    <a
      href={docsUrl(page, locale)}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300 underline decoration-dotted underline-offset-2 transition hover:text-white ${className}`}
    >
      <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
      <ExternalLink className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
    </a>
  );
}
