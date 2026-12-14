import type { RemoteBranchMergeState } from '@shared/model/git';
import { request } from '../host';

/** What the delete dialogs show when the check failed or took too long: nothing known, so deleting needs force. */
export const MERGE_STATE_FAILED: RemoteBranchMergeState = { state: 'unknown' };

/** `<remote>/<name>` can be deleted without losing work. */
export const isSafeToDelete = (s: RemoteBranchMergeState | null | undefined): boolean =>
  s?.state === 'merged' || s?.state === 'equivalent';

/**
 * Asks the extension whether `<remote>/<name>` is merged into its remote's
 * default branch (`remoteBranchMergeState`) and hands the answer to `set`, or
 * {@link MERGE_STATE_FAILED}. Returns the cancel, for `onMount` / `$effect`
 * cleanup: a closed dialog drops its call and `set` is not called.
 */
export function loadRemoteMergeState(remote: string, name: string, set: (state: RemoteBranchMergeState) => void): () => void {
  const ac = new AbortController();
  request('remoteBranchMergeState', { remote, name }, { signal: ac.signal, timeoutMs: 30_000 }).then(
    state => set(state),
    () => { if (!ac.signal.aborted) set(MERGE_STATE_FAILED); },
  );
  return () => ac.abort();
}
