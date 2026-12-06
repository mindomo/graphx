<script module lang="ts">
  export interface ChangedFile { path: string; status: string; oldPath?: string }
</script>

<script lang="ts">
  /**
   * A list of changed files, as a folder tree or a flat list, drawn with
   * VirtualRows so tens of thousands of files open and scroll at once. Used by
   * a commit's changed files (sidebar graph) and Compare Branches (Branches
   * view). Rows show the theme's file icon, the name (and folder in list mode),
   * an Open File action, the lines added/removed, and the status letter.
   *
   * Keyboard: Up/Down/Home/End/Page Up/Down move, Enter or Space opens a file
   * (or toggles a folder), Right/Left open/close a folder or go to its child /
   * parent, Shift+F10 / the Menu key opens a file's menu (onFileContextMenu).
   */
  import { tick, untrack } from 'svelte';
  import { uiStore } from '../../lib/stores/ui.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { buildFileTree, statusColor, type FileTreeNode } from '../../lib/utils/fileTree';
  import { toFlatFileList, type FileSortKey } from '../../lib/utils/fileList';
  import { tooltip } from '../../lib/actions/tooltip';
  import type { FileLineStats } from '../../lib/stores/commit-stats.svelte';
  import FileIcon from '../common/FileIcon.svelte';
  import VirtualRows from '../common/VirtualRows.svelte';

  let {
    files,
    mode = 'tree',
    sortKey = 'path',
    lineStats = null,
    selectedPath = $bindable(null),
    resetKey,
    label = t('details.files'),
    onOpen,
    onOpenFile,
    onFileContextMenu,
  }: {
    files: readonly ChangedFile[];
    mode?: 'tree' | 'list';
    sortKey?: FileSortKey;
    lineStats?: FileLineStats | null;
    /** The file whose diff is open: set by a click, or by the parent (followed diff). */
    selectedPath?: string | null;
    /** Folders reopen when this changes (another commit or comparison). */
    resetKey?: unknown;
    label?: string;
    onOpen: (file: ChangedFile) => void;
    onOpenFile?: (file: ChangedFile) => void;
    /** A file row's right-click (or Shift+F10 / Menu key): where to open its menu. */
    onFileContextMenu?: (file: ChangedFile, at: { x: number; y: number }) => void;
  } = $props();

  interface Row { key: string; depth: number; node: FileTreeNode; dir?: string; parent?: number }

  const listId = `ftl-${Math.random().toString(36).slice(2, 8)}`;
  let list: { scrollToIndex(index: number): void; pageSize(): number } | undefined = $state();

  // Folders start open, like VS Code's trees; only closed ones are tracked.
  let collapsed = $state<Set<string>>(new Set());
  $effect(() => { void resetKey; untrack(() => { collapsed = new Set(); focusIndex = -1; }); });

  const byPath = $derived(new Map(files.map(f => [f.path, f])));
  // Built once per file set; opening/closing a folder only re-walks it.
  const tree = $derived(mode === 'tree' ? buildFileTree(files) : null);
  const flat = $derived(mode === 'list' ? toFlatFileList(files, sortKey) : null);

  const rows = $derived.by((): Row[] => {
    if (flat) {
      return flat.map(f => ({
        key: f.path,
        depth: 0,
        dir: f.dir,
        node: { name: f.name, path: f.path, children: [], isFile: true, status: f.status, oldPath: byPath.get(f.path)?.oldPath },
      }));
    }
    const out: Row[] = [];
    const walk = (nodes: FileTreeNode[], depth: number, parent: number | undefined) => {
      for (const node of nodes) {
        const index = out.length;
        out.push({ key: `${node.isFile ? 'f' : 'd'}:${node.path}`, depth, node, parent });
        if (!node.isFile && !collapsed.has(node.path)) walk(node.children, depth + 1, index);
      }
    };
    walk(tree ?? [], 0, undefined);
    return out;
  });

  // The keyboard-focused row (aria-activedescendant).
  let focusIndex = $state(-1);
  const activeId = $derived(focusIndex >= 0 && focusIndex < rows.length ? `${listId}-${focusIndex}` : undefined);

  // Bring the selected file into view: open its folders, then scroll to it.
  $effect(() => {
    const path = selectedPath;
    if (!path) return;
    untrack(() => void reveal(path));
  });

  async function reveal(path: string) {
    const hiding = [...collapsed].filter(dir => path.startsWith(`${dir}/`));
    if (hiding.length) {
      collapsed = new Set([...collapsed].filter(dir => !hiding.includes(dir)));
      await tick();
    }
    const index = rows.findIndex(r => r.node.isFile && r.node.path === path);
    if (index >= 0) {
      focusIndex = index;
      list?.scrollToIndex(index);
    }
  }

  function toggleDir(path: string, open?: boolean) {
    const isOpen = !collapsed.has(path);
    if (open === isOpen) return;
    const next = new Set(collapsed);
    if (isOpen) next.add(path); else next.delete(path);
    collapsed = next;
  }

  function fileOf(node: FileTreeNode): ChangedFile {
    return byPath.get(node.path) ?? { path: node.path, status: node.status ?? 'M', oldPath: node.oldPath };
  }

  function open(index: number) {
    const row = rows[index];
    if (!row) return;
    focusIndex = index;
    if (row.node.isFile) {
      selectedPath = row.node.path;
      onOpen(fileOf(row.node));
    } else {
      toggleDir(row.node.path);
    }
  }

  function moveTo(index: number) {
    if (!rows.length) return;
    focusIndex = Math.max(0, Math.min(rows.length - 1, index));
    list?.scrollToIndex(focusIndex);
  }

  function onKeydown(e: KeyboardEvent) {
    const row = rows[focusIndex];
    switch (e.key) {
      case 'ArrowDown': moveTo(focusIndex + 1); break;
      case 'ArrowUp': moveTo(focusIndex < 0 ? 0 : focusIndex - 1); break;
      case 'Home': moveTo(0); break;
      case 'End': moveTo(rows.length - 1); break;
      case 'PageDown': moveTo(focusIndex + (list?.pageSize() ?? 10)); break;
      case 'PageUp': moveTo(focusIndex - (list?.pageSize() ?? 10)); break;
      case 'Enter':
      case ' ':
        if (focusIndex >= 0) open(focusIndex);
        break;
      case 'ArrowRight':
        if (row && !row.node.isFile) {
          if (collapsed.has(row.node.path)) toggleDir(row.node.path, true);
          else moveTo(focusIndex + 1);
        }
        break;
      case 'ArrowLeft':
        if (row && !row.node.isFile && !collapsed.has(row.node.path)) toggleDir(row.node.path, false);
        else if (row?.parent !== undefined) moveTo(row.parent);
        break;
      case 'F10':
        if (!e.shiftKey) return;
        menuFromKeyboard(focusIndex);
        break;
      case 'ContextMenu':
        menuFromKeyboard(focusIndex);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  const plural = (n: number) => (n === 1 ? '' : 's');

  function statusLabel(s?: string): string {
    switch (s) {
      case 'A': return 'Added';
      case 'M': return 'Modified';
      case 'D': return 'Deleted';
      case 'R': return 'Renamed';
      case 'C': return 'Copied';
      case 'N': return t('details.nestedRepoLabel');
      default: return '';
    }
  }

  function contextMenu(e: MouseEvent, index: number) {
    const row = rows[index];
    if (!onFileContextMenu || !row?.node.isFile) return;
    e.preventDefault();
    e.stopPropagation();
    focusIndex = index;
    onFileContextMenu(fileOf(row.node), { x: e.clientX, y: e.clientY });
  }

  /** The focused file's menu, opened under its row. */
  function menuFromKeyboard(index: number) {
    const row = rows[index];
    if (!onFileContextMenu || !row?.node.isFile) return;
    const rect = document.getElementById(`${listId}-${index}`)?.getBoundingClientRect();
    onFileContextMenu(fileOf(row.node), { x: (rect?.left ?? 0) + 16, y: rect?.bottom ?? 0 });
  }
</script>

<VirtualRows
  bind:this={list}
  items={rows}
  key={r => r.key}
  {label}
  {activeId}
  onkeydown={onKeydown}
>
  {#snippet row(r: Row, index: number)}
    {@const node = r.node}
    {#if node.isFile}
      {@const ls = lineStats?.[node.path]}
      <div
        id="{listId}-{index}"
        class="file-row"
        class:selected={selectedPath === node.path}
        class:focused={focusIndex === index}
        data-path={node.path}
        role="treeitem"
        tabindex="-1"
        aria-selected={selectedPath === node.path}
        aria-level={r.depth + 1}
        style="padding-left: {8 + r.depth * uiStore.treeIndent + (mode === 'list' ? 0 : 16)}px;"
        oncontextmenu={(e) => contextMenu(e, index)}
      >
        <span class="row-main" role="presentation" onclick={() => open(index)} use:tooltip={node.oldPath ? `${node.oldPath} → ${node.path}` : node.path}>
          <FileIcon path={node.path} />
          <span class="file-name" class:deleted={node.status === 'D'}>{node.name}</span>
          {#if r.dir}<span class="file-dir">{r.dir}</span>{/if}
        </span>
        {#if onOpenFile && node.status !== 'D'}
          <button class="icon-btn row-action" tabindex="-1" onclick={() => onOpenFile(fileOf(node))} use:tooltip={t('sidebar.openFile')} aria-label={t('sidebar.openFile')}>
            <i class="codicon codicon-go-to-file"></i>
          </button>
        {/if}
        {#if ls}
          <span class="line-stats" use:tooltip={`${t('sidebar.hoverAdditions', { count: ls.additions, plural: plural(ls.additions) })}, ${t('sidebar.hoverDeletions', { count: ls.deletions, plural: plural(ls.deletions) })}`}>
            <span class="lines-added">+{ls.additions}</span>
            <span class="lines-removed">-{ls.deletions}</span>
          </span>
        {/if}
        <span class="file-status" style="color: {statusColor(node.status)}" use:tooltip={statusLabel(node.status)}>{node.status}</span>
      </div>
    {:else}
      {@const isOpen = !collapsed.has(node.path)}
      <div
        id="{listId}-{index}"
        class="file-row"
        class:focused={focusIndex === index}
        role="treeitem"
        aria-selected="false"
        aria-expanded={isOpen}
        aria-level={r.depth + 1}
        style="padding-left: {8 + r.depth * uiStore.treeIndent}px;"
      >
        <span class="row-main" role="presentation" onclick={() => open(index)}>
          <i class="codicon chevron" class:codicon-chevron-down={isOpen} class:codicon-chevron-right={!isOpen}></i>
          <FileIcon path={node.path} folder expanded={isOpen} />
          <span class="file-name">{node.name}</span>
        </span>
      </div>
    {/if}
  {/snippet}
</VirtualRows>

<style>
  .file-row {
    display: flex;
    align-items: center;
    height: 22px;
    box-sizing: border-box;
    padding-right: 8px;
    font-size: 13px;
  }

  .file-row:hover {
    background: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.05));
  }

  .file-row.selected {
    background: var(--vscode-list-inactiveSelectionBackground, rgba(255, 255, 255, 0.1));
    color: var(--vscode-list-inactiveSelectionForeground, inherit);
  }

  :global(.virtual-rows:focus) .file-row.selected {
    background: var(--vscode-list-activeSelectionBackground, #04395e);
    color: var(--vscode-list-activeSelectionForeground, inherit);
  }

  :global(.virtual-rows:focus) .file-row.focused {
    outline: 1px solid var(--vscode-list-focusOutline, var(--vscode-focusBorder, #007fd4));
    outline-offset: -1px;
  }

  .row-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    cursor: pointer;
  }

  .chevron { flex-shrink: 0; margin-left: -2px; }

  .file-name {
    flex-shrink: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .file-name.deleted { text-decoration: line-through; opacity: 0.8; }

  .file-dir {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    color: var(--text-secondary, var(--vscode-descriptionForeground));
  }

  .icon-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    background: none;
    border: none;
    border-radius: 4px;
    color: inherit;
    cursor: pointer;
    padding: 0;
  }

  .icon-btn:hover {
    background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1));
  }

  .row-action { visibility: hidden; }
  .file-row:hover .row-action { visibility: visible; }

  /* "+12 -3" before the status letter: additions green, deletions muted. */
  .line-stats {
    flex-shrink: 0;
    display: inline-flex;
    gap: 4px;
    margin: 0 4px 0 6px;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }

  .lines-added {
    color: var(--vscode-gitDecoration-addedResourceForeground, #81b88b);
  }

  .lines-removed {
    color: var(--vscode-descriptionForeground, #8b8b8b);
  }

  .file-status {
    flex-shrink: 0;
    width: 14px;
    text-align: center;
    font-size: 12px;
    font-weight: 600;
  }
</style>
