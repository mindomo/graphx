import type { RpcCancel, RpcMethod, RpcParams, RpcRequest, RpcResponse, RpcResult } from '@shared/protocol/rpc';

/** One handler per method; `signal` aborts when the webview cancels or the host goes away. */
export type RpcHandlers = {
  [M in RpcMethod]: (params: RpcParams<M>, signal: AbortSignal) => Promise<RpcResult<M>> | RpcResult<M>;
};

/**
 * The extension side of shared/protocol/rpc.ts: runs a request's handler and
 * posts its result or error back under the request's id. A cancelled request
 * (or every request, on dispose) gets its signal aborted and no answer: the
 * webview has stopped waiting.
 */
export class RpcServer {
  private readonly inflight = new Map<number, AbortController>();
  private disposed = false;

  constructor(
    private readonly handlers: RpcHandlers,
    private readonly send: (msg: RpcResponse) => void,
    private readonly describeError: (err: unknown) => string = err => (err instanceof Error ? err.message : String(err)),
  ) {}

  static isMessage(msg: unknown): msg is RpcRequest | RpcCancel {
    const type = (msg as { type?: unknown } | null)?.type;
    return type === 'rpc' || type === 'rpcCancel';
  }

  async handle(msg: RpcRequest | RpcCancel): Promise<void> {
    if (msg.type === 'rpcCancel') {
      this.inflight.get(msg.id)?.abort();
      this.inflight.delete(msg.id);
      return;
    }
    if (this.disposed) return;
    const { id, method } = msg;
    const handler = Object.hasOwn(this.handlers, method) ? this.handlers[method] as (p: unknown, s: AbortSignal) => unknown : undefined;
    if (!handler) {
      this.send({ type: 'rpcResult', id, ok: false, error: `Unknown method: ${String(method)}` });
      return;
    }
    const controller = new AbortController();
    this.inflight.set(id, controller);
    let response: RpcResponse;
    try {
      response = { type: 'rpcResult', id, ok: true, result: await handler(msg.params, controller.signal) };
    } catch (err) {
      response = { type: 'rpcResult', id, ok: false, error: this.describeError(err) };
    }
    if (controller.signal.aborted) return;
    this.inflight.delete(id);
    this.send(response);
  }

  dispose(): void {
    this.disposed = true;
    for (const c of this.inflight.values()) c.abort();
    this.inflight.clear();
  }
}
