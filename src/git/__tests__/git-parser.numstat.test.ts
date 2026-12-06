import { describe, it, expect } from 'vitest';
import { parseNumstatZ } from '../git-parser';

describe('parseNumstatZ', () => {
  it('maps each path to its lines added and removed', () => {
    expect(parseNumstatZ('12\t3\tsrc/a.ts\x000\t7\tb.ts\x00')).toEqual({
      'src/a.ts': { additions: 12, deletions: 3 },
      'b.ts': { additions: 0, deletions: 7 },
    });
  });

  it('keys a rename by its new path', () => {
    expect(parseNumstatZ('4\t1\t\x00old/name.ts\x00new/name.ts\x002\t2\tc.ts\x00')).toEqual({
      'new/name.ts': { additions: 4, deletions: 1 },
      'c.ts': { additions: 2, deletions: 2 },
    });
  });

  it('marks binary files null and keeps tabs or spaces in names', () => {
    expect(parseNumstatZ('-\t-\timg/logo.png\x001\t0\tdocs/a b\tc.md\x00')).toEqual({
      'img/logo.png': null,
      'docs/a b\tc.md': { additions: 1, deletions: 0 },
    });
  });

  it('returns nothing for empty output', () => {
    expect(parseNumstatZ('')).toEqual({});
  });
});
