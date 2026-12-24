import React, { useState } from 'react';
import type { LocalizedText } from '@rbd/catalog';
import { COMBO_KINDS, type CompiledGroup, deleteGroup, groupDetail, mutateGroup, mutateKillerGroups, RULE_CATEGORIES, SAFE_SLUG, TEXT_LIMITS } from '@rbd/core';
import { Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { sortKillerSlugs } from '../../../lib/entityOrder';
import { slugFromName } from '../../../lib/projects';
import { cleanText, exclusiveWithOf, sameText } from '../../../lib/ruleEditing';
import { type ConfirmEffect, useConfirm } from '../../ConfirmDialog';
import { Button, inputClass, Panel } from '../../ui';
import { usePreview } from '../context';
import { KillerChip } from '../parts';
import { useConfirmedEdits, useNameList } from './confirmed';
import { AddPicker } from './AddPicker';
import { Unsaved } from './DraftChanges';
import { LocalizedTextField, RemoveButton, ToggleChip } from './fields';
import { usePendingInput } from './pending';

const toggled = (list: readonly string[], value: string): string[] => (list.includes(value) ? list.filter((other) => other !== value) : [...list, value]);
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value));
/** The color field knows only the long form. */
const longHex = (color: string): string => (/^#[0-9a-f]{3}$/i.test(color) ? `#${[...color.slice(1)].map((digit) => digit + digit).join('')}` : color);

/** Creates a group, or changes how an existing one is described. */
export function GroupForm({ group, onDone }: { group?: CompiledGroup; onDone?: (slug: string) => void }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, groupName, killerName, gameLocale } = usePreview();
  const exclusive = group ? exclusiveWithOf(ruleset, group.slug) : [];
  const [name, setName] = useState<LocalizedText>(group?.name ?? '');
  const [slugInput, setSlug] = useState<string | null>(null);
  const [color, setColor] = useState(group?.color ?? null);
  const [notes, setNotes] = useState<LocalizedText>('');
  const [exclusiveWith, setExclusiveWith] = useState(exclusive);
  const [killers, setKillers] = useState<string[]>([]);

  const suggested = slugFromName(typeof name === 'string' ? name : (name.en ?? Object.values(name)[0] ?? ''));
  const slug = group?.slug ?? slugInput ?? suggested;
  // Only what the person changed is written, so that other edits of the group survive.
  const changes = {
    ...(!sameText(name, group?.name) && { name: cleanText(name) }),
    ...(color !== (group?.color ?? null) && { color }),
    ...(!group && !sameText(notes, undefined) && { notes: cleanText(notes) }),
    ...(!sameSet(exclusiveWith, exclusive) && {
      exclusiveWith: {
        add: exclusiveWith.filter((slug) => !exclusive.includes(slug)),
        remove: exclusive.filter((slug) => !exclusiveWith.includes(slug)),
      },
    }),
  };
  const taken = !group && ruleset.groups.some((other) => other.slug === slug);
  const ready = group ? Object.keys(changes).length > 0 : SAFE_SLUG.test(slug) && slug !== 'assignment' && !taken;
  const started = Object.keys(changes).length > 0 || slugInput !== null || killers.length > 0;
  usePendingInput(editing?.pending, !started ? null : group ? t('studio.edit.pending.group', { name: groupName(group.slug) }) : t('studio.edit.newGroup'));
  if (!editing) return null;
  const submit = () => {
    const label = t(group ? 'studio.edit.did.groupUpdate' : 'studio.edit.did.groupCreate', { name: group ? groupName(slug) : slug });
    const done = editing.apply(label, (files) =>
      mutateGroup(files, { groupSlug: slug, action: group ? 'update' : 'create', ...changes, ...(killers.length > 0 && { addKillers: killers }) }, editing.catalog),
    );
    if (done) onDone?.(slug);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) submit();
      }}
      className="space-y-4"
    >
      {group && (
        <Unsaved
          match={({ scope, subject }) =>
            scope.kind === 'group' && scope.groupSlug === group.slug && ['group', 'name', 'color', 'exclusive'].includes(subject.kind)
          }
        />
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <LocalizedTextField label={t('studio.edit.groupName')} value={name} onChange={setName} maxLength={TEXT_LIMITS.name} />
        <div className="space-y-4">
          {!group && (
            <label className="block space-y-1 text-xs font-semibold text-slate-400">
              <span>{t('studio.edit.groupSlug')}</span>
              <input
                required
                value={slug}
                maxLength={64}
                placeholder="tier-1"
                aria-invalid={taken}
                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                className={`${inputClass} font-mono`}
              />
              {taken && <span className="block text-rose-300">{t('studio.edit.groupTaken')}</span>}
            </label>
          )}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-2 font-semibold text-slate-400">
              {t('studio.edit.groupColor')}
              <input
                type="color"
                value={longHex(color ?? '#94a3b8')}
                onChange={(e) => setColor(e.target.value)}
                className="h-8 w-12 cursor-pointer rounded border border-slate-700 bg-transparent"
              />
            </label>
            {color ? <Button onClick={() => setColor(null)}>{t('studio.edit.noColor')}</Button> : <span className="text-slate-400">{t('common.none')}</span>}
          </div>
        </div>
      </div>
      {/* An existing group has its notes at the top of its page. */}
      {!group && <LocalizedTextField label={t('studio.edit.notes')} value={notes} onChange={setNotes} maxLength={TEXT_LIMITS.notes} multiline />}
      {ruleset.groups.some((other) => other.slug !== group?.slug) && (
        <fieldset className="space-y-1.5">
          <legend className="text-xs font-semibold text-slate-400">{t('studio.edit.exclusiveWith')}</legend>
          <div className="flex flex-wrap gap-1.5">
            {ruleset.groups
              .filter((other) => other.slug !== group?.slug)
              .map((other) => (
                <ToggleChip key={other.slug} pressed={exclusiveWith.includes(other.slug)} onClick={() => setExclusiveWith(toggled(exclusiveWith, other.slug))}>
                  {groupName(other.slug)}
                </ToggleChip>
              ))}
          </div>
        </fieldset>
      )}
      {!group && (
        <fieldset className="space-y-1.5">
          <legend className="text-xs font-semibold text-slate-400">{t('studio.edit.initialKillers')}</legend>
          {killers.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {sortKillerSlugs(killers, gameLocale).map((killer) => (
                <li key={killer} className="inline-flex items-center rounded-lg border border-slate-700 pl-2 text-xs text-slate-200">
                  {killerName(killer)}
                  <RemoveButton label={t('studio.edit.removeMember', { name: killerName(killer) })} onClick={() => setKillers(toggled(killers, killer))} />
                </li>
              ))}
            </ul>
          )}
          <AddPicker
            label={t('studio.edit.addMember')}
            category="killers"
            slugs={Object.keys(ruleset.killers).filter((killer) => !killers.includes(killer))}
            onAdd={(chosen) => setKillers([...killers, ...chosen])}
          />
        </fieldset>
      )}
      <Button type="submit" tone="info" icon={group ? undefined : Plus} disabled={!ready}>
        {t(group ? 'studio.edit.applyChanges' : 'studio.edit.createGroup')}
      </Button>
    </form>
  );
}

/** Puts killers in a group and takes them out. Joining one leaves the groups that exclude it. */
export function GroupMembers({ group }: { group: CompiledGroup }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, groupName, killerName, gameLocale } = usePreview();
  const edits = useConfirmedEdits();
  if (!editing) return null;
  const remove = (killer: string) =>
    editing.apply(t('studio.edit.did.member.remove', { killer: killerName(killer), group: groupName(group.slug) }), (files) =>
      mutateKillerGroups(files, killer, { remove: [group.slug] }, editing.catalog),
    );
  const others = Object.keys(ruleset.killers).filter((slug) => !group.killerSlugs.includes(slug));
  return (
    <div className="space-y-2">
      <ul className="flex flex-wrap gap-1.5">
        {sortKillerSlugs(group.killerSlugs, gameLocale).map((slug) => (
          <li key={slug} className="inline-flex items-center">
            <KillerChip slug={slug} fixed />
            <RemoveButton label={t('studio.edit.removeMember', { name: killerName(slug) })} onClick={() => remove(slug)} />
          </li>
        ))}
      </ul>
      <AddPicker
        label={t('studio.edit.addMember')}
        category="killers"
        slugs={others}
        note={exclusiveWithOf(ruleset, group.slug).length > 0 ? t('studio.edit.exclusiveNote') : undefined}
        hint={(slug) => ruleset.killers[slug]?.groupSlugs?.map(groupName).join(t('common.listSeparator')) || undefined}
        effects={(slugs) => edits.leaving(slugs, group.slug)}
        onAdd={(slugs) => edits.joinGroups(slugs, group.slug)}
      />
      <Unsaved
        showScope
        match={({ subject, before, after }) =>
          subject.kind === 'groups' && before.is === 'groups' && after.is === 'groups' && before.slugs.includes(group.slug) !== after.slugs.includes(group.slug)
        }
      />
    </div>
  );
}

/** Deletes a group once it was shown what goes with it. */
export function DeleteGroup({ group, onDone }: { group: CompiledGroup; onDone: () => void }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, groupName, killerName } = usePreview();
  const confirm = useConfirm();
  const listed = useNameList();
  if (!editing) return null;
  const { slug, killerSlugs, rules, teamConstraints: limits } = group;
  const name = groupName(slug);
  const remove = async () => {
    const own =
      RULE_CATEGORIES.reduce((sum, category) => {
        const block = rules[category];
        return sum + (block ? Number(block.list === 'whitelist') + block.blacklist.length + block.banRarities.length : 0);
      }, 0) +
      COMBO_KINDS.reduce((sum, kind) => sum + group[kind].length, 0) +
      (limits ? Number(limits.maxPerkRepetition !== undefined) + Object.keys(limits.perkRepetitionOverrides).length + Object.keys(limits.itemTypeCaps).length : 0);
    const { exceptions } = groupDetail(ruleset, slug);
    const effects: ConfirmEffect[] = [
      ...(killerSlugs.length > 0 ? [{ text: t('studio.edit.deleteGroup.members', { count: killerSlugs.length, names: listed(killerSlugs.map(killerName)) }) }] : []),
      ...(own > 0 ? [{ text: t('studio.edit.deleteGroup.rules', { count: own }) }] : []),
      ...(group.notes ? [{ text: t('studio.edit.deleteGroup.notes') }] : []),
      ...(exceptions.length > 0 ? [{ tone: 'bad' as const, text: t('studio.edit.deleteGroup.exceptions', { count: exceptions.length }) }] : []),
    ];
    const confirmed = await confirm({
      title: t('studio.edit.deleteGroup.title', { name }),
      body: t('studio.edit.deleteGroup.note'),
      effects,
      confirm: t('studio.edit.deleteGroup'),
      danger: true,
    });
    if (confirmed && editing.apply(t('studio.edit.did.groupDelete', { name }), (files) => deleteGroup(files, slug))) onDone();
  };
  return (
    <Button tone="danger" icon={Trash2} aria-haspopup="dialog" onClick={() => void remove()}>
      {t('studio.edit.deleteGroup')}…
    </Button>
  );
}

export function NewGroupPanel({ onDone }: { onDone: (slug: string) => void }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Panel title={t('studio.edit.newGroup')} description={t('studio.edit.newGroupNote')}>
      <GroupForm onDone={onDone} />
    </Panel>
  );
}
