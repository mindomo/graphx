import { describe, it, expect } from 'vitest';
import {
  formatLocaleDate,
  formatLongDate,
  formatPatternDate,
  formatRelativeDate,
  formatShortAge,
  resolveLocale,
  dateWidthSamples,
} from '../date-format';

// Local-time date so token output doesn't depend on the runner's time zone.
const DATE = new Date(2026, 9, 31, 19, 2, 5); // Sat Oct 31 2026 19:02:05
const ISO = DATE.toISOString();

describe('resolveLocale', () => {
  it('returns undefined for empty input', () => {
    expect(resolveLocale(undefined)).toBeUndefined();
    expect(resolveLocale('  ')).toBeUndefined();
  });

  it('keeps a valid tag (trimmed)', () => {
    expect(resolveLocale(' en-CA ')).toBe('en-CA');
  });

  it('drops an invalid tag', () => {
    expect(resolveLocale('not a locale!!')).toBeUndefined();
  });
});

describe('formatLocaleDate / formatLongDate', () => {
  it('follows the given locale', () => {
    expect(formatLocaleDate(ISO, 'en-CA')).toContain('2026-10-31');
    expect(formatLocaleDate(ISO, 'en-US')).toContain('10/31/26');
  });

  it('long form spells the month and includes seconds', () => {
    const s = formatLongDate(ISO, 'en-US');
    expect(s).toContain('October 31, 2026');
    expect(s).toContain('7:02:05');
  });

  it('returns the input for invalid or empty dates', () => {
    expect(formatLocaleDate('nope')).toBe('nope');
    expect(formatLongDate('')).toBe('');
  });
});

describe('formatRelativeDate', () => {
  const now = DATE.getTime();
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it.each([
    [10_000, '10 seconds ago'],
    [5 * MIN, '5 minutes ago'],
    [3 * HOUR, '3 hours ago'],
    [DAY, 'yesterday'],
    [3 * DAY, '3 days ago'],
    [14 * DAY, '2 weeks ago'],
    [100 * DAY, '3 months ago'],
    [800 * DAY, '2 years ago'],
  ])('%i ms ago -> %s', (ms, expected) => {
    expect(formatRelativeDate(ago(ms), 'en', now)).toBe(expected);
  });

  it('narrow style is compact', () => {
    expect(formatRelativeDate(ago(5 * MIN), 'en', now, 'narrow')).toBe('5m ago');
  });

  it('localizes', () => {
    expect(formatRelativeDate(ago(5 * MIN), 'ko', now)).toBe('5분 전');
  });

  it('returns the input for invalid dates', () => {
    expect(formatRelativeDate('bad', 'en', now)).toBe('bad');
  });
});

describe('formatPatternDate', () => {
  it('formats numeric tokens', () => {
    expect(formatPatternDate(ISO, 'YYYY-MM-DD HH:mm:ss')).toBe('2026-10-31 19:02:05');
    expect(formatPatternDate(ISO, 'YY/M/D H:m:s')).toBe('26/10/31 19:2:5');
    expect(formatPatternDate(ISO, 'hh:mm h')).toBe('07:02 7');
  });

  it('uses locale names and day period', () => {
    expect(formatPatternDate(ISO, 'dddd, MMMM D', 'en-US')).toBe('Saturday, October 31');
    expect(formatPatternDate(ISO, 'ddd MMM', 'en-US')).toBe('Sat Oct');
    expect(formatPatternDate(ISO, 'h:mm A', 'en-US')).toBe('7:02 PM');
    expect(formatPatternDate(ISO, 'h:mm a', 'en-US')).toBe('7:02 pm');
  });

  it('keeps bracketed text literal', () => {
    expect(formatPatternDate(ISO, 'YYYY [at] HH:mm [MM]')).toBe('2026 at 19:02 MM');
  });

  it('formats the UTC offset', () => {
    expect(formatPatternDate(ISO, 'Z')).toMatch(/^[+-]\d{2}:\d{2}$/);
    expect(formatPatternDate(ISO, 'ZZ')).toMatch(/^[+-]\d{4}$/);
  });

  it('returns the input for invalid dates', () => {
    expect(formatPatternDate('bad', 'YYYY')).toBe('bad');
  });
});

describe('dateWidthSamples', () => {
  it('relative samples are relative phrases', () => {
    const samples = dateWidthSamples('relative', 'default', '', 'en');
    expect(samples).toContain('59 minutes ago');
    expect(samples).toContain('yesterday');
  });

  it('absolute samples follow the locale or the custom pattern', () => {
    expect(dateWidthSamples('absolute', 'default', '', 'en-CA')[0]).toContain('2026-09-30');
    expect(dateWidthSamples('absolute', 'custom', 'MMMM', 'en-US')).toContain('September');
  });

  it('relative samples are narrower than full dates', () => {
    const longest = (xs: string[]) => Math.max(...xs.map(x => x.length));
    expect(longest(dateWidthSamples('relative', 'default', '', 'en')))
      .toBeLessThan(longest(dateWidthSamples('absolute', 'custom', 'dddd, MMMM D, YYYY h:mm A', 'en')));
  });
});

describe('formatShortAge', () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

  it('steps from minutes to years with compact units', () => {
    expect(formatShortAge(ago(20_000), now)).toBe('now');
    expect(formatShortAge(ago(5 * MIN), now)).toBe('5m');
    expect(formatShortAge(ago(HOUR), now)).toBe('1h');
    expect(formatShortAge(ago(23 * HOUR), now)).toBe('23h');
    expect(formatShortAge(ago(2 * DAY), now)).toBe('2d');
    expect(formatShortAge(ago(3 * DAY), now)).toBe('3d');
    expect(formatShortAge(ago(21 * DAY), now)).toBe('3w');
    expect(formatShortAge(ago(70 * DAY), now)).toBe('2mo');
    expect(formatShortAge(ago(400 * DAY), now)).toBe('1y');
    expect(formatShortAge(ago(3 * 366 * DAY), now)).toBe('3y');
  });

  it('reads future dates as now and bad input as empty', () => {
    expect(formatShortAge(new Date(now + HOUR).toISOString(), now)).toBe('now');
    expect(formatShortAge('not a date', now)).toBe('');
  });
});

describe('cached formatters', () => {
  it('give exactly what toLocaleString / a fresh RelativeTimeFormat give, across locales and calls', () => {
    const dates = ['2026-09-30T22:58:58+02:00', '2024-02-29T00:00:01Z', '1999-12-31T23:59:59-08:00'];
    for (const locale of [undefined, 'en-US', 'de-DE', 'ja-JP', 'en-CA']) {
      for (const iso of dates) {
        const d = new Date(iso);
        for (let i = 0; i < 2; i++) {
          expect(formatLocaleDate(iso, locale)).toBe(d.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }));
          expect(formatLongDate(iso, locale)).toBe(d.toLocaleString(locale, { dateStyle: 'long', timeStyle: 'long' }));
          expect(formatPatternDate(iso, 'dddd MMMM A', locale)).toBe(
            `${d.toLocaleString(locale, { weekday: 'long' })} ${d.toLocaleString(locale, { month: 'long' })} ${
              (new Intl.DateTimeFormat(locale, { hour: 'numeric', hour12: true }).formatToParts(d).find(p => p.type === 'dayPeriod')?.value ?? (d.getHours() < 12 ? 'AM' : 'PM')).toUpperCase()}`,
          );
        }
      }
    }
  });
});
