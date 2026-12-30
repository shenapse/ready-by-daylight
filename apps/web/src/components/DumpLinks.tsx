import React from 'react';
import { Download } from 'lucide-react';
import { useI18n } from '../i18n';

const FORMATS = ['markdown', 'text', 'json', 'zip'] as const;
export type DumpFormat = (typeof FORMATS)[number];

/** Downloads in every format for the people who manage the rules, whatever the export policy is. */
export function DumpLinks({ href }: { href: (format: DumpFormat) => string }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-1 gap-2">
      {FORMATS.map((format) => (
        <a
          key={format}
          href={href(format)}
          download
          className="inline-flex items-center justify-between rounded-xl border border-slate-700 bg-[#0b0f19] px-3.5 py-2.5 text-xs font-semibold text-slate-200 transition hover:border-sky-500/60 hover:text-white"
        >
          <span>{t(`organizer.dump.${format}`)}</span>
          <Download className="h-4 w-4 text-sky-400" />
        </a>
      ))}
    </div>
  );
}
