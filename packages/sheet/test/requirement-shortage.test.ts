import type {
  BuildSlotRef,
  BuildValidationResult,
  BuildViolation,
  BuildViolationCode,
} from '@rbd/core';
import { describe, expect, it } from 'vitest';
import {
  type BuildSheetMetadataPayload,
  computeBuildSheetLayout,
  isRequirementShortage,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SOLO_KILLER: BuildSheetMetadataPayload = {
  schemaVersion: 1,
  createdAt: '2026-12-27T12:00:00.000Z',
  locale: 'en',
  title: 'Shortage Fixture',
  build: {
    mode: 'solo_killer',
    killer: {
      killerSlug: 'the_trapper',
      perks: ['hex_ruin', 'barbecue_and_chili', 'agitation', 'brutal_strength'],
      addons: ['iridescent_stone', 'trapper_bag'],
      offering: 'ebony_memento_mori',
    },
  },
  balancing: null,
  compliance: { status: 'compliant', violationCount: 0 },
};

const SURVIVOR_SQUAD: BuildSheetMetadataPayload = {
  schemaVersion: 1,
  createdAt: '2026-12-27T12:00:00.000Z',
  locale: 'en',
  build: {
    mode: 'survivor_squad',
    againstKillerSlug: 'the_wraith',
    survivors: [
      { perks: ['dead_hard', 'unbreakable', 'resilience', 'lithe'], item: null, addons: [null, null], offering: null },
      { perks: ['sprint_burst', 'adrenaline', 'bond', 'kindred'], item: null, addons: [null, null], offering: null },
    ],
  },
  balancing: null,
  compliance: { status: 'compliant', violationCount: 0 },
};

function violation(
  code: BuildViolationCode,
  slotRef: BuildSlotRef,
  message: string,
): BuildViolation {
  return {
    code,
    slotRef,
    entitySlugs: [],
    i18nKey: `violation.${code}`,
    i18nParams: {},
    message,
  };
}

function validation(...violations: BuildViolation[]): BuildValidationResult {
  return { isValid: violations.length === 0, mode: 'solo_killer', violations };
}

/** A payload whose footer summarizes the given messages, as the real app's compliance would. */
function withSummary(
  payload: BuildSheetMetadataPayload,
  messages: string[],
): BuildSheetMetadataPayload {
  return {
    ...payload,
    compliance: { status: 'violations', violationCount: messages.length, summaryMessages: messages },
  };
}

const KILLER_CHARACTER: BuildSlotRef = { role: 'killer', slotType: 'character' };

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('isRequirementShortage', () => {
  it('matches the four required-missing codes and nothing else', () => {
    const shortages: BuildViolationCode[] = [
      'killer_required_missing',
      'killer_required_any_missing',
      'survivor_required_missing',
      'survivor_required_any_missing',
    ];
    for (const code of shortages) expect(isRequirementShortage({ code })).toBe(true);

    const others: BuildViolationCode[] = [
      'killer_disabled',
      'killer_out_of_pool',
      'too_many_survivors',
      'perk_banned',
      'duplicate_perk',
    ];
    for (const code of others) expect(isRequirementShortage({ code })).toBe(false);
  });
});

describe('Killer requirement shortage on the character slot', () => {
  const message = 'The Killer must equip Corrupt Intervention.';

  it('marks the Killer row, not the shield portrait', () => {
    const layout = computeBuildSheetLayout(withSummary(SOLO_KILLER, [message]), {
      validation: validation(violation('killer_required_missing', KILLER_CHARACTER, message)),
    });
    const row = layout.rows[0]!;
    // The shield stands in for the portrait here; a shortage must not paint it red.
    expect(row.characterSlot?.kind).toBe('character');
    expect(row.characterSlot?.hasViolation).toBe(false);
    // The row itself is flagged, with the shortage text, so it reads even without a portrait.
    expect(row.hasViolation).toBe(true);
    expect(row.violationMessages).toContain(message);
    // And the footer still lists it in full.
    expect(layout.footer.violationsBox).toBeDefined();
    expect(layout.footer.violationMessages).toContain(message);
  });

  it('marks the Killer row, not the lore portrait, when the portrait is shown', () => {
    const layout = computeBuildSheetLayout(withSummary(SOLO_KILLER, [message]), {
      validation: validation(violation('killer_required_missing', KILLER_CHARACTER, message)),
      showLore: true,
    });
    expect(layout.lore).toBeDefined();
    expect(layout.lore?.hasViolation).toBe(false);
    expect(layout.rows[0]!.characterSlot).toBeUndefined();
    expect(layout.rows[0]!.hasViolation).toBe(true);
    expect(layout.rows[0]!.violationMessages).toContain(message);
  });

  it('applies to the any-of requirement code as well', () => {
    const layout = computeBuildSheetLayout(SOLO_KILLER, {
      validation: validation(violation('killer_required_any_missing', KILLER_CHARACTER, message)),
    });
    expect(layout.rows[0]!.characterSlot?.hasViolation).toBe(false);
    expect(layout.rows[0]!.hasViolation).toBe(true);
  });
});

describe('Non-shortage violations keep their highlight', () => {
  it('still paints the shield and the lore portrait for a Killer ban', () => {
    const banned = 'The Trapper is disabled in this ruleset.';
    const plain = computeBuildSheetLayout(SOLO_KILLER, {
      validation: validation(violation('killer_disabled', KILLER_CHARACTER, banned)),
    });
    expect(plain.rows[0]!.characterSlot?.hasViolation).toBe(true);
    // A ban is the portrait's own problem, not a row-level shortage.
    expect(plain.rows[0]!.hasViolation).toBeFalsy();

    const withPortrait = computeBuildSheetLayout(SOLO_KILLER, {
      validation: validation(violation('killer_disabled', KILLER_CHARACTER, banned)),
      showLore: true,
    });
    expect(withPortrait.lore?.hasViolation).toBe(true);
  });

  it('still highlights an open perk slot a required perk could fill', () => {
    const message = 'The Killer must equip Corrupt Intervention.';
    const layout = computeBuildSheetLayout(SOLO_KILLER, {
      validation: validation(
        violation('killer_required_missing', { role: 'killer', slotType: 'perk', slotIndex: 2 }, message),
      ),
    });
    // Only the character slot is special-cased; a free perk slot still points at where it goes.
    expect(layout.rows[0]!.perkSlots[2]!.hasViolation).toBe(true);
    expect(layout.rows[0]!.perkSlots[2]!.violationMessages).toContain(message);
  });
});

describe('Survivor requirement shortage', () => {
  it('marks the Survivor row (Survivors have no portrait to blame)', () => {
    const message = 'At least 1 Survivor(s) must equip Self-Care (0 equipped).';
    const layout = computeBuildSheetLayout(withSummary(SURVIVOR_SQUAD, [message]), {
      validation: validation(
        violation('survivor_required_missing', { role: 'survivor', survivorIndex: 1, slotType: 'character' }, message),
      ),
    });
    const second = layout.rows.find((row) => row.role === 'survivor' && row.survivorIndex === 1)!;
    expect(second.hasViolation).toBe(true);
    expect(second.violationMessages).toContain(message);
  });
});
