import React, { useState } from 'react';
import type { DiagnosticCode, HealthEntry, HealthItem, HealthReport, HealthSeverity } from '@rbd/core';
import { useI18n } from '../../i18n';
import { DiagnosticCodeLink } from '../Diagnostics';
import { Notice } from '../ui';
import { usePreview } from './context';
import { SourceError } from './OverviewTab';
import { categoryLabel, EntityChip, FoldedKillers, GroupChip, Segmented, SEVERITY_STYLE } from './parts';

/** Every problem by its cause, with what it affects. */
export function HealthTab(): React.JSX.Element {
  const { t } = useI18n();
  const { health, sourceHealth, project } = usePreview();
  const [filter, setFilter] = useState<HealthSeverity | 'all'>('all');
  const shown = health.entries.filter(({ severity }) => filter === 'all' || severity === filter);
  return (
    <div className="space-y-4">
      {(sourceHealth || project.sourceErrorCode) && (
        <section aria-label={t('studio.health.sourceHeading')} className="space-y-3">
          <SourceError link={false} />
          {sourceHealth && <HealthEntries report={sourceHealth} />}
          <h2 className="border-t border-slate-800 pt-4 text-sm font-bold text-slate-100">{t('studio.health.shownHeading')}</h2>
        </section>
      )}
      {health.entries.length === 0 ? (
        <Notice>{t('studio.health.clean')}</Notice>
      ) : (
        <>
          <Segmented
            label={t('manage.show')}
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: t('common.all') },
              { value: 'error', label: `${t('studio.severity.error')} (${health.errors})`, disabled: health.errors === 0 },
              { value: 'warning', label: `${t('studio.severity.warning')} (${health.warnings})`, disabled: health.warnings === 0 },
              { value: 'notice', label: `${t('studio.severity.notice')} (${health.notices})`, disabled: health.notices === 0 },
            ]}
          />
          <HealthEntries report={{ ...health, entries: shown }} />
        </>
      )}
    </div>
  );
}

function HealthEntries({ report }: { report: HealthReport }): React.JSX.Element {
  return (
    <div className="space-y-3">
      {report.entries.map((entry) => (
        <HealthCard key={`${entry.severity}-${entry.code}`} entry={entry} />
      ))}
    </div>
  );
}

export function HealthCard({ entry, killers = true }: { entry: HealthEntry; killers?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const { severity, code, items } = entry;
  const { icon: Icon, text, border } = SEVERITY_STYLE[severity];
  return (
    <section className={`space-y-2 rounded-2xl border bg-[#111623] p-4 ${border}`}>
      <h3 className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold text-slate-100">
        <span className="flex items-center gap-2">
          <Icon className={`h-4 w-4 shrink-0 ${text}`} aria-label={t(`studio.severity.${severity}`)} />
          {t(`studio.code.${code}`)}
          {items.length > 1 && <span className={`text-xs ${text}`}>×{items.length}</span>}
        </span>
        {severity !== 'notice' && (
          <DiagnosticCodeLink code={code as DiagnosticCode} className="font-normal text-slate-300" />
        )}
      </h3>
      <ul className="divide-y divide-slate-800/70">
        {items.map((item, index) => (
          <HealthRow key={index} item={item} killers={killers} />
        ))}
      </ul>
    </section>
  );
}

function HealthRow({ item, killers }: { item: HealthItem; killers: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset } = usePreview();
  const { file, line, column, message, suggestions, scope, entities, category, blockedBy } = item;
  const groupOfFile = scope?.kind === 'group' && ruleset.groups.some(({ slug }) => slug === scope.slug) ? scope.slug : undefined;
  return (
    <li className="space-y-1.5 py-2.5 text-xs text-slate-300 first:pt-0 last:pb-0">
      {(file || category) && (
        <div className="flex flex-wrap items-center gap-2">
          {file && (
            <span className="font-mono text-xs text-slate-400">
              {file}
              {line !== undefined && `:${line}`}
              {column !== undefined && `:${column}`}
            </span>
          )}
          {groupOfFile && <GroupChip slug={groupOfFile} />}
          {category && <span className="text-xs text-slate-400">{categoryLabel(t, category)}</span>}
          {category && entities.map((slug) => <EntityChip key={slug} category={category} slug={slug} />)}
        </div>
      )}
      {message && <p className="leading-relaxed">{message}</p>}
      {suggestions && suggestions.length > 0 && <p className="font-mono text-xs text-slate-400">→ {suggestions.join(' / ')}</p>}
      {blockedBy.length > 0 && (
        <p>
          <span className="text-slate-400">{t('studio.health.blockedBy')} </span>
          <span className="font-mono text-xs text-rose-200">{blockedBy.join(t('common.listSeparator'))}</span>
        </p>
      )}
      {killers && item.killers.length > 0 && (
        <div className="flex flex-wrap items-start gap-2">
          <span className="pt-1 text-slate-400">{t('studio.health.affected')}</span>
          <FoldedKillers slugs={item.killers} />
        </div>
      )}
    </li>
  );
}
