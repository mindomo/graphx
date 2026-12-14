import type { BranchCreator, BranchInfo } from '../types';
import { branchLabel } from '../graph/lane-colors';
import { request } from '../host';

/** A branch's full ref, as the creators are keyed (refs/heads/x, refs/remotes/origin/x). */
export function branchFullRef(b: Pick<BranchInfo, 'name' | 'remote'>): string {
  if (!b.remote) return `refs/heads/${b.name}`;
  // An ambiguous remote branch is listed as `remotes/<remote>/<name>`.
  return b.name.startsWith('remotes/') ? `refs/${b.name}` : `refs/remotes/${branchLabel(b)}`;
}

/**
 * Who each branch is attributed to (BranchCreator), shown as a picture on the
 * branch rows (Branches view, the branch picker). The Branches view gets them
 * pushed (`branchCreators`); a graph webview asks with {@link load} when its
 * picker opens (the extension caches them per set of branch tips).
 */
class BranchCreatorStore {
  creators = $state.raw<Record<string, BranchCreator>>({});
  private asked: unknown = null;

  set(creators: Record<string, BranchCreator>): void {
    this.creators = creators;
  }

  of(b: Pick<BranchInfo, 'name' | 'remote'>): BranchCreator | undefined {
    return this.creators[branchFullRef(b)];
  }

  /** Ask the extension for them, once per `key` (the branch list they are for). */
  load(key: unknown): void {
    if (key === this.asked) return;
    this.asked = key;
    request('branchCreators').then(
      creators => { if (this.asked === key) this.creators = creators; },
      () => { if (this.asked === key) this.asked = null; },
    );
  }
}

export const branchCreatorStore = new BranchCreatorStore();
