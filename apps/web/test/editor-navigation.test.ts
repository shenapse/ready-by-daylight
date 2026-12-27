import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { entitiesOf } from '@rbd/core';
import { getCatalog } from '@rbd/catalog';
import { createViewMemory, KeptDetails, useKept, ViewMemoryContext } from '../src/components/preview/memory.js';
import { findLookupEntry, lookupEntries, lookupFilterOf, searchLookup } from '../src/lib/lookup.js';
import { authorPlace, parsePreviewSearch, parseEditorSearch, type PreviewSearch } from '../src/lib/projectPreview.js';
import { scrollMove } from '../src/lib/usePlaceScroll.js';

vi.mock('@tanstack/react-router', () => ({ useRouter: () => null }));

describe('where a move of the editor scrolls to', () => {
  const move = (from: PreviewSearch, to: PreviewSearch, pushed = true) => scrollMove({ search: from, entry: 1 }, { search: to, entry: pushed ? 2 : 1 });

  it('returns to another place, whichever way it was opened', () => {
    expect(move({}, { tab: 'general' })).toBe('return');
    expect(move({ tab: 'killers', killer: 'the_nurse' }, { tab: 'groups', killer: 'the_nurse' })).toBe('return');
    // A link to another killer, unlike the choice in place.
    expect(move({ tab: 'killers', killer: 'the_nurse' }, { tab: 'killers', killer: 'the_blight' })).toBe('return');
    expect(move({ tab: 'killers', killer: 'the_nurse' }, { tab: 'killers', killer: 'the_blight' }, false)).toBe('stay');
  });

  it('starts the player view from its top, and comes back to where the author was', () => {
    expect(move({ tab: 'general' }, { tab: 'general', mode: 'player' })).toBe('top');
    expect(move({ mode: 'player' }, { mode: 'player', killer: 'the_nurse' }, false)).toBe('stay');
    expect(move({ tab: 'general', mode: 'player' }, { tab: 'general' })).toBe('return');
  });

  it('shows the start of another part, and the verdict of another entity', () => {
    expect(move({ tab: 'general' }, { tab: 'general', generalSection: 'offerings' }, false)).toBe('part');
    expect(move({ tab: 'pool' }, { tab: 'pool', poolSection: 'maps' }, false)).toBe('part');
    expect(move({ tab: 'equipment' }, { tab: 'equipment', category: 'maps', entity: 'coal_tower' }, false)).toBe('start');
    expect(move({ tab: 'equipment' }, { tab: 'equipment', filter: 'maps' }, false)).toBe('stay');
  });

  it('knows a place again although something else was selected elsewhere meanwhile', () => {
    const general: PreviewSearch = { tab: 'general', generalSection: 'survivor' };
    expect(authorPlace({ ...general, killer: 'the_nurse', section: 'maps', entity: 'lithe', category: 'survivor_perks' })).toBe(authorPlace(general));
    expect(authorPlace({ tab: 'killers', killer: 'the_nurse' })).not.toBe(authorPlace({ tab: 'killers', killer: 'the_blight' }));
    expect(authorPlace({ tab: 'groups', group: 'tier-1' })).not.toBe(authorPlace({ tab: 'groups', group: 'tier-1', groupSection: 'limits' }));
  });
});

describe('the address', () => {
  it('keeps the part of each page apart, and links from before the parts', () => {
    const parts = { generalSection: 'offerings', groupSection: 'exceptions', poolSection: 'maps', section: 'killer', filter: 'maps' } as const;
    expect(parsePreviewSearch(parts)).toMatchObject(parts);
    expect(parseEditorSearch(parts)).toMatchObject(parts);
    expect(parsePreviewSearch({ generalSection: 'maps', groupSection: 'maps', poolSection: 'basics', filter: 'perks' })).toMatchObject({
      generalSection: undefined,
      groupSection: undefined,
      poolSection: undefined,
      filter: undefined,
    });
    expect(parsePreviewSearch({ tab: 'equipment', category: 'survivor_offerings' })).toMatchObject({ tab: 'equipment', category: 'survivor_offerings' });
  });
});

describe('looking something up', () => {
  const found = (query: string, filter: Parameters<typeof searchLookup>[1] = 'all', locale = 'en') => searchLookup(query, filter, locale)!.map(({ kind, slug }) => `${kind}:${slug}`);

  it('has everything once, with each side whose rules decide on it', () => {
    const entries = lookupEntries();
    expect(new Set(entries.map(({ kind, slug }) => `${kind}:${slug}`)).size).toBe(entries.length);
    for (const category of ['killer_offerings', 'survivor_offerings', 'killer_perks', 'survivor_perks'] as const) {
      const listed = entries.filter(({ categories }) => categories.includes(category)).map(({ slug }) => slug);
      expect(listed.sort()).toEqual(entitiesOf(getCatalog(), category).map(({ slug }) => slug).sort());
    }
    expect(findLookupEntry('survivor_offerings', 'annotated_blueprint')!.categories).toEqual(['killer_offerings', 'survivor_offerings']);
  });

  it('searches every kind at once by any name, or only one', () => {
    expect(searchLookup('  ', 'all', 'en')).toBeNull();
    expect(found('Iron Will')).toContain('survivor_perks:iron_will');
    expect(found('注釈付きの設計図', 'all', 'ja').filter((entry) => entry === 'offerings:annotated_blueprint')).toHaveLength(1);
    expect(found('coal tower')).toContain('maps:coal_tower_1');
    expect(found('Iron Will', 'maps')).not.toContain('survivor_perks:iron_will');
    const addon = Object.values(getCatalog().powerAddons)[0]!;
    expect(found(addon.names.en!)).toContain(`killer_power_addons:${addon.slug}`);
  });

  it('narrows to the category of an older link, until something is chosen', () => {
    expect(lookupFilterOf({})).toBe('all');
    expect(lookupFilterOf({ category: 'survivor_items' })).toBe('survivor_items');
    for (const category of ['killer_offerings', 'survivor_offerings'] as const) expect(lookupFilterOf({ category })).toBe('offerings');
    expect(lookupFilterOf({ category: 'survivor_items', entity: 'toolbox' })).toBe('all');
    expect(lookupFilterOf({ category: 'survivor_items', filter: 'maps' })).toBe('maps');
  });
});

describe('how a place was left', () => {
  it('is there again when the place is opened anew, and not under another name', () => {
    const memory = createViewMemory();
    const Search = ({ id }: { id: string }) => {
      const [query] = useKept(id, 'nothing');
      return createElement('p', null, query);
    };
    const shown = (id: string, within = memory) =>
      renderToStaticMarkup(createElement(ViewMemoryContext.Provider, { value: within }, createElement(Search, { id }), createElement(KeptDetails, { id, open: false })));
    expect(shown('a')).toBe('<p>nothing</p><details></details>');
    memory.set('a', 'lithe');
    memory.set('details:a', true);
    expect(shown('a')).toBe('<p>lithe</p><details open=""></details>');
    expect(shown('b')).toBe('<p>nothing</p><details></details>');
    // Other files start over.
    expect(shown('a', createViewMemory())).toBe('<p>nothing</p><details></details>');
  });
});
