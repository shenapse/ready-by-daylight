import { describe, expect, it } from 'vitest';
import {
  type BalancingFileMap,
  type ChangelogMutation,
  compileRuleset,
  createStarterWorkspace,
  mutateChangelog,
  MutationError,
  TEXT_LIMITS,
} from '../src/index.js';

const STARTER = createStarterWorkspace({ slug: 'cup' });
const { 'changelog/v0.1.0.md': _, ...EMPTY } = STARTER;
const changelogOf = (files: BalancingFileMap) => {
  const { ruleset, diagnostics } = compileRuleset(files);
  expect(diagnostics).toEqual([]);
  return ruleset!.changelog;
};
const upsert = (files: BalancingFileMap, mutation: Omit<ChangelogMutation, 'action'>) =>
  mutateChangelog(files, { action: 'upsert', ...mutation });

describe('mutateChangelog', () => {
  it('creates an entry that compiles to what was given', () => {
    const entry = { version: 'v1.2.0', date: '2026-12-19', title: 'Mid-season: "Nurse"\n---\n# x', body: '---\n\n- One\r\n- Two\n' };
    const files = upsert(EMPTY, entry);
    expect(changelogOf(files)).toEqual([
      { ...entry, body: '---\n\n- One\n- Two', file: 'changelog/v1.2.0.md' },
    ]);
    // A version that reads as a number stays text.
    expect(changelogOf(upsert(EMPTY, { version: '1.0', body: 'x' }))[0]!.version).toBe('1.0');
  });

  it('writes one file per language', () => {
    let files = upsert(EMPTY, { version: 'v1', locale: 'en', title: 'New', body: 'Hello' });
    files = upsert(files, { version: 'v1', locale: 'zh-Hant', body: '你好' });
    expect(Object.keys(files).filter((path) => path.startsWith('changelog/'))).toEqual([
      'changelog/v1.en.md',
      'changelog/v1.zh-Hant.md',
    ]);
    expect(changelogOf(files)).toMatchObject([{ version: 'v1', body: { en: 'Hello', 'zh-Hant': '你好' } }]);
    // Without a language, English is meant, so no second English file appears.
    expect(upsert(files, { version: 'v1', body: 'Hi' })['changelog/v1.en.md']).toContain('\nHi\n');
    expect(mutateChangelog(files, { action: 'delete', version: 'v1', locale: 'zh-Hant' })).not.toHaveProperty(['changelog/v1.zh-Hant.md']);
  });

  it('changes only what is named', () => {
    const path = 'changelog/december.md';
    const text = '---\r\n# Why\r\nversion: v1   # the tag\r\nauthor: me\r\n---\r\n\r\n\r\n- Old\r\n';
    const files = { ...EMPTY, [path]: text };
    expect(upsert(files, { version: 'v1' })).toEqual(files);
    expect(upsert(files, { version: 'v1', date: '2026-01-02' })[path]).toBe(
      '---\r\n# Why\r\nversion: v1   # the tag\r\nauthor: me\r\ndate: 2026-01-02\r\n---\r\n\r\n\r\n- Old\r\n',
    );
    expect(upsert(files, { version: 'v1', body: '- New\n- Newer' })[path]).toBe(
      '---\r\n# Why\r\nversion: v1   # the tag\r\nauthor: me\r\n---\r\n\r\n- New\r\n- Newer\r\n',
    );
    const dated = upsert(files, { version: 'v1', title: { en: 'A', ja: 'B' } });
    expect(changelogOf(dated)[0]!.title).toEqual({ en: 'A', ja: 'B' });
    expect(changelogOf(upsert(dated, { version: 'v1', title: null }))).toEqual(changelogOf(files));
  });

  it('adds frontmatter to a file without one only when it is needed', () => {
    const files = { ...EMPTY, 'changelog/v1.md': 'Old\n' };
    expect(upsert(files, { version: 'v1', body: 'New' })['changelog/v1.md']).toBe('New\n');
    expect(upsert(files, { version: 'v1', title: 'T' })['changelog/v1.md']).toBe('---\nversion: v1\ntitle: T\n---\n\nOld\n');
    expect(changelogOf(upsert(files, { version: 'v1', body: '---\ntitle: x\n---\ny' }))[0]!.body).toBe('---\ntitle: x\n---\ny');
  });

  it('deletes an entry', () => {
    expect(mutateChangelog(STARTER, { action: 'delete', version: 'v0.1.0' })).toEqual(EMPTY);
  });

  it.each<[string, ChangelogMutation, RegExp]>([
    ['a path as version', { action: 'upsert', version: '../x', body: 'x' }, /cannot be a version/],
    ['a language in the version', { action: 'upsert', version: 'v1.ja', body: 'x' }, /cannot be a version/],
    ['an unknown language', { action: 'upsert', version: 'v1', locale: 'xx', body: 'x' }, /not a changelog language/],
    ['a date that does not exist', { action: 'upsert', version: 'v1', date: '2026-02-30', body: 'x' }, /^date: /],
    ['a long title', { action: 'upsert', version: 'v1', title: 'x'.repeat(TEXT_LIMITS.changelogTitle + 1), body: 'x' }, /^title: /],
    ['a long text', { action: 'upsert', version: 'v1', body: 'x'.repeat(TEXT_LIMITS.changelogBody + 1) }, /at most/],
    ['a new entry without text', { action: 'upsert', version: 'v1', title: 'x' }, /pass its text/],
    ['an empty text', { action: 'upsert', version: 'v0.1.0', body: ' \n' }, /cannot be empty/],
    ['English next to a file without a language', { action: 'upsert', version: 'v0.1.0', locale: 'en', body: 'x' }, /Leave out the locale/],
    ['deleting what is not there', { action: 'delete', version: 'v9' }, /has no entry/],
    ['deleting another language', { action: 'delete', version: 'v0.1.0', locale: 'ja' }, /has no "ja" text/],
  ])('refuses %s', (_what, mutation, message) => {
    expect(() => mutateChangelog(STARTER, mutation)).toThrow(MutationError);
    expect(() => mutateChangelog(STARTER, mutation)).toThrow(message);
  });

  it('does not overwrite a file that is about another version', () => {
    const files = { ...EMPTY, 'changelog/v1.md': '---\nversion: v2\n---\nx\n' };
    expect(() => upsert(files, { version: 'v1', body: 'x' })).toThrow(/names another version/);
    expect(upsert(files, { version: 'v2', body: 'y' })['changelog/v1.md']).toBe('---\nversion: v2\n---\n\ny\n');
  });
});
