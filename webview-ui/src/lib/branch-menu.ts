// A branch's right-click menu, shared by the Branches view and the sidebar
// graph's branch picker: each item posts `runCommand`, and the extension runs
// the `graphx.*` command the native tree item had.
import type { BranchViewCommand } from '@shared/protocol/messages';
import type { MenuItem } from '../components/common/ContextMenu.svelte';
import type { BranchInfo } from './types';
import { t } from './i18n/index.svelte';

export type BranchCommandTarget = { branch?: { name: string; remote?: string }; remote?: { name: string }; worktree?: { path: string; branch: string } };

export const MENU_SEPARATOR: MenuItem = { label: '', action: () => {}, separator: true };

/**
 * "Fast-Forward to <upstream>" for a local branch behind its upstream; the
 * extension moves it wherever it is checked out (nowhere: only the ref; here;
 * another worktree: the merge runs there). Shown disabled when the branch also
 * has commits of its own (diverged: only a merge or rebase brings them together).
 */
function fastForwardItem(b: BranchInfo, action: () => void): MenuItem | null {
  if (b.remote || !b.upstream || b.upstreamGone || b.behind === 0) return null;
  if (b.ahead > 0) return { label: t('branches.fastForwardDiverged', { upstream: b.upstream }), disabled: true, action: () => {} };
  return { label: t('branches.fastForward', { upstream: b.upstream }), action };
}

/**
 * Checkout, merge into the current branch, fast-forward, rename, compare, copy the name and
 * delete: what applies to `b`. `currentBranch` is the checked-out branch's
 * name (null when detached). `compareWith`: Compare with... opens the page's own
 * branch picker (without it, the extension's quick pick).
 */
export function branchMenuItems(
  b: BranchInfo,
  currentBranch: string | null,
  run: (command: BranchViewCommand, target?: BranchCommandTarget) => void,
  copy: (text: string) => void,
  opts: { compareWith?: (b: BranchInfo) => void } = {},
): MenuItem[] {
  const branch = { name: b.name, ...(b.remote ? { remote: b.remote } : {}) };
  const isCurrent = b.current && !b.remote;
  const other = currentBranch && !isCurrent ? currentBranch : null;
  const items: MenuItem[] = [];
  if (!isCurrent) items.push({ label: t('sidebar.checkout'), action: () => run(b.remote ? 'checkoutRemoteBranch' : 'checkoutBranch', { branch }) });
  if (other) items.push({ label: t('graph.mergeInto', { branch: other }), action: () => run('mergeBranch', { branch }) });
  const ff = fastForwardItem(b, () => run('fastForwardBranch', { branch }));
  if (ff) items.push(ff);
  if (!b.remote) items.push({ label: t('graph.rename'), action: () => run('renameBranch', { branch }) });
  const compareWith = opts.compareWith;
  items.push(MENU_SEPARATOR, { label: t('branches.compareWith'), action: compareWith ? () => compareWith(b) : () => run('compareRefs', { branch }) });
  if (other) items.push({ label: t('graph.compareWithCurrent', { branch: other }), action: () => run('compareWithCurrent', { branch }) });
  items.push(MENU_SEPARATOR, { label: t('graph.copyBranchName'), action: () => copy(b.name) });
  if (b.remote) items.push(MENU_SEPARATOR, { label: t('graph.deleteRemoteBranch'), danger: true, action: () => run('deleteRemoteBranch', { branch }) });
  else if (!isCurrent) items.push(MENU_SEPARATOR, { label: t('graph.deleteBranch'), danger: true, action: () => run('deleteBranch', { branch }) });
  return items;
}
