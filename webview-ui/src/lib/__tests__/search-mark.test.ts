import { describe, it, expect } from 'vitest';
import { markParts } from '../search-mark';

describe('markParts', () => {
  it('marks every occurrence, case ignored, keeping the text as written', () => {
    expect(markParts('Font list: every map font', 'font')).toEqual([
      { text: 'Font', hit: true },
      { text: ' list: every map ', hit: false },
      { text: 'font', hit: true },
    ]);
  });

  it('gives the text whole when there is nothing to mark', () => {
    expect(markParts('Release 4.2', '')).toEqual([{ text: 'Release 4.2', hit: false }]);
    expect(markParts('Release 4.2', 'sso')).toEqual([{ text: 'Release 4.2', hit: false }]);
    expect(markParts('', 'sso')).toEqual([{ text: '', hit: false }]);
  });

  it('marks the whole text, and occurrences side by side', () => {
    expect(markParts('sso', 'SSO')).toEqual([{ text: 'sso', hit: true }]);
    expect(markParts('aaaa', 'aa')).toEqual([{ text: 'aa', hit: true }, { text: 'aa', hit: true }]);
  });

  it('marks nothing where lowercasing changes the length, rather than the wrong letters', () => {
    expect(markParts('İstanbul fonts', 'font')).toEqual([{ text: 'İstanbul fonts', hit: false }]);
  });
});
