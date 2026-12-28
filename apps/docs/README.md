# @rbd/docs

The reference site for builds, rulesets, publishing and integrations, built with [Astro Starlight](https://starlight.astro.build/) and served at `/docs/` by the same Worker as the app.

```bash
pnpm dev:docs     # http://localhost:4322/docs/
pnpm build:site   # builds the app and this site, and copies this one to apps/web/dist/docs
```

## Writing pages

- Pages are in `src/content/docs/`. Each needs a `title` and a `description`, which also appear in `llms.txt`.
- To add a page, also list it in `SIDEBAR` in `site.config.ts`. The build fails if the two do not match.
- Link to other pages from the root of this site, without `/docs`: `[pool.yaml](/schema/pool/#maps)`. The build adds the base and fails on a link to a missing page. Anchors are not checked.
- Link to the app with HTML: `<a href="/editor">`.

## Generated files

`scripts/generate-llm-assets.ts` runs after `astro build` and writes `llms.txt`, `llms-full.txt`, a Markdown copy of each page (`/docs/schema/pool.md`) and the JSON Schemas (`/docs/schemas/pool.schema.json`, from the Zod schemas in `@rbd/core`).

## Later changes

- **Japanese:** add `ja` to `LOCALES` in `site.config.ts` and put the pages in `src/content/docs/ja/`. Also add it to `DOCS_LOCALES` in `apps/web/src/lib/docs.ts`, so that the app links to it. The LLM files cover the English pages only.
- **Its own domain:** set `BASE` in `site.config.ts` to `''`, and deploy `dist` on its own instead of copying it.
