import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { loadPages, resolveLinks } from '../scripts/generate-llm-assets.ts';
import { toJsonSchema, YAML_SCHEMAS } from '../scripts/json-schemas.ts';
import { mapLinks, parsePage } from '../scripts/llm-markdown.ts';

const LEAGUE = fileURLToPath(new URL('../../../examples/sample-league', import.meta.url));
const CORE_TYPES = fileURLToPath(new URL('../../../packages/core/src/types.ts', import.meta.url));
const DOCS_CONTENT = fileURLToPath(new URL('../src/content/docs', import.meta.url));
const DIAGNOSTICS_DOC = fileURLToPath(new URL('../src/content/docs/reference/diagnostics.md', import.meta.url));
const DIAGNOSTICS_DOC_JA = fileURLToPath(new URL('../src/content/docs/ja/reference/diagnostics.md', import.meta.url));

const page = (body: string, mdx = false) =>
  parsePage('schema/pool', `---\ntitle: Pool\ndescription: About the pool.\n---\n\n${body}\n`, mdx);

describe('documentation pages', () => {
  it('have a file, a title and a description for every sidebar entry, and no other files', () => {
    const pages = loadPages();
    expect(pages[0]!.slug).toBe('');
    expect(pages.length).toBeGreaterThan(1);
  });

  it('document every DiagnosticCode from @rbd/core with a deep-linkable heading', () => {
    const typesSource = fs.readFileSync(CORE_TYPES, 'utf8');
    const block = typesSource.match(/export type DiagnosticCode =([\s\S]*?);/)?.[1] ?? '';
    const codes = [...block.matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(20);

    for (const docPath of [DIAGNOSTICS_DOC, DIAGNOSTICS_DOC_JA]) {
      const doc = fs.readFileSync(docPath, 'utf8');
      const missing = codes.filter((code) => !doc.includes(`### \`${code}\``));
      expect(missing, docPath).toEqual([]);
    }
  });

  it('have matching Japanese pages for every English page with valid internal links', () => {
    const enPages = loadPages();
    const jaRoot = path.join(DOCS_CONTENT, 'ja');
    const jaFiles = new Map(
      fs
        .readdirSync(jaRoot, { recursive: true, encoding: 'utf8' })
        .map((file) => file.split(path.sep).join('/'))
        .filter((file) => /\.mdx?$/.test(file))
        .map((file) => [file.replace(/\.mdx?$/, ''), file]),
    );
    const jaSlugs = new Set(enPages.map((p) => (p.slug ? `ja/${p.slug}` : 'ja')));

    for (const enPage of enPages) {
      const id = enPage.slug || 'index';
      const file = jaFiles.get(id);
      expect(file, `missing ja/${id}`).toBeDefined();
      jaFiles.delete(id);
      const source = fs.readFileSync(path.join(jaRoot, file!), 'utf8');
      const parsed = parsePage(enPage.slug ? `ja/${enPage.slug}` : 'ja', source, file!.endsWith('.mdx'));
      resolveLinks(parsed, jaSlugs, () => false);
    }
    expect([...jaFiles.keys()]).toEqual([]);
  });
});

describe('plain Markdown', () => {
  it('removes MDX imports and components but keeps their text and links', () => {
    const { body } = page(
      [
        "import {\n  Card,\n  LinkCard,\n} from '@astrojs/starlight/components';",
        '',
        '<LinkCard\n  title="Killers"\n  description="One killer."\n  href="/schema/killers/"\n/>',
        '<Card title="Tip">',
        'Text with `<Card title="x">`.',
        '</Card>',
        '```mdx',
        "import x from 'y';",
        '<Card title="kept" />',
        '```',
      ].join('\n'),
      true,
    );
    expect(body).toBe(
      [
        '- [Killers](/schema/killers/): One killer.',
        '**Tip**',
        '',
        'Text with `<Card title="x">`.',
        '',
        '```mdx',
        "import x from 'y';",
        '<Card title="kept" />',
        '```',
      ].join('\n'),
    );
  });

  it('leaves angle brackets of .md pages alone and turns asides into text', () => {
    expect(page(':::caution[Careful]\nWrite <Group>.\n:::').body).toBe('**Caution: Careful**\n\nWrite <Group>.');
  });

  it('replaces an image with its alternative text', () => {
    expect(page('Before.\n\n![Two gates.](../../assets/gates.svg)\n\n`![kept](x.svg)`').body).toBe(
      'Before.\n\nTwo gates.\n\n`![kept](x.svg)`',
    );
  });

  it('maps links outside code only', () => {
    const source = '[`a`](/a/) `[b](/b/)`\n\n```md\n[c](/c/)\n```\n\n[d]: /d/';
    expect(mapLinks(source, (href) => `X${href}`)).toBe(
      '[`a`](X/a/) `[b](/b/)`\n\n```md\n[c](/c/)\n```\n\n[d]: X/d/',
    );
  });

  it('points links at the Markdown copies and rejects broken ones', () => {
    const slugs = new Set(['', 'schema/pool', 'schema/killers']);
    const resolve = (body: string) => resolveLinks(page(body), slugs, (file) => file === 'llms.txt').body;
    expect(resolve('[a](/schema/killers/#maps) [b](../killers/) [c](/) [d](/llms.txt) [e](#x) [f](https://x.test/)')).toBe(
      '[a](/docs/schema/killers.md#maps) [b](/docs/schema/killers.md) [c](/docs/index.md) [d](/docs/llms.txt) [e](#x) [f](https://x.test/)',
    );
    expect(() => resolve('[a](/schema/nope/)')).toThrow('schema/pool: broken link /schema/nope/');
  });
});

describe('JSON Schemas', () => {
  // `strict` also rejects unknown keywords. Compiling validates each schema against its meta-schema.
  const ajv = new Ajv({ strict: true, allowUnionTypes: true });
  const validators = new Map(YAML_SCHEMAS.map((entry) => [entry.name, ajv.compile(toJsonSchema(entry))]));
  const accepts = (name: string, data: unknown): boolean => validators.get(name)!(data);

  it('accept every file of the sample league', () => {
    const files = fs
      .readdirSync(LEAGUE, { recursive: true, encoding: 'utf8' })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => file.endsWith('.yaml'));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const name =
        file === 'groups/assignment.yaml'
          ? 'group-assignment'
          : file.startsWith('groups/')
            ? 'group'
            : file.startsWith('killers/')
              ? 'killer'
              : file.replace('.yaml', '');
      const validate = validators.get(name)!;
      validate(parse(fs.readFileSync(path.join(LEAGUE, file), 'utf8')));
      expect(validate.errors, file).toBeNull();
    }
  });

  it('check localized text, dates, colors and unknown keys', () => {
    const manifest = { schema_version: 3, slug: 'a', catalog_version: '1' };
    expect(accepts('manifest', { ...manifest, name: { en: 'A', 'pt-BR': 'B' } })).toBe(true);
    expect(accepts('manifest', { ...manifest, name: 'x'.repeat(101) })).toBe(false);
    for (const name of [{}, { 'not a locale': 'A' }, { en: 1 }, ['A'], 1]) {
      expect(accepts('manifest', { ...manifest, name }), JSON.stringify(name)).toBe(false);
    }
    expect(accepts('pool', { until_date: '2026-01-01' })).toBe(true);
    expect(accepts('pool', { until_date: 'January' })).toBe(false);
    expect(accepts('group-assignment', { groups: [{ slug: 'a', color: '#EF4444' }] })).toBe(true);
    expect(accepts('group-assignment', { groups: [{ slug: 'a', color: 'red' }] })).toBe(false);
    expect(accepts('general', { killer: { power_addons: {} } })).toBe(false);
  });
});
