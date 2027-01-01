import React, { useMemo, useState } from 'react';
import { groupDetail, groupHealth } from '@rbd/core';
import { GitCompareArrows, Plus } from 'lucide-react';
import { resolveLocalizedText } from '@rbd/catalog';
import { useI18n } from '../../i18n';
import { GROUP_SECTIONS } from '../../lib/projectPreview';
import { Button, Notice, Panel } from '../ui';
import { usePreview } from './context';
import { Unsaved } from './edit/DraftChanges';
import { DeleteGroup, GroupForm, GroupMembers, NewGroupPanel } from './edit/GroupEditor';
import { NotesEditor } from './edit/NotesEditor';
import { isRuleView, ScopeRulesEditor } from './edit/RuleEditor';
import { AuthoredRules } from './AuthoredRules';
import { GROUP_RESULTS, GroupEffectPanel, type GroupResult } from './GroupEffectPanel';
import { FoldedFindings } from './HealthTab';
import { useKept } from './memory';
import { GroupChip, GroupChips, KillerChips, Segmented, useRestrictionLabel } from './parts';
import { SectionNav, UnsavedCount } from './SectionNav';

/** Each group: what it sets, what other rules make of it, and whom it covers. */
export function GroupsTab(): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, search, go, groupName, groupColor, editing } = usePreview();
  const [creating, setCreating] = useState(false);
  const selected = ruleset.groups.find(({ slug }) => slug === search.group) ?? ruleset.groups[0];
  const open = async (slug: string) => {
    // Moving between groups asks by itself; closing the form for a new one does not.
    if (creating && editing && !(await editing.pending.confirmLoss())) return;
    setCreating(false);
    go.select({ group: slug });
  };
  const created = (slug: string) => {
    editing?.pending.clear();
    setCreating(false);
    go.select({ group: slug });
  };
  // A deleted group has no page left to say so.
  const deleted = <Unsaved showScope match={({ subject, after }) => subject.kind === 'group' && after.is === 'state' && after.state === 'deleted'} />;
  if (!selected) {
    return (
      <div className="space-y-4">
        <Notice>{t('studio.groups.none')}</Notice>
        {deleted}
        {editing && <NewGroupPanel onDone={created} />}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {deleted}
      {/* Beside the menu of the page, a list in a column of its own needs a wide screen. */}
      <div className="grid items-start gap-4 xl:grid-cols-[15rem_minmax(0,1fr)]">
      <nav aria-label={t('explorer.tab.groups')}>
        <ul className="flex flex-wrap gap-1.5 xl:flex-col">
          {ruleset.groups.map(({ slug, killerSlugs }) => (
            <li key={slug}>
              <button
                type="button"
                aria-pressed={slug === selected.slug}
                onClick={() => void open(slug)}
                className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                  slug === selected.slug ? 'border-sky-500 bg-sky-950/40 text-sky-100' : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-600'
                }`}
              >
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: groupColor(slug) ?? '#94a3b8' }} />
                <span className="min-w-0 flex-1 break-words">{groupName(slug)}</span>
                <UnsavedCount count={editing?.changes.filter((change) => change.scope.kind === 'group' && change.scope.groupSlug === slug).length ?? 0} />
                <span className="font-normal text-slate-400">{killerSlugs.length}</span>
              </button>
            </li>
          ))}
        </ul>
        {editing && (
          <div className="pt-2">
            <Button tone="info" icon={Plus} aria-expanded={creating} onClick={async () => (await editing.pending.confirmLoss()) && setCreating(!creating)}>
              {t('studio.edit.newGroup')}
            </Button>
          </div>
        )}
      </nav>
      {creating && editing ? <NewGroupPanel onDone={created} /> : <GroupView key={selected.slug} slug={selected.slug} />}
      </div>
    </div>
  );
}

/** How to read the rules of a group while nothing is edited: as its file says, or what they result in. */
const GROUP_VIEWS = ['written', ...GROUP_RESULTS] as const;
type GroupViewMode = (typeof GROUP_VIEWS)[number];

function GroupView({ slug }: { slug: string }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, search, groupName, gameLocale, go, health, editing } = usePreview();
  const detail = useMemo(() => groupDetail(ruleset, slug), [ruleset, slug]);
  const { group, exclusive } = detail;
  const diagnostics = useMemo(() => groupHealth(health, slug), [health, slug]);
  const findings = diagnostics.length > 0 && <FoldedFindings id={`findings:group:${slug}`} title="studio.groups.health" entries={diagnostics} />;
  // Kept while the author moves between groups, to compare them in the same view.
  const [view, setView] = useKept<GroupViewMode>('groups:view', 'written');
  const [result, setResult] = useKept<GroupResult>('groups:result', 'changes');
  const notes = resolveLocalizedText(group.notes, gameLocale);
  const heading = {
    title: groupName(slug),
    actions: (
      <Button tone="info" icon={GitCompareArrows} onClick={() => go.compareFrom({ kind: 'groups', groupSlugs: [slug] })}>
        {t('studio.groups.compare')}
      </Button>
    ),
  };
  const rulesNote = t('studio.groups.rulesNote', { file: `groups/${slug}.yaml` });
  if (!editing) {
    return (
      <div className="space-y-4">
        <Panel {...heading} description={notes || undefined}>
          <GroupFacts detail={detail} />
          {findings}
        </Panel>
        <Segmented
          label={t('studio.groups.view')}
          value={view}
          onChange={setView}
          options={GROUP_VIEWS.map((value) => ({ value, label: t(`studio.groups.view.${value}`) }))}
        />
        {view === 'written' ? (
          <Panel title={t('studio.groups.rules')} description={rulesNote}>
            <AuthoredRules rules={group} />
          </Panel>
        ) : (
          <GroupEffectPanel slug={slug} result={view} onResultChange={setView} />
        )}
        <GroupExceptions detail={detail} />
      </div>
    );
  }
  const section = search.groupSection ?? 'basics';
  return (
    <div className="space-y-4">
      <Panel {...heading} description={section === 'result' ? t('studio.groups.resultNote') : rulesNote}>
        {findings}
      </Panel>
      <SectionNav
        place={{ kind: 'group', groupSlug: slug }}
        sections={GROUP_SECTIONS}
        value={section}
        onChange={(next) => go.select({ groupSection: next === 'basics' ? undefined : next })}
      />
      <div key={section} className="space-y-4">
        {section === 'basics' && (
          <>
            <Panel title={t('studio.section.basics')}>
              <NotesEditor scope={{ kind: 'group', groupSlug: slug }} />
              <GroupFacts detail={detail} />
            </Panel>
            <Panel
              title={t('studio.edit.groupHeading')}
              actions={
                <DeleteGroup
                  group={group}
                  onDone={() => {
                    editing.pending.clear();
                    go.select({ group: undefined, groupSection: undefined });
                  }}
                />
              }
            >
              {/* Starts over once its own values changed, for example by undoing. */}
              <GroupForm key={JSON.stringify([group.name, group.color, exclusive])} group={group} />
            </Panel>
          </>
        )}
        {(isRuleView(section) || section === 'limits') && <ScopeRulesEditor scope={{ kind: 'group', groupSlug: slug }} section={section} />}
        {section === 'exceptions' && <GroupExceptions detail={detail} />}
        {section === 'result' && (
          <>
            <Segmented
              label={t('studio.groups.view')}
              value={result}
              onChange={setResult}
              options={GROUP_RESULTS.map((value) => ({ value, label: t(`studio.groups.view.${value}`) }))}
            />
            <GroupEffectPanel slug={slug} result={result} onResultChange={setResult} />
          </>
        )}
      </div>
    </div>
  );
}

type GroupDetail = ReturnType<typeof groupDetail>;

/** Whom the group covers, and how it relates to the other groups. */
function GroupFacts({ detail: { group, overlaps, exclusive } }: { detail: GroupDetail }): React.JSX.Element {
  const { t } = useI18n();
  const { editing } = usePreview();
  return (
    <>
      <div className="space-y-1.5">
        <h3 className="text-xs font-semibold text-slate-300">
          {t('studio.groups.members')} ({group.killerSlugs.length})
        </h3>
        {editing ? <GroupMembers group={group} /> : <KillerChips slugs={group.killerSlugs} />}
      </div>
      {exclusive.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold text-slate-300">{t('studio.groups.exclusive')}</h3>
          {exclusive.map((set) => (
            <GroupChips key={set.join('+')} slugs={set} />
          ))}
        </div>
      )}
      {overlaps.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold text-slate-300">{t('studio.groups.overlaps')}</h3>
          <ul className="space-y-1.5">
            {overlaps.map(({ groupSlug, killers }) => (
              <li key={groupSlug} className="flex flex-wrap items-center gap-2">
                <GroupChip slug={groupSlug} />
                <KillerChips slugs={killers} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** The exceptions that any file makes for the group. */
function GroupExceptions({ detail: { exceptions } }: { detail: GroupDetail }): React.JSX.Element {
  const { t } = useI18n();
  const { killerName, nameOf } = usePreview();
  const restrictionLabel = useRestrictionLabel();
  return (
    <Panel title={t('studio.groups.exceptions')} description={t('studio.groups.exceptionsNote')}>
      {exceptions.length === 0 ? (
        <p className="text-xs text-slate-400">{t('common.none')}</p>
      ) : (
        <ul className="divide-y divide-slate-800/70 text-xs">
          {exceptions.map(({ file, layer, owner, restriction, slug: entity }, index) => (
            <li key={index} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
              {layer === 'group' ? (
                <GroupChip slug={owner!} />
              ) : (
                <span className="font-semibold text-slate-200">{layer === 'killer' ? killerName(owner!) : t('explorer.tab.general')}</span>
              )}
              <span className="text-slate-300">{restrictionLabel(restriction)}</span>
              {restriction.kind !== 'combo' &&
                restriction.kind !== 'perk_repetition' &&
                restriction.kind !== 'blacklist' &&
                restriction.kind !== 'require' &&
                entity && (
                  <span className="text-emerald-300">{t('studio.groups.exempted', { name: nameOf(restriction.category, entity) })}</span>
                )}
              <span className="font-mono text-xs text-slate-400">{file}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
