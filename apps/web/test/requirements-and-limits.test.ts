import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import {
  compileRuleset,
  createStarterWorkspace,
  diffCompiledRulesets,
  reviewPublication,
  validateBuild,
} from '@rbd/core';
import { CategoryConstraints } from '../src/components/CategoryConstraints';
import { LoadoutCard } from '../src/components/LoadoutCard';
import { PublicationReviewPanel } from '../src/components/PublicationReview';
import { RulesetDiffView } from '../src/components/RulesetDiffView';
import { I18nProvider, UI_LOCALES } from '../src/i18n';
import { createInitialBuild, effectiveMaxSurvivors, localizeViolation, setSurvivorCount, normalizeRoster } from '../src/lib/buildState';
import { draftChanges, reasonsIn, takeBackChange } from '../src/lib/draftChanges';
import { broaderLimit } from '../src/lib/ruleEditing';
import { editOf } from '../src/lib/draftOperations';
import { applyEdit, createDraft, draftFiles } from '../src/lib/projectDraft';
import { changeTarget, sectionOfChange } from '../src/lib/projectPreview';

function translatorFor(code: 'en' | 'ja') {
  const dict = UI_LOCALES.find((l) => l.code === code)!.messages;
  return (key: string, params?: Record<string, string | number>) => {
    const raw = dict[key];
    if (!raw) return key;
    if (!params) return raw;
    return raw.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(params[k] ?? ''));
  };
}

describe('equipment requirements, team size, and slot limits in @rbd/web', () => {
  it('localizes all new build violations in English and Japanese without falling back to raw keys', () => {
    const files = {
      ...createStarterWorkspace({ slug: 'cup' }),
      'general.yaml': `
team_constraints:
  max_survivors: 3
  max_perks_per_survivor: 2
  max_total_perks: 3
survivor:
  perks:
    require:
      - slug: borrowed_time
        count: 2
      - any_of: [sprint_burst, lithe]
        count: 1
killer:
  max_perks: 1
  perks:
    require:
      - brutal_strength
      - any_of: [agitation, enduring]
        count: 1
`,
    };
    const ruleset = compileRuleset(files).ruleset!;
    const killer = createInitialBuild('solo_killer', 'the_wraith');
    const team = createInitialBuild('survivor_squad');
    if (killer.mode !== 'solo_killer' || team.mode !== 'survivor_squad') throw new Error('expected the asked modes');
    team.againstKillerSlug = 'the_wraith';
    killer.killer.perks = ['lightborn', 'shadowborn', null, null];
    team.survivors[0]!.perks = ['dead_hard', 'adrenaline', 'bond', null];
    team.survivors[1]!.perks = ['kindred', 'prove_thyself', null, null];

    const violations = [killer, team].flatMap((build) => validateBuild(build, ruleset, getCatalog(), { locale: 'en' }).violations);
    const codes = new Set(violations.map((v) => v.code));
    expect(codes).toEqual(
      new Set([
        'too_many_survivors',
        'too_many_perks',
        'team_perk_cap_exceeded',
        'killer_required_missing',
        'killer_required_any_missing',
        'survivor_required_missing',
        'survivor_required_any_missing',
      ]),
    );

    for (const lang of ['en', 'ja'] as const) {
      const t = translatorFor(lang);
      for (const violation of violations) {
        const text = localizeViolation(t, violation);
        expect(text).not.toBe(violation.i18nKey);
        expect(text).not.toContain('{{');
      }
    }
  });

  it('tracks, links, and takes back draft edits for requirements, repetition exceptions, and slot limits', () => {
    const base = createStarterWorkspace({ slug: 'cup' });
    const project = { slug: 'cup', owner: { kind: 'personal' as const } };
    let draft = createDraft(base, 1);

    draft = applyEdit(
      draft,
      editOf('Require Borrowed Time', [
        {
          op: 'requirement',
          args: {
            scope: { kind: 'general' },
            category: 'survivor_perks',
            action: 'set',
            slugs: ['borrowed_time'],
            count: 2,
          },
        },
      ]),
    );
    draft = applyEdit(
      draft,
      editOf('Limit team and killer slots', [
        {
          op: 'teamConstraints',
          args: {
            scope: { kind: 'general' },
            patch: {
              maxSurvivors: 3,
              maxPerksPerSurvivor: 3,
              maxTotalPerks: 8,
              perkRepetitionExceptions: [
                { slug: 'borrowed_time', action: 'add', target: { killer: 'the_wraith' }, limit: 3 },
              ],
            },
          },
        },
        {
          op: 'killerConstraints',
          args: {
            scope: { kind: 'general' },
            patch: { maxPerks: 2, maxPowerAddons: 1 },
          },
        },
      ]),
    );

    const before = compileRuleset(draft.base).ruleset!;
    const currentFiles = draftFiles(draft);
    const after = compileRuleset(currentFiles).ruleset!;
    const changes = draftChanges(before, after, {
      before: reasonsIn(draft.base),
      after: reasonsIn(currentFiles),
    });

    const reqChange = changes.find((c) => c.subject.kind === 'require')!;
    expect(reqChange).toBeDefined();
    expect(reqChange.after).toMatchObject({ is: 'require', count: 2 });
    expect(sectionOfChange(reqChange, { kind: 'general' })).toBe('survivor');
    expect(changeTarget(reqChange, after)).toMatchObject({
      search: { tab: 'general', generalSection: 'survivor' },
      card: 'general:survivor_perks',
    });

    const taken = takeBackChange(project, draft, reqChange.id)!;
    expect(taken.labels).toEqual(['Require Borrowed Time']);
    const afterUndo = compileRuleset(draftFiles(taken.draft)).ruleset!;
    expect(afterUndo.general.rules.survivor_perks?.require ?? []).toEqual([]);
    expect(afterUndo.general.teamConstraints?.maxSurvivors).toBe(3);
    expect(afterUndo.general.killerConstraints?.maxPerks).toBe(2);
  });

  it('renders CategoryConstraints, RulesetDiffView, PublicationReviewPanel, and LoadoutCard excess-survivor highlight', () => {
    const baseFiles = createStarterWorkspace({ slug: 'cup' });
    const nextFiles = {
      ...baseFiles,
      'general.yaml': `
team_constraints:
  max_survivors: 3
  max_perks_per_survivor: 3
  max_total_perks: 9
  max_perk_repetition: 1
killer:
  max_perks: 2
survivor:
  perks:
    require:
      - slug: borrowed_time
        count: 2
`,
    };
    const base = compileRuleset(baseFiles).ruleset!;
    const next = compileRuleset(nextFiles).ruleset!;

    const constraintsHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(CategoryConstraints, {
          constraints: next.baseline.teamConstraints,
          killerConstraints: next.baseline.killerConstraints,
          requirements: next.baseline.requirements?.survivor_perks,
          category: 'survivor_perks',
          gameLocale: 'en',
        }),
      ),
    );
    expect(constraintsHtml).toContain('Required Equipment');
    expect(constraintsHtml).toContain('2+ Survivors');
    expect(constraintsHtml).toContain('3 / 4');
    expect(constraintsHtml).toContain('9 / 16');

    const diff = diffCompiledRulesets(base, next);
    const diffHtml = renderToStaticMarkup(
      React.createElement(I18nProvider, null, React.createElement(RulesetDiffView, { diff, locale: 'en' })),
    );
    expect(diffHtml).toContain('Equipment requirements');
    expect(diffHtml).toContain('Max Survivors per team');
    expect(diffHtml).toContain('Max Killer perks');

    // Reversing from `next` -> `base` relaxes the requirement and limits, requiring acknowledgement.
    const relaxedReview = reviewPublication(next, base);
    expect(relaxedReview.acknowledgement.required).toBe(true);
    const reviewHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(PublicationReviewPanel, {
          review: relaxedReview,
          locale: 'en',
          acknowledged: false,
          onAcknowledgedChange: () => {},
        }),
      ),
    );
    expect(reviewHtml).toContain('equipment requirements loosened or removed');

    // LoadoutCard highlights an excess 4th survivor card when max_survivors is 3.
    const four = createInitialBuild('survivor_squad', 'the_wraith');
    const validation = validateBuild(four, next, getCatalog(), { locale: 'en' });
    const card4Html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(LoadoutCard, {
          build: four,
          player: { role: 'survivor', survivorIndex: 3 },
          violations: validation.violations,
          gameLocale: 'en',
          view: 'detailed',
          onChangePlayerLabel: () => {},
          onClear: () => {},
          onPickSlot: () => {},
        }),
      ),
    );
    expect(card4Html).toContain('border-rose-500/85');

    // Shrinking to 3 survivors clears the violation.
    const three = setSurvivorCount(four, normalizeRoster(null), 3).build;
    expect(validateBuild(three, next, getCatalog(), { locale: 'en' }).violations.map((v) => v.code)).not.toContain(
      'too_many_survivors',
    );
  });

  it('broaderLimit raises a per-perk repetition cap by exceptions in broader files that cover the killer or its groups', () => {
    const files = {
      ...createStarterWorkspace({ slug: 'cup' }),
      'groups/assignment.yaml': `
groups:
  - slug: s-tier
    name: { en: "S Tier", ja: "Sティア" }
assignments:
  s-tier:
    - the_nurse
`,
      'general.yaml': `
team_constraints:
  max_perk_repetition: 1
  perk_repetition_overrides:
    borrowed_time:
      limit: 1
      except:
        - killer: the_wraith
          limit: 3
        - group: s-tier
          limit: 2
`,
    };
    const result = compileRuleset(files);
    expect(result.ruleset).toBeDefined();
    const ruleset = result.ruleset!;
    const limit = { limit: 'perk_repetition', key: 'borrowed_time' } as const;

    // A killer-targeted exception lifts the broader cap this killer actually faces: 1 raised to 3.
    expect(broaderLimit(ruleset, { kind: 'killer', killerSlug: 'the_wraith' }, limit)?.value).toBe(3);
    // A group-targeted exception covers every member of the group: the_nurse (S Tier) sees 2, not 1.
    expect(broaderLimit(ruleset, { kind: 'killer', killerSlug: 'the_nurse' }, limit)?.value).toBe(2);
    // A killer that no exception covers still faces the untargeted base of 1 — the edit would be overruled.
    expect(broaderLimit(ruleset, { kind: 'killer', killerSlug: 'the_trapper' }, limit)?.value).toBe(1);

    // A plain scalar limit has no per-target exceptions and is reported as the broader file sets it.
    expect(broaderLimit(ruleset, { kind: 'killer', killerSlug: 'the_wraith' }, { limit: 'max_perk_repetition' })?.value).toBe(1);
  });

  it('effectiveMaxSurvivors follows the ruleset limit for the matchup', () => {
    const files = {
      ...createStarterWorkspace({ slug: 'cup' }),
      'general.yaml': `
team_constraints:
  max_survivors: 3
`,
    };
    const ruleset = compileRuleset(files).ruleset!;
    expect(effectiveMaxSurvivors(ruleset, null)).toBe(3);
    expect(effectiveMaxSurvivors(ruleset, 'the_wraith')).toBe(3);
    expect(effectiveMaxSurvivors(compileRuleset(createStarterWorkspace({ slug: 'cup' })).ruleset!, null)).toBe(4);
  });
});
