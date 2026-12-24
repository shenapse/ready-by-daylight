import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPerkNames } from '../src/scripts/perk-names-sync.js';

let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'perk-names-'));
  const write = async (file: string, data: unknown) => {
    await fs.mkdir(path.dirname(path.join(dir, 'data', file)), { recursive: true });
    await fs.writeFile(path.join(dir, 'data', file), JSON.stringify(data));
  };
  await write('entities/perks-killer.json', {});
  await write('entities/perks-survivor.json', {
    'third-name': { name: 'Third Name', renamed_from: { slug: 'second-name', name: 'Second Name' } },
  });
  await write('aliases/perks-killer.json', {});
  await write('aliases/perks-survivor.json', { 'third-name': { abbreviations: ['TN'] } });
});

afterAll(() => fs.rm(dir, { recursive: true, force: true }));

const perk = (slug: string, en: string) => ({ slug, role: 'survivor' as const, names: { en } });

describe('recording perk names', () => {
  it('keeps names that dbd-assets no longer lists, also when the slug changes', async () => {
    const result = await buildPerkNames(dir, [perk('third_name', 'Third Name')], {
      second_name: ['First Name', 'second_name'],
    });
    expect(Object.keys(result)).toEqual(['third_name']);
    expect(result.third_name).toEqual(expect.arrayContaining(['First Name', 'Second Name', 'second_name', 'TN']));
  });

  it('stops when a name would mean two perks', async () => {
    await expect(
      buildPerkNames(dir, [perk('third_name', 'Third Name'), perk('other', 'Second Name')], {}),
    ).rejects.toThrow('would mean both');
  });

  it('stops when recorded names belong to no perk', async () => {
    await expect(buildPerkNames(dir, [perk('third_name', 'Third Name')], { gone: ['Gone'] })).rejects.toThrow(
      'not in the catalog',
    );
  });
});
