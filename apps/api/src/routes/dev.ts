import { Hono } from 'hono';
import { SAMPLE, seedDevData } from '../dev-seed.js';
import { notFound } from '../http.js';
import { isDevelopment } from '../middleware.js';
import type { AppEnv } from '../types.js';

/** Mounted at `/api/dev`. Does not exist outside development. */
export const devRoutes = new Hono<AppEnv>().post('/seed', async (c) => {
  if (!isDevelopment(c.env)) throw notFound('Route');
  return c.json({ seeded: await seedDevData(c), ...SAMPLE });
});
