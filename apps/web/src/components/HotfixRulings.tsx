import React, { useMemo } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  type AnyRuleset,
  type DisabledKiller,
  disabledKillerEntries,
  groupRulings,
  type HotfixGroup,
  type HotfixKillerState,
  type HotfixOverlay,
  type HotfixRuling,
  hotfixRulings,
  type HotfixRulingState,
  MAX_NAMED_KILLERS,
} from '@rbd/core';
import { Moon } from 'lucide-react';
import { useI18n } from '../i18n';
import { useApp } from '../lib/context';
import { sortKillerSlugs } from '../lib/entityOrder';
import type { HotfixSubject } from '../lib/hotfixDraft';
import { FoldedList, KillerText } from './Folded';
import { SubjectIcon } from './RuledIcon';
import { Badge } from './ui';

function entityLabel(subject: HotfixSubject, slug: string, locale: string): string {
  const { killers, maps, perks, items, itemAddons, powerAddons, offerings } = getCatalog();
  const entities = {
    killers,
    maps,
    survivor_perks: perks,
    killer_perks: perks,
    survivor_items: items,
    survivor_item_addons: itemAddons,
    killer_power_addons: powerAddons,
    survivor_offerings: offerings,
    killer_offerings: offerings,
  }[subject];
  const entity = entities[slug];
  return entity ? resolveEntityName(entity, locale) : slug;
}

export function useHotfixText() {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  return useMemo(() => {
    const subject = (name: HotfixSubject) => t(name === 'killers' || name === 'maps' ? `review.category.${name}` : `explorer.category.${name}`);
    const entity = (name: HotfixSubject, slug: string) => entityLabel(name, slug, gameLocale);
    /** The killer that a power add-on belongs to. */
    const owner = (name: HotfixSubject, slug: string) => {
      const killer = name === 'killer_power_addons' ? getCatalog().powerAddons[slug]?.killerSlug : undefined;
      return killer === undefined ? undefined : entity('killers', killer);
    };
    const list = (names: readonly string[]) => names.join(t('common.listSeparator'));
    const killers = (slugs: readonly string[]) => list(sortKillerSlugs(slugs, gameLocale).map((slug) => entity('killers', slug)));
    /** For labels, which cannot unfold: the names while they are few, else how many. */
    const killerCount = (slugs: readonly string[]) => (slugs.length > MAX_NAMED_KILLERS ? t('studio.killerCount', { count: slugs.length }) : killers(slugs));
    const scope = (ruling: Pick<HotfixRuling, 'category' | 'killer'>) =>
      ruling.killer !== undefined
        ? t('hotfix.scope.killer', { killer: entity('killers', ruling.killer) })
        : ruling.category === 'killer_power_addons'
          ? null
          : t('hotfix.scope.all');
    const sortKillers = <T extends { killer: string }>(entries: readonly T[]): T[] =>
      sortKillerSlugs(entries.map(({ killer }) => killer), gameLocale).map((slug) => entries.find(({ killer }) => killer === slug)!);
    return { subject, entity, owner, list, killers, killerCount, sortKillers, scope };
  }, [t, gameLocale]);
}

export const VERDICT_TONE = { allowed: 'good', banned: 'bad' } as const;

type ShownRuling = HotfixRuling & Partial<HotfixRulingState>;

/** The temporary rulings of a version, in words: for players, and wherever a version is summed up. */
export function HotfixRulingList({ rulings }: { rulings: readonly ShownRuling[] }): React.JSX.Element {
  return (
    <FoldedList items={groupRulings(rulings)} className="space-y-1.5 text-xs">
      {(group) => (
        <li key={group.key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <RulingTitle ruling={group} />
          <GroupState rulings={group.rulings} />
          {group.reason && <span className="basis-full wrap-anywhere text-slate-300">{group.reason}</span>}
        </li>
      )}
    </FoldedList>
  );
}

/** The verdict, the entity and whom the ruling is for. */
export function RulingTitle({ ruling }: { ruling: Pick<HotfixGroup, 'category' | 'slug' | 'verdict' | 'killers'> }): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const text = useHotfixText();
  const { category, slug, verdict, killers } = ruling;
  const name = text.entity(category, slug);
  const scope = text.owner(category, slug) ?? (killers ? null : text.scope({ category }));
  return (
    <>
      <Badge tone={VERDICT_TONE[verdict]}>{t(`hotfix.verdict.${verdict}`)}</Badge>
      <SubjectIcon category={category} slug={slug} label={name} className="h-5 w-5" />
      <span className="font-semibold">{name}</span>
      <span className="text-slate-400">
        {text.subject(category)}
        {scope && ` · ${scope}`}
      </span>
      {killers && <KillerText killers={killers} locale={gameLocale} text={(killer) => t('hotfix.scope.killer', { killer })} className="text-slate-400" />}
    </>
  );
}

/** The killers that a hotfix disables, from the stored form and from the one for players. */
export const killerBansOf = (hotfix: NonNullable<AnyRuleset['hotfix']>): DisabledKiller[] =>
  'killerBans' in hotfix ? (hotfix.killerBans ?? []) : disabledKillerEntries(hotfix as HotfixOverlay);

/** The killers that a hotfix disables. `common` is a reason that is shown for all of them already. */
export function DisabledKillerList({ killers, common }: { killers: readonly (DisabledKiller & Partial<HotfixKillerState>)[]; common?: string }): React.JSX.Element {
  const { t } = useI18n();
  const text = useHotfixText();
  return (
    <FoldedList items={text.sortKillers(killers)} className="space-y-1.5 text-xs">
      {(entry) => (
        <li key={entry.killer} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge tone="bad">{t('hotfix.verdict.banned')}</Badge>
          <SubjectIcon category="killers" slug={entry.killer} label={text.entity('killers', entry.killer)} className="h-5 w-5" />
          <span className="font-semibold">{text.entity('killers', entry.killer)}</span>
          <span className="text-slate-400">{text.subject('killers')}</span>
          <RulingState ruling={entry} />
          {entry.reason && entry.reason !== common && <span className="basis-full wrap-anywhere text-slate-300">{entry.reason}</span>}
        </li>
      )}
    </FoldedList>
  );
}

/** The state of rulings that are shown as one. What holds for some of them only is told with their killers. */
export function GroupState({ rulings }: { rulings: readonly ShownRuling[] }): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const states = rulings.map(({ dormant, transition, normal }) => JSON.stringify([dormant, transition, normal]));
  if (new Set(states).size <= 1) return <RulingState ruling={rulings[0]!} />;
  const parts: [string, readonly ShownRuling[]][] = [
    ['hotfix.dormant', rulings.filter(({ dormant }) => dormant)],
    ['hotfix.transition.dormant', rulings.filter(({ transition }) => transition === 'dormant')],
    ['hotfix.transition.resumed', rulings.filter(({ transition }) => transition === 'resumed')],
    ['hotfix.normal.matches', rulings.filter(({ dormant, normal }) => !dormant && normal === 'matches')],
    ['hotfix.normal.differs', rulings.filter(({ dormant, normal }) => !dormant && normal === 'differs')],
  ];
  return (
    <>
      {parts.map(
        ([key, some]) =>
          some.length > 0 && (
            <KillerText
              key={key}
              killers={some.flatMap(({ killer }) => (killer === undefined ? [] : [killer]))}
              locale={gameLocale}
              text={(killers) => t('hotfix.stateFor', { state: t(key), killers })}
              className="text-slate-400"
            />
          ),
      )}
    </>
  );
}

/** Whether a ruling sleeps, and what it changes compared with the files. Only organizers get this. */
export function RulingState({ ruling }: { ruling: Partial<HotfixRulingState> }): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const { normal, differsFor = [], differsWithoutOpponent, overriddenFor = [] } = ruling;
  const tone = normal === 'matches' ? 'text-sky-300' : 'text-slate-400';
  return (
    <>
      {ruling.dormant && (
        <Badge>
          <Moon className="h-3 w-3" />
          {t('hotfix.dormant')}
        </Badge>
      )}
      {ruling.transition && (
        <Badge tone="info">{t(`hotfix.transition.${ruling.transition}`)}</Badge>
      )}
      {!ruling.dormant && normal && (normal !== 'mixed' || (differsFor.length === 0 && !differsWithoutOpponent)) && (
        <span className={tone}>{t(normal === 'mixed' ? 'hotfix.normal.mixedOther' : `hotfix.normal.${normal}`)}</span>
      )}
      {!ruling.dormant && normal === 'mixed' && differsFor.length > 0 && (
        <KillerText killers={differsFor} locale={gameLocale} text={(killers) => t('hotfix.normal.mixed', { killers })} className={tone} />
      )}
      {!ruling.dormant && normal === 'mixed' && differsWithoutOpponent && <span className={tone}>{t('hotfix.normal.mixedBaseline')}</span>}
      {overriddenFor.length > 0 && (
        <KillerText killers={overriddenFor} locale={gameLocale} text={(killers) => t('hotfix.overriddenFor', { killers })} className="text-slate-400" />
      )}
    </>
  );
}

/** What a live hotfix changes, in words. */
export function HotfixSummary({ hotfix }: { hotfix: HotfixOverlay }): React.JSX.Element {
  const { gameLocale } = useApp();
  const killers = disabledKillerEntries(hotfix);
  return (
    <div className="space-y-1.5 text-xs">
      <HotfixRulingList rulings={hotfixRulings(hotfix)} />
      {killers.length > 0 && <DisabledKillerList killers={killers} />}
      {hotfix.globalNotesOverride && <p>{resolveLocalizedText(hotfix.globalNotesOverride, gameLocale)}</p>}
      {/* Elsewhere, the common reason is on the entries already. */}
      {hotfix.globalNotesOverride && hotfix.reason && <p>{hotfix.reason}</p>}
    </div>
  );
}
