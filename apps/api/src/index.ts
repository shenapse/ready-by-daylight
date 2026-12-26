import type { ExecutionContext, MessageBatch, ScheduledController } from '@cloudflare/workers-types';
import { createApp, defaultDeps } from './app.js';
import { purgeInactiveProjects } from './projects.js';
import { purgeExpiredEphemeralRulesets } from './ephemeral.js';
import { purgeExpiredOAuthState } from './oauth.js';
import { drainPendingDeletions } from './storage-gc.js';
import { handleSyncBatch, recoverGitHubSync, serviceContext, type SyncQueueMessage } from './github/sync.js';
import type { Env, QueueMessage } from './types.js';
import { handleWatchBatch, isWatchMessage, sweepWatchlists, type WatchQueueMessage } from './watch.js';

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
    // Events that ended by themselves, and Build Watch checks whose message was lost.
    ctx.waitUntil(
      sweepWatchlists(serviceContext(env, defaultDeps())).catch((error: unknown) =>
        console.error('Build Watch sweep failed', error),
      ),
    );
  },
  /** One queue carries both kinds of work, so that Build Watch needs no queue of its own. */
  async queue(batch: MessageBatch<QueueMessage>, env: Env) {
    const watch = batch.messages.filter(({ body }) => isWatchMessage(body)) as WatchQueueMessage[];
    const sync = batch.messages.filter(({ body }) => !isWatchMessage(body)) as SyncQueueMessage[];
    if (watch.length > 0) await handleWatchBatch(serviceContext(env, defaultDeps()), watch);
    if (sync.length > 0) await handleSyncBatch(sync, env, defaultDeps());
  },
};
