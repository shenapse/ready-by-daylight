import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import { type BalancingFileMap, diffCompiledRulesets } from '@rbd/core';
import { summarizeImpact } from '../src/lib/changeImpact.js';
import { draftChanges, takeBackChange } from '../src/lib/draftChanges.js';
import { editOf, runOperations, type DraftOperation } from '../src/lib/draftOperations.js';
import { applyEdit, compileDraft, createDraft, draftFiles, redoEdit, undoEdit } from '../src/lib/projectDraft.js';
import { sampleTrial, TRIAL_PROJECT } from '../src/lib/trial.js';

const category = 'survivor_perks';
const ban = (scope: object, slug: string) => ({ op: 'entityRule', args: { scope, category, action: 'ban', slugs: [slug] } }) as DraftOperation;
const start = (await sampleTrial('My League')).draft.base;
const matchups = (from: BalancingFileMap, to: BalancingFileMap) => {
  const [a, b] = [from, to].map((files) => compileDraft(TRIAL_PROJECT, files).ruleset!);
  return [...summarizeImpact(diffCompiledRulesets(a!, b!), a!, b!).matchups].sort();
};
const COMMON = ban({ kind: 'general' }, 'iron_will');
const TIER = ban({ kind: 'group', groupSlug: 'tier-3' }, 'lithe');
const KILLER = ban({ kind: 'killer', killerSlug: 'the_slasher' }, 'balanced_landing');
const ADJUST = {
  op: 'ruleException',
  args: { scope: { kind: 'group', groupSlug: 'tier-3' }, category, restriction: { kind: 'blacklist', slug: 'lithe' }, target: { killer: 'the_clown' }, action: 'add' },
} as DraftOperation;

/** The numbers that the author tutorial of the Docs promises. */
describe('author tutorial', () => {
  const [common, tier, killer, adjusted] = [1, 2, 3, 4].map((n) => runOperations({ ...start }, [COMMON, TIER, KILLER, ADJUST].slice(0, n)));

  it('has the effect of each step', () => {
    expect(matchups(start, common!)).toHaveLength(16);
    expect(matchups(common!, tier!)).toEqual(['the_artist', 'the_clown', 'the_nightmare']);
    expect(matchups(tier!, killer!)).toEqual(['the_slasher']);
    expect(matchups(killer!, adjusted!)).toEqual(['the_clown']);
  });

  it('adds the steps up as a union, not a sum', () => {
    for (const files of [tier, killer, adjusted]) expect(matchups(start, files!)).toHaveLength(16);
  });

  it('leaves the narrow edits when the common ban is taken back', () => {
    expect(matchups(start, runOperations({ ...start }, [TIER, KILLER, ADJUST]))).toEqual(['the_artist', 'the_nightmare', 'the_slasher']);
  });
});

/** Step 5 of the tutorial, with the functions behind its buttons. */
describe('taking back the common ban', () => {
  const compiled = (files: BalancingFileMap) => compileDraft(TRIAL_PROJECT, files).ruleset!;
  const draft = [COMMON, TIER, KILLER, ADJUST].reduce((last, operation, index) => applyEdit(last, editOf(`Edit ${index + 1}`, [operation])), createDraft(start, 1));
  const listed = draftChanges(compiled(start), compiled(draftFiles(draft)));
  const change = listed.find(({ subject }) => subject.kind === 'entry' && subject.slug === 'iron_will')!;
  const taken = takeBackChange(TRIAL_PROJECT, draft, change.id)!;

  it('starts from three entries and touches no other', () => {
    expect(listed).toHaveLength(3);
    expect(taken.others).toBe(0);
    expect(matchups(start, draftFiles(taken.draft))).toEqual(['the_artist', 'the_nightmare', 'the_slasher']);
  });

  it('is reversed by Redo, with the exception still there', () => {
    const again = redoEdit(taken.draft);
    expect(matchups(start, draftFiles(again))).toHaveLength(16);
    expect(matchups(draftFiles(draft), draftFiles(again))).toEqual([]);
  });

  it('is not reversed by Undo, which takes the exception for the Clown instead', () => {
    const undone = draftFiles(undoEdit(taken.draft));
    expect(matchups(draftFiles(taken.draft), undone)).toEqual(['the_clown']);
    expect(matchups(start, undone)).toEqual(['the_artist', 'the_clown', 'the_nightmare', 'the_slasher']);
  });
});

/** What the tutorial has to say in each language. */
const SAYS = {
  en: {
    redo: 'If you clicked **Take back** by mistake, click **Redo**',
    undo: '**Undo** is not the way back.',
    back: 'click **Back to the project** at the top first. It opens the **Files & versions** tab.',
    mcp: 'we recommend [editing through MCP](/guides/llm-authoring/) first',
  },
  ja: {
    redo: '**取り消す** を押し間違えたときは、次の編集をする前に、画面下の **やり直す** を押してください。',
    undo: '**元に戻す** ではありません。',
    back: '**プロジェクトに戻る** を押してください。**ファイルと版** タブが開きます。',
    mcp: '[MCP での編集](/ja/guides/llm-authoring/)を第一におすすめします。',
  },
};

/** Bold text in the tutorial that is emphasis rather than something on the screen. */
const EMPHASIS = {
  en: [/[.?]$/, /^To .*,$/, /^(Review|Publish|Tell the players|Ask for feedback first)\.$/, /^\d+$/],
  ja: [/[。？]$/, /：$/, /^\d+$/],
};
const PAGE = { en: 'guides/author-tutorial.md', ja: 'ja/guides/author-tutorial.md' };

describe.each(['en', 'ja'] as const)('author tutorial in %s', (locale) => {
  const page = fs.readFileSync(new URL(`../../docs/src/content/docs/${PAGE[locale]}`, import.meta.url), 'utf8');
  const texts = (Object.values(JSON.parse(fs.readFileSync(new URL(`../src/i18n/locales/${locale}.json`, import.meta.url), 'utf8'))) as string[]).map((text) => text.replace(/ ?[(（]\{\{count\}\}(?: 件)?[)）]$/, ''));
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const known = new Set(texts);
  const patterns = texts.filter((text) => /\{\{\w+\}\}/.test(text) && text.replace(/\{\{\w+\}\}/g, '').trim().length > 2).map((text) => new RegExp(`^${text.split(/\{\{\w+\}\}/).map(escape).join('.+')}$`));
  const catalog = JSON.stringify(getCatalog());
  const isText = (text: string) => known.has(text) || patterns.some((pattern) => pattern.test(text)) || catalog.includes(`"${text}"`) || JSON.stringify(start).includes(text);
  /** A button names its scope in brackets, and a count follows its label. */
  const isLabel = (text: string) => {
    const [, label, scope] = /^(.+?) ?[(（](.+)[)）]$/.exec(text) ?? [];
    return isText(text) || isText(text.replace(/…$/, '')) || isText(text.replace(/: \d+$/, '')) || (!!label && isText(label) && isText(scope!));
  };

  it('names controls as they are on the screen', () => {
    const bold = [...page.matchAll(/\*\*(.+?)\*\*/g)].map(([, text]) => text!);
    expect(bold.length).toBeGreaterThan(30);
    expect(bold.filter((text) => !isLabel(text) && !EMPHASIS[locale].some((pattern) => pattern.test(text)))).toEqual([]);
  });

  it('gives the right way back from a mistake, and from the editor to the project', () => {
    for (const text of [SAYS[locale].redo, SAYS[locale].undo, SAYS[locale].back]) expect(page).toContain(text);
  });

  it('is for the browser alone: it recommends MCP first, and no step needs it', () => {
    expect(page).toContain(SAYS[locale].mcp);
    const steps = page.slice(page.indexOf('/editor?guide=1'), page.search(/^## (Where to go next|次に読むページ)/m));
    expect(steps.length).toBeGreaterThan(2000);
    expect(steps).not.toMatch(/MCP|LLM/);
  });

  it('opens the editor with its guide, in a tab of its own', () => {
    expect(page).toContain('<a href="/editor?guide=1" target="_blank" rel="noopener">');
    expect(page).not.toContain('/sandbox');
  });
});
