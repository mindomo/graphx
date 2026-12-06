// Folder tree of changed files, shared by the commit details panel and the
// sidebar graph's file list. Folders come before files, each sorted by name,
// and single-child folder chains are compacted (`src/lib` instead of `src`
// holding only `lib`), like VS Code's Changes tree.

export interface FileTreeNode {
  name: string;
  path: string;
  children: FileTreeNode[];
  isFile: boolean;
  status?: string;
  oldPath?: string;
}

// One collator for every sort: much faster than String#localeCompare on big lists.
const collator = new Intl.Collator();
export const compareNames = collator.compare;

export function buildFileTree(files: ReadonlyArray<{ path: string; status?: string; oldPath?: string }>): FileTreeNode[] {
  const root: FileTreeNode = { name: '', path: '', children: [], isFile: false };
  // Each folder's children by kind and name, so a folder with thousands of
  // files is not searched linearly for every one of them.
  const index = new Map<FileTreeNode, Map<string, FileTreeNode>>();

  for (const { path: filePath, status, oldPath } of files) {
    const parts = filePath.split('/');
    let node = root;
    for (let i = 0; i < parts.length; i++) {
      const isLast = i === parts.length - 1;
      let children = index.get(node);
      if (!children) { children = new Map(); index.set(node, children); }
      const key = `${isLast ? 'f' : 'd'}:${parts[i]}`;
      let child = children.get(key);
      if (!child) {
        child = {
          name: parts[i],
          path: isLast ? filePath : parts.slice(0, i + 1).join('/'),
          children: [],
          isFile: isLast,
          status: isLast ? status : undefined,
          ...(isLast && oldPath ? { oldPath } : {}),
        };
        children.set(key, child);
        node.children.push(child);
      }
      node = child;
    }
  }

  function sortTree(nodes: FileTreeNode[]): FileTreeNode[] {
    nodes.sort((a, b) => {
      if (a.isFile !== b.isFile) return a.isFile ? 1 : -1;
      return compareNames(a.name, b.name);
    });
    for (const n of nodes) {
      if (!n.isFile) sortTree(n.children);
    }
    return nodes;
  }

  function compactDirectoryChains(nodes: FileTreeNode[]): FileTreeNode[] {
    return nodes.map((node) => {
      if (node.isFile) return node;

      const names = [node.name];
      let current = node;
      while (true) {
        const onlyChild = current.children.length === 1 ? current.children[0] : undefined;
        if (!onlyChild || onlyChild.isFile) break;
        current = onlyChild;
        names.push(current.name);
      }

      return {
        ...current,
        name: names.join('/'),
        children: compactDirectoryChains(current.children),
      };
    });
  }

  return compactDirectoryChains(sortTree(root.children));
}

/** The git decoration colour for a change status letter. */
export function statusColor(s?: string): string {
  switch (s) {
    case 'A': return 'var(--vscode-gitDecoration-addedResourceForeground, #4caf50)';
    case 'M': return 'var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d)';
    case 'D': return 'var(--vscode-gitDecoration-deletedResourceForeground, #f44336)';
    case 'R': return 'var(--vscode-gitDecoration-renamedResourceForeground, #2196f3)';
    case 'C': return 'var(--vscode-gitDecoration-modifiedResourceForeground, #9c27b0)';
    case 'N': return 'var(--vscode-gitDecoration-untrackedResourceForeground, #9e9e9e)';
    default: return 'var(--text-secondary)';
  }
}
