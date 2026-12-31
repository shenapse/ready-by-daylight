import { ITEM_TYPES, RARITIES } from '@rbd/catalog';
import { z } from 'zod';
import { SAFE_SLUG } from './paths.js';
import { RULESET_SCHEMA_VERSION } from './version.js';
import { RULE_CATEGORIES } from './types.js';

// The site's Content-Security-Policy and Cloudflare Workers forbid `new Function`, which Zod would
// otherwise try first; the browser reports every such attempt.
z.config({ jitless: true });

/**
 * Zod schemas for the authored YAML (`schema_version: 3`). Keys are snake_case, exactly as written.
 * Entity slugs are only checked for shape here; the parser checks them against the catalog.
 */

/** Whether `value` is a real calendar date in YYYY-MM-DD form. */
export const isRealDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

const isoDate = z.string().refine(isRealDate, 'Expected a calendar date in YYYY-MM-DD form');
const fileSlug = z
  .string()
  .regex(SAFE_SLUG, 'Expected a lowercase slug such as "s-tier" or "the_nurse"');
const slug = z.string().min(1);
const slugList = z.array(slug);
const rarity = z.enum(RARITIES);

export const LOCALE_CODE_REGEX = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
export const MAX_LOCALE_CODE_LENGTH = 35;
export const MAX_LOCALIZED_TEXT_LOCALES = 20;

export const TEXT_LIMITS = {
  name: 100,
  description: 2_000,
  notes: 10_000,
  hotfixReason: 2_000,
  /** The comment that gives the reason of a single entry. */
  reason: 300,
  changelogTitle: 200,
  /** The Markdown of one language. */
  changelogBody: 50_000,
} as const;

export const isValidLocaleCode = (code: string): boolean =>
  code.length <= MAX_LOCALE_CODE_LENGTH && LOCALE_CODE_REGEX.test(code);

const LOCALIZED_TEXT_ERROR =
  'Expected text, or a map of locale code to text such as { en: "...", ja: "..." }';

export function createLocalizedTextSchema(maxLength: number): z.ZodType<string | Record<string, string>> {
  return z.unknown().superRefine((value, ctx) => {
    if (typeof value === 'string') {
      if (value.length > maxLength) {
        ctx.addIssue({
          code: 'too_big',
          origin: 'string',
          maximum: maxLength,
          inclusive: true,
          input: value,
        });
      }
      return;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      ctx.addIssue({ code: 'custom', message: LOCALIZED_TEXT_ERROR });
      return;
    }
    const entries = Object.entries(value);
    if (entries.length === 0) {
      ctx.addIssue({ code: 'custom', message: LOCALIZED_TEXT_ERROR });
      return;
    }
    if (entries.length > MAX_LOCALIZED_TEXT_LOCALES) {
      ctx.addIssue({
        code: 'custom',
        message: `Use at most ${MAX_LOCALIZED_TEXT_LOCALES} languages`,
      });
      return;
    }
    for (const [locale, text] of entries) {
      if (!isValidLocaleCode(locale)) {
        ctx.addIssue({
          code: 'custom',
          path: [locale],
          message: 'Expected a locale such as "en" or "pt-BR"',
        });
      }
      if (typeof text !== 'string') {
        ctx.addIssue({
          code: 'custom',
          path: [locale],
          message: LOCALIZED_TEXT_ERROR,
        });
      } else if (text.length > maxLength) {
        ctx.addIssue({
          code: 'too_big',
          origin: 'string',
          maximum: maxLength,
          inclusive: true,
          input: text,
          path: [locale],
        });
      }
    }
  }) as z.ZodType<string | Record<string, string>>;
}

export const localizedNameSchema = createLocalizedTextSchema(TEXT_LIMITS.name);
export const localizedDescriptionSchema = createLocalizedTextSchema(TEXT_LIMITS.description);
export const localizedNotesSchema = createLocalizedTextSchema(TEXT_LIMITS.notes);
export const localizedTitleSchema = createLocalizedTextSchema(TEXT_LIMITS.changelogTitle);
export const localizedTextSchema = localizedNotesSchema;

const target = { killer: slug.optional(), group: slug.optional() };
const oneTarget = (value: { killer?: string; group?: string }) =>
  (value.killer === undefined) !== (value.group === undefined);
const ONE_TARGET = 'Name exactly one of "killer" or "group"';

/** An exception on a blacklist entry or a combination ban: one killer or one group. */
const targetException = z.object(target).strict().refine(oneTarget, ONE_TARGET);
/** An exception on a whitelist: an unlisted entry permitted for one killer or one group. */
const whitelistException = z
  .object({ slug, ...target })
  .strict()
  .refine(oneTarget, ONE_TARGET);
/** An exception on a rarity ban: an entry, a killer or group, or an entry for a killer or group. */
const rarityException = z
  .object({ slug: slug.optional(), ...target })
  .strict()
  .refine((value) => value.killer === undefined || value.group === undefined, 'Name at most one of "killer" or "group"')
  .refine(
    (value) => value.slug !== undefined || value.killer !== undefined || value.group !== undefined,
    'Name the exempt entry ("slug"), a "killer" or a "group"',
  );

const blacklistEntry = z.union([
  slug,
  z.object({ slug, except: z.array(targetException).optional() }).strict(),
]);

const anyOfSlugs = z.array(slug).refine((slugs) => new Set(slugs).size >= 2, {
  message: 'List at least two different candidates in "any_of", or use "slug" for a single required entry',
});
const requireCount = z.number().int().min(1).max(4);
const requireEntry = z.union([
  slug,
  z.object({ slug, count: requireCount.optional(), except: z.array(targetException).optional() }).strict(),
  z.object({ any_of: anyOfSlugs, count: requireCount.optional(), except: z.array(targetException).optional() }).strict(),
]);

const comboPerks = z.array(slug).refine((perks) => new Set(perks).size >= 2, {
  message: 'A combo ban needs at least two different perks',
});
const combo = z.union([
  comboPerks,
  z.object({ perks: comboPerks, except: z.array(targetException).optional() }).strict(),
]);
const comboList = z.array(combo);

const ruleBlock = z
  .object({
    blacklist: z.array(blacklistEntry).optional(),
    whitelist: slugList.optional(),
    /** Whitelist exceptions. Blacklist exceptions are written on the entry itself. */
    except: z.array(whitelistException).optional(),
    /** Required entries or candidate sets for this category. */
    require: z.array(requireEntry).optional(),
  })
  .strict();
const rarityBan = z.union([
  rarity,
  z.object({ rarity, except: z.array(rarityException).optional() }).strict(),
]);
const addonRuleBlock = <T extends z.ZodType>(allowance: T) =>
  ruleBlock
    .extend({
      /** Entries by slug, or every add-on of a rarity. */
      whitelist: z.array(z.union([slug, allowance])).optional(),
      ban_rarities: z.array(rarityBan).optional(),
    })
    .strict();
const powerAddonRuleBlock = addonRuleBlock(z.object({ rarity }).strict());
const itemAddonRuleBlock = addonRuleBlock(z.object({ rarity, item_type: z.enum(ITEM_TYPES).optional() }).strict());

const perkRepetitionLimit = z.number().int().min(0).max(4);
const perkRepetitionException = z
  .object({ limit: perkRepetitionLimit.optional(), ...target })
  .strict()
  .refine(oneTarget, ONE_TARGET);
const perkRepetitionOverride = z.union([
  perkRepetitionLimit,
  z
    .object({
      limit: perkRepetitionLimit.optional(),
      except: z.array(perkRepetitionException).min(1).optional(),
    })
    .strict()
    .refine(
      (value) => value.limit !== undefined || (value.except !== undefined && value.except.length > 0),
      'Specify "limit", "except", or both',
    ),
]);

const teamConstraints = z
  .object({
    max_survivors: z.number().int().min(1).max(4).optional(),
    max_perks_per_survivor: z.number().int().min(0).max(4).optional(),
    max_total_perks: z.number().int().min(0).max(16).optional(),
    max_perk_repetition: z.number().int().min(1).max(4).optional(),
    perk_repetition_overrides: z.record(z.string(), perkRepetitionOverride).optional(),
    item_type_caps: z.record(z.string(), z.number().int().min(0).max(4)).optional(),
  })
  .strict();

const survivorRules = z
  .object({
    perks: ruleBlock.optional(),
    combo_perks_ban: comboList.optional(),
    team_combo_perks_ban: comboList.optional(),
    items: ruleBlock.optional(),
    item_addons: itemAddonRuleBlock.optional(),
    offerings: ruleBlock.optional(),
  })
  .strict();

const killerRules = z
  .object({
    max_perks: z.number().int().min(0).max(4).optional(),
    max_power_addons: z.number().int().min(0).max(2).optional(),
    perks: ruleBlock.optional(),
    combo_perks_ban: comboList.optional(),
    power_addons: powerAddonRuleBlock.optional(),
    offerings: ruleBlock.optional(),
  })
  .strict();

export const manifestSchema = z
  .object({
    schema_version: z.literal(RULESET_SCHEMA_VERSION, {
      error: 'Expected 3; see docs/balancing-schema.md for the current format',
    }),
    slug: fileSlug,
    /** The catalog version (game data) the event is locked to. */
    catalog_version: z.string().min(1),
    name: localizedNameSchema,
    description: localizedDescriptionSchema.optional(),
    visibility: z
      .object({
        show_general_rules: z.boolean().optional(),
        show_groups: z.boolean().optional(),
        show_killer_overrides: z.boolean().optional(),
        show_notes_in_crafter: z.boolean().optional(),
        allow_text_export: z.boolean().optional(),
        allow_data_download: z.boolean().optional(),
      })
      .strict()
      .refine((value) => value.allow_text_export !== false || value.allow_data_download !== true, {
        message: 'The source files contain everything the text does: with "allow_text_export: false", "allow_data_download" cannot be true',
        path: ['allow_data_download'],
      })
      .optional(),
  })
  .strict();

/** `maps` in pool.yaml and killer files. The parser reports a block with both lists. */
const mapListBlock = z
  .object({
    whitelist: slugList.optional(),
    blacklist: slugList.optional(),
  })
  .strict();

export const poolSchema = z
  .object({
    /** Catalog content added after this version stays out of the pool unless it is included. */
    selected_from_catalog: z.string().min(1).optional(),
    until_chapter: slug.optional(),
    until_date: isoDate.optional(),
    exclude_chapters: slugList.optional(),
    disabled_killers: slugList.optional(),
    disabled_perks: slugList.optional(),
    disabled_items: slugList.optional(),
    disabled_addons: slugList.optional(),
    disabled_offerings: slugList.optional(),
    disabled_maps: slugList.optional(),
    /** The only maps in the pool, or the maps out of it (the same as `disabled_maps`). */
    maps: mapListBlock.optional(),
    include_killers: slugList.optional(),
    include_perks: slugList.optional(),
    include_items: slugList.optional(),
    include_addons: slugList.optional(),
    include_offerings: slugList.optional(),
    include_maps: slugList.optional(),
  })
  .strict();

export const generalSchema = z
  .object({
    notes: localizedNotesSchema.optional(),
    team_constraints: teamConstraints.optional(),
    survivor: survivorRules.optional(),
    /** Power add-ons differ per killer, so only group and killer files may restrict them. */
    killer: killerRules.omit({ power_addons: true }).strict().optional(),
  })
  .strict();

export const MAX_EXCLUSIVE_SETS = 50;

const exclusiveSet = slugList.refine((groups) => groups.length >= 2 && new Set(groups).size === groups.length, {
  message: 'An exclusive set needs at least two different groups',
});

export const assignmentSchema = z
  .object({
    groups: z
      .array(
        z
          .object({
            slug: fileSlug.refine((value) => value !== 'assignment', {
              message: '"assignment" is reserved for groups/assignment.yaml',
            }),
            name: localizedNameSchema.optional(),
            color: z
              .string()
              .regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, 'Expected a hex color such as "#ef4444"')
              .optional(),
          })
          .strict(),
      )
      .optional(),
    /** Sets of groups a killer may belong to at most one of, such as the steps of a tier list. */
    exclusive: z.array(exclusiveSet).max(MAX_EXCLUSIVE_SETS).optional(),
    /** Group -> killers. A killer may be listed in several groups. */
    assignments: z.record(z.string(), slugList).optional(),
  })
  .strict();

export const groupSchema = z
  .object({
    group: fileSlug.optional(),
    notes: localizedNotesSchema.optional(),
    team_constraints: teamConstraints.optional(),
    survivor: survivorRules.optional(),
    killer: killerRules.optional(),
  })
  .strict();

const killerBlock = killerRules.extend({ slug: fileSlug.optional() }).strict();

export const killerSchema = z
  .object({
    /** The killer's slug, or a `{ slug, perks, offerings, ... }` block. */
    killer: z.union([fileSlug, killerBlock]).optional(),
    disabled: z.boolean().optional(),
    anti_facecamp_permitted: z.boolean().optional(),
    notes: localizedNotesSchema.optional(),
    /** A plain list is a whitelist, except that an empty one allows every map. */
    maps: z.union([slugList, mapListBlock]).optional(),
    team_constraints: teamConstraints.optional(),
    // Shorthands for the matching `killer.*` keys, usable while `killer` is a plain slug.
    killer_max_perks: z.number().int().min(0).max(4).optional(),
    max_power_addons: z.number().int().min(0).max(2).optional(),
    power_addons: powerAddonRuleBlock.optional(),
    killer_perks: ruleBlock.optional(),
    killer_combo_perks_ban: comboList.optional(),
    killer_offerings: ruleBlock.optional(),
    survivor: survivorRules.optional(),
  })
  .strict();

export const changelogFrontmatterSchema = z
  .object({
    version: z.union([z.string().min(1), z.number().transform(String)]).optional(),
    date: isoDate.optional(),
    title: localizedTitleSchema.optional(),
  })
  .passthrough();

/** Entities, each for every killer or for one. */
export const MAX_HOTFIX_RULINGS = 1_000;
/** More than the game has. Bounds the killers of one application before they are multiplied by its entities. */
const MAX_HOTFIX_KILLERS = 200;

const hotfixTarget = { category: z.enum([...RULE_CATEGORIES, 'maps']), slug, killer: slug.optional() };
const hotfixVerdict = z.enum(['allowed', 'banned']);
const hotfixReason = z.string().max(TEXT_LIMITS.hotfixReason);
const hotfixList = <T extends z.ZodType>(entry: T) => z.array(entry).max(MAX_HOTFIX_RULINGS);

/** An edit of the rulings in force: see `changeHotfix`. */
export const hotfixChangeSchema = z
  .object({
    withdraw: hotfixList(z.object(hotfixTarget).strict()),
    reasons: hotfixList(z.object({ ...hotfixTarget, reason: hotfixReason.nullable() }).strict()),
    apply: hotfixList(
      z
        .object({
          category: hotfixTarget.category,
          slug,
          verdict: hotfixVerdict,
          killers: z.array(slug).min(1).max(MAX_HOTFIX_KILLERS).optional(),
          reason: hotfixReason.optional(),
          keepKillers: z.array(slug).max(MAX_HOTFIX_KILLERS).optional(),
        })
        .strict(),
    ).refine((entries) => entries.reduce((sum, { killers }) => sum + (killers?.length ?? 1), 0) <= MAX_HOTFIX_RULINGS, {
      message: `At most ${MAX_HOTFIX_RULINGS} rulings at once, counting each killer of an entry`,
    }),
    disableKillers: hotfixList(z.object({ killer: slug, reason: hotfixReason.optional() }).strict()),
    restoreKillers: hotfixList(slug),
    killerReasons: hotfixList(z.object({ killer: slug, reason: hotfixReason.nullable() }).strict()),
    withdrawNotes: z.literal(true),
    notesReason: hotfixReason.nullable(),
  })
  .partial()
  .strict();

export const hotfixOverlaySchema = z
  .object({
    rulings: hotfixList(z.object({ ...hotfixTarget, verdict: hotfixVerdict, reason: hotfixReason.optional() }).strict()).optional(),
    disabledKillers: slugList.optional(),
    disabledKillerReasons: z.record(slug, hotfixReason).optional(),
    bannedSurvivorPerks: slugList.optional(),
    bannedKillerPerks: slugList.optional(),
    bannedItems: slugList.optional(),
    bannedAddons: slugList.optional(),
    bannedOfferings: slugList.optional(),
    bannedMaps: slugList.optional(),
    globalNotesOverride: localizedNotesSchema.optional(),
    reason: z.string().max(TEXT_LIMITS.hotfixReason).optional(),
  })
  .strict();

export type ManifestDoc = z.infer<typeof manifestSchema>;
export type PoolDoc = z.infer<typeof poolSchema>;
export type GeneralDoc = z.infer<typeof generalSchema>;
export type AssignmentDoc = z.infer<typeof assignmentSchema>;
export type GroupDoc = z.infer<typeof groupSchema>;
export type KillerDoc = z.infer<typeof killerSchema>;
export type TeamConstraintsDoc = z.infer<typeof teamConstraints>;
export type SurvivorRulesDoc = z.infer<typeof survivorRules>;
export type KillerRulesDoc = z.infer<typeof killerRules>;
export type RuleBlockDoc = z.infer<typeof itemAddonRuleBlock>;
export type RequireEntryDoc = z.infer<typeof requireEntry>;
export type PerkRepetitionOverrideDoc = z.infer<typeof perkRepetitionOverride>;
export type MapListDoc = z.infer<typeof mapListBlock>;
export type ComboDoc = z.infer<typeof combo>;
