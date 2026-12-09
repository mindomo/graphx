import { request } from '../host';

const REQUEST_TIMEOUT_MS = 30_000;

/** Resolves with whether the working tree or index has changes (rejects on error or after 30 s). */
export function requestDirtyState(): Promise<boolean> {
  return request('checkDirty', undefined, { timeoutMs: REQUEST_TIMEOUT_MS });
}
