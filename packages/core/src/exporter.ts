import {
  compareNames,
  type GameCatalog,
  getCatalog,
  type LocalizedText,
  resolveEntityName,
  resolveLocalizedText,
} from '@rbd/catalog';
import {
  type AnyRuleset,
  type CompiledKiller,
  type EffectiveRules,
  type EffectiveTeamConstraints,
  type PoolCategory,
  RULE_CATEGORIES,
  type RuleBlock,
  type RuleCategory,
  type RuleException,
  type ScopeRules,
  type TeamConstraintValues,
} from './types.js';
import { comboKey, lookup } from './util.js';

export interface ExportTextOptions {
  format?: 'discord_markdown' | 'plain_text';
  locale?: string;
  catalog?: GameCatalog;
}

/**
 * Renders a readable rulebook. A public projection yields a document that reveals exactly what the
 * projection contains, so hidden groups never show up in it.
 */
export function exportRulesetText(
  ruleset: AnyRuleset,
  { format = 'discord_markdown', locale = 'en', catalog = getCatalog() }: ExportTextOptions = {},
): string {
  return new RulebookWriter(ruleset, catalog, locale, format === 'discord_markdown').write();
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
  maxRepetition: string;
  exceptions: string;
  itemCaps: string;
  combos: string;
  teamCombos: string;
  liftedCombos: string;
  banned: (what: string) => string;
  allowed: (what: string) => string;
  only: (what: string) => string;
  bannedRarities: (what: string) => string;
  exceptFor: (list: string) => string;
  against: (who: string) => string;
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
  maxRepetition: 'Copies of one perk per Survivor team',
  exceptions: 'exceptions',
  itemCaps: 'Items per team',
  combos: 'Banned combinations',
  teamCombos: 'Banned combinations across the team',
  liftedCombos: 'Combinations allowed again',
  banned: (what) => `Banned ${what}`,
  allowed: (what) => `Allowed ${what}`,
  only: (what) => `Only these ${what} are allowed`,
  bannedRarities: (what) => `Banned rarities for ${what}`,
  exceptFor: (list) => `except ${list}`,
  against: (who) => `against ${who}`,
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
  maxRepetition: 'サバイバーチーム内の同一パーク上限',
  exceptions: '例外',
  itemCaps: 'チーム内のアイテム上限',
  combos: '禁止コンボ',
  teamCombos: 'チーム全体での禁止コンボ',
  liftedCombos: '解禁コンボ',
  banned: (what) => `禁止${what}`,
  allowed: (what) => `許可${what}`,
  only: (what) => `使用可能な${what}（以下のみ）`,
  bannedRarities: (what) => `禁止${what}のレアリティ`,
  exceptFor: (list) => `${list}を除く`,
  against: (who) => `${who}戦`,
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
export const rulebookLabels = (locale: string): Labels => lookup(LABELS, locale) ?? lookup(LABELS, locale.split('-')[0]!) ?? EN;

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
    for (const category of RULE_CATEGORIES) {
      if (category === 'killer_power_addons') continue;
      if (baseline) this.#changes(category, baseline.rules[category], killer.rules[category]);
      else this.#shorterList(category, killer.rules[category]);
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
        : killer.teamConstraints,
    );
    if (this.#lines.length === start && baseline) this.#lines.push(labels.noChanges);
  }

  #scope(scope: ScopeRules): void {
    this.#paragraph(scope.notes);
    if (scope.teamConstraints) this.#constraints(scope.teamConstraints);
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
      this.#bullet(labels.only(what), this.#entityNames(category, block.whitelist) || labels.none);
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
    const caps = (values: Record<string, number>, name: (key: string) => string) =>
      Object.entries(values).map(([key, limit]) => `${name(key)} ×${limit}`);
    const exceptions = caps(limits.perkRepetitionOverrides, (slug) => this.#names('perks', [slug]));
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
  return {
    maxPerkRepetition:
      own.maxPerkRepetition === inherited.maxPerkRepetition ? undefined : own.maxPerkRepetition,
    perkRepetitionOverrides: changed(inherited.perkRepetitionOverrides, own.perkRepetitionOverrides),
    itemTypeCaps: changed(inherited.itemTypeCaps, own.itemTypeCaps),
  };
}
