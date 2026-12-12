// A worktree's right-click menu (the sidebar graph's picker, the Branches view): open it, show
// its folder, copy the path, remove it (never the main one, nor this window's),
// prune it when its folder is gone. Pure, so it is tested directly.
import type { MenuItem } from '../components/common/ContextMenu.svelte';
import type { WorktreeInfo } from './types';
import { MENU_SEPARATOR } from './branch-menu';
import { t } from './i18n/index.svelte';

export interface WorktreeActions {
  open: (path: string) => void;
  reveal: (path: string) => void;
  copy: (text: string) => void;
  remove: (path: string, branch: string) => void;
  prune: () => void;
}

/** `here`: the worktree this window shows (nothing to open, nothing to remove). */
export function worktreeMenuItems(wt: WorktreeInfo, here: boolean, act: WorktreeActions): MenuItem[] {
  const missing = wt.prunable;
  const items: MenuItem[] = [
    { label: t('worktree.openInNewWindow'), icon: 'empty-window', disabled: here || missing, action: () => act.open(wt.path) },
    { label: t('worktree.reveal'), disabled: missing, action: () => act.reveal(wt.path) },
    { label: t('worktree.copyPath'), action: () => act.copy(wt.path) },
  ];
  if (missing) items.push(MENU_SEPARATOR, { label: t('worktree.prune'), action: act.prune });
  else if (!wt.isMain && !here) items.push(MENU_SEPARATOR, { label: t('worktree.remove'), danger: true, action: () => act.remove(wt.path, wt.branch) });
  return items;
}

/** The folder's name, for a worktree row (the full path is its tooltip). */
export function worktreeName(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || path;
}
