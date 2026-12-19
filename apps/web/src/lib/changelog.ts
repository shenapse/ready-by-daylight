import type { LocalizedText } from '@rbd/catalog';
import type { ChangelogEntry } from '@rbd/core';

export type ChangelogView = Omit<ChangelogEntry, 'body'> & { body: LocalizedText };

const NATIVE_LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español',
  'pt-BR': 'Português (Brasil)',
  ru: 'Русский',
  pl: 'Polski',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  it: 'Italiano',
  tr: 'Türkçe',
  th: 'ไทย',
};

export function nativeLanguageName(locale: string): string {
  const known = NATIVE_LANGUAGE_NAMES[locale];
  if (known) return known;
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}

/** Languages that actually have text, in authored order. Plain strings have no language. */
export function textLanguages(text: LocalizedText | null | undefined): string[] {
  if (!text || typeof text === 'string') return [];
  return Object.keys(text).filter((locale) => text[locale]?.trim());
}

/**
 * Picks the best language for a reader: each preference in order (exact match, then the same base
 * language), then English, then whatever comes first.
 */
export function chooseLanguage(
  available: readonly string[],
  preferences: readonly string[],
): string | undefined {
  const base = (locale: string) => locale.toLowerCase().split('-')[0]!;
  for (const wanted of [...preferences, 'en']) {
    const match =
      available.find((locale) => locale.toLowerCase() === wanted.toLowerCase()) ??
      available.find((locale) => locale.toLowerCase() === base(wanted)) ??
      available.find((locale) => base(locale) === base(wanted));
    if (match) return match;
  }
  return available[0];
}

function hasText(text: LocalizedText | null | undefined): text is LocalizedText {
  return typeof text === 'string' ? text.trim() !== '' : textLanguages(text).length > 0;
}

/**
 * Combines the bundle's changelog entries with the notes published for `versionTag`. Published
 * notes win over the body of the entry for the same version, which keeps its title and date.
 */
export function mergeChangelog(
  entries: readonly ChangelogView[],
  versionTag?: string,
  changelogMd?: LocalizedText | null,
): ChangelogView[] {
  if (!versionTag || !hasText(changelogMd)) return [...entries];
  if (!entries.some((entry) => entry.version === versionTag)) {
    return [{ version: versionTag, body: changelogMd, file: '' }, ...entries];
  }
  return entries.map((entry) =>
    entry.version === versionTag ? { ...entry, body: changelogMd } : entry,
  );
}

/** Publish payload for per-language drafts: only non-blank languages, or nothing at all. */
export function buildChangelogPayload(
  drafts: Readonly<Record<string, string>>,
): Record<string, string> | undefined {
  const filled = Object.entries(drafts)
    .filter(([, text]) => text.trim())
    // Keep the first line's indentation, which is meaningful in Markdown.
    .map(([locale, text]) => [locale, text.replace(/^\s*\n/, '').trimEnd()] as const);
  return filled.length > 0 ? Object.fromEntries(filled) : undefined;
}
