import {
  compareNames,
  type GameCatalog,
  getCatalog,
  type LocalizedText,
  lookupLocale,
  resolveEntityName,
  resolveLocalizedText,
} from '@rbd/catalog';
import { entityName } from './entities.js';
import { diffHotfix, type HotfixGroup, groupRulings, hotfixKey, hotfixKillerStates, hotfixRulings, isDormant, withoutDormantRulings } from './hotfix.js';
import {
  type AnyRuleset,
  type CompiledKiller,
  type CompiledRuleset,
  type EffectiveKillerConstraints,
  type EffectiveRequirement,
  type EffectiveRules,
  type EffectiveTeamConstraints,
  type HotfixRuling,
  type KillerConstraintValues,
  type PoolCategory,
  RULE_CATEGORIES,
  type RuleBlock,
  type RuleCategory,
  type RuleException,
  type ScopeRules,
  type TeamConstraintValues,
} from './types.js';
import { comboKey, compareStrings, lookup } from './util.js';
import { projectPublicRuleset } from './visibility.js';

/**
 * Who reads a rulebook. `public` follows the visibility settings, like the website. `author` holds
 * everything, hidden groups included, and is not meant to be shared.
 */
export type RulebookAudience = 'public' | 'author';

export interface ExportTextOptions {
  /** `public` by default, so that hidden rules only ever show up on request. */
  audience?: RulebookAudience;
  format?: 'discord_markdown' | 'plain_text';
  locale?: string;
  catalog?: GameCatalog;
}

/**
 * Renders a readable rulebook. A compiled ruleset is reduced to what its own visibility settings make
 * public, unless `audience` is `author`. Where other settings apply, as for a published ruleset, pass
 * the projection made with them: it is written as it is.
 */
export function exportRulesetText(
  ruleset: AnyRuleset,
  { audience = 'public', format = 'discord_markdown', locale = 'en', catalog = getCatalog() }: ExportTextOptions = {},
): string {
  const shown = audience === 'public' && ruleset.kind !== 'public' ? projectPublicRuleset(ruleset) : ruleset;
  return new RulebookWriter(shown, catalog, locale, format === 'discord_markdown').write();
}

interface Labels {
  separator: string;
  colon: string;
  pool: string;
  until: string;
  untilDate: string;
  excludedChapters: string;
  unavailable: string;
  generalRules: string;
  groupKillers: string;
  groups: string;
  killers: string;
  disabledKillers: string;
  maps: string;
  mapsNotPlayed: string;
  mapsInPool: string;
  antiFacecamp: string;
  noChanges: string;
  hotfix: string;
  rulings: string;
  rulingsNote: string;
  everyKiller: string;
  ruled: Record<HotfixRuling['verdict'], string>;
  hotfixChanges: {
    withdrawn: (verdict: string) => string;
    reason: string;
    killerRestored: string;
    notes: string;
    more: (count: number) => string;
  };
  maxSurvivors: string;
  maxPerksPerSurvivor: string;
  maxTotalPerks: string;
  killerMaxPerks: string;
  killerMaxPowerAddons: string;
  maxRepetition: string;
  exceptions: string;
  itemCaps: string;
  combos: string;
  teamCombos: string;
  liftedCombos: string;
  liftedRequirements: (what: string) => string;
  banned: (what: string) => string;
  allowed: (what: string) => string;
  only: (what: string) => string;
  required: (what: string) => string;
  anyOfJoiner: string;
  bannedRarities: (what: string) => string;
  /** Everything of a rarity, or only what is for one type of item. */
  everyOf: (rarity: string, itemType?: string) => string;
  exceptFor: (list: string) => string;
  against: (who: string) => string;
  /** Too many killers to name in passing. `who`: their names, where the text has to tell. */
  againstMany: (count: number, who?: string) => string;
  alsoAllowed: (what: string) => string;
  adopted: string;
  none: string;
  categories: Record<RuleCategory, string>;
  terms: Record<string, string>;
}

const EN: Labels = {
  separator: ', ',
  colon: ': ',
  pool: 'Content pool',
  until: 'Content up to and including',
  untilDate: 'Content released by',
  excludedChapters: 'Excluded chapters',
  unavailable: 'Switched off',
  generalRules: 'General rules',
  groupKillers: 'Killers',
  groups: 'Groups',
  killers: 'Killers',
  disabledKillers: 'Not playable',
  maps: 'Maps',
  mapsNotPlayed: 'Banned maps',
  mapsInPool: 'Only these maps are in the pool',
  antiFacecamp: 'Anti-facecamp mechanic permitted',
  noChanges: 'Same as the general rules.',
  hotfix: 'Emergency hotfix',
  rulings: 'Temporary rulings (Hot fix)',
  rulingsNote: 'For now, these replace what the rules below say about the use of each entry. Limits, banned combinations and requirements still apply.',
  everyKiller: 'against every Killer',
  ruled: { allowed: 'Allowed for now', banned: 'Banned for now' },
  hotfixChanges: {
    withdrawn: (verdict) => `No longer “${verdict}”`,
    reason: 'Reason updated',
    killerRestored: 'Temporary Killer ban withdrawn',
    notes: 'Temporary notes changed',
    more: (count) => `…and ${count} more`,
  },
  maxSurvivors: 'Max Survivors per team',
  maxPerksPerSurvivor: 'Max perks per Survivor',
  maxTotalPerks: 'Max total perks per Survivor team',
  killerMaxPerks: 'Max Killer perks',
  killerMaxPowerAddons: 'Max Killer power add-ons',
  maxRepetition: 'Copies of one perk per Survivor team',
  exceptions: 'exceptions',
  itemCaps: 'Items per team',
  combos: 'Banned combinations',
  teamCombos: 'Banned combinations across the team',
  liftedCombos: 'Combinations allowed again',
  liftedRequirements: (what) => `Waived required ${what}`,
  banned: (what) => `Banned ${what}`,
  allowed: (what) => `Allowed ${what}`,
  only: (what) => `Only these ${what} are allowed`,
  required: (what) => `Required ${what}`,
  anyOfJoiner: ' / ',
  bannedRarities: (what) => `Banned rarities for ${what}`,
  everyOf: (rarity, itemType) => `all ${rarity}${itemType ? ` (${itemType})` : ''}`,
  exceptFor: (list) => `except ${list}`,
  against: (who) => `against ${who}`,
  againstMany: (count, who) => `against ${count} Killers${who ? `: ${who}` : ''}`,
  alsoAllowed: (what) => `Also allowed ${what}`,
  adopted: 'Also adopted',
  none: 'none',
  categories: {
    survivor_perks: 'Survivor perks',
    killer_perks: 'Killer perks',
    survivor_items: 'items',
    survivor_item_addons: 'item add-ons',
    killer_power_addons: 'power add-ons',
    survivor_offerings: 'Survivor offerings',
    killer_offerings: 'Killer offerings',
  },
  terms: { med_kit: 'Med-Kit' },
};

const JA: Labels = {
  separator: '、',
  colon: '：',
  pool: '使用可能コンテンツ',
  until: '対象チャプター（このチャプターまで）',
  untilDate: '対象リリース日（この日まで）',
  excludedChapters: '除外チャプター',
  unavailable: '使用停止',
  generalRules: '共通ルール',
  groupKillers: 'キラー',
  groups: 'グループ',
  killers: 'キラー別ルール',
  disabledKillers: '使用不可キラー',
  maps: 'マップ',
  mapsNotPlayed: '禁止マップ',
  mapsInPool: 'プール内のマップ（以下のみ）',
  antiFacecamp: 'アンチフェイスキャンプ機能の使用を許可',
  noChanges: '共通ルールと同じです。',
  hotfix: '緊急修正',
  rulings: '一時的な裁定（Hot fix）',
  rulingsNote: '以下は当面のあいだ、下記ルールの使用可否より優先されます。数量上限・禁止コンボ・必須装備は引き続き適用されます。',
  everyKiller: '全キラー戦',
  ruled: { allowed: '一時的に許可', banned: '一時的に禁止' },
  hotfixChanges: {
    withdrawn: (verdict) => `「${verdict}」を撤回`,
    reason: '理由を更新',
    killerRestored: 'キラーの一時的な使用停止を解除',
    notes: '一時的な注意事項を変更',
    more: (count) => `ほか ${count} 件`,
  },
  maxSurvivors: 'サバイバーチームの最大人数',
  maxPerksPerSurvivor: '各サバイバーの最大パーク数',
  maxTotalPerks: 'サバイバーチーム全体の最大パーク総数',
  killerMaxPerks: 'キラーの最大パーク数',
  killerMaxPowerAddons: 'キラーの最大パワーアドオン数',
  maxRepetition: 'サバイバーチーム内の同一パーク上限',
  exceptions: '例外',
  itemCaps: 'チーム内のアイテム上限',
  combos: '禁止コンボ',
  teamCombos: 'チーム全体での禁止コンボ',
  liftedCombos: '解禁コンボ',
  liftedRequirements: (what) => `必須解除された${what}`,
  banned: (what) => `禁止${what}`,
  allowed: (what) => `許可${what}`,
  only: (what) => `使用可能な${what}（以下のみ）`,
  required: (what) => `必須${what}`,
  anyOfJoiner: ' / ',
  bannedRarities: (what) => `禁止${what}のレアリティ`,
  everyOf: (rarity, itemType) => `${rarity}すべて${itemType ? ` (${itemType})` : ''}`,
  exceptFor: (list) => `${list}を除く`,
  against: (who) => `${who}戦`,
  againstMany: (count, who) => `キラー ${count} 体との対戦${who ? `：${who}` : ''}`,
  alsoAllowed: (what) => `例外として許可される${what}`,
  adopted: '個別に追加',
  none: 'なし',
  categories: {
    survivor_perks: 'サバイバーパーク',
    killer_perks: 'キラーパーク',
    survivor_items: 'アイテム',
    survivor_item_addons: 'アイテムアドオン',
    killer_power_addons: 'パワーアドオン',
    survivor_offerings: 'サバイバーオファリング',
    killer_offerings: 'キラーオファリング',
  },
  terms: {
    med_kit: '医療キット',
    toolbox: '工具箱',
    flashlight: '懐中電灯',
    key: '鍵',
    map: '地図',
    firecracker: '爆竹',
    common: 'コモン',
    uncommon: 'アンコモン',
    rare: 'レア',
    very_rare: 'ベリーレア',
    ultra_rare: 'ウルトラレア',
    event: 'イベント',
  },
};

const LABELS: Record<string, Labels> = { en: EN, ja: JA };

/** The wording of the rulebook in a language, English when there is none. */
export const rulebookLabels = (locale: string): Labels => lookupLocale(LABELS, locale) ?? EN;

/** More killers than that are counted instead of named, or besides being named where the text has to tell. */
export const MAX_NAMED_KILLERS = 10;

/** Lines of one generated changelog, so that a large edit still fits into a version's record. */
const MAX_CHANGE_LINES = 100;

/**
 * The changelog of a version that only changes its hotfix. It is public for good, so it holds what players
 * can see: nothing about what is dormant before or after, and no reasons, which are on the rulings themselves
 * and can be edited or withdrawn there. Empty when players notice nothing.
 */
export function hotfixChangelog(
  before: CompiledRuleset | null | undefined,
  after: CompiledRuleset,
  locale = 'en',
  catalog: GameCatalog = getCatalog(),
): string {
  const labels = rulebookLabels(locale);
  const visible = (ruleset: CompiledRuleset | null | undefined) => ruleset && withoutDormantRulings(ruleset, catalog).hotfix;
  const still = new Set(hotfixRulings(after.hotfix, catalog).map(hotfixKey));
  const lines = new Map<string, Set<string>>();
  const add = (what: string, who?: string) => lines.set(what, (lines.get(what) ?? new Set()).add(who ?? ''));
  const killerName = (slug: string) => entityName(catalog, 'killer', slug, locale);
  for (const entry of diffHotfix(visible(before), visible(after), catalog)) {
    if (entry.change === 'notes') add(labels.hotfixChanges.notes);
    else if (!('category' in entry)) {
      const what = { killer_disabled: labels.ruled.banned, killer_restored: labels.hotfixChanges.killerRestored, killer_reason: labels.hotfixChanges.reason }[entry.change];
      add(`${what}${labels.colon}${killerName(entry.killer)}`);
    } else {
      const { category, slug, killer, verdict, change } = entry;
      // It only fell dormant. That its killer is away is told by the rules themselves.
      if (change === 'withdrawn' && still.has(hotfixKey(entry))) continue;
      const what = change === 'withdrawn' ? labels.hotfixChanges.withdrawn(labels.ruled[verdict]) : change === 'reason' ? labels.hotfixChanges.reason : labels.ruled[verdict];
      const kind = category === 'maps' ? labels.maps : labels.categories[category];
      add(`${what}${labels.colon}${entityName(catalog, category === 'maps' ? 'map' : category, slug, locale)} (${kind})`, killer ?? '*');
    }
  }
  const who = (killers: ReadonlySet<string>) => {
    const parts = [...(killers.has('*') ? [labels.everyKiller] : [])];
    const names = [...killers].filter((slug) => slug !== '' && slug !== '*').map(killerName);
    if (names.length > MAX_NAMED_KILLERS) parts.push(labels.againstMany(names.length));
    else if (names.length > 0) parts.push(labels.against(names.join(labels.separator)));
    return parts.length > 0 ? ` — ${parts.join(labels.separator)}` : '';
  };
  const all = [...lines].map(([what, killers]) => `- ${what}${who(killers)}`);
  const more = all.length - MAX_CHANGE_LINES;
  return [...all.slice(0, MAX_CHANGE_LINES), ...(more > 0 ? [`- ${labels.hotfixChanges.more(more)}`] : [])].join('\n');
}

type NameType = PoolCategory | 'chapters';

class RulebookWriter {
  readonly #lines: string[] = [];
  readonly #labels: Labels;

  constructor(
    private readonly ruleset: AnyRuleset,
    private readonly catalog: GameCatalog,
    private readonly locale: string,
    private readonly markdown: boolean,
  ) {
    this.#labels = rulebookLabels(locale);
  }

  write(): string {
    const { ruleset } = this;
    const title = this.#inline(this.#text(ruleset.name));
    const version = ruleset.version ? this.#inline(ruleset.version) : undefined;
    this.#heading(1, version ? `${title} (${version})` : title);
    this.#paragraph(ruleset.description);
    if (ruleset.hotfix?.reason) this.#bullet(this.#labels.hotfix, this.#inline(ruleset.hotfix.reason));
    this.#rulings();

    this.#pool();
    if (ruleset.general) {
      this.#heading(2, this.#labels.generalRules);
      this.#scope(ruleset.general);
    }
    if (ruleset.groups?.length) this.#groups(ruleset.groups);
    this.#killers();
    return `${this.#lines.join('\n').trim()}\n`;
  }

  // --- Sections --------------------------------------------------------------

  /** Only what is in force: a dormant ruling means nothing to anyone who plays by the text. */
  #rulings(): void {
    const { hotfix, killers } = this.ruleset;
    const labels = this.#labels;
    // First the killers for whom an entity has the same ruling, then the entities that share these killers.
    const groups = new Map<string, HotfixGroup[]>();
    for (const group of groupRulings((hotfix?.rulings ?? []).filter((ruling) => !isDormant(ruling, killers, this.catalog)))) {
      const key = JSON.stringify([group.verdict, group.killers && [...group.killers].sort(compareStrings), group.category, group.reason]);
      groups.set(key, [...(groups.get(key) ?? []), group]);
    }
    // A projection lists the bans that are in force already.
    const bans = this.ruleset.kind === 'public' ? (this.ruleset.hotfix?.killerBans ?? []) : hotfixKillerStates(this.ruleset).filter(({ dormant }) => !dormant);
    if (groups.size === 0 && bans.length === 0) return;
    this.#heading(2, labels.rulings);
    this.#paragraph(labels.rulingsNote);
    for (const rulings of groups.values()) {
      const { verdict, killers: against, category, reason } = rulings[0]!;
      const slugs = rulings.map(({ slug }) => slug);
      const names = category === 'maps' ? this.#names('maps', slugs) : this.#entityNames(category, slugs);
      const what = category === 'maps' ? labels.maps : labels.categories[category];
      // Players rely on this text alone, so it names every killer, however many.
      const killerNames = against && this.#names('killers', against);
      const who = !killerNames ? labels.everyKiller : against.length > MAX_NAMED_KILLERS ? labels.againstMany(against.length, killerNames) : labels.against(killerNames);
      this.#bullet(`${labels.ruled[verdict]} (${who}, ${what})`, `${names}${reason ? ` — ${this.#inline(reason)}` : ''}`);
    }
    // The common reason of older overlays is told once, at the top.
    const ownReason = ({ reason }: { reason?: string }) => (reason === hotfix?.reason ? undefined : reason);
    for (const reason of new Set(bans.map(ownReason))) {
      const names = this.#names('killers', bans.filter((ban) => ownReason(ban) === reason).map(({ killer }) => killer));
      this.#bullet(`${labels.ruled.banned} (${labels.groupKillers})`, `${names}${reason ? ` — ${this.#inline(reason)}` : ''}`);
    }
  }

  #pool(): void {
    const { pool } = this.ruleset;
    const labels = this.#labels;
    const start = this.#lines.length;
    this.#heading(2, labels.pool);
    const headingEnd = this.#lines.length;
    if (pool.untilChapter) this.#bullet(labels.until, this.#names('chapters', [pool.untilChapter]));
    if (pool.untilDate) this.#bullet(labels.untilDate, pool.untilDate);
    this.#list(labels.excludedChapters, this.#nameList('chapters', pool.excludeChapters));
    const { disabled } = pool;
    this.#list(labels.unavailable, [
      ...this.#killerNames(disabled.killers),
      ...this.#nameList('perks', disabled.perks),
      ...this.#nameList('items', disabled.items),
      ...this.#nameList('addons', disabled.addons),
      ...this.#nameList('offerings', disabled.offerings),
      ...this.#nameList('maps', disabled.maps),
    ]);
    if (pool.mapList?.list === 'whitelist') {
      const out = new Set(pool.outOfPool.maps);
      this.#bullet(labels.mapsInPool, this.#names('maps', pool.mapList.slugs.filter((slug) => !out.has(slug))) || labels.none);
    }
    const { included } = pool;
    this.#list(labels.adopted, [
      ...this.#killerNames(included.killers),
      ...this.#nameList('perks', included.perks),
      ...this.#nameList('items', included.items),
      ...this.#nameList('addons', included.addons),
      ...this.#nameList('offerings', included.offerings),
      ...this.#nameList('maps', included.maps),
    ]);
    if (this.#lines.length === headingEnd) this.#lines.length = start;
  }

  #groups(groups: NonNullable<AnyRuleset['groups']>): void {
    const labels = this.#labels;
    this.#heading(2, labels.groups);
    for (const group of groups) {
      this.#heading(3, this.#inline(this.#text(group.name)));
      this.#paragraph(group.notes);
      this.#list(labels.groupKillers, this.#killerNames(group.killerSlugs));
      this.#scope({ ...group, notes: undefined });
    }
  }

  #killers(): void {
    const killers = Object.values(this.ruleset.killers);
    const playable = killers.filter((killer) => killer.status === 'allowed');
    const blocked = killers.filter((killer) => killer.status === 'banned');
    this.#heading(2, this.#labels.killers);
    this.#list(this.#labels.disabledKillers, this.#killerNames(blocked.map((killer) => killer.killerSlug)));
    const name = (killer: CompiledKiller) => this.#names('killers', [killer.killerSlug]);
    for (const killer of playable.sort((a, b) => compareNames(name(a), name(b), this.locale))) this.#killer(killer);
  }

  #killer(killer: CompiledKiller): void {
    const labels = this.#labels;
    const { baseline } = this.ruleset;
    this.#heading(3, this.#names('killers', [killer.killerSlug]));
    const start = this.#lines.length;
    this.#paragraph(killer.notes);

    const groups = this.ruleset.groups?.filter(({ slug }) => killer.groupSlugs?.includes(slug)) ?? [];
    if (groups.length > 0) {
      this.#bullet(labels.groups, groups.map((group) => this.#inline(this.#text(group.name))).join(', '));
    }
    if (killer.mapList?.list === 'blacklist') this.#bullet(labels.mapsNotPlayed, this.#names('maps', killer.maps.banned));
    else if (killer.mapsRestricted) this.#bullet(labels.maps, this.#names('maps', killer.maps.allowed) || labels.none);
    if (killer.antiFacecampPermitted) this.#lines.push(`- ${labels.antiFacecamp}`);

    this.#shorterList('killer_power_addons', killer.rules.killer_power_addons);
    this.#effectiveRequirements('killer_power_addons', undefined, killer.requirements?.killer_power_addons);
    for (const category of RULE_CATEGORIES) {
      if (category === 'killer_power_addons') continue;
      if (baseline) this.#changes(category, baseline.rules[category], killer.rules[category]);
      else this.#shorterList(category, killer.rules[category]);
      this.#effectiveRequirements(
        category,
        baseline?.requirements?.[category],
        killer.requirements?.[category],
      );
    }

    const kinds = ['survivorCombos', 'killerCombos', 'survivorTeamCombos'] as const;
    const [own, inherited] = [killer, baseline].map((scope) =>
      kinds.map((kind) => scope?.[kind].map((combo) => combo.perks) ?? []),
    ) as [string[][][], string[][][]];
    const [survivor, killerSide, team] = kinds.map((_, i) => missingCombos(own[i]!, inherited[i]!));
    this.#combos(labels.combos, [...survivor!, ...killerSide!]);
    this.#combos(labels.teamCombos, team!);
    this.#combos(
      labels.liftedCombos,
      kinds.flatMap((_, i) => missingCombos(inherited[i]!, own[i]!)),
    );
    this.#constraints(
      baseline
        ? changedLimits(baseline.teamConstraints, killer.teamConstraints)
        : effectiveTeamLimitsToPrint(killer.teamConstraints),
    );
    this.#killerConstraints(
      baseline
        ? changedKillerLimits(baseline.killerConstraints, killer.killerConstraints)
        : effectiveKillerLimitsToPrint(killer.killerConstraints),
    );
    if (this.#lines.length === start && baseline) this.#lines.push(labels.noChanges);
  }

  #scope(scope: ScopeRules): void {
    this.#paragraph(scope.notes);
    if (scope.teamConstraints) this.#constraints(scope.teamConstraints);
    if (scope.killerConstraints) this.#killerConstraints(scope.killerConstraints);
    for (const category of RULE_CATEGORIES) {
      const block = scope.rules[category];
      if (block) this.#block(category, block);
    }
    const combos = (list: ScopeRules['survivorCombos']) =>
      list.map(({ perks, except }) => `${this.#nameList('perks', perks).join(' + ')}${this.#except(except)}`);
    this.#list(this.#labels.combos, [...combos(scope.survivorCombos), ...combos(scope.killerCombos)]);
    this.#list(this.#labels.teamCombos, combos(scope.survivorTeamCombos));
  }

  // --- Rules -----------------------------------------------------------------

  #block(category: RuleCategory, block: RuleBlock): void {
    const labels = this.#labels;
    const what = labels.categories[category];
    if (block.banRarities.length > 0) {
      this.#list(
        labels.bannedRarities(what),
        block.banRarities.map(({ rarity, except }) => `${this.#term(rarity)}${this.#except(except, category)}`),
      );
    }
    if (block.list === 'whitelist') {
      const names = this.#entityNames(category, block.whitelist);
      const rarities = (block.whitelistRarities ?? []).map(({ rarity, itemType }) =>
        labels.everyOf(this.#term(rarity), itemType && this.#term(itemType)),
      );
      this.#bullet(labels.only(what), [...rarities, ...(names ? [names] : [])].join(labels.separator) || labels.none);
      this.#list(
        labels.alsoAllowed(what),
        block.whitelistExceptions.map(
          (exception) => `${this.#entityNames(category, [exception.slug!])}${this.#except([{ ...exception, slug: undefined }])}`,
        ),
      );
    } else if (block.list === 'blacklist') {
      this.#list(
        labels.banned(what),
        block.blacklist
          .map(({ slug, except }) => ({ name: this.#entityNames(category, [slug]), except }))
          .sort((a, b) => (category.endsWith('perks') ? compareNames(a.name, b.name, this.locale) : 0))
          .map(({ name, except }) => `${name}${this.#except(except)}`),
      );
    }
    if ((block.require ?? []).length > 0) {
      this.#list(
        labels.required(what),
        block.require.map(({ slugs, count, except }) => `${this.#formatRequirement(category, slugs, count)}${this.#except(except)}`),
      );
    }
  }

  #formatRequirement(category: RuleCategory, slugs: readonly string[], count: number): string {
    const type = category.endsWith('perks')
      ? 'perks'
      : category.endsWith('addons')
        ? 'addons'
        : category.endsWith('offerings')
          ? 'offerings'
          : 'items';
    const names = this.#nameList(type, slugs).join(this.#labels.anyOfJoiner);
    return count > 1 || category.startsWith('survivor_') ? `${names} ×${count}` : names;
  }

  #effectiveRequirements(
    category: RuleCategory,
    inherited: readonly EffectiveRequirement[] | undefined,
    own: readonly EffectiveRequirement[] | undefined,
  ): void {
    const baseMap = new Map((inherited ?? []).map((r) => [comboKey(r.slugs), r.count]));
    const ownMap = new Map((own ?? []).map((r) => [comboKey(r.slugs), r.count]));
    const addedOrRaised = (own ?? []).filter((r) => baseMap.get(comboKey(r.slugs)) !== r.count);
    const waived = (inherited ?? []).filter((r) => !ownMap.has(comboKey(r.slugs)));
    const what = this.#labels.categories[category];
    if (addedOrRaised.length > 0) {
      this.#list(
        this.#labels.required(what),
        addedOrRaised.map(({ slugs, count }) => this.#formatRequirement(category, slugs, count)),
      );
    }
    if (waived.length > 0) {
      this.#list(
        this.#labels.liftedRequirements(what),
        waived.map(({ slugs, count }) => this.#formatRequirement(category, slugs, count)),
      );
    }
  }

  /** " (except against The Nurse, against S Tier)" */
  #except(exceptions: readonly RuleException[], category?: RuleCategory): string {
    if (exceptions.length === 0) return '';
    const who = exceptions.map(({ killer, group, slug }) => {
      const target = killer
        ? this.#names('killers', [killer])
        : group
          ? this.#inline(this.#text(this.ruleset.groups?.find((entry) => entry.slug === group)?.name ?? group))
          : '';
      const entity = slug && category ? this.#entityNames(category, [slug]) : '';
      return [entity, target && this.#labels.against(target)].filter(Boolean).join(' ');
    });
    return ` (${this.#labels.exceptFor(who.join(this.#labels.separator))})`;
  }

  #changes(category: RuleCategory, inherited: EffectiveRules, own: EffectiveRules): void {
    const what = this.#labels.categories[category];
    const [wasAllowed, wasBanned] = [new Set(inherited.allowed), new Set(inherited.banned)];
    const nowBanned = own.banned.filter((slug) => !wasBanned.has(slug));
    const nowAllowed = own.allowed.filter((slug) => !wasAllowed.has(slug));
    if (nowBanned.length > own.allowed.length) {
      this.#bullet(this.#labels.only(what), this.#entityNames(category, own.allowed) || this.#labels.none);
      return;
    }
    this.#bullet(this.#labels.banned(what), this.#entityNames(category, nowBanned));
    this.#bullet(this.#labels.allowed(what), this.#entityNames(category, nowAllowed));
  }

  /** Lists bans or allowances, whichever needs fewer names. */
  #shorterList(category: RuleCategory, rules: EffectiveRules): void {
    const what = this.#labels.categories[category];
    if (rules.banned.length === 0) return;
    if (rules.banned.length <= rules.allowed.length) {
      this.#bullet(this.#labels.banned(what), this.#entityNames(category, rules.banned));
    } else {
      this.#bullet(this.#labels.only(what), this.#entityNames(category, rules.allowed) || this.#labels.none);
    }
  }

  #combos(label: string, combos: string[][]): void {
    this.#list(label, combos.map((perks) => this.#nameList('perks', perks).join(' + ')));
  }

  #constraints(limits: TeamConstraintValues): void {
    const labels = this.#labels;
    if (limits.maxSurvivors !== undefined) this.#bullet(labels.maxSurvivors, String(limits.maxSurvivors));
    if (limits.maxPerksPerSurvivor !== undefined) {
      this.#bullet(labels.maxPerksPerSurvivor, String(limits.maxPerksPerSurvivor));
    }
    if (limits.maxTotalPerks !== undefined) this.#bullet(labels.maxTotalPerks, String(limits.maxTotalPerks));
    const caps = (values: Record<string, number>, name: (key: string) => string) =>
      Object.entries(values).map(([key, limit]) => `${name(key)} ×${limit}`);
    const targetedExceptions = (limits.perkRepetitionExceptions ?? []).map(
      ({ slug, limit, killer, group }) => `${this.#names('perks', [slug])} ×${limit}${this.#except([{ killer, group }])}`,
    );
    const exceptions = [
      ...caps(limits.perkRepetitionOverrides, (slug) => this.#names('perks', [slug])),
      ...targetedExceptions,
    ];
    const { maxPerkRepetition } = limits;
    const note = `${labels.exceptions}${labels.colon}${exceptions.join(labels.separator)}`;
    if (maxPerkRepetition !== undefined) {
      const suffix = exceptions.length > 0 ? ` (${note})` : '';
      this.#bullet(labels.maxRepetition, `${maxPerkRepetition}${suffix}`);
    } else if (exceptions.length > 0) {
      this.#bullet(labels.maxRepetition, note);
    }
    const term = (key: string) => this.#term(key);
    this.#list(labels.itemCaps, caps(limits.itemTypeCaps as Record<string, number>, term));
  }

  #killerConstraints(limits: KillerConstraintValues | undefined): void {
    if (!limits) return;
    const labels = this.#labels;
    if (limits.maxPerks !== undefined) this.#bullet(labels.killerMaxPerks, String(limits.maxPerks));
    if (limits.maxPowerAddons !== undefined) {
      this.#bullet(labels.killerMaxPowerAddons, String(limits.maxPowerAddons));
    }
  }

  // --- Names -----------------------------------------------------------------

  #text(text: LocalizedText | undefined): string {
    return resolveLocalizedText(text, this.locale);
  }

  #term(slug: string): string {
    const fallback = slug
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
    return lookup(this.#labels.terms, slug) ?? lookup(EN.terms, slug) ?? fallback;
  }

  #nameList(type: NameType, slugs: readonly string[]): string[] {
    const records: Record<string, { slug: string; names: Record<string, string> }>[] =
      type === 'addons' ? [this.catalog.itemAddons, this.catalog.powerAddons] : [this.catalog[type]];
    return slugs.map((slug) => {
      const entity = records.map((record) => lookup(record, slug)).find(Boolean);
      return entity ? resolveEntityName(entity, this.locale) : slug;
    });
  }

  #killerNames(slugs: readonly string[]): string[] {
    return this.#nameList('killers', slugs).sort((a, b) => compareNames(a, b, this.locale));
  }

  #names(type: NameType, slugs: readonly string[]): string {
    return this.#nameList(type, slugs).join(this.#labels.separator);
  }

  #entityNames(category: RuleCategory, slugs: readonly string[]): string {
    const type = category.endsWith('perks')
      ? 'perks'
      : category.endsWith('addons')
        ? 'addons'
        : category.endsWith('offerings')
          ? 'offerings'
          : 'items';
    if (type !== 'perks') return this.#names(type, slugs);
    return this.#nameList(type, slugs)
      .sort((a, b) => compareNames(a, b, this.locale))
      .join(this.#labels.separator);
  }

  // --- Output ----------------------------------------------------------------

  #heading(level: 1 | 2 | 3, text: string): void {
    if (this.#lines.length > 0) this.#lines.push('');
    if (this.markdown) {
      this.#lines.push(`${'#'.repeat(level)} ${text}`);
    } else if (level === 3) {
      this.#lines.push(`[${text}]`);
    } else {
      this.#lines.push(text, (level === 1 ? '=' : '-').repeat(Math.max(text.length, 3)));
    }
  }

  #inline(text: string): string {
    return sanitizeInlineOrganizerText(text, this.markdown);
  }

  #paragraph(text: LocalizedText | undefined): void {
    const resolved = sanitizeBlockOrganizerText(this.#text(text), this.markdown);
    if (resolved) this.#lines.push(resolved);
  }

  /** Skipped when there is nothing to list. */
  #bullet(label: string, value: string): void {
    if (!value) return;
    const title = `${label}${this.#labels.colon.trimEnd()}`;
    const gap = this.#labels.colon.endsWith(' ') ? ' ' : '';
    this.#lines.push(`- ${this.markdown ? `**${title}**` : title}${gap}${value}`);
  }

  #list(label: string, values: string[]): void {
    this.#bullet(label, values.join(this.#labels.separator));
  }
}

/** Neutralizes Discord mentions and formatting in organizer-authored text. */
function neutralizeMentions(text: string, markdown: boolean): string {
  const withoutBroadcast = text.replace(/@(everyone|here)/gi, '@\u200B$1');
  if (markdown) {
    // Escape backslashes first so an input like `\<@123>` cannot cancel the escape we add.
    return withoutBroadcast.replace(/\\/g, '\\\\').replace(/<(?=[@#])/g, '\\<');
  }
  return withoutBroadcast.replace(/<(?=[@#])/g, '<\u200B');
}

function escapeMarkdownControl(text: string): string {
  return text.replace(/([*_~`|[\]])/g, '\\$1');
}

function sanitizeInlineOrganizerText(text: string, markdown: boolean): string {
  const singleLine = text.replace(/[\r\n]+/g, ' ').trim();
  const safe = neutralizeMentions(singleLine, markdown);
  if (!markdown) return safe;
  return escapeMarkdownControl(safe).replace(/^([#>\-+])/, '\\$1');
}

function sanitizeBlockOrganizerText(text: string, markdown: boolean): string {
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';
  const safe = neutralizeMentions(normalized, markdown);
  if (!markdown) return safe;
  return escapeMarkdownControl(safe).replace(/^([ \t]*)([#>\-+])/gm, '$1\\$2');
}

/** The combos of `list` that do not appear in `others`. */
function missingCombos(list: string[][], others: string[][]): string[][] {
  const keys = new Set(others.map(comboKey));
  return list.filter((perks) => !keys.has(comboKey(perks)));
}

/** Only the limits that differ from the inherited ones. */
function changedLimits(
  inherited: EffectiveTeamConstraints,
  own: EffectiveTeamConstraints,
): TeamConstraintValues {
  const changed = <T extends Partial<Record<string, number>>>(before: T, after: T): T =>
    Object.fromEntries(Object.entries(after).filter(([key, limit]) => before[key] !== limit)) as T;
  const diffNum = (a: number | undefined, b: number | undefined, fallback: number) =>
    (a ?? fallback) === (b ?? fallback) ? undefined : (b ?? fallback);
  return {
    maxSurvivors: diffNum(inherited.maxSurvivors, own.maxSurvivors, 4),
    maxPerksPerSurvivor: diffNum(inherited.maxPerksPerSurvivor, own.maxPerksPerSurvivor, 4),
    maxTotalPerks: diffNum(inherited.maxTotalPerks, own.maxTotalPerks, 16),
    maxPerkRepetition:
      own.maxPerkRepetition === inherited.maxPerkRepetition ? undefined : own.maxPerkRepetition,
    perkRepetitionOverrides: changed(inherited.perkRepetitionOverrides, own.perkRepetitionOverrides),
    itemTypeCaps: changed(inherited.itemTypeCaps, own.itemTypeCaps),
  };
}

function effectiveTeamLimitsToPrint(own: EffectiveTeamConstraints): TeamConstraintValues {
  return {
    ...(own.maxSurvivors !== undefined && own.maxSurvivors < 4 && { maxSurvivors: own.maxSurvivors }),
    ...(own.maxPerksPerSurvivor !== undefined &&
      own.maxPerksPerSurvivor < 4 && { maxPerksPerSurvivor: own.maxPerksPerSurvivor }),
    ...(own.maxTotalPerks !== undefined && own.maxTotalPerks < 16 && { maxTotalPerks: own.maxTotalPerks }),
    maxPerkRepetition: own.maxPerkRepetition,
    perkRepetitionOverrides: own.perkRepetitionOverrides,
    itemTypeCaps: own.itemTypeCaps,
  };
}

function changedKillerLimits(
  inherited: EffectiveKillerConstraints | undefined,
  own: EffectiveKillerConstraints | undefined,
): KillerConstraintValues | undefined {
  if (!own) return undefined;
  const base = inherited ?? { maxPerks: 4, maxPowerAddons: 2 };
  return {
    ...(own.maxPerks !== base.maxPerks && { maxPerks: own.maxPerks }),
    ...(own.maxPowerAddons !== base.maxPowerAddons && { maxPowerAddons: own.maxPowerAddons }),
  };
}

function effectiveKillerLimitsToPrint(
  own: EffectiveKillerConstraints | undefined,
): KillerConstraintValues | undefined {
  if (!own) return undefined;
  return {
    ...(own.maxPerks < 4 && { maxPerks: own.maxPerks }),
    ...(own.maxPowerAddons < 2 && { maxPowerAddons: own.maxPowerAddons }),
  };
}
