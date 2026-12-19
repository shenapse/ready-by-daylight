import { describe, expect, it } from 'vitest';
import { compileRuleset, parseWorkspace, validateWorkspace } from '../src/index.js';
import { catalog, MANIFEST, TIERS, workspace } from './fixture.js';

const check = (files: Record<string, string>) => validateWorkspace(workspace(files), catalog);

describe('workspace structure', () => {
  it('accepts a minimal two-file workspace', () => {
    expect(check({})).toEqual([]);
  });

  it('requires manifest.yaml and general.yaml', () => {
    expect(validateWorkspace({}, catalog).map((d) => [d.code, d.file])).toEqual([
      ['missing_file', 'general.yaml'],
      ['missing_file', 'manifest.yaml'],
    ]);
  });

  it('normalizes ./ and backslash paths and rejects paths outside the workspace', () => {
    const files = { './manifest.yaml': MANIFEST, 'general.yaml': '', 'tiers\\assignment.yaml': TIERS };
    expect(validateWorkspace(files, catalog)).toEqual([]);
    expect(check({ '../evil.yaml': '' })[0]).toMatchObject({ code: 'invalid_path', severity: 'error' });
  });

  it('warns about YAML files that would be silently ignored', () => {
    const [yml, typo] = check({ 'pool.yml': '', 'genral.yaml': '', 'README.md': 'hi', '.github/ci.yaml': '' }).reverse();
    expect(yml).toMatchObject({ code: 'unknown_file', severity: 'warning', suggestions: ['pool.yaml'] });
    expect(typo).toMatchObject({ code: 'unknown_file', file: 'genral.yaml' });
  });

  it('treats keys without a value as unset', () => {
    expect(check({ 'pool.yaml': 'until_chapter:\ndisabled_perks:\n', 'general.yaml': 'survivor:\n  perks:\n    ban:\n' })).toEqual([]);
  });
});

describe('diagnostics', () => {
  it('reports syntax errors with line and column', () => {
    const [diagnostic] = check({ 'general.yaml': 'survivor:\n  perks: [dead_hard\nkiller: {}\n' });
    expect(diagnostic).toMatchObject({ severity: 'error', code: 'yaml_syntax_error', file: 'general.yaml' });
    expect(diagnostic!.line).toBeGreaterThanOrEqual(2);
  });

  it('points unknown slugs at their list item and suggests the fix', () => {
    const yaml = 'survivor:\n  perks:\n    ban:\n      - unbreakable\n      - ded_hard # typo\n';
    expect(check({ 'general.yaml': yaml })).toEqual([
      {
        severity: 'error',
        code: 'unknown_slug',
        file: 'general.yaml',
        line: 5,
        column: 9,
        message: 'Unknown Survivor perk "ded_hard". Did you mean "dead_hard"?',
        suggestions: ['dead_hard'],
      },
    ]);
  });

  it.each([
    ['Dead Hard', 'survivor', 'dead_hard'],
    ['デッド・ハード', 'survivor', 'dead_hard'],
    ['pain_resonance', 'killer', 'scourge_hook_pain_resonance'],
  ])('suggests a slug for the display name or fragment %s', (input, role, expected) => {
    const [diagnostic] = check({ 'general.yaml': `${role}:\n  perks:\n    ban: ["${input}"]\n` });
    expect(diagnostic!.suggestions?.[0]).toBe(expected);
  });

  it('does not suggest killers that merely share the "the_" prefix', () => {
    const suggestions = (slug: string) => check({ 'pool.yaml': `disabled_killers: [${slug}]\n` })[0]!.suggestions;
    expect(suggestions('the_nuse')).toEqual(['the_nurse']);
    expect(suggestions('nurse')).toEqual(['the_nurse']);
    expect(suggestions('the_wesker')).toBeUndefined();
  });

  it('never resolves slugs to object prototype members', () => {
    const [diagnostic] = check({ 'pool.yaml': 'disabled_perks: [constructor]\n' });
    expect(diagnostic).toMatchObject({ code: 'unknown_slug' });
  });

  it('suggests corrections for unknown keys and enum values', () => {
    const diagnostics = check({
      'general.yaml': 'survivr: {}\nsurvivor:\n  item_addons:\n    ban_rarities: [ultra_rar]\n',
    });
    expect(diagnostics).toMatchObject([
      { code: 'unknown_key', line: 1, column: 1, suggestions: ['survivor'] },
      { code: 'schema_violation', line: 4, column: 20, suggestions: ['ultra_rare'] },
    ]);
  });

  it.each([
    ['killer:\n  perks: {}\n  power_addons:\n    ban_rarities: [ultra_rare]\n', 3, 3],
    ['power_addons: { ban: [matchbox] }\n', 1, 1],
  ])('sends power add-on rules in general.yaml to tier and killer files', (yaml, line, column) => {
    const [diagnostic, ...others] = check({ 'general.yaml': yaml });
    expect(others).toEqual([]);
    expect(diagnostic).toMatchObject({ severity: 'error', code: 'misplaced_key', file: 'general.yaml', line, column });
    expect(diagnostic!.message).toMatch(/tiers\/<tier>\.yaml or killers\/<killer>\.yaml/);
  });

  it('finds unknown keys inside the killer block', () => {
    const [diagnostic] = check({ 'killers/the_nurse.yaml': 'killer:\n  perkz:\n    ban: []\n' });
    expect(diagnostic).toMatchObject({ code: 'unknown_key', line: 2, suggestions: ['perks'] });
  });

  it('rejects perks of the other role and add-ons of another killer', () => {
    const diagnostics = check({
      'general.yaml': 'survivor:\n  perks:\n    ban: [hex_ruin]\n',
      'killers/the_nurse.yaml': 'killer: the_nurse\npower_addons:\n  ban: [padded_jaws]\n',
    });
    expect(diagnostics.map((d) => d.code)).toEqual(['wrong_role', 'wrong_killer_addon']);
  });

  it('checks item types, perk tags and impossible dates', () => {
    const diagnostics = check({
      'general.yaml':
        'team_constraints:\n  item_type_caps:\n    medkit: 1\n  team_perk_tag_caps:\n    boons: 1\n',
      'pool.yaml': 'until_date: "2026-02-30"\n',
    });
    expect(diagnostics).toMatchObject([
      { code: 'unknown_item_type', line: 3, column: 5, suggestions: ['med_kit'] },
      { code: 'unknown_perk_tag', line: 5, suggestions: ['boon'] },
      { code: 'schema_violation', file: 'pool.yaml', line: 1, column: 13 },
    ]);
  });

  it('warns, without failing, when a rule references an out-of-pool entity', () => {
    const files = workspace({
      'pool.yaml': 'until_chapter: chapter_34\n',
      'general.yaml': 'survivor:\n  perks:\n    allow: [wicked]\n',
    });
    const result = compileRuleset(files, { catalog });
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toMatchObject([
      { severity: 'warning', code: 'out_of_pool_reference', file: 'general.yaml', line: 3 },
    ]);
    expect(result.ruleset!.baseline.rules.survivor_perks.outOfPool).toContain('wicked');
  });

  it('warns about slugs that are both banned and allowed', () => {
    const [diagnostic] = check({
      'general.yaml': 'survivor:\n  perks:\n    ban: [lithe]\n    allow: [lithe]\n',
    });
    expect(diagnostic).toMatchObject({ severity: 'warning', code: 'conflicting_rule', line: 4 });
  });

  it('lists errors before warnings', () => {
    const severities = check({ 'a.yaml': '', 'general.yaml': 'nope: 1\n' }).map((d) => d.severity);
    expect(severities).toEqual(['error', 'warning']);
  });

  it('survives alias bombs', () => {
    const bomb = `a: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: [*c,*c,*c,*c,*c,*c,*c,*c,*c]\n`;
    expect(check({ 'general.yaml': bomb })[0]).toMatchObject({ code: 'yaml_syntax_error' });
  });
});

describe('tiers', () => {
  it('rejects killers assigned to more than one tier', () => {
    const files = { 'tiers/assignment.yaml': TIERS.replace('- the_trapper', '- the_trapper\n    - the_nurse') };
    expect(check(files)).toMatchObject([
      { severity: 'error', code: 'duplicate_tier_assignment', line: 11, column: 7 },
    ]);
  });

  it('rejects assignments and tier files for undeclared tiers', () => {
    const diagnostics = check({
      'tiers/assignment.yaml': `${TIERS}  b-tier: []\n`,
      'tiers/s-teir.yaml': 'tier: s-teir\n',
    });
    expect(diagnostics).toMatchObject([
      { code: 'undeclared_tier', file: 'tiers/assignment.yaml', line: 11, column: 3 },
      { code: 'undeclared_tier', file: 'tiers/s-teir.yaml', suggestions: ['s-tier'] },
    ]);
  });

  it('rejects files whose declared slug does not match their name', () => {
    const diagnostics = check({ 'killers/the_nurse.yaml': 'killer: the_blight\n' });
    expect(diagnostics).toMatchObject([{ code: 'file_name_mismatch', line: 1, column: 9 }]);
  });

  it('rejects the same killer rules written in both styles', () => {
    const yaml = 'killer:\n  slug: the_nurse\n  perks: { ban: [eruption] }\nkiller_perks: { ban: [hex_ruin] }\n';
    expect(check({ 'killers/the_nurse.yaml': yaml })).toMatchObject([
      { code: 'duplicate_definition', line: 4 },
    ]);
  });
});

describe('changelog', () => {
  it('parses frontmatter and sorts newest version first', () => {
    const { workspace: parsed, diagnostics } = parseWorkspace(
      workspace({
        'changelog/v1.9.0.md': '---\nversion: "v1.9.0"\ndate: "2026-01-01"\n---\n\n- Old\n',
        'changelog/v1.10.0.md':
          '---\r\nversion: "v1.10.0"\r\ntitle: { en: New, ja: 新 }\r\n---\r\n- New\r\n\r\n---\r\n\r\nrest\r\n',
        'changelog/v1.10.0-rc1.md': '- No frontmatter',
      }),
      catalog,
    );
    expect(diagnostics).toEqual([]);
    expect(parsed.changelog).toMatchObject([
      { version: 'v1.10.0', title: { en: 'New', ja: '新' }, body: '- New\r\n\r\n---\r\n\r\nrest' },
      { version: 'v1.10.0-rc1', body: '- No frontmatter' },
      { version: 'v1.9.0', date: '2026-01-01', body: '- Old' },
    ]);
  });

  const entries = (files: Record<string, string>) => {
    const { workspace: parsed, diagnostics } = parseWorkspace(workspace(files), catalog);
    expect(diagnostics).toEqual([]);
    return parsed.changelog;
  };

  it('merges the language files of a version', () => {
    expect(
      entries({
        'changelog/v1.0.0.md': '---\ntitle: Launch\n---\nHello',
        'changelog/v1.0.0.ja.md': '---\ndate: "2026-01-01"\ntitle: 開幕\n---\nこんにちは',
        'changelog/v1.0.0.pt-BR.md': 'Olá',
        'changelog/v1.0.0.zh-Hans.md': '---\ntitle: { en: Ignored, ko: 출시 }\n---\n\n',
        'changelog/v1.1.0.md': 'Plain',
        'changelog/v1.1.0.xx.md': 'Not a locale',
      }),
    ).toEqual([
      { version: 'v1.1.0.xx', body: 'Not a locale', file: 'changelog/v1.1.0.xx.md' },
      { version: 'v1.1.0', body: 'Plain', file: 'changelog/v1.1.0.md' },
      {
        version: 'v1.0.0',
        date: '2026-01-01',
        title: { en: 'Launch', ko: '출시', ja: '開幕' },
        body: { en: 'Hello', ja: 'こんにちは', 'pt-BR': 'Olá' },
        file: 'changelog/v1.0.0.md',
      },
    ]);
  });

  it('matches language files by frontmatter version and keeps a single plain title', () => {
    expect(
      entries({
        'changelog/launch.md': '---\nversion: v1\ntitle: Launch\n---\n',
        'changelog/v1.ja.md': 'こんにちは',
      }),
    ).toEqual([{ version: 'v1', title: 'Launch', body: { ja: 'こんにちは' }, file: 'changelog/launch.md' }]);
    expect(entries({ 'changelog/v1.ja.md': '---\ntitle: 開幕\n---\n' })).toMatchObject([
      { title: { ja: '開幕' }, body: '' },
    ]);
  });

  it('rejects two files for the same version and language', () => {
    expect(check({ 'changelog/v1.md': 'a', 'changelog/v1.en.md': 'b', 'changelog/v1.ja.md': 'c' })).toMatchObject([
      { severity: 'error', code: 'duplicate_definition', file: 'changelog/v1.en.md', message: expect.stringContaining('changelog/v1.md') },
    ]);
    expect(
      check({ 'changelog/v1.ja.md': 'a', 'changelog/other.ja.md': '---\nversion: v1\n---\nb' }),
    ).toMatchObject([{ code: 'duplicate_definition', file: 'changelog/v1.ja.md' }]);
  });

  it('reports frontmatter problems at their line in the Markdown file', () => {
    const [diagnostic] = check({ 'changelog/v1.md': '---\nversion: "v1"\ndate: soon\n---\n' });
    expect(diagnostic).toMatchObject({ code: 'schema_violation', file: 'changelog/v1.md', line: 3, column: 7 });
  });
});
