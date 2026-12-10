// A branch's right-click menu, shared by the Branches view and the sidebar
// graph's branch picker: each item posts `runCommand`, and the extension runs
// the `gitGraphPlus.*` command the native tree item had.
import type { BranchViewCommand } from '@shared/protocol/messages';
import type { MenuItem } from '../components/common/ContextMenu.svelte';
import type { BranchInfo } from './types';
import { t } from './i18n/index.svelte';

export type BranchCommandTarget = { branch?: { name: string; remote?: string }; remote?: { name: string } };

export const MENU_SEPARATOR: MenuItem = { label: '', action: () => {}, separator: true };

/**
 * Checkout, merge into the current branch, rename, compare, copy the name and
 * delete: what applies to `b`. `currentBranch` is the checked-out branch's
 * name (null when detached).
 */
export function branchMenuItems(
  b: BranchInfo,
  currentBranch: string | null,
  run: (command: BranchViewCommand, target?: BranchCommandTarget) => void,
  copy: (text: string) => void,
): MenuItem[] {
  const branch = { name: b.name, ...(b.remote ? { remote: b.remote } : {}) };
  const isCurrent = b.current && !b.remote;
  const other = currentBranch && !isCurrent ? currentBranch : null;
  const items: MenuItem[] = [];
  if (!isCurrent) items.push({ label: t('sidebar.checkout'), action: () => run(b.remote ? 'checkoutRemoteBranch' : 'checkoutBranch', { branch }) });
  if (other) items.push({ label: t('graph.mergeInto', { branch: other }), action: () => run('mergeBranch', { branch }) });
  if (!b.remote) items.push({ label: t('graph.rename'), action: () => run('renameBranch', { branch }) });
  items.push(MENU_SEPARATOR, { label: t('branches.compareWith'), action: () => run('compareRefs', { branch }) });
  if (other) items.push({ label: t('graph.compareWithCurrent', { branch: other }), action: () => run('compareWithCurrent', { branch }) });
  items.push(MENU_SEPARATOR, { label: t('graph.copyBranchName'), action: () => copy(b.name) });
  if (b.remote) items.push(MENU_SEPARATOR, { label: t('graph.deleteRemoteBranch'), danger: true, action: () => run('deleteRemoteBranch', { branch }) });
  else if (!isCurrent) items.push(MENU_SEPARATOR, { label: t('graph.deleteBranch'), danger: true, action: () => run('deleteBranch', { branch }) });
  return items;
}
