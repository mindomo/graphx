import type { BranchesViewMessage, WebviewMessage } from '@shared/protocol/messages';
import type { RpcCancel, RpcRequest } from '@shared/protocol/rpc';

/** Everything a webview of this extension may post to the extension host. */
export type OutgoingMessage = WebviewMessage | BranchesViewMessage | RpcRequest | RpcCancel;

interface VsCodeApi {
  postMessage(message: OutgoingMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

let api: VsCodeApi | undefined;

export function getVsCodeApi(): VsCodeApi {
  if (!api) {
    api = acquireVsCodeApi();
  }
  return api;
}
