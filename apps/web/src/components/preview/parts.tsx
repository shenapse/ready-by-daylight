import React from 'react';
import { compareNames, getCatalog, type EntityCategory } from '@rbd/catalog';
import {
  type AuthoredRestriction,
  COMBO_CATEGORIES,
  type ComboKind,
  type ExceptionTarget,
  type MutationScope,
  type PoolCategory,
  type ReviewLimitKind,
  type RuledCategory,
  type RuleStatus,
} from '@rbd/core';
import { AlertTriangle, Info, type LucideIcon, OctagonAlert } from 'lucide-react';
import { useI18n } from '../../i18n';
import { sortKillerSlugs } from '../../lib/entityOrder';
import { findLookupEntry, isOffering, type LookupFilter } from '../../lib/lookup';
import type { GroupSection } from '../../lib/projectPreview';
import { usePreviewDisplay } from '../../lib/previewDisplay';
import { RULE_CATEGORY_INFO, resolveRuleEntity } from '../../lib/ruleCategories';
import { ColorBadge } from '../ColorBadge';
import { EntityIcon } from '../EntityIcon';
import { IconButton } from '../IconButton';
import { usePreview } from './context';
import { KeptDetails } from './memory';
import { SELECTED_SEGMENT } from '../ui';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export const categoryLabel = (t: Translate, category: RuledCategory): string =>
  category === 'maps' ? t('review.category.maps') : t(`explorer.category.${category}`);

/** Names what the lookup is narrowed to. */
export function useLookupLabel(): (filter: LookupFilter) => string {
  const { t } = useI18n();
  return (filter) => (filter === 'all' ? t('common.all') : filter === 'offerings' ? t('explorer.view.offerings') : categoryLabel(t, filter));
}

export const entityCategoryOf = (category: RuledCategory): EntityCategory =>
  category === 'maps' ? 'map' : RULE_CATEGORY_INFO[category].entityCategory;

/** The rules a pooled entity falls under; `undefined` for killers. */
export function pooledRuleCategory(category: PoolCategory, slug: string): RuledCategory | undefined {
  const catalog = getCatalog();
  switch (category) {
    case 'killers':
      return undefined;
    case 'maps':
      return 'maps';
    case 'items':
      return 'survivor_items';
    case 'addons':
      return Object.hasOwn(catalog.powerAddons, slug) ? 'killer_power_addons' : 'survivor_item_addons';
    case 'perks':
      return catalog.perks[slug]?.role === 'killer' ? 'killer_perks' : 'survivor_perks';
    case 'offerings':
      return catalog.offerings[slug]?.role === 'killer' ? 'killer_offerings' : 'survivor_offerings';
  }
}

const COMBO_LABELS: Record<ComboKind, string> = {
  survivorCombos: 'review.comboKind.survivor',
  survivorTeamCombos: 'review.comboKind.survivor_team',
  killerCombos: 'review.comboKind.killer',
};
export const comboLabel = (t: Translate, kind: ComboKind): string => t(COMBO_LABELS[kind]);

/** A killer's name and portrait; opens the killer. */
export function KillerChip({
  slug,
  muted = false,
  fixed = false,
  onOpen,
}: {
  slug: string;
  muted?: boolean;
  /** Only names the killer: next to the buttons of an editor, a slip must not lead away. */
  fixed?: boolean;
  /** Opens something more fitting than the page of the killer as it was left. */
  onOpen?: (slug: string) => void;
}): React.JSX.Element {
  const { killerName, go } = usePreview();
  const name = killerName(slug);
  const open = () => (onOpen ? onOpen(slug) : go.killer(slug));
  const { style } = usePreviewDisplay();
  const box = `border-slate-700 bg-[#0b0f19] ${muted ? 'text-slate-400' : 'text-slate-200'}`;
  if (style === 'icons') {
    return (
      <IconButton
        tooltip={name}
        onClick={fixed ? undefined : open}
        className={`rounded-lg border p-0.5 transition hover:border-sky-500/60 ${box} ${muted ? 'opacity-60' : ''}`}
      >
        <EntityIcon category="killer" slug={slug} label={name} alt="" className="chip-icon-only" />
      </IconButton>
    );
  }
  const chip = `inline-flex items-center gap-1.5 rounded-lg border py-0.5 pr-2 font-medium ${style === 'names' ? 'pl-2' : 'pl-0.5'} ${box}`;
  const content = (
    <>
      {style === 'both' && <EntityIcon category="killer" slug={slug} label={name} alt="" className="chip-icon" />}
      <span className="chip-name">{name}</span>
    </>
  );
  if (fixed) return <span className={chip}>{content}</span>;
  return (
    <button type="button" onClick={open} className={`${chip} transition hover:border-sky-500/60`}>
      {content}
    </button>
  );
}

export function KillerChips({ slugs, muted, fixed, onOpen }: { slugs: readonly string[]; muted?: boolean; fixed?: boolean; onOpen?: (slug: string) => void }): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = usePreview();
  if (slugs.length === 0) return <span className="text-xs text-slate-400">{t('common.none')}</span>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {sortKillerSlugs(slugs, gameLocale).map((slug) => (
        <li key={slug}>
          <KillerChip slug={slug} muted={muted} fixed={fixed} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

/** Folds a long list, so that a rule for everyone does not push the rest away. `id`: see `KeptDetails`. */
export function FoldedKillers({ slugs, open = 6, id, fixed, onOpen }: { slugs: readonly string[]; open?: number; id?: string; fixed?: boolean; onOpen?: (slug: string) => void }): React.JSX.Element {
  const { t } = useI18n();
  if (slugs.length <= open) return <KillerChips slugs={slugs} fixed={fixed} onOpen={onOpen} />;
  return (
    <KeptDetails id={id}>
      <summary className="cursor-pointer text-xs font-semibold text-sky-300 hover:text-sky-200">
        {t('studio.killerCount', { count: slugs.length })}
      </summary>
      <div className="pt-1.5">
        <KillerChips slugs={slugs} fixed={fixed} onOpen={onOpen} />
      </div>
    </KeptDetails>
  );
}

/** A group's name in its color; opens the group unless it is `fixed`, on a certain part of its page if one is given, and there at a certain card. */
export function GroupChip({ slug, fixed = false, section, card }: { slug: string; fixed?: boolean; section?: GroupSection; card?: string }): React.JSX.Element {
  const { groupName, groupColor, go } = usePreview();
  if (fixed) return <ColorBadge label={groupName(slug)} color={groupColor(slug)} />;
  return (
    <button type="button" onClick={() => (section ? go.open({ tab: 'groups', group: slug, groupSection: section }, card) : go.group(slug))} className="rounded transition hover:brightness-150">
      <ColorBadge label={groupName(slug)} color={groupColor(slug)} />
    </button>
  );
}

export function GroupChips({ slugs, fixed }: { slugs: readonly string[]; fixed?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  return slugs.length === 0 ? (
    <span className="text-xs text-slate-400">{t('studio.noGroup')}</span>
  ) : (
    <span className="flex flex-wrap items-center gap-1">
      {slugs.map((slug) => (
        <GroupChip key={slug} slug={slug} fixed={fixed} />
      ))}
    </span>
  );
}

const ENTITY_TONES: Record<RuleStatus | 'plain', string> = {
  banned: 'border-rose-500/50 bg-rose-950/30',
  allowed: 'border-emerald-500/50 bg-emerald-950/30',
  out_of_pool: 'border-slate-700 bg-slate-900',
  plain: 'border-slate-700 bg-[#141a2b]',
};

export interface EntityChipProps {
  category: RuledCategory;
  slug: string;
  tone?: RuleStatus | 'plain';
  /** Lines for a tooltip. */
  detail?: React.ReactNode;
  /** Defaults to opening the place that has everything about it. `null` only names the entity, where leaving would lose input. */
  onClick?: (() => void) | null;
  pressed?: boolean;
}

/** The icon of anything but a map, which has none. */
export function RuledEntityIcon({ category, slug, className }: { category: Exclude<RuledCategory, 'maps'>; slug: string; className: string }): React.JSX.Element {
  const { nameOf } = usePreview();
  const entity = resolveRuleEntity(category, slug);
  return (
    <EntityIcon
      category={entityCategoryOf(category)}
      slug={slug}
      role={RULE_CATEGORY_INFO[category].role}
      rarity={entity && 'rarity' in entity ? entity.rarity : undefined}
      itemType={entity && 'itemType' in entity ? entity.itemType : undefined}
      label={nameOf(category, slug)}
      alt=""
      className={className}
    />
  );
}

/** An entity, shown as the person chose: icon, name or both. Maps have only a name. */
export function EntityChip({ category, slug, tone = 'plain', detail, onClick, pressed }: EntityChipProps): React.JSX.Element {
  const { nameOf, go } = usePreview();
  const name = nameOf(category, slug);
  const { style } = usePreviewDisplay();
  const open = onClick === null ? undefined : (onClick ?? (() => go.entity(category, slug)));
  const iconOnly = style === 'icons' && category !== 'maps';
  const icon = category !== 'maps' && style !== 'names' && <RuledEntityIcon category={category} slug={slug} className={iconOnly ? 'chip-icon-only' : 'chip-icon'} />;
  const box = `rounded-lg border ${ENTITY_TONES[tone]}${pressed ? ' ring-2 ring-sky-400' : ''}`;
  const content = (
    <>
      {icon}
      <span className="chip-name">{name}</span>
    </>
  );
  const named = `inline-flex items-center gap-1.5 px-1.5 py-0.5 text-left font-medium text-slate-100 ${box}`;
  if (iconOnly || detail) {
    return (
      <IconButton
        aria-pressed={pressed}
        onClick={open}
        tooltip={
          <>
            {iconOnly && <span className="block">{name}</span>}
            {detail && <span className="block whitespace-pre-line text-xs text-slate-400">{detail}</span>}
          </>
        }
        className={`transition hover:border-sky-400 ${iconOnly ? `p-0.5 ${box}` : named}`}
      >
        {iconOnly ? icon : content}
      </IconButton>
    );
  }
  if (!open) return <span className={named}>{content}</span>;
  return (
    <button type="button" aria-pressed={pressed} onClick={open} className={`${named} transition hover:border-sky-400`}>
      {content}
    </button>
  );
}

/** Perks that may not be used together. */
export function ComboChips({ kind, perks, tone, fixed = false }: { kind: ComboKind; perks: readonly string[]; tone?: RuleStatus; fixed?: boolean }): React.JSX.Element {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {perks.map((perk, index) => (
        <React.Fragment key={perk}>
          {index > 0 && <span className="text-slate-400">+</span>}
          <EntityChip category={COMBO_CATEGORIES[kind]} slug={perk} tone={tone} onClick={fixed ? null : undefined} />
        </React.Fragment>
      ))}
    </span>
  );
}

export function useLimitLabel(): (limit: ReviewLimitKind, key?: string) => string {
  const { t } = useI18n();
  const { nameOf } = usePreview();
  return (limit, key) =>
    t(`review.limit.${limit}`, {
      name: key === undefined ? '' : limit === 'item_type_cap' ? t(`explorer.itemType.${key}`) : nameOf('survivor_perks', key),
    });
}

export function useTargetLabel(): (target: ExceptionTarget) => string {
  const { t } = useI18n();
  const { killerName, groupName } = usePreview();
  return ({ killer, group }) =>
    killer ? killerName(killer) : group ? t('review.target.group', { group: groupName(group) }) : t('review.target.everyone');
}

/** "Survivor Perks, blacklist: Dead Hard" — the rule something is recorded on. */
export function useRestrictionLabel(): (restriction: AuthoredRestriction) => string {
  const { t } = useI18n();
  const { nameOf } = usePreview();
  return (restriction) => {
    if (restriction.kind === 'combo') {
      const names = restriction.perks.map((perk) => nameOf(COMBO_CATEGORIES[restriction.comboKind], perk)).join(' + ');
      return t('studio.rule.combo', { kind: comboLabel(t, restriction.comboKind), names });
    }
    if (restriction.kind === 'perk_repetition') {
      return t('studio.rule.perk_repetition', { name: nameOf('survivor_perks', restriction.slug) });
    }
    const category = categoryLabel(t, restriction.category);
    switch (restriction.kind) {
      case 'blacklist':
        return t('studio.rule.blacklist', { category, name: nameOf(restriction.category, restriction.slug) });
      case 'whitelist':
        return t('studio.rule.whitelist', { category });
      case 'rarity':
        return t('studio.rule.rarity', { category, rarity: t(`studio.rarity.${restriction.rarity}`) });
      case 'require':
        return t('studio.rule.require', {
          category,
          names: restriction.slugs.map((slug) => nameOf(restriction.category, slug)).join(' / '),
        });
    }
  };
}

export const SEVERITY_STYLE: Record<'error' | 'warning' | 'notice', { icon: LucideIcon; text: string; border: string }> = {
  error: { icon: OctagonAlert, text: 'text-rose-300', border: 'border-rose-500/40' },
  warning: { icon: AlertTriangle, text: 'text-amber-300', border: 'border-amber-500/40' },
  notice: { icon: Info, text: 'text-sky-300', border: 'border-sky-500/35' },
};

/** A choice of a few options, shown side by side. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: React.ReactNode; disabled?: boolean }[];
  value: T;
  onChange: (value: T) => void;
}): React.JSX.Element {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full flex-wrap rounded-xl border border-slate-800 bg-[#0b0f19] p-0.5 text-xs">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          className={`rounded-lg px-2.5 py-1 font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
            option.value === value ? SELECTED_SEGMENT : 'text-slate-400 enabled:hover:text-slate-100'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Which side can use an offering, as a word beside its name. */
export function useOfferingSide(): (slug: string) => string {
  const { t } = useI18n();
  return (slug) => {
    const categories = findLookupEntry('killer_offerings', slug)?.categories ?? [];
    return t(`studio.offerings.side.${categories.length > 1 ? 'both' : categories[0] === 'survivor_offerings' ? 'survivor' : 'killer'}`);
  };
}

/** Who uses an offering under the rules of a scope: the two sides have rules of their own. */
export function useOfferingUser(): (scope: MutationScope, category: RuledCategory) => string | undefined {
  const { t } = useI18n();
  return (scope, category) => (isOffering(category) ? t(`studio.offerings.${scope.kind}.${category === 'killer_offerings' ? 'killer' : 'survivor'}`) : undefined);
}

export const selectClass =
  'rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none';

/** A `<select>` with every killer in the pool, by name; with `all`, the others follow in a section of their own. */
export function KillerSelect({
  value,
  onChange,
  label,
  placeholder,
  all = false,
}: {
  value: string;
  onChange: (slug: string) => void;
  label: string;
  placeholder?: string;
  all?: boolean;
}): React.JSX.Element {
  const { ruleset, killerName, groupName, gameLocale } = usePreview();
  const { t } = useI18n();
  const killers = Object.values(ruleset.killers)
    .filter(({ killerSlug, status }) => all || status !== 'out_of_pool' || killerSlug === value)
    .map((killer) => ({ killer, name: killerName(killer.killerSlug) }))
    .sort((a, b) => compareNames(a.name, b.name, gameLocale));
  const options = (shown: typeof killers) =>
    shown.map(({ killer, name }) => (
      <option key={killer.killerSlug} value={killer.killerSlug}>
        {name}
        {killer.groupSlugs?.length ? ` (${killer.groupSlugs.map(groupName).join(', ')})` : ''}
        {killer.status === 'banned' ? ` — ${t('review.status.banned')}` : ''}
      </option>
    ));
  const outside = all ? killers.filter(({ killer }) => killer.status === 'out_of_pool') : [];
  return (
    <select aria-label={label} value={value} onChange={(e) => e.target.value && onChange(e.target.value)} className={selectClass}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options(killers.filter((entry) => !outside.includes(entry)))}
      {outside.length > 0 && <optgroup label={t('studio.membership.outOfPool')}>{options(outside)}</optgroup>}
    </select>
  );
}
