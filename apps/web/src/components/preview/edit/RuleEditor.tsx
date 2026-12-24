import React, { useState } from 'react';
import { compareNames, RARITIES, type Rarity } from '@rbd/catalog';
import {
  type ComboKind,
  type ExceptionTarget,
  type MutationScope,
  mutateEntityRule,
  mutatePoolEntries,
  mutateRarityBan,
  mutateRuleException,
  type PoolCategory,
  RARITY_CATEGORIES,
  type RarityBan,
  type RarityCategory,
  type RestrictionRef,
  type RuleCategory,
  type RuledCategory,
  type RuleException,
} from '@rbd/core';
import { Ban, Check, CircleCheck, CircleMinus, ListChecks, Plus, SlidersHorizontal, UserPlus } from 'lucide-react';
import { useI18n } from '../../../i18n';
import { RULE_SIDES, type RuleSide, SIDE_CATEGORIES } from '../../../lib/projectPreview';
import type { FileMutation } from '../../../lib/projectDraft';
import { type ChangeScope, type DraftChange, sameScope } from '../../../lib/draftChanges';
import { authoredVerdict, isInPool, listableSlugs, poolPatch, poolReasoned, poolState, type PoolAction, rulesOfScope } from '../../../lib/ruleEditing';
import { type ConfirmEffect, useConfirm } from '../../ConfirmDialog';
import { Button, Panel, StateText } from '../../ui';
import { usePreview } from '../context';
import { categoryLabel, EntityChip, useTargetLabel } from '../parts';
import { CategoryCard, RuleCard, SideSection, useBlockSummary } from '../RuleCard';
import { AddPicker } from './AddPicker';
import { ComboEditor } from './ComboEditor';
import { useConfirmedEdits, useNameList } from './confirmed';
import { Unsaved } from './DraftChanges';
import { ExceptionTag, ExemptSelect, RemoveButton, ToggleChip, useScopeLabel } from './fields';
import { LimitsEditor } from './LimitsEditor';
import { ReasonEditor } from './ReasonEditor';
import { RuleListEditor } from './RuleListEditor';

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

const hasRarities = (category: RuleCategory): category is RarityCategory => (RARITY_CATEGORIES as readonly RuleCategory[]).includes(category);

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
  const { ruleset, nameOf } = usePreview();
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
      {(state === 'banned' || state === 'listed') && <ReasonEditor scope={scope} entry={{ kind: 'entry', category, slug }} name={nameOf(category, slug)} />}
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
  const reasoned = poolReasoned(ruleset, category, slug);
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
      {reasoned && <ReasonEditor scope={{ kind: 'pool' }} entry={reasoned} name={name} />}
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
  const playable = Object.values(ruleset.killers).filter(({ status }) => status !== 'out_of_pool');
  const listed =
    category === 'maps'
      ? []
      : playable.filter(({ overrides }) => {
          const { banned, list, rarity } = authoredVerdict(overrides, category, slug);
          return banned || list === 'whitelist' || rarity !== undefined;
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
            <EntityScopeRow scope={GENERAL} category={category} slug={slug} />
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

const COMBOS_OF: Record<RuleSide, readonly ComboKind[]> = { killer: ['killerCombos'], survivor: ['survivorCombos', 'survivorTeamCombos'] };

/** Whether a change concerns what one file sets for a category. */
const inCategory = ({ scope, subject }: DraftChange, wanted: ChangeScope, category: RuledCategory): boolean =>
  sameScope(scope, wanted) && (subject.kind === 'entry' || subject.kind === 'list' || subject.kind === 'rarity') && subject.category === category;

/** The rules one file sets, one card for each category, with the edits of each. */
export function ScopeRulesEditor({ scope }: { scope: Exclude<MutationScope, { kind: 'killer' }> }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const constraints = rulesOfScope(ruleset, scope)?.teamConstraints;
  // Chosen once: the section stays as the person left it while the limits change.
  const [open] = useState(constraints !== undefined || !!editing?.changes.some((change) => sameScope(change.scope, scope) && change.subject.kind === 'limit'));
  if (!editing) return null;
  // Single power add-ons are banned for their killer. What a group's file has on them can still be seen and lifted.
  const shown = (category: RuleCategory) =>
    category !== 'killer_power_addons' ||
    (scope.kind === 'group' && (rulesOfScope(ruleset, scope)?.rules[category] !== undefined || editing.changes.some((change) => inCategory(change, scope, category))));
  return (
    <div className="space-y-6">
      {RULE_SIDES.map((side) => (
        <SideRulesEditor key={side} side={side} scope={scope} categories={SIDE_CATEGORIES[side].filter(shown)} />
      ))}
      <RuleCard title={t('studio.teamLimits')}>
        <details open={open}>
          <summary className="cursor-pointer font-semibold text-slate-300">{t('studio.edit.limit.open')}</summary>
          <div className="pt-2">
            <LimitsEditor scope={scope} />
          </div>
        </details>
      </RuleCard>
    </div>
  );
}

/** The rules of one file for one side of the match. */
export function SideRulesEditor({
  side,
  scope,
  categories = SIDE_CATEGORIES[side],
  after,
  afterCombos,
}: {
  side: RuleSide;
  scope: MutationScope;
  categories?: readonly RuleCategory[];
  /** What follows the file's own rules in the card of a category. */
  after?: (category: RuleCategory) => React.ReactNode;
  afterCombos?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <SideSection quiet={scope.kind === 'killer'} title={t(`studio.side.${side}`)}>
      {categories.map((category) => (
        <CategoryRulesEditor key={category} scope={scope} category={category}>
          {after?.(category)}
        </CategoryRulesEditor>
      ))}
      <ComboEditor scope={scope} kinds={COMBOS_OF[side]}>
        {afterCombos}
      </ComboEditor>
    </SideSection>
  );
}

/** What one file sets for one category, with an edit beside each entry and a way to add more. */
function CategoryRulesEditor({ scope, category, children }: { scope: MutationScope; category: RuleCategory; children?: React.ReactNode }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing, nameOf } = usePreview();
  const edits = useRuleEdits();
  const summary = useBlockSummary();
  const [picked, setPicked] = useState<string | null>(null);
  const block = rulesOfScope(ruleset, scope)?.rules[category];
  const whitelist = block?.list === 'whitelist' ? block.whitelist : null;
  // A group's file is no place to start such rules.
  const adds = category !== 'killer_power_addons' || scope.kind === 'killer';
  return (
    <CategoryCard category={category} summary={scope.kind === 'killer' ? `${t('studio.killers.ownFile')}: ${summary(block)}` : summary(block)} actions={adds && <AddRules scope={scope} category={category} />}>
      <Unsaved match={(change) => inCategory(change, scope, category)} />
      {adds && hasRarities(category) && <RarityToggles scope={scope} category={category} />}
      {whitelist && (
        <div className="space-y-1.5">
          <p className="text-slate-400">{t('studio.onlyThese', { count: whitelist.length })}</p>
          <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
            {whitelist.map((slug) => (
              <li key={slug} className="inline-flex max-w-full flex-wrap items-center">
                <EntityChip category={category} slug={slug} tone="allowed" onClick={null} />
                <RemoveButton label={t('studio.edit.unlist', { name: nameOf(category, slug) })} onClick={() => edits.rule(scope, category, slug, 'ban')} />
                <ReasonEditor scope={scope} entry={{ kind: 'entry', category, slug }} name={nameOf(category, slug)} compact />
              </li>
            ))}
          </ul>
          {[...new Set(block!.whitelistExceptions.map(({ slug }) => slug!))].map((slug) => (
            <div key={slug} className="flex flex-wrap items-center gap-1.5">
              <EntityChip category={category} slug={slug} tone="banned" onClick={null} />
              <ExceptionEditor
                scope={scope}
                category={category}
                restriction={{ kind: 'whitelist', slug }}
                exceptions={block!.whitelistExceptions.filter((exception) => exception.slug === slug)}
              />
            </div>
          ))}
          {scope.kind !== 'killer' && editing && (
            <AddPicker
              label={t('studio.edit.pickOne')}
              category={category}
              icon={SlidersHorizontal}
              tone="plain"
              slugs={listableSlugs(ruleset, editing.catalog, scope, category).filter((slug) => !whitelist.includes(slug))}
              max={1}
              note={t('studio.edit.pickOneNote')}
              onAdd={([slug]) => setPicked(slug!)}
            />
          )}
          {picked && (
            <div className="flex items-start justify-between gap-2 rounded-lg border border-sky-500/30 px-3">
              <EntityScopeRow scope={scope} category={category} slug={picked} showEntity />
              <span className="pt-2">
                <RemoveButton label={t('common.close')} onClick={() => setPicked(null)} />
              </span>
            </div>
          )}
        </div>
      )}
      {block && block.blacklist.length > 0 && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
          {block.blacklist.map(({ slug, except }) => (
            <li key={slug} className="inline-flex max-w-full flex-wrap items-center">
              <span className="inline-flex items-center">
                <EntityChip category={category} slug={slug} tone="banned" onClick={null} />
                <RemoveButton label={t('studio.edit.liftBan', { name: nameOf(category, slug) })} onClick={() => edits.rule(scope, category, slug, 'unban')} />
              </span>
              <ExceptionEditor scope={scope} category={category} restriction={{ kind: 'blacklist', slug }} exceptions={except} compact />
              <ReasonEditor scope={scope} entry={{ kind: 'entry', category, slug }} name={nameOf(category, slug)} compact />
            </li>
          ))}
        </ul>
      )}
      {block?.banRarities.map((ban) => (
        <div key={ban.rarity} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="inline-flex items-center gap-1">
            <StateText tone="bad" icon={Ban}>
              {t('studio.rarityBanned', { rarity: t(`studio.rarity.${ban.rarity}`) })}
            </StateText>
            {hasRarities(category) && <LiftRarity scope={scope} category={category} rarity={ban.rarity} />}
          </span>
          <ReasonEditor
            scope={scope}
            entry={{ kind: 'rarity', category, rarity: ban.rarity }}
            name={t('studio.rarityBanned', { rarity: t(`studio.rarity.${ban.rarity}`) })}
          />
          <RarityExceptions scope={scope} category={category} ban={ban} />
        </div>
      ))}
      {(adds || block?.list) && <RuleListEditor scope={scope} category={category} />}
      {children}
    </CategoryCard>
  );
}

/** Bans the add-ons of whole rarities, or lifts such a ban. */
function useRarityToggle(scope: MutationScope, category: RarityCategory): (rarity: Rarity) => Promise<void> {
  const { t } = useI18n();
  const { ruleset, editing, nameOf } = usePreview();
  const scopeLabel = useScopeLabel();
  const listed = useNameList();
  const confirm = useConfirm();
  return async (rarity) => {
    if (!editing) return;
    const rules = rulesOfScope(ruleset, scope);
    const ban = rules?.rules[category]?.banRarities.find((candidate) => candidate.rarity === rarity);
    const action = ban ? 'unban' : 'ban';
    const names = { scope: scopeLabel(scope), rarity: t(`studio.rarity.${rarity}`), category: categoryLabel(t, category) };
    // Item add-ons of a rarity are many, and each is for every match of the file. A killer has only a few.
    const slugs =
      category === 'survivor_item_addons'
        ? listableSlugs(ruleset, editing.catalog, scope, category).filter((slug) => {
            const verdict = authoredVerdict(rules, category, slug);
            return editing.catalog.itemAddons[slug]?.rarity === rarity && !verdict.banned && !ban?.except.some((exception) => exception.slug === slug && !exception.killer && !exception.group);
          })
        : [];
    const effects: ConfirmEffect[] = [
      ...(slugs.length > 0 ? [{ tone: ban ? ('good' as const) : ('bad' as const), text: t(`studio.edit.confirm.rarity.${action}`, { count: slugs.length, names: listed(slugs.map((slug) => nameOf(category, slug))) }) }] : []),
      ...(ban && ban.except.length > 0 ? [{ text: t('studio.edit.confirm.rarity.exceptions', { count: ban.except.length }) }] : []),
    ];
    if (
      effects.length > 0 &&
      !(await confirm({
        title: t(`studio.edit.confirm.rarity.${action}.title`, names),
        body: ban ? t('studio.edit.confirm.rarity.note') : undefined,
        effects,
        confirm: t(ban ? 'studio.edit.unban' : 'studio.edit.ban'),
        danger: !ban,
      }))
    )
      return;
    editing.apply(t(`studio.edit.did.rarity.${ban ? 'lift' : 'ban'}`, names), (files) => mutateRarityBan(files, { scope, category, action, rarities: [rarity] }, editing.catalog));
  };
}

function RarityToggles({ scope, category }: { scope: MutationScope; category: RarityCategory }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const toggle = useRarityToggle(scope, category);
  if (!editing) return null;
  const banned = new Set((rulesOfScope(ruleset, scope)?.rules[category]?.banRarities ?? []).map(({ rarity }) => rarity));
  const label = t('studio.edit.rarities', { category: categoryLabel(t, category) });
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 font-semibold text-slate-300">{label}</span>
      {RARITIES.map((rarity) => (
        <ToggleChip key={rarity} pressed={banned.has(rarity)} onClick={() => void toggle(rarity)}>
          {t(`studio.rarity.${rarity}`)}
        </ToggleChip>
      ))}
    </div>
  );
}

/** Lifts the ban of a rarity where it is listed. */
function LiftRarity({ scope, category, rarity }: { scope: MutationScope; category: RarityCategory; rarity: Rarity }): React.JSX.Element {
  const { t } = useI18n();
  const toggle = useRarityToggle(scope, category);
  return <RemoveButton label={t('studio.edit.liftBan', { name: t(`studio.rarity.${rarity}`) })} onClick={() => void toggle(rarity)} />;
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
