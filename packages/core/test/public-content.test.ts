import { describe, expect, it } from 'vitest';
import { type BalancingFileMap, hasSamePublicContent, type VisibilityPolicy } from '../src/index.js';
import { catalog, compile, GROUPS, workspace } from './fixture.js';

const GENERAL = 'survivor:\n  perks:\n    blacklist:\n      - dead_hard # Too strong\n';
const CHANGELOG = '---\nversion: "v1.0.0"\n---\n\n- First.\n';
const base: BalancingFileMap = { 'groups/assignment.yaml': GROUPS, 'general.yaml': GENERAL, 'changelog/v1.0.0.md': CHANGELOG };

const same = (after: BalancingFileMap, visibility?: Partial<VisibilityPolicy>) =>
  hasSamePublicContent(compile(workspace(base)), compile(workspace({ ...base, ...after })), visibility, catalog);

describe('hasSamePublicContent', () => {
  it('ignores plain comments and formatting', () => {
    expect(same({})).toBe(true);
    expect(same({ 'general.yaml': `# A note\n\n${GENERAL.replace('- dead_hard', '-   "dead_hard"')}` })).toBe(true);
  });

  it('notices rules, notes and the changelog', () => {
    expect(same({ 'general.yaml': `${GENERAL}      - lithe\n` })).toBe(false);
    expect(same({ 'general.yaml': `notes: Have fun\n${GENERAL}` })).toBe(false);
    expect(same({ 'changelog/v1.0.0.md': `${CHANGELOG}- Second.\n` })).toBe(false);
  });

  it('counts the reason of a rule only while players can see it', () => {
    const reworded = { 'general.yaml': GENERAL.replace('Too strong', 'Far too strong') };
    const open = { showGeneralRules: true, showGroups: true, showKillerOverrides: true };
    expect(same(reworded, { ...open, allowDataDownload: false })).toBe(true);
    expect(same(reworded, { ...open, allowDataDownload: true })).toBe(false);
  });

  it('ignores the version tag that a publication was given', () => {
    const before = compile(workspace(base));
    expect(hasSamePublicContent({ ...before, version: 'v1.0.0+gh.abc1234' }, before, {}, catalog)).toBe(true);
  });
});
