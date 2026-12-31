import React from 'react';
import { getCatalog, resolveEntityName, type ItemType } from '@rbd/catalog';
import {
  comboKey,
  type EffectiveKillerConstraints,
  type EffectiveRequirement,
  type EffectiveTeamConstraints,
  type LimitChange,
  type RequirementDelta,
  type RuleCategory,
} from '@rbd/core';
import { Ban, CheckCircle2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { ITEM_TYPE_ICON_SLUGS } from '../lib/entityOrder';
import { RULE_CATEGORY_INFO, resolveRuleEntity } from '../lib/ruleCategories';
import { ColorBadge } from './ColorBadge';
import { EntityIcon } from './EntityIcon';

const TEAM_SIZE = 4;

/** What a group changes about the limits and requirements. */
export interface ConstraintChanges {
  name: string;
  color?: string;
  /** By YAML path, see `LimitChange`. */
  limits: ReadonlyMap<string, LimitChange>;
  requirements: readonly RequirementDelta[];
}

/** The group behind a changed value, and the value it has in the General rules. */
function ChangeNote({ changes, before, after }: { changes: ConstraintChanges; before: string | number; after: string | number }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-slate-300">
      <ColorBadge label={changes.name} color={changes.color} />
      {t('explorer.diff.value', { group: changes.name, before, after })}
    </span>
  );
}

interface Cap {
  key: string;
  label: string;
  limit: number;
  icon?: React.ReactNode;
  /** The icon alone says what the cap is about, so the name is only for screen readers. */
  iconOnly?: boolean;
  note?: React.ReactNode;
}

function CapList({ title, caps }: { title: string; caps: Cap[] }): React.JSX.Element | null {
  const { t } = useI18n();
  if (caps.length === 0) return null;
  return (
    <div className="min-w-0">
      <h3 className="mb-1.5 text-xs font-bold text-slate-400">{title}</h3>
      <ul className="flex flex-wrap gap-1.5">
        {caps.map(({ key, label, limit, icon, iconOnly, note }) => (
          <li
            key={key}
            title={iconOnly ? label : undefined}
            className={`inline-flex max-w-full items-center gap-2 rounded-lg border px-2.5 py-1 text-sm ${
              limit === 0 ? 'border-rose-900/60 bg-rose-950/30' : 'border-slate-700 bg-slate-800/60'
            }`}
          >
            {icon}
            <span className={iconOnly ? 'sr-only' : 'min-w-0 break-words text-slate-200'}>{label}</span>
            {limit === 0 ? (
              <strong className="inline-flex items-center gap-1 text-rose-300">
                <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {t('explorer.constraints.notAllowed')}
              </strong>
            ) : (
              <strong className="whitespace-nowrap text-white">
                {t('explorer.constraints.max', { count: limit })}
              </strong>
            )}
            {note}
          </li>
        ))}
      </ul>
    </div>
  );
}

function StatMetric({
  title,
  value,
  max,
  noLimit = false,
  note,
}: {
  title: string;
  value: number;
  max: number;
  noLimit?: boolean;
  note?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div>
      <h3 className="mb-1.5 text-xs font-bold text-slate-400">{title}</h3>
      <p className="flex flex-wrap items-baseline gap-x-2 text-slate-100">
        <span className="font-mono text-lg font-bold">
          {value} / {max}
        </span>
        {value === 0 ? (
          <span className="text-xs font-semibold text-rose-300">{t('explorer.constraints.notAllowed')}</span>
        ) : (
          noLimit && <span className="text-xs text-slate-400">{t('explorer.constraints.noLimit')}</span>
        )}
        {note}
      </p>
    </div>
  );
}

function RequiredList({
  category,
  requirements,
  changes,
  changesOnly,
  gameLocale,
}: {
  category: RuleCategory;
  requirements: readonly EffectiveRequirement[];
  changes?: ConstraintChanges;
  changesOnly: boolean;
  gameLocale: string;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const changeOf = (slugs: readonly string[]) => changes?.requirements.find((change) => comboKey(change.slugs) === comboKey(slugs));
  const inForce = requirements.map((entry) => ({ ...entry, change: changeOf(entry.slugs) }));
  const rows = [
    ...inForce.filter(({ change }) => change),
    ...(changes?.requirements ?? []).filter(({ after }) => after === 0).map((change) => ({ slugs: change.slugs, count: 0, change })),
    ...(changesOnly ? [] : inForce.filter(({ change }) => !change)),
  ];
  if (rows.length === 0) return null;
  const countText = (count: number) => (count === 0 ? t('explorer.diff.notRequired') : count);
  const { entityCategory, role } = RULE_CATEGORY_INFO[category];
  const isSurvivor = category.startsWith('survivor_');

  return (
    <div className="min-w-0 basis-full">
      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-sky-300">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t('explorer.constraints.required')}
      </h3>
      <ul className="flex flex-wrap gap-2">
        {rows.map(({ slugs, count, change }) => (
          <li
            key={slugs.join('|')}
            className={`inline-flex max-w-full flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1 text-sm ${
              count === 0 ? 'border-slate-700 bg-slate-800/60' : 'border-sky-500/40 bg-sky-950/25'
            }`}
          >
            {slugs.map((slug, index) => {
              const entity = resolveRuleEntity(category, slug);
              const name = entity ? resolveEntityName(entity, gameLocale) : slug;
              return (
                <React.Fragment key={slug}>
                  {index > 0 && <span className="font-bold text-slate-400">/</span>}
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <EntityIcon
                      category={entityCategory}
                      slug={slug}
                      rarity={entity && 'rarity' in entity ? entity.rarity : undefined}
                      role={role}
                      itemType={entity && 'itemType' in entity ? entity.itemType : undefined}
                      label={name}
                      alt=""
                      className="h-10 w-10 shrink-0"
                    />
                    <span className="min-w-0 break-words font-medium text-slate-100">{name}</span>
                  </span>
                </React.Fragment>
              );
            })}
            {count > 0 && (
              <strong className="whitespace-nowrap rounded bg-sky-500/20 px-1.5 py-0.5 text-xs font-bold text-sky-200">
                {isSurvivor
                  ? t('explorer.constraints.requiredSurvivors', { count })
                  : count > 1
                    ? t('explorer.constraints.requiredSlots', { count })
                    : t('explorer.constraints.requiredBadge')}
              </strong>
            )}
            {changes && change && <ChangeNote changes={changes} before={countText(change.before)} after={countText(change.after)} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface CategoryConstraintsProps {
  constraints: EffectiveTeamConstraints;
  killerConstraints?: EffectiveKillerConstraints;
  requirements?: readonly EffectiveRequirement[];
  category: RuleCategory;
  gameLocale: string;
  /** Marks what a group changes. */
  changes?: ConstraintChanges;
  /** Leaves out everything else. */
  changesOnly?: boolean;
}

/** Limits on how often something may be brought and required equipment, shown with the category that they govern. */
export function CategoryConstraints({
  constraints,
  killerConstraints,
  requirements = [],
  category,
  gameLocale,
  changes,
  changesOnly = false,
}: CategoryConstraintsProps): React.JSX.Element | null {
  const { t } = useI18n();
  const caps = (limits: Partial<Record<string, number>>, label: (key: string) => string): Cap[] =>
    Object.entries(limits).flatMap(([key, limit]) =>
      limit === undefined ? [] : [{ key, label: label(key), limit }],
    );
  const limitText = (limit: number | null, unrestricted: number) =>
    limit === null || limit >= unrestricted ? t('explorer.constraints.noLimit') : limit;
  const noteOf = (path: string, unrestricted: number): React.ReactNode => {
    const change = changes?.limits.get(path);
    return change && changes ? (
      <ChangeNote changes={changes} before={limitText(change.before, unrestricted)} after={limitText(change.after, unrestricted)} />
    ) : undefined;
  };
  /** Whether a limit is on display: always, or only if the group changes it. */
  const listed = (path: string) => !changesOnly || changes?.limits.has(path) === true;
  const markCaps = (prefix: string, list: Cap[]): Cap[] => {
    const marked = list.filter(({ key }) => listed(`${prefix}.${key}`)).map((cap) => ({ ...cap, note: noteOf(`${prefix}.${cap.key}`, TEAM_SIZE) }));
    return [...marked.filter(({ note }) => note), ...marked.filter(({ note }) => !note)];
  };

  const parts: React.ReactNode[] = [];
  if (requirements.length > 0 || (changes && changes.requirements.length > 0)) {
    parts.push(
      <RequiredList
        key="required"
        category={category}
        requirements={requirements}
        changes={changes}
        changesOnly={changesOnly}
        gameLocale={gameLocale}
      />,
    );
  }

  if (category === 'survivor_perks') {
    const {
      maxSurvivors = TEAM_SIZE,
      maxPerksPerSurvivor = 4,
      maxTotalPerks = 16,
      maxPerkRepetition,
      perkRepetitionOverrides,
    } = constraints;
    const { perks } = getCatalog();
    const perkName = (slug: string) =>
      perks[slug] ? resolveEntityName(perks[slug], gameLocale) : slug;
    if (maxSurvivors < TEAM_SIZE && listed('max_survivors')) {
      parts.push(
        <StatMetric
          key="maxSurvivors"
          title={t('explorer.constraints.maxSurvivors')}
          value={maxSurvivors}
          max={TEAM_SIZE}
          note={noteOf('max_survivors', TEAM_SIZE)}
        />,
      );
    }
    if (maxPerksPerSurvivor < 4 && listed('max_perks_per_survivor')) {
      parts.push(
        <StatMetric
          key="maxPerksPerSurvivor"
          title={t('explorer.constraints.maxPerksPerSurvivor')}
          value={maxPerksPerSurvivor}
          max={4}
          note={noteOf('max_perks_per_survivor', 4)}
        />,
      );
    }
    if (maxTotalPerks < 16 && listed('max_total_perks')) {
      parts.push(
        <StatMetric
          key="maxTotalPerks"
          title={t('explorer.constraints.maxTotalPerks')}
          value={maxTotalPerks}
          max={16}
          note={noteOf('max_total_perks', 16)}
        />,
      );
    }
    if (listed('max_perk_repetition')) {
      parts.push(
        <StatMetric
          key="maxRepetition"
          title={t('explorer.constraints.maxRepetition')}
          value={maxPerkRepetition}
          max={TEAM_SIZE}
          noLimit={maxPerkRepetition >= TEAM_SIZE}
          note={noteOf('max_perk_repetition', TEAM_SIZE)}
        />,
      );
    }
    const prefix = 'perk_repetition_overrides';
    // A limit that the group lifts is no longer among the overrides, but it is still a change to show.
    const lifted = [...(changes?.limits.values() ?? [])].flatMap(({ key, after }): [string, number][] => {
      const perk = key.startsWith(`${prefix}.`) ? key.slice(prefix.length + 1) : undefined;
      return perk !== undefined && !Object.hasOwn(perkRepetitionOverrides, perk) ? [[perk, after ?? maxPerkRepetition]] : [];
    });
    const overrides = markCaps(prefix, caps({ ...perkRepetitionOverrides, ...Object.fromEntries(lifted) }, perkName));
    if (overrides.length > 0) {
      parts.push(
        <CapList
          key="overrides"
          title={t('explorer.constraints.repetitionOverrides')}
          caps={overrides.map((cap) => ({
            ...cap,
            icon: (
              <EntityIcon
                category="perk"
                slug={cap.key}
                role="survivor"
                label={cap.label}
                alt=""
                className="h-14 w-14 shrink-0"
              />
            ),
          }))}
        />,
      );
    }
  } else if (category === 'killer_perks' && killerConstraints && killerConstraints.maxPerks < 4 && listed('killer.max_perks')) {
    parts.push(
      <StatMetric
        key="killerMaxPerks"
        title={t('explorer.constraints.killerMaxPerks')}
        value={killerConstraints.maxPerks}
        max={4}
        note={noteOf('killer.max_perks', 4)}
      />,
    );
  } else if (
    category === 'killer_power_addons' &&
    killerConstraints &&
    killerConstraints.maxPowerAddons < 2 &&
    listed('killer.max_power_addons')
  ) {
    parts.push(
      <StatMetric
        key="killerMaxAddons"
        title={t('explorer.constraints.killerMaxAddons')}
        value={killerConstraints.maxPowerAddons}
        max={2}
        note={noteOf('killer.max_power_addons', 2)}
      />,
    );
  } else if (category === 'survivor_items' && Object.keys(constraints.itemTypeCaps).some((type) => listed(`item_type_caps.${type}`))) {
    const { items } = getCatalog();
    parts.push(
      <CapList
        key="itemCaps"
        title={t('explorer.constraints.itemCaps')}
        caps={markCaps('item_type_caps', caps(constraints.itemTypeCaps, (type) => t(`explorer.itemType.${type}`))).map(
          (cap) => {
            const itemType = cap.key as ItemType;
            const slug = ITEM_TYPE_ICON_SLUGS[itemType] ?? cap.key;
            return {
              ...cap,
              iconOnly: true,
              icon: (
                <EntityIcon
                  category="item"
                  slug={slug}
                  rarity={items[slug]?.rarity}
                  itemType={itemType}
                  label={cap.label}
                  alt=""
                  className="h-14 w-14 shrink-0"
                />
              ),
            };
          },
        )}
      />,
    );
  }

  if (parts.length === 0) return null;

  return (
    <div className="mb-4 flex flex-wrap gap-x-8 gap-y-4 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 sm:p-4">
      {parts}
    </div>
  );
}
