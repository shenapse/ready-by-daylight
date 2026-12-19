import { resolveLocalizedText } from '@rbd/catalog';
import type { LocalizedText } from '@rbd/catalog';
import type {
  ComboChange,
  PoolCategory,
  RuleCategory,
  RulesetDiff,
  ScopeDiff,
  StatusChange,
  ValueChange,
} from '@rbd/core';
import { type CatalogSection, entityName } from './names.js';

export const CATEGORIES: Record<RuleCategory | 'maps', { label: string; section: CatalogSection }> = {
  survivor_perks: { label: 'Survivor perks', section: 'perks' },
  killer_perks: { label: 'Killer perks', section: 'perks' },
  survivor_items: { label: 'Items', section: 'items' },
  survivor_item_addons: { label: 'Item add-ons', section: 'itemAddons' },
  killer_power_addons: { label: 'Power add-ons', section: 'powerAddons' },
  survivor_offerings: { label: 'Survivor offerings', section: 'offerings' },
  killer_offerings: { label: 'Killer offerings', section: 'offerings' },
  maps: { label: 'Maps', section: 'maps' },
};

const POOL_SECTIONS: Record<PoolCategory, CatalogSection[]> = {
  killers: ['killers'],
  perks: ['perks'],
  items: ['items'],
  addons: ['itemAddons', 'powerAddons'],
  offerings: ['offerings'],
  maps: ['maps'],
};

/**
 * Summarizes a diff as plain text. Only entity names are localized. Changes every killer inherits
 * are listed once under "General", and killers with the same changes share a section.
 */
export function formatRulesetDiff(diff: RulesetDiff, locale = 'en'): string {
  if (!diff.hasChanges) return 'No changes.';
  const text = (value: LocalizedText | undefined): string => resolveLocalizedText(value, locale) || '(none)';
  const names = (slugs: string[], ...sections: CatalogSection[]): string =>
    slugs.map((slug) => entityName(slug, locale, ...sections)).join(', ');
  const arrow = <T>(label: string, change: ValueChange<T> | undefined, show: (value: T | undefined) => string) =>
    change ? [`${label}: ${show(change.before)} -> ${show(change.after)}`] : [];
  const plain = (value: string | number | boolean | undefined): string => String(value ?? '(none)');
  const listed = (label: string, value: string): string[] => (value ? [`${label}: ${value}`] : []);

  const status = (key: RuleCategory | 'maps', change: StatusChange | undefined): string[] => {
    if (!change) return [];
    const { label, section } = CATEGORIES[key];
    return [
      ...listed(`${label} now allowed`, names(change.nowAllowed, section)),
      ...listed(`${label} now banned`, names(change.nowBanned, section)),
      ...listed(`${label} now out of pool`, names(change.nowOutOfPool, section)),
    ];
  };
  const combos = (label: string, change: ComboChange | undefined): string[] => {
    const show = (list: string[][]): string =>
      list.map((combo) => combo.map((slug) => entityName(slug, locale, 'perks')).join(' + ')).join('; ');
    return change
      ? [...listed(`${label} added`, show(change.added)), ...listed(`${label} removed`, show(change.removed))]
      : [];
  };
  const scope = (change: ScopeDiff): string[] => [
    ...(Object.keys(change.rules) as RuleCategory[]).flatMap((key) => status(key, change.rules[key])),
    ...combos('Survivor combo bans', change.survivorCombos),
    ...combos('Survivor team combo bans', change.survivorTeamCombos),
    ...combos('Killer combo bans', change.killerCombos),
    ...change.constraints.flatMap((limit) =>
      arrow(limit.key, limit, (value) => (value === undefined ? 'no limit' : String(value))),
    ),
  ];

  const { metadata, pool, general, tiers } = diff;
  const generalLines = scope(general);
  const inherited = new Set(generalLines);

  const killersByLines = new Map<string, string[]>();
  for (const killer of diff.killers) {
    const lines = [
      ...(killer.tier
        ? [`Tier: ${killer.tier.fromTier ?? '(none)'} -> ${killer.tier.toTier ?? '(none)'}`]
        : []),
      ...(killer.availability ? [`Status: ${killer.availability.from} -> ${killer.availability.to}`] : []),
      ...arrow('Anti-facecamp permitted', killer.antiFacecampPermitted, plain),
      ...arrow('Notes', killer.notes, text),
      ...status('maps', killer.maps),
      ...scope(killer),
    ].filter((line) => !inherited.has(line));
    if (lines.length === 0) continue;
    const key = lines.join('\n');
    const name = entityName(killer.killerSlug, locale, 'killers');
    killersByLines.set(key, [...(killersByLines.get(key) ?? []), name]);
  }

  const sections: [string, string[]][] = [
    [
      'Ruleset',
      [
        ...arrow('Name', metadata.name, text),
        ...arrow('Description', metadata.description, text),
        ...arrow('Version', metadata.version, plain),
        ...arrow('Visibility', metadata.visibility, (value) => JSON.stringify(value)),
      ],
    ],
    [
      'Content pool',
      [
        ...arrow('Until chapter', pool.untilChapter, plain),
        ...arrow('Until date', pool.untilDate, plain),
        ...listed('Chapters excluded', names(pool.excludeChapters?.added ?? [], 'chapters')),
        ...listed('Chapters no longer excluded', names(pool.excludeChapters?.removed ?? [], 'chapters')),
        ...(Object.keys(pool.outOfPool) as PoolCategory[]).flatMap((key) => [
          ...listed(`Removed ${key}`, names(pool.outOfPool[key]!.added, ...POOL_SECTIONS[key])),
          ...listed(`Returned ${key}`, names(pool.outOfPool[key]!.removed, ...POOL_SECTIONS[key])),
        ]),
      ],
    ],
    ['General', [...arrow('Notes', general.notes, text), ...generalLines]],
    [
      'Tiers',
      [
        ...listed('Added', tiers.added.join(', ')),
        ...listed('Removed', tiers.removed.join(', ')),
        ...tiers.changed.flatMap((tier) => [
          ...arrow(`${tier.slug} name`, tier.name, text),
          ...arrow(`${tier.slug} color`, tier.color, plain),
          ...arrow(`${tier.slug} notes`, tier.notes, text),
        ]),
      ],
    ],
    ...[...killersByLines].map(([lines, killers]): [string, string[]] => [
      killers.join(', '),
      lines.split('\n'),
    ]),
  ];
  return sections
    .filter(([, lines]) => lines.length > 0)
    .map(([title, lines]) => `${title}\n${lines.map((line) => `  - ${line}`).join('\n')}`)
    .join('\n\n');
}
