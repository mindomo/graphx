<script lang="ts" module>
  export interface ChangedFile { path: string; status: string; oldPath?: string }
  /** A titled part of the list (Working Changes: "Staged Changes", "Changes"); the same path may be in several. */
  export interface FileGroup { id: string; label: string; files: readonly ChangedFile[] }
  /** The selection key of a file in a group (selectedPath holds it when the list has groups). */
  export const groupedPath = (group: string, path: string) => `${group}|${path}`;
</script>

<script lang="ts">
  /**
   * A list of changed files, as a folder tree or a flat list, drawn with
   * VirtualRows so tens of thousands of files open and scroll at once. Used by
   * a commit's changed files (sidebar graph) and Compare Branches (Branches
   * view). Rows show the theme's file icon, the name (and folder in list mode),
   * an Open File action, the lines added/removed, and the status letter.
   *
   * With `groups`, each group is a row of its own (its label and file count;
   * it folds like a folder) with its files under it, as a tree or a list.
   *
   * `level` shows the tree that many levels deep (1: the top level only;
   * null: everything open); picking it again (`levelNonce`) undoes the folders
   * opened or closed by hand since. Alt+click on a folder (or a group) opens or
   * closes everything under it too.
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
    groups,
    mode = 'tree',
    sortKey = 'path',
    lineStats = null,
    selectedPath = $bindable(null),
    resetKey,
    label = t('details.files'),
    onOpen,
    onOpenFile,
    onFileContextMenu,
    rowCount = $bindable(0),
    level = null,
    levelNonce = 0,
  }: {
    files: readonly ChangedFile[];
    /** Show these groups instead of `files` (then selectedPath and lineStats' keys are `groupedPath(group, path)`). */
    groups?: readonly FileGroup[];
    mode?: 'tree' | 'list';
    sortKey?: FileSortKey;
    lineStats?: FileLineStats | null;
    /** The file whose diff is open: set by a click, or by the parent (followed diff). */
    selectedPath?: string | null;
    /** Folders reopen when this changes (another commit or comparison). */
    resetKey?: unknown;
    label?: string;
    /** `group`: the file's group id, with `groups`. */
    onOpen: (file: ChangedFile, group?: string) => void;
    onOpenFile?: (file: ChangedFile, group?: string) => void;
    /** A file row's right-click (or Shift+F10 / Menu key): where to open its menu. */
    onFileContextMenu?: (file: ChangedFile, at: { x: number; y: number }) => void;
    /** Out: the rows shown (files, and folders in tree mode), for a parent that sizes the list to them. */
    rowCount?: number;
    /** Tree mode: how many levels of rows show, folders below that closed (null: all open). Groups stay as they are. */
    level?: number | null;
    /** Bumped to apply `level` again (the same level picked once more). */
    levelNonce?: number;
  } = $props();

  /** `ck`: a folder's (or group's) key in `collapsed`; `group`: the file's group, with `groups`. */
  interface Row { key: string; depth: number; node: FileTreeNode; dir?: string; parent?: number; ck?: string; group?: string; count?: number }

  const listId = `ftl-${Math.random().toString(36).slice(2, 8)}`;
  let list: { scrollToIndex(index: number): void; pageSize(): number } | undefined = $state();

  // Folders start open, like VS Code's trees (or as deep as `level` says); only closed ones are tracked.
  let collapsed = $state<Set<string>>(new Set());
  $effect(() => {
    void resetKey;
    void levelNonce;
    const lv = level;
    untrack(() => { collapsed = lv === null ? new Set() : foldersFrom(lv - 1); focusIndex = -1; });
  });

  // The parts shown: the groups, or `files` as one unnamed part.
  interface Part { id?: string; label?: string; files: readonly ChangedFile[]; byPath: Map<string, ChangedFile>; tree: FileTreeNode[] | null; flat: ReturnType<typeof toFlatFileList> | null }
  // Built once per file set; opening/closing a folder only re-walks it.
  const parts = $derived((groups ?? [{ files }]).filter(g => !groups || g.files.length > 0).map((g): Part => ({
    ...g,
    byPath: new Map(g.files.map(f => [f.path, f])),
    tree: mode === 'tree' ? buildFileTree(g.files) : null,
    flat: mode === 'list' ? toFlatFileList(g.files, sortKey) : null,
  })));
  const partOf = (group?: string) => parts.find(p => p.id === group) ?? parts[0];
  /** A file's or folder's key, unique across groups (the plain path without groups). */
  const scoped = (group: string | undefined, path: string) => (group === undefined ? path : groupedPath(group, path));
  const groupKey = (group: string) => `\u0000group:${group}`;

  /** The keys of the folders at tree depth `from` (0: top level) and deeper, in every part. */
  function foldersFrom(from: number): Set<string> {
    const out = new Set<string>();
    const walk = (nodes: readonly FileTreeNode[], d: number, g: string | undefined) => {
      for (const node of nodes) {
        if (node.isFile) continue;
        if (d >= from) out.add(scoped(g, node.path));
        walk(node.children, d + 1, g);
      }
    };
    for (const part of parts) walk(part.tree ?? [], 0, part.id);
    return out;
  }

  /** Alt+click: a folder (or group) and everything under it close when it is open, else all open. */
  function toggleAll(index: number) {
    const row = rows[index];
    if (!row || row.ck === undefined) return;
    focusIndex = index;
    const keys = [row.ck];
    const walk = (nodes: readonly FileTreeNode[]) => {
      for (const node of nodes) {
        if (node.isFile) continue;
        keys.push(scoped(row.group, node.path));
        walk(node.children);
      }
    };
    if (row.count !== undefined) {
      // A group: its whole tree.
      const part = parts.find(p => p.id !== undefined && groupKey(p.id) === row.ck);
      if (part?.tree) for (const node of part.tree) if (!node.isFile) { keys.push(scoped(part.id, node.path)); walk(node.children); }
    } else {
      walk(row.node.children);
    }
    const close = !collapsed.has(row.ck);
    const next = new Set(collapsed);
    for (const k of keys) { if (close) next.add(k); else next.delete(k); }
    collapsed = next;
  }

  /** A click on a folder or group row: Alt opens or closes everything under it. */
  const clickRow = (e: MouseEvent, index: number) => (e.altKey ? toggleAll(index) : open(index));

  const rows = $derived.by((): Row[] => {
    const out: Row[] = [];
    for (const part of parts) {
      const g = part.id;
      let depth = 0;
      let parent: number | undefined;
      if (g !== undefined) {
        parent = out.length;
        const ck = groupKey(g);
        out.push({ key: ck, depth: 0, ck, count: part.files.length, node: { name: part.label ?? g, path: ck, children: [], isFile: false } });
        if (collapsed.has(ck)) continue;
        depth = 1;
      }
      if (part.flat) {
        for (const f of part.flat) {
          out.push({
            key: g === undefined ? f.path : `f:${scoped(g, f.path)}`, depth, dir: f.dir, parent, group: g,
            node: { name: f.name, path: f.path, children: [], isFile: true, status: f.status, oldPath: part.byPath.get(f.path)?.oldPath },
          });
        }
        continue;
      }
      const walk = (nodes: FileTreeNode[], d: number, up: number | undefined) => {
        for (const node of nodes) {
          const index = out.length;
          const ck = node.isFile ? undefined : scoped(g, node.path);
          out.push({ key: `${node.isFile ? 'f' : 'd'}:${scoped(g, node.path)}`, depth: d, node, parent: up, ck, group: g });
          if (ck !== undefined && !collapsed.has(ck)) walk(node.children, d + 1, index);
        }
      };
      walk(part.tree ?? [], depth, parent);
    }
    return out;
  });
  /** What selectedPath holds for a file row. */
  const selKey = (r: Row) => scoped(r.group, r.node.path);
  $effect(() => { rowCount = rows.length; });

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
    // `path` is a selection key: with groups, `group|path`, and its group's row may be folded too.
    const group = groups?.find(g => path.startsWith(`${g.id}|`))?.id;
    const hiding = [...collapsed].filter(ck => path.startsWith(`${ck}/`) || (group !== undefined && ck === groupKey(group)));
    if (hiding.length) {
      collapsed = new Set([...collapsed].filter(ck => !hiding.includes(ck)));
      await tick();
    }
    const index = rows.findIndex(r => r.node.isFile && selKey(r) === path);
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

  function fileOf(row: Row): ChangedFile {
    const node = row.node;
    return partOf(row.group).byPath.get(node.path) ?? { path: node.path, status: node.status ?? 'M', oldPath: node.oldPath };
  }

  function open(index: number) {
    const row = rows[index];
    if (!row) return;
    focusIndex = index;
    if (row.node.isFile) {
      selectedPath = selKey(row);
      if (row.group === undefined) onOpen(fileOf(row)); else onOpen(fileOf(row), row.group);
    } else if (row.ck !== undefined) {
      toggleDir(row.ck);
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
        if (row?.ck !== undefined) {
          if (collapsed.has(row.ck)) toggleDir(row.ck, true);
          else moveTo(focusIndex + 1);
        }
        break;
      case 'ArrowLeft':
        if (row?.ck !== undefined && !collapsed.has(row.ck)) toggleDir(row.ck, false);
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
    onFileContextMenu(fileOf(row), { x: e.clientX, y: e.clientY });
  }

  /** The focused file's menu, opened under its row. */
  function menuFromKeyboard(index: number) {
    const row = rows[index];
    if (!onFileContextMenu || !row?.node.isFile) return;
    const rect = document.getElementById(`${listId}-${index}`)?.getBoundingClientRect();
    onFileContextMenu(fileOf(row), { x: (rect?.left ?? 0) + 16, y: rect?.bottom ?? 0 });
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
      {@const ls = lineStats?.[selKey(r)]}
      <div
        id="{listId}-{index}"
        class="file-row"
        class:selected={selectedPath === selKey(r)}
        class:focused={focusIndex === index}
        data-path={node.path}
        data-group={r.group}
        role="treeitem"
        tabindex="-1"
        aria-selected={selectedPath === selKey(r)}
        aria-level={r.depth + 1}
        style="padding-left: {8 + r.depth * uiStore.treeIndent + (mode === 'list' && !r.group ? 0 : 16)}px;"
        oncontextmenu={(e) => contextMenu(e, index)}
      >
        <span class="row-main" role="presentation" onclick={() => open(index)} use:tooltip={node.oldPath ? `${node.oldPath} → ${node.path}` : node.path}>
          <FileIcon path={node.path} />
          <span class="file-name" class:deleted={node.status === 'D'}>{node.name}</span>
          {#if r.dir}<span class="file-dir">{r.dir}</span>{/if}
        </span>
        {#if onOpenFile && node.status !== 'D'}
          <button class="icon-btn row-action" tabindex="-1" onclick={() => (r.group === undefined ? onOpenFile(fileOf(r)) : onOpenFile(fileOf(r), r.group))} use:tooltip={t('sidebar.openFile')} aria-label={t('sidebar.openFile')}>
            <i class="codicon codicon-go-to-file"></i>
          </button>
        {/if}
        {#if ls && (ls.additions || ls.deletions)}
          <!-- A side with no lines is left out ("+3", not "+3 -0"); nothing at all when both are 0 (binary, mode-only, pure rename). -->
          <span class="line-stats" use:tooltip={() => [
            ls.additions ? t('sidebar.hoverAdditions', { count: ls.additions, plural: plural(ls.additions) }) : '',
            ls.deletions ? t('sidebar.hoverDeletions', { count: ls.deletions, plural: plural(ls.deletions) }) : '',
          ].filter(Boolean).join(', ')}>
            {#if ls.additions}<span class="lines-added">+{ls.additions}</span>{/if}
            {#if ls.deletions}<span class="lines-removed">-{ls.deletions}</span>{/if}
          </span>
        {/if}
        <span class="file-status" style="color: {statusColor(node.status)}" use:tooltip={statusLabel(node.status)}>{node.status}</span>
      </div>
    {:else if r.count !== undefined}
      {@const isOpen = !collapsed.has(r.ck!)}
      <div
        id="{listId}-{index}"
        class="file-row group-row"
        class:focused={focusIndex === index}
        data-group-row={node.name}
        role="treeitem"
        aria-selected="false"
        aria-expanded={isOpen}
        aria-level={1}
        style="padding-left: 8px;"
      >
        <span class="row-main" role="presentation" onclick={(e) => clickRow(e, index)}>
          <i class="codicon chevron" class:codicon-chevron-down={isOpen} class:codicon-chevron-right={!isOpen}></i>
          <span class="group-label">{node.name}</span>
          <span class="group-count">{r.count}</span>
        </span>
      </div>
    {:else}
      {@const isOpen = !collapsed.has(r.ck!)}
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
        <span class="row-main" role="presentation" onclick={(e) => clickRow(e, index)}>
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

  /* A group's row (Staged Changes / Changes), like Source Control's. */
  .group-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
  }
  .group-count {
    flex-shrink: 0;
    min-width: 18px;
    margin-left: auto;
    padding: 0 5px;
    box-sizing: border-box;
    border-radius: 9px;
    font-size: 11px;
    line-height: 18px;
    text-align: center;
    background: var(--vscode-badge-background, #4d4d4d);
    color: var(--vscode-badge-foreground, #fff);
  }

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
