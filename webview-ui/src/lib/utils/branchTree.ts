import { compareNames } from './fileTree';

// The Branches view's tree: a Local group with the local branches, then one
// group per remote (sorted by name) with its branches. Slashed names nest in
// folders. Built once per branch list; opening a group or folder only
// re-flattens it.

export interface BranchEntry {
  name: string;
  hash: string;
  current: boolean;
  /** The remote's name for a remote branch (whose `name` includes it, e.g. `origin/main`). */
  remote?: string;
  upstream?: string;
  upstreamGone?: boolean;
  ahead: number;
  behind: number;
}

export interface RemoteEntry {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export type BranchNode =
  | { kind: 'group'; id: string; label: string; remote?: RemoteEntry; children: BranchNode[] }
  | { kind: 'folder'; id: string; label: string; children: BranchNode[] }
  | { kind: 'branch'; id: string; label: string; branch: BranchEntry };

export interface BranchRow {
  node: BranchNode;
  depth: number;
  /** Row index of the containing group/folder. */
  parent?: number;
}

const PRIMARY_BRANCHES = ['main', 'master', 'develop', 'dev', 'trunk'];

function compareBranchNames(a: string, b: string): number {
  const pa = PRIMARY_BRANCHES.includes(a.toLowerCase()) ? 0 : 1;
  const pb = PRIMARY_BRANCHES.includes(b.toLowerCase()) ? 0 : 1;
  return pa - pb || compareNames(a.toLowerCase(), b.toLowerCase());
}

/** A remote branch's name without its `<remote>/` prefix. */
export function remoteShortName(branch: BranchEntry): string {
  return branch.remote && branch.name.startsWith(`${branch.remote}/`) ? branch.name.slice(branch.remote.length + 1) : branch.name;
}

/** Branches first (`main`/`master`/... first, then by name), then folders by name. */
function buildLevel(entries: Array<{ branch: BranchEntry; parts: string[] }>, idPrefix: string, pathPrefix: string): BranchNode[] {
  const leaves: BranchNode[] = [];
  const folders = new Map<string, Array<{ branch: BranchEntry; parts: string[] }>>();
  for (const e of entries) {
    if (e.parts.length === 1) {
      leaves.push({ kind: 'branch', id: `${idPrefix}/b:${e.branch.name}`, label: e.parts[0], branch: e.branch });
    } else {
      const list = folders.get(e.parts[0]) ?? [];
      list.push({ branch: e.branch, parts: e.parts.slice(1) });
      folders.set(e.parts[0], list);
    }
  }
  leaves.sort((a, b) => compareBranchNames(a.label, b.label));
  const folderNodes: BranchNode[] = [...folders.entries()]
    .sort((a, b) => compareNames(a[0].toLowerCase(), b[0].toLowerCase()))
    .map(([name, list]) => {
      const path = pathPrefix ? `${pathPrefix}/${name}` : name;
      return { kind: 'folder', id: `${idPrefix}/f:${path}`, label: name, children: buildLevel(list, idPrefix, path) };
    });
  return [...leaves, ...folderNodes];
}

/** Local, then each remote (the configured ones, plus any only seen in refs) by name. */
export function buildBranchGroups(branches: readonly BranchEntry[], remotes: readonly RemoteEntry[], localLabel: string): BranchNode[] {
  const local = branches.filter(b => !b.remote);
  const groups: BranchNode[] = [{
    kind: 'group',
    id: 'local',
    label: localLabel,
    children: buildLevel(local.map(b => ({ branch: b, parts: b.name.split('/') })), 'local', ''),
  }];

  const remoteInfo = new Map(remotes.map(r => [r.name, r] as const));
  for (const b of branches) {
    if (b.remote && !remoteInfo.has(b.remote)) remoteInfo.set(b.remote, { name: b.remote, fetchUrl: '', pushUrl: '' });
  }
  for (const remote of [...remoteInfo.values()].sort((a, b) => compareNames(a.name.toLowerCase(), b.name.toLowerCase()))) {
    // `<remote>/HEAD` is listed by git as just `<remote>`: a pointer, not a branch.
    const own = branches.filter(b => b.remote === remote.name && b.name !== remote.name && b.name !== `${remote.name}/HEAD`);
    const id = `remote:${remote.name}`;
    groups.push({
      kind: 'group',
      id,
      label: remote.name,
      remote,
      children: buildLevel(own.map(b => ({ branch: b, parts: remoteShortName(b).split('/') })), id, ''),
    });
  }
  return groups;
}

/** Whether a node is open before the user opens or closes it: only the Local group. */
export function openByDefault(node: BranchNode): boolean {
  return node.kind === 'group' && !node.remote;
}

/** The visible rows: groups and folders, and the children of the open ones. */
export function flattenBranches(groups: readonly BranchNode[], isOpen: (node: BranchNode) => boolean): BranchRow[] {
  const rows: BranchRow[] = [];
  const walk = (nodes: readonly BranchNode[], depth: number, parent: number | undefined) => {
    for (const node of nodes) {
      const index = rows.length;
      rows.push({ node, depth, parent });
      if (node.kind !== 'branch' && isOpen(node)) walk(node.children, depth + 1, index);
    }
  };
  walk(groups, 0, undefined);
  return rows;
}

/** Ids of the group and folders that contain the current local branch. */
export function currentBranchAncestors(groups: readonly BranchNode[]): string[] {
  const path: string[] = [];
  const find = (nodes: readonly BranchNode[]): boolean => {
    for (const node of nodes) {
      if (node.kind === 'branch') {
        if (node.branch.current && !node.branch.remote) return true;
      } else {
        path.push(node.id);
        if (find(node.children)) return true;
        path.pop();
      }
    }
    return false;
  };
  return find(groups) ? path : [];
}
