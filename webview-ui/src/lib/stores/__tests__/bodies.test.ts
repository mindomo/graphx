import { describe, it, expect, beforeEach } from 'vitest';
import { bodyStore, fullMessage } from '../bodies.svelte';
import { answerRpc, failRpc, rpcCalls } from '../../../__tests__/rpc';

const tick = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => {
  bodyStore.clear();
  globalThis.__postedMessages = [];
});

describe('bodyStore', () => {
  it('fetches the bodies asked for in one tick in one call, once', async () => {
    const a = { hash: 'a1' }, b = { hash: 'b2' };
    const first = bodyStore.load([a]);
    const second = bodyStore.load([a, b]);
    await tick();
    expect(rpcCalls('commitBodies').map(c => c.params.hashes)).toEqual([['a1', 'b2']]);
    answerRpc('commitBodies', { a1: 'body a' });
    await Promise.all([first, second]);
    expect(bodyStore.of(a)).toBe('body a');
    // Unknown to git: no body.
    expect(bodyStore.of(b)).toBe('');
    await bodyStore.load([a, b]);
    expect(rpcCalls('commitBodies')).toHaveLength(1);
  });

  it('uses a body the commit came with, without asking', async () => {
    await bodyStore.load([{ hash: 'c3', body: 'own' }]);
    expect(rpcCalls('commitBodies')).toHaveLength(0);
    expect(bodyStore.of({ hash: 'c3', body: 'own' })).toBe('own');
  });

  it('withBodies gives full commits, and fails when the extension cannot answer', async () => {
    const ok = bodyStore.withBodies([{ hash: 'd4', subject: 's' }]);
    await tick();
    answerRpc('commitBodies', { d4: 'more' });
    expect(await ok).toEqual([{ hash: 'd4', subject: 's', body: 'more' }]);

    const bad = bodyStore.withBodies([{ hash: 'e5' }]);
    await tick();
    failRpc('commitBodies', 'git failed');
    await expect(bad).rejects.toThrow('git failed');
    // Not remembered as empty: asked again next time.
    void bodyStore.load([{ hash: 'e5' }]).catch(() => {});
    await tick();
    expect(rpcCalls('commitBodies')).toHaveLength(3);
  });

  it('fullMessage joins subject and body', () => {
    expect(fullMessage('s', 'b')).toBe('s\n\nb');
    expect(fullMessage('s', '')).toBe('s');
    expect(fullMessage('s', undefined)).toBe('s');
  });
});
