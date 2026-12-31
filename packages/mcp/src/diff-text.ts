import { resolveLocalizedText } from '@rbd/catalog';
import type { LocalizedText } from '@rbd/catalog';
import type {
  ComboChange,
  PoolCategory,
  PublicationReview,
  RestrictionCheck,
  ReviewEntry,
  RuleCategory,
  RulesetDiff,
  ScopeDiff,
  StatusChange,
  ValueChange,
} from '@rbd/core';
import { describeCheck, groupChangeLabel } from '@rbd/core';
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
  const requirements = (key: RuleCategory, change: NonNullable<ScopeDiff['requirements']>[RuleCategory]): string[] => {
    if (!change) return [];
    const { label, section } = CATEGORIES[key];
    const show = (slugs: string[], count: number) =>
      `${slugs.map((s) => entityName(s, locale, section)).join(' / ')}${count > 1 || key.startsWith('survivor_') ? ` x${count}` : ''}`;
    return [
      ...listed(`${label} newly required`, change.added.map((r) => show(r.slugs, r.count)).join('; ')),
      ...listed(`${label} no longer required`, change.removed.map((r) => show(r.slugs, r.count)).join('; ')),
      ...listed(
        `${label} required count changed`,
        change.changed.map((r) => `${r.slugs.map((s) => entityName(s, locale, section)).join(' / ')} ${r.before} -> ${r.after}`).join('; '),
      ),
    ];
  };
  const scope = (change: ScopeDiff): string[] => [
    ...(Object.keys(change.rules) as RuleCategory[]).flatMap((key) => status(key, change.rules[key])),
    ...(Object.keys(change.requirements ?? {}) as RuleCategory[]).flatMap((key) =>
      requirements(key, change.requirements?.[key]),
    ),
    ...combos('Survivor combo bans', change.survivorCombos),
    ...combos('Survivor team combo bans', change.survivorTeamCombos),
    ...combos('Killer combo bans', change.killerCombos),
    ...change.constraints.flatMap((limit) =>
      arrow(limit.key, limit, (value) => (value === undefined ? 'no limit' : String(value))),
    ),
  ];

  const { metadata, pool, general, groups } = diff;
  const generalLines = scope(general);
  const inherited = new Set(generalLines);

  const killersByLines = new Map<string, string[]>();
  for (const killer of diff.killers) {
    const lines = [
      ...(killer.groups ? [`Groups: ${groupChangeLabel(killer.groups)}`] : []),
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
      'Groups',
      [
        ...listed('Added', groups.added.join(', ')),
        ...listed('Removed', groups.removed.join(', ')),
        ...groups.changed.flatMap((group) => [
          ...arrow(`${group.slug} name`, group.name, text),
          ...arrow(`${group.slug} color`, group.color, plain),
          ...arrow(`${group.slug} notes`, group.notes, text),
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

/** One line per restriction that applies to an entity, e.g. `exempt: general.yaml survivor.perks.blacklist (group s-tier)`. */
export function formatCheck(check: RestrictionCheck): string {
  const target = check.exception
    ? ` (exception for ${check.exception.killer ? `killer ${check.exception.killer}` : check.exception.group ? `group ${check.exception.group}` : 'everyone'}${check.exception.reason ? `: ${check.exception.reason}` : ''})`
    : '';
  const reason = check.reason && check.outcome !== 'exempt' ? ` - ${check.reason}` : '';
  return `${check.outcome}: ${describeCheck(check)}${check.rarity ? ` [${check.rarity}]` : ''}${target}${reason}`;
}

export interface ReviewTextOptions {
  /** What the review compares with, when that is not the live version. */
  baseline?: string;
  /** `false` leaves out the token that acknowledges the review, for readers who must not publish. */
  acknowledgementToken?: boolean;
}

/** Rulings for single killers that say the same, and are in the same state, on one line. */
function groupStates(rulings: NonNullable<PublicationReview['hotfixRulings']>) {
  const groups = new Map<string, (typeof rulings)[number] & { killers: string[] }>();
  for (const ruling of rulings) {
    const { category, slug, killer, verdict, dormant, transition, normal } = ruling;
    const key = JSON.stringify([category, slug, verdict, dormant, transition, normal, killer === undefined]);
    const group = groups.get(key) ?? { ...ruling, killers: [] };
    if (killer !== undefined) group.killers.push(killer);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * The publication review as plain text: newly allowed content first, since publishing it needs an
 * acknowledgement, then what becomes prohibited and how exceptions and inclusions changed.
 */
export function formatPublicationReview(
  review: PublicationReview,
  locale = 'en',
  { baseline: comparedWith, acknowledgementToken = true }: ReviewTextOptions = {},
): string {
  const section = (key: ReviewEntry['category']): CatalogSection[] =>
    key === 'killers' ? ['killers'] : key === 'maps' ? ['maps'] : [CATEGORIES[key].section];
  const entry = ({ category, slug, from, to, killers, baseline, causes, origin }: ReviewEntry): string[] => {
    const label = category === 'killers' ? 'Killer' : CATEGORIES[category].label;
    const where = [
      ...(killers.length > 0 ? [`against ${killers.map((killer) => entityName(killer, locale, 'killers')).join(', ')}`] : []),
      ...(baseline ? ['without an opponent'] : []),
    ].join('; ');
    return [
      `${label}: ${entityName(slug, locale, ...section(category))} [${slug}] ${from} -> ${to}${where ? ` (${where})` : ''}${origin === 'hotfix' ? ' by a hotfix ruling' : ''}`,
      ...causes.map((cause) => `    ${cause}`),
    ];
  };
  const lines: string[] = [];
  const block = (title: string, body: string[]) => {
    if (body.length > 0) lines.push(title, ...body.map((line) => (line.startsWith('    ') ? line : `  - ${line}`)), '');
  };
  lines.push(
    review.firstPublication
      ? 'First publication: only content allowed through exceptions and pool inclusions is listed.'
      : `Compared with the ${comparedWith === undefined ? 'live version' : 'baseline'}${review.previous?.version ? ` ${review.previous.version}` : ''}${review.previous?.hotfixActive ? ' and its hotfix' : ''}${comparedWith === undefined ? '' : `: ${comparedWith}`}.`,
    '',
  );
  block(`Newly allowed (${review.newlyAllowed.length})`, review.newlyAllowed.flatMap(entry));
  block(
    `Newly allowed by the files, while a hotfix still decides the outcome (${(review.relaxedByFiles ?? []).length})`,
    (review.relaxedByFiles ?? []).flatMap(entry),
  );
  const COMBO_LABELS = { survivor: 'Survivor combination', survivor_team: 'Survivor team combination', killer: 'Killer combination' } as const;
  const combo = ({ kind, perks, killers, baseline, causes }: PublicationReview['relaxedCombos'][number]): string[] => {
    const where = [
      ...(killers.length > 0 ? [`against ${killers.map((killer) => entityName(killer, locale, 'killers')).join(', ')}`] : []),
      ...(baseline ? ['without an opponent'] : []),
    ].join('; ');
    return [
      `${COMBO_LABELS[kind]}: ${perks.map((perk) => entityName(perk, locale, 'perks')).join(' + ')} [${perks.join('+')}] ban lifted${where ? ` (${where})` : ''}`,
      ...causes.map((cause) => `    ${cause}`),
    ];
  };
  block(
    `Restrictions relaxed: combination bans lifted (${review.relaxedCombos.length}); each perk still follows its own rules`,
    review.relaxedCombos.flatMap(combo),
  );
  const LIMIT_LABELS = {
    max_survivors: 'Max Survivors per team',
    max_perks_per_survivor: 'Max perks per Survivor',
    max_total_perks: 'Max total perks per Survivor team',
    max_perk_repetition: 'Copies of one perk per team',
    perk_repetition: 'Copies per team of',
    item_type_cap: 'Items per team of type',
    killer_max_perks: 'Max Killer perks',
    killer_max_power_addons: 'Max Killer power add-ons',
  } as const;
  const limitValue = (value: number | null) => (value === null ? 'no limit' : String(value));
  const limit = ({ limit: kind, key, from, to, killers, baseline, causes }: PublicationReview['relaxedLimits'][number]): string[] => {
    const where = [
      ...(killers.length > 0 ? [`against ${killers.map((killer) => entityName(killer, locale, 'killers')).join(', ')}`] : []),
      ...(baseline ? ['without an opponent'] : []),
    ].join('; ');
    const subject = key === undefined ? '' : kind === 'perk_repetition' ? ` ${entityName(key, locale, 'perks')} [${key}]` : ` ${key}`;
    return [
      `${LIMIT_LABELS[kind]}${subject}: ${limitValue(from)} -> ${limitValue(to)}${where ? ` (${where})` : ''}`,
      ...causes.map((cause) => `    ${cause}`),
    ];
  };
  block(`Restrictions relaxed: team limits loosened (${review.relaxedLimits.length})`, review.relaxedLimits.flatMap(limit));
  const formatReq = ({
    category,
    slugs,
    from,
    to,
    killers,
    baseline,
    causes,
  }: NonNullable<PublicationReview['relaxedRequirements']>[number]): string[] => {
    const { label, section: catSection } = CATEGORIES[category];
    const where = [
      ...(killers.length > 0 ? [`against ${killers.map((killer) => entityName(killer, locale, 'killers')).join(', ')}`] : []),
      ...(baseline ? ['without an opponent'] : []),
    ].join('; ');
    const namesText = slugs.map((s) => entityName(s, locale, catSection)).join(' / ');
    const countValue = (v: number | null) => (v === null ? 'not required' : `x${v}`);
    return [
      `${label} requirement: ${namesText} [${slugs.join('/')}] ${countValue(from)} -> ${countValue(to)}${where ? ` (${where})` : ''}`,
      ...causes.map((cause) => `    ${cause}`),
    ];
  };
  const relaxedReqs = review.relaxedRequirements ?? [];
  block(`Restrictions relaxed: equipment requirements lifted or lowered (${relaxedReqs.length})`, relaxedReqs.flatMap(formatReq));
  const addedReqs = review.newlyRequired ?? [];
  block(`Equipment requirements added (${addedReqs.length})`, addedReqs.flatMap(formatReq));
  block(
    `Combination bans added (${review.newlyBannedCombos.length})`,
    review.newlyBannedCombos.flatMap((entry) => combo(entry).map((line, index) => (index === 0 ? line.replace(' ban lifted', ' banned') : line))),
  );
  block(`Newly prohibited (${review.newlyProhibited.length})`, review.newlyProhibited.flatMap(entry));
  const exception = (e: PublicationReview['exceptions']['added'][number]) =>
    `${e.file} ${e.restriction}${e.slug && !e.restriction.endsWith(e.slug) ? ` ${e.slug}` : ''}${e.killer ? ` for killer ${e.killer}` : ''}${e.group ? ` for group ${e.group}` : ''}`;
  block('Exceptions added', review.exceptions.added.map(exception));
  block('Exceptions removed', review.exceptions.removed.map(exception));
  block('Pool inclusions added', review.poolInclusions.added.map(({ category, slug }) => `${category}: ${slug}`));
  block('Pool inclusions removed', review.poolInclusions.removed.map(({ category, slug }) => `${category}: ${slug}`));
  block(
    'Group changes',
    review.groupChanges.map(
      (move) =>
        `${entityName(move.killerSlug, locale, 'killers')}: ${groupChangeLabel(move)} (${move.newlyAllowed} newly allowed, ${move.newlyProhibited} newly prohibited${move.relaxedRestrictions > 0 ? `, ${move.relaxedRestrictions} restrictions relaxed` : ''})`,
    ),
  );
  block(
    'Temporary rulings that stay in force until an organizer withdraws them on the website',
    groupStates(review.hotfixRulings ?? []).map(({ category, slug, killers, verdict, dormant, transition, normal }) => {
      const name = category === 'maps' ? entityName(slug, locale, 'maps') : entityName(slug, locale, CATEGORIES[category].section);
      const state = dormant ? `dormant${transition ? ' from now on' : ''}: the killer is not playable` : transition ? 'in force again' : 'in force';
      const files = { matches: 'the files say the same', differs: 'the files say otherwise', mixed: 'the files say otherwise for some killers', none: 'no killer meets it now' }[normal];
      return `${name} [${slug}] ${verdict} against ${killers.length > 0 ? killers.map((killer) => entityName(killer, locale, 'killers')).join(', ') : 'every killer'} (${state}; ${files})`;
    }),
  );
  block(
    'Killers that the hotfix disables until an organizer withdraws it on the website',
    (review.hotfixKillers ?? []).map(({ killer, dormant, normal }) =>
      `${entityName(killer, locale, 'killers')} [${killer}] (${dormant ? 'out of the pool anyway' : normal === 'matches' ? 'the files disable it too' : 'the files allow it'})`,
    ),
  );
  block('Hotfix bans withdrawn', review.withdrawnHotfixBans);
  block('Warnings', review.warnings.map((warning) => `${warning.file}${warning.line ? `:${warning.line}` : ''} ${warning.message}`));
  lines.push(
    review.acknowledgement.required
      ? `Publishing needs an acknowledgement of the newly allowed list and relaxed restrictions${acknowledgementToken ? `: ${review.acknowledgement.token}` : ', which the organizer gives when publishing.'}`
      : 'Nothing becomes allowed and no restriction is relaxed; no acknowledgement is needed.',
  );
  return lines.join('\n');
}
