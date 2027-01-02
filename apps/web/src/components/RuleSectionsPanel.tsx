import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getCatalog, ITEM_TYPES, resolveEntityName, type EntityCategory, type ItemType } from '@rbd/catalog';
import type { EffectiveScope, RuleCategory } from '@rbd/core';
import { Ban, ChevronDown, Gift, Link2, Skull, Undo2, User, type LucideIcon } from 'lucide-react';
import { useI18n } from '../i18n';
import { getScopeRuleStatus, scopeMaxSurvivors } from '../lib/buildState';
import { ITEM_TYPE_ICON_SLUGS } from '../lib/entityOrder';
import { createSlugFilter } from '../lib/entitySearch';
import type { EntityView } from '../lib/entityView';
import { arrangeByDelta, type DeltaItem, type GroupComparison, indexDelta } from '../lib/groupDelta';
import { DEFAULT_GROUP_COLOR } from '../lib/killerGroups';
import { markerIn, markersBySlug, requiredGroups, type RequiredGroup, type RequiredMarker } from '../lib/requiredMarkers';
import {
  comboGroups,
  groupRuleSlugsByItemType,
  RULE_CATEGORY_INFO,
  resolveRuleEntity,
  searchRules,
  type ComboGroup,
  type RuleSearchResult,
} from '../lib/ruleCategories';
import {
  RULE_VIEW_SECTIONS,
  RULE_VIEWS,
  type RuleListMode,
  type RuleSection,
  type RuleView,
} from '../lib/ruleViews';
import { CategoryConstraints } from './CategoryConstraints';
import { ColorBadge } from './ColorBadge';
import { DisplaySizeSlider } from './DisplaySizeSlider';
import { EntityIcon } from './EntityIcon';
import { EntityViewSwitch } from './EntityViewSwitch';
import { FormerNames } from './FormerNames';
import { GroupDeltaSummary } from './GroupDeltaSummary';
import { IconButton } from './IconButton';
import { RequiredCapsule, RequiredConflict, RequiredNote, RequiredPill, RequiredTab, TIER_STYLE } from './RequiredTab';
import { SearchInput } from './SearchInput';
import { FOCUS_OUTLINE, SELECTED_SEGMENT, SELECTED_TAB } from './ui';

export interface RuleSectionsPanelProps {
  scope: EffectiveScope;
  /** The categories the scope has rules for. Views and sections without any are left out. */
  categories: readonly RuleCategory[];
  view: RuleView;
  onViewChange: (view: RuleView) => void;
  mode: RuleListMode;
  onModeChange: (mode: RuleListMode) => void;
  query: string;
  onQueryChange: (query: string) => void;
  /** Percentage, see DISPLAY_SCALE. */
  scale: number;
  onScaleChange: (scale: number) => void;
  entityView: EntityView;
  onEntityViewChange: (view: EntityView) => void;
  gameLocale: string;
  /** Keeps the heading of the section being read in view, right under a sticky `ContextBar`. */
  sticky?: boolean;
  /** The group whose rules the scope adds to the General rules: summarizes and marks what it changes. */
  comparison?: GroupComparison;
  /** With a `comparison`: leaves out what the General rules already say. */
  changesOnly?: boolean;
  onChangesOnlyChange?: (changesOnly: boolean) => void;
  /** Off where the page around it has a switch for `changesOnly` of its own. */
  changesSwitch?: boolean;
}

/** How many out-of-pool matches to name. */
const OUT_OF_POOL_NAMES = 5;
/** A longer list shows its first entries, and the rest on request. */
const FOLD_ABOVE = 36;
const FOLDED_LENGTH = 24;

const VIEW_ICONS: Record<RuleView, LucideIcon> = { killer: Skull, survivor: User, offerings: Gift };

const COMBO_STYLES: Record<ComboGroup['kind'], { box: string; heading: string }> = {
  survivorCombos: { box: 'border-rose-900/50 bg-rose-950/15', heading: 'text-rose-300' },
  survivorTeamCombos: { box: 'border-amber-900/50 bg-amber-950/15', heading: 'text-amber-300' },
  killerCombos: { box: 'border-rose-900/50 bg-rose-950/15', heading: 'text-rose-300' },
};

const LIFTED_COMBO_STYLE = { box: 'border-emerald-900/50 bg-emerald-950/15', heading: 'text-emerald-300' };

interface Entry {
  category: RuleCategory;
  slug: string;
}

/** How an entry is listed, apart from what it is. */
interface EntryMarks {
  /** What the group does to it, in words. */
  changes: readonly string[];
  /** The kind of change, for the dot. */
  change?: RuleListMode | 'required';
  isBanned: boolean;
  /** Allowed by the group again. */
  isLifted?: boolean;
  required?: RequiredMarker;
  /** Among the candidates of a requirement, whose capsule says what `required` means. */
  inCapsule?: boolean;
  isFirstRevealed?: boolean;
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/**
 * The rules of one scope, a side at a time: every category of the side under its own heading, with
 * the banned or the allowed entries. Which of the two lists says more depends on the rules.
 */
export function RuleSectionsPanel({
  scope,
  categories,
  view,
  onViewChange,
  mode,
  onModeChange,
  query,
  onQueryChange,
  scale,
  onScaleChange,
  entityView,
  onEntityViewChange,
  gameLocale,
  sticky = false,
  comparison,
  changesOnly: onlyChangesWanted = false,
  onChangesOnlyChange,
  changesSwitch = true,
}: RuleSectionsPanelProps): React.JSX.Element {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  /** The list unfolded last. Its first new entry takes the focus from the button, which is gone. */
  const [unfolded, setUnfolded] = useState<string | null>(null);
  const firstRevealed = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (unfolded !== null) firstRevealed.current?.focus();
  }, [unfolded]);
  /** The one section a reader went for, per view. Without one, the view shows all of its sections. */
  const [picked, setPicked] = useState<Partial<Record<RuleView, string>>>({});
  const [itemType, setItemType] = useState<ItemType | 'all'>('all');

  const offered = useMemo(
    () =>
      RULE_VIEWS.flatMap((option) => {
        const sections = RULE_VIEW_SECTIONS[option]
          .map((section) => ({
            ...section,
            categories: section.categories.filter((category) => categories.includes(category)),
          }))
          .filter((section) => section.categories.length > 0);
        return sections.length > 0 ? [{ view: option, sections }] : [];
      }),
    [categories],
  );
  const current = offered.find((option) => option.view === view) ?? offered[0];
  const sections: readonly RuleSection[] = current?.sections ?? [];
  const pickedKey = current && sections.some((section) => section.key === picked[current.view])
    ? picked[current.view]
    : undefined;
  const delta = useMemo(() => comparison && indexDelta(comparison.delta), [comparison]);
  // Without any change there is nothing to narrow the lists down to.
  const changesOnly = onlyChangesWanted && delta !== undefined && !delta.empty;
  // What is listed below. The counts and the search still cover the whole view.
  const listed = pickedKey
    ? sections.filter((section) => section.key === pickedKey)
    : changesOnly
      ? // What is required is always on display, whoever asks for it.
        sections.filter((section) =>
          section.categories.some((category) => delta.touches(category) || scope.requirements?.[category]?.length),
        )
      : sections;
  const shownCategories = useMemo(() => sections.flatMap((section) => section.categories), [sections]);

  /** Every match, whether or not the lists show it. */
  const matches = useMemo(() => {
    const byCategory = new Map<RuleCategory, RuleSearchResult>();
    for (const category of shownCategories) {
      byCategory.set(category, searchRules(scope, category, query, gameLocale, { liftedCombos: delta?.liftedCombos(category) }));
    }
    return byCategory;
  }, [scope, shownCategories, query, gameLocale, delta]);
  const results = useMemo(
    () =>
      delta
        ? new Map([...matches].map(([category, result]) => [category, arrangeByDelta(result, category, delta, changesOnly)] as const))
        : matches,
    [matches, delta, changesOnly],
  );

  /** The requirements that the search leaves, whatever else narrows the lists down. */
  const required = useMemo(
    () =>
      new Map(
        shownCategories.map((category) => {
          const groups = requiredGroups(category, scope.requirements?.[category], {
            maxSurvivors: scopeMaxSurvivors(scope),
            deltas: comparison?.delta.requirements[category],
          });
          const matches = createSlugFilter(
            query,
            RULE_CATEGORY_INFO[category].entityCategory,
            groups.flatMap(({ slugs }) => slugs),
            gameLocale,
          );
          return [category, matches ? groups.filter(({ slugs }) => slugs.some(matches)) : groups] as const;
        }),
      ),
    [scope, shownCategories, comparison, query, gameLocale],
  );
  const isRestricted = (category: RuleCategory, slug: string) => getScopeRuleStatus(scope, category, slug).status !== 'allowed';

  const iconsOnly = entityView === 'icons';
  const searching = query.trim() !== '';
  const otherMode: RuleListMode = mode === 'banned' ? 'allowed' : 'banned';
  const countOf = (list: RuleListMode) => sum(shownCategories.map((category) => results.get(category)![list].count));
  const totalOf = (list: RuleListMode, among: readonly RuleCategory[] = shownCategories) =>
    sum(
      among.map((category) =>
        changesOnly ? (comparison?.delta.rules[category]?.[list].length ?? 0) : scope.rules[category][list].length,
      ),
    );
  const matchCount = countOf(mode);
  const otherMatchCount = countOf(otherMode);
  /** Matches that only the restriction to changes keeps off a list. */
  const hiddenOf = (list: RuleListMode) => sum(shownCategories.map((category) => matches.get(category)![list].count)) - countOf(list);
  const hiddenMode = hiddenOf(mode) > 0 ? mode : hiddenOf(otherMode) > 0 ? otherMode : undefined;

  const openChanges = ({ view: target, mode: list }: DeltaItem) => {
    onViewChange(target);
    if (list) onModeChange(list);
    onChangesOnlyChange?.(true);
    // Whatever else narrows the lists could hide what was asked for.
    onQueryChange('');
    setPicked({ ...picked, [target]: undefined });
    setItemType('all');
  };

  const entityName = (category: RuleCategory, slug: string) => {
    const entity = resolveRuleEntity(category, slug);
    return entity ? resolveEntityName(entity, gameLocale) : slug;
  };
  /** What the group did to an entry, or nothing. */
  const changeText = (category: RuleCategory, slug: string) =>
    comparison && delta?.hasEntry(mode, category, slug)
      ? t(mode === 'banned' ? 'explorer.diff.bannedHere' : 'explorer.diff.allowedHere', { group: comparison.name })
      : undefined;
  const groupBadge = comparison && <ColorBadge label={comparison.name} color={comparison.color} />;
  const nameTooltip = (
    category: RuleCategory,
    entityCategory: EntityCategory,
    slug: string,
    { changes = [], required: marker }: Partial<EntryMarks> = {},
  ) => (
    <>
      {entityName(category, slug)}
      {marker && <RequiredNote marker={marker} />}
      {changes.map((change) => (
        <span key={change} className="block text-xs text-slate-300">
          {change}
        </span>
      ))}
      {entityCategory === 'perk' && (
        <FormerNames slug={slug} gameLocale={gameLocale} className="text-xs text-slate-300" />
      )}
    </>
  );
  const outOfPool = shownCategories.flatMap((category) =>
    results.get(category)!.outOfPool.map((slug) => entityName(category, slug)),
  );
  const outOfPoolNames =
    outOfPool.slice(0, OUT_OF_POOL_NAMES).join(t('common.listSeparator')) +
    (outOfPool.length > OUT_OF_POOL_NAMES ? '…' : '');

  /** The dot of a change, in the color of the group. */
  const changeDot = (kind: string, place: string) => (
    <span
      aria-hidden="true"
      data-change={kind}
      className={`pointer-events-none absolute ${place} h-3 w-3 rounded-full ring-2 ring-slate-300`}
      style={{ backgroundColor: comparison?.color ?? DEFAULT_GROUP_COLOR }}
    />
  );

  const renderEntry = (
    { category, slug }: Entry,
    { changes, change, isBanned, isLifted = false, required: marker, inCapsule = false, isFirstRevealed = false }: EntryMarks,
  ) => {
    const focusTarget = isFirstRevealed ? { ref: firstRevealed, tabIndex: -1 } : {};
    const { entityCategory, role } = RULE_CATEGORY_INFO[category];
    const entity = resolveRuleEntity(category, slug);
    const name = entityName(category, slug);
    const tierBorder = marker && !inCapsule && !iconsOnly ? TIER_STYLE[marker.tier].border : undefined;
    const box = isBanned ? 'border-rose-900/50 bg-rose-950/15' : `${tierBorder ?? 'border-slate-800/90'} bg-[#0d1220]`;
    const icon = (
      <EntityIcon
        category={entityCategory}
        slug={slug}
        rarity={entity && 'rarity' in entity ? entity.rarity : undefined}
        role={role}
        itemType={entity && 'itemType' in entity ? entity.itemType : undefined}
        label={name}
        alt=""
        className="rule-icon"
      />
    );
    // Only among the required, where the list does not say it.
    const banBadge = marker?.conflict && (
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-white"
      >
        <Ban className="h-3 w-3" />
      </span>
    );
    if (iconsOnly) {
      return (
        <li key={`${category}-${slug}`} {...focusTarget} className={`flex rounded-lg ${FOCUS_OUTLINE}`}>
          <IconButton
            tooltip={nameTooltip(category, entityCategory, slug, { changes, required: marker })}
            className={`flex flex-1 justify-center rounded-lg border p-1 hover:border-slate-400 ${box}`}
          >
            {icon}
            {marker && !inCapsule && <RequiredTab marker={marker} />}
            {banBadge}
            {change && changeDot(change, banBadge ? '-bottom-1 -right-1' : '-right-1 -top-1')}
            {isLifted && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -bottom-1 -right-1 rounded-full bg-slate-900 p-0.5 text-slate-100 ring-1 ring-slate-400"
              >
                <Undo2 className="h-3 w-3" />
              </span>
            )}
          </IconButton>
        </li>
      );
    }
    return (
      <li
        key={`${category}-${slug}`}
        {...focusTarget}
        title={changes.join('\n') || undefined}
        className={`relative flex items-center gap-2.5 rounded-xl border p-2 ${FOCUS_OUTLINE} ${box}`}
      >
        {icon}
        <div className="min-w-0">
          <div className="rule-name font-semibold text-slate-100">{name}</div>
          {entityCategory === 'perk' && (
            <FormerNames slug={slug} gameLocale={gameLocale} className="rule-former-name text-slate-400" />
          )}
          {marker && !inCapsule && (
            <div className="mt-1 text-xs">
              <RequiredPill marker={marker} />
            </div>
          )}
          {marker?.conflict && <RequiredConflict className="mt-1" />}
          {changes.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {groupBadge}
              {isLifted && <Undo2 className="h-3.5 w-3.5 shrink-0 text-slate-300" aria-hidden="true" />}
              <span className="sr-only">{changes.join(' ')}</span>
            </div>
          )}
        </div>
        {banBadge}
      </li>
    );
  };

  const renderEntries = (key: string, entries: readonly Entry[], markers?: ReadonlyMap<string, RequiredMarker>) => {
    const folded = !searching && !pickedKey && !expanded.has(key) && entries.length > FOLD_ABOVE;
    const shown = folded ? entries.slice(0, FOLDED_LENGTH) : entries;
    return (
      <>
        <ul className={iconsOnly ? 'rule-icon-grid' : 'rule-grid'}>
          {shown.map((entry, index) => {
            const change = changeText(entry.category, entry.slug);
            return renderEntry(entry, {
              changes: change ? [change] : [],
              change: change ? mode : undefined,
              isBanned: mode === 'banned',
              isLifted: change !== undefined && mode === 'allowed',
              required: markers?.get(entry.slug),
              isFirstRevealed: key === unfolded && index === FOLDED_LENGTH,
            });
          })}
        </ul>
        {folded && (
          <button
            type="button"
            onClick={() => {
              setExpanded(new Set([...expanded, key]));
              setUnfolded(key);
            }}
            className={`mt-2 flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#161c2c] px-4 py-2.5 text-sm font-semibold text-slate-100 transition hover:border-sky-500/50 hover:bg-sky-950/40 hover:text-sky-100 focus-visible:border-sky-500/50 focus-visible:bg-sky-950/40 focus-visible:text-sky-100 ${FOCUS_OUTLINE}`}
          >
            <ChevronDown className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
            {t('explorer.rules.showAll', { count: entries.length - shown.length })}
          </button>
        )}
      </>
    );
  };

  /** What is required, above the lists and apart from everything that narrows those down. */
  const renderRequired = (category: RuleCategory, groups: readonly RequiredGroup[], hasMore: boolean) => {
    if (groups.length === 0) return null;
    const countText = (count: number) => (count === 0 ? t('explorer.diff.notRequired') : count);
    const changeOf = ({ change }: RequiredGroup) =>
      comparison && change
        ? t('explorer.diff.value', { group: comparison.name, before: countText(change.before), after: countText(change.after) })
        : undefined;
    const strongest = markersBySlug(groups, (slug) => isRestricted(category, slug));
    const entry = (group: RequiredGroup, slug: string) => {
      const marker = strongest.get(slug) ?? markerIn(group, false);
      const isBanned = isRestricted(category, slug);
      const own = group.slugs.length === 1 ? changeOf(group) : undefined;
      // The entry leaves the list below, and with it what the group says about it there.
      const ruling = (['banned', 'allowed'] as const).find((list) => delta?.hasEntry(list, category, slug));
      const changes = [
        ...(own ? [own] : []),
        ...(comparison && ruling
          ? [t(ruling === 'banned' ? 'explorer.diff.bannedHere' : 'explorer.diff.allowedHere', { group: comparison.name })]
          : []),
      ];
      return renderEntry(
        { category, slug },
        {
          changes,
          change: own ? 'required' : ruling,
          isBanned,
          required: marker,
          // A candidate that another requirement asks for more strongly says so.
          inCapsule: group.slugs.length > 1 && marker.groupId !== undefined,
        },
      );
    };
    return (
      <div className="space-y-3">
        <ul
          aria-label={t('explorer.constraints.required')}
          data-required-entries={category}
          className={iconsOnly ? 'flex flex-wrap items-end gap-2' : 'rule-grid'}
        >
          {groups.map((group) => {
            if (group.slugs.length === 1) return entry(group, group.slugs[0]!);
            const change = changeOf(group);
            return (
              <RequiredCapsule
                key={group.id}
                as="li"
                marker={group.marker}
                candidates={group.slugs.length}
                shown={group.slugs.length}
                scale="rule"
                iconsOnly={iconsOnly}
                title={change}
                header={
                  change && (
                    <>
                      {!iconsOnly && groupBadge}
                      <span className="sr-only">{change}</span>
                    </>
                  )
                }
                badge={change && changeDot('required', '-right-1 -top-1')}
              >
                {group.slugs.map((slug) => entry(group, slug))}
              </RequiredCapsule>
            );
          })}
        </ul>
        {hasMore && <hr className="border-slate-800" />}
      </div>
    );
  };
  const slugsIn = (groups: readonly RequiredGroup[]) => new Set(groups.flatMap(({ slugs }) => slugs));

  const renderCombos = (category: RuleCategory, groups: readonly ComboGroup[]) =>
    groups.map(({ kind, combos }) => {
      // Combinations among the allowed are those the group lifts the ban on.
      const lifted = mode === 'allowed';
      const style = lifted ? LIFTED_COMBO_STYLE : COMBO_STYLES[kind];
      return (
        <div key={kind}>
          <h4
            className={`flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider ${style.heading}`}
          >
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t(lifted ? 'explorer.diff.liftedCombos' : `explorer.rules.${kind}`)} ({combos.length})
          </h4>
          <p className="mb-2 mt-0.5 text-xs text-slate-400">
            {lifted && comparison
              ? t('explorer.diff.allowedHere', { group: comparison.name })
              : t(`explorer.rules.${kind}Hint`)}
          </p>
          <ul className={iconsOnly ? 'icon-row' : 'rule-grid rule-grid-combos'}>
            {combos.map(({ perks }) => (
              <li
                key={perks.join('+')}
                className={`flex flex-wrap items-center rounded-xl border ${
                  iconsOnly ? 'gap-1 p-1' : 'gap-x-2 gap-y-1.5 p-2'
                } ${style.box}`}
              >
                {perks.map((slug, idx) => {
                  const name = entityName(category, slug);
                  const icon = (
                    <EntityIcon
                      category="perk"
                      slug={slug}
                      role={RULE_CATEGORY_INFO[category].role}
                      label={name}
                      alt=""
                      className="rule-icon"
                    />
                  );
                  return (
                    <React.Fragment key={`${slug}-${idx}`}>
                      {idx > 0 && <span className="rule-name font-bold text-slate-400">+</span>}
                      {iconsOnly ? (
                        <IconButton tooltip={nameTooltip(category, 'perk', slug)} className="rounded-lg">
                          {icon}
                        </IconButton>
                      ) : (
                        <span className="flex min-w-0 items-center gap-2">
                          {icon}
                          <span className="rule-name font-semibold text-slate-100">{name}</span>
                        </span>
                      )}
                    </React.Fragment>
                  );
                })}
                {(lifted || delta?.hasCombo(kind, perks)) && (
                  <span className="inline-flex items-center gap-1">
                    {groupBadge}
                    {lifted && <Undo2 className="h-3.5 w-3.5 shrink-0 text-slate-300" aria-hidden="true" />}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      );
    });

  /** One category: what is required, its banned combinations, then its entries. */
  const renderCategory = (category: RuleCategory) => {
    const { slugs, combos } = results.get(category)![mode];
    const groups = required.get(category)!;
    const pinned = slugsIn(groups);
    const rest = slugs.filter((slug) => !pinned.has(slug));
    return (
      <>
        {renderRequired(category, groups, rest.length > 0 || combos.length > 0)}
        {renderCombos(category, combos)}
        {mode === 'banned' && combos.length > 0 && (slugs.length > 0 || !searching) && (
          <h4 className="text-xs font-bold uppercase tracking-wider text-rose-300">
            {t('explorer.rules.individualBans')} ({slugs.length})
          </h4>
        )}
        {rest.length > 0 ? (
          renderEntries(
            category,
            rest.map((slug) => ({ category, slug })),
          )
        ) : searching || slugs.length > 0 ? null : (
          <p className="text-xs text-slate-400">
            {mode === 'banned' && !changesOnly && combos.length > 0 ? t('explorer.rules.noIndividualBans') : t('common.none')}
          </p>
        )}
      </>
    );
  };

  /**
   * Items and their add-ons, as a player decides: which item may be brought, then what goes on it.
   * So every item type lists its items first, and its add-ons apart from them.
   */
  const renderEquipment = () => {
    const slugsOf = (category: 'survivor_items' | 'survivor_item_addons') =>
      new Map(
        (groupRuleSlugsByItemType(category, results.get(category)![mode].slugs) ?? []).map(
          (group) => [group.itemType, group.items] as const,
        ),
      );
    const items = slugsOf('survivor_items');
    const addons = slugsOf('survivor_item_addons');
    const allowedItems = new Set(
      (groupRuleSlugsByItemType('survivor_items', scope.rules.survivor_items.allowed) ?? []).map(
        (group) => group.itemType,
      ),
    );
    /** The item type that all candidates of a requirement have, which is where it stands. */
    const typeOf = (category: RuleCategory, { slugs }: RequiredGroup): ItemType | undefined => {
      const groups = groupRuleSlugsByItemType(category, slugs) ?? [];
      return groups.length === 1 ? groups[0]!.itemType : undefined;
    };
    const requiredIn = (category: RuleCategory, type: ItemType | undefined) =>
      (required.get(category) ?? []).filter((group) => typeOf(category, group) === type);
    // Candidates of several types stand above them, and keep their place in the lists too.
    const acrossTypes = (['survivor_items', 'survivor_item_addons'] as const).flatMap((category) => {
      const groups = requiredIn(category, undefined);
      return groups.length > 0 ? [{ category, groups }] : [];
    });
    const types = ITEM_TYPES.filter(
      (type) =>
        items.has(type) ||
        addons.has(type) ||
        requiredIn('survivor_items', type).length > 0 ||
        requiredIn('survivor_item_addons', type).length > 0,
    );
    // The type picked earlier may have no changes, and then it is not on offer either.
    const pickedType = changesOnly && itemType !== 'all' && !types.includes(itemType) ? 'all' : itemType;
    const shownTypes = types.filter((type) => pickedType === 'all' || type === pickedType);
    const typeIcon = (type: ItemType, className: string) => {
      const iconSlug = ITEM_TYPE_ICON_SLUGS[type];
      return (
        <EntityIcon
          category="item"
          slug={iconSlug}
          rarity={getCatalog().items[iconSlug]?.rarity}
          itemType={type}
          label={t(`explorer.itemType.${type}`)}
          alt=""
          className={className}
        />
      );
    };
    const part = (label: string, type: ItemType, category: 'survivor_items' | 'survivor_item_addons', slugs: readonly string[] = []) => {
      const groups = requiredIn(category, type);
      const pinned = slugsIn(groups);
      const rest = slugs.filter((slug) => !pinned.has(slug));
      const markers = markersBySlug(
        acrossTypes.filter((each) => each.category === category).flatMap((each) => each.groups),
        (slug) => isRestricted(category, slug),
      );
      return (
        <div>
          <h5 className="mb-1.5 text-xs font-semibold text-slate-400">
            {label} ({slugs.length})
          </h5>
          <div className="space-y-3">
            {renderRequired(category, groups, rest.length > 0)}
            {rest.length > 0 ? (
              <div>
                {renderEntries(
                  `${category}-${type}`,
                  rest.map((slug) => ({ category, slug })),
                  markers,
                )}
              </div>
            ) : (
              slugs.length === 0 && <p className="text-xs text-slate-400">{t('common.none')}</p>
            )}
          </div>
        </div>
      );
    };
    return (
      <>
        {acrossTypes.map(({ category, groups }) => (
          <React.Fragment key={category}>{renderRequired(category, groups, true)}</React.Fragment>
        ))}
        {types.length > 1 && (
          <div
            role="group"
            aria-label={t('crafter.slot.item')}
            className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] p-1.5"
          >
            <button
              type="button"
              aria-pressed={pickedType === 'all'}
              onClick={() => setItemType('all')}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                pickedType === 'all'
                  ? SELECTED_TAB
                  : 'border-transparent text-slate-300 hover:border-slate-600'
              }`}
            >
              {t('common.all')}
            </button>
            {types.map((type) => (
              <IconButton
                key={type}
                aria-pressed={pickedType === type}
                onClick={() => setItemType(type)}
                tooltip={t(`explorer.itemType.${type}`)}
                className={`rounded-lg border p-1 transition ${
                  pickedType === type
                    ? SELECTED_TAB
                    : 'border-transparent opacity-70 hover:border-slate-600 hover:opacity-100'
                }`}
              >
                {typeIcon(type, 'h-9 w-9')}
              </IconButton>
            ))}
          </div>
        )}
        {shownTypes.length === 0 && !searching && (
          <p className="text-xs text-slate-400">{t('common.none')}</p>
        )}
        {shownTypes.map((type) => (
          <div key={type} className="space-y-3 rounded-xl border border-slate-800 bg-[#0d1220] p-3">
            <h4 className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-100">
              {typeIcon(type, 'h-8 w-8 shrink-0')}
              {t(`explorer.itemType.${type}`)}
              {!allowedItems.has(type) && (
                <span className="rounded border border-rose-500/40 bg-rose-950/40 px-1.5 py-0.5 text-xs font-semibold text-rose-200">
                  {t('explorer.equipment.noItemAllowed')}
                </span>
              )}
            </h4>
            {part(t('explorer.equipment.items'), type, 'survivor_items', items.get(type))}
            <div className="border-t border-slate-800 pt-3">
              {part(t('explorer.equipment.addons'), type, 'survivor_item_addons', addons.get(type))}
            </div>
          </div>
        ))}
      </>
    );
  };

  const stickyNav = sticky ? 'sticky top-[9rem] z-10 sm:top-[7.25rem]' : '';

  return (
    <>
      {comparison && <GroupDeltaSummary comparison={comparison} onOpen={openChanges} />}
      <div
        className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5"
        style={{ '--rule-scale': scale / 100 } as React.CSSProperties}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          {offered.length > 1 && (
            <div
              role="group"
              aria-label={t('explorer.view.label')}
              className="grid auto-cols-fr grid-flow-col rounded-xl border border-slate-800 bg-[#090d16] p-1 max-sm:w-full"
            >
              {offered.map(({ view: option }) => {
                const Icon = VIEW_ICONS[option];
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={current?.view === option}
                    onClick={() => onViewChange(option)}
                    className={`flex items-center justify-center gap-1.5 rounded-lg px-1 py-1.5 text-xs font-semibold transition max-sm:flex-col max-sm:gap-1 sm:px-3 sm:text-sm ${
                      current?.view === option ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {t(`explorer.view.${option}`)}
                  </button>
                );
              })}
            </div>
          )}

          <div
            role="group"
            aria-label={t('explorer.rules.listLabel')}
            className="inline-flex rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5 text-xs"
          >
            <button
              type="button"
              aria-pressed={mode === 'banned'}
              onClick={() => onModeChange('banned')}
              className={`rounded-md px-2.5 py-1 font-semibold ${
                mode === 'banned' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t('explorer.killer.bannedCount', { count: totalOf('banned') })}
            </button>
            <button
              type="button"
              aria-pressed={mode === 'allowed'}
              onClick={() => onModeChange('allowed')}
              className={`rounded-md px-2.5 py-1 font-semibold ${
                mode === 'allowed' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t('explorer.killer.allowedCount', { count: totalOf('allowed') })}
            </button>
          </div>

          {changesSwitch && comparison && delta && !delta.empty && (
            <div
              role="group"
              aria-label={t('explorer.diff.filter.label')}
              className="inline-flex max-w-full rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5 text-xs"
            >
              {[false, true].map((only) => (
                <button
                  key={String(only)}
                  type="button"
                  aria-pressed={changesOnly === only}
                  onClick={() => onChangesOnlyChange?.(only)}
                  className={`min-w-0 rounded-md px-2.5 py-1 font-semibold ${
                    changesOnly === only ? SELECTED_SEGMENT : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t(only ? 'explorer.diff.filter.changes' : 'explorer.diff.filter.all', { group: comparison.name })}
                </button>
              ))}
            </div>
          )}

          <SearchInput value={query} onChange={onQueryChange} className="grow basis-52 sm:max-w-xs" />

          {/* How it looks, apart from what is on display. */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:ml-auto">
            <EntityViewSwitch view={entityView} onChange={onEntityViewChange} />
            <DisplaySizeSlider scale={scale} onChange={onScaleChange} />
          </div>
        </div>

        {searching && (
          <div
            role="status"
            className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-300"
          >
            <p className="min-w-0 break-words">
              {matchCount > 0
                ? t('explorer.search.matches', { count: matchCount })
                : changesOnly && (otherMatchCount > 0 || hiddenMode)
                  ? t('explorer.diff.noMatch', { query: query.trim() })
                : otherMatchCount > 0
                  ? t(`explorer.search.${mode}NoMatch`, { query: query.trim() })
                  : outOfPool.length > 0
                    ? t('explorer.search.outOfPool', { names: outOfPoolNames })
                    : t('common.noMatches', { query: query.trim() })}
            </p>
            {otherMatchCount > 0 && (
              <button
                type="button"
                onClick={() => onModeChange(otherMode)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                  otherMode === 'banned'
                    ? 'border-rose-500/50 bg-rose-950/40 text-rose-200 hover:border-rose-400'
                    : 'border-emerald-500/50 bg-emerald-950/40 text-emerald-200 hover:border-emerald-400'
                }`}
              >
                {t(`explorer.search.${otherMode}Show`, { count: otherMatchCount })}
              </button>
            )}
            {hiddenMode && (
              <button
                type="button"
                onClick={() => {
                  onChangesOnlyChange?.(false);
                  if (hiddenMode !== mode) onModeChange(hiddenMode);
                }}
                className="rounded-lg border border-sky-500/50 bg-sky-950/40 px-2.5 py-1 text-xs font-semibold text-sky-200 hover:border-sky-400"
              >
                {t('explorer.diff.showUnchanged', { count: hiddenOf(hiddenMode) })}
              </button>
            )}
          </div>
        )}

        {/* Goes straight to one category, from anywhere in the list: no scrolling past the others. */}
        {sections.length > 1 && (
          <div
            role="group"
            aria-label={t('explorer.section.label')}
            className={`${stickyNav} -mx-4 mt-4 flex gap-1.5 overflow-x-auto border-y border-slate-800 bg-[#0d1220] px-4 py-2 sm:-mx-5 sm:px-5`}
          >
            {[undefined, ...sections].map((section) => {
              const selected = pickedKey === section?.key;
              return (
                <button
                  key={section?.key ?? 'all'}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => current && setPicked({ ...picked, [current.view]: section?.key })}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                    selected ? SELECTED_TAB : 'border-slate-800 bg-[#0b0f19] text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {section ? t(`explorer.section.${section.key}`) : t('common.all')}
                  {section && (
                    <span className="font-normal opacity-75">
                      {totalOf(mode, section.categories)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {comparison && listed.length === 0 && (
          <p className="mt-5 text-xs text-slate-400">{t('explorer.diff.viewUnchanged', { group: comparison.name })}</p>
        )}

        {listed.map((section) => {
          const comboCount = sum(
            section.categories.flatMap((category) =>
              comboGroups(scope, category).map(({ kind, combos }) =>
                changesOnly ? combos.filter(({ perks }) => delta.hasCombo(kind, perks)).length : combos.length,
              ),
            ),
          );
          const count = (list: RuleListMode, tone: string) => (
            <span
              className={`rounded px-1.5 py-0.5 text-xs font-semibold ${
                mode === list ? tone : 'text-slate-400'
              }`}
            >
              {t(`explorer.killer.${list}Count`, { count: totalOf(list, section.categories) })}
            </span>
          );
          return (
            <section key={section.key} aria-labelledby={`rules-${section.key}`} className="mt-5">
              <h3
                id={`rules-${section.key}`}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-bold text-slate-100"
              >
                <span className="mr-1">{t(`explorer.section.${section.key}`)}</span>
                {count('banned', 'bg-rose-950/60 text-rose-200')}
                {count('allowed', 'bg-emerald-950/60 text-emerald-200')}
                {comboCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded bg-amber-400/90 px-1.5 py-0.5 text-xs font-bold text-slate-950">
                    <Link2 className="h-3 w-3" aria-hidden="true" />
                    {t('explorer.rules.comboBadge', { count: comboCount })}
                  </span>
                )}
              </h3>
              <div className="space-y-4 pt-3">
                {section.categories.map((category) => (
                  <CategoryConstraints
                    key={category}
                    constraints={scope.teamConstraints}
                    killerConstraints={scope.killerConstraints}
                    category={category}
                    gameLocale={gameLocale}
                    changes={
                      comparison &&
                      delta && {
                        name: comparison.name,
                        color: comparison.color,
                        limits: delta.limits,
                      }
                    }
                    changesOnly={changesOnly}
                  />
                ))}
                {section.key === 'survivor_equipment' && section.categories.length > 1
                  ? renderEquipment()
                  : section.categories.map((category) => (
                      <React.Fragment key={category}>{renderCategory(category)}</React.Fragment>
                    ))}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
