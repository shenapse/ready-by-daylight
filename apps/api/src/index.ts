import type { ExecutionContext, MessageBatch, ScheduledController } from '@cloudflare/workers-types';
import { createApp, defaultDeps } from './app.js';
import { purgeInactiveProjects } from './projects.js';
import { purgeExpiredEphemeralRulesets } from './ephemeral.js';
import { purgeExpiredOAuthState } from './oauth.js';
import { drainPendingDeletions } from './storage-gc.js';
import { handleSyncBatch, recoverGitHubSync, serviceContext } from './github/sync.js';
import type { Env, GitHubSyncMessage } from './types.js';

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(purgeExpiredEphemeralRulesets(env, Date.now()));
    // R2 objects that D1 let go of: superseded snapshots, and those of deleted projects.
    ctx.waitUntil(
      purgeInactiveProjects(env.DB, Date.now())
        .catch((error: unknown) => console.error('Project cleanup failed', error))
        .then(() => drainPendingDeletions(env, Date.now()))
        .catch((error: unknown) => console.error('R2 cleanup failed', error)),
    );
    ctx.waitUntil(
      purgeExpiredOAuthState(env, Date.now()).catch((error: unknown) => console.error('OAuth cleanup failed', error)),
    );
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
