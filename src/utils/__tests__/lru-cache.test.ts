import { describe, it, expect } from 'vitest';
import { LruCache } from '../lru-cache';

describe('LruCache', () => {
  it('evicts the least recently used entry past capacity', () => {
    const c = new LruCache<string, number>(2);
    c.set('a', 1);
    c.set('b', 2);
    c.get('a'); // a is now newest
    c.set('c', 3);
    expect(c.has('a')).toBe(true);
    expect(c.has('b')).toBe(false);
    expect(c.has('c')).toBe(true);
    expect(c.size).toBe(2);
  });

  it('refreshes recency when an existing key is set again', () => {
    const c = new LruCache<string, number>(2);
    c.set('a', 1);
    c.set('b', 2);
    c.set('a', 10);
    c.set('c', 3);
    expect(c.get('a')).toBe(10);
    expect(c.has('b')).toBe(false);
  });

  it('stores falsy values and distinguishes them from misses', () => {
    const c = new LruCache<string, number | null>(2);
    c.set('z', null);
    expect(c.has('z')).toBe(true);
    expect(c.get('z')).toBeNull();
    expect(c.get('missing')).toBeUndefined();
  });

  it('clear empties the cache', () => {
    const c = new LruCache<string, number>(2);
    c.set('a', 1);
    c.clear();
    expect(c.size).toBe(0);
  });
});
