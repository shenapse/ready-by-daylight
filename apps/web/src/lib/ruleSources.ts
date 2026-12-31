import type { ReviewCause, RuleCategory } from '@rbd/core';

// The rules behind a finding or a change, which the compiler names as "general.yaml survivor.perks.blacklist".

export interface RuleSource {
  /** Dotted YAML path without indexes; empty when a whole file, or no file at all, is named. */
  rule: string;
  /** Each file once, in the order they were named. */
  files: string[];
}

/** The same rule in several files, together. */
export function groupRuleSources(sources: readonly string[]): RuleSource[] {
  const groups = new Map<string, Set<string>>();
  for (const source of sources) {
    const [, file, rule = ''] = /^(\S+\.yaml)(?: (\S+))?$/.exec(source) ?? [];
    const files = groups.get(file ? rule : source) ?? new Set();
    if (file) files.add(file);
    groups.set(file ? rule : source, files);
  }
  return [...groups].map(([rule, files]) => ({ rule, files: [...files] }));
}

const BLOCKS: Record<string, RuleCategory> = {
  'survivor.perks': 'survivor_perks',
  'survivor.items': 'survivor_items',
  'survivor.item_addons': 'survivor_item_addons',
  'survivor.offerings': 'survivor_offerings',
  'killer.perks': 'killer_perks',
  'killer.power_addons': 'killer_power_addons',
  'killer.offerings': 'killer_offerings',
};

const LISTS = ['blacklist', 'whitelist', 'ban_rarities', 'require'] as const;

const LIMITS: Record<string, string> = {
  max_survivors: 'max_survivors',
  max_perks_per_survivor: 'max_perks_per_survivor',
  max_total_perks: 'max_total_perks',
  max_perk_repetition: 'max_perk_repetition',
  'killer.max_perks': 'killer_max_perks',
  'killer.max_power_addons': 'killer_max_power_addons',
};

const COMBOS: Record<string, string> = {
  'survivor.combo_perks_ban': 'survivor',
  'survivor.team_combo_perks_ban': 'survivor_team',
  'killer.combo_perks_ban': 'killer',
};

export type RuleName =
  | { kind: 'list'; list: (typeof LISTS)[number]; category: RuleCategory }
  | { kind: 'limit'; limit: string; perk?: string; itemType?: string }
  | { kind: 'combo'; combo: string }
  /** Nothing but its path can name it. */
  | { kind: 'path'; path: string };

/** What a dotted path stands for, to be named in the language of the page. */
export function ruleName(path: string): RuleName {
  const cut = path.lastIndexOf('.');
  const category = BLOCKS[path.slice(0, cut)];
  const list = LISTS.find((name) => name === path.slice(cut + 1));
  if (category && list) return { kind: 'list', list, category };
  if (COMBOS[path]) return { kind: 'combo', combo: COMBOS[path] };
  const limit = path.replace(/^team_constraints\./, '');
  if (LIMITS[limit]) return { kind: 'limit', limit: LIMITS[limit] };
  const [key, name] = limit.split('.');
  if (key === 'perk_repetition_overrides' && name) return { kind: 'limit', limit: 'perk_repetition', perk: name };
  if (key === 'item_type_caps' && name) return { kind: 'limit', limit: 'item_type_cap', itemType: name };
  return { kind: 'path', path };
}

export interface GroupedCause {
  /** The first of them; they differ only in `where`. */
  cause: ReviewCause;
  sources: string[];
}

/** Causes that say the same about different rules, as one. */
export function groupCauses(causes: readonly ReviewCause[]): GroupedCause[] {
  const groups = new Map<string, GroupedCause>();
  for (const cause of causes) {
    const { where, ...rest } = { where: undefined, ...cause };
    const key = JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)));
    const group = groups.get(key) ?? { cause, sources: [] };
    if (where !== undefined && !group.sources.includes(where)) group.sources.push(where);
    groups.set(key, group);
  }
  return [...groups.values()];
}
