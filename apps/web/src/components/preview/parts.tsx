import React from 'react';
import { compareNames, getCatalog, type EntityCategory } from '@rbd/catalog';
import {
  type AuthoredRestriction,
  COMBO_CATEGORIES,
  type ComboKind,
  type ExceptionTarget,
  type PoolCategory,
  type ReviewLimitKind,
  type RuledCategory,
  type RuleException,
  type RuleStatus,
  type ScopeRules,
} from '@rbd/core';
import { AlertTriangle, Info, type LucideIcon, OctagonAlert } from 'lucide-react';
import { useI18n } from '../../i18n';
import { sortKillerSlugs } from '../../lib/entityOrder';
import { RULE_CATEGORY_INFO, resolveRuleEntity } from '../../lib/ruleCategories';
import { ColorBadge } from '../ColorBadge';
import { EntityIcon } from '../EntityIcon';
import { IconButton } from '../IconButton';
import { usePreview } from './context';
import { SELECTED_SEGMENT } from '../ui';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export const categoryLabel = (t: Translate, category: RuledCategory): string =>
  category === 'maps' ? t('review.category.maps') : t(`explorer.category.${category}`);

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
  note,
  muted = false,
  fixed = false,
}: {
  slug: string;
  note?: React.ReactNode;
  muted?: boolean;
  /** Only names the killer: next to the buttons of an editor, a slip must not lead away. */
  fixed?: boolean;
}): React.JSX.Element {
  const { killerName, go } = usePreview();
  const name = killerName(slug);
  const chip = `inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0f19] py-0.5 pl-0.5 pr-2 text-xs font-medium ${muted ? 'text-slate-400' : 'text-slate-200'}`;
  const content = (
    <>
      <EntityIcon category="killer" slug={slug} label={name} alt="" className="h-6 w-6" />
      <span>{name}</span>
      {note}
    </>
  );
  if (fixed) return <span className={chip}>{content}</span>;
  return (
    <button type="button" onClick={() => go.killer(slug)} className={`${chip} transition hover:border-sky-500/60`}>
      {content}
    </button>
  );
}

export function KillerChips({ slugs, muted }: { slugs: readonly string[]; muted?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = usePreview();
  if (slugs.length === 0) return <span className="text-xs text-slate-400">{t('common.none')}</span>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {sortKillerSlugs(slugs, gameLocale).map((slug) => (
        <li key={slug}>
          <KillerChip slug={slug} muted={muted} />
        </li>
      ))}
    </ul>
  );
}

/** Folds a long list, so that a rule for everyone does not push the rest away. */
export function FoldedKillers({ slugs, open = 6 }: { slugs: readonly string[]; open?: number }): React.JSX.Element {
  const { t } = useI18n();
  if (slugs.length <= open) return <KillerChips slugs={slugs} />;
  return (
    <details>
      <summary className="cursor-pointer text-xs font-semibold text-sky-300 hover:text-sky-200">
        {t('studio.killerCount', { count: slugs.length })}
      </summary>
      <div className="pt-1.5">
        <KillerChips slugs={slugs} />
      </div>
    </details>
  );
}

/** A group's name in its color; opens the group. */
export function GroupChip({ slug }: { slug: string }): React.JSX.Element {
  const { groupName, groupColor, go } = usePreview();
  return (
    <button type="button" onClick={() => go.group(slug)} className="rounded transition hover:brightness-150">
      <ColorBadge label={groupName(slug)} color={groupColor(slug)} />
    </button>
  );
}

export function GroupChips({ slugs }: { slugs: readonly string[] }): React.JSX.Element {
  const { t } = useI18n();
  return slugs.length === 0 ? (
    <span className="text-xs text-slate-400">{t('studio.noGroup')}</span>
  ) : (
    <span className="flex flex-wrap items-center gap-1">
      {slugs.map((slug) => (
        <GroupChip key={slug} slug={slug} />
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
  /** Only the icon, with the name in a tooltip. Maps always show their name. */
  iconOnly?: boolean;
  /** More lines for the tooltip. */
  detail?: React.ReactNode;
  /** Defaults to opening the Equipment tab. `null` only names the entity, where leaving would lose input. */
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

/** An entity; opens where it is allowed. */
export function EntityChip({ category, slug, tone = 'plain', iconOnly = false, detail, onClick, pressed }: EntityChipProps): React.JSX.Element {
  const { nameOf, go } = usePreview();
  const name = nameOf(category, slug);
  const open = onClick ?? (() => go.entity(category, slug));
  const icon = category !== 'maps' && <RuledEntityIcon category={category} slug={slug} className={iconOnly ? 'h-10 w-10' : 'h-6 w-6'} />;
  const ring = pressed ? ' ring-2 ring-sky-400' : '';
  if (iconOnly && icon) {
    return (
      <IconButton
        aria-pressed={pressed}
        onClick={open}
        tooltip={
          <>
            <span className="block">{name}</span>
            {detail && <span className="block whitespace-pre-line text-xs text-slate-400">{detail}</span>}
          </>
        }
        className={`rounded-lg border p-0.5 transition hover:border-sky-400 ${ENTITY_TONES[tone]}${ring}`}
      >
        {icon}
      </IconButton>
    );
  }
  const chip = `inline-flex items-center gap-1.5 rounded-lg border px-1.5 py-0.5 text-left text-xs font-medium text-slate-100 ${ENTITY_TONES[tone]}`;
  if (onClick === null) {
    return (
      <span className={chip}>
        {icon}
        <span>{name}</span>
      </span>
    );
  }
  return (
    <button type="button" aria-pressed={pressed} onClick={open} className={`${chip} transition hover:border-sky-400${ring}`}>
      {icon}
      <span>{name}</span>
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
    const category = categoryLabel(t, restriction.category);
    switch (restriction.kind) {
      case 'blacklist':
        return t('studio.rule.blacklist', { category, name: nameOf(restriction.category, restriction.slug) });
      case 'whitelist':
        return t('studio.rule.whitelist', { category });
      case 'rarity':
        return t('studio.rule.rarity', { category, rarity: t(`studio.rarity.${restriction.rarity}`) });
    }
  };
}

/** The rules one file sets, as written: what it bans, permits and limits, with its exceptions. */
export function AuthoredRules({ rules }: { rules: ScopeRules }): React.JSX.Element {
  const { t } = useI18n();
  const { nameOf } = usePreview();
  const targetLabel = useTargetLabel();
  const limitLabel = useLimitLabel();
  const separator = t('common.listSeparator');
  const exceptions = (category: RuledCategory | undefined, list: readonly RuleException[]) =>
    list.length > 0 && (
      <span className="text-xs text-emerald-300">
        {t('manage.combo.exceptions', {
          targets: list
            .map((exception) => (exception.slug && category ? `${nameOf(category, exception.slug)} (${targetLabel(exception)})` : targetLabel(exception)))
            .join(separator),
        })}
      </span>
    );
  const { teamConstraints: limits } = rules;
  const limitRows: [string, number][] = [
    ...(limits?.maxPerkRepetition !== undefined ? [[limitLabel('max_perk_repetition'), limits.maxPerkRepetition] as [string, number]] : []),
    ...Object.entries(limits?.perkRepetitionOverrides ?? {}).map(([perk, value]): [string, number] => [limitLabel('perk_repetition', perk), value]),
    ...Object.entries(limits?.itemTypeCaps ?? {}).map(([type, value]): [string, number] => [limitLabel('item_type_cap', type), value]),
  ];
  const blocks = Object.entries(rules.rules) as [Exclude<RuledCategory, 'maps'>, NonNullable<ScopeRules['rules'][Exclude<RuledCategory, 'maps'>]>][];
  const combos = (['survivorCombos', 'survivorTeamCombos', 'killerCombos'] as const).flatMap((kind) => rules[kind].map((combo) => ({ kind, ...combo })));
  if (blocks.length + combos.length + limitRows.length === 0) {
    return <p className="text-xs text-slate-400">{t('studio.noOwnRules')}</p>;
  }
  return (
    <dl className="space-y-3 text-xs">
      {blocks.map(([category, block]) => (
        <div key={category} className="space-y-1.5">
          <dt className="font-semibold text-slate-300">{categoryLabel(t, category)}</dt>
          {block.list === 'whitelist' && (
            <dd className="space-y-1">
              <p className="text-xs text-slate-400">{t('studio.onlyThese', { count: block.whitelist.length })}</p>
              <div className="flex flex-wrap gap-1">
                {block.whitelist.map((slug) => (
                  <EntityChip key={slug} category={category} slug={slug} tone="allowed" />
                ))}
              </div>
              {exceptions(category, block.whitelistExceptions)}
            </dd>
          )}
          {block.blacklist.length > 0 && (
            <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {block.blacklist.map((entry) => (
                <span key={entry.slug} className="inline-flex flex-wrap items-center gap-1">
                  <EntityChip category={category} slug={entry.slug} tone="banned" />
                  {exceptions(undefined, entry.except)}
                </span>
              ))}
            </dd>
          )}
          {block.banRarities.map(({ rarity, except }) => (
            <dd key={rarity} className="flex flex-wrap items-center gap-1.5">
              <span className="rounded border border-rose-500/40 bg-rose-950/40 px-1.5 py-0.5 text-rose-200">
                {t('studio.rarityBanned', { rarity: t(`studio.rarity.${rarity}`) })}
              </span>
              {exceptions(category, except)}
            </dd>
          ))}
        </div>
      ))}
      {combos.length > 0 && (
        <div className="space-y-1.5">
          <dt className="font-semibold text-slate-300">{t('manage.section.combos')}</dt>
          {combos.map(({ kind, perks, except }) => (
            <dd key={`${kind}-${perks.join('+')}`} className="flex flex-wrap items-center gap-1.5">
              <ComboChips kind={kind} perks={perks} tone="banned" />
              <span className="text-xs text-slate-400">{comboLabel(t, kind)}</span>
              {exceptions(undefined, except)}
            </dd>
          ))}
        </div>
      )}
      {limitRows.length > 0 && (
        <div className="space-y-1">
          <dt className="font-semibold text-slate-300">{t('studio.teamLimits')}</dt>
          {limitRows.map(([label, value]) => (
            <dd key={label} className="text-slate-300">
              {label}: <strong className="text-slate-100">{value}</strong>
            </dd>
          ))}
        </div>
      )}
    </dl>
  );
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
