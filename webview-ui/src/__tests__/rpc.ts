// Test helpers for request() calls (lib/host.ts): find what a component asked
// the extension host and answer it as the host would.
import type { RpcMethod, RpcParams, RpcResult } from '@shared/protocol/rpc';

export interface SentCall<M extends RpcMethod = RpcMethod> { type: 'rpc'; id: number; method: M; params: RpcParams<M> }

/** Every call of `method` posted so far (since the last beforeEach), oldest first. */
export function rpcCalls<M extends RpcMethod>(method: M): SentCall<M>[] {
  return globalThis.__postedMessages
    .map(m => m.data as SentCall)
    .filter((d): d is SentCall<M> => d?.type === 'rpc' && d.method === method);
}

/** The latest call of `method`; fails the test if there is none. */
export function lastRpc<M extends RpcMethod>(method: M): SentCall<M> {
  const call = rpcCalls(method).at(-1);
  if (!call) throw new Error(`no ${method} call was posted`);
  return call;
}

/** Answers a call (the latest of `method` by default) with a result. */
export function answerRpc<M extends RpcMethod>(method: M, result: RpcResult<M>, call: SentCall<M> = lastRpc(method)): void {
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'rpcResult', id: call.id, ok: true, result } }));
}

/** Answers a call (the latest of `method` by default) with an error. */
export function failRpc(method: RpcMethod, error: string, call: SentCall = lastRpc(method)): void {
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'rpcResult', id: call.id, ok: false, error } }));
}
