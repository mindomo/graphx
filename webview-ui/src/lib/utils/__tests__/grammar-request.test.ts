import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { requestGrammar } from '../grammar-request';
import { answerRpc, failRpc, lastRpc } from '../../../__tests__/rpc';

describe('requestGrammar', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves with the registrations the extension answers', async () => {
    const p = requestGrammar('lua');
    expect(lastRpc('getGrammar').params).toEqual({ languageId: 'lua' });
    answerRpc('getGrammar', [{ name: 'lua', scopeName: 'source.lua' }]);
    await expect(p).resolves.toEqual([{ name: 'lua', scopeName: 'source.lua' }]);
  });

  it('resolves null when the extension has no grammar, fails, or never answers', async () => {
    const a = requestGrammar('nope');
    answerRpc('getGrammar', null);
    await expect(a).resolves.toBeNull();

    const empty = requestGrammar('empty');
    answerRpc('getGrammar', []);
    await expect(empty).resolves.toBeNull();

    const failed = requestGrammar('bad');
    failRpc('getGrammar', 'unreadable');
    await expect(failed).resolves.toBeNull();

    const b = requestGrammar('slow');
    vi.advanceTimersByTime(15_000);
    await expect(b).resolves.toBeNull();
  });
});
