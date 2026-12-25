import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { compileRuleset, mutateEntityRule, mutateRuleException } from '@rbd/core';
import { PreviewContext, type PreviewContextValue } from '../src/components/preview/context.js';
import { FinalVerdict } from '../src/components/preview/edit/FinalVerdict.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { SAMPLE_LEAGUE_FILES } from '../src/lib/sampleLeagueFiles.js';
import { finalVerdicts, matchupImpact } from '../src/lib/entityImpact.js';

const base = { ...SAMPLE_LEAGUE_FILES };
const rulesetOf = (files: typeof base) => compileRuleset({ ...files }).ruleset!;
const ruleset = rulesetOf(base);
const PERKS = 'survivor_perks';
const playable = Object.values(ruleset.killers).filter(({ status }) => status === 'allowed');
// A perk that every playable killer's matches allow, so that each edit below starts from nothing.
const perk = playable[0]!.rules[PERKS].allowed.find((slug) => playable.every(({ rules }) => rules[PERKS].allowed.includes(slug)))!;
const ban = (files: typeof base) => mutateEntityRule(files, { scope: { kind: 'general' }, category: PERKS, slugs: [perk], action: 'ban' });

describe('the effect of an edit', () => {
  it('names the killers that lose the entity, and none when another rule banned it before', () => {
    const banned = rulesetOf(ban(base));
    expect(matchupImpact(ruleset, banned, PERKS, [perk])[0]!.lost).toHaveLength(playable.length);
    const again = rulesetOf(mutateEntityRule(ban(base), { scope: { kind: 'killer', killerSlug: playable[0]!.killerSlug }, category: PERKS, slugs: [perk], action: 'ban' }));
    expect(matchupImpact(banned, again, PERKS, [perk])[0]!.lost).toEqual([]);
  });

  it('tells what lifting a ban allows again, and what another rule keeps out', () => {
    const [first] = playable;
    const general = rulesetOf(ban(base));
    expect(matchupImpact(general, ruleset, PERKS, [perk])[0]).toMatchObject({ lost: [], blocked: [] });
    expect(matchupImpact(general, ruleset, PERKS, [perk])[0]!.gained).toHaveLength(playable.length);
    const scope = { kind: 'killer', killerSlug: first!.killerSlug } as const;
    const both = mutateEntityRule(ban(base), { scope, category: PERKS, slugs: [perk], action: 'ban' });
    // Lifting the General ban leaves the killer's own.
    const lifted = rulesetOf(mutateEntityRule(both, { scope: { kind: 'general' }, category: PERKS, slugs: [perk], action: 'unban' }));
    const impact = matchupImpact(rulesetOf(both), lifted, PERKS, [perk])[0]!;
    expect(impact.gained).toHaveLength(playable.length - 1);
    expect(impact.blocked).toEqual([first!.killerSlug]);
    // Lifting the killer's own concerns nobody else, and changes nothing under the General ban.
    expect(matchupImpact(rulesetOf(both), general, PERKS, [perk], scope)[0]).toMatchObject({ gained: [], blocked: [first!.killerSlug] });
  });

  it('keeps the killers of one group apart when an exception tells them apart', () => {
    const killerSlug = playable[0]!.killerSlug;
    const files = mutateRuleException(ban(base), { scope: { kind: 'general' }, category: PERKS, restriction: { kind: 'blacklist', slug: perk }, target: { killer: killerSlug }, action: 'add' });
    const { rows } = finalVerdicts(rulesetOf(files), PERKS, perk);
    expect(rows.filter(({ status }) => status === 'allowed').flatMap(({ killers }) => killers)).toEqual([killerSlug]);
    expect(rows.flatMap(({ killers }) => killers)).toHaveLength(playable.length);
  });
});

describe('the final verdict', () => {
  const render = (shown: typeof ruleset) => {
    const value = { ruleset: shown, gameLocale: 'en', nameOf: (_: unknown, slug: string) => slug, killerName: String, groupName: String } as unknown as PreviewContextValue;
    return renderToStaticMarkup(createElement(I18nProvider, null, createElement(PreviewContext.Provider, { value }, createElement(FinalVerdict, { category: PERKS, slug: perk }))));
  };
  const text = (key: string, params?: Record<string, string>) => formatMessage('en', `studio.edit.verdict.${key}`, params);

  it('says in words whose rule bans it, and keeps files and entries in the details', () => {
    const html = render(rulesetOf(ban(base)));
    expect(html).toContain(text('ground.banned', { who: formatMessage('en', 'explorer.tab.general') }));
    expect(html.indexOf('general.yaml')).toBeGreaterThan(html.indexOf('<details'));
  });

  it('does not repeat that nothing restricts it', () => {
    const open = finalVerdicts(ruleset, PERKS, perk);
    expect(open.rows).toHaveLength(1);
    expect(render(ruleset).split(text('ground.none'))).toHaveLength(2);
  });
});
