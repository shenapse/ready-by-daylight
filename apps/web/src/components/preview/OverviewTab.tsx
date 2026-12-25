import React from 'react';
import { RULE_CATEGORIES } from '@rbd/core';
import { Activity, FilePenLine, GitCompare, Layers } from 'lucide-react';
import { useI18n } from '../../i18n';
import { isExplanationOnly, summarizeImpact } from '../../lib/changeImpact';
import { PLACE_GROUPS, type PreviewTab, summarizeChanges } from '../../lib/projectPreview';
import { Button, Loading, Notice, Panel } from '../ui';
import { usePreview } from './context';
import { GroupChips, KillerChips, SEVERITY_STYLE } from './parts';
import { PLACE_ICONS } from './PlaceNav';

/** Where to start: what can be done here, what is wrong, what changed, and which killers share which groups. */
export function OverviewTab(): React.JSX.Element {
  const { t } = useI18n();
  const { go, editing, editBlocker, trial } = usePreview();
  return (
    <div className="space-y-4">
      <SourceError />
      {editing ? (
        <Panel title={t('studio.overview.tasks')} icon={FilePenLine} description={t('studio.overview.tasksNote')}>
          <PlaceCards />
        </Panel>
      ) : (
        !trial &&
        !editBlocker && (
          <Notice>
            <p>{t('studio.overview.readOnly')}</p>
            <Button tone="info" icon={FilePenLine} onClick={() => go.select({ edit: 1, snapshot: undefined })}>
              {t('studio.edit.start')}
            </Button>
          </Notice>
        )
      )}
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel
          title={t('studio.place.health')}
          icon={Activity}
          actions={<Button onClick={() => go.tab('health')}>{t('studio.overview.openHealth')}</Button>}
        >
          <HealthSummary />
        </Panel>
        <Panel
          title={t('studio.place.changes')}
          icon={GitCompare}
          actions={<Button onClick={() => go.tab('changes')}>{t('studio.overview.openChanges')}</Button>}
        >
          <ChangeSummary />
        </Panel>
      </div>
      <Panel title={t('studio.overview.membership')} icon={Layers} description={t('studio.overview.membershipNote')}>
        <Membership />
      </Panel>
    </div>
  );
}

/** The places where rules are set, each with what it is for and how much it holds now. */
function PlaceCards(): React.JSX.Element {
  const { t } = useI18n();
  const { go, ruleset } = usePreview();
  const facts: Partial<Record<PreviewTab, string>> = {
    general: t('studio.card.banned', { count: RULE_CATEGORIES.reduce((sum, category) => sum + ruleset.baseline.rules[category].banned.length, 0) }),
    killers: t('studio.killerCount', { count: Object.values(ruleset.killers).filter(({ status }) => status === 'allowed').length }),
    groups: t('studio.overview.groupCount', { count: ruleset.groups.length }),
  };
  const [{ places }] = PLACE_GROUPS;
  return (
    <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {places.map((place) => {
        const Icon = PLACE_ICONS[place];
        return (
          <li key={place}>
            <button
              type="button"
              onClick={() => go.tab(place)}
              className="flex h-full w-full items-start gap-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-left transition hover:border-sky-500/60 hover:bg-sky-950/20"
            >
              <Icon className="mt-0.5 h-5 w-5 shrink-0 text-sky-300" aria-hidden="true" />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="text-sm font-bold text-slate-100">{t(`studio.place.${place}`)}</span>
                  {facts[place] && <span className="text-xs text-slate-400">{facts[place]}</span>}
                </span>
                <span className="block text-xs leading-relaxed text-slate-400">{t(`studio.place.${place}.note`)}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The newest files cannot be shown: what is on display is an older version. */
export function SourceError({ link = true }: { link?: boolean }): React.JSX.Element | null {
  const { t } = useI18n();
  const { project, preview, sourceHealth, go, editing, trial } = usePreview();
  const { snapshot, sourceSnapshot } = preview;
  if (!sourceHealth && !project.sourceErrorCode) return null;
  return (
    <Notice tone="error" title={t(!sourceHealth ? 'workspace.sourceUnreadable' : editing ? 'studio.edit.invalid' : 'workspace.sourceInvalid')}>
      {sourceHealth && sourceSnapshot && (
        <p>
          {t(trial ? 'try.invalidNote' : editing ? 'studio.edit.invalidNote' : 'studio.source.invalid', {
            newest: sourceSnapshot.revision,
            count: sourceSnapshot.errorCount,
            shown: snapshot.revision,
          })}
        </p>
      )}
      {project.sourceErrorCode && (
        <p>
          <span className="font-mono">{project.sourceErrorCode}</span> — {t('workspace.lastGoodStays')}
        </p>
      )}
      {link && sourceHealth && <Button onClick={() => go.tab('health')}>{t('studio.source.show')}</Button>}
    </Notice>
  );
}

function HealthSummary(): React.JSX.Element {
  const { t } = useI18n();
  const { health, go } = usePreview();
  if (health.entries.length === 0) return <p className="text-xs text-emerald-300">{t('studio.health.clean')}</p>;
  return (
    <ul className="space-y-1">
      {health.entries.map(({ severity, code, items, killers }) => {
        const { icon: Icon, text } = SEVERITY_STYLE[severity];
        return (
          <li key={`${severity}-${code}`}>
            <button
              type="button"
              onClick={() => go.tab('health')}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-slate-800/70"
            >
              <Icon className={`h-4 w-4 shrink-0 ${text}`} aria-label={t(`studio.severity.${severity}`)} />
              <span className="min-w-0 flex-1">{t(`studio.code.${code}`)}</span>
              {severity !== 'notice' && <strong className={text}>{items.length}</strong>}
              {killers.length > 0 && <span className="text-slate-400">{t('studio.killerCount', { count: killers.length })}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function ChangeSummary(): React.JSX.Element {
  const { t } = useI18n();
  const { base, comparison, comparisonError, ruleset, editing, go } = usePreview();
  if (!base) return <p className="text-xs text-slate-400">{t('workspace.compare.none')}</p>;
  if (comparisonError) return <Notice tone="warning">{comparisonError}</Notice>;
  if (!comparison) return <Loading label={t('common.loading')} />;
  const intro = t('studio.changes.against', { base: t(`workspace.snapshot.${base}`) });
  const explanations = base === 'saved' || base === 'start' ? (editing?.changes.filter(isExplanationOnly).length ?? 0) : 0;
  const explained = explanations > 0 && <p className="text-xs text-slate-300">{t('studio.explanation.summary', { count: explanations })}</p>;
  if (!comparison.diff.hasChanges) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-slate-300">
          {intro} {t('diff.none')}
        </p>
        {explained}
      </div>
    );
  }
  const impact = summarizeImpact(comparison.diff, comparison.before, ruleset);
  const summary = summarizeChanges(comparison.diff, comparison.review);
  const rows = [
    ['matchups', impact.matchups.length],
    ['killersBanned', impact.banned.length],
    ['killersUnbanned', impact.unbanned.length],
    ['newlyProhibited', summary.newlyProhibited],
    ['newlyAllowed', summary.newlyAllowed],
    ['groups', summary.groups],
    ['pool', summary.pool],
  ] as const;
  return (
    <button type="button" onClick={() => go.tab('changes')} className="w-full space-y-2 rounded-lg p-1 text-left transition hover:bg-slate-800/50">
      <span className="block text-xs text-slate-400">{intro}</span>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {rows.map(([key, count]) => (
          <div key={key} className="rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1.5">
            <dt className="text-xs text-slate-400">{t(`studio.changes.${key}`)}</dt>
            <dd className={`text-lg font-bold ${count > 0 ? 'text-slate-100' : 'text-slate-400'}`}>{count}</dd>
          </div>
        ))}
      </dl>
      {impact.unavailable.length > 0 && <p className="text-xs text-slate-400">{t('studio.changes.unavailable', { count: impact.unavailable.length })}</p>}
      {explained}
    </button>
  );
}

function Membership(): React.JSX.Element {
  const { t } = useI18n();
  const { membership } = usePreview();
  const { patterns, unassigned, banned, outOfPool } = membership;
  const rest = [
    ['unassigned', unassigned],
    ['banned', banned],
    ['outOfPool', outOfPool],
  ] as const;
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {patterns.map(({ groupSlugs, killers }) => (
        <li key={groupSlugs.join('+')} className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
          <div className="flex items-center justify-between gap-2">
            <GroupChips slugs={groupSlugs} />
            <span className="shrink-0 text-xs text-slate-400">{t('studio.killerCount', { count: killers.length })}</span>
          </div>
          <KillerChips slugs={killers} />
        </li>
      ))}
      {rest
        .filter(([, killers]) => killers.length > 0)
        .map(([key, killers]) => (
          <li key={key} className="space-y-2 rounded-xl border border-dashed border-slate-700 bg-[#0b0f19]/60 p-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-300">{t(`studio.membership.${key}`)}</span>
              <span className="text-slate-400">{t('studio.killerCount', { count: killers.length })}</span>
            </div>
            <KillerChips slugs={killers} muted={key !== 'unassigned'} />
          </li>
        ))}
    </ul>
  );
}
