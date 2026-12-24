import React, { useState } from 'react';
import { compareNames, getCatalog } from '@rbd/catalog';
import {
  type ExceptionTarget,
  type MutationScope,
  mutateEntityRule,
  mutatePoolEntries,
  mutateRuleException,
  type PoolCategory,
  type RarityBan,
  type RestrictionRef,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuledCategory,
  type RuleException,
} from '@rbd/core';
import { Ban, Check, CircleCheck, CircleMinus, ListChecks, Plus, SlidersHorizontal, UserPlus } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { DEFAULT_RULE_CATEGORY, GENERAL_RULE_CATEGORIES } from '../../../lib/ruleCategories';
import type { FileMutation } from '../../../lib/projectDraft';
import { type ChangeScope, type DraftChange, sameScope } from '../../../lib/draftChanges';
import { authoredVerdict, isInPool, listableSlugs, poolPatch, poolState, type PoolAction, rulesOfScope } from '../../../lib/ruleEditing';
import { Button, Panel, StateText } from '../../ui';
import { usePreview } from '../context';
import { categoryLabel, EntityChip, selectClass, useTargetLabel } from '../parts';
import { AddPicker } from './AddPicker';
import { ComboEditor } from './ComboEditor';
import { useConfirmedEdits, useNameList } from './confirmed';
import { Unsaved } from './DraftChanges';
import { ExceptionTag, ExemptSelect, RemoveButton, useScopeLabel } from './fields';
import { LimitsEditor } from './LimitsEditor';
import { listInputLabel, RuleListEditor } from './RuleListEditor';

export const POOL_CATEGORY_OF: Record<RuledCategory, PoolCategory> = {
  survivor_perks: 'perks',
  killer_perks: 'perks',
  survivor_items: 'items',
  survivor_item_addons: 'addons',
  killer_power_addons: 'addons',
  survivor_offerings: 'offerings',
  killer_offerings: 'offerings',
  maps: 'maps',
};

const GENERAL: MutationScope = { kind: 'general' };

/** The edits of rules, each named for the undo list. */
export function useRuleEdits() {
  const { t } = useI18n();
  const { editing, nameOf } = usePreview();
  const scopeLabel = useScopeLabel();
  const targetLabel = useTargetLabel();
  const listed = useNameList();
  const rules = (scope: MutationScope, category: RuleCategory, slugs: readonly string[], action: 'ban' | 'unban') =>
    editing?.apply(t(`studio.edit.did.${action}`, { name: listed(slugs.map((slug) => nameOf(category, slug))), scope: scopeLabel(scope) }), (files) =>
      mutateEntityRule(files, { scope, category, action, slugs: [...slugs] }, editing.catalog),
    );
  return {
    rules,
    rule: (scope: MutationScope, category: RuleCategory, slug: string, action: 'ban' | 'unban') => rules(scope, category, [slug], action),
    /** Bans one entity in the files of several killers. */
    forKillers: (killers: readonly string[], category: RuleCategory, slug: string) =>
      editing?.apply(t('studio.edit.did.ban', { name: nameOf(category, slug), scope: listed(killers.map((killerSlug) => scopeLabel({ kind: 'killer', killerSlug }))) }), (files) =>
        killers.reduce(
          (current, killerSlug) => mutateEntityRule(current, { scope: { kind: 'killer', killerSlug }, category, action: 'ban', slugs: [slug] }, editing.catalog),
          files,
        ),
      ),
    /** Exempts entities from the ban of their rarity, for everybody the file covers. */
    exempt: (scope: MutationScope, category: RuleCategory, rarity: RarityBan['rarity'], slugs: readonly string[]) =>
      editing?.apply(
        t('studio.edit.did.exception.add', {
          name: t('studio.rarityBanned', { rarity: t(`studio.rarity.${rarity}`) }),
          target: listed(slugs.map((slug) => nameOf(category, slug))),
          scope: scopeLabel(scope),
        }),
        (files) =>
          slugs.reduce(
            (current, slug) => mutateRuleException(current, { scope, category, restriction: { kind: 'rarity', rarity, slug }, action: 'add' }, editing.catalog),
            files,
          ),
      ),
    exception: (scope: MutationScope, category: RuleCategory, restriction: RestrictionRef, target: ExceptionTarget | undefined, action: 'add' | 'remove') => {
      const rule =
        restriction.kind === 'rarity' && restriction.slug === undefined
          ? t('studio.rarityBanned', { rarity: t(`studio.rarity.${restriction.rarity}`) })
          : nameOf(category, restriction.slug!);
      return editing?.apply(
        t(`studio.edit.did.exception.${action}`, { name: rule, target: targetLabel(target ?? {}), scope: scopeLabel(scope) }),
        (files) => mutateRuleException(files, { scope, category, restriction, target, action }, editing.catalog),
      );
    },
  };
}

/** The exceptions of one restriction, with a way to add and withdraw them. */
export function ExceptionEditor({
  scope,
  category,
  restriction,
  exceptions,
  compact = false,
}: {
  scope: MutationScope;
  category: RuleCategory;
  restriction: RestrictionRef;
  exceptions: readonly RuleException[];
  /** Offers the choice only once asked for, for long lists. */
  compact?: boolean;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const { nameOf } = usePreview();
  const targetLabel = useTargetLabel();
  const edits = useRuleEdits();
  const [open, setOpen] = useState(!compact);
  // A rarity ban may exempt one entity for everybody, also in a killer's file.
  const forEveryone = restriction.kind === 'rarity' && restriction.slug !== undefined;
  if (scope.kind === 'killer' && !forEveryone) return null;

  const covering = exceptions.filter(({ slug }) => slug === undefined || slug === restriction.slug);
  const forAll = covering.some(({ killer, group }) => !killer && !group);
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1.5">
      {exceptions.map((exception) => {
        const { slug, killer, group } = exception;
        const target = killer || group ? { killer, group } : undefined;
        const name = targetLabel(exception);
        const label = slug !== undefined && restriction.slug === undefined ? `${nameOf(category, slug)} (${name})` : name;
        // The entity stays as the exception records it: a rarity ban may exempt a killer from all of it.
        const recorded: RestrictionRef = restriction.kind === 'rarity' ? { ...restriction, slug } : restriction;
        return (
          <ExceptionTag key={`${slug}|${killer}|${group}`} target={label} onRemove={() => edits.exception(scope, category, recorded, target, 'remove')} />
        );
      })}
      {forEveryone && !forAll && (
        <Button icon={Check} onClick={() => edits.exception(scope, category, restriction, undefined, 'add')}>
          {t('studio.edit.exemptEntity')}
        </Button>
      )}
      {scope.kind !== 'killer' && !open && (
        <button
          type="button"
          aria-label={`${t('studio.edit.addException')} ${restriction.slug === undefined ? '' : nameOf(category, restriction.slug)}`}
          title={t('studio.edit.addException')}
          onClick={() => setOpen(true)}
          className="rounded-md p-1 text-slate-400 transition hover:bg-emerald-950/60 hover:text-emerald-200"
        >
          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
      {scope.kind !== 'killer' && open && (
        <ExemptSelect
          scope={scope}
          label={t('studio.edit.addException')}
          exceptions={covering}
          onPick={(target) => {
            edits.exception(scope, category, restriction, target, 'add');
            setOpen(!compact);
          }}
        />
      )}
    </span>
  );
}

/** What one file says about one entity, and the edits of that. */
export function EntityScopeRow({ scope, category, slug, showEntity = false }: { scope: MutationScope; category: RuleCategory; slug: string; showEntity?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset } = usePreview();
  const scopeLabel = useScopeLabel();
  const edits = useRuleEdits();
  const { list, banned, exceptions, rarity } = authoredVerdict(rulesOfScope(ruleset, scope), category, slug);
  const state = banned ? (list === 'whitelist' ? 'unlisted' : 'banned') : list === 'whitelist' ? 'listed' : 'none';
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2 text-xs">
      {showEntity ? <EntityChip category={category} slug={slug} onClick={null} /> : <span className="min-w-28 font-semibold text-slate-200">{scopeLabel(scope)}</span>}
      <StateText tone={banned ? 'bad' : list === 'whitelist' ? 'good' : 'neutral'} icon={banned ? Ban : list === 'whitelist' ? CircleCheck : CircleMinus}>
        {t(`studio.edit.state.${state}`)}
      </StateText>
      <Button tone={banned ? 'plain' : 'danger'} icon={banned ? Check : Ban} onClick={() => edits.rule(scope, category, slug, banned ? 'unban' : 'ban')}>
        {t(banned ? 'studio.edit.unban' : 'studio.edit.ban')}
      </Button>
      {banned && <ExceptionEditor scope={scope} category={category} restriction={{ kind: list === 'whitelist' ? 'whitelist' : 'blacklist', slug }} exceptions={exceptions} />}
      {rarity && (
        <span className="flex w-full flex-wrap items-center gap-1.5 pl-2">
          <StateText tone="bad" icon={Ban}>
            {t('studio.rarityBanned', { rarity: t(`studio.rarity.${rarity.rarity}`) })}
          </StateText>
          <ExceptionEditor scope={scope} category={category} restriction={{ kind: 'rarity', rarity: rarity.rarity, slug }} exceptions={rarity.except} />
        </span>
      )}
      {!showEntity && (
        <div className="w-full empty:hidden">
          <Unsaved match={(change) => aboutEntity(change, scope, category, slug)} />
        </div>
      )}
    </div>
  );
}

const aboutEntity = ({ scope, subject }: DraftChange, wanted: ChangeScope, category: RuledCategory, slug: string): boolean =>
  sameScope(scope, wanted) && subject.kind === 'entry' && subject.category === category && subject.slug === slug;

const POOL_ACTIONS: Record<ReturnType<typeof poolState>, PoolAction[]> = {
  in: ['disable'],
  disabled: ['enable'],
  unlisted: ['enable'],
  included: ['withdraw', 'disable'],
  cutoff: ['adopt'],
};

/** Whether the pool has the entity, and the edits of `pool.yaml` for it alone. */
export function PoolRow({ category, slug, name }: { category: PoolCategory; slug: string; name: string }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const edits = useConfirmedEdits();
  if (!editing) return null;
  const state = poolState(ruleset, category, slug);
  const inPool = isInPool(state);
  // Whatever leaves the pool is out of reach for every other rule.
  const run = (action: PoolAction) => {
    const label = t(`studio.edit.did.pool.${action}`, { name });
    const mutate: FileMutation = (files) => mutatePoolEntries(files, poolPatch(category, slug, action), editing.catalog);
    if (action === 'enable' || action === 'adopt') editing.apply(label, mutate);
    else void edits.pool(label, mutate, { confirm: t(`studio.edit.poolAction.${action}`), danger: true });
  };
  const asks = (action: PoolAction) => action === 'disable' || action === 'withdraw';
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2 text-xs">
      <span className="min-w-28 font-semibold text-slate-200">{t('studio.edit.pool')}</span>
      <StateText tone={inPool ? 'good' : 'bad'} icon={inPool ? CircleCheck : CircleMinus}>
        {t(`studio.edit.poolState.${state}`)}
      </StateText>
      {POOL_ACTIONS[state].map((action) => (
        <Button key={action} tone={action === 'disable' ? 'danger' : 'plain'} onClick={() => run(action)}>
          {t(`studio.edit.poolAction.${action}`)}
          {asks(action) && '…'}
        </Button>
      ))}
      <div className="w-full empty:hidden">
        <Unsaved
          match={({ scope, subject }) =>
            scope.kind === 'pool' &&
            ((subject.kind === 'poolEntry' && subject.category === category) || (subject.kind === 'entry' && category === 'maps')) &&
            subject.slug === slug
          }
        />
      </div>
    </div>
  );
}

/** Every file's rule on one entity, for the Equipment tab. */
export function EntityRulesEditor({ category, slug }: { category: RuledCategory; slug: string }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, nameOf, killerName, gameLocale } = usePreview();
  if (!editing) return null;
  const name = nameOf(category, slug);
  const owner = category === 'killer_power_addons' ? getCatalog().powerAddons[slug]?.killerSlug : undefined;
  const playable = Object.values(ruleset.killers).filter(({ status, killerSlug }) => status !== 'out_of_pool' && (!owner || killerSlug === owner));
  const listed =
    category === 'maps'
      ? []
      : playable.filter(({ killerSlug, overrides }) => {
          const { banned, list, rarity } = authoredVerdict(overrides, category, slug);
          return killerSlug === owner || banned || list === 'whitelist' || rarity !== undefined;
        });
  const others = playable.filter((killer) => !listed.includes(killer)).map(({ killerSlug }) => killerSlug);
  return (
    <Panel title={t('studio.edit.entityHeading', { name })} description={t('studio.edit.entityNote')}>
      <div className="divide-y divide-slate-800/70">
        <PoolRow category={POOL_CATEGORY_OF[category]} slug={slug} name={name} />
        {category === 'maps' ? (
          <p className="py-2 text-xs text-slate-400">{t('studio.edit.mapsNote')}</p>
        ) : (
          <>
            {category !== 'killer_power_addons' && <EntityScopeRow scope={GENERAL} category={category} slug={slug} />}
            {ruleset.groups.map((group) => (
              <EntityScopeRow key={group.slug} scope={{ kind: 'group', groupSlug: group.slug }} category={category} slug={slug} />
            ))}
            {listed
              .map(({ killerSlug }) => killerSlug)
              .sort((a, b) => compareNames(killerName(a), killerName(b), gameLocale))
              .map((killerSlug) => (
                <EntityScopeRow key={killerSlug} scope={{ kind: 'killer', killerSlug }} category={category} slug={slug} />
              ))}
            {others.length > 0 && <BanForKiller category={category} slug={slug} killers={others} />}
          </>
        )}
      </div>
    </Panel>
  );
}

function BanForKiller({ category, slug, killers }: { category: RuleCategory; slug: string; killers: string[] }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, nameOf } = usePreview();
  const edits = useRuleEdits();
  return (
    <div className="space-y-2 py-2">
      <AddPicker
        label={t('studio.edit.banForKiller', { name: nameOf(category, slug) })}
        category="killers"
        slugs={killers}
        icon={Ban}
        tone="danger"
        confirm={(count) => t('studio.edit.add.ban', { count })}
        hint={(killer) => (ruleset.killers[killer]?.rules[category].banned.includes(slug) ? t('studio.edit.add.bannedElsewhere') : undefined)}
        onAdd={(chosen) => edits.forKillers(chosen, category, slug)}
      />
      {/* A ban that was lifted has no row of its own any more. */}
      <Unsaved
        showScope
        match={(change) => change.scope.kind === 'killer' && killers.includes(change.scope.killerSlug) && aboutEntity(change, change.scope, category, slug)}
      />
    </div>
  );
}

/** The rules one file sets, with an edit beside each and a way to add more. */
export function ScopeRulesEditor({ scope }: { scope: MutationScope }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, nameOf } = usePreview();
  const scopeLabel = useScopeLabel();
  const edits = useRuleEdits();
  const categories = scope.kind === 'general' ? GENERAL_RULE_CATEGORIES : RULE_CATEGORIES;
  const [category, setCategory] = useState<RuleCategory>(DEFAULT_RULE_CATEGORY);
  const [picked, setPicked] = useState<string | null>(null);
  if (!editing) return null;
  const rules = rulesOfScope(ruleset, scope);
  const blocks = categories.flatMap((id) => {
    const block = rules?.rules[id];
    return block && (block.list || block.banRarities.length > 0) ? [{ id, block }] : [];
  });
  const shown = new Set<RuledCategory>(blocks.map(({ id }) => id));
  const unsaved = ({ scope: changed, subject }: DraftChange, wanted: (category: RuledCategory) => boolean) =>
    sameScope(changed, scope) &&
    ((subject.kind === 'entry' && subject.category !== 'maps') || (subject.kind === 'list' && subject.category !== 'maps') || (subject.kind === 'rarity' && !(scope.kind === 'killer' && subject.category === 'killer_power_addons'))) &&
    wanted(subject.category);
  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <p className="text-xs font-semibold text-slate-300">{t('studio.edit.addRule', { scope: scopeLabel(scope) })}</p>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t('manage.category')}
            value={category}
            onChange={async (e) => {
              const next = e.target.value as RuleCategory;
              // The form for the whole list belongs to the category.
              if (!(await editing.pending.confirmLoss(listInputLabel(t, category, scopeLabel(scope))))) return;
              setCategory(next);
              setPicked(null);
            }}
            className={selectClass}
          >
            {categories.map((option) => (
              <option key={option} value={option}>
                {categoryLabel(t, option)}
              </option>
            ))}
          </select>
          <AddRules key={category} scope={scope} category={category} />
          <AddPicker
            label={t('studio.edit.pickOne')}
            category={category}
            icon={SlidersHorizontal}
            tone="plain"
            slugs={listableSlugs(ruleset, editing.catalog, scope, category)}
            max={1}
            note={t('studio.edit.pickOneNote')}
            onAdd={([slug]) => setPicked(slug!)}
          />
        </div>
        {picked && (
          <div className="flex items-start justify-between gap-2 rounded-lg border border-sky-500/30 px-3">
            <EntityScopeRow scope={scope} category={category} slug={picked} showEntity />
            <span className="pt-2">
              <RemoveButton label={t('common.close')} onClick={() => setPicked(null)} />
            </span>
          </div>
        )}
        <RuleListEditor key={category} scope={scope} category={category} />
      </div>
      {/* Where the last ban of a category was lifted, no list is left to say so. */}
      <Unsaved match={(change) => unsaved(change, (changed) => !shown.has(changed))} />
      {blocks.length === 0 && <p className="text-xs text-slate-400">{t('studio.noOwnRules')}</p>}
      {blocks.length > 0 && (
        <dl className="space-y-3 text-xs">
          {blocks.map(({ id, block }) => (
            <div key={id} className="space-y-1.5">
              <dt className="font-semibold text-slate-300">{categoryLabel(t, id)}</dt>
              <dd className="empty:hidden">
                <Unsaved match={(change) => unsaved(change, (changed) => changed === id)} />
              </dd>
              {block.list === 'whitelist' && (
                <dd className="space-y-1.5">
                  <p className="text-xs text-slate-400">{t('studio.onlyThese', { count: block.whitelist.length })}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {block.whitelist.map((slug) => (
                      <span key={slug} className="inline-flex items-center">
                        <EntityChip category={id} slug={slug} tone="allowed" onClick={null} />
                        <RemoveButton label={t('studio.edit.unlist', { name: nameOf(id, slug) })} onClick={() => edits.rule(scope, id, slug, 'ban')} />
                      </span>
                    ))}
                  </div>
                  {[...new Set(block.whitelistExceptions.map(({ slug }) => slug!))].map((slug) => (
                    <div key={slug} className="flex flex-wrap items-center gap-1.5">
                      <EntityChip category={id} slug={slug} tone="banned" onClick={null} />
                      <ExceptionEditor
                        scope={scope}
                        category={id}
                        restriction={{ kind: 'whitelist', slug }}
                        exceptions={block.whitelistExceptions.filter((exception) => exception.slug === slug)}
                      />
                    </div>
                  ))}
                </dd>
              )}
              {block.blacklist.length > 0 && (
                <dd>
                  <ul className="flex flex-wrap gap-x-3 gap-y-1">
                    {block.blacklist.map(({ slug, except }) => (
                      <li key={slug} className="inline-flex max-w-full flex-wrap items-center">
                        <span className="inline-flex items-center">
                          <EntityChip category={id} slug={slug} tone="banned" onClick={null} />
                          <RemoveButton label={t('studio.edit.liftBan', { name: nameOf(id, slug) })} onClick={() => edits.rule(scope, id, slug, 'unban')} />
                        </span>
                        <ExceptionEditor scope={scope} category={id} restriction={{ kind: 'blacklist', slug }} exceptions={except} compact />
                      </li>
                    ))}
                  </ul>
                </dd>
              )}
              {block.banRarities.map((ban) => (
                <dd key={ban.rarity} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <StateText tone="bad" icon={Ban}>
                    {t('studio.rarityBanned', { rarity: t(`studio.rarity.${ban.rarity}`) })}
                  </StateText>
                  <RarityExceptions scope={scope} category={id} ban={ban} />
                </dd>
              ))}
              <dd>
                <RuleListEditor scope={scope} category={id} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      <ComboEditor scope={scope} />
      <LimitsEditor scope={scope} />
    </div>
  );
}

/** Adds entries to the list one file uses for a category: bans, or what a whitelist allows. */
function AddRules({ scope, category }: { scope: MutationScope; category: RuleCategory }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const edits = useRuleEdits();
  if (!editing) return null;
  const rules = rulesOfScope(ruleset, scope);
  const whitelist = rules?.rules[category]?.list === 'whitelist';
  const slugs = listableSlugs(ruleset, editing.catalog, scope, category).filter((slug) => authoredVerdict(rules, category, slug).banned === whitelist);
  // One more ban changes nothing for what another file bans already.
  const broader = scope.kind === 'killer' ? ruleset.killers[scope.killerSlug]?.rules[category] : scope.kind === 'group' && category !== 'killer_power_addons' ? ruleset.baseline.rules[category] : undefined;
  const banned = new Set(broader?.banned);
  const params = { category: categoryLabel(t, category) };
  return whitelist ? (
    <AddPicker label={t('studio.edit.add.toWhitelist', params)} category={category} slugs={slugs} icon={ListChecks} onAdd={(chosen) => edits.rules(scope, category, chosen, 'unban')} />
  ) : (
    <AddPicker
      label={t('studio.edit.add.bans', params)}
      category={category}
      slugs={slugs}
      icon={Ban}
      tone="danger"
      confirm={(count) => t('studio.edit.add.ban', { count })}
      hint={(slug) => (banned.has(slug) ? t('studio.edit.add.bannedElsewhere') : undefined)}
      onAdd={(chosen) => edits.rules(scope, category, chosen, 'ban')}
    />
  );
}

/** Who and what the ban of a rarity leaves out. */
function RarityExceptions({ scope, category, ban: { rarity, except } }: { scope: MutationScope; category: RuleCategory; ban: RarityBan }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, nameOf } = usePreview();
  const edits = useRuleEdits();
  if (!editing) return null;
  const exempt = new Set(except.filter(({ killer, group }) => !killer && !group).map(({ slug }) => slug));
  const slugs = listableSlugs(ruleset, editing.catalog, scope, category).filter(
    (slug) => !exempt.has(slug) && authoredVerdict(rulesOfScope(ruleset, scope), category, slug).rarity?.rarity === rarity,
  );
  return (
    <>
      {scope.kind === 'killer' ? (
        except.map(
          ({ slug }) =>
            slug && (
              <ExceptionTag
                key={slug}
                target={nameOf(category, slug)}
                onRemove={() => edits.exception(scope, category, { kind: 'rarity', rarity, slug }, undefined, 'remove')}
              />
            ),
        )
      ) : (
        <ExceptionEditor scope={scope} category={category} restriction={{ kind: 'rarity', rarity }} exceptions={except} />
      )}
      <AddPicker
        label={t('studio.edit.add.exempt', { rarity: t(`studio.rarity.${rarity}`) })}
        category={category}
        slugs={slugs}
        icon={Plus}
        tone="plain"
        onAdd={(chosen) => edits.exempt(scope, category, rarity, chosen)}
      />
    </>
  );
}
