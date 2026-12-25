import { getLocaleReadings, type LocaleReadings } from './locales/index.js';

interface NameOrder {
  collator: Intl.Collator;
  /**
   * How names are read, such as Japanese names with kanji. Without it they would come after all
   * names in kana, ordered by character. A name that is not listed is ordered as it is written.
   */
  readings: LocaleReadings;
}

const orders = new Map<string, NameOrder>();

function orderOf(locale: string): NameOrder {
  let order = orders.get(locale);
  if (!order) {
    let collator: Intl.Collator;
    try {
      collator = new Intl.Collator(locale, { numeric: true });
    } catch {
      collator = new Intl.Collator('en', { numeric: true });
    }
    order = { collator, readings: getLocaleReadings(locale) ?? {} };
    orders.set(locale, order);
  }
  return order;
}

/** Orders names the way readers of `locale` expect: kana order for Japanese, Pinyin for Simplified Chinese. */
export function compareNames(a: string, b: string, locale: string): number {
  const { collator, readings } = orderOf(locale);
  const key = (name: string) => (Object.hasOwn(readings, name) ? readings[name]! : name);
  return collator.compare(key(a), key(b)) || collator.compare(a, b);
}
