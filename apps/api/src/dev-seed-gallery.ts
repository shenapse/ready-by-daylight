/**
 * Two galleries for reviewing how Build Gallery looks and behaves, at addresses that stay the same:
 * `/gallery/dev-showcase` has everything a publisher can show, `/gallery/dev-anonymous` nothing about
 * the publisher and its violations collapsed. Part of the data in `dev-seed-watch.ts`.
 */
import type { BuildLoadout, KillerBuildSlot, SurvivorBuildSlot } from '@rbd/core';
import { type GallerySettings, publishGallery } from './gallery.js';
import type { AppContext, UserRow, WatchlistRow } from './types.js';
import { type BuildInput, listBuilds, writeBuilds } from './watch.js';

const slots = (size: number, slugs: string[]) => Array.from({ length: size }, (_, i) => slugs[i] ?? null);

export const survivor = (
  playerLabel: string,
  perks: string[],
  item: string | null = null,
  addons: string[] = [],
  offering: string | null = null,
): SurvivorBuildSlot => ({ perks: slots(4, perks), item, addons: slots(2, addons), offering, playerLabel });

export const killer = (killerSlug: string, perks: string[], addons: string[] = []): KillerBuildSlot => ({
  killerSlug,
  perks: slots(4, perks),
  addons: slots(2, addons),
  offering: null,
});

export const input = (title: string, build: BuildLoadout, extra: Partial<BuildInput> = {}): BuildInput => ({
  title,
  build,
  externalId: null,
  externalUrl: null,
  note: null,
  ...extra,
});

interface Sample {
  title: string;
  build: BuildLoadout;
  description?: string;
}

const asKiller = (title: string, slot: KillerBuildSlot, description?: string): Sample => ({
  title,
  build: { mode: 'solo_killer', killer: slot },
  description,
});
const asSolo = (title: string, against: string | null, slot: SurvivorBuildSlot, description?: string): Sample => ({
  title,
  build: { mode: 'solo_survivor', againstKillerSlug: against, survivor: slot },
  description,
});
const asTeam = (title: string, against: string | null, survivors: SurvivorBuildSlot[], description?: string): Sample => ({
  title,
  build: { mode: 'survivor_squad', againstKillerSlug: against, survivors },
  description,
});

const SHOWCASE: Sample[] = [
  asKiller(
    'Nurse: information',
    killer('the_nurse', ['corrupt_intervention', 'lethal_pursuer', 'surveillance', 'pop_goes_the_weasel'], ['wooden_horse', 'plaid_flannel']),
    'Our default for the first map. Find a Survivor early and keep the pressure on.',
  ),
  asKiller('Trapper', killer('the_trapper', ['corrupt_intervention', 'brutal_strength'], ['trapper_gloves', 'padded_jaws'])),
  asKiller('Huntress', killer('the_huntress', ['lethal_pursuer', 'pop_goes_the_weasel', 'bamboozle'])),
  asKiller(
    'ブライト大会用（タイトルが長いときの折り返しを確認するためのサンプル）',
    killer('the_blight', ['scourge_hook_pain_resonance', 'corrupt_intervention', 'lethal_pursuer', 'pop_goes_the_weasel']),
    '説明文が長いときの見え方を確認するためのサンプルです。\n改行も含みます。序盤は固有パークで発電を遅らせ、中盤以降はフックを軸に立ち回ります。相手の構成によってアドオンを入れ替えてください。',
  ),
  asSolo('Runner vs Nurse', 'the_nurse', survivor('Meg', ['lithe', 'sprint_burst', 'iron_will', 'adrenaline'])),
  asSolo(
    'Healer vs Huntress',
    'the_huntress',
    survivor('Claudette', ['kindred', 'bond'], 'emergency_med_kit', ['rubber_gloves', 'bandages']),
    'Stays close to injured teammates.',
  ),
  asSolo('Solo queue basics', null, survivor('Jake', ['kindred', 'windows_of_opportunity'], 'flashlight')),
  // Allowed until Season 1's unpublished change goes live.
  asSolo('Dead Hard', null, survivor('Feng', ['dead_hard', 'resilience'])),
  asTeam(
    'Main squad vs Nurse',
    'the_nurse',
    [
      survivor('Dwight', ['bond', 'prove_thyself'], 'commodious_toolbox', ['scraps', 'clean_rag']),
      survivor('Meg', ['sprint_burst', 'adrenaline'], 'emergency_med_kit'),
      survivor('Claudette', ['kindred', 'iron_will'], 'first_aid_kit'),
      survivor('Jake', ['lithe', 'off_the_record'], 'flashlight'),
    ],
    'The line-up for playoffs.',
  ),
  asTeam(
    'Three med-kits (breaks the item cap)',
    'the_blight',
    [
      survivor('Dwight', ['bond'], 'emergency_med_kit'),
      survivor('Meg', ['lithe'], 'first_aid_kit'),
      survivor('Claudette', ['kindred'], 'camping_aid_kit'),
      survivor('Jake', ['iron_will']),
    ],
    'Invalid on purpose.',
  ),
  asTeam('Repeated perks (two violations)', null, [
    survivor('Nea', ['lithe', 'unbreakable'], 'toolbox'),
    survivor('Bill', ['lithe', 'unbreakable'], 'flashlight'),
  ]),
  asTeam('Team of one', 'the_trapper', [survivor('David', ['resilience', 'windows_of_opportunity'])]),
];

const ANONYMOUS: Sample[] = [
  asKiller('Starter Nurse', killer('the_nurse', ['corrupt_intervention', 'lethal_pursuer'])),
  asSolo('Starter Survivor', null, survivor('Meg', ['kindred', 'bond'])),
  asTeam('Too many toolboxes', 'the_spirit', [
    survivor('Ace', ['deja_vu'], 'toolbox'),
    survivor('Kate', ['bond'], 'worn_out_tools'),
  ]),
];

/** A small drawn mark, as the website would upload it. */
const LOGO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAA6ElEQVR42u3avQ0CMRBE4ZcTkZBdRKF0QpfknEQJ7MzqRiO5gPdJ/Nhrc388L70ooIACCiigANl6Hce5rgr41asNGOqlBjz1OgO2epEBZ73CgLl+3IC/ftbASv2gga36KQPS+s/7di6pAXW92oChXmrAU68zYKsXGXDWKwyY68cN+OtnDazUDxrYqp8ysFg/YmC3/n8D6/V/GqIBl/8IJXyJE35GE/7IErYSCZu5hO10woEm4UiZcKhPGKskDLYSRosJw92E8XrCBUfCFVPCJV/CNWvCRXfCU4OExx59L1RAAQUUUIB+fQFqtMS2BfXafAAAAABJRU5ErkJggg==';

const PRIVATE: GallerySettings = {
  teamName: null,
  logo: null,
  introduction: null,
  websiteUrl: null,
  discordUrl: null,
  showPlayerNames: false,
  showDates: false,
  defaultGroup: 'killer',
  violationDisplay: 'collapse',
};

/** Fills an empty watchlist and publishes it at `/gallery/<publicId>`. */
async function publishSamples(
  c: AppContext,
  list: WatchlistRow,
  publisher: Pick<UserRow, 'id'>,
  publicId: string,
  settings: GallerySettings,
  samples: Sample[],
): Promise<void> {
  const { created } = await writeBuilds(
    c,
    list,
    { creates: samples.map(({ title, build }) => input(title, build)) },
    { userId: publisher.id },
  );
  await publishGallery(
    c,
    list,
    {
      expectedRevision: 0,
      settings,
      sheets: created.map(({ id, revision }, index) => ({
        buildId: id,
        revision,
        description: samples[index]!.description ?? null,
      })),
    },
    publisher,
  );
  // A random address would have to be looked up after every new database.
  await c.env.DB.prepare('UPDATE watch_galleries SET public_id = ? WHERE watchlist_id = ?').bind(publicId, list.id).run();
}

export async function fillShowcase(c: AppContext, list: WatchlistRow, publisher: Pick<UserRow, 'id'>): Promise<void> {
  await publishSamples(
    c,
    list,
    publisher,
    'dev-showcase',
    {
      teamName: 'Midnight Lanterns',
      logo: LOGO,
      introduction:
        'Every build we bring to Season 1, Killer and Survivor.\n日本語の紹介文も混ぜています。大会ルールに合わせて随時更新します。',
      websiteUrl: 'https://example.com/midnight-lanterns',
      discordUrl: 'https://discord.gg/example',
      showPlayerNames: true,
      showDates: true,
      defaultGroup: 'killer',
      violationDisplay: 'warn',
    },
    SHOWCASE,
  );

  // Changes waiting in the Gallery tab: an edited build, a new one, and a deleted one.
  const builds = new Map((await listBuilds(c.env.DB, list.id)).map((row) => [row.title, row]));
  const edited = builds.get('Runner vs Nurse')!;
  await writeBuilds(
    c,
    list,
    {
      creates: [input('Not published yet', SHOWCASE[4]!.build)],
      updates: [
        {
          row: edited,
          next: input(edited.title, {
            mode: 'solo_survivor',
            againstKillerSlug: 'the_nurse',
            survivor: survivor('Meg', ['lithe', 'deja_vu', 'iron_will', 'adrenaline']),
          }),
        },
      ],
      deletes: [builds.get('Huntress')!],
    },
    { userId: publisher.id },
  );
}

export const fillAnonymous = (c: AppContext, list: WatchlistRow, publisher: Pick<UserRow, 'id'>): Promise<void> =>
  publishSamples(c, list, publisher, 'dev-anonymous', PRIVATE, ANONYMOUS);
