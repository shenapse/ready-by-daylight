/**
 * The entry of a per-language record for `locale`: the exact code, else its base language
 * (`ja-JP` -> `ja`), ignoring case. Callers choose their own fallback, normally `?? record.en`.
 */
export function lookupLocale<T>(record: Readonly<Partial<Record<string, T>>>, locale: string): T | undefined {
  const find = (code: string): T | undefined => {
    if (Object.hasOwn(record, code)) return record[code];
    const key = Object.keys(record).find((other) => other.toLowerCase() === code.toLowerCase());
    return key === undefined ? undefined : record[key];
  };
  return find(locale) ?? find(locale.split('-')[0]!);
}
