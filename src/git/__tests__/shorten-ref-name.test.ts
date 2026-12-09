import { describe, it, expect } from 'vitest';
import { shortenRefName } from '../git-parser';

describe('shortenRefName (git %(refname:short), strict)', () => {
  const short = (ref: string, refs: string[]) => shortenRefName(ref, r => r === 'HEAD' || refs.includes(r));

  it('drops the namespace when nothing else answers to the name', () => {
    expect(short('refs/heads/main', ['refs/heads/main'])).toBe('main');
    expect(short('refs/heads/feature/x', [])).toBe('feature/x');
    expect(short('refs/tags/v1.0', [])).toBe('v1.0');
    expect(short('refs/remotes/origin/main', [])).toBe('origin/main');
  });

  it('a remote HEAD is the remote name', () => {
    expect(short('refs/remotes/origin/HEAD', ['refs/remotes/origin/HEAD'])).toBe('origin');
  });

  it('keeps part of the namespace when the short name is ambiguous', () => {
    const refs = ['refs/heads/same', 'refs/tags/same'];
    expect(short('refs/heads/same', refs)).toBe('heads/same');
    expect(short('refs/tags/same', refs)).toBe('tags/same');
    expect(short('refs/heads/stash', ['refs/heads/stash', 'refs/stash'])).toBe('heads/stash');
    expect(short('refs/remotes/origin/f', ['refs/heads/origin/f', 'refs/remotes/origin/f'])).toBe('remotes/origin/f');
  });

  it('a branch named after a remote stays plain unless that remote has a HEAD', () => {
    expect(short('refs/heads/origin', ['refs/heads/origin'])).toBe('origin');
    expect(short('refs/heads/origin', ['refs/heads/origin', 'refs/remotes/origin/HEAD'])).toBe('heads/origin');
  });
});
