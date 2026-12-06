import { describe, it, expect } from 'vitest';
import { samePath, relativeInside, isInsidePath } from '../path';

describe('samePath', () => {
  it('matches identical paths', () => {
    expect(samePath('/Users/me/proj', '/Users/me/proj')).toBe(true);
  });

  it('matches paths that differ only in separators (git output vs VS Code fsPath)', () => {
    expect(samePath('c:/Users/me/projB', 'c:\\Users\\me\\projB')).toBe(true);
  });

  it('matches paths that differ only in drive-letter case', () => {
    expect(samePath('C:\\Users\\me\\projB', 'c:\\Users\\me\\projB')).toBe(true);
  });

  it('ignores a trailing slash', () => {
    expect(samePath('/Users/me/proj/', '/Users/me/proj')).toBe(true);
  });

  it('does not match different repositories', () => {
    expect(samePath('/Users/me/projA', '/Users/me/projB')).toBe(false);
  });

  it('returns false when either path is empty', () => {
    expect(samePath('', '/Users/me/proj')).toBe(false);
    expect(samePath('/Users/me/proj', '')).toBe(false);
  });
});

describe('relativeInside', () => {
  it('gives the forward-slash path under the parent, tolerant of separators and drive case', () => {
    expect(relativeInside('C:\\Repo','c:/repo/src/A.ts')).toBe('src/a.ts');
    expect(relativeInside('/repo/', '/repo/a.ts')).toBe('a.ts');
  });

  it('is null for the parent itself, siblings sharing a prefix, and outside paths', () => {
    expect(relativeInside('/repo', '/repo')).toBeNull();
    expect(relativeInside('/repo', '/repo2/a.ts')).toBeNull();
    expect(relativeInside('/repo', '/other/a.ts')).toBeNull();
    expect(isInsidePath('/repo', '/repo/a.ts')).toBe(true);
  });
});
