/**
 * Sample data for reviewing the signed-in pages in development: one of each state that is tedious to
 * reach by hand. Every part is added only when it is missing, so seeding again brings back what was
 * deleted and leaves the rest as it is.
 *
 * The usernames of the extra accounts are also in the web app's account switcher (`DEV_ACCOUNTS`).
 */
import type { D1PreparedStatement } from '@cloudflare/workers-types';
import { type BalancingFileMap, createStarterWorkspace } from '@rbd/core';
import { DAY_MS, evaluateEligibility } from './eligibility.js';
import { seedWatchlists } from './dev-seed-watch.js';
import { createEvent } from './ephemeral.js';
import { ApiError } from './http.js';
import { findOrg } from './middleware.js';
import { createProject, findOrgProject, INACTIVE_AFTER_MS, publishUpload, writeSource } from './projects.js';
import { findRuleset } from './rulesets.js';
import { upsertDevUser } from './routes/auth.js';
import type { AppContext, OrgRow, ProjectRow, UserRow } from './types.js';

export const SAMPLE = { orgSlug: 'sample-league', rulesetSlug: 'season-1', versionTag: 'v1.0.0' } as const;

const starter = (slug: string, name: string): BalancingFileMap => {
  const { 'changelog/v0.1.0.md': _draft, ...files } = createStarterWorkspace({ slug, name });
  return files;
};

const released = (slug: string, name: string): BalancingFileMap => ({
  ...starter(slug, name),
  [`changelog/${SAMPLE.versionTag}.md`]: `---
version: "${SAMPLE.versionTag}"
title: ${JSON.stringify(name)}
---

- First published ruleset.
`,
});

/** The files with one more banned Survivor perk; an unknown perk is an error. */
const banning = (files: BalancingFileMap, perk: string): BalancingFileMap => ({
  ...files,
  'general.yaml': files['general.yaml']!.replace('blacklist: []  ', `blacklist: [${perk}]  `),
});

/** Runs `create`, unless the tester's own projects or events have used up the account's limit. */
async function withinLimit<T>(create: () => Promise<T>): Promise<T | null> {
  try {
    return await create();
  } catch (error) {
    if (error instanceof ApiError && ['event_quota_exceeded', 'project_limit_reached'].includes(error.code)) return null;
    throw error;
  }
}

/** Adds what is missing. Returns whether anything was. */
export async function seedDevData(c: AppContext): Promise<boolean> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  let added = false;

  /** Runs a statement that ends in `RETURNING`. */
  const run = async (sql: string, ...params: unknown[]): Promise<void> => {
    const { results } = await db.prepare(sql).bind(...params).all();
    added ||= results.length > 0;
  };

  const ensureOrg = async (
    slug: string,
    name: string,
    description: string,
    owner: UserRow,
    verifiedAt = now,
  ): Promise<OrgRow> => {
    await run(
      `INSERT INTO organizations (id, slug, name, description, owner_user_id, created_at, updated_at,
         representative_method, representative_verified_at, representative_verified_user_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, 'manual', ?6, ?5) ON CONFLICT (slug) DO NOTHING RETURNING id`,
      crypto.randomUUID(),
      slug,
      name,
      description,
      owner.id,
      verifiedAt,
    );
    const org = (await findOrg(db, slug))!;
    await ensureMember(org, org.owner_user_id, 'owner');
    return org;
  };

  const ensureMember = (org: OrgRow, userId: string, role: 'owner' | 'editor') =>
    run(
      `INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (org_id, user_id) DO NOTHING RETURNING org_id`,
      org.id,
      userId,
      role,
      now,
    );

  const ensurePublished = async (org: OrgRow, slug: string, name: string): Promise<void> => {
    if (await findRuleset(db, org.id, slug)) return;
    await publishUpload(c, {
      org,
      rulesetSlug: slug,
      files: released(slug, name),
      versionTag: SAMPLE.versionTag,
      actorUserId: org.owner_user_id,
      via: 'seed',
    });
    added = true;
  };

  const ensurePersonalProject = async (
    owner: UserRow,
    slug: string,
    name: string,
  ): Promise<ProjectRow | null> => {
    const exists = await db
      .prepare('SELECT 1 AS hit FROM projects WHERE owner_user_id = ? AND slug = ?')
      .bind(owner.id, slug)
      .first('hit');
    if (exists) return null;
    const project = await withinLimit(() =>
      createProject(c, {
        owner: { kind: 'personal', user: owner },
        slug,
        name,
        files: starter(slug, name),
        via: 'create',
        actorUserId: owner.id,
      }),
    );
    added ||= project !== null;
    return project;
  };

  /** Returns the event's ID, whether it was there or not; `null` when the owner has no room for it. */
  const ensureEvent = async (
    owner: UserRow,
    name: string,
    afterwards?: (eventId: string) => D1PreparedStatement,
  ): Promise<string | null> => {
    const existing = await db
      .prepare('SELECT id FROM ephemeral_rulesets WHERE owner_user_id = ? AND name_json = ?')
      .bind(owner.id, JSON.stringify(name))
      .first<string>('id');
    if (existing) return existing;
    const created = await withinLimit(() => createEvent(c, owner, { files: starter('event', name), name }));
    if (!created) return null;
    await afterwards?.(created.event.id).run();
    added = true;
    return created.event.id;
  };

  const organizer = await upsertDevUser(c, { persona: 'organizer' });
  const collaborator = await upsertDevUser(c, { persona: 'collaborator' });
  const applicant = await upsertDevUser(c, { persona: 'applicant' });
  const secondApplicant = await upsertDevUser(c, { persona: 'applicant', username: 'second-applicant' });
  const suspendedUser = await upsertDevUser(c, { persona: 'applicant', username: 'suspended-user' });
  // An account of its own: owning a suspended organization blocks everything else an owner can do.
  const suspendedOwner = await upsertDevUser(c, { persona: 'organizer', username: 'suspended-org-owner' });
  const reviewer = await upsertDevUser(c, { persona: 'reviewer' });
  const admin = await upsertDevUser(c, { persona: 'admin' });

  // The sample league: published, with an unpublished change and a second ruleset in preparation.
  const league = await ensureOrg(
    SAMPLE.orgSlug,
    'DBD Competitive League',
    'Sample organization for local development.',
    organizer,
  );
  await ensureMember(league, collaborator.id, 'editor');
  const seasonName = 'DBD Competitive League: Season 1';
  await ensurePublished(league, SAMPLE.rulesetSlug, seasonName);
  const season = await findOrgProject(db, league.id, SAMPLE.rulesetSlug);
  if (season?.revision === 1 && season.management === 'rbd') {
    const files = banning(released(SAMPLE.rulesetSlug, seasonName), 'dead_hard');
    added = (await writeSource(c, season, files, { via: 'upload', actorUserId: collaborator.id })) !== null || added;
  }
  if (!(await findOrgProject(db, league.id, 'season-2'))) {
    const created = await withinLimit(() =>
      createProject(c, {
        owner: { kind: 'org', org: league },
        slug: 'season-2',
        name: 'Season 2',
        files: starter('season-2', 'DBD Competitive League: Season 2'),
        via: 'create',
        actorUserId: collaborator.id,
      }),
    );
    added ||= created !== null;
  }

  // An organization whose representative check lapsed, with new evidence waiting for a reviewer.
  const recheck = await ensureOrg(
    'recheck-league',
    'Recheck League',
    'Its representative check has expired.',
    organizer,
    now - 210 * DAY_MS,
  );
  await run(
    `UPDATE organizations SET representative_pending_method = 'manual', representative_pending_evidence = ?1,
       representative_pending_user_id = owner_user_id, representative_pending_at = ?2
     WHERE id = ?3 AND representative_pending_at IS NULL AND representative_verified_at = ?4
       AND representative_review_feedback IS NULL RETURNING id`,
    'We still run the league; the staff list is at https://example.com/recheck-league/staff',
    now - DAY_MS,
    recheck.id,
    now - 210 * DAY_MS,
  );

  // Suspensions.
  const suspendedOrg = await ensureOrg('suspended-league', 'Suspended League', 'A suspended organization.', suspendedOwner);
  await ensurePublished(suspendedOrg, 'main', 'Suspended League Rules');
  for (const [table, id, reason] of [
    ['organizations', suspendedOrg.id, 'Impersonates another league.'],
    ['users', suspendedUser.id, 'Repeated spam events.'],
  ] as const) {
    await run(
      `UPDATE ${table} SET suspended_at = ?1, suspended_reason = ?2, suspended_by_user_id = ?3
       WHERE id = ?4 AND suspended_at IS NULL RETURNING id`,
      now,
      reason,
      admin.id,
      id,
    );
  }

  // Applications: two waiting for review (server check, manual evidence) and one rejected.
  const addRequest = (
    id: string,
    user: UserRow,
    slug: string,
    name: string,
    daysAgo: number,
    guild: { id: string; name: string } | null,
    rejection: string | null = null,
  ) => {
    const at = now - daysAgo * DAY_MS;
    return run(
      `INSERT INTO org_registration_requests (id, applicant_user_id, proposed_slug, proposed_name, description,
         contact_url, activity_evidence, applicant_notes, representative_method, representative_guild_id,
         representative_guild_name, representative_basis, representative_verified_at,
         representative_manual_evidence, applicant_eligibility_json, status, reviewer_user_id,
         review_feedback, reviewed_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 'A community league with weekly matches.', 'https://example.com/' || ?3,
         'Weekly scrims since 2024: https://example.com/brackets', 'Thank you for reviewing.', ?5, ?6, ?7, ?8, ?9,
         ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      id,
      user.id,
      slug,
      name,
      guild ? 'discord_guild' : 'manual',
      guild?.id ?? null,
      guild?.name ?? null,
      guild ? 'owner' : null,
      guild ? at : null,
      guild ? '' : 'We organize on Matrix; the staff list is at https://example.com/about',
      JSON.stringify(evaluateEligibility(user, 'org_application', { now, ownsSuspendedOrg: false })),
      rejection ? 'rejected' : 'pending',
      rejection ? reviewer.id : null,
      rejection,
      rejection ? at + DAY_MS : null,
      at,
    );
  };
  await addRequest('dev-request-guild', applicant, 'fog-league', 'Fog League', 1, {
    id: '123456789012345678',
    name: 'Fog League Server',
  });
  await addRequest('dev-request-manual', secondApplicant, 'trial-cup', 'Trial Cup', 3, null);
  await addRequest(
    'dev-request-rejected',
    applicant,
    'fog-cup',
    'Fog Cup',
    20,
    null,
    'Please link to at least one past event, then apply again.',
  );

  // Personal projects: a valid one, one with errors (and an earlier version without), an inactive one.
  await ensurePersonalProject(organizer, 'weekend-cup', 'Weekend Cup');
  const broken = await ensurePersonalProject(organizer, 'broken-draft', 'Draft with errors');
  if (broken) {
    await writeSource(c, broken, banning(starter('broken-draft', 'Draft with errors'), 'no_such_perk'), {
      via: 'upload',
      actorUserId: organizer.id,
    });
  }
  const inactive = await ensurePersonalProject(organizer, 'old-cup', 'Old Cup (inactive)');
  if (inactive) {
    await db
      .prepare('UPDATE projects SET last_used_at = ? WHERE id = ?')
      .bind(now - INACTIVE_AFTER_MS - 5 * DAY_MS, inactive.id)
      .run();
  }

  // Temporary events: running, ended, and hidden by an admin. They leave the organizer one free slot.
  const activeEventId = await ensureEvent(organizer, 'Friday Scrim');
  const endedEventId = await ensureEvent(organizer, 'Last Week Scrim (ended)', (id) =>
    db
      .prepare('UPDATE ephemeral_rulesets SET created_at = ?1, updated_at = ?1, ends_at = ?2, purge_at = ?3 WHERE id = ?4')
      .bind(now - 9 * DAY_MS, now - 2 * DAY_MS, now + 12 * DAY_MS, id),
  );
  const hiddenEvent = await ensureEvent(collaborator, 'Hidden Event', (id) =>
    db
      .prepare(
        `UPDATE ephemeral_rulesets SET moderation_status = 'hidden', moderation_reason = 'Offensive event name.',
           moderated_by_user_id = ?1, moderated_at = ?2 WHERE id = ?3`,
      )
      .bind(admin.id, now, id),
  );

  // Reports: two open, one resolved, one dismissed.
  const ruleset = (await findRuleset(db, league.id, SAMPLE.rulesetSlug))!;
  const onRuleset = ['ruleset', ruleset.id, `${SAMPLE.orgSlug}/${SAMPLE.rulesetSlug}`] as const;
  const onEvent = hiddenEvent ? (['ephemeral_ruleset', hiddenEvent, `/e/${hiddenEvent}`] as const) : onRuleset;
  for (const [id, target, reporter, category, details, status, note] of [
    ['dev-report-1', onRuleset, applicant.id, 'impersonation', 'This is not the official league.', 'open', null],
    ['dev-report-2', onEvent, null, 'inappropriate', '', 'open', null],
    ['dev-report-3', onEvent, applicant.id, 'spam', 'The same event every day.', 'resolved', 'Hid the event.'],
    ['dev-report-4', onRuleset, null, 'other', 'I do not like these rules.', 'dismissed', 'Not a violation.'],
  ] as const) {
    await run(
      `INSERT INTO abuse_reports (id, target_type, target_id, target_label, reporter_user_id, reporter_ip_hash,
         reason_category, details, status, resolver_user_id, resolution_note, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, 'dev-seed', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id`,
      id,
      ...target,
      reporter,
      category,
      details,
      status,
      status === 'open' ? null : admin.id,
      note,
      now - DAY_MS,
      status === 'open' ? null : now,
    );
  }

  const addedWatchlists = await seedWatchlists(c, {
    player: applicant,
    teammate: collaborator,
    guest: secondApplicant,
    org: league,
    rulesetId: ruleset.id,
    activeEventId,
    endedEventId,
  });
  return added || addedWatchlists;
}
