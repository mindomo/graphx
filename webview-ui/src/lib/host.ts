import type { BranchesHostMessage, ExtensionMessage } from '@shared/protocol/messages';
import type { RpcMethod, RpcParams, RpcResponse, RpcResult } from '@shared/protocol/rpc';
import { getVsCodeApi } from './vscode-api';

// The webview's one connection to the extension host:
// - `onMessage(type, fn)` / `onAnyMessage(fn)` subscribe to pushed messages
//   through a single window listener (returns the unsubscribe, so it fits
//   `onMount` / `$effect` cleanup);
// - `request(method, params)` calls a method of shared/protocol/rpc.ts and
//   resolves with its result.

/** Everything the extension host may send to a webview of this extension. */
export type IncomingMessage = ExtensionMessage | BranchesHostMessage | RpcResponse;
export type IncomingType = IncomingMessage['type'];
/** A pushed message (not an RPC answer). */
export type HostMessage = Exclude<IncomingMessage, RpcResponse>;
export type MessageOf<T extends IncomingType> = Extract<IncomingMessage, { type: T }>;

interface Subscription {
  type: IncomingType | null;
  fn: (msg: IncomingMessage) => void;
  active: boolean;
}

// One ordered list, so subscribers run in the order they subscribed, whatever
// the type they asked for (as separate window listeners did).
let subscriptions: Subscription[] = [];
let listening = false;

function report(err: unknown): void {
  // Like an exception in an event listener: reported, and the other
  // subscribers still run.
  if (typeof reportError === 'function') reportError(err);
  else setTimeout(() => { throw err; });
}

function dispatch(event: MessageEvent): void {
  const msg = event.data as IncomingMessage | null;
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
  if (msg.type === 'rpcResult') {
    settle(msg);
    return;
  }
  // A subscriber added while dispatching waits for the next message; one
  // removed before its turn is skipped.
  for (const sub of subscriptions) {
    if (!sub.active || (sub.type !== null && sub.type !== msg.type)) continue;
    try {
      sub.fn(msg);
    } catch (err) {
      report(err);
    }
  }
}

function subscribe(type: IncomingType | null, fn: (msg: IncomingMessage) => void): () => void {
  if (!listening) {
    window.addEventListener('message', dispatch);
    listening = true;
  }
  const sub: Subscription = { type, fn, active: true };
  subscriptions = [...subscriptions, sub];
  return () => {
    if (!sub.active) return;
    sub.active = false;
    subscriptions = subscriptions.filter(s => s !== sub);
  };
}

/** Calls `fn` with each message of `type` until the returned function is called. */
export function onMessage<T extends Exclude<IncomingType, 'rpcResult'>>(type: T, fn: (msg: MessageOf<T>) => void): () => void {
  return subscribe(type, fn as (msg: IncomingMessage) => void);
}

/** Calls `fn` with every pushed message (for a component that switches over many types). */
export function onAnyMessage(fn: (msg: HostMessage) => void): () => void {
  return subscribe(null, fn as (msg: IncomingMessage) => void);
}

// --- RPC ---

export interface RequestOptions {
  /** Stop waiting (rejects with an AbortError) and tell the host to drop the request. */
  signal?: AbortSignal;
  /** Give up after this long (rejects with a TimeoutError). */
  timeoutMs?: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
}

let nextId = 0;
const pending = new Map<number, Pending>();

/** The host answered, but with an error. */
export class RpcError extends Error {
  constructor(readonly method: RpcMethod, message: string) {
    super(message);
    this.name = 'RpcError';
  }
}

function settle(msg: RpcResponse): void {
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  p.cleanup();
  if (msg.ok) p.resolve(msg.result);
  else p.reject(msg.error);
}

/** Calls `method` on the extension host. */
export function request<M extends RpcMethod>(
  method: M,
  ...[params, options]: RpcParams<M> extends void ? [params?: undefined, options?: RequestOptions] : [params: RpcParams<M>, options?: RequestOptions]
): Promise<RpcResult<M>> {
  if (!listening) {
    window.addEventListener('message', dispatch);
    listening = true;
  }
  const id = ++nextId;
  const vscode = getVsCodeApi();
  return new Promise<RpcResult<M>>((resolve, reject) => {
    const { signal, timeoutMs } = options ?? {};
    const giveUp = (reason: unknown) => {
      if (!pending.delete(id)) return;
      cleanup();
      vscode.postMessage({ type: 'rpcCancel', id });
      reject(reason);
    };
    const onAbort = () => giveUp(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    const timer = timeoutMs === undefined ? undefined
      : setTimeout(() => giveUp(new DOMException(`${method} timed out`, 'TimeoutError')), timeoutMs);
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    signal?.addEventListener('abort', onAbort);
    pending.set(id, {
      resolve: resolve as (value: unknown) => void,
      reject: (error) => reject(new RpcError(method, String(error))),
      cleanup,
    });
    vscode.postMessage({ type: 'rpc', id, method, params } as Parameters<typeof vscode.postMessage>[0]);
  });
}

/** Test hook: forget every subscription and pending request. */
export function resetHostForTests(): void {
  for (const sub of subscriptions) sub.active = false;
  subscriptions = [];
  for (const p of pending.values()) p.cleanup();
  pending.clear();
  if (listening) window.removeEventListener('message', dispatch);
  listening = false;
}
