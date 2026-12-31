// @ts-check
import { fileURLToPath } from 'node:url';
import { satteri } from '@astrojs/markdown-satteri';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { versionedIcon } from '../../scripts/icon-version.ts';
import { BASE, LOCALES, SIDEBAR, TITLE } from './site.config.ts';

const publicDir = (/** @type {string} */ app) => fileURLToPath(new URL(`../${app}/public`, import.meta.url));

const isRootRelative = (/** @type {unknown} */ url) => typeof url === 'string' && /^\/(?!\/)/.test(url);

/** @type {(node: any, ctx: any) => void} */
const prefixUrl = (node, ctx) => {
  if (isRootRelative(node.url)) ctx.setProperty(node, 'url', BASE + node.url);
};

/** @type {(node: any, ctx: any) => void} */
const prefixHref = (node, ctx) => {
  // Components only: a plain `<a href="/editor">` is a link to the app.
  if (!/^[A-Z]/.test(node.name ?? '')) return;
  const attributes = node.attributes.map((/** @type {any} */ attribute) =>
    attribute.name === 'href' && isRootRelative(attribute.value)
      ? { ...attribute, value: BASE + attribute.value }
      : attribute,
  );
  ctx.setProperty(node, 'attributes', attributes);
};

/** Adds `BASE` to links such as `/schema/pool/`, so that pages do not depend on where the site is served. */
const linkBase = {
  name: 'rbd-link-base',
  link: prefixUrl,
  definition: prefixUrl,
  mdxJsxFlowElement: prefixHref,
  mdxJsxTextElement: prefixHref,
};

export default defineConfig({
  base: BASE || '/',
  trailingSlash: 'always',
  // 4321 is the local studio (`rbd serve`).
  server: { port: 4322 },
  markdown: { processor: satteri({ mdastPlugins: [linkBase] }) },
  // Keeps scripts in files: the Content-Security-Policy only allows the inline scripts it has a hash for.
  vite: { build: { assetsInlineLimit: 0 } },
  integrations: [
    starlight({
      title: { en: TITLE, ja: 'Ready by Daylight ドキュメント' },
      locales: LOCALES,
      sidebar: ['index', ...SIDEBAR],
      customCss: ['./src/styles/theme.css'],
      components: {
        Header: './src/components/Header.astro',
        ThemeProvider: './src/components/ThemeProvider.astro',
        SiteTitle: './src/components/SiteTitle.astro',
        SocialIcons: './src/components/SocialIcons.astro',
      },
      favicon: versionedIcon(publicDir('docs'), 'favicon.svg'),
      // Phones may not take an SVG icon. The app's own icon is at the root of the same site.
      head: [
        {
          tag: 'link',
          attrs: { rel: 'apple-touch-icon', href: versionedIcon(publicDir('web'), 'apple-touch-icon.png') },
        },
      ],
      social: [
        { icon: 'discord', label: 'Discord', href: 'https://discord.gg/C6WepHbntZ' },
        { icon: 'github', label: 'GitHub', href: 'https://github.com/shenapse/ready-by-daylight' },
      ],
    }),
  ],
});
