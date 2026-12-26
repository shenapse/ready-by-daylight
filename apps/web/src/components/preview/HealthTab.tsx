import React from 'react';
import { classifyPath, type DiagnosticCode, type HealthEntry, type HealthItem, type HealthReport, type HealthSeverity } from '@rbd/core';
import { LocateFixed } from 'lucide-react';
import { useI18n } from '../../i18n';
import { healthTarget, isNotice, leadsNowhere, noticeKillerTarget } from '../../lib/projectPreview';
import { DiagnosticCodeLink } from '../Diagnostics';
import { buttonClass, Notice } from '../ui';
import { usePreview } from './context';
import { useKept } from './memory';
import { SourceError } from './OverviewTab';
import { categoryLabel, EntityChip, FoldedKillers, GroupChip, KillerChip, Segmented, SEVERITY_STYLE } from './parts';

/** Every problem by its cause, with what it affects. */
export function HealthTab(): React.JSX.Element {
  const { t } = useI18n();
  const { health, sourceHealth, project } = usePreview();
  const [filter, setFilter] = useKept<HealthSeverity | 'all'>('health', 'all');
  const shown = health.entries.filter(({ severity }) => filter === 'all' || severity === filter);
  return (
    <div className="space-y-4">
      {(sourceHealth || project.sourceErrorCode) && (
        <section aria-label={t('studio.health.sourceHeading')} className="space-y-3">
          <SourceError link={false} />
          {sourceHealth && <HealthEntries report={sourceHealth} locate={false} />}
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

/** Without `locate`, the findings are about files that are not on display: they are named by file and line. */
function HealthEntries({ report, locate }: { report: HealthReport; locate?: boolean }): React.JSX.Element {
  return (
    <div className="space-y-3">
      {report.entries.map((entry) => (
        <HealthCard key={`${entry.severity}-${entry.code}`} entry={entry} locate={locate} />
      ))}
    </div>
  );
}

export function HealthCard({ entry, killers = true, locate = true }: { entry: HealthEntry; killers?: boolean; locate?: boolean }): React.JSX.Element {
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
          <HealthRow key={index} code={code} item={item} killers={killers} locate={locate} />
        ))}
      </ul>
    </section>
  );
}

interface HealthRowProps {
  code: HealthEntry['code'];
  item: HealthItem;
  killers: boolean;
  locate: boolean;
}

function HealthRow({ code, item, killers, locate }: HealthRowProps): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, go, editing } = usePreview();
  const { message, suggestions, category, blockedBy } = item;
  // A notice about several killers has no place of its own, but one for each of them.
  const openKiller = (slug: string) => {
    const target = noticeKillerTarget(code, category, slug, ruleset, editing !== null);
    if (target) go.open(target.search, target.card);
    else go.killer(slug);
  };
  return (
    <li className="space-y-1.5 py-2.5 text-xs text-slate-300 first:pt-0 last:pb-0">
      {locate ? <Located code={code} item={item} /> : <FileLine item={item} />}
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
          <FoldedKillers slugs={item.killers} onOpen={locate && isNotice(code) ? openKiller : undefined} />
        </div>
      )}
      {locate && item.file && placeKind(item) !== null && (
        <p className="wrap-anywhere text-slate-400">
          {t('studio.health.file')}
          <span className="font-mono text-xs text-slate-400">{positionOf(item)}</span>
        </p>
      )}
    </li>
  );
}

const positionOf = ({ file, line, column }: HealthItem): string => [file, line, column].filter((part) => part !== undefined).join(':');

/** What a finding is about, to be named by its place; `null` when only its file can name it. */
function placeKind({ scope, file }: HealthItem): 'general' | 'group' | 'killer' | 'pool' | 'groups' | null {
  if (scope) return scope.kind;
  const kind = file === undefined ? undefined : classifyPath(file).kind;
  return kind === 'pool' || kind === 'manifest' ? 'pool' : kind === 'assignment' ? 'groups' : null;
}

function Entities({ item: { category, entities } }: { item: HealthItem }): React.JSX.Element | null {
  const { t } = useI18n();
  if (!category) return null;
  return (
    <>
      <span className="text-xs text-slate-400">{categoryLabel(t, category)}</span>
      {entities.map((slug) => (
        <EntityChip key={slug} category={category} slug={slug} />
      ))}
    </>
  );
}

/** Where a finding is in the files. */
function FileLine({ item }: { item: HealthItem }): React.JSX.Element | null {
  const { ruleset } = usePreview();
  const { file, scope, category } = item;
  const groupOfFile = scope?.kind === 'group' && ruleset.groups.some(({ slug }) => slug === scope.slug) ? scope.slug : undefined;
  if (!file && !category) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {file && <span className="font-mono text-xs text-slate-400">{positionOf(item)}</span>}
      {groupOfFile && <GroupChip slug={groupOfFile} />}
      <Entities item={item} />
    </div>
  );
}

/** Where a finding is in the editor, with a way there. */
function Located({ code, item }: Pick<HealthRowProps, 'code' | 'item'>): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, search, go, editing, killerName, groupName } = usePreview();
  const { scope, file, category, killers } = item;
  const kind = placeKind(item);
  const found = healthTarget(code, item, ruleset, editing !== null);
  const target = found && !leadsNowhere(search, found) ? found : null;
  if (!target && !kind && !file && !category) return null;
  const owner = scope && scope.kind !== 'general' ? scope : undefined;
  const place = owner ? (owner.kind === 'group' ? groupName(owner.slug) : killerName(owner.slug)) : kind ? t(`studio.place.${kind}`) : killers.length === 1 ? killerName(killers[0]!) : '';
  const where = [place, ...(category ? [categoryLabel(t, category)] : [])].filter(Boolean).join(' › ');
  const { tab, section } = target?.search ?? {};
  const label = t(`studio.health.open.${tab === 'pool' ? 'pool' : tab === 'killers' && section === undefined ? 'killer' : 'rule'}`);
  const name = t('studio.health.openNamed', { label, where });
  return (
    <div className="flex flex-wrap items-start gap-x-2 gap-y-1.5">
      <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-2">
        {owner?.kind === 'group' ? (
          <GroupChip slug={owner.slug} fixed />
        ) : owner?.kind === 'killer' ? (
          <KillerChip slug={owner.slug} fixed />
        ) : kind ? (
          <span className="font-semibold text-slate-200">{place}</span>
        ) : (
          file && <span className="wrap-anywhere font-mono text-xs text-slate-400">{positionOf(item)}</span>
        )}
        <Entities item={item} />
      </div>
      {target && (
        <button
          type="button"
          aria-label={name}
          title={name}
          onClick={() => go.open(target.search, target.card)}
          className={`${buttonClass('info')} ml-auto shrink-0 pointer-coarse:min-h-9`}
        >
          <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </button>
      )}
    </div>
  );
}
