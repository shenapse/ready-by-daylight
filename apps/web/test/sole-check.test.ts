import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { type AnyRuleset, type BuildLoadout, type BuildMode, compileRuleset, createStarterWorkspace } from '@rbd/core';
import { describe, expect, it } from 'vitest';
import { againstKiller, createTestBuild } from '../src/components/preview/BuildTester.js';
import { SoleCheckControl, SurvivorSizeControl, TeamOfOneNotice } from '../src/components/SurvivorTeamControls.js';
import { I18nProvider } from '../src/i18n/index.js';
import { createEmptySurvivorSlot, createInitialBuild, normalizeRoster, soleChecksDiffer } from '../src/lib/buildState.js';

function compile(files: Record<string, string>): AnyRuleset {
  const { ruleset, diagnostics } = compileRuleset({ ...createStarterWorkspace({ slug: 'cup' }), ...files });
  if (!ruleset) throw new Error(JSON.stringify(diagnostics));
  return ruleset;
}

const general = (count: number, maxSurvivors = 4) => `
team_constraints:
  max_survivors: ${maxSurvivors}
survivor:
  perks:
    require:
      - slug: borrowed_time
        count: ${count}
`;

function builds(perks: string[] = [], againstKillerSlug: string | null = null): BuildLoadout[] {
  const survivor = { ...createEmptySurvivorSlot(), perks: [0, 1, 2, 3].map((i) => perks[i] ?? null) };
  return [
    { mode: 'solo_survivor', againstKillerSlug, survivor },
    { mode: 'survivor_squad', againstKillerSlug, survivors: [survivor] },
  ];
}

const html = (element: ReactElement): string => renderToStaticMarkup(createElement(I18nProvider, null, element));
const render = (build: BuildLoadout, ruleset: AnyRuleset | null): string =>
  html(createElement(SoleCheckControl, { build, onChange: () => undefined, ruleset }));

describe('the check of a single Survivor', () => {
  const required = compile({ 'general.yaml': general(1) });

  it('is offered in either mode while an unmet requirement tells them apart', () => {
    const [personal, team] = builds();
    for (const build of [personal!, team!]) {
      expect(soleChecksDiffer(build, required)).toBe(true);
      expect(render(build, required).match(/<button/g)).toHaveLength(2);
    }
    expect(render(personal!, required)).toMatch(/aria-pressed="true"[^>]*>My build only/);
    expect(render(team!, required)).toMatch(/aria-pressed="true"[^>]*>Whole team of 1/);
  });

  it.each<[string, AnyRuleset | null, string[]]>([
    ['there is no ruleset', null, []],
    ['nothing is required', compile({ 'general.yaml': '' }), []],
    ['the equipment already meets the requirement', required, ['borrowed_time']],
    ['other violations are the same in both', required, ['borrowed_time', 'borrowed_time']],
    ['a team has one Survivor at most', compile({ 'general.yaml': general(1, 1) }), []],
    ['even a full team falls short', compile({ 'general.yaml': general(3, 2) }), []],
  ])('leaves nothing on the page when %s', (_, ruleset, perks) => {
    for (const build of builds(perks)) {
      expect(soleChecksDiffer(build, ruleset)).toBe(false);
      expect(render(build, ruleset)).toBe('');
    }
  });

  it('follows the rules of the selected Killer', () => {
    const ruleset = compile({
      'general.yaml': '',
      'killers/the_nurse.yaml': 'killer: the_nurse\nsurvivor:\n  perks:\n    require: [borrowed_time]\n',
    });
    for (const [killer, expected] of [['the_nurse', true], ['the_wraith', false], [null, false]] as const) {
      for (const build of builds([], killer)) expect(soleChecksDiffer(build, ruleset)).toBe(expected);
    }
  });

  it('is not offered for larger teams or Killers', () => {
    const survivors = [createEmptySurvivorSlot(), createEmptySurvivorSlot()];
    expect(render({ mode: 'survivor_squad', againstKillerSlug: null, survivors }, required)).toBe('');
    expect(render(createInitialBuild('solo_killer'), required)).toBe('');
  });

  it("is kept while an author's build moves to another killer", () => {
    expect(againstKiller({ ...createTestBuild(), soleCheck: 'team' }, 'the_nurse').soleCheck).toBe('team');
  });
});

describe('an opened team of one', () => {
  it('is named, with a way to a personal build, and nothing else is', () => {
    const [personal, team] = builds();
    const notice = (build: BuildLoadout) => html(createElement(TeamOfOneNotice, { build, onChange: () => undefined }));
    expect(notice(team!)).toContain('full team of one');
    expect(notice(team!)).toContain('Check as my build only');
    expect(notice(personal!)).toBe('');
    expect(notice(createInitialBuild('survivor_squad'))).toBe('');
    expect(notice(createInitialBuild('solo_killer'))).toBe('');
  });
});

describe('the size of a watched build', () => {
  const size = (build: BuildLoadout, lockedMode: BuildMode | null) =>
    html(createElement(SurvivorSizeControl, { build, roster: normalizeRoster(null), onChange: () => undefined, ruleset: null, lockedMode }));

  it('is fixed for a personal build only', () => {
    const [personal, team] = builds();
    expect(size(personal!, 'solo_survivor').match(/disabled=""/g)).toHaveLength(3);
    expect(size(personal!, null)).not.toContain('disabled=""');
    for (const mode of ['survivor_squad', 'full_squad'] as const) expect(size(team!, mode)).not.toContain('disabled=""');
  });
});
