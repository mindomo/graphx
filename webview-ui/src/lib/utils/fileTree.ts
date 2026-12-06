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

export function buildFileTree(files: ReadonlyArray<{ path: string; status?: string; oldPath?: string }>): FileTreeNode[] {
  const root: FileTreeNode = { name: '', path: '', children: [], isFile: false };

  for (const { path: filePath, status, oldPath } of files) {
    const parts = filePath.split('/');
    let node = root;
    for (let i = 0; i < parts.length; i++) {
      const isLast = i === parts.length - 1;
      let child = node.children.find(c => c.name === parts[i] && c.isFile === isLast);
      if (!child) {
        child = {
          name: parts[i],
          path: isLast ? filePath : parts.slice(0, i + 1).join('/'),
          children: [],
          isFile: isLast,
          status: isLast ? status : undefined,
          ...(isLast && oldPath ? { oldPath } : {}),
        };
        node.children.push(child);
      }
      node = child;
    }
  }

  function sortTree(nodes: FileTreeNode[]): FileTreeNode[] {
    nodes.sort((a, b) => {
      if (a.isFile !== b.isFile) return a.isFile ? 1 : -1;
      return a.name.localeCompare(b.name);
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
