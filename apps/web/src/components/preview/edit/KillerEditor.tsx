import React, { useState } from 'react';
import { type LocalizedText, RARITIES } from '@rbd/catalog';
import { type CompiledKiller, type KillerSettingsPatch, mutateKillerGroups, mutateKillerSettings, type RuleListKind, TEXT_LIMITS } from '@rbd/core';
import { Ban } from 'lucide-react';
import { useI18n } from '../../../i18n';
import type { FileMutation } from '../../../lib/projectDraft';
import type { DraftChange } from '../../../lib/draftChanges';
import { cleanText, killerMapListEdit, listableMaps, mapListState, sameText } from '../../../lib/ruleEditing';
import { Button, Notice, Panel } from '../../ui';
import { usePreview } from '../context';
import { EntityChip } from '../parts';
import { AddPicker } from './AddPicker';
import { KillerAvailability } from './Availability';
import { useConfirmedEdits, useNameList } from './confirmed';
import { Unsaved } from './DraftChanges';
import { LocalizedTextField, RemoveButton, ToggleChip } from './fields';
import { usePendingInput } from './pending';
import { ScopeRulesEditor } from './RuleEditor';
import { MapListEditor } from './RuleListEditor';

/** Everything a killer's own file, its groups and the pool say about the killer. */
export function KillerEditor({ killer }: { killer: CompiledKiller }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, killerName, groupName, nameOf } = usePreview();
  const edits = useConfirmedEdits();
  if (!editing) return null;
  const slug = killer.killerSlug;
  const name = killerName(slug);
  const settings =
    (patch: KillerSettingsPatch): FileMutation =>
    (files) =>
      mutateKillerSettings(files, slug, patch, editing.catalog);
  const set = (label: string, patch: KillerSettingsPatch) => editing.apply(label, settings(patch));
  const groups = killer.groupSlugs ?? [];
  const rarities = (killer.overrides?.rules.killer_power_addons?.banRarities ?? []).map(({ rarity }) => rarity);
  const notes = killer.overrides?.notes;
  const { list, slugs: maps } = mapListState(killer.mapList);
  const blacklist = list === 'blacklist';
  const allowMap = (map: string) => void set(t('studio.edit.did.map.allow', { name, map: nameOf('maps', map) }), { addMaps: [map] });
  const banMap = (map: string) => void set(t('studio.edit.did.map.ban', { name, map: nameOf('maps', map) }), { removeMaps: [map] });
  const mine = (...kinds: DraftChange['subject']['kind'][]) => ({ scope, subject }: DraftChange) =>
    scope.kind === 'killer' && scope.killerSlug === slug && kinds.includes(subject.kind);
  return (
    <>
      <Panel title={t('studio.edit.killerHeading', { name })} description={t('studio.edit.killerNote', { file: `killers/${slug}.yaml` })}>
        <KillerAvailability killer={killer} />
        <div className="space-y-2 text-xs text-slate-200">
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={killer.antiFacecampPermitted} onChange={(e) => set(t(`studio.edit.did.antiFacecamp.${e.target.checked ? 'on' : 'off'}`, { name }), { antiFacecampPermitted: e.target.checked || null })} />
            {t('studio.edit.antiFacecamp')}
          </label>
          <Unsaved match={mine('antiFacecamp')} />
        </div>
        {ruleset.groups.length > 0 && (
          <Section title={t('explorer.tab.groups')}>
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
            {ruleset.exclusiveGroups && ruleset.exclusiveGroups.length > 0 && <p className="text-xs text-slate-400">{t('studio.edit.exclusiveNote')}</p>}
            <Unsaved match={mine('groups')} />
          </Section>
        )}
        <Section title={t('studio.edit.rarities')}>
          <div className="flex flex-wrap gap-1.5">
            {RARITIES.map((rarity) => {
              const banned = rarities.includes(rarity);
              return (
                <ToggleChip
                  key={rarity}
                  pressed={banned}
                  onClick={() =>
                    set(t(`studio.edit.did.rarity.${banned ? 'lift' : 'ban'}`, { name, rarity: t(`studio.rarity.${rarity}`) }), { [banned ? 'removePowerAddonBanRarities' : 'addPowerAddonBanRarities']: [rarity] })
                  }
                >
                  {t(`studio.rarity.${rarity}`)}
                </ToggleChip>
              );
            })}
          </div>
          <Unsaved match={(change) => mine('rarity')(change) && 'category' in change.subject && change.subject.category === 'killer_power_addons'} />
        </Section>
        <Section title={t('studio.edit.maps')}>
          {list === null || (blacklist && maps.length === 0) ? (
            <p className="text-xs text-slate-400">{t(blacklist ? 'studio.edit.mapsAnyBlacklist' : 'studio.edit.mapsAny')}</p>
          ) : (
            <>
              <p className="text-xs text-slate-400">{t(`studio.edit.mapList.killer.${list}`)}</p>
              {maps.length === 0 && <Notice tone="warning">{t('studio.edit.mapList.killer.empty')}</Notice>}
              {maps.length > 0 && killer.maps.allowed.length === 0 && <Notice tone="warning">{t('studio.edit.mapsNone')}</Notice>}
              <ul className="flex flex-wrap gap-1.5">
                {maps.map((map) => (
                  <li key={map} className="inline-flex items-center">
                    <EntityChip category="maps" slug={map} tone={blacklist ? 'banned' : 'allowed'} onClick={null} />
                    {(blacklist || maps.length > 1) && (
                      <RemoveButton
                        label={t(blacklist ? 'studio.edit.list.removeEntry' : 'studio.edit.unlist', { name: nameOf('maps', map) })}
                        onClick={() => (blacklist ? allowMap(map) : banMap(map))}
                      />
                    )}
                  </li>
                ))}
              </ul>
              {!blacklist && maps.length === 1 && <p className="text-xs text-slate-400">{t('studio.edit.mapsLast')}</p>}
              <Button
                onClick={() =>
                  void edits.killerMaps(t('studio.edit.did.mapsAll', { name }), settings({ maps: null }), killer, {
                    body: t('studio.edit.confirm.maps.allNote', { count: maps.length }),
                    confirm: t('studio.edit.mapsAll'),
                  })
                }
              >
                {t('studio.edit.mapsAll')}…
              </Button>
            </>
          )}
          <Unsaved match={(change) => mine('entry', 'list')(change) && 'category' in change.subject && change.subject.category === 'maps'} />
          <div className="flex flex-wrap gap-2">
            {(list === 'whitelist' || maps.length === 0) && <AddMaps killer={killer} kind="whitelist" />}
            {list !== 'whitelist' && <AddMaps killer={killer} kind="blacklist" />}
          </div>
          <MapListEditor key={slug} killer={killer} />
        </Section>
        <NotesForm key={`${slug}-${JSON.stringify(notes)}`} name={name} current={notes} onApply={(next) => set(t('studio.edit.did.notes', { name }), { notes: next })} />
        <Unsaved match={mine('notes')} />
      </Panel>
      <Panel title={t('studio.edit.killerRules', { name })} description={t('studio.edit.killerNote', { file: `killers/${slug}.yaml` })}>
        <ScopeRulesEditor key={slug} scope={{ kind: 'killer', killerSlug: slug }} />
      </Panel>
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

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="space-y-2 border-t border-slate-800/70 pt-3">
      <h3 className="text-xs font-semibold text-slate-300">{title}</h3>
      {children}
    </div>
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
      className="space-y-2 border-t border-slate-800/70 pt-3"
    >
      <LocalizedTextField label={t('studio.edit.notes')} value={notes} onChange={setNotes} maxLength={TEXT_LIMITS.notes} multiline />
      <Button type="submit" tone="info" disabled={sameText(notes, current)}>
        {t('studio.edit.applyChanges')}
      </Button>
    </form>
  );
}
