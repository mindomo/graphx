import { describe, it, expect, vi, afterEach } from 'vitest';
import { onAnyMessage, onMessage, request, resetHostForTests, RpcError } from '../host';

function push(data: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data }));
}

function lastPosted<T = Record<string, unknown>>(): T {
  return globalThis.__postedMessages.at(-1)?.data as T;
}

afterEach(() => {
  resetHostForTests();
  vi.useRealTimers();
});

describe('onMessage / onAnyMessage', () => {
  it('delivers only the subscribed type, until unsubscribed', () => {
    const seen: unknown[] = [];
    const off = onMessage('bisectResult', m => seen.push(m.payload.message));
    push({ type: 'bisectResult', payload: { message: 'a' } });
    push({ type: 'notGitRepo' });
    off();
    push({ type: 'bisectResult', payload: { message: 'b' } });
    expect(seen).toEqual(['a']);
  });

  it('runs subscribers in subscription order, typed and untyped alike', () => {
    const order: string[] = [];
    onAnyMessage(() => order.push('any-1'));
    onMessage('notGitRepo', () => order.push('typed'));
    onAnyMessage(() => order.push('any-2'));
    push({ type: 'notGitRepo' });
    expect(order).toEqual(['any-1', 'typed', 'any-2']);
  });

  it('skips a subscriber removed by an earlier one and defers one added mid-dispatch', () => {
    const order: string[] = [];
    let offB = () => {};
    onAnyMessage(() => {
      order.push('a');
      offB();
      onAnyMessage(() => order.push('late'));
    });
    offB = onAnyMessage(() => order.push('b'));
    push({ type: 'notGitRepo' });
    expect(order).toEqual(['a']);
  });

  it('keeps running the other subscribers when one throws', () => {
    const errors: unknown[] = [];
    const reportError = vi.fn((e: unknown) => errors.push(e));
    vi.stubGlobal('reportError', reportError);
    const seen: string[] = [];
    onAnyMessage(() => { throw new Error('boom'); });
    onAnyMessage(() => seen.push('after'));
    push({ type: 'notGitRepo' });
    vi.unstubAllGlobals();
    expect(seen).toEqual(['after']);
    expect((errors[0] as Error).message).toBe('boom');
  });

  it('ignores non-message posts (other window traffic)', () => {
    const fn = vi.fn();
    onAnyMessage(fn);
    push(null);
    push('text');
    push({ noType: true });
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('request', () => {
  it('posts the call and resolves with the matching result only', async () => {
    const p = request('predictConflicts', { ours: 'main', theirs: 'feat' });
    const sent = lastPosted<{ type: string; id: number; method: string; params: unknown }>();
    expect(sent).toMatchObject({ type: 'rpc', method: 'predictConflicts', params: { ours: 'main', theirs: 'feat' } });
    push({ type: 'rpcResult', id: sent.id + 1, ok: true, result: 'other' });
    push({ type: 'rpcResult', id: sent.id, ok: true, result: { hasConflict: true, files: ['a'] } });
    await expect(p).resolves.toEqual({ hasConflict: true, files: ['a'] });
  });

  it('does not hand rpc results to message subscribers', async () => {
    const fn = vi.fn();
    onAnyMessage(fn);
    const p = request('checkDirty');
    push({ type: 'rpcResult', id: lastPosted<{ id: number }>().id, ok: true, result: false });
    await expect(p).resolves.toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it('rejects with an RpcError when the host answers with an error', async () => {
    const p = request('checkDirty');
    push({ type: 'rpcResult', id: lastPosted<{ id: number }>().id, ok: false, error: 'not a git repository' });
    await expect(p).rejects.toBeInstanceOf(RpcError);
    await expect(p).rejects.toThrow('not a git repository');
  });

  it('times out, cancels the request on the host, and ignores a late answer', async () => {
    vi.useFakeTimers();
    const p = request('getGrammar', { languageId: 'lua' }, { timeoutMs: 1000 });
    const { id } = lastPosted<{ id: number }>();
    vi.advanceTimersByTime(1000);
    await expect(p).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(lastPosted()).toEqual({ type: 'rpcCancel', id });
    push({ type: 'rpcResult', id, ok: true, result: null });
  });

  it('cancels on abort, and never sends an already-aborted call', async () => {
    const ac = new AbortController();
    const p = request('checkDirty', undefined, { signal: ac.signal });
    const { id } = lastPosted<{ id: number }>();
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(lastPosted()).toEqual({ type: 'rpcCancel', id });

    const before = globalThis.__postedMessages.length;
    await expect(request('checkDirty', undefined, { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(globalThis.__postedMessages.length).toBe(before);
  });
});
