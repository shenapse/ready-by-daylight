import React, { useState } from 'react';
import { type LocalizedText, RARITIES } from '@rbd/catalog';
import { type CompiledKiller, type KillerSettingsPatch, mutateKillerGroups, mutateKillerSettings, TEXT_LIMITS } from '@rbd/core';
import { useI18n } from '../../../i18n';
import type { FileMutation } from '../../../lib/projectDraft';
import { cleanText, mapListState, sameText } from '../../../lib/ruleEditing';
import { useConfirm } from '../../ConfirmDialog';
import { Button, Notice, Panel } from '../../ui';
import { usePreview } from '../context';
import { EntityChip } from '../parts';
import { useConfirmedEdits } from './confirmed';
import { chipToggleClass, EntityPicker, LocalizedTextField, RemoveButton } from './fields';
import { usePendingInput } from './pending';
import { PoolRow, ScopeRulesEditor } from './RuleEditor';
import { MapListEditor } from './RuleListEditor';

/** Everything a killer's own file, its groups and the pool say about the killer. */
export function KillerEditor({ killer }: { killer: CompiledKiller }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, killerName, groupName, nameOf } = usePreview();
  const confirm = useConfirm();
  const edits = useConfirmedEdits();
  if (!editing) return null;
  const slug = killer.killerSlug;
  const name = killerName(slug);
  const settings =
    (patch: KillerSettingsPatch): FileMutation =>
    (files) =>
      mutateKillerSettings(files, slug, patch, editing.catalog);
  const set = (label: string, patch: KillerSettingsPatch) => editing.apply(label, settings(patch));
  /** `null` takes the setting out again, so that lifting a new ban leaves no trace in the file. */
  const setBanned = async (banned: boolean) => {
    if (!banned) return set(t('studio.edit.did.killerUnban', { name }), { disabled: null });
    const confirmed = await confirm({
      title: t('studio.edit.confirm.killer.title', { name }),
      body: t('studio.edit.confirm.killer.note'),
      confirm: t('studio.edit.ban'),
      danger: true,
    });
    return confirmed && set(t('studio.edit.did.killerBan', { name }), { disabled: true });
  };
  const groups = killer.groupSlugs ?? [];
  const rarities = (killer.overrides?.rules.killer_power_addons?.banRarities ?? []).map(({ rarity }) => rarity);
  const notes = killer.overrides?.notes;
  const { list, slugs: maps } = mapListState(killer.mapList);
  const blacklist = list === 'blacklist';
  const allowMap = (map: string) => {
    const label = t('studio.edit.did.map.allow', { name, map: nameOf('maps', map) });
    const patch: KillerSettingsPatch = { addMaps: [map] };
    if (list !== null) return void set(label, patch);
    // The first map starts a whitelist, which bans every other one.
    void edits.killerMaps(label, settings(patch), killer, {
      title: t('studio.edit.confirm.maps.only', { name, map: nameOf('maps', map) }),
      confirm: t('studio.edit.confirm.maps.onlyApply'),
    });
  };
  const banMap = (map: string) => void set(t('studio.edit.did.map.ban', { name, map: nameOf('maps', map) }), { removeMaps: [map] });
  return (
    <>
      <Panel title={t('studio.edit.killerHeading', { name })} description={t('studio.edit.killerNote', { file: `killers/${slug}.yaml` })}>
        <PoolRow category="killers" slug={slug} name={name} />
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-200">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={killer.status === 'banned'}
              disabled={killer.status === 'out_of_pool'}
              onChange={(e) => void setBanned(e.target.checked)}
            />
            {t('studio.edit.killerDisabled')}
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={killer.antiFacecampPermitted} onChange={(e) => set(t(`studio.edit.did.antiFacecamp.${e.target.checked ? 'on' : 'off'}`, { name }), { antiFacecampPermitted: e.target.checked || null })} />
            {t('studio.edit.antiFacecamp')}
          </label>
        </div>
        {ruleset.groups.length > 0 && (
          <Section title={t('explorer.tab.groups')}>
            <div className="flex flex-wrap gap-1.5">
              {ruleset.groups.map((group) => {
                const member = groups.includes(group.slug);
                return (
                  <button
                    key={group.slug}
                    type="button"
                    aria-pressed={member}
                    onClick={() =>
                      member
                        ? editing.apply(t('studio.edit.did.member.remove', { killer: name, group: groupName(group.slug) }), (files) =>
                            mutateKillerGroups(files, slug, { remove: [group.slug] }, editing.catalog),
                          )
                        : void edits.joinGroup(slug, group.slug)
                    }
                    className={chipToggleClass(member)}
                  >
                    {groupName(group.slug)}
                  </button>
                );
              })}
            </div>
            {ruleset.exclusiveGroups && ruleset.exclusiveGroups.length > 0 && <p className="text-xs text-slate-400">{t('studio.edit.exclusiveNote')}</p>}
          </Section>
        )}
        <Section title={t('studio.edit.rarities')}>
          <div className="flex flex-wrap gap-1.5">
            {RARITIES.map((rarity) => {
              const banned = rarities.includes(rarity);
              return (
                <button
                  key={rarity}
                  type="button"
                  aria-pressed={banned}
                  onClick={() =>
                    set(t(`studio.edit.did.rarity.${banned ? 'lift' : 'ban'}`, { name, rarity: t(`studio.rarity.${rarity}`) }), { [banned ? 'removePowerAddonBanRarities' : 'addPowerAddonBanRarities']: [rarity] })
                  }
                  className={chipToggleClass(banned)}
                >
                  {t(`studio.rarity.${rarity}`)}
                </button>
              );
            })}
          </div>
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
                    <EntityChip category="maps" slug={map} tone={blacklist ? 'banned' : 'allowed'} />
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
                {t('studio.edit.mapsAll')}
              </Button>
            </>
          )}
          <EntityPicker category="maps" exclude={maps} onPick={blacklist ? banMap : allowMap} />
          <MapListEditor key={slug} killer={killer} />
        </Section>
        <NotesForm key={`${slug}-${JSON.stringify(notes)}`} name={name} current={notes} onApply={(next) => set(t('studio.edit.did.notes', { name }), { notes: next })} />
      </Panel>
      <Panel title={t('studio.edit.killerRules', { name })} description={t('studio.edit.killerNote', { file: `killers/${slug}.yaml` })}>
        <ScopeRulesEditor key={slug} scope={{ kind: 'killer', killerSlug: slug }} />
      </Panel>
    </>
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
