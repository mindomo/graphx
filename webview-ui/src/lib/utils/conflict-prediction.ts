import type { ConflictPrediction, RpcParams } from '@shared/protocol/rpc';
import { request } from '../host';

/** Shown when the prediction failed or took too long: nothing known, so the user can go ahead. */
export const NO_PREDICTION: ConflictPrediction = { hasConflict: false, files: [] };

/**
 * Asks the extension what a merge/rebase/revert (`predictConflicts`) or a
 * cherry-pick (`predictCherryPickConflicts`) would conflict on and hands the
 * answer to `set`, or {@link NO_PREDICTION} if the call fails or exceeds
 * `timeoutMs`. Returns the cancel, for `onMount` cleanup: a closed modal
 * drops its call and `set` is not called.
 */
export function loadConflictPrediction<M extends 'predictConflicts' | 'predictCherryPickConflicts'>(
  method: M,
  params: RpcParams<M>,
  set: (prediction: ConflictPrediction) => void,
  timeoutMs?: number,
): () => void {
  const ac = new AbortController();
  // The overloads of request() can't be picked for a generic M.
  const call = request as (m: M, p: RpcParams<M>, o: { signal: AbortSignal; timeoutMs?: number }) => Promise<ConflictPrediction>;
  call(method, params, { signal: ac.signal, timeoutMs }).then(
    prediction => set(prediction),
    () => { if (!ac.signal.aborted) set(NO_PREDICTION); },
  );
  return () => ac.abort();
}
