import type { ExecutionContext, ScheduledController } from '@cloudflare/workers-types';
import { createApp } from './app.js';
import { purgeExpiredEphemeralRulesets } from './ephemeral.js';
import type { Env } from './types.js';

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(purgeExpiredEphemeralRulesets(env, Date.now()));
  },
};
