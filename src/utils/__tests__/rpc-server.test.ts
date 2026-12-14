import { describe, it, expect, vi } from 'vitest';
import { RpcServer, type RpcHandlers } from '../rpc-server';
import type { RpcResponse } from '@shared/protocol/rpc';

function handlers(over: Partial<RpcHandlers> = {}): RpcHandlers {
  return {
    checkDirty: () => true,
    predictConflicts: async () => ({ hasConflict: false, files: [] }),
    predictCherryPickConflicts: async () => ({ hasConflict: false, files: [] }),
    getGrammar: async () => null,
    commitBodies: async () => ({}),
    searchBodies: () => [],
    workingLineStats: async () => ({ staged: {}, unstaged: {} }),
    branchCreators: async () => ({}),
    remoteBranchMergeState: async () => ({ state: 'merged' }),
    ...over,
  };
}

function setup(over: Partial<RpcHandlers> = {}) {
  const sent: RpcResponse[] = [];
  const server = new RpcServer(handlers(over), m => sent.push(m));
  return { server, sent };
}

describe('RpcServer', () => {
  it('answers a request with its handler result, under the request id', async () => {
    const predict = vi.fn(async () => ({ hasConflict: true, files: ['a.ts'] }));
    const { server, sent } = setup({ predictConflicts: predict });
    await server.handle({ type: 'rpc', id: 7, method: 'predictConflicts', params: { ours: 'main', theirs: 'x' } });
    expect(predict).toHaveBeenCalledWith({ ours: 'main', theirs: 'x' }, expect.any(AbortSignal));
    expect(sent).toEqual([{ type: 'rpcResult', id: 7, ok: true, result: { hasConflict: true, files: ['a.ts'] } }]);
  });

  it('answers a thrown error as an error, described by the given function', async () => {
    const sent: RpcResponse[] = [];
    const server = new RpcServer(handlers({ checkDirty: () => { throw new Error('raw'); } }), m => sent.push(m), () => 'nice');
    await server.handle({ type: 'rpc', id: 1, method: 'checkDirty', params: undefined });
    expect(sent).toEqual([{ type: 'rpcResult', id: 1, ok: false, error: 'nice' }]);
  });

  it('rejects unknown methods (including inherited object keys)', async () => {
    const { server, sent } = setup();
    await server.handle({ type: 'rpc', id: 2, method: 'toString' as 'checkDirty', params: undefined });
    expect(sent[0]).toMatchObject({ id: 2, ok: false });
  });

  it('aborts a cancelled request and sends no answer for it', async () => {
    let signal!: AbortSignal;
    let finish!: () => void;
    const { server, sent } = setup({
      getGrammar: (_p, s) => { signal = s; return new Promise(r => { finish = () => r(null); }); },
    });
    const done = server.handle({ type: 'rpc', id: 3, method: 'getGrammar', params: { languageId: 'lua' } });
    await server.handle({ type: 'rpcCancel', id: 3 });
    expect(signal.aborted).toBe(true);
    finish();
    await done;
    expect(sent).toEqual([]);
  });

  it('aborts everything in flight on dispose and ignores later requests', async () => {
    let signal!: AbortSignal;
    const { server, sent } = setup({ checkDirty: (_p, s) => { signal = s; return new Promise(() => {}); } });
    void server.handle({ type: 'rpc', id: 4, method: 'checkDirty', params: undefined });
    server.dispose();
    expect(signal.aborted).toBe(true);
    await server.handle({ type: 'rpc', id: 5, method: 'getGrammar', params: { languageId: 'x' } });
    expect(sent).toEqual([]);
  });

  it('recognises rpc messages', () => {
    expect(RpcServer.isMessage({ type: 'rpc' })).toBe(true);
    expect(RpcServer.isMessage({ type: 'rpcCancel' })).toBe(true);
    expect(RpcServer.isMessage({ type: 'getLog' })).toBe(false);
    expect(RpcServer.isMessage(null)).toBe(false);
  });
});
