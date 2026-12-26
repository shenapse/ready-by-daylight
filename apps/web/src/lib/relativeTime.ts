const UNITS = [
  ['year', 365 * 86_400],
  ['month', 30 * 86_400],
  ['week', 7 * 86_400],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
] as const satisfies ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]>;

/** A server clock this far ahead is taken for the present. */
const CLOCK_SKEW_SECONDS = 5 * 60;

/** Such as "2 hours ago", "yesterday" or "in 3 days". Less than a minute away is "now". */
export function relativeTime(timestamp: number, locale: string, now = Date.now()): string {
  const difference = (timestamp - now) / 1000;
  const seconds = difference > 0 && difference <= CLOCK_SKEW_SECONDS ? 0 : difference;
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const [unit, size] of UNITS) {
    // Rounded down, so that nothing is said to be older than it is.
    const value = Math.trunc(seconds / size);
    if (value !== 0) return format.format(value, unit);
  }
  return format.format(0, 'second');
}
