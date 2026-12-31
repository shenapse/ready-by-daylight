import React, { useMemo, useState } from 'react';
import { compareNames, RARITIES, type Rarity } from '@rbd/catalog';
import {
  type ComboKind,
  type ExceptionTarget,
  type MutationScope,
  type PoolCategory,
  RARITY_CATEGORIES,
  type RarityBan,
  reasonKey,
  type RarityCategory,
  type RestrictionRef,
  type RuleCategory,
  type RuledCategory,
  type RuleException,
} from '@rbd/core';
import { Ban, Check, CircleCheck, CircleMinus, ListChecks, Plus, SlidersHorizontal, UserPlus } from 'lucide-react';
import { useI18n } from '../../../i18n';
import type { DraftOperation } from '../../../lib/draftOperations';
import { type ChangeScope, type DraftChange, sameScope } from '../../../lib/draftChanges';
import { matchupImpact } from '../../../lib/entityImpact';
import { authoredVerdict, isInPool, listableSlugs, poolPatch, poolReasoned, poolState, type PoolAction, rulesOfScope } from '../../../lib/ruleEditing';
import { RULE_VIEWS, type RuleView, VIEW_CATEGORIES } from '../../../lib/ruleViews';
import { AllowedRarities, useAllowanceLabel } from '../../allowances';
import { type ConfirmEffect, useConfirm } from '../../ConfirmDialog';
import { Rich } from '../../Rich';
import { Button, Panel, StateText } from '../../ui';
import { usePreview } from '../context';
import { useKept } from '../memory';
import { categoryLabel, EntityChip, entityCategoryOf, HeadingEntity, selectClass, useOfferingUser, useTargetLabel } from '../parts';
import { CategoryCard, RuleCard, SideSection, useBlockSummary } from '../RuleCard';
import { AddPicker } from './AddPicker';
import { ComboEditor } from './ComboEditor';
import { useConfirmedEdits, useNameList } from './confirmed';
import { Unsaved } from './DraftChanges';
import { ExceptionTag, ExemptSelect, iconButtonClass, RemoveButton, ruleCardId, scopeId, ToggleChip, useReach, useScopeLabel } from './fields';
import { FilteredEntries } from './FilteredEntries';
import { FinalVerdict } from './FinalVerdict';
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
    editing?.apply(t(`studio.edit.did.${action}`, { name: listed(slugs.map((slug) => nameOf(category, slug))), scope: scopeLabel(scope) }), [
      { op: 'entityRule', args: { scope, category, action, slugs: [...slugs] } },
    ]);
  return {
    rules,
    rule: (scope: MutationScope, category: RuleCategory, slug: string, action: 'ban' | 'unban') => rules(scope, category, [slug], action),
    /** Bans one entity in the files of several killers. */
    forKillers: (killers: readonly string[], category: RuleCategory, slug: string) =>
      editing?.apply(
        t('studio.edit.did.ban', { name: nameOf(category, slug), scope: listed(killers.map((killerSlug) => scopeLabel({ kind: 'killer', killerSlug }))) }),
        killers.map((killerSlug) => ({ op: 'entityRule', args: { scope: { kind: 'killer', killerSlug }, category, action: 'ban', slugs: [slug] } })),
      ),
    /** Exempts entities from the ban of their rarity, for everybody the file covers. */
    exempt: (scope: MutationScope, category: RuleCategory, rarity: RarityBan['rarity'], slugs: readonly string[]) =>
      editing?.apply(
        t('studio.edit.did.exception.add', {
          name: t('studio.rarityBanned', { rarity: t(`studio.rarity.${rarity}`) }),
          target: listed(slugs.map((slug) => nameOf(category, slug))),
          scope: scopeLabel(scope),
        }),
        slugs.map((slug) => ({ op: 'ruleException', args: { scope, category, restriction: { kind: 'rarity', rarity, slug }, action: 'add' } })),
      ),
    exception: (scope: MutationScope, category: RuleCategory, restriction: RestrictionRef, target: ExceptionTarget | undefined, action: 'add' | 'remove') => {
      const rule =
        restriction.kind === 'rarity' && restriction.slug === undefined
          ? t('studio.rarityBanned', { rarity: t(`studio.rarity.${restriction.rarity}`) })
          : nameOf(category, restriction.slug!);
      return editing?.apply(t(`studio.edit.did.exception.${action}`, { name: rule, target: targetLabel(target ?? {}), scope: scopeLabel(scope) }), [
        { op: 'ruleException', args: { scope, category, restriction, target, action } },
      ]);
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
          className={`${iconButtonClass} text-slate-400 hover:bg-emerald-950/60 hover:text-emerald-200`}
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
  const reach = useReach()(scope);
  const allowanceLabel = useAllowanceLabel();
  const { list, banned, exceptions, allowedBy, rarity } = authoredVerdict(rulesOfScope(ruleset, scope), category, slug);
  const state = banned ? (list === 'whitelist' ? 'unlisted' : 'banned') : list === 'whitelist' ? 'listed' : 'none';
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2 text-xs">
      {showEntity ? <EntityChip category={category} slug={slug} onClick={null} /> : <span className="min-w-28 font-semibold text-slate-200">{scopeLabel(scope)}</span>}
      <StateText tone={banned ? 'bad' : list === 'whitelist' ? 'good' : 'neutral'} icon={banned ? Ban : list === 'whitelist' ? CircleCheck : CircleMinus}>
        {allowedBy ? allowanceLabel(allowedBy) : t(`studio.edit.state.${state}`)}
      </StateText>
      {allowedBy ? (
        <span className="text-slate-400">{t('studio.edit.allowedByRarity')}</span>
      ) : (
        <Button tone={banned ? 'plain' : 'danger'} icon={banned ? Check : Ban} onClick={() => edits.rule(scope, category, slug, banned ? 'unban' : 'ban')}>
          {t('studio.edit.withReach', { label: t(banned ? 'studio.edit.unban' : 'studio.edit.ban'), reach })}
        </Button>
      )}
      {banned && <ExceptionEditor scope={scope} category={category} restriction={{ kind: list === 'whitelist' ? 'whitelist' : 'blacklist', slug }} exceptions={exceptions} />}
      {(state === 'banned' || (state === 'listed' && !allowedBy)) && <ReasonEditor scope={scope} entry={{ kind: 'entry', category, slug }} name={nameOf(category, slug)} />}
      {rarity && (
        <span className="flex w-full flex-wrap items-center gap-1.5 pl-2">
          <StateText tone="bad" icon={Ban}>
            {t('studio.rarityBanned', { rarity: t(`studio.rarity.${rarity.rarity}`) })}
          </StateText>
          <ExceptionEditor scope={scope} category={category} restriction={{ kind: 'rarity', rarity: rarity.rarity, slug }} exceptions={rarity.except} />
        </span>
      )}
      {/* It foretells the button above. Once that does the opposite, the old answer must not turn into another one. */}
      {!allowedBy && <ImpactCheck key={`${category}|${slug}|${banned}`} scope={scope} category={category} slug={slug} action={banned ? 'unban' : 'ban'} />}
      {!showEntity && (
        <div className="w-full empty:hidden">
          <Unsaved match={(change) => aboutEntity(change, scope, category, slug)} />
        </div>
      )}
    </div>
  );
}

interface ImpactProps {
  scope: MutationScope;
  category: RuleCategory;
  slug: string;
  action: 'ban' | 'unban';
}

/** Tries the button of a row out, only once asked: every row compiling on its own would be too much. */
function ImpactCheck(props: ImpactProps): React.JSX.Element {
  const { t } = useI18n();
  const reach = useReach()(props.scope);
  const [open, setOpen] = useState(false);
  const label = t(`studio.edit.impact.check.${props.action}`);
  return (
    <div className="w-full">
      <button
        type="button"
        aria-expanded={open}
        aria-label={t('studio.edit.withReach', { label, reach })}
        onClick={() => setOpen(!open)}
        className="min-h-8 text-xs text-sky-300 underline underline-offset-2 hover:text-sky-200 pointer-coarse:min-h-11"
      >
        {label}
      </button>
      {open && <ImpactResult {...props} />}
    </div>
  );
}

function ImpactResult({ scope, category, slug, action }: ImpactProps): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const file = scope.kind === 'general' ? '' : scope.kind === 'group' ? scope.groupSlug : scope.killerSlug;
  const impact = useMemo(() => {
    try {
      const after = editing?.compile([{ op: 'entityRule', args: { scope, category, action, slugs: [slug] } }]);
      return after ? matchupImpact(ruleset, after, category, [slug], scope)[0]! : null;
    } catch {
      return null;
    }
    // `scope` and `editing` are new objects on every render; the draft they stand for is `ruleset`.
  }, [ruleset, scope.kind, file, category, slug, action]);
  const count = (key: string, killers: readonly string[]) => t(`studio.edit.impact.${key}`, { count: killers.length });
  return (
    <div role="status" className="space-y-1 text-slate-300">
      <p className="font-semibold text-slate-100">{t(`studio.edit.impact.if.${action}`)}</p>
      {!impact ? (
        <p>{t('studio.edit.impact.unknown')}</p>
      ) : action === 'ban' ? (
        <p>{count('row.lost', impact.lost)}</p>
      ) : (
        <>
          <p>{count('row.gained', impact.gained)}</p>
          {impact.blocked.length > 0 && <p className="text-amber-200">{count('row.blocked', impact.blocked)}</p>}
        </>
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
    const operations: DraftOperation[] = [{ op: 'poolEntries', args: poolPatch(category, slug, action) }];
    if (action === 'enable' || action === 'adopt') editing.apply(label, operations);
    else void edits.pool(label, operations, { confirm: t(`studio.edit.poolAction.${action}`), danger: true });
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

/**
 * Every file's rule on one entity, for the Equipment tab. An offering that both sides can use has rules
 * for each: they stay apart, and an edit concerns only the side it stands under.
 */
export function EntityRulesEditor({ categories, slug }: { categories: readonly RuledCategory[]; slug: string }): React.JSX.Element | null {
  const { t } = useI18n();
  const { editing, nameOf } = usePreview();
  const offeringUser = useOfferingUser();
  if (!editing) return null;
  const [first] = categories;
  const name = nameOf(first!, slug);
  const userOf = (category: RuledCategory) => offeringUser(GENERAL, category);
  return (
    <Panel title={<span><Rich message="studio.edit.entityHeading" values={{ name: <HeadingEntity category={first!} slug={slug} /> }} /></span>} description={t('studio.edit.entityNote')}>
      <div className={categories.length > 1 ? 'grid gap-3 xl:grid-cols-2' : undefined}>
        {categories.map((category) => (
          <FinalVerdict key={category} category={category} slug={slug} user={userOf(category)} />
        ))}
      </div>
      <p className="text-xs text-slate-400">{t('studio.edit.liftNote')}</p>
      {/* The pool knows no sides: what is out of it is out for both. */}
      <PoolRow category={POOL_CATEGORY_OF[first!]} slug={slug} name={name} />
      {categories.map((category) =>
        category === 'maps' ? (
          <p key={category} className="border-t border-slate-800/70 py-2 text-xs text-slate-400">
            {t('studio.edit.mapsNote')}
          </p>
        ) : (
          <section key={category} aria-label={userOf(category) ?? categoryLabel(t, category)} className={userOf(category) ? 'rounded-xl border border-slate-700/70 px-3 py-2' : 'border-t border-slate-800/70'}>
            {userOf(category) && <h3 className="text-sm font-bold text-sky-200">{userOf(category)}</h3>}
            <EntityScopeRows category={category} slug={slug} name={name} />
          </section>
        ),
      )}
    </Panel>
  );
}

/** The rules on one entity in one category: those of every file that can have one. */
function EntityScopeRows({ category, slug, name }: { category: RuleCategory; slug: string; name: string }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, killerName, gameLocale } = usePreview();
  const playable = Object.values(ruleset.killers).filter(({ status }) => status !== 'out_of_pool');
  const listed = playable.filter(({ overrides }) => {
    const { banned, list, rarity } = authoredVerdict(overrides, category, slug);
    return banned || list === 'whitelist' || rarity !== undefined;
  });
  const others = playable.filter((killer) => !listed.includes(killer)).map(({ killerSlug }) => killerSlug);
  return (
    <div className="divide-y divide-slate-800/70">
      <div>
        <p className="pt-2 text-xs font-bold text-slate-100">{t('studio.edit.ruleTarget', { name })}</p>
        <EntityScopeRow scope={GENERAL} category={category} slug={slug} />
      </div>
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
    </div>
  );
}

function BanForKiller({ category, slug, killers }: { category: RuleCategory; slug: string; killers: string[] }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, nameOf } = usePreview();
  const edits = useRuleEdits();
  const effects = useBanEffects(category);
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
        effects={(chosen) => effects.killers(chosen, slug)}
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

/** What bans would change, told before they are made. */
function useBanEffects(category: RuleCategory) {
  const { t } = useI18n();
  const { ruleset, editing, nameOf, killerName } = usePreview();
  const listed = useNameList();
  const effect = (key: string, names: string[], tone?: 'bad'): ConfirmEffect[] =>
    names.length > 0 ? [{ tone, text: t(`studio.edit.impact.${key}`, { count: names.length, names: listed(names) }) }] : [];
  /** Compiles the draft with the bans; says instead that the effect cannot be told when that fails. */
  const told = (scopes: readonly MutationScope[], slugs: readonly string[], tell: (impact: ReturnType<typeof matchupImpact>) => ConfirmEffect[]) => {
    let after = null;
    try {
      after = editing?.compile(scopes.map((scope) => ({ op: 'entityRule', args: { scope, category, action: 'ban', slugs: [...slugs] } }))) ?? null;
    } catch {
      // Applying says why.
    }
    return after ? tell(matchupImpact(ruleset, after, category, slugs)) : [{ text: t('studio.edit.impact.unknown') }];
  };
  return {
    /** Several entries banned in one file. */
    entries: (scope: MutationScope, slugs: readonly string[]) =>
      told([scope], slugs, (impact) => [
        ...effect(
          'banned',
          impact.filter(({ lost }) => lost.length > 0).map(({ slug, lost }) => t('studio.edit.impact.entry', { name: nameOf(category, slug), count: lost.length })),
          'bad',
        ),
        ...effect('unchanged', impact.filter(({ lost }) => lost.length === 0).map(({ slug }) => nameOf(category, slug))),
      ]),
    /** One entry banned in the files of several killers. */
    killers: (killers: readonly string[], slug: string) =>
      told(
        killers.map((killerSlug) => ({ kind: 'killer', killerSlug })),
        [slug],
        ([impact]) => [
          ...effect('killersLose', impact!.lost.map(killerName), 'bad'),
          ...effect('killersKeep', killers.filter((killer) => !impact!.lost.includes(killer)).map(killerName)),
        ],
      ),
  };
}

/** Offerings are chosen one by one, so there are no combinations of them. */
const COMBOS_OF: Record<RuleView, readonly ComboKind[]> = { killer: ['killerCombos'], survivor: ['survivorCombos', 'survivorTeamCombos'], offerings: [] };

/** Whether a change concerns what one file sets for a category. */
const inCategory = ({ scope, subject }: DraftChange, wanted: ChangeScope, category: RuledCategory): boolean =>
  sameScope(scope, wanted) &&
  (subject.kind === 'entry' || subject.kind === 'list' || subject.kind === 'rarity' || subject.kind === 'require') &&
  subject.category === category;

/** One part of what one file sets: the rules of a side, those of all offerings, or the limits. */
export function ScopeRulesEditor({ scope, section }: { scope: Exclude<MutationScope, { kind: 'killer' }>; section: RuleView | 'limits' }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  if (!editing) return null;
  if (section === 'limits') {
    return (
      <RuleCard title={t('studio.teamLimits')}>
        <LimitsEditor scope={scope} />
      </RuleCard>
    );
  }
  // Single power add-ons are banned for their killer. What a group's file has on them can still be seen and lifted.
  const shown = (category: RuleCategory) =>
    category !== 'killer_power_addons' ||
    (scope.kind === 'group' && (rulesOfScope(ruleset, scope)?.rules[category] !== undefined || editing.changes.some((change) => inCategory(change, scope, category))));
  return <SideRulesEditor side={section} scope={scope} categories={VIEW_CATEGORIES[section].filter(shown)} />;
}

export const isRuleView = (section: string): section is RuleView => RULE_VIEWS.some((view) => view === section);

/** The rules of one file for one side of the match, or on the offerings of both. */
export function SideRulesEditor({
  side,
  scope,
  categories = VIEW_CATEGORIES[side],
  after,
  afterCombos,
}: {
  side: RuleView;
  scope: MutationScope;
  categories?: readonly RuleCategory[];
  /** What follows the file's own rules in the card of a category. */
  after?: (category: RuleCategory) => React.ReactNode;
  afterCombos?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <SideSection quiet title={t(`studio.section.${side}`)}>
      {side === 'offerings' && <p className="text-xs text-slate-400">{t('studio.offerings.note')}</p>}
      {categories.map((category) => (
        <CategoryRulesEditor key={category} scope={scope} category={category}>
          {after?.(category)}
        </CategoryRulesEditor>
      ))}
      {COMBOS_OF[side].length > 0 && (
        <ComboEditor scope={scope} kinds={COMBOS_OF[side]}>
          {afterCombos}
        </ComboEditor>
      )}
    </SideSection>
  );
}

/** What one file sets for one category, with an edit beside each entry and a way to add more. */
function CategoryRulesEditor({ scope, category, children }: { scope: MutationScope; category: RuleCategory; children?: React.ReactNode }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing, nameOf } = usePreview();
  const edits = useRuleEdits();
  const summary = useBlockSummary();
  const offeringUser = useOfferingUser();
  const reach = useReach()(scope);
  const reached = (label: string) => t('studio.edit.withReach', { label, reach });
  const [picked, setPicked] = useKept<string | null>(`picked:${scopeId(scope)}:${category}`, null);
  const block = rulesOfScope(ruleset, scope)?.rules[category];
  const whitelist = block?.list === 'whitelist' ? block.whitelist : null;
  const slugs = [...(whitelist ?? []), ...(block?.blacklist ?? []).map(({ slug }) => slug)];
  const changed = (change: DraftChange) => inCategory(change, scope, category);
  // A group's file is no place to start such rules.
  const adds = category !== 'killer_power_addons' || scope.kind === 'killer';
  return (
    <CategoryCard
      category={category}
      note={offeringUser(scope, category)}
      summary={scope.kind === 'killer' ? `${t('studio.killers.ownFile')}: ${summary(block)}` : summary(block)}
      actions={adds && <AddRules scope={scope} category={category} />}
      fold={{ id: ruleCardId(scope, category), count: slugs.length }}
      unsaved={editing?.changes.filter(changed).length}
    >
      <Unsaved match={changed} />
      {adds && hasRarities(category) && <RarityToggles scope={scope} category={category} />}
      <FilteredEntries
        id={ruleCardId(scope, category)}
        category={entityCategoryOf(category)}
        slugs={slugs}
        facets={[
          { label: t('studio.edit.filter.excepted'), has: (slug) => !!block?.blacklist.some((entry) => entry.slug === slug && entry.except.length > 0) },
          { label: t('studio.edit.filter.reasoned'), has: (slug) => editing?.reasons.get(reasonKey(scope, { kind: 'entry', category, slug })) !== undefined },
        ]}
      >
        {(shown) => (
          <>
            {whitelist && (
              <div className="space-y-1.5">
                <p className="text-slate-400">{block?.whitelistRarities ? t('studio.onlyListed') : t('studio.onlyThese', { count: whitelist.length })}</p>
                <AllowedRarities list={block?.whitelistRarities} />
                <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
                  {whitelist.filter(shown).map((slug) => (
                    <li key={slug} className="inline-flex max-w-full flex-wrap items-center gap-1">
                      <EntityChip category={category} slug={slug} tone="allowed" onClick={null} />
                      {/* Its rarity would still allow it. The form for the whole list takes it off all the same. */}
                      {!authoredVerdict(rulesOfScope(ruleset, scope), category, slug).allowedBy && (
                        <RemoveButton label={reached(t('studio.edit.unlist', { name: nameOf(category, slug) }))} onClick={() => edits.rule(scope, category, slug, 'ban')} />
                      )}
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
                    slugs={listableSlugs(ruleset, editing.catalog, scope, category).filter((slug) => authoredVerdict(rulesOfScope(ruleset, scope), category, slug).banned)}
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
              <>
                <p className="text-xs text-slate-400">{t('studio.edit.liftNote')}</p>
                <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
                  {block.blacklist
                    .filter(({ slug }) => shown(slug))
                    .map(({ slug, except }) => (
                      <li key={slug} className="inline-flex max-w-full flex-wrap items-center gap-1">
                        <span className="inline-flex items-center gap-1">
                          <EntityChip category={category} slug={slug} tone="banned" onClick={null} />
                          <RemoveButton label={reached(t('studio.edit.liftBan', { name: nameOf(category, slug) }))} onClick={() => edits.rule(scope, category, slug, 'unban')} />
                        </span>
                        <ExceptionEditor scope={scope} category={category} restriction={{ kind: 'blacklist', slug }} exceptions={except} compact />
                        <ReasonEditor scope={scope} entry={{ kind: 'entry', category, slug }} name={nameOf(category, slug)} compact />
                      </li>
                    ))}
                </ul>
              </>
            )}
          </>
        )}
      </FilteredEntries>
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
      {(adds || (block?.require?.length ?? 0) > 0) && <RequireEditor scope={scope} category={category} canAdd={adds} />}
      {children}
    </CategoryCard>
  );
}

function maxRequirementCount(category: RuleCategory, candidateCount: number): number {
  if (category.startsWith('survivor_')) return 4;
  if (category === 'killer_offerings') return 1;
  const maxSlots = category === 'killer_perks' ? 4 : 2;
  return candidateCount <= 1 ? 1 : Math.min(maxSlots, candidateCount);
}

function RequireEditor({
  scope,
  category,
  canAdd,
}: {
  scope: MutationScope;
  category: RuleCategory;
  canAdd: boolean;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing, nameOf } = usePreview();
  const scopeLabel = useScopeLabel();
  const targetLabel = useTargetLabel();
  const reach = useReach()(scope);
  // Kept across a fold of the card, so a half-built list of candidates is not lost when it collapses.
  const [buildingAnyOf, setBuildingAnyOf] = useKept<boolean>(`anyOf:${scopeId(scope)}:${category}`, false);
  const [candidates, setCandidates] = useKept<string[]>(`anyOfPicks:${scopeId(scope)}:${category}`, []);
  if (!editing) return null;

  const block = rulesOfScope(ruleset, scope)?.rules[category];
  const requirements = block?.require ?? [];
  const isSurvivor = category.startsWith('survivor_');
  const available = listableSlugs(ruleset, editing.catalog, scope, category);
  const singleTaken = new Set(requirements.filter((r) => r.slugs.length === 1).map((r) => r.slugs[0]!));

  const formatNames = (slugs: readonly string[]) => slugs.map((slug) => nameOf(category, slug)).join(' / ');

  /** Whether a requirement with exactly this set of candidates already exists, whatever the order. */
  const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && new Set([...a, ...b]).size === a.length;
  const candidateSetTaken = candidates.length >= 2 && requirements.some((req) => sameSet(req.slugs, candidates));

  /** Returns whether the edit was recorded, so the caller can keep its selection when it was not. */
  const setRequirement = (slugs: readonly string[], count = 1): boolean =>
    editing.apply(
      t('studio.edit.did.require.set', { name: formatNames(slugs), scope: scopeLabel(scope) }),
      [{ op: 'requirement', args: { scope, category, action: 'set', slugs: [...slugs], count } }],
    );

  const removeRequirement = (slugs: readonly string[]) => {
    editing.apply(
      t('studio.edit.did.require.remove', { name: formatNames(slugs), scope: scopeLabel(scope) }),
      [{ op: 'requirement', args: { scope, category, action: 'remove', slugs: [...slugs] } }],
    );
  };

  const updateException = (slugs: readonly string[], target: ExceptionTarget, action: 'add' | 'remove') => {
    editing.apply(
      t(`studio.edit.did.require.exception.${action}`, {
        name: formatNames(slugs),
        target: targetLabel(target),
        scope: scopeLabel(scope),
      }),
      [
        {
          op: 'requirement',
          args: {
            scope,
            category,
            action: action === 'add' ? 'add_exception' : 'remove_exception',
            slugs: [...slugs],
            target,
          },
        },
      ],
    );
  };

  return (
    <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
      <p className="text-xs font-semibold text-sky-300">{t('studio.edit.require.heading')}</p>
      {requirements.length > 0 && (
        <ul className="divide-y divide-slate-800/70">
          {requirements.map((req) => {
            const key = req.slugs.join('|');
            const names = formatNames(req.slugs);
            const maxCount = maxRequirementCount(category, req.slugs.length);
            return (
              <li key={key} className="flex flex-wrap items-center gap-2 py-2">
                <span className="inline-flex flex-wrap items-center gap-1">
                  {req.slugs.length > 1 && <span className="mr-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-xs font-semibold text-sky-200">{t('review.anyOf')}</span>}
                  {req.slugs.map((slug, idx) => (
                    <React.Fragment key={slug}>
                      {idx > 0 && <span className="font-bold text-slate-400">/</span>}
                      <EntityChip category={category} slug={slug} tone="allowed" onClick={null} />
                    </React.Fragment>
                  ))}
                </span>
                {maxCount > 1 && (
                  <label className="inline-flex items-center gap-1 text-slate-300">
                    <span>{t(isSurvivor ? 'studio.edit.require.countSurvivors' : 'studio.edit.require.countSlots')}:</span>
                    <select
                      aria-label={`${names} — ${t(isSurvivor ? 'studio.edit.require.countSurvivors' : 'studio.edit.require.countSlots')}`}
                      value={req.count}
                      onChange={(e) => setRequirement(req.slugs, Number(e.target.value))}
                      className={`${selectClass} py-0.5`}
                    >
                      {Array.from({ length: maxCount }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <RemoveButton
                  label={t('studio.edit.require.remove', { name: names })}
                  onClick={() => removeRequirement(req.slugs)}
                />
                {scope.kind !== 'killer' && (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    {req.except.map((ex) => {
                      const target: ExceptionTarget = ex.killer ? { killer: ex.killer } : { group: ex.group! };
                      return (
                        <ExceptionTag
                          key={`${ex.killer ?? ''}|${ex.group ?? ''}`}
                          target={targetLabel(ex)}
                          onRemove={() => updateException(req.slugs, target, 'remove')}
                        />
                      );
                    })}
                    <ExemptSelect
                      scope={scope}
                      label={t('studio.edit.addException')}
                      exceptions={req.except}
                      onPick={(target) => updateException(req.slugs, target, 'add')}
                    />
                  </span>
                )}
                <ReasonEditor scope={scope} entry={{ kind: 'require', category, slugs: req.slugs }} name={names} compact />
              </li>
            );
          })}
        </ul>
      )}
      {canAdd && (
        <div className="flex flex-wrap items-center gap-2">
          <AddPicker
            label={t('studio.edit.require.addSingle', { category: categoryLabel(t, category) })}
            reach={reach}
            category={category}
            slugs={available.filter((slug) => !singleTaken.has(slug))}
            max={1}
            icon={CircleCheck}
            onAdd={([slug]) => slug && setRequirement([slug], 1)}
          />
          <Button
            icon={Plus}
            aria-expanded={buildingAnyOf}
            // Only toggle visibility: a half-built list is kept, and cleared only once the requirement is saved.
            onClick={() => setBuildingAnyOf(!buildingAnyOf)}
          >
            {t('studio.edit.require.addAnyOf')}
          </Button>
        </div>
      )}
      {canAdd && buildingAnyOf && (
        <div className="space-y-2 rounded-lg border border-sky-500/30 bg-[#0d1322] p-2.5">
          <p className="text-xs font-semibold text-slate-300">{t('studio.edit.require.anyOfChosen')}</p>
          {candidates.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {candidates.map((slug, idx) => (
                <React.Fragment key={slug}>
                  {idx > 0 && <span className="font-bold text-slate-400">/</span>}
                  <span className="inline-flex items-center gap-0.5">
                    <EntityChip category={category} slug={slug} tone="allowed" onClick={null} />
                    <RemoveButton
                      label={t('common.removeNamed', { name: nameOf(category, slug) })}
                      onClick={() => setCandidates(candidates.filter((s) => s !== slug))}
                    />
                  </span>
                </React.Fragment>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <AddPicker
              label={t('studio.edit.list.add')}
              category={category}
              slugs={available.filter((slug) => !candidates.includes(slug))}
              onAdd={(chosen) => setCandidates([...candidates, ...chosen])}
            />
            <Button
              tone="info"
              icon={Check}
              disabled={candidates.length < 2 || candidateSetTaken}
              onClick={() => {
                if (setRequirement(candidates, 1)) {
                  setCandidates([]);
                  setBuildingAnyOf(false);
                }
              }}
            >
              {t('studio.edit.require.anyOfSave')}
            </Button>
          </div>
          {candidateSetTaken && <p className="text-xs text-amber-200">{t('studio.edit.require.anyOfDuplicate')}</p>}
        </div>
      )}
    </div>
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
    editing.apply(t(`studio.edit.did.rarity.${ban ? 'lift' : 'ban'}`, names), [{ op: 'rarityBan', args: { scope, category, action, rarities: [rarity] } }]);
  };
}

function RarityToggles({ scope, category }: { scope: MutationScope; category: RarityCategory }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const toggle = useRarityToggle(scope, category);
  const reach = useReach()(scope);
  if (!editing) return null;
  const banned = new Set((rulesOfScope(ruleset, scope)?.rules[category]?.banRarities ?? []).map(({ rarity }) => rarity));
  const label = t('studio.edit.withReach', { label: t('studio.edit.rarities', { category: categoryLabel(t, category) }), reach });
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
  const reach = useReach()(scope);
  return <RemoveButton label={t('studio.edit.withReach', { label: t('studio.edit.liftBan', { name: t(`studio.rarity.${rarity}`) }), reach })} onClick={() => void toggle(rarity)} />;
}

/** Adds entries to the list one file uses for a category: bans, or what a whitelist allows. */
function AddRules({ scope, category }: { scope: MutationScope; category: RuleCategory }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  const edits = useRuleEdits();
  const reach = useReach()(scope);
  const effects = useBanEffects(category);
  if (!editing) return null;
  const rules = rulesOfScope(ruleset, scope);
  const whitelist = rules?.rules[category]?.list === 'whitelist';
  const slugs = listableSlugs(ruleset, editing.catalog, scope, category).filter((slug) => authoredVerdict(rules, category, slug).banned === whitelist);
  // One more ban changes nothing for what another file bans already.
  const broader = scope.kind === 'killer' ? ruleset.killers[scope.killerSlug]?.rules[category] : scope.kind === 'group' && category !== 'killer_power_addons' ? ruleset.baseline.rules[category] : undefined;
  const banned = new Set(broader?.banned);
  const params = { category: categoryLabel(t, category) };
  return whitelist ? (
    <AddPicker label={t('studio.edit.add.toWhitelist', params)} reach={reach} category={category} slugs={slugs} icon={ListChecks} onAdd={(chosen) => edits.rules(scope, category, chosen, 'unban')} />
  ) : (
    <AddPicker
      label={t('studio.edit.add.bans', params)}
      reach={reach}
      effects={(chosen) => effects.entries(scope, chosen)}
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
  const reach = useReach()(scope);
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
        reach={reach}
        category={category}
        slugs={slugs}
        icon={Plus}
        tone="plain"
        onAdd={(chosen) => edits.exempt(scope, category, rarity, chosen)}
      />
    </>
  );
}
