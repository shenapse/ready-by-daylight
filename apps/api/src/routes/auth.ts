import { Hono } from 'hono';
import { deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import { deleteAccount } from '../accounts.js';
import { randomToken, type TokenClaims } from '../crypto.js';
import {
  auditStatement,
  type DiscordFacts,
  orgRequestJson,
  updateUserFacts,
  upsertUser,
  userJson,
} from '../db.js';
import {
  DAY_MS,
  discordVerificationJson,
  eligibilitySummary,
  GUILD_CHECK_FRESH_MS,
  guildPermissionBasis,
  isSnowflake,
  snowflakeTimestamp,
} from '../eligibility.js';
import { ApiError, notFound, parseWith, readJson } from '../http.js';
import {
  currentUser,
  isDevAuthEnabled,
  issueCookie,
  OAUTH_STATE_COOKIE,
  rateLimit,
  readCookie,
  requireUser,
  SESSION_COOKIE,
} from '../middleware.js';
import type {
  AppContext,
  AppEnv,
  GuildPermissionBasis,
  GuildVerificationRow,
  OrgRequestRow,
  OrgRole,
  UserRow,
} from '../types.js';
import { acceptOrgInvite } from './organizer.js';
import { acceptProjectInvite } from './project-members.js';
import { acceptWatchInvite } from './watch.js';

const DISCORD_API = 'https://discord.com/api';

function discordConfig(c: AppContext) {
  const { DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_REDIRECT_URI, PUBLIC_BASE_URL } = c.env;
  if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
    throw new ApiError(503, 'discord_not_configured', 'Discord login is not configured');
  }
  return {
    clientId: DISCORD_CLIENT_ID,
    clientSecret: DISCORD_CLIENT_SECRET,
    redirectUri:
      DISCORD_REDIRECT_URI ||
      new URL('/api/auth/discord/callback', PUBLIC_BASE_URL || c.req.url).href,
  };
}

const discordUserSchema = z.object({
  id: z.string().min(1),
  username: z.string(),
  global_name: z.string().nullish(),
  avatar: z.string().nullish(),
  /** Present with the `email` scope. The address itself is read but never stored. */
  verified: z.boolean().nullish(),
  mfa_enabled: z.boolean().nullish(),
  bot: z.boolean().nullish(),
  system: z.boolean().nullish(),
});

const discordGuildSchema = z.object({
  id: z.string(),
  name: z.string(),
  owner: z.boolean().optional(),
  permissions: z.union([z.string(), z.number()]).optional(),
});

type DiscordUser = z.infer<typeof discordUserSchema>;
type Purpose = NonNullable<TokenClaims['purpose']>;

const SCOPES: Record<Purpose, string> = {
  login: 'identify email',
  reconfirm: 'identify email',
  // Server lists are requested only to verify an organization representative.
  guild: 'identify email guilds',
};

/**
 * Exchanges the code and reads what the purpose needs. The access token lives only for this
 * request; for `guild`, only the one chosen server is returned, never the whole list.
 */
async function fetchDiscord(c: AppContext, code: string, guildId?: string) {
  const { clientId, clientSecret, redirectUri } = discordConfig(c);
  const request = async (path: string, init: RequestInit): Promise<unknown> => {
    const response = await c.var.deps.fetch(DISCORD_API + path, init);
    if (!response.ok) throw new Error(`Discord answered ${response.status} for ${path}`);
    return response.json();
  };
  try {
    const { access_token } = z.object({ access_token: z.string() }).parse(
      await request('/oauth2/token', {
        method: 'POST',
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      }),
    );
    const headers = { Authorization: `Bearer ${access_token}` };
    const profile = discordUserSchema.parse(await request('/users/@me', { headers }));
    let guild: z.infer<typeof discordGuildSchema> | null = null;
    if (guildId !== undefined) {
      const guilds = z.array(discordGuildSchema).parse(await request('/users/@me/guilds', { headers }));
      guild = guilds.find((candidate) => candidate.id === guildId) ?? null;
    }
    return { profile, guild };
  } catch (error) {
    console.error('Discord login failed', error);
    throw new ApiError(502, 'discord_error', 'Discord login failed; please try again');
  }
}

function factsFrom(profile: DiscordUser, now: number): DiscordFacts {
  return {
    accountCreatedAt: snowflakeTimestamp(profile.id),
    emailVerified: profile.verified === true,
    mfaEnabled: profile.mfa_enabled === true,
    botOrSystem: profile.bot === true || profile.system === true,
    verifiedAt: now,
  };
}

/** Pages a login or a re-confirmation may return to: every page of the web app, each spelled out (`/try` is the former address of the Web Editor). Keep in step with `RETURN_TO` in `apps/web/src/lib/returnTo.ts`. */
const RETURN_TO =
  /^\/(|admin|editor|oauth\/consent|organizer|privacy|sandbox|terms|try|rules(?:\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9_-]{1,128})?|workspace(?:\/[A-Za-z0-9-]{1,64}(?:\/preview)?|\/invite\/[A-Za-z0-9_-]{1,128})?|preview\/[A-Za-z0-9_-]{1,128}|gallery\/[A-Za-z0-9_-]{1,128}|watch(?:\/[A-Za-z0-9_-]{1,128}|\/invite\/[A-Za-z0-9_-]{1,128})?|e\/[A-Za-z0-9_-]{1,64}(?:\/craft)?)(\?[A-Za-z0-9\-._~%=&+]*)?$/;

const MAX_RETURN_TO: Record<'login' | 'reconfirm', number> = {
  login: 3000,
  // Together with the user it is bound to, the state must fit in a cookie of 4096 bytes.
  reconfirm: 2800,
};
const isReturnTo = (address: string, purpose: keyof typeof MAX_RETURN_TO): boolean =>
  address.length <= MAX_RETURN_TO[purpose] && RETURN_TO.test(address);

/** The invite that a page to return to is for, if any. */
function inviteOf(address: string) {
  const url = new URL(address, 'http://localhost');
  const [, page, token] = /^\/(workspace|watch)\/invite\/([A-Za-z0-9_-]+)$/.exec(url.pathname) ?? [];
  if (token) return { page: page as 'workspace' | 'watch', token };
  const orgToken = url.pathname === '/organizer' ? url.searchParams.get('invite') : null;
  return orgToken ? { page: 'organizer' as const, token: orgToken } : null;
}

const joinedPage = {
  workspace: (id: string) => `/workspace/${encodeURIComponent(id)}`,
  watch: (id: string) => `/watch/${encodeURIComponent(id)}`,
  organizer: (slug: string) => `/organizer?view=${encodeURIComponent(slug)}`,
};

/**
 * Completes the invite that a login was started for, and returns the page to show. Where that fails, it is
 * the invite's own page, which says what is wrong and lets the person try again: they are logged in.
 */
async function joinAfterLogin(c: AppContext, user: UserRow, address: string): Promise<string> {
  const { page, token } = inviteOf(address)!;
  try {
    const joined =
      page === 'workspace'
        ? (await acceptProjectInvite(c, user, token)).project.id
        : page === 'watch'
          ? (await acceptWatchInvite(c, user, token)).watchlist.id
          : (await acceptOrgInvite(c, user, token)).org.slug;
    return withResult(joinedPage[page](joined), 'joined');
  } catch (error) {
    if (!(error instanceof ApiError)) {
      console.error('Could not complete an invite after the login', error);
      return withResult(address, 'join_failed');
    }
    const { projectId, watchlistId, orgSlug } = error.details as Record<string, string | undefined>;
    const existing = error.code === 'already_member' ? (projectId ?? watchlistId ?? orgSlug) : undefined;
    if (existing) return withResult(joinedPage[page](existing), 'already_joined');
    const isGone = error.code === 'invite_unavailable' || error.status === 404;
    return withResult(address, isGone ? 'join_gone' : error.code === 'eligibility_unmet' ? 'join_ineligible' : 'join_failed');
  }
}

const startSchema = z
  .object({
    purpose: z.enum(['login', 'reconfirm', 'guild']).default('login'),
    guildId: z.string().optional(),
    returnTo: z.string().optional(),
    /** For a login from an invite's page: join by that invite as soon as the login is done. */
    join: z.literal('1').optional(),
  })
  // A login with a bad address is refused. A re-confirmation goes on, and ends at the organizer page.
  .refine(({ purpose, returnTo }) => purpose !== 'login' || returnTo === undefined || isReturnTo(returnTo, purpose), {
    path: ['returnTo'],
    message: 'Not a page to return to',
  });

const devLoginSchema = z.object({
  persona: z.enum(['admin', 'reviewer', 'organizer', 'collaborator', 'applicant']),
  username: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,32}$/)
    .optional(),
  /** Development only: simulated Discord facts, so the eligibility policy can be exercised. */
  accountAgeDays: z.number().int().min(0).max(20_000).default(3 * 365),
  emailVerified: z.boolean().default(true),
  mfaEnabled: z.boolean().default(true),
  /** How long ago the simulated Discord confirmation happened. */
  verifiedDaysAgo: z.number().int().min(0).max(5_000).default(0),
});

/** The same persona and username always map to the same user. */
export function upsertDevUser(
  c: AppContext,
  input: z.input<typeof devLoginSchema>,
): Promise<UserRow> {
  const { persona, username, accountAgeDays, emailVerified, mfaEnabled, verifiedDaysAgo } =
    devLoginSchema.parse(input);
  const key = username ? `${persona}-${username}` : persona;
  const now = c.var.deps.now();
  return upsertUser(
    c.env.DB,
    {
      id: `dev-${key}`,
      discordId: `dev-${key}`,
      username: username ?? persona,
      displayName: username ?? `Dev ${persona[0]!.toUpperCase()}${persona.slice(1)}`,
      avatar: null,
      platformRole: persona === 'admin' || persona === 'reviewer' ? persona : undefined,
      facts: {
        accountCreatedAt: now - accountAgeDays * DAY_MS,
        emailVerified,
        mfaEnabled,
        botOrSystem: false,
        verifiedAt: now - verifiedDaysAgo * DAY_MS,
      },
    },
    now,
  );
}

const devGuildSchema = z.object({
  guildId: z.string().regex(/^\d{17,20}$/),
  guildName: z.string().trim().min(1).max(100).default('Dev Server'),
  basis: z.enum(['owner', 'administrator', 'manage_guild']).default('owner'),
});

const insertGuildVerification = (
  c: AppContext,
  user: UserRow,
  guild: { id: string; name: string },
  basis: GuildPermissionBasis,
  now: number,
) =>
  c.env.DB.prepare(
    `INSERT INTO discord_guild_verifications (id, user_id, discord_id, guild_id, guild_name,
       permission_basis, verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  )
    .bind(crypto.randomUUID(), user.id, user.discord_id, guild.id, guild.name.slice(0, 100), basis, now)
    .first<GuildVerificationRow>();

/** Guild checks usable for an application or a representative re-check. */
export const recentGuildVerifications = (c: AppContext, userId: string) =>
  c.env.DB.prepare(
    `SELECT * FROM discord_guild_verifications WHERE user_id = ? AND verified_at > ?
     ORDER BY verified_at DESC LIMIT 10`,
  )
    .bind(userId, c.var.deps.now() - GUILD_CHECK_FRESH_MS)
    .all<GuildVerificationRow>();

export const guildVerificationJson = (row: GuildVerificationRow) => ({
  id: row.id,
  guildId: row.guild_id,
  guildName: row.guild_name,
  basis: row.permission_basis,
  verifiedAt: row.verified_at,
});

/** Reports the result on the page that a re-confirmation, or a login to join, was started from, or else on the organizer page. */
function redirectWith(c: AppContext, claims: TokenClaims, result: string) {
  const isKnown =
    (claims.purpose === 'reconfirm' || claims.join === true) && claims.ret !== undefined && isReturnTo(claims.ret, 'reconfirm');
  return c.redirect(withResult(isKnown ? claims.ret! : '/organizer', result));
}

function withResult(address: string, result: string): string {
  const [path, query] = address.split('?');
  const params = new URLSearchParams(query);
  params.set('discord', result);
  return `${path}?${params}`;
}

export const authRoutes = new Hono<AppEnv>()
  .get('/discord', async (c) => {
    const { purpose, guildId, returnTo, join } = parseWith(startSchema, c.req.query());
    const { clientId, redirectUri } = discordConfig(c);
    let sub: string | undefined;
    if (purpose !== 'login') {
      // Re-confirmation is bound to the logged-in user; the callback insists on the same Discord ID.
      sub = (await requireUser(c)).id;
      if (purpose === 'guild' && !(guildId && isSnowflake(guildId))) {
        throw new ApiError(400, 'invalid_guild_id', 'Enter the numeric ID of your Discord server');
      }
    }
    // Joining takes a click on the site's own invite page. A link from elsewhere only logs in, and the
    // invite's page then asks.
    const joins =
      join !== undefined &&
      purpose === 'login' &&
      returnTo !== undefined &&
      isReturnTo(returnTo, 'reconfirm') &&
      inviteOf(returnTo) !== null &&
      c.req.header('Sec-Fetch-Site') === 'same-origin';
    const state = randomToken();
    await issueCookie(c, 'oauth', sub, {
      nonce: state,
      purpose,
      ...(purpose === 'guild' && { gid: guildId }),
      // A server check always ends at the organizer page, which keeps what was typed for it.
      ...(purpose !== 'guild' && returnTo && isReturnTo(returnTo, purpose) && { ret: returnTo }),
      ...(joins && { join: true as const }),
    });
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPES[purpose],
      state,
      ...(purpose !== 'login' && { prompt: 'consent' }),
    }).toString();
    return c.redirect(url.href);
  })

  .get('/discord/callback', async (c) => {
    const claims = await readCookie(c, 'oauth');
    deleteCookie(c, OAUTH_STATE_COOKIE, { path: '/' });
    const { code, state, error } = c.req.query();
    if (!claims?.nonce || state !== claims.nonce) {
      throw new ApiError(400, 'invalid_state', 'Login expired; please try again');
    }
    if (error) return redirectWith(c, claims, 'cancelled');
    if (!code) throw new ApiError(400, 'invalid_request', 'Missing authorization code');
    const purpose = claims.purpose ?? 'login';
    const now = c.var.deps.now();

    if (purpose === 'login') {
      let profile: DiscordUser;
      try {
        ({ profile } = await fetchDiscord(c, code));
      } catch (failure) {
        if (claims.join && failure instanceof ApiError) return redirectWith(c, claims, 'login_failed');
        throw failure;
      }
      const adminIds = (c.env.INITIAL_ADMIN_DISCORD_IDS ?? '').split(',').map((id) => id.trim());
      const user = await upsertUser(
        c.env.DB,
        {
          id: crypto.randomUUID(),
          discordId: profile.id,
          username: profile.username,
          displayName: profile.global_name ?? null,
          avatar: profile.avatar ?? null,
          platformRole: adminIds.includes(profile.id) ? 'admin' : undefined,
          facts: factsFrom(profile, now),
        },
        now,
      );
      await issueCookie(c, 'session', user.id);
      if (claims.join && claims.ret) return c.redirect(await joinAfterLogin(c, user, claims.ret));
      return c.redirect(claims.ret && RETURN_TO.test(claims.ret) ? claims.ret : '/organizer');
    }

    // Re-confirmation: the session must still be the user who started it, and Discord must answer
    // for the same account. Another Discord account never replaces the stored facts.
    const user = await currentUser(c);
    if (!user || user.id !== claims.sub) return redirectWith(c, claims, 'session_mismatch');
    const { profile, guild } = await fetchDiscord(c, code, claims.gid);
    if (profile.id !== user.discord_id) {
      await auditStatement(c.env.DB, {
        actorUserId: user.id,
        action: 'user.discord_reconfirm_mismatch',
        targetType: 'user',
        targetId: user.id,
        metadata: { purpose },
        now,
      }).run();
      return redirectWith(c, claims, 'account_mismatch');
    }
    const updated = (await updateUserFacts(
      c.env.DB,
      user.id,
      {
        username: profile.username,
        displayName: profile.global_name ?? null,
        avatar: profile.avatar ?? null,
        facts: factsFrom(profile, now),
      },
      now,
    ))!;
    if (purpose === 'reconfirm') return redirectWith(c, claims, 'reconfirmed');

    const basis = guild && guildPermissionBasis(guild);
    if (!guild || !basis) {
      await auditStatement(c.env.DB, {
        actorUserId: user.id,
        action: 'user.guild_verify_failed',
        targetType: 'user',
        targetId: user.id,
        metadata: { guildId: claims.gid, member: guild !== null },
        now,
      }).run();
      return redirectWith(c, claims, guild ? 'guild_not_permitted' : 'guild_not_found');
    }
    const verification = (await insertGuildVerification(c, updated, guild, basis, now))!;
    await auditStatement(c.env.DB, {
      actorUserId: user.id,
      action: 'user.guild_verify',
      targetType: 'discord_guild',
      targetId: guild.id,
      metadata: { verificationId: verification.id, basis },
      now,
    }).run();
    return redirectWith(c, claims, 'guild_verified');
  })

  .post('/dev-login', async (c) => {
    if (!isDevAuthEnabled(c.env)) throw notFound('Route');
    const user = await upsertDevUser(c, await readJson(c, devLoginSchema));
    await issueCookie(c, 'session', user.id);
    await issueCookie(c, 'human');
    return c.json({ user: userJson(user) });
  })

  /** Development only: records a guild check without Discord, like a successful `guild` OAuth. */
  .post('/dev-guild-verify', async (c) => {
    if (!isDevAuthEnabled(c.env)) throw notFound('Route');
    const user = await requireUser(c);
    const input = await readJson(c, devGuildSchema);
    const row = (await insertGuildVerification(
      c,
      user,
      { id: input.guildId, name: input.guildName },
      input.basis,
      c.var.deps.now(),
    ))!;
    return c.json({ verification: guildVerificationJson(row) }, 201);
  })

  .get('/eligibility', async (c) => {
    const user = await requireUser(c);
    const now = c.var.deps.now();
    const guilds = await recentGuildVerifications(c, user.id);
    return c.json({
      discord: discordVerificationJson(user, now),
      eligibility: await eligibilitySummary(c, user),
      guildVerifications: guilds.results.map(guildVerificationJson),
    });
  })

  .get('/me', async (c) => {
    const user = await currentUser(c);
    const devAuthEnabled = isDevAuthEnabled(c.env);
    if (!user) {
      return c.json({
        authenticated: false,
        user: null,
        memberships: [],
        pendingRequests: [],
        devAuthEnabled,
      });
    }
    const now = c.var.deps.now();
    const [memberships, pending, eligibility, guilds] = await Promise.all([
      c.env.DB.prepare(
        `SELECT o.id, o.slug, o.name, o.avatar_url, o.suspended_at, o.suspended_reason,
                m.role, m.joined_at
         FROM org_members m JOIN organizations o ON o.id = m.org_id
         WHERE m.user_id = ? ORDER BY o.name`,
      )
        .bind(user.id)
        .all<{
          id: string;
          slug: string;
          name: string;
          avatar_url: string | null;
          suspended_at: number | null;
          suspended_reason: string | null;
          role: OrgRole;
          joined_at: number;
        }>(),
      c.env.DB.prepare(
        `SELECT * FROM org_registration_requests
         WHERE applicant_user_id = ? AND status = 'pending' ORDER BY created_at DESC`,
      )
        .bind(user.id)
        .all<OrgRequestRow>(),
      eligibilitySummary(c, user),
      recentGuildVerifications(c, user.id),
    ]);
    return c.json({
      authenticated: true,
      user: userJson(user),
      memberships: memberships.results.map((row) => ({
        orgId: row.id,
        orgSlug: row.slug,
        orgName: row.name,
        orgAvatarUrl: row.avatar_url,
        suspendedAt: row.suspended_at,
        suspendedReason: row.suspended_reason,
        role: row.role,
        joinedAt: row.joined_at,
      })),
      pendingRequests: pending.results.map(orgRequestJson),
      discord: discordVerificationJson(user, now),
      eligibility,
      guildVerifications: guilds.results.map(guildVerificationJson),
      devAuthEnabled,
    });
  })

  /** Deletes the account for good. The username is typed in, so that no stray request can do it. */
  .delete('/me', rateLimit('account-delete', 10, 60 * 60_000), async (c) => {
    const user = await requireUser(c);
    const { username } = await readJson(c, z.object({ username: z.string().max(100) }));
    if (username !== user.discord_username) {
      throw new ApiError(400, 'confirmation_mismatch', 'Enter your username to confirm');
    }
    await deleteAccount(c, user);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  })

  .post('/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });
