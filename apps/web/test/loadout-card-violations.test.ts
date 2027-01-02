import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BuildSlotRef, BuildViolation, BuildViolationCode } from '@rbd/core';
import { describe, expect, it } from 'vitest';
import { LoadoutCard, type LoadoutCardProps } from '../src/components/LoadoutCard.js';
import { createInitialBuild } from '../src/lib/buildState.js';
import { I18nProvider } from '../src/i18n/index.js';

const nothing = () => undefined;

const KILLER_CHARACTER: BuildSlotRef = { role: 'killer', slotType: 'character' };

function violation(
  code: BuildViolationCode,
  slotRef: BuildSlotRef,
  message: string,
  i18nParams: Record<string, string | number> = {},
): BuildViolation {
  return { code, slotRef, entitySlugs: [], i18nKey: `violation.${code}`, i18nParams, message };
}

/** Renders a solo-Killer card with the given violations and returns its static HTML. */
function render(violations: BuildViolation[], overrides: Partial<LoadoutCardProps> = {}): string {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(LoadoutCard, {
        build: createInitialBuild('solo_killer'),
        player: { role: 'killer' },
        violations,
        gameLocale: 'en',
        view: 'detailed',
        onChangePlayerLabel: nothing,
        onClear: nothing,
        onPickSlot: nothing,
        ...overrides,
      }),
    ),
  );
}

// The slot badge carries a shadow the card badge does not: a reliable marker of a red portrait.
const SLOT_BADGE = 'shadow-rose-950/80';
// Only the card disclosure button is a toggle, so aria-expanded uniquely identifies it.
const CARD_DISCLOSURE = 'aria-expanded';

describe('LoadoutCard requirement-shortage violations', () => {
  const shortage = 'The Killer must equip Corrupt Intervention.';
  const shortageParams = { entity: 'Corrupt Intervention' };

  it('shows a Killer requirement shortage on the card, not as a red portrait', () => {
    const html = render([
      violation('killer_required_missing', KILLER_CHARACTER, shortage, shortageParams),
    ]);
    // No red border/badge on the character slot: the Killer is not at fault for a missing perk.
    expect(html).not.toContain(SLOT_BADGE);
    // The card surfaces it through a toggle button whose title carries the reason.
    expect(html).toContain(CARD_DISCLOSURE);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(shortage);
  });

  it('keeps a Killer ban as a red portrait and off the card', () => {
    const banned = 'The Trapper is disabled in this ruleset.';
    const html = render([violation('killer_disabled', KILLER_CHARACTER, banned)]);
    // The ban is the portrait's own problem: the character slot keeps its red badge.
    expect(html).toContain(SLOT_BADGE);
    // ...and it does not become a card-level shortage disclosure.
    expect(html).not.toContain(CARD_DISCLOSURE);
  });

  it('keeps the any-of requirement off the portrait too', () => {
    const html = render([
      violation('killer_required_any_missing', KILLER_CHARACTER, shortage, shortageParams),
    ]);
    expect(html).not.toContain(SLOT_BADGE);
    expect(html).toContain(CARD_DISCLOSURE);
  });

  it('wires the disclosure button to a panel region', () => {
    const html = render([
      violation('killer_required_missing', KILLER_CHARACTER, shortage, shortageParams),
    ]);
    const match = /aria-controls="([^"]+)"/.exec(html);
    expect(match).not.toBeNull();
    // The reasons panel is collapsed until tapped, so it is absent from the initial markup.
    expect(html).not.toContain(`id="${match![1]}"`);
  });
});

describe('LoadoutCard slot frames', () => {
  it('have one color for every filled slot, whatever the rarity', () => {
    const killer = { killerSlug: 'the_nurse', perks: ['lethal_pursuer'], addons: ['plaid_flannel', 'wooden_horse'], offering: null };
    for (const view of ['detailed', 'icons'] as const) {
      const html = render([], { view, build: { mode: 'solo_killer', killer } });
      expect(html.match(/border-slate-700\/80 bg-\[#141a2b\]/g)).toHaveLength(4);
    }
  });
});

describe('LoadoutCard Killer slot', () => {
  it('opens the picker in both views, and is named for screen readers only', () => {
    for (const view of ['detailed', 'icons'] as const) {
      const html = render([], { view, build: { mode: 'solo_killer', killer: { killerSlug: '', perks: [], addons: [] } } });
      expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*aria-label="Select Killer"[^>]*class="loadout-slot /);
      expect(html).not.toContain('>Select Killer<');
    }
  });
});

describe('LoadoutCard heading', () => {
  it('names the player for screen readers only', () => {
    expect(render([])).toContain('<h3 class="sr-only">Killer</h3>');
    const survivor = render([], {
      build: createInitialBuild('solo_survivor'),
      player: { role: 'survivor', survivorIndex: 0 },
    });
    expect(survivor).toContain('<h3 class="sr-only">Survivor 1</h3>');
  });
});
