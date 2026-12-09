import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { requestDirtyState } from '../dirty-check';
import { answerRpc, failRpc, rpcCalls } from '../../../__tests__/rpc';

describe('requestDirtyState', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves with the answer to its checkDirty call', async () => {
    const promise = requestDirtyState();
    answerRpc('checkDirty', true);
    await expect(promise).resolves.toBe(true);
  });

  it('rejects when the extension answers with an error', async () => {
    const promise = requestDirtyState();
    failRpc('checkDirty', 'not a git repository');
    await expect(promise).rejects.toThrow('not a git repository');
  });

  it('rejects after 30 s without an answer', async () => {
    const promise = requestDirtyState();
    const assertion = expect(promise).rejects.toThrow(/timed out/);
    vi.advanceTimersByTime(30_000);
    await assertion;
  });

  it('keeps concurrent calls apart', async () => {
    const first = requestDirtyState();
    const second = requestDirtyState();
    const [a, b] = rpcCalls('checkDirty');
    expect(a.id).not.toBe(b.id);
    answerRpc('checkDirty', true, b);
    answerRpc('checkDirty', false, a);
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(true);
  });
});
