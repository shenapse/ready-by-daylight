import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BuildLoadout } from '@rbd/core';
import { describe, expect, it } from 'vitest';
import { OpponentPicker } from '../src/components/OpponentPicker.js';
import { I18nProvider } from '../src/i18n/index.js';
import { createInitialBuild } from '../src/lib/buildState.js';

const render = (build: BuildLoadout, view: 'detailed' | 'icons' = 'detailed'): string =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(OpponentPicker, { build, violations: [], gameLocale: 'en', view, onPickSlot: () => undefined }),
    ),
  );

describe('OpponentPicker', () => {
  const survivor = createInitialBuild('solo_survivor') as Extract<BuildLoadout, { mode: 'solo_survivor' }>;

  it('names the opponent in a full-size slot in both views', () => {
    for (const view of ['detailed', 'icons'] as const) {
      const html = render({ ...survivor, againstKillerSlug: 'the_nurse' }, view);
      expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*class="loadout-slot /);
      expect(html).toContain('Facing Killer');
      expect(html).toContain('The Nurse');
    }
  });

  it('says so when no killer is chosen', () => {
    expect(render({ ...survivor, againstKillerSlug: null })).toContain('Any killer');
  });
});
