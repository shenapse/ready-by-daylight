import { createStarterWorkspace } from '@rbd/core';
import { Hono } from 'hono';
import { notFound } from '../http.js';
import { findOrg, isDevelopment } from '../middleware.js';
import { publishUpload } from '../projects.js';
import { findRuleset } from '../rulesets.js';
import type { AppEnv } from '../types.js';
import { upsertDevUser } from './auth.js';

const ORG_SLUG = 'sample-league';
const RULESET_SLUG = 'season-1';
const VERSION_TAG = 'v1.0.0';

function sampleBundle() {
  const { 'changelog/v0.1.0.md': _draft, ...files } = createStarterWorkspace({
    slug: RULESET_SLUG,
    name: 'DBD Competitive League: Season 1',
  });
  return {
    ...files,
    [`changelog/${VERSION_TAG}.md`]: `---
version: "${VERSION_TAG}"
title: "Season 1"
---

- First published ruleset.
`,
  };
}

/** Mounted at `/api/dev`. Does not exist outside development. */
export const devRoutes = new Hono<AppEnv>().post('/seed', async (c) => {
  if (!isDevelopment(c.env)) throw notFound('Route');
  const db = c.env.DB;
  const now = c.var.deps.now();
  const owner = await upsertDevUser(c, { persona: 'organizer' });
  await db.batch([
    db
      .prepare(
        `INSERT INTO organizations (id, slug, name, description, owner_user_id, created_at, updated_at,
           representative_method, representative_verified_at, representative_verified_user_id)
         VALUES (?1, ?2, 'DBD Competitive League', 'Sample organization for local development.',
           ?3, ?4, ?4, 'manual', ?4, ?3)
         ON CONFLICT (slug) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), ORG_SLUG, owner.id, now),
    db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role, joined_at)
         SELECT id, owner_user_id, 'owner', ?2 FROM organizations WHERE slug = ?1
         ON CONFLICT (org_id, user_id) DO NOTHING`,
      )
      .bind(ORG_SLUG, now),
  ]);
  const org = (await findOrg(db, ORG_SLUG))!;
  const seeded = !(await findRuleset(db, org.id, RULESET_SLUG));
  if (seeded) {
    await publishUpload(c, {
      org,
      rulesetSlug: RULESET_SLUG,
      files: sampleBundle(),
      versionTag: VERSION_TAG,
      actorUserId: owner.id,
      via: 'seed',
    });
  }
  return c.json({ seeded, orgSlug: ORG_SLUG, rulesetSlug: RULESET_SLUG, versionTag: VERSION_TAG });
});
