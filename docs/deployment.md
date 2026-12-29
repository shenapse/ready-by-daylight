# Production deployment

Sync the [game icons](development.md#sync-game-icons-and-catalog-data) before deploying.

## Apply D1 migrations

The deployment scripts do not change the database. Before deploying, list the [migrations](../apps/api/migrations) that production has not applied:

```bash
pnpm --filter @rbd/api exec wrangler d1 migrations list DB --remote
```

If any are listed, read their SQL, then record the current bookmark and apply them:

```bash
pnpm --filter @rbd/api exec wrangler d1 time-travel info DB
pnpm --filter @rbd/api exec wrangler d1 migrations apply DB --remote
```

The database may be unable to serve requests while a migration runs. `wrangler d1 time-travel restore DB --bookmark=<bookmark>` returns it to the recorded state and discards everything written since.

## Deploy

```bash
pnpm run deploy:production
```

This builds the web app and the documentation site (`apps/docs`, copied to `apps/web/dist/docs`), checks that the build includes both and the game icons and that `apps/api/wrangler.jsonc` names a real D1 database, and only then runs `wrangler deploy`. `pnpm --filter @rbd/api run deploy` does the same. Always deploy through one of these scripts. Running `wrangler deploy` directly uploads the existing contents of `apps/web/dist` and bypasses the build and checks.

Set the secrets once with `pnpm --filter @rbd/api exec wrangler secret put <NAME>`. `SESSION_SECRET` must be a random value of at least 32 characters, for example from `openssl rand -base64 48`, and `TURNSTILE_SECRET_KEY` must be a real key. Outside development, the API answers `500 misconfigured` for a short or sample `SESSION_SECRET` and for Cloudflare's test key.

Public reads (`GET /api/public/*`, `GET /api/shared/*`) have no human check or rate limit in the Worker. Protect these paths at the edge with Bot Fight Mode and a WAF rate limiting rule. The Worker marks public reads with `Cache-Control: public`; whether Cloudflare's edge stores them depends on the zone's cache settings. Browsers can cache these responses.

GitHub Actions runs the type check, i18n check, tests, build and a deployment dry run for every pull request and push to `main`. It does not deploy.

Update the terms and privacy policy in `apps/web/src/legal/<document>.<locale>.md` when the data the site stores changes. The contact link is in [site.ts](../apps/web/src/lib/site.ts).
