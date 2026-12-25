import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LOCALE_ALIASES,
  LOCALE_DICTIONARIES,
  LOCALE_READINGS,
  validateCatalogLocales,
} from '../packages/catalog/src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCALES_DIR = path.resolve(__dirname, '../apps/web/src/i18n/locales');

const CATALOG_DATA_DIR = path.resolve(__dirname, '../packages/catalog/data');

/** The files per language, which only take effect once packages/catalog/src/locales/index.ts lists them. */
const CATALOG_REGISTRIES: Record<string, object> = {
  locales: LOCALE_DICTIONARIES,
  aliases: LOCALE_ALIASES,
  readings: LOCALE_READINGS,
};

function extractPlaceholders(template: string): string[] {
  const matches = [...template.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!);
  return [...new Set(matches)].sort();
}

async function main(): Promise<void> {
  const files = (await fs.readdir(LOCALES_DIR)).filter((f) => f.endsWith('.json')).sort();
  if (!files.includes('en.json')) {
    throw new Error('Missing baseline apps/web/src/i18n/locales/en.json');
  }

  const baseContent = JSON.parse(
    await fs.readFile(path.join(LOCALES_DIR, 'en.json'), 'utf8'),
  ) as Record<string, string>;
  const baseKeys = Object.keys(baseContent).sort();
  const errors: string[] = [];

  for (const file of files) {
    const data = JSON.parse(
      await fs.readFile(path.join(LOCALES_DIR, file), 'utf8'),
    ) as Record<string, unknown>;
    const keys = Object.keys(data).sort();

    for (const key of baseKeys) {
      if (!(key in data)) {
        errors.push(`[${file}] Missing translation key: "${key}"`);
        continue;
      }
      const val = data[key];
      if (typeof val !== 'string' || val.trim().length === 0) {
        errors.push(`[${file}] Empty or non-string value for key: "${key}"`);
        continue;
      }
      const expectedPlaceholders = extractPlaceholders(baseContent[key]!);
      const actualPlaceholders = extractPlaceholders(val);
      if (expectedPlaceholders.join(',') !== actualPlaceholders.join(',')) {
        errors.push(
          `[${file}] Placeholder mismatch on "${key}": expected {${expectedPlaceholders.join(', ')}} but got {${actualPlaceholders.join(', ')}}`,
        );
      }
    }

    for (const key of keys) {
      if (!(key in baseContent)) {
        errors.push(`[${file}] Unknown extra key not in en.json: "${key}"`);
      }
    }
  }

  const catalogResult = validateCatalogLocales();
  if (!catalogResult.valid) {
    for (const err of catalogResult.errors) {
      errors.push(`[catalog] ${err}`);
    }
  }

  for (const [dir, registry] of Object.entries(CATALOG_REGISTRIES)) {
    for (const file of await fs.readdir(path.join(CATALOG_DATA_DIR, dir))) {
      if (!Object.hasOwn(registry, path.basename(file, '.json'))) {
        errors.push(`[catalog] data/${dir}/${file} is not registered in src/locales/index.ts`);
      }
    }
  }

  if (errors.length > 0) {
    console.error('i18n validation failed:');
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  console.log(
    `✓ i18n check passed: ${files.length} UI locales (${files.join(', ')}, ${baseKeys.length} keys each) + ${Object.keys(catalogResult.locales).length} DbD game catalog locales, ${Object.keys(LOCALE_ALIASES).length} alias files and ${Object.keys(LOCALE_READINGS).length} reading files valid.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
