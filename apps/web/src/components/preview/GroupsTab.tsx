import React, { useMemo, useState } from 'react';
import { groupDetail } from '@rbd/core';
import { GitCompareArrows, Plus } from 'lucide-react';
import { resolveLocalizedText } from '@rbd/catalog';
import { useI18n } from '../../i18n';
import { Button, Notice, Panel } from '../ui';
import { usePreview } from './context';
import { Unsaved } from './edit/DraftChanges';
import { DeleteGroup, GroupForm, GroupMembers, NewGroupPanel } from './edit/GroupEditor';
import { NotesEditor } from './edit/NotesEditor';
import { ScopeRulesEditor } from './edit/RuleEditor';
import { AuthoredRules } from './AuthoredRules';
import { GroupChip, GroupChips, KillerChips, useRestrictionLabel } from './parts';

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

function GroupView({ slug }: { slug: string }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, groupName, killerName, nameOf, gameLocale, go, editing } = usePreview();
  const restrictionLabel = useRestrictionLabel();
  const { group, exceptions, overlaps, exclusive } = useMemo(() => groupDetail(ruleset, slug), [ruleset, slug]);
  const notes = resolveLocalizedText(group.notes, gameLocale);
  return (
    <div className="space-y-4">
      <Panel
        title={groupName(slug)}
        description={(!editing && notes) || undefined}
        actions={
          <Button tone="info" icon={GitCompareArrows} onClick={() => go.compareFrom({ kind: 'groups', groupSlugs: [slug] })}>
            {t('studio.groups.compare')}
          </Button>
        }
      >
        <NotesEditor scope={{ kind: 'group', groupSlug: slug }} />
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
      </Panel>
      {editing && (
        <Panel
          title={t('studio.edit.groupHeading')}
          actions={
            <DeleteGroup
              group={group}
              onDone={() => {
                editing.pending.clear();
                go.select({ group: undefined });
              }}
            />
          }
        >
          {/* Starts over once its own values changed, for example by undoing. */}
          <GroupForm key={JSON.stringify([group.name, group.color, exclusive])} group={group} />
        </Panel>
      )}
      <Panel title={t('studio.groups.rules')} description={t('studio.groups.rulesNote', { file: `groups/${slug}.yaml` })}>
        {editing ? <ScopeRulesEditor scope={{ kind: 'group', groupSlug: slug }} /> : <AuthoredRules rules={group} />}
      </Panel>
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
                {restriction.kind !== 'combo' && restriction.kind !== 'blacklist' && entity && (
                  <span className="text-emerald-300">{t('studio.groups.exempted', { name: nameOf(restriction.category, entity) })}</span>
                )}
                <span className="font-mono text-xs text-slate-400">{file}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
