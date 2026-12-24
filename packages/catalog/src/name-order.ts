import japanese from '../data/readings.ja.json' with { type: 'json' };

/**
 * How names with kanji are read. Without it they would come after all names in kana, ordered by
 * character. A name that is not listed is ordered as it is written.
 */
const READINGS: Record<string, Readonly<Record<string, string>>> = { ja: japanese };

const collators = new Map<string, Intl.Collator>();

function collatorOf(locale: string): Intl.Collator {
  let collator = collators.get(locale);
  if (!collator) {
    try {
      collator = new Intl.Collator(locale, { numeric: true });
    } catch {
      collator = new Intl.Collator('en', { numeric: true });
    }
    collators.set(locale, collator);
  }
  return collator;
}

/** Orders names the way readers of `locale` expect: kana order for Japanese, Pinyin for Simplified Chinese. */
export function compareNames(a: string, b: string, locale: string): number {
  const readings = READINGS[locale.split('-')[0]!];
  const key = (name: string) => (readings && Object.hasOwn(readings, name) ? readings[name]! : name);
  const collator = collatorOf(locale);
  return collator.compare(key(a), key(b)) || collator.compare(a, b);
}
