import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import { buildHealthReport, type CompiledRuleset, compileRuleset, createStarterWorkspace, type ValidationDiagnostic } from '@rbd/core';
import { type PreviewInput, PreviewContext, usePreviewModel } from '../src/components/preview/context.js';
import type { ToggleChip } from '../src/components/preview/edit/fields.js';
import { createPendingInputs } from '../src/components/preview/edit/pending.js';
import { GroupEffectPanel, type GroupResult } from '../src/components/preview/GroupEffectPanel.js';
import { GroupsTab } from '../src/components/preview/GroupsTab.js';
import { HealthTab } from '../src/components/preview/HealthTab.js';
import { createViewMemory, type ViewMemory, ViewMemoryContext } from '../src/components/preview/memory.js';
import { PlaceSidebar } from '../src/components/preview/PlaceNav.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { reasonsIn } from '../src/lib/draftChanges.js';
import { TRIAL_PROJECT } from '../src/lib/trial.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ gameLocale: 'en' }) }));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children?: unknown }) => children ?? null, useRouter: () => null }));
/** What clicking each toggle does, in the order they are shown. */
const chips = vi.hoisted((): { clicks: (() => void)[] } => ({ clicks: [] }));
vi.mock('../src/components/preview/edit/fields', async (original) => {
  const real = await original<{ ToggleChip: typeof ToggleChip }>();
  return {
    ...real,
    ToggleChip: (props: Parameters<typeof ToggleChip>[0]) => {
      chips.clicks.push(props.onClick);
      return real.ToggleChip(props);
    },
  };
});

const nothing = () => undefined;
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll("'", '&#x27;').replaceAll('"', '&quot;');
const text = (key: string, params?: Record<string, string | number>) => escape(formatMessage('en', key, params));

const { 'manifest.yaml': manifest } = createStarterWorkspace({ slug: 'filters' });
const compile = (strict: string) => compileRuleset({
  'manifest.yaml': manifest!,
  'groups/assignment.yaml': `groups:
  - { slug: strict, name: Strict }
  - { slug: loose, name: Loose }
  - { slug: empty, name: Empty }
  - { slug: same, name: Same }
assignments: { strict: [the_nurse], loose: [the_trapper], empty: [], same: [the_wraith] }
`,
  'general.yaml': 'survivor: { perks: { blacklist: [adrenaline, { slug: dead_hard, except: [{ group: loose }] }] } }\n',
  'groups/strict.yaml': strict,
  'groups/empty.yaml': 'survivor: { perks: { blacklist: [windows_of_opportunity] } }\n',
}).ruleset!;
const compiled = compile('survivor: { perks: { blacklist: [windows_of_opportunity] } }\n');
/** Nothing about groups or the General rules is published. */
const ruleset: CompiledRuleset = { ...compiled, visibility: { ...compiled.visibility, showGeneralRules: false, showGroups: false } };

const finding = (severity: ValidationDiagnostic['severity'], code: ValidationDiagnostic['code'], message: string): ValidationDiagnostic => ({ severity, code, file: 'general.yaml', message });
const FINDINGS = [finding('error', 'unknown_slug', 'An error'), finding('warning', 'redundant_ban', 'A warning'), finding('warning', 'redundant_ban', 'Another warning'), finding('info', 'ineffective_exception', 'A notice')];

function show<P extends object>(Component: FunctionComponent<P>, props: P, memory: ViewMemory = createViewMemory(), preview: object = {}, change: object = {}): string {
  const input = {
    project: TRIAL_PROJECT,
    preview: { ruleset, diagnostics: FINDINGS, snapshot: {}, sourceSnapshot: null, sourceDiagnostics: [], ...preview },
    search: { tab: 'health' },
    base: null,
    comparison: null,
    comparisonError: null,
    gameLocale: 'en',
    go: { tab: nothing, killer: nothing, group: nothing, entity: nothing, compareFrom: nothing, open: nothing, select: nothing },
    ...change,
  } as unknown as PreviewInput;
  chips.clicks = [];
  const Page = () => createElement(PreviewContext.Provider, { value: usePreviewModel(input) }, createElement(Component, props));
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(ViewMemoryContext.Provider, { value: memory }, createElement(Page))));
}

/** More than the one above: killers without rules are notices as well. */
const NOTICES = buildHealthReport(ruleset, FINDINGS).notices;
/** The toggles of the severities, before those of the kinds. */
const pressed = (html: string) => (html.match(/<button[^>]*aria-pressed="(true|false)"/g) ?? []).map((tag) => tag.includes('"true"')).slice(0, 3);
const MESSAGES = ['An error', 'A warning', 'A notice'];
const listed = (html: string) => MESSAGES.map((message) => html.includes(message));

beforeEach(() => void (chips.clicks = []));

describe('the filter of the findings', () => {
  it('starts with everything, each with its count', () => {
    const html = show(HealthTab, {});
    expect(listed(html)).toEqual([true, true, true]);
    expect(pressed(html)).toEqual([true, true, true]);
    for (const label of ['Error (1)', 'Warning (2)', `Notice (${NOTICES})`]) expect(html).toContain(label);
    expect(html).not.toContain(text('studio.health.showAll'));
  });

  it('leaves out any number of severities, says how much that hides, and keeps the choice', () => {
    const memory = createViewMemory();
    show(HealthTab, {}, memory);
    chips.clicks[1]!();
    let html = show(HealthTab, {}, memory);
    expect(listed(html)).toEqual([true, false, true]);
    expect(pressed(html)).toEqual([true, false, true]);
    expect(html).toContain(text('studio.health.hidden', { count: 2 }));
    expect(html).toContain(text('studio.health.showAll'));
    chips.clicks[2]!();
    html = show(HealthTab, {}, memory);
    expect(listed(html)).toEqual([true, false, false]);
    expect(html).toContain(text('studio.health.hidden', { count: 2 + NOTICES }));
    chips.clicks[1]!();
    expect(listed(show(HealthTab, {}, memory))).toEqual([true, true, false]);
  });

  it('tells a filter that hides everything from rules without findings', () => {
    const memory = createViewMemory();
    memory.set('health:hidden', ['error', 'warning', 'notice']);
    const html = show(HealthTab, {}, memory);
    expect(listed(html)).toEqual([false, false, false]);
    expect(html).toContain(text('studio.health.allHidden'));
    expect(html).not.toContain(text('studio.health.clean'));
  });

  it('leaves out single kinds as well, and brings them back', () => {
    const memory = createViewMemory();
    const all = show(HealthTab, {}, memory);
    const kind = text('studio.code.redundant_ban');
    expect(all).toContain(`${kind} (2)`);
    expect(all).toContain(`aria-label="${text('studio.health.hideKindNamed', { kind: formatMessage('en', 'studio.code.redundant_ban') })}"`);
    // Errors come first, then the warnings.
    chips.clicks[4]!();
    let html = show(HealthTab, {}, memory);
    expect(listed(html)).toEqual([true, false, true]);
    expect(pressed(html)).toEqual([true, true, true]);
    expect(html).toContain(`${kind} (2)`);
    expect(html).toContain(text('studio.health.hidden', { count: 2 }));
    // What both filters leave out counts once.
    chips.clicks[1]!();
    html = show(HealthTab, {}, memory);
    expect(html).toContain(text('studio.health.hidden', { count: 2 }));
    expect(html).not.toContain(`${kind} (2)`);
    chips.clicks[1]!();
    show(HealthTab, {}, memory);
    chips.clicks[4]!();
    expect(show(HealthTab, {}, memory)).toBe(all);
  });

  it('never hides problems of the newest files, nor changes the badge', () => {
    const newest = { sourceSnapshot: { valid: false }, sourceDiagnostics: [finding('error', 'unknown_slug', 'Broken now')] };
    const memory = createViewMemory();
    const badge = show(PlaceSidebar, {}, memory, newest);
    memory.set('health:hidden', ['error', 'warning', 'notice']);
    expect(show(HealthTab, {}, memory, newest)).toContain('Broken now');
    expect(show(PlaceSidebar, {}, memory, newest)).toBe(badge);
    expect(badge).toContain(text('workspace.diagnostics', { errors: 2, warnings: 2 }));
  });
});

describe('the effective rules of a group for its author', () => {
  const at = (slug: string, result: GroupResult, state: Record<string, unknown> = {}) => {
    const memory = createViewMemory();
    for (const [key, value] of Object.entries({ view: 'survivor', ...state })) memory.set(`group-effect:${key}`, value);
    return show(GroupEffectPanel, { slug, result, onResultChange: nothing }, memory);
  };
  const names = (html: string) => [...html.matchAll(/<div class="rule-name[^>]*>([^<]*)<\/div>/g)].map(([, name]) => name);

  it('join the General rules and the group, although neither is published', () => {
    const html = at('strict', 'effective');
    expect(names(html)).toEqual(['Windows of Opportunity', 'Adrenaline', 'Dead Hard']);
    expect(html).toContain('+1 banned');
    expect(html).toContain(text('explorer.diff.disclaimer', { group: 'Strict' }));
    expect(html).toContain(text('studio.groups.effectNote'));
    expect(html).not.toContain(text('studio.groups.effectNoMembers'));
    // The page switches between the two.
    expect(html).not.toContain(text('explorer.diff.filter.label'));
    expect(names(at('strict', 'changes'))).toEqual(['Windows of Opportunity']);
  });

  it('show what the group allows again, and only say so when it changes nothing', () => {
    expect(names(at('loose', 'changes', { mode: 'allowed' }))).toEqual(['Dead Hard']);
    const same = text('explorer.diff.same', { group: 'Same' });
    expect(at('same', 'changes')).toContain(same);
    expect(names(at('same', 'changes'))).toEqual([]);
    expect(at('same', 'effective')).toContain(same);
    expect(names(at('same', 'effective'))).toEqual(['Adrenaline', 'Dead Hard']);
  });

  it('are there for a group without killers, except power add-ons', () => {
    const html = at('empty', 'effective');
    expect(names(html)[0]).toBe('Windows of Opportunity');
    expect(html).toContain(text('studio.groups.effectNoMembers'));
    const addons = text('explorer.section.killer_power_addons');
    expect(at('strict', 'effective', { view: 'killer' })).toContain(addons);
    expect(at('empty', 'effective', { view: 'killer' })).not.toContain(addons);
  });
});

describe('the page of a group', () => {
  const page = (memory: ViewMemory, search: object, extra: object = {}) => show(GroupsTab, {}, memory, {}, { search: { tab: 'groups', group: 'strict', ...search }, ...extra });
  const editing = (draft: CompiledRuleset) => ({
    preview: { ruleset: draft, diagnostics: [], snapshot: {}, sourceSnapshot: null, sourceDiagnostics: [] },
    editing: { catalog: getCatalog(), apply: () => true, compile: () => null, pending: createPendingInputs(async () => true, (key) => key), reasons: reasonsIn({}), changes: [], takeBack: async () => undefined },
  });
  const [written, note, exceptions] = ['studio.groups.rules', 'studio.groups.effectNote', 'studio.groups.exceptions'].map((key) => text(key)) as [string, string, string];

  it('starts with what is written; the exceptions stay in every view', () => {
    const memory = createViewMemory();
    const html = page(memory, {});
    expect(html).toContain(written);
    expect(html).not.toContain(note);
    expect(html).toContain(exceptions);
    for (const view of ['changes', 'effective']) {
      memory.set('groups:view', view);
      const other = page(memory, {});
      expect(other).not.toContain(written);
      expect(other).toContain(note);
      expect(other).toContain(exceptions);
    }
  });

  it('has the result of the draft beside the parts to edit', () => {
    const memory = createViewMemory();
    memory.set('group-effect:view', 'survivor');
    const draft = compile('survivor: { perks: { blacklist: [lithe] } }\n');
    const html = page(memory, { groupSection: 'result' }, editing(draft));
    expect(html).toContain(text('studio.groups.resultNote'));
    expect(html).toContain('>Lithe<');
    expect(html).not.toContain('>Windows of Opportunity<');
    expect(html).not.toContain('>Adrenaline<');
    memory.set('groups:result', 'effective');
    expect(page(memory, { groupSection: 'result' }, editing(draft))).toContain('>Adrenaline<');
    expect(page(memory, {}, editing(draft))).not.toContain(note);
  });
});
