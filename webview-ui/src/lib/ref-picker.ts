// The rows of the branch picker (components/sidebar/RefPicker.svelte), shared by
// the sidebar graph's scope picker and Compare Branches' "compare with" picker
// (in the sidebar graph and in the Branches view): groups that fold, then
// Local, each remote's branches and Tags, filtered. Pure, so it is tested directly.
import type { BranchInfo, WorktreeInfo } from './types';
import { branchLabel, TAG_COLOR, WORKTREE_COLOR } from './graph/lane-colors';
import { t } from './i18n/index.svelte';

export type PickerItem =
  /** A group's header: click (or ←/→) folds it; `count` is what it holds. */
  | { kind: 'group'; key: string; label: string; count: number; collapsed: boolean }
  | { kind: 'mode'; value: string | null; label: string; name?: string; sub: string; icon: string }
  | {
    kind: 'ref'; value: string; label: string; icon: string; color: string; sub: string;
    ahead: number; behind: number; isCurrent: boolean; branch?: BranchInfo;
  }
  /** A worktree's folder; `value` is the focus its history is (this window's: This branch). */
  | { kind: 'worktree'; value: string; label: string; icon: string; color: string; sub: string; wt: WorktreeInfo; here: boolean }
  | { kind: 'action'; value: 'addWorktree' | 'pruneWorktrees'; label: string; icon: string };

export type ShowableItem = Extract<PickerItem, { kind: 'mode' | 'ref' | 'worktree' }>;

/** Rows that stand for something to pick (not headers, not actions). */
export const showable = (it: PickerItem | undefined): it is ShowableItem =>
  !!it && (it.kind === 'mode' || it.kind === 'ref' || it.kind === 'worktree');

/** Folded unless the user opened it; remotes and tags start folded (they can be long). */
export const defaultCollapsed = (key: string) => key === 'tags' || key.startsWith('remote:');

export interface PickerBuilder {
  /** The filter, trimmed and lowercased ('' = none). */
  q: string;
  push(item: PickerItem): void;
  /** A group: its header, then its rows unless folded (while filtering every match shows). `count`: what the header says it holds. */
  section(key: string, label: string, rows: PickerItem[], count?: number): void;
}

/** The rows for `filter`; `collapsed(key)`: whether the user folded that group (undefined: its default). */
export function pickerItems(filter: string, collapsed: (key: string) => boolean | undefined, build: (b: PickerBuilder) => void): PickerItem[] {
  const q = filter.trim().toLowerCase();
  const out: PickerItem[] = [];
  build({
    q,
    push: item => { out.push(item); },
    section(key, label, rows, count = rows.length) {
      if (!count) return;
      const isCollapsed = !q && (collapsed(key) ?? defaultCollapsed(key));
      out.push({ kind: 'group', key, label, count, collapsed: isCollapsed });
      if (!isCollapsed) out.push(...rows);
    },
  });
  return out;
}

export interface RefSource {
  branches: readonly BranchInfo[];
  tags: readonly string[];
  /** Lane colour by `branchLabel` (a branch without one has the text colour). */
  colors: Readonly<Record<string, string>>;
  /** The other worktree a local branch is checked out in (its path). */
  worktreeOf(branch: string): string | undefined;
  /** The checked-out branch's upstream, marked "upstream". */
  upstream?: string;
  /** A ref to leave out (by name, as `refName` gives it): what is being compared. */
  exclude?: string;
}

/** Local, then each remote's branches (git's order), then Tags. */
export function refSections(src: RefSource, b: PickerBuilder): void {
  const { q } = b;
  const fg = 'var(--vscode-foreground)';
  const matches = (name: string) => name !== src.exclude && name.toLowerCase().includes(q);
  const locals = src.branches.filter(br => !br.remote && matches(br.name));
  b.section('local', t('sidebar.local'), locals.map((br): PickerItem => {
    const wt = src.worktreeOf(br.name);
    return {
      kind: 'ref', value: `refs/heads/${br.name}`, label: br.name, branch: br, isCurrent: br.current,
      icon: br.current ? 'check' : wt ? 'worktree' : 'git-branch',
      color: wt ? WORKTREE_COLOR : src.colors[br.name] ?? fg,
      sub: br.current ? t('branches.current') : wt ?? '',
      ahead: br.ahead, behind: br.behind,
    };
  }));
  const byRemote = new Map<string, BranchInfo[]>();
  for (const br of src.branches) {
    // `<remote>/HEAD` (listed by git as just `<remote>`) is a pointer, not a branch.
    if (!br.remote || br.name === br.remote || br.name.endsWith('/HEAD')) continue;
    if (!matches(branchLabel(br))) continue;
    const list = byRemote.get(br.remote) ?? [];
    list.push(br);
    byRemote.set(br.remote, list);
  }
  for (const [remote, list] of byRemote) {
    b.section(`remote:${remote}`, remote, list.map((br): PickerItem => {
      const name = branchLabel(br);
      return {
        kind: 'ref', value: `refs/remotes/${name}`, label: name, branch: br, isCurrent: false,
        icon: 'cloud', color: src.colors[name] ?? fg,
        sub: src.upstream === name ? t('scope.upstream') : '',
        ahead: 0, behind: 0,
      };
    }));
  }
  const tags = src.tags.filter(matches);
  b.section('tags', t('sidebar.tags'), tags.map((name): PickerItem => (
    { kind: 'ref', value: `refs/tags/${name}`, label: name, isCurrent: false, icon: 'tag', color: TAG_COLOR, sub: '', ahead: 0, behind: 0 }
  )));
}

/** The name a ref row is compared by (`main`, `origin/main`, `v1.0`), as Compare Branches titles it. */
export function refName(item: PickerItem): string | undefined {
  return item.kind === 'ref' ? item.label : undefined;
}
