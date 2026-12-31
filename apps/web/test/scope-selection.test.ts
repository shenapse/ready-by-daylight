import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { type AnyRuleset, type BuildLoadout, compileRuleset, createStarterWorkspace, mutateGroup } from '@rbd/core';
import { ContextChip, type ContextChipProps } from '../src/components/ContextChip.js';
import { type ExplorerStart, RulesetExplorerView, type RulesetExplorerViewProps, useExplorerState } from '../src/components/RulesetExplorerView.js';
import { SlotPickerModal } from '../src/components/SlotPickerModal.js';
import { useSlotPicker } from '../src/components/useSlotPicker.js';
import { KILLER_CHARACTER_SLOT } from '../src/lib/loadout.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { createInitialBuild } from '../src/lib/buildState.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ gameLocale: 'en' }) }));

const text = (key: string, values?: Record<string, string | number>) => formatMessage('en', key, values);
const render = (element: ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));

const GROUP = { slug: 'speedy', name: { en: 'speedy ones' }, color: '#123456' };
const { ruleset: compiled } = compileRuleset(
  mutateGroup(createStarterWorkspace({ slug: 'scopes' }), {
    groupSlug: GROUP.slug, action: 'create', name: GROUP.name, color: GROUP.color, addKillers: ['the_nurse'],
  }),
);
/** The Nurse is in one group, and everything can be seen. */
const ruleset: AnyRuleset = { ...compiled!, visibility: { ...compiled!.visibility, showGroups: true, showGeneralRules: true } };

function explorer(start: ExplorerStart, props: Partial<RulesetExplorerViewProps> = {}): string {
  const View = () => createElement(RulesetExplorerView, { state: useExplorerState(start), ruleset, changelog: [], ...props });
  return render(createElement(View));
}
/** The button of the header, without the chip in the bar. */
const trigger = (html: string) => /<h2><button[^>]*>.*?<\/button><\/h2>/.exec(html)?.[0] ?? '';

describe('ScopeHeader', () => {
  const scopes = {
    killer: { start: { kind: 'killer', slug: 'the_nurse' }, eyebrow: text('crafter.role.killer'), title: 'The Nurse' },
    group: { start: { kind: 'group', slug: GROUP.slug }, eyebrow: text('explorer.scope.group', { count: 1 }), title: GROUP.name.en },
    general: { start: { kind: 'general' }, eyebrow: text('explorer.scope.allKillers'), title: text('explorer.tab.general') },
  } as const;

  it.each(Object.entries(scopes))('shows a large button for the scope "%s"', (_, { start, eyebrow, title }) => {
    const button = trigger(explorer({ scope: start }));
    expect(button).toContain('aria-haspopup="dialog"');
    for (const part of ['h-16 w-16', 'sm:h-[4.5rem] sm:w-[4.5rem]', 'lucide-chevron-down', `>${eyebrow}<`, `>${title}<`]) {
      expect(button).toContain(part);
    }
    expect(button).not.toContain('Facing');
  });

  it('has the same button in every scope', () => {
    const classes = Object.values(scopes).map(({ start }) => /<button[^>]*>/.exec(trigger(explorer({ scope: start })))?.[0]);
    expect(classes[0]).toBeTruthy();
    expect(new Set(classes).size).toBe(1);
  });

  it('keeps the groups of a killer outside the button', () => {
    const html = explorer({ scope: scopes.killer.start });
    const open = text('explorer.group.open', { group: GROUP.name.en });
    expect(html).toContain(open);
    expect(trigger(html)).not.toContain(open);
    let depth = 0;
    for (const [tag] of html.matchAll(/<\/?button\b/g)) {
      depth += tag === '<button' ? 1 : -1;
      expect(depth).toBeLessThanOrEqual(1);
    }
  });

  it('belongs to the rules only', () => {
    expect(trigger(explorer({ activeTab: 'changelog' }))).toBe('');
  });

  it('also stands in previews, where the chip keeps its name on phones', () => {
    for (const sticky of [true, false]) {
      const html = explorer({ scope: scopes.group.start }, { sticky });
      expect(trigger(html)).not.toBe('');
      expect(html).not.toContain('max-sm:hidden');
    }
    expect(explorer({ scope: scopes.group.start }, { barLeading: 'Ruleset' })).toContain('max-sm:hidden');
  });
});

describe('ContextChip', () => {
  const chip = (props: Partial<ContextChipProps> = {}) =>
    render(
      createElement(ContextChip, {
        subject: { kind: 'killer', slug: 'the_nurse' },
        name: 'The Nurse',
        label: 'Killer: The Nurse',
        title: 'Choose',
        onClick: () => undefined,
        ...props,
      }),
    );

  it.each([{ kind: 'killer', slug: 'the_nurse' }, { kind: 'group' }, { kind: 'general' }, { kind: 'none' }] as const)(
    'opens a dialog and says so with a chevron: $kind',
    (subject) => {
      const html = chip({ subject });
      expect(html).toContain('aria-haspopup="dialog"');
      expect(html).toContain('aria-label="Killer: The Nurse"');
      expect(html).toContain('lucide-chevron-down');
      expect(html).toContain('h-7 w-7');
    },
  );

  it('hides the name on phones only where it shares the bar', () => {
    expect(chip()).toContain('flex-1');
    expect(chip()).not.toContain('max-sm:hidden');
    expect(chip({ constrained: true })).toContain('sm:max-w-60');
    expect(chip({ constrained: true })).toContain('max-sm:hidden');
  });

  it('marks a violation, and puts the prefix before the name', () => {
    expect(chip()).not.toContain('ring-rose-500');
    expect(chip({ tone: 'violation' })).toContain('ring-rose-500');
    expect(chip({ prefix: 'vs' })).toMatch(/>vs <\/span>The Nurse/);
  });

  it('shows the initial of a group in its color, and a skull for no killer', () => {
    const html = chip({ subject: { kind: 'group', color: GROUP.color }, name: GROUP.name.en });
    expect(html).toMatch(/<span aria-hidden="true"[^>]*#123456[^>]*>S<\/span>/);
    expect(chip({ subject: { kind: 'none' } })).toContain('lucide-skull');
  });
});

describe('the killer picker of the Build Crafter', () => {
  function picker(mode: BuildLoadout['mode'], active: AnyRuleset | null): string {
    const View = () => {
      const { config, activeSlot, setActiveSlot, close } = useSlotPicker({
        build: createInitialBuild(mode),
        onBuild: () => undefined,
        violations: [],
        gameLocale: 'en',
        ruleset: active,
      });
      if (!activeSlot) setActiveSlot(KILLER_CHARACTER_SLOT);
      expect(config?.extra).toBeUndefined();
      return createElement(SlotPickerModal, {
        config, ruleset: active, gameLocale: 'en', hideBanned: false, onToggleHideBanned: () => undefined, onClose: close,
      });
    };
    return render(createElement(View));
  }

  it.each(['solo_killer', 'solo_survivor', 'survivor_squad'] as const)('shows the groups of each killer: %s', (mode) => {
    expect(picker(mode, ruleset)).toContain(GROUP.name.en);
  });

  it('shows none that the ruleset keeps to itself, and none without a ruleset', () => {
    const hidden = { ...ruleset, visibility: { ...ruleset.visibility, showGroups: false } } as AnyRuleset;
    for (const active of [hidden, null]) {
      const html = picker('solo_survivor', active);
      expect(html).toContain('The Nurse');
      expect(html).not.toContain(GROUP.name.en);
    }
  });
});
