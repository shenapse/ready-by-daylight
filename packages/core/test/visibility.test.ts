import { describe, expect, it } from 'vitest';
import {
  compileRuleset,
  completeVisibility,
  type CompiledRuleset,
  diffCompiledRulesets,
  EXPORT_POLICIES,
  exportFlags,
  exportPolicyOf,
  exportRulesetText,
  hasSamePublicContent,
  projectPublicRuleset,
  validateBuild,
} from '../src/index.js';
import { catalog, compile, GROUPS, workspace } from './fixture.js';

const ALL = {
  showGeneralRules: true,
  showGroups: true,
  showKillerOverrides: true,
  showNotesInCrafter: true,
  allowTextExport: true,
  allowDataDownload: true,
};

const files = workspace({
  'pool.yaml': 'disabled_perks: [wicked]\n',
  'general.yaml': `
notes: "Check the S-Tier page."
team_constraints: { max_perk_repetition: 1 }
survivor:
  perks:
    blacklist:
      - adrenaline # Private rationale
      - { slug: lithe, except: [{ group: s-tier }] } # S Tier needs it
  combo_perks_ban: [[lithe, balanced_landing]]
`,
  'groups/assignment.yaml': GROUPS,
  'groups/s-tier.yaml': 'notes: secret group note\nsurvivor:\n  perks: { blacklist: [bond] }\n  combo_perks_ban: [[alert, kindred]]\nteam_constraints: { item_type_caps: { med_kit: 1 } }\n',
  'killers/the_nurse.yaml': 'notes: { en: "Our only s tier killer", ja: "Sティアのキラー" }\nkiller_perks: { blacklist: [eruption] }\n',
  'changelog/v1.md': '---\nversion: v1\ntitle: "S Tier update"\n---\nMoved Nurse to **S-Tier**, not frostiers.\n',
  'changelog/v2.en.md': 'S Tier is stricter',
  'changelog/v2.ja.md': 'Sティアを厳格化 (S-Tier)',
});
const compiled = compile(files, { hotfix: { bannedItems: ['flashlight'], reason: 'S Tier exploit' } });

describe('projectPublicRuleset', () => {
  it('uses safe defaults: groups hidden, no downloads', () => {
    expect(projectPublicRuleset(compiled).visibility).toEqual({
      ...ALL,
      showGroups: false,
      allowDataDownload: false,
    });
  });

  it('removes every trace of hidden groups', () => {
    const projection = projectPublicRuleset(compiled, { ...ALL, showGroups: false });
    const { visibility: _, ...payload } = projection;
    const json = JSON.stringify(payload);
    expect(json).not.toMatch(/s[\s_-]?tier\b/i);
    expect(json).not.toMatch(/ティア/);
    expect(json).not.toMatch(/groupSlug|groups\/|"group"|"killer"\s*,"file"|secret group note|overrides/);
    expect(projection.groups).toBeUndefined();
    expect(json).toContain('not frostiers');
  });

  it('redacts every language of a changelog', () => {
    const { changelog } = projectPublicRuleset(compiled, { showGroups: false });
    expect(changelog.map((entry) => entry.body)).toEqual([
      { en: '[hidden] is stricter', ja: '[hidden]を厳格化 ([hidden])' },
      'Moved Nurse to **[hidden]**, not frostiers.',
    ]);
    expect(projectPublicRuleset(compiled, ALL).changelog).toEqual(compiled.changelog);
  });

  it('keeps the effective rules players need', () => {
    const { killers } = projectPublicRuleset(compiled, { showGroups: false });
    const { the_nurse: source } = compiled.killers;
    expect(killers.the_nurse!.rules.survivor_perks.banned).toEqual(source!.rules.survivor_perks.banned);
    expect(killers.the_nurse!.teamConstraints).toMatchObject({ maxPerkRepetition: 1, itemTypeCaps: { med_kit: 1 } });
  });

  it('only names pool and hotfix layers while any layer is hidden', () => {
    for (const hidden of ['showGroups', 'showGeneralRules', 'showKillerOverrides'] as const) {
      const { killers } = projectPublicRuleset(compiled, { ...ALL, [hidden]: false });
      const entries = Object.values(killers).flatMap((killer) =>
        Object.values(killer.rules).flatMap((rules) => Object.values(rules.provenance!)),
      );
      expect(new Set(entries.map((entry) => entry.layer))).toEqual(new Set(['pool', 'hotfix']));
      expect(killers.the_nurse!.teamConstraints.provenance).toBeUndefined();
    }
  });

  it('does not reveal layers through combo order', () => {
    const { killers } = projectPublicRuleset(compiled, { showGroups: false });
    expect(killers.the_nurse!.survivorCombos).toEqual([
      { perks: ['alert', 'kindred'] },
      { perks: ['balanced_landing', 'lithe'] },
    ]);
  });

  it('drops general rules when they are hidden', () => {
    const projection = projectPublicRuleset(compiled, { showGeneralRules: false });
    expect(projection.general).toBeUndefined();
    expect(projection.baseline).toBeUndefined();
  });

  it('shows everything when fully public', () => {
    const projection = projectPublicRuleset(compiled, ALL);
    expect(projection.groups!.map((group) => group.slug)).toEqual(['s-tier', 'a-tier']);
    expect(projection.killers.the_nurse).toMatchObject({
      groupSlugs: ['s-tier'],
      overrides: { rules: { killer_perks: { blacklist: [{ slug: 'eruption', except: [] }] } } },
    });
    expect(projection.killers.the_nurse!.rules.survivor_perks.provenance!.adrenaline!.reason).toBe('Private rationale');
  });

  it('withholds YAML comments unless downloads are allowed', () => {
    const projection = projectPublicRuleset(compiled, { ...ALL, allowDataDownload: false });
    expect(JSON.stringify(projection)).not.toContain('Private rationale');
    expect(projection.killers.the_nurse!.rules.survivor_perks.provenance!.adrenaline).toEqual({
      status: 'banned',
      layer: 'general',
      file: 'general.yaml',
      checks: [
        { outcome: 'banned', kind: 'blacklist', layer: 'general', file: 'general.yaml', path: ['survivor', 'perks', 'blacklist', 0] },
      ],
    });
    const lithe = projection.killers.the_nurse!.rules.survivor_perks.provenance!.lithe!;
    expect(lithe.checks).toMatchObject([{ outcome: 'exempt', exception: { group: 's-tier' } }]);
    expect(JSON.stringify(lithe)).not.toContain('S Tier needs it');
  });

  it('never copies the internal hotfix lists', () => {
    expect(projectPublicRuleset(compiled).hotfix).toEqual({ reason: '[hidden] exploit', notes: undefined });
  });

  it('works with the validator and exporter', () => {
    const projection = JSON.parse(JSON.stringify(projectPublicRuleset(compiled, { showGeneralRules: false })));
    const build = {
      mode: 'solo_survivor',
      againstKillerSlug: 'the_nurse',
      survivor: { perks: ['bond', 'wicked'], addons: [], item: 'flashlight' },
    } as const;
    const against = (slug: string | null) =>
      validateBuild({ ...build, survivor: { ...build.survivor, perks: [...build.survivor.perks], addons: [] }, againstKillerSlug: slug }, projection, catalog).violations;
    expect(against('the_nurse').map((v) => [v.code, v.provenance?.layer])).toEqual([
      ['perk_banned', undefined],
      ['perk_out_of_pool', 'pool'],
      ['item_banned', 'hotfix'],
    ]);
    expect(against(null).map((v) => v.code)).toEqual(['perk_out_of_pool']);
    expect(exportRulesetText(projection, { catalog })).not.toMatch(/group/i);
  });
});

describe('the export policy', () => {
  const manifest = (visibility: string) =>
    workspace({ ...files, 'manifest.yaml': `${workspace()['manifest.yaml']!.replace(/visibility:[^]*$/, '')}\nvisibility: ${visibility}\n` });

  it('has three levels, which the two flags spell out', () => {
    for (const policy of EXPORT_POLICIES) expect(exportPolicyOf(exportFlags(policy))).toBe(policy);
    expect(EXPORT_POLICIES.map(exportFlags)).toEqual([
      { allowTextExport: false, allowDataDownload: false },
      { allowTextExport: true, allowDataDownload: false },
      { allowTextExport: true, allowDataDownload: true },
    ]);
  });

  it('keeps what a policy without the text flag allowed', () => {
    expect(exportPolicyOf({})).toBe('text');
    expect(exportPolicyOf({ allowDataDownload: false })).toBe('text');
    expect(exportPolicyOf({ allowDataDownload: true })).toBe('data');
    expect(compile(manifest('{ allow_data_download: true }')).visibility).toMatchObject(exportFlags('data'));
  });

  it('lets the restriction win in a stored contradiction, comments included', () => {
    const contradiction = { ...ALL, allowTextExport: false };
    expect(exportPolicyOf(contradiction)).toBe('view');
    expect(completeVisibility(contradiction).allowDataDownload).toBe(false);
    expect(JSON.stringify(projectPublicRuleset(compiled, contradiction))).not.toContain('Private rationale');
  });

  it('compiles viewing only, and refuses source data without the text', () => {
    expect(compile(manifest('{ allow_text_export: false }')).visibility).toMatchObject(exportFlags('view'));
    const { ok, diagnostics } = compileRuleset(manifest('{ allow_text_export: false, allow_data_download: true }'), { catalog });
    expect(ok).toBe(false);
    expect(diagnostics.filter(({ severity }) => severity === 'error')).toMatchObject([
      { file: 'manifest.yaml', message: expect.stringContaining('allow_text_export') },
    ]);
  });

  it('still projects the rules when only viewing is allowed', () => {
    const projection = projectPublicRuleset(compiled, { ...ALL, ...exportFlags('view') });
    const text = projectPublicRuleset(compiled, { ...ALL, ...exportFlags('text') });
    expect({ ...projection, visibility: null }).toEqual({ ...text, visibility: null });
  });

  it('is no difference to a ruleset compiled before the flag, unless it changes', () => {
    const { allowTextExport: _, ...stored } = compiled.visibility;
    const old = { ...compiled, visibility: stored } as CompiledRuleset;
    expect(diffCompiledRulesets(old, compiled, catalog).hasChanges).toBe(false);
    expect(hasSamePublicContent(old, compiled, {}, catalog)).toBe(true);
    expect(projectPublicRuleset(old)).toEqual(projectPublicRuleset(compiled));
    const closed = { ...compiled, visibility: { ...compiled.visibility, allowTextExport: false } };
    expect(diffCompiledRulesets(old, closed, catalog).metadata.visibility?.after).toMatchObject(exportFlags('view'));
  });
});
