import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { randomToken } from '../crypto.js';
import { orgRequestJson, upsertUser, userJson } from '../db.js';
import { ApiError, notFound, readJson } from '../http.js';
import {
  cookieOptions,
  currentUser,
  isDevAuthEnabled,
  issueCookie,
  SESSION_COOKIE,
} from '../middleware.js';
import type { AppContext, AppEnv, OrgRequestRow, OrgRole, UserRow } from '../types.js';

const STATE_COOKIE = 'rbd_oauth_state';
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
});

async function fetchDiscordUser(c: AppContext, code: string) {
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
    return discordUserSchema.parse(
      await request('/users/@me', { headers: { Authorization: `Bearer ${access_token}` } }),
    );
  } catch (error) {
    console.error('Discord login failed', error);
    throw new ApiError(502, 'discord_error', 'Discord login failed; please try again');
  }
}

const devLoginSchema = z.object({
  persona: z.enum(['admin', 'reviewer', 'organizer', 'collaborator', 'applicant']),
  username: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,32}$/)
    .optional(),
});

/** The same persona and username always map to the same user. */
export function upsertDevUser(
  c: AppContext,
  { persona, username }: z.infer<typeof devLoginSchema>,
): Promise<UserRow> {
  const key = username ? `${persona}-${username}` : persona;
  return upsertUser(
    c.env.DB,
    {
      id: `dev-${key}`,
      discordId: `dev-${key}`,
      username: username ?? persona,
      displayName: username ?? `Dev ${persona[0]!.toUpperCase()}${persona.slice(1)}`,
      avatar: null,
      platformRole: persona === 'admin' || persona === 'reviewer' ? persona : undefined,
    },
    c.var.deps.now(),
  );
}

export const authRoutes = new Hono<AppEnv>()
  .get('/discord', (c) => {
    const { clientId, redirectUri } = discordConfig(c);
    const state = randomToken();
    setCookie(c, STATE_COOKIE, state, cookieOptions(c, 10 * 60));
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: 'identify',
      state,
    }).toString();
    return c.redirect(url.href);
  })

  .get('/discord/callback', async (c) => {
    const expectedState = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: '/' });
    const { code, state, error } = c.req.query();
    if (!expectedState || state !== expectedState) {
      throw new ApiError(400, 'invalid_state', 'Login expired; please try again');
    }
    if (error) return c.redirect('/organizer?login=cancelled');
    if (!code) throw new ApiError(400, 'invalid_request', 'Missing authorization code');

    const profile = await fetchDiscordUser(c, code);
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
      },
      c.var.deps.now(),
    );
    await issueCookie(c, 'session', user.id);
    return c.redirect('/organizer');
  })

  .post('/dev-login', async (c) => {
    if (!isDevAuthEnabled(c.env)) throw notFound('Route');
    const user = await upsertDevUser(c, await readJson(c, devLoginSchema));
    await issueCookie(c, 'session', user.id);
    await issueCookie(c, 'human');
    return c.json({ user: userJson(user) });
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
    const [memberships, pending] = await Promise.all([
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
      devAuthEnabled,
    });
  })

  .post('/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });
