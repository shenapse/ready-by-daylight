import { RARITIES } from '@rbd/catalog';
import { z } from 'zod';
import { SAFE_SLUG } from './paths.js';

/**
 * Zod schemas for the authored YAML (`schema_version: 1`). Keys are snake_case, exactly as written.
 * Entity slugs are only checked for shape here; the parser checks them against the catalog.
 */

const isRealDate = (value: string): boolean => {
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
  changelogTitle: 200,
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
          code: z.ZodIssueCode.too_big,
          type: 'string',
          maximum: maxLength,
          inclusive: true,
        });
      }
      return;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: LOCALIZED_TEXT_ERROR });
      return;
    }
    const entries = Object.entries(value);
    if (entries.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: LOCALIZED_TEXT_ERROR });
      return;
    }
    if (entries.length > MAX_LOCALIZED_TEXT_LOCALES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Use at most ${MAX_LOCALIZED_TEXT_LOCALES} languages`,
      });
      return;
    }
    for (const [locale, text] of entries) {
      if (!isValidLocaleCode(locale)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [locale],
          message: 'Expected a locale such as "en" or "pt-BR"',
        });
      }
      if (typeof text !== 'string') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [locale],
          message: LOCALIZED_TEXT_ERROR,
        });
      } else if (text.length > maxLength) {
        ctx.addIssue({
          code: z.ZodIssueCode.too_big,
          type: 'string',
          maximum: maxLength,
          inclusive: true,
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

const combo = z.array(slug).refine((perks) => new Set(perks).size >= 2, {
  message: 'A combo ban needs at least two different perks',
});
const comboList = z.array(combo);

const ruleBlock = z
  .object({
    mode: z.enum(['delta', 'whitelist']).optional(),
    ban: slugList.optional(),
    allow: slugList.optional(),
  })
  .strict();
const addonRuleBlock = ruleBlock.extend({ ban_rarities: z.array(rarity).optional() }).strict();

const teamConstraints = z
  .object({
    max_perk_repetition: z.number().int().min(1).max(4).optional(),
    perk_repetition_overrides: z.record(z.number().int().min(0).max(4)).optional(),
    item_type_caps: z.record(z.number().int().min(0).max(4)).optional(),
    team_perk_tag_caps: z.record(z.number().int().min(0).max(16)).optional(),
    individual_perk_tag_caps: z.record(z.number().int().min(0).max(4)).optional(),
  })
  .strict();

const survivorRules = z
  .object({
    perks: ruleBlock.optional(),
    replace_combo_bans: z.boolean().optional(),
    combo_perks_ban: comboList.optional(),
    team_combo_perks_ban: comboList.optional(),
    items: ruleBlock.optional(),
    item_addons: addonRuleBlock.optional(),
    offerings: ruleBlock.optional(),
  })
  .strict();

const killerRules = z
  .object({
    perks: ruleBlock.optional(),
    replace_combo_bans: z.boolean().optional(),
    combo_perks_ban: comboList.optional(),
    power_addons: addonRuleBlock.optional(),
    offerings: ruleBlock.optional(),
  })
  .strict();

export const manifestSchema = z
  .object({
    schema_version: z.literal(1),
    slug: fileSlug,
    name: localizedNameSchema,
    description: localizedDescriptionSchema.optional(),
    visibility: z
      .object({
        show_general_rules: z.boolean().optional(),
        show_tiers: z.boolean().optional(),
        show_tier_assignments: z.boolean().optional(),
        show_killer_overrides: z.boolean().optional(),
        allow_data_download: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const poolSchema = z
  .object({
    until_chapter: slug.optional(),
    until_date: isoDate.optional(),
    exclude_chapters: slugList.optional(),
    disabled_killers: slugList.optional(),
    disabled_perks: slugList.optional(),
    disabled_items: slugList.optional(),
    disabled_addons: slugList.optional(),
    disabled_offerings: slugList.optional(),
    disabled_maps: slugList.optional(),
  })
  .strict();

export const generalSchema = z
  .object({
    notes: localizedNotesSchema.optional(),
    team_constraints: teamConstraints.optional(),
    survivor: survivorRules.optional(),
    /** Power add-ons differ per killer, so only tier and killer files may restrict them. */
    killer: killerRules.omit({ power_addons: true }).strict().optional(),
  })
  .strict();

export const assignmentSchema = z
  .object({
    tiers: z
      .array(
        z
          .object({
            slug: fileSlug.refine((value) => value !== 'assignment', {
              message: '"assignment" is reserved for tiers/assignment.yaml',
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
    assignments: z.record(slugList).optional(),
  })
  .strict();

export const tierSchema = z
  .object({
    tier: fileSlug.optional(),
    notes: localizedNotesSchema.optional(),
    replace_combo_bans: z.boolean().optional(),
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
    maps: slugList.optional(),
    replace_combo_bans: z.boolean().optional(),
    team_constraints: teamConstraints.optional(),
    // Shorthands for the matching `killer.*` keys, usable while `killer` is a plain slug.
    power_addons: addonRuleBlock.optional(),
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

export const hotfixOverlaySchema = z
  .object({
    disabledKillers: slugList.optional(),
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
export type TierDoc = z.infer<typeof tierSchema>;
export type KillerDoc = z.infer<typeof killerSchema>;
export type TeamConstraintsDoc = z.infer<typeof teamConstraints>;
export type SurvivorRulesDoc = z.infer<typeof survivorRules>;
export type KillerRulesDoc = z.infer<typeof killerRules>;
export type RuleBlockDoc = z.infer<typeof addonRuleBlock>;
