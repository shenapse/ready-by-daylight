import React, { useState } from 'react';
import type { LocalizedText } from '@rbd/catalog';
import { type CompiledKiller, type KillerSettingsPatch, mutateKillerGroups, mutateKillerSettings, type RuleListKind, TEXT_LIMITS } from '@rbd/core';
import { Ban } from 'lucide-react';
import { useI18n } from '../../../i18n';
import type { DraftChange } from '../../../lib/draftChanges';
import { cleanText, killerMapListEdit, listableMaps, mapListState, sameText } from '../../../lib/ruleEditing';
import { Button, Notice } from '../../ui';
import { usePreview } from '../context';
import { EntityChip } from '../parts';
import { RuleCard } from '../RuleCard';
import { AddPicker } from './AddPicker';
import { useConfirmedEdits, useNameList } from './confirmed';
import { Unsaved } from './DraftChanges';
import { LocalizedTextField, RemoveButton, ToggleChip } from './fields';
import { usePendingInput } from './pending';
import { MapListEditor } from './RuleListEditor';

/** The settings of a killer that are not rules, its groups and its notes. */
export function KillerBasicsEditor({ killer }: { killer: CompiledKiller }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, killerName, groupName } = usePreview();
  const edits = useConfirmedEdits();
  if (!editing) return null;
  const slug = killer.killerSlug;
  const name = killerName(slug);
  const set = (label: string, patch: KillerSettingsPatch) => editing.apply(label, (files) => mutateKillerSettings(files, slug, patch, editing.catalog));
  const groups = killer.groupSlugs ?? [];
  const notes = killer.overrides?.notes;
  const mine = (kind: DraftChange['subject']['kind']) => ({ scope, subject }: DraftChange) =>
    scope.kind === 'killer' && scope.killerSlug === slug && kind === subject.kind;
  return (
    <>
      {ruleset.groups.length > 0 && (
        <RuleCard title={t('explorer.tab.groups')}>
          <div className="flex flex-wrap gap-1.5">
            {ruleset.groups.map((group) => {
              const member = groups.includes(group.slug);
              return (
                <ToggleChip
                  key={group.slug}
                  pressed={member}
                  onClick={() =>
                    member
                      ? editing.apply(t('studio.edit.did.member.remove', { killer: name, group: groupName(group.slug) }), (files) =>
                          mutateKillerGroups(files, slug, { remove: [group.slug] }, editing.catalog),
                        )
                      : void edits.joinGroup(slug, group.slug)
                  }
                >
                  {groupName(group.slug)}
                </ToggleChip>
              );
            })}
          </div>
          {ruleset.exclusiveGroups && ruleset.exclusiveGroups.length > 0 && <p className="text-slate-400">{t('studio.edit.exclusiveNote')}</p>}
          <Unsaved match={mine('groups')} />
        </RuleCard>
      )}
      <RuleCard title={t('explorer.killer.antiFacecamp')}>
        <label className="inline-flex items-center gap-2 text-slate-200">
          <input
            type="checkbox"
            checked={killer.antiFacecampPermitted}
            onChange={(e) => set(t(`studio.edit.did.antiFacecamp.${e.target.checked ? 'on' : 'off'}`, { name }), { antiFacecampPermitted: e.target.checked || null })}
          />
          {t('studio.edit.antiFacecamp')}
        </label>
        <Unsaved match={mine('antiFacecamp')} />
      </RuleCard>
      <RuleCard title={t('studio.edit.notes')} summary={t('studio.edit.notesNote')}>
        <NotesForm key={`${slug}-${JSON.stringify(notes)}`} name={name} current={notes} onApply={(next) => set(t('studio.edit.did.notes', { name }), { notes: next })} />
        <Unsaved match={mine('notes')} />
      </RuleCard>
    </>
  );
}

/** The maps a killer's own file allows or bans. Without editing, only what it says. */
export function KillerMaps({ killer }: { killer: CompiledKiller }): React.JSX.Element {
  const { t } = useI18n();
  const { editing, killerName, nameOf } = usePreview();
  const edits = useConfirmedEdits();
  const slug = killer.killerSlug;
  const name = killerName(slug);
  const { list, slugs: maps } = mapListState(killer.mapList);
  const blacklist = list === 'blacklist';
  const change = (what: 'allow' | 'ban', map: string) =>
    editing?.apply(t(`studio.edit.did.map.${what}`, { name, map: nameOf('maps', map) }), (files) =>
      mutateKillerSettings(files, slug, what === 'allow' ? { addMaps: [map] } : { removeMaps: [map] }, editing.catalog),
    );
  return (
    <>
      <Unsaved
        match={({ scope, subject }) =>
          scope.kind === 'killer' && scope.killerSlug === slug && (subject.kind === 'entry' || subject.kind === 'list') && subject.category === 'maps'
        }
      />
      {list === null || (blacklist && maps.length === 0) ? (
        <p className="text-slate-400">{t(blacklist ? 'studio.edit.mapsAnyBlacklist' : 'studio.edit.mapsAny')}</p>
      ) : (
        <>
          <p className="text-slate-400">{t(`studio.edit.mapList.killer.${list}`)}</p>
          {maps.length === 0 && <Notice tone="warning">{t('studio.edit.mapList.killer.empty')}</Notice>}
          {maps.length > 0 && killer.maps.allowed.length === 0 && <Notice tone="warning">{t('studio.edit.mapsNone')}</Notice>}
          <ul className="flex flex-wrap gap-1.5">
            {maps.map((map) => (
              <li key={map} className="inline-flex items-center">
                <EntityChip category="maps" slug={map} tone={blacklist ? 'banned' : 'allowed'} onClick={editing ? null : undefined} />
                {editing && (blacklist || maps.length > 1) && (
                  <RemoveButton
                    label={t(blacklist ? 'studio.edit.list.removeEntry' : 'studio.edit.unlist', { name: nameOf('maps', map) })}
                    onClick={() => change(blacklist ? 'allow' : 'ban', map)}
                  />
                )}
              </li>
            ))}
          </ul>
          {editing && !blacklist && maps.length === 1 && <p className="text-slate-400">{t('studio.edit.mapsLast')}</p>}
          {editing && (
            <Button
              onClick={() =>
                void edits.killerMaps(
                  t('studio.edit.did.mapsAll', { name }),
                  (files) => mutateKillerSettings(files, slug, { maps: null }, editing.catalog),
                  killer,
                  { body: t('studio.edit.confirm.maps.allNote', { count: maps.length }), confirm: t('studio.edit.mapsAll') },
                )
              }
            >
              {t('studio.edit.mapsAll')}…
            </Button>
          )}
        </>
      )}
      <MapListEditor key={slug} killer={killer} />
    </>
  );
}

/** The buttons that add maps: before there is a list, either kind can be started. */
export function KillerMapActions({ killer }: { killer: CompiledKiller }): React.JSX.Element {
  const { list, slugs } = mapListState(killer.mapList);
  return (
    <>
      {(list === 'whitelist' || slugs.length === 0) && <AddMaps killer={killer} kind="whitelist" />}
      {list !== 'whitelist' && <AddMaps killer={killer} kind="blacklist" />}
    </>
  );
}

/** Adds maps to the killer's list. The first ones decide which kind of list it is. */
function AddMaps({ killer, kind }: { killer: CompiledKiller; kind: RuleListKind }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, killerName, nameOf } = usePreview();
  const listed = useNameList();
  if (!editing) return null;
  const name = killerName(killer.killerSlug);
  const current = mapListState(killer.mapList);
  const starts = kind === 'whitelist' && current.list !== 'whitelist';
  const names = (slugs: readonly string[]) => listed(slugs.map((slug) => nameOf('maps', slug)));
  return (
    <AddPicker
      label={t(starts ? 'studio.edit.add.onlyMaps' : kind === 'whitelist' ? 'studio.edit.add.allowMaps' : 'studio.edit.add.banMaps')}
      category="maps"
      slugs={listableMaps(ruleset, editing.catalog, 'killer').filter((slug) => !current.slugs.includes(slug))}
      tone={kind === 'blacklist' ? 'danger' : undefined}
      icon={kind === 'blacklist' ? Ban : undefined}
      note={t(`studio.edit.mapList.killer.${kind}`)}
      confirm={(count) => t(starts ? 'studio.edit.add.only' : kind === 'whitelist' ? 'studio.edit.add.allow' : 'studio.edit.add.ban', { count })}
      effects={
        starts
          ? (slugs) => {
              const banned = killer.maps.allowed.filter((slug) => !slugs.includes(slug));
              return banned.length > 0 ? [{ tone: 'bad', text: t('studio.edit.confirm.maps.banned', { count: banned.length, names: names(banned) }) }] : [];
            }
          : undefined
      }
      onAdd={(slugs) =>
        editing.apply(
          t(starts ? 'studio.edit.did.map.only' : kind === 'whitelist' ? 'studio.edit.did.map.allow' : 'studio.edit.did.map.ban', { name, map: names(slugs) }),
          killerMapListEdit(killer.killerSlug, current, { list: kind, slugs: current.list === kind ? [...current.slugs, ...slugs] : slugs }, editing.catalog),
        )
      }
    />
  );
}

function NotesForm({
  name,
  current,
  onApply,
}: {
  name: string;
  current: LocalizedText | undefined;
  onApply: (notes: LocalizedText | null) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { editing } = usePreview();
  const [notes, setNotes] = useState<LocalizedText>(current ?? '');
  usePendingInput(editing?.pending, sameText(notes, current) ? null : t('studio.edit.pending.notes', { name }));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onApply(cleanText(notes));
      }}
      className="space-y-2"
    >
      <LocalizedTextField label={t('studio.edit.notes')} value={notes} onChange={setNotes} maxLength={TEXT_LIMITS.notes} multiline />
      <Button type="submit" tone="info" disabled={sameText(notes, current)}>
        {t('studio.edit.applyChanges')}
      </Button>
    </form>
  );
}
