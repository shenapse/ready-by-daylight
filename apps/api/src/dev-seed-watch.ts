/** Sample watchlists for the Build Watch pages; part of the development data in `dev-seed.ts`. */
import type { BuildLoadout } from '@rbd/core';
import { randomToken, sha256Hex } from './crypto.js';
import { fillAnonymous, fillShowcase, input, survivor } from './dev-seed-gallery.js';
import { DAY_MS } from './eligibility.js';
import { publishGallery } from './gallery.js';
import type { AppContext, OrgRow, UserRow, WatchlistBuildRow, WatchlistRow } from './types.js';
import { evaluateWatchlist, writeBuilds } from './watch.js';
import { encryptWebhookField, maskWebhookUrl } from './watch-webhooks.js';

const solo = (...perks: string[]): BuildLoadout => ({
  mode: 'solo_survivor',
  againstKillerSlug: null,
  survivor: survivor('Meg', perks),
});
const slots = (size: number, slugs: string[]) => Array.from({ length: size }, (_, i) => slugs[i] ?? null);
const squad = (thirdItem: string, fourthPerk: string): BuildLoadout => ({
  mode: 'survivor_squad',
  againstKillerSlug: 'the_nurse',
  survivors: [
    survivor('Dwight', ['bond', 'unbreakable'], 'first_aid_kit'),
    survivor('Meg', ['sprint_burst', 'adrenaline'], 'emergency_med_kit'),
    survivor('Claudette', ['kindred', 'iron_will'], thirdItem),
    survivor('Jake', [fourthPerk, 'off_the_record']),
  ],
});

export interface WatchSeed {
  /** A player with personal watchlists, and their teammate. */
  player: UserRow;
  teammate: UserRow;
  /** Edits the organization's watchlist without belonging to the organization. */
  guest: UserRow;
  org: OrgRow;
  rulesetId: string;
  activeEventId: string | null;
  endedEventId: string | null;
}

/** Adds the watchlists that are missing. Returns whether there were any. */
export async function seedWatchlists(c: AppContext, seed: WatchSeed): Promise<boolean> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const { player, teammate, org } = seed;
  let added = false;

  /** Creates a watchlist and fills it, unless it is there already. */
  const ensure = async (
    id: string,
    name: string,
    owner: { user: UserRow } | { org: OrgRow },
    target: { rulesetId: string } | { eventId: string },
    notifyMode: WatchlistRow['notify_mode'],
    fill: (list: WatchlistRow) => Promise<unknown> = async () => undefined,
  ): Promise<void> => {
    const list = await db
      .prepare(
        `INSERT INTO watchlists (id, owner_user_id, org_id, name, target_type, ruleset_id, ephemeral_ruleset_id,
           target_name_json, notify_mode, notify_on_team_fix, created_by_user_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, COALESCE((SELECT name_json FROM rulesets WHERE id = ?6),
           (SELECT name_json FROM ephemeral_rulesets WHERE id = ?7)), ?8, 1, ?9, ?10, ?10)
         ON CONFLICT (id) DO NOTHING RETURNING *`,
      )
      .bind(
        id,
        'user' in owner ? owner.user.id : null,
        'org' in owner ? owner.org.id : null,
        name,
        'rulesetId' in target ? 'ruleset' : 'ephemeral_ruleset',
        'rulesetId' in target ? target.rulesetId : null,
        'eventId' in target ? target.eventId : null,
        notifyMode,
        'user' in owner ? owner.user.id : owner.org.owner_user_id,
        now - 7 * DAY_MS,
      )
      .first<WatchlistRow>();
    if (!list) return;
    await fill(list);
    await evaluateWatchlist(c, id);
    added = true;
  };

  const addToken = (list: WatchlistRow, name: string, access: 'read' | 'sync', createdBy: string) =>
    // Nobody knows these tokens: they only fill the list.
    sha256Hex(randomToken()).then((hash) =>
      db
        .prepare(
          `INSERT INTO watchlist_tokens (id, watchlist_id, name, access, token_prefix, token_hash,
             created_by_user_id, expires_at, last_used_at, created_at)
           VALUES (?, ?, ?, ?, 'rbd_watch_sample', ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), list.id, name, access, hash, createdBy, now + 60 * DAY_MS, now - DAY_MS, now - 7 * DAY_MS)
        .run(),
    );

  // A team's watchlist: valid and invalid builds, an edit by a teammate, an open invite, a paused webhook.
  await ensure('dev-watch-team', 'Fog Squad', { user: player }, { rulesetId: seed.rulesetId }, 'regression', async (list) => {
    await db.batch([
      db
        .prepare('INSERT INTO watchlist_members (watchlist_id, user_id, joined_at) VALUES (?, ?, ?)')
        .bind(list.id, teammate.id, now - 6 * DAY_MS),
      db
        .prepare(
          `INSERT INTO watchlist_invites (id, watchlist_id, token_hash, created_by_user_id, expires_at, max_uses, created_at)
           VALUES (?, ?, ?, ?, ?, 3, ?)`,
        )
        .bind(crypto.randomUUID(), list.id, await sha256Hex(randomToken()), player.id, now + 3 * DAY_MS, now),
    ]);
    const { created } = await writeBuilds(
      c,
      list,
      {
        creates: [
          // Season 1's unpublished change bans this perk: publishing it breaks the build.
          input('Dead Hard runner', solo('dead_hard', 'lithe', 'kindred'), { note: 'Breaks when Season 1 is updated.' }),
          input('Squad vs Nurse', squad('camping_aid_kit', 'bond')),
          input('Second squad', squad('camping_aid_kit', 'lithe')),
        ],
      },
      { userId: player.id },
    );
    const fixed = created.find((row: WatchlistBuildRow) => row.title === 'Second squad')!;
    await writeBuilds(
      c,
      list,
      { updates: [{ row: fixed, next: input(fixed.title, squad('commodious_toolbox', 'lithe'), { note: 'One med-kit fewer.' }) }] },
      { userId: teammate.id },
    );

    // Published before one of its builds was edited, so that there is a change to publish.
    await publishGallery(
      c,
      list,
      {
        expectedRevision: 0,
        settings: {
          teamName: 'Fog Squad',
          logo: null,
          introduction: null,
          websiteUrl: null,
          discordUrl: null,
          showPlayerNames: false,
          showDates: true,
          violationDisplay: 'warn',
        },
        sheets: created.map((row) => ({ buildId: row.id, revision: row.revision + Number(row.id === fixed.id), description: null })),
      },
      player,
    );
    // As if published while a person could still show more: visitors do not see it, and the tab says so.
    await db
      .prepare(
        `UPDATE watch_galleries SET settings_json = json_set(settings_json,
           '$.introduction', 'Builds we bring to Season 1.', '$.websiteUrl', 'https://example.com/fog-squad')
         WHERE watchlist_id = ?`,
      )
      .bind(list.id)
      .run();
    const [runner] = created;
    await writeBuilds(
      c,
      list,
      { updates: [{ row: runner!, next: input(runner!.title, solo('dead_hard', 'lithe', 'adrenaline'), { note: runner!.note }) }] },
      { userId: player.id },
    );

    // Paused, so that no check sends anything to this made-up address.
    const webhookId = crypto.randomUUID();
    const url = 'https://hooks.example.com/rbd';
    await db
      .prepare(
        `INSERT INTO watchlist_webhooks (id, watchlist_id, kind, label, url_encrypted, url_masked, secret_encrypted,
           paused_at, paused_reason, consecutive_failures, last_delivered_at, last_status_code, last_error,
           created_by_user_id, created_at, updated_at)
         VALUES (?1, ?2, 'generic', 'Team site', ?3, ?4, ?5, ?6, 'repeated_failures', 5, ?7, 500, 'http_500', ?8, ?9, ?9)`,
      )
      .bind(
        webhookId,
        list.id,
        await encryptWebhookField(c.env, webhookId, 'url', url),
        maskWebhookUrl('generic', url),
        await encryptWebhookField(c.env, webhookId, 'secret', randomToken()),
        now - DAY_MS,
        now - 5 * DAY_MS,
        player.id,
        now - 7 * DAY_MS,
      )
      .run();
    await db.batch(
      ([['test', 'sent', 200, null, 5], ['build_regression', 'failed', 500, 'http_500', 1]] as const).map(
        ([type, status, httpStatus, error, daysAgo]) =>
          db
            .prepare(
              `INSERT INTO watchlist_deliveries (id, watchlist_id, webhook_id, event_type, status, http_status, error_message, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(crypto.randomUUID(), list.id, webhookId, type, status, httpStatus, error, now - daysAgo * DAY_MS),
      ),
    );
    await addToken(list, 'Read-only script', 'read', player.id);
  });

  // The other states of a watchlist: without builds, and with a target that has ended.
  if (seed.activeEventId) {
    await ensure('dev-watch-empty', 'Friday updates', { user: player }, { eventId: seed.activeEventId }, 'ruleset_updates');
  }
  if (seed.endedEventId) {
    await ensure('dev-watch-ended', 'Last week', { user: player }, { eventId: seed.endedEventId }, 'all_changes', (list) =>
      writeBuilds(c, list, { creates: [input('Old runner', solo('sprint_burst', 'adrenaline'))] }, { userId: player.id }),
    );
  }

  // An organization's watchlist, kept in sync by an external service.
  await ensure('dev-watch-org', 'Recommended builds', { org }, { rulesetId: seed.rulesetId }, 'all_changes', async (list) => {
    await addToken(list, 'League site', 'sync', org.owner_user_id);
    await db
      .prepare('INSERT INTO watchlist_members (watchlist_id, user_id, joined_at) VALUES (?, ?, ?)')
      .bind(list.id, seed.guest.id, now - 2 * DAY_MS)
      .run();
    const external = (id: string) => ({ externalId: id, externalUrl: `https://example.com/builds/${id}` });
    await writeBuilds(
      c,
      list,
      {
        creates: [
          input('Beginner Survivor', solo('kindred', 'bond'), external('beginner')),
          input(
            'Nurse',
            {
              mode: 'solo_killer',
              killer: {
                killerSlug: 'the_nurse',
                perks: slots(4, ['corrupt_intervention', 'lethal_pursuer']),
                addons: slots(2, []),
                offering: null,
              },
            },
            external('nurse'),
          ),
        ],
      },
      { label: 'League site' },
    );
  });

  // Larger galleries, for reviewing the public page itself.
  await ensure('dev-watch-showcase', 'Gallery showcase', { org }, { rulesetId: seed.rulesetId }, 'regression', (list) =>
    fillShowcase(c, list, org),
  );
  await ensure('dev-watch-anonymous', 'Starter builds', { user: player }, { rulesetId: seed.rulesetId }, 'regression', (list) =>
    fillAnonymous(c, list, player),
  );

  return added;
}
