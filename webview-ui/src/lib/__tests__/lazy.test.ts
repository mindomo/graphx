import { describe, it, expect, vi } from 'vitest';
import { lazy, preloadLazy } from '../lazy';

describe('lazy', () => {
  it('loads once, then returns the value itself (not a promise)', async () => {
    const load = vi.fn(async () => ({ default: 42 }));
    const get = lazy(load);
    const first = get();
    expect(first).toBeInstanceOf(Promise);
    expect(get()).toBe(first); // one load in flight
    expect(await first).toBe(42);
    expect(get()).toBe(42);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('tries again after a failed load', async () => {
    let fail = true;
    const get = lazy(async () => { if (fail) throw new Error('chunk missing'); return { default: 'ok' }; });
    await expect(get()).rejects.toThrow('chunk missing');
    fail = false;
    expect(await get()).toBe('ok');
  });

  it('preloadLazy loads every registered value', async () => {
    const get = lazy(async () => ({ default: 'x' }));
    await preloadLazy().catch(() => {});
    expect(get()).toBe('x');
  });
});
