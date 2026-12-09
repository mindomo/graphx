import { describe, it, expect } from 'vitest';
import { GitScheduler } from '../scheduler';

const flush = () => new Promise(r => setTimeout(r, 0));

describe('GitScheduler', () => {
  it('starts normal requests at once while under the limit, then queues them in order', async () => {
    const s = new GitScheduler(2, 1);
    const a = s.tryAcquire('normal');
    const b = s.tryAcquire('normal');
    expect(a).toBeTypeOf('function');
    expect(b).toBeTypeOf('function');
    expect(s.tryAcquire('normal')).toBeNull();

    const order: string[] = [];
    void s.acquire('normal').then(r => { order.push('c'); r(); });
    void s.acquire('normal').then(() => order.push('d'));
    await flush();
    expect(order).toEqual([]);
    a!();
    await flush();
    expect(order).toEqual(['c', 'd']);
    expect(s.stats.running).toBe(2); // b and d
  });

  it('never queues interactive requests, but counts them as running', () => {
    const s = new GitScheduler(1, 1);
    const a = s.tryAcquire('normal');
    const i1 = s.tryAcquire('interactive');
    const i2 = s.tryAcquire('interactive');
    expect(a && i1 && i2).toBeTruthy();
    expect(s.stats.running).toBe(3);
    a!();
    // Still at/over the limit because of the interactive ones.
    expect(s.tryAcquire('normal')).toBeNull();
  });

  it('runs at most backgroundLimit background requests, and only when no normal one waits', async () => {
    const s = new GitScheduler(3, 1);
    const bg1 = s.tryAcquire('background');
    expect(bg1).toBeTypeOf('function');
    expect(s.tryAcquire('background')).toBeNull(); // background limit

    const n1 = s.tryAcquire('normal')!;
    const n2 = s.tryAcquire('normal')!;
    const order: string[] = [];
    void s.acquire('background').then(() => order.push('bg2'));
    void s.acquire('normal').then(() => order.push('n3'));
    bg1!();
    await flush();
    // The freed slot goes to the waiting normal request, not the background one.
    expect(order).toEqual(['n3']);
    n1();
    await flush();
    expect(order).toEqual(['n3', 'bg2']);
    n2();
  });

  it('drops an aborted waiter from the queue and rejects with the reason', async () => {
    const s = new GitScheduler(1, 1);
    const a = s.tryAcquire('normal')!;
    const ctrl = new AbortController();
    const waiting = s.acquire('normal', ctrl.signal);
    ctrl.abort(new Error('gone'));
    await expect(waiting).rejects.toThrow('gone');
    expect(s.stats.waiting).toBe(0);
    a();
    expect(s.stats.running).toBe(0);
  });

  it('rejects at once when the signal already fired and the request would wait', async () => {
    const s = new GitScheduler(1, 1);
    s.tryAcquire('normal');
    await expect(s.acquire('normal', AbortSignal.abort(new Error('early')))).rejects.toThrow('early');
  });

  it('ignores a second release of the same slot', () => {
    const s = new GitScheduler(2, 1);
    const a = s.tryAcquire('normal')!;
    s.tryAcquire('normal');
    a();
    a();
    expect(s.stats.running).toBe(1);
  });
});
