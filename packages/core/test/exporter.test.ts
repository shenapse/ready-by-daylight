import { describe, expect, it } from 'vitest';
import { exportRulesetText, projectPublicRuleset } from '../src/index.js';
import { catalog, compile, GROUPS, workspace } from './fixture.js';

const ruleset = compile(
  workspace({
    'manifest.yaml': 'schema_version: 3\nslug: cup\nname: { en: Cup, ja: カップ }\ncatalog_version: "2026.12.1"\n',
    'pool.yaml': 'until_chapter: chapter_34\n',
    'general.yaml': `
notes: { en: Play fair., ja: 公平に。 }
team_constraints: { max_perk_repetition: 1, item_type_caps: { med_kit: 2 } }
survivor:
  perks:
    blacklist:
      - dead_hard
      - { slug: adrenaline, except: [{ group: s-tier }] }
  items: { whitelist: [camping_aid_kit] }
killer:
  combo_perks_ban:
    - { perks: [eruption, deadlock], except: [{ group: a-tier }] }
`,
    'groups/assignment.yaml': GROUPS,
    'groups/s-tier.yaml': 'team_constraints: { item_type_caps: { med_kit: 1 } }\n',
    'killers/the_nurse.yaml': 'maps: [coal_tower]\nnotes: { en: Browns only., ja: 茶のみ。 }\npower_addons: { whitelist: [plaid_flannel] }\n',
    'killers/the_oni.yaml': 'disabled: true\n',
    'changelog/v1.2.0.md': 'x',
  }),
);

const section = (text: string, heading: string) => text.split(`\n${heading}\n`)[1]!.split('\n\n')[0]!.trim();

describe('exportRulesetText', () => {
  it('writes Discord Markdown in English', () => {
    const text = exportRulesetText(ruleset, { audience: 'author', catalog });
    expect(text.startsWith('# Cup (v1.2.0)\n')).toBe(true);
    expect(text).toContain('- **Content up to and including:** Chapter 34');
    expect(section(text, '## General rules')).toBe(
      [
        'Play fair.',
        '- **Copies of one perk per Survivor team:** 1',
        '- **Items per team:** Med-Kit ×2',
        '- **Banned Survivor perks:** Adrenaline (except against S Tier), Dead Hard',
        '- **Only these items are allowed:** Camping Aid Kit',
        '- **Banned combinations:** Eruption + Deadlock (except against A Tier)',
      ].join('\n'),
    );
    expect(section(text, '### The Nurse')).toBe(
      [
        'Browns only.',
        '- **Groups:** S Tier',
        '- **Maps:** Coal Tower',
        '- **Only these power add-ons are allowed:** Plaid Flannel',
        '- **Allowed Survivor perks:** Adrenaline',
        '- **Items per team:** Med-Kit ×1',
      ].join('\n'),
    );
    expect(section(text, '### The Trapper')).toContain('- **Combinations allowed again:** Eruption + Deadlock');
    expect(section(text, '### The Wraith')).toBe('Same as the general rules.');
    expect(section(text, '## Killers')).toBe('- **Not playable:** The Oni');
    expect(text).not.toContain('### The Oni');
  });

  it('localizes labels, names and notes, falling back to English names', () => {
    const text = exportRulesetText(ruleset, { audience: 'author', catalog, locale: 'ja' });
    expect(text.startsWith('# カップ (v1.2.0)\n')).toBe(true);
    expect(text).toContain('- **禁止サバイバーパーク：**アドレナリン (Sティア戦を除く)、デッド・ハード');
    expect(text).toContain('### ナース\n茶のみ。\n- **グループ：**Sティア');
    expect(text).toContain('医療キット ×2');
    expect(text).toContain('### The Wraith');
  });

  it('lists Killers by name in the language of the text', () => {
    const text = exportRulesetText(ruleset, { audience: 'author', catalog, locale: 'ja' });
    expect(text.indexOf('### トラッパー')).toBeLessThan(text.indexOf('### ナース'));
    const english = exportRulesetText(ruleset, { audience: 'author', catalog });
    expect(english.indexOf('### The Nurse')).toBeLessThan(english.indexOf('### The Trapper'));
  });

  it('writes plain text without Markdown', () => {
    const text = exportRulesetText(ruleset, { audience: 'author', catalog, format: 'plain_text' });
    expect(text).not.toMatch(/\*\*|^#/m);
    expect(text).toContain('General rules\n-------------');
    expect(text).toContain('[The Nurse]');
  });

  it('leaves out by default what the visibility settings hide', () => {
    // Groups are hidden unless the manifest shows them.
    const text = exportRulesetText(ruleset, { catalog });
    expect(text).not.toMatch(/S Tier|A Tier|Groups/);
    expect(text).toContain('- **Banned Survivor perks:** Adrenaline, Dead Hard');
    expect(section(text, '### The Nurse')).toContain('- **Allowed Survivor perks:** Adrenaline');
    expect(text).toBe(exportRulesetText(projectPublicRuleset(ruleset), { catalog }));
  });

  it.each(['discord_markdown', 'plain_text'] as const)('still tells players what applies to each killer with every layer hidden (%s)', (format) => {
    const visibility = { ...ruleset.visibility, showGeneralRules: false, showGroups: false, showKillerOverrides: false };
    const text = exportRulesetText({ ...ruleset, visibility }, { catalog, format });
    expect(text).not.toMatch(/S Tier|A Tier|Groups|General rules|Play fair/);
    expect(text).toContain('Plaid Flannel');
    expect(text).toMatch(/Banned Survivor perks:(\*\*)? Dead Hard/);
    expect(text).toContain('Deadlock + Eruption');
  });

  it('spells out full rules per killer when general rules and groups are hidden', () => {
    const text = exportRulesetText(projectPublicRuleset(ruleset, { showGeneralRules: false }), { catalog });
    expect(text).not.toMatch(/General rules|Group/);
    expect(section(text, '### The Wraith')).toContain('- **Banned Survivor perks:** Adrenaline, Dead Hard');
  });

  it('neutralizes Discord pings, mentions, masked links, and structure breaks in organizer text', () => {
    const hostile = compile(
      workspace({
        'manifest.yaml': `
schema_version: 3
catalog_version: "2026.12.1"
slug: hostile
name: "Cup @everyone\\n# Fake [link](https://evil.example)"
description: "Ping @here and @EVERYONE <@123> <@!456> <@&789> <#101> \\\\<@222>"
`,
        'general.yaml': `
notes: |
  [Log in](https://evil.example) **bold** ||spoiler|| \`code\`
  # Fake heading
  >>> multiline quote
  -# subtext
  + fake bullet
`,
        'groups/assignment.yaml': `
groups:
  - slug: s-tier
    name: "Top @here [click](https://evil.example)\\n## Inject"
assignments:
  s-tier: [the_nurse]
`,
        'changelog/v1.0.0.md': 'x',
      }),
    );
    const withHotfix = {
      ...hostile,
      version: 'v1.0.0\n@everyone',
      hotfix: { reason: 'Emergency @here [verify](https://evil.example)\n> quote' },
    };

    const md = exportRulesetText(withHotfix, { catalog, format: 'discord_markdown' });
    expect(md).not.toMatch(/@(?:everyone|here)\b/i);
    expect(md).toContain('@\u200Beveryone');
    expect(md).toContain('@\u200Bhere');
    expect(md).toContain('@\u200BEVERYONE');
    expect(md).toContain('\\<@123>');
    expect(md).toContain('\\<@!456>');
    expect(md).toContain('\\<@&789>');
    expect(md).toContain('\\<#101>');
    // The literal backslash in input is escaped first so it cannot unescape `<@222>`.
    expect(md).toContain('\\\\\\<@222>');
    expect(md).toContain('\\[Log in\\](https://evil.example)');
    expect(md).toContain('\\*\\*bold\\*\\*');
    expect(md).toContain('\\|\\|spoiler\\|\\|');
    expect(md).toContain('\\`code\\`');
    expect(md).toContain('\n\\# Fake heading');
    expect(md).toContain('\n\\>>> multiline quote');
    expect(md).toContain('\n\\-# subtext');
    expect(md).toContain('\n\\+ fake bullet');
    expect(md).not.toMatch(/^# Fake /m);
    expect(md).not.toMatch(/^## Inject/m);
    expect(md).toContain('- **Emergency hotfix:** Emergency @\u200Bhere \\[verify\\](https://evil.example) > quote');

    const plain = exportRulesetText(withHotfix, { catalog, format: 'plain_text' });
    expect(plain).not.toMatch(/@(?:everyone|here)\b/i);
    expect(plain).toContain('<\u200B@123>');
    expect(plain).toContain('<\u200B@!456>');
    expect(plain).toContain('<\u200B@&789>');
    expect(plain).toContain('<\u200B#101>');
  });
});
