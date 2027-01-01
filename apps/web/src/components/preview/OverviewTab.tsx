import React from 'react';
import { RULE_CATEGORIES } from '@rbd/core';
import { Activity, CheckCircle2, FilePenLine, GitCompare, Info, Layers, Loader2, type LucideIcon } from 'lucide-react';
import { useI18n } from '../../i18n';
import { isExplanationOnly, summarizeImpact } from '../../lib/changeImpact';
import { PLACE_GROUPS, type PreviewTab, summarizeChanges } from '../../lib/projectPreview';
import { Button, Notice, Panel, SEVERITY_STYLE } from '../ui';
import { usePreview } from './context';
import { KeptDetails } from './memory';
import { GroupChips, KillerChips } from './parts';
import { PLACE_ICONS, useUnsavedByPlace } from './PlaceNav';
import { UnsavedCount } from './SectionNav';

/** Where to start: what is wrong, what can be done here, what changed, and which killers share which groups. */
export function OverviewTab(): React.JSX.Element {
  const { t } = useI18n();
  const { go, health, editing, editBlocker, trial, local } = usePreview();
  const problems = health.errors + health.warnings > 0;
  const changes = useChangeStatus();
  // Two lines share a row; anything taller has its own.
  const paired = !problems && changes.line;
  return (
    <div className="space-y-4">
      <SourceError />
      {problems && <HealthProblems />}
      {editing ? (
        <Panel title={t('studio.overview.tasks')} icon={FilePenLine} description={t('studio.overview.tasksNote')}>
          <PlaceCards />
        </Panel>
      ) : (
        !trial &&
        !local &&
        !editBlocker && (
          <Notice>
            <p>{t('studio.overview.readOnly')}</p>
            <Button tone="info" icon={FilePenLine} onClick={() => go.select({ edit: 1, snapshot: undefined })}>
              {t('studio.edit.start')}
            </Button>
          </Notice>
        )
      )}
      <div className={paired ? 'grid gap-3 xl:grid-cols-2' : 'space-y-4'}>
        {!problems && <HealthLine />}
        {changes.content}
      </div>
      <Panel title={t('studio.overview.membership')} icon={Layers} description={t('studio.overview.membershipNote')}>
        <Membership />
      </Panel>
    </div>
  );
}

/** Something that needs no attention now, in one line. */
function StatusLine({ label, icon: Icon, tone, message, action }: { label: string; icon: LucideIcon; tone: string; message: React.ReactNode; action?: React.ReactNode }): React.JSX.Element {
  return (
    <section aria-label={label} className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-slate-800 bg-[#111623] px-3 py-2 text-xs">
      <Icon className={`h-4 w-4 shrink-0 ${tone}`} aria-hidden="true" />
      <h2 className="font-bold text-slate-100">{label}</h2>
      <p className="min-w-0 flex-1 basis-40 text-slate-300">{message}</p>
      {action}
    </section>
  );
}

/** The places where rules are set, each with what it is for and how much it holds now. */
function PlaceCards(): React.JSX.Element {
  const { t } = useI18n();
  const { go, ruleset } = usePreview();
  const unsaved = useUnsavedByPlace();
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
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="text-sm font-bold text-slate-100">{t(`studio.place.${place}`)}</span>
                    <UnsavedCount count={unsaved.get(place) ?? 0} />
                  </span>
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
  const { project, preview, sourceHealth, go, editing, trial, local } = usePreview();
  const { snapshot, sourceSnapshot } = preview;
  if (!sourceHealth && !project.sourceErrorCode) return null;
  return (
    <Notice tone="error" title={t(!sourceHealth ? 'workspace.sourceUnreadable' : editing ? 'studio.edit.invalid' : 'workspace.sourceInvalid')}>
      {sourceHealth && sourceSnapshot && (
        <p>
          {t(local ? 'sandbox.invalidNote' : trial ? 'editor.invalidNote' : editing ? 'studio.edit.invalidNote' : 'studio.source.invalid', {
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

/** The errors and warnings by their cause. What is only good to know is counted below. */
function HealthProblems(): React.JSX.Element {
  const { t } = useI18n();
  const { health, sourceHealth, project, go } = usePreview();
  // Above are the problems of the newest files: these are of another version.
  const older = sourceHealth !== null || Boolean(project.sourceErrorCode);
  return (
    <Panel
      title={t('studio.place.health')}
      icon={Activity}
      description={older ? t('studio.health.shownHeading') : undefined}
      actions={<Button onClick={() => go.tab('health')}>{t('studio.overview.openHealth')}</Button>}
    >
      <ul className="space-y-1">
        {health.entries
          .filter(({ severity }) => severity !== 'notice')
          .map(({ severity, code, items, killers }) => {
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
                  <strong className={text}>{items.length}</strong>
                  {killers.length > 0 && <span className="text-slate-400">{t('studio.killerCount', { count: killers.length })}</span>}
                </button>
              </li>
            );
          })}
      </ul>
      {health.notices > 0 && <p className="px-2 text-xs text-slate-400">{t('studio.overview.noticesOnly', { count: health.notices })}</p>}
    </Panel>
  );
}

/** Without errors and warnings. */
function HealthLine(): React.JSX.Element {
  const { t } = useI18n();
  const { health, go } = usePreview();
  const label = t('studio.place.health');
  if (health.notices === 0) return <StatusLine label={label} icon={CheckCircle2} tone="text-emerald-300" message={t('studio.health.clean')} />;
  return (
    <StatusLine
      label={label}
      icon={Info}
      tone="text-sky-300"
      message={t('studio.overview.noticesOnly', { count: health.notices })}
      action={<Button onClick={() => go.tab('health')}>{t('studio.overview.openHealth')}</Button>}
    />
  );
}

/** What changed since the reference. `line`: it takes one line, as there is little to say. */
function useChangeStatus(): { line: boolean; content: React.JSX.Element } {
  const { t } = useI18n();
  const { base, comparison, comparisonError, ruleset, editing, go } = usePreview();
  const line = (message: string, action?: React.ReactNode, icon = GitCompare, tone = 'text-sky-300') => ({
    line: true,
    content: <StatusLine label={t('studio.place.changes')} icon={icon} tone={tone} message={message} action={action} />,
  });
  if (!base) return line(t('workspace.compare.none'));
  if (comparisonError) return { line: false, content: <Notice tone="warning">{comparisonError}</Notice> };
  if (!comparison) return line(t('common.loading'), undefined, Loader2, 'animate-spin text-slate-400');
  const intro = t('studio.changes.against', { base: t(`workspace.snapshot.${base}`) });
  const all = <Button onClick={() => go.tab('changes')}>{t('studio.overview.openChanges')}</Button>;
  const explanations = base === 'saved' || base === 'start' ? (editing?.changes.filter(isExplanationOnly).length ?? 0) : 0;
  const explained = t('studio.explanation.summary', { count: explanations });
  if (!comparison.diff.hasChanges) return explanations > 0 ? line(explained, all) : line(`${intro} ${t('diff.none')}`);
  const impact = summarizeImpact(comparison.diff, comparison.before, ruleset);
  const summary = summarizeChanges(comparison.diff, comparison.review);
  const rows = (
    [
      ['matchups', impact.matchups.length],
      ['killersBanned', impact.banned.length],
      ['killersUnbanned', impact.unbanned.length],
      ['newlyProhibited', summary.newlyProhibited],
      ['newlyAllowed', summary.newlyAllowed],
      ['groups', summary.groups],
      ['pool', summary.pool],
    ] as const
  ).filter(([, count]) => count > 0);
  const content = (
    <Panel title={t('studio.place.changes')} icon={GitCompare} actions={all}>
      <p className="text-xs text-slate-400">{intro}</p>
      {rows.length === 0 ? (
        <p className="text-xs text-slate-300">{t('studio.badge.noImpact')}</p>
      ) : (
        <dl className="flex flex-wrap gap-2">
          {rows.map(([key, count]) => (
            <div key={key} className="flex flex-row-reverse items-baseline justify-end gap-2 rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1.5">
              <dt className="text-xs text-slate-300 sm:whitespace-nowrap">{t(`studio.changes.${key}`)}</dt>
              <dd className="text-lg font-bold text-slate-100">{count}</dd>
            </div>
          ))}
        </dl>
      )}
      {impact.unavailable.length > 0 && <p className="text-xs text-slate-400">{t('studio.changes.unavailable', { count: impact.unavailable.length })}</p>}
      {explanations > 0 && <p className="text-xs text-slate-300">{explained}</p>}
    </Panel>
  );
  return { line: false, content };
}

/** The killers by their groups. Those that nobody can play come last, folded. */
function Membership(): React.JSX.Element {
  const { t } = useI18n();
  const { membership } = usePreview();
  const { patterns, unassigned, banned, outOfPool } = membership;
  const unplayable = ([['banned', banned], ['outOfPool', outOfPool]] as const).filter(([, killers]) => killers.length > 0);
  return (
    <>
      {patterns.length + unassigned.length > 0 && (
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
          {unassigned.length > 0 && (
            <li className="space-y-2 rounded-xl border border-dashed border-slate-700 bg-[#0b0f19]/60 p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-300">{t('studio.membership.unassigned')}</span>
                <span className="text-slate-400">{t('studio.killerCount', { count: unassigned.length })}</span>
              </div>
              <KillerChips slugs={unassigned} />
            </li>
          )}
        </ul>
      )}
      {unplayable.length > 0 && (
        <div className="grid items-start gap-2 md:grid-cols-2">
          {unplayable.map(([key, killers]) => (
            <KeptDetails key={key} id={`overview:membership:${key}`} className="rounded-xl border border-dashed border-slate-700 bg-[#0b0f19]/60 px-3 py-1.5">
              {/* Not a flex box, which would lose the marker of the browser. */}
              <summary className="cursor-pointer py-1 text-xs font-semibold text-slate-300 pointer-coarse:py-2.5">
                {t(`studio.membership.${key}`)} <span className="font-normal text-slate-400">· {t('studio.killerCount', { count: killers.length })}</span>
              </summary>
              <div className="pb-1.5 pt-1">
                <KillerChips slugs={killers} muted />
              </div>
            </KeptDetails>
          ))}
        </div>
      )}
    </>
  );
}
