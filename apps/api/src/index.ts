import type { ExecutionContext, MessageBatch, ScheduledController } from '@cloudflare/workers-types';
import { createApp, defaultDeps } from './app.js';
import { purgeExpiredEphemeralRulesets } from './ephemeral.js';
import { handleSyncBatch, recoverGitHubSync, serviceContext } from './github/sync.js';
import type { Env, GitHubSyncMessage } from './types.js';

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(purgeExpiredEphemeralRulesets(env, Date.now()));
    // Catches up on missed webhooks and restarts stuck GitHub sync runs.
    ctx.waitUntil(
      recoverGitHubSync(serviceContext(env, defaultDeps())).catch((error: unknown) =>
        console.error('GitHub sync recovery failed', error),
      ),
    );
  },
  async queue(batch: MessageBatch<GitHubSyncMessage>, env: Env) {
    await handleSyncBatch(batch.messages, env, defaultDeps());
  },
};
