import { BundleError, runtimeEnvironment } from '@rbd/core';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { ApiError, notFound } from './http.js';
import { verifyTurnstile } from './middleware.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { devRoutes } from './routes/dev.js';
import { eventRoutes } from './routes/events.js';
import { githubProjectRoutes, githubRoutes } from './routes/github.js';
import { mcpProjectRoutes, mcpRoutes } from './routes/mcp.js';
import { oauthRoutes, wellKnownRoutes } from './routes/oauth.js';
import { organizerRoutes } from './routes/organizer.js';
import { projectInviteRoutes, projectMemberRoutes } from './routes/project-members.js';
import { projectRoutes, sharedRoutes } from './routes/projects.js';
import { publicRoutes } from './routes/public.js';
import { watchRoutes } from './routes/watch.js';
import type { AppContext, AppDeps, AppEnv } from './types.js';

/** Larger than the biggest bundle `@rbd/core` accepts, with room for base64 or JSON escaping. */
const MAX_BODY_BYTES = 12 * 1024 * 1024;
/**
 * For routes that anyone can call and that take only short forms. Validating a large JSON array can
 * exhaust the Worker's memory (GHSA-mrhx-c7xc-m3w5), so the size is limited before parsing.
 */
const MAX_PUBLIC_BODY_BYTES = 64 * 1024;
/** Room for a full organization watchlist in one sync request. */
const MAX_WATCH_BODY_BYTES = 2 * 1024 * 1024;
const PUBLIC_FORM_PATHS = ['/api/auth/*', '/api/oauth/*', '/api/public/*'];

const limitBody = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: () => {
      throw new ApiError(413, 'payload_too_large', 'The request body is too large');
    },
  });

function errorResponse(error: Error, c: AppContext): Response {
  if (error instanceof ApiError) {
    return c.json(
      { error: error.code, message: error.message, ...error.details },
      error.status,
      error.headers,
    );
  }
  if (error instanceof BundleError) {
    const { code: reason, path, message } = error;
    return c.json({ error: 'invalid_bundle', message, reason, path }, 400);
  }
  if (error instanceof HTTPException) return error.getResponse();
  console.error(error);
  return c.json({ error: 'internal_error', message: 'Something went wrong' }, 500);
}

/** The real dependencies, for requests, the queue consumer and the cron alike. */
export const defaultDeps = (overrides: Partial<AppDeps> = {}): AppDeps => ({
  turnstileVerifier: verifyTurnstile,
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  ...overrides,
});

export function createApp(overrides: Partial<AppDeps> = {}): Hono<AppEnv> {
  const deps = defaultDeps(overrides);
  const app = new Hono<AppEnv>();

  app.use(async (c, next) => {
    c.set('deps', deps);
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('X-Robots-Tag', 'noindex, nofollow, noai, noimageai');
  });
  app.get('/robots.txt', (c) => c.text('User-agent: *\nAllow: /docs/\nDisallow: /\n'));
  // OAuth discovery for Remote MCP (RFC 9728, RFC 8414).
  app.route('/.well-known', wellKnownRoutes);
  app.all('/.well-known/*', (c) => errorResponse(notFound('Document'), c));

  app.use('/api/*', async (c, next) => {
    await next();
    // Only public reads opt into caching; everything else, errors included, is never stored.
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  });
  for (const path of PUBLIC_FORM_PATHS) app.use(path, limitBody(MAX_PUBLIC_BODY_BYTES));
  app.use('/api/watch/*', limitBody(MAX_WATCH_BODY_BYTES));
  app.use('/api/*', limitBody(MAX_BODY_BYTES));
  app.get('/api/health', (c) => c.json({ ok: true }));
  app.get('/api/version', (c) => c.json(runtimeEnvironment()));
  app.route('/api/public', publicRoutes);
  app.route('/api/auth', authRoutes);
  app.route('/api/admin', adminRoutes);
  app.route('/api/dev', devRoutes);
  app.route('/api/events', eventRoutes);
  app.route('/api/github', githubRoutes);
  app.route('/api/projects', projectRoutes);
  app.route('/api/projects', githubProjectRoutes);
  app.route('/api/projects', mcpProjectRoutes);
  app.route('/api/projects', projectMemberRoutes);
  app.route('/api/project-invites', projectInviteRoutes);
  app.route('/api/shared', sharedRoutes);
  app.route('/api/mcp', mcpRoutes);
  app.route('/api/oauth', oauthRoutes);
  app.route('/api/watch', watchRoutes);
  app.route('/api', organizerRoutes);
  app.all('/api/*', () => {
    throw notFound('Route');
  });

  app.notFound((c) =>
    c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : errorResponse(notFound('Page'), c),
  );
  app.onError(errorResponse);
  return app;
}
