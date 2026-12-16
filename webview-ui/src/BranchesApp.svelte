<script lang="ts">
  /**
   * The Branches view (Source Control panel): with linked worktrees the
   * Worktrees group first, like the sidebar graph picker's (one row per folder:
   * click shows its commit in the graph, double-click or the window button opens
   * it, right-click the worktree menu; then Add Worktree and, when a folder is
   * gone, Prune), then Local, then each remote's branches, as a virtualized
   * tree. A click shows the branch in the graph;
   * right-click (or Shift+F10 / the Menu key) opens the row's menu, the graph's
   * ContextMenu, whose items run the extension's commands (`runCommand`).
   * Compare with... (the view's ⇄ toolbar button, a branch's menu) opens the
   * sidebar graph's branch picker (RefPicker) over the view to pick what to
   * compare with; the extension then shows the comparison.
   * While two branches are compared it lists the files that differ, with the
   * same file list as a commit's files, under a `← base <> compare` row that
   * leads back (so does Escape).
   */
  import { onMount, untrack } from 'svelte';
  import { getVsCodeApi } from './lib/vscode-api';
  import type { BranchViewCommand } from '@shared/protocol/messages';
  import { uiStore } from './lib/stores/ui.svelte';
  import { fileIconStore } from './lib/stores/fileIcons.svelte';
  import { t } from './lib/i18n/index.svelte';
  import { tooltip } from './lib/actions/tooltip';
  import {
    buildBranchGroups,
    buildWorktreeGroup,
    currentBranchAncestors,
    flattenBranches,
    isContainer,
    openByDefault,
    WORKTREES_GROUP_ID,
    type BranchEntry,
    type BranchNode,
    type BranchRow,
    type RemoteEntry,
    type WorktreeAction,
  } from './lib/utils/branchTree';
  import type { WorktreeInfo } from './lib/types';
  import { worktreeMenuItems } from './lib/worktree-menu';
  import type { FileLineStats } from './lib/stores/commit-stats.svelte';
  import VirtualRows from './components/common/VirtualRows.svelte';
  import ContextMenu, { type MenuItem } from './components/common/ContextMenu.svelte';
  import { branchMenuItems, MENU_SEPARATOR as SEP } from './lib/branch-menu';
  import { branchLabel, WORKTREE_COLOR } from './lib/graph/lane-colors';
  import FileTreeList, { type ChangedFile } from './components/sidebar/FileTreeList.svelte';
  import RefPicker from './components/sidebar/RefPicker.svelte';
  import { pickerItems, refSections } from './lib/ref-picker';
  import { uiPrefs } from './lib/stores/uiPrefs.svelte';
  import { onAnyMessage, type HostMessage } from './lib/host';
  import { branchCreatorStore } from './lib/stores/branch-creators.svelte';
  import { avatarStore } from './lib/stores/avatars.svelte';
  import BranchAuthor from './components/common/BranchAuthor.svelte';
  import UpstreamGone from './components/common/UpstreamGone.svelte';

  interface CompareState {
    id: number;
    title: string;
    /** null while loading. */
    files: ChangedFile[] | null;
    error: string | null;
    viewMode: 'tree' | 'list';
  }

  const vscode = getVsCodeApi();

  let branches = $state.raw<BranchEntry[]>([]);
  let remotes = $state.raw<RemoteEntry[]>([]);
  /** Branch → the other worktree it is checked out in. */
  let worktrees = $state.raw<Record<string, string>>({});
  let worktreeList = $state.raw<WorktreeInfo[]>([]);
  /** The path of the worktree this repository is. */
  let hereWorktree = $state<string | undefined>(undefined);
  let tags = $state.raw<string[]>([]);
  /** The sidebar graph's lane colour of each branch it shows (by `branchLabel`). */
  let laneColors = $state.raw<Record<string, string>>({});
  let loaded = $state(false);
  let loadError = $state<string | null>(null);

  let compare = $state.raw<CompareState | null>(null);
  let compareStats = $state.raw<{ id: number; stats: FileLineStats } | null>(null);
  let compareSelected = $state<string | null>(null);

  // Open/closed groups and folders the user changed, kept across reloads.
  interface Persisted { open?: Record<string, boolean> }
  const persisted = ((vscode.getState() as { branchesView?: Persisted } | undefined)?.branchesView) ?? {};
  let open = $state<Record<string, boolean>>(persisted.open ?? {});
  function persist() {
    const s = (vscode.getState() as Record<string, unknown> | undefined) ?? {};
    vscode.setState({ ...s, branchesView: { open: $state.snapshot(open) } });
  }

  const groups = $derived.by(() => {
    const wt = buildWorktreeGroup(worktreeList, hereWorktree, { group: t('sidebar.worktrees'), add: t('worktree.addAction'), prune: t('worktree.prune') });
    const list = buildBranchGroups(branches, remotes, t('sidebar.local'));
    return wt ? [wt, ...list] : list;
  });
  const isOpen = (node: BranchNode) => open[node.id] ?? openByDefault(node);
  const rows = $derived(flattenBranches(groups, isOpen));

  let selectedId = $state<string | null>(null);
  let focusIndex = $state(-1);
  let list: { scrollToIndex(index: number): void; pageSize(): number } | undefined = $state();
  const activeId = $derived(focusIndex >= 0 && focusIndex < rows.length ? `branch-row-${focusIndex}` : undefined);

  // The first time the current branch is known, open the folders around it so
  // it is in view (the native tree revealed it the same way).
  let revealedCurrent = false;
  $effect(() => {
    const g = groups;
    if (revealedCurrent || !loaded) return;
    const ancestors = currentBranchAncestors(g);
    if (!ancestors.length) return;
    revealedCurrent = true;
    untrack(() => {
      let changed = false;
      for (const id of ancestors) {
        if (open[id] === undefined && !openByDefault(g.find(n => n.id === id) ?? { kind: 'folder', id, label: '', children: [] })) {
          open[id] = true;
          changed = true;
        }
      }
      if (changed) persist();
    });
  });

  function toggle(node: BranchNode, value?: boolean) {
    if (!isContainer(node)) return;
    const next = value ?? !isOpen(node);
    if (next === isOpen(node)) return;
    open[node.id] = next;
    persist();
  }

  function select(index: number) {
    const row = rows[index];
    if (!row) return;
    focusIndex = index;
    selectedId = row.node.id;
    const branch = row.node.kind === 'branch' ? row.node.branch : null;
    vscode.postMessage({ type: 'selectBranch', payload: branch ? { name: branch.name } : null });
  }

  function activate(index: number) {
    const row = rows[index];
    if (!row) return;
    select(index);
    const node = row.node;
    if (node.kind === 'branch') {
      vscode.postMessage({ type: 'showRefInGraph', payload: { hash: node.branch.hash } });
    } else if (node.kind === 'worktree') {
      // Its checked-out commit (a missing folder's last known one may be gone).
      if (!node.worktree.prunable && node.worktree.hash) vscode.postMessage({ type: 'showRefInGraph', payload: { hash: node.worktree.hash } });
    } else if (node.kind === 'action') {
      runWorktreeAction(node.action);
    } else {
      toggle(node);
    }
  }

  function onRowClick(e: MouseEvent, index: number) {
    const node = rows[index]?.node;
    // A double-click opens a worktree (its first click already showed it).
    if (e.detail > 1 && node?.kind === 'worktree') { openWorktree(node); return; }
    activate(index);
  }

  function moveTo(index: number) {
    if (!rows.length) return;
    const i = Math.max(0, Math.min(rows.length - 1, index));
    select(i);
    list?.scrollToIndex(i);
  }

  // --- Right-click menus ---

  let menu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const currentBranch = $derived(branches.find(b => b.current && !b.remote)?.name ?? null);

  type Target = { branch?: { name: string; remote?: string }; remote?: { name: string }; worktree?: { path: string; branch: string } };
  const run = (command: BranchViewCommand, target: Target = {}) => vscode.postMessage({ type: 'runCommand', payload: { command, ...target } });
  const copy = (text: string) => vscode.postMessage({ type: 'copyToClipboard', payload: { text } });

  // --- Worktrees: the same operations as the sidebar graph picker's ---

  const worktreeTarget = (path: string, branch = '') => ({ worktree: { path, branch } });
  const worktreeActions = {
    open: (path: string) => run('openWorktree', worktreeTarget(path)),
    reveal: (path: string) => run('openWorktreeInFileExplorer', worktreeTarget(path)),
    copy,
    remove: (path: string, branch: string) => run('removeWorktreeInGraphView', worktreeTarget(path, branch)),
    prune: () => run('pruneWorktrees'),
  };

  /** Nothing to open for this repository's own worktree, nor for a missing folder. */
  const canOpen = (node: Extract<BranchNode, { kind: 'worktree' }>) => !node.here && !node.worktree.prunable;

  function openWorktree(node: Extract<BranchNode, { kind: 'worktree' }>) {
    if (canOpen(node)) worktreeActions.open(node.worktree.path);
  }

  function runWorktreeAction(action: WorktreeAction) {
    run(action === 'addWorktree' ? 'addWorktreeInGraphView' : 'pruneWorktrees');
  }

  /** The menu of a row: what the native tree's right-click offered, plus Copy. */
  function rowMenu(node: BranchNode): MenuItem[] {
    if (node.kind === 'folder' || node.kind === 'action') return [];
    if (node.kind === 'worktree') return worktreeMenuItems(node.worktree, node.here, worktreeActions);
    if (node.kind === 'group' && node.id === WORKTREES_GROUP_ID) {
      return [
        { label: t('worktree.addAction'), action: () => runWorktreeAction('addWorktree') },
        ...(worktreeList.some(w => w.prunable) ? [{ label: t('worktree.prune'), action: () => runWorktreeAction('pruneWorktrees') }] : []),
      ];
    }
    if (node.kind === 'group') {
      if (!node.remote) return [{ label: t('branches.createBranch'), action: () => run('createBranch') }];
      const remote = { name: node.remote.name };
      return [
        { label: t('branches.openInBrowser'), action: () => run('openRemoteInBrowser', { remote }) },
        { label: t('toolbar.manageRemotes'), action: () => run('manageRemotes') },
        SEP,
        { label: t('branches.removeRemote'), danger: true, action: () => run('removeRemote', { remote }) },
      ];
    }
    return branchMenuItems(node.branch, currentBranch, run, copy, { compareWith: b => openComparePicker(b.name) });
  }

  function fileMenu(file: ChangedFile): MenuItem[] {
    return [
      { label: t('file.openChanges'), action: () => openCompareDiff(file) },
      ...(file.status !== 'D' ? [{ label: t('sidebar.openFile'), action: () => openCompareFile(file) }] : []),
      SEP,
      { label: t('file.copyRelativePath'), action: () => copy(file.path) },
    ];
  }

  function showMenu(items: MenuItem[], at: { x: number; y: number }) {
    menu = items.length ? { ...at, items } : null;
  }

  function onRowContextMenu(e: MouseEvent, index: number) {
    // Ours instead of VS Code's (which would offer only Cut/Copy/Paste).
    e.preventDefault();
    e.stopPropagation();
    select(index);
    showMenu(rowMenu(rows[index].node), { x: e.clientX, y: e.clientY });
  }

  /** The focused row's menu, opened under it (Shift+F10 / the Menu key). */
  function rowMenuFromKeyboard() {
    const row = rows[focusIndex];
    if (!row) return;
    const rect = document.getElementById(`branch-row-${focusIndex}`)?.getBoundingClientRect();
    showMenu(rowMenu(row.node), { x: (rect?.left ?? 0) + 16, y: rect?.bottom ?? 0 });
  }

  // --- Compare Branches ---

  /** The compare picker is open: what it compares (the ref picked is compared with it). */
  let comparePick = $state<{ base: string } | null>(null);

  function openComparePicker(base: string) {
    menu = null;
    comparePick = { base };
  }

  function closeComparePicker(refocus: boolean) {
    comparePick = null;
    if (refocus) document.querySelector<HTMLElement>('.virtual-rows')?.focus();
  }

  function compareWith(name: string) {
    const base = comparePick?.base;
    closeComparePicker(false);
    if (base) vscode.postMessage({ type: 'compareRefs', payload: { base, compare: name } });
  }

  const compareItems = (filter: string) => pickerItems(filter, key => uiPrefs.pickerGroups[key], b => refSections({
    branches,
    tags,
    colors: laneColors,
    worktreeOf: name => worktrees[name],
    upstream: currentUpstream ?? undefined,
    exclude: comparePick?.base,
  }, b));

  function openCompareDiff(f: ChangedFile) {
    vscode.postMessage({ type: 'openCompareDiff', payload: { path: f.path, ...(f.oldPath ? { oldPath: f.oldPath } : {}) } });
  }

  function openCompareFile(f: ChangedFile) {
    vscode.postMessage({ type: 'openCompareFile', payload: { path: f.path } });
  }

  const backToBranches = () => vscode.postMessage({ type: 'compareBack' });

  function onWindowKeydown(e: KeyboardEvent) {
    if (compare && !menu && e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      backToBranches();
    }
  }

  function onKeydown(e: KeyboardEvent) {
    const row = rows[focusIndex];
    switch (e.key) {
      case 'F10':
        if (!e.shiftKey) return;
        rowMenuFromKeyboard();
        break;
      case 'ContextMenu':
        rowMenuFromKeyboard();
        break;
      case 'ArrowDown': moveTo(focusIndex + 1); break;
      case 'ArrowUp': moveTo(focusIndex < 0 ? 0 : focusIndex - 1); break;
      case 'Home': moveTo(0); break;
      case 'End': moveTo(rows.length - 1); break;
      case 'PageDown': moveTo(focusIndex + (list?.pageSize() ?? 10)); break;
      case 'PageUp': moveTo(focusIndex - (list?.pageSize() ?? 10)); break;
      case 'Enter':
      case ' ':
        // Ctrl+Enter opens a worktree, as in the sidebar graph picker.
        if (row?.node.kind === 'worktree' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) openWorktree(row.node);
        else if (focusIndex >= 0) activate(focusIndex);
        break;
      case 'ArrowRight':
        if (row && isContainer(row.node)) {
          if (!isOpen(row.node)) toggle(row.node, true);
          else moveTo(focusIndex + 1);
        }
        break;
      case 'ArrowLeft':
        if (row && isContainer(row.node) && isOpen(row.node)) toggle(row.node, false);
        else if (row?.parent !== undefined) moveTo(row.parent);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  // Branch rows look like the sidebar graph picker's: the icon in the branch's lane colour
  // (green for one checked out in another worktree), what it is (current, its worktree, your
  // upstream), then ↑/↓ in the graph's outgoing/incoming colours.
  const currentUpstream = $derived(branches.find(b => b.current && !b.remote)?.upstream ?? null);
  const isCurrentLocal = (b: BranchEntry) => b.current && !b.remote;

  /** The row's sub text (muted, after the name). */
  function sub(node: BranchNode): string {
    if (node.kind === 'worktree') {
      const w = node.worktree;
      const at = w.detached ? t('worktree.detachedAt', { hash: w.hash.slice(0, 7) }) : w.branch;
      const state = node.here ? t('worktree.here') : w.prunable ? t('worktree.missing') : w.locked ? t('worktree.locked') : '';
      return state ? `${at} · ${state}` : at;
    }
    if (node.kind !== 'branch') return '';
    const b = node.branch;
    if (isCurrentLocal(b)) return t('branches.current');
    if (!b.remote) return worktrees[b.name] ?? '';
    return branchLabel(b) === currentUpstream ? t('scope.upstream') : '';
  }

  /** The branch icon's colour; '' = the text colour (not in the sidebar graph). */
  function iconColor(node: BranchNode): string {
    if (node.kind === 'worktree') return node.here ? '' : WORKTREE_COLOR;
    if (node.kind !== 'branch') return '';
    const b = node.branch;
    if (!b.remote && worktrees[b.name] && !b.current) return WORKTREE_COLOR;
    return laneColors[branchLabel(b)] ?? '';
  }

  function rowTooltip(node: BranchNode): string {
    if (node.kind === 'worktree') return node.worktree.path;
    if (node.kind === 'branch') {
      const b = node.branch;
      if (b.upstreamGone) return `${b.name}: ${t('branches.upstreamGone', { upstream: b.upstream ?? '' })}`;
      return b.remote ? b.name : `${b.name}${b.upstream ? ` → ${b.upstream}` : ''}`;
    }
    if (node.kind === 'group' && node.remote && (node.remote.fetchUrl || node.remote.pushUrl)) {
      return `Fetch: ${node.remote.fetchUrl}\nPush: ${node.remote.pushUrl}`;
    }
    return '';
  }

  function icon(node: BranchNode): string {
    if (node.kind === 'group') return node.id === WORKTREES_GROUP_ID ? 'worktree' : node.remote ? 'cloud' : 'device-desktop';
    if (node.kind === 'folder') return 'folder';
    if (node.kind === 'action') return node.icon;
    if (node.kind === 'worktree') {
      const w = node.worktree;
      return w.prunable ? 'warning' : w.locked ? 'lock' : w.isMain ? 'home' : 'worktree';
    }
    const b = node.branch;
    if (isCurrentLocal(b)) return 'check';
    if (b.remote) return 'cloud';
    return worktrees[b.name] ? 'worktree' : 'git-branch';
  }

  function compareWithCurrent(b: BranchEntry) {
    run('compareWithCurrent', { branch: { name: b.name, ...(b.remote ? { remote: b.remote } : {}) } });
  }

  const compareLineStats = $derived(compare && compareStats?.id === compare.id ? compareStats.stats : null);

  onMount(() => {
    function onMessage(msg: HostMessage) {
      if (!msg || typeof msg.type !== 'string') return;
      switch (msg.type) {
        case 'branches':
          branches = msg.payload.branches ?? [];
          remotes = msg.payload.remotes ?? [];
          worktrees = msg.payload.worktrees ?? {};
          worktreeList = msg.payload.worktreeList ?? [];
          hereWorktree = msg.payload.hereWorktree;
          tags = msg.payload.tags ?? [];
          loadError = msg.payload.error ?? null;
          loaded = true;
          break;
        case 'laneColors':
          laneColors = msg.payload.colors ?? {};
          break;
        case 'branchCreators':
          branchCreatorStore.set(msg.payload.creators ?? {});
          break;
        case 'setAvatarMode':
          avatarStore.setMode(msg.payload.mode);
          break;
        case 'avatarData':
          for (const { email, dataUri } of msg.payload.avatars) avatarStore.receive(email, dataUri, msg.payload.mode);
          break;
        case 'pickCompare':
          if (!compare) openComparePicker(msg.payload.base);
          break;
        case 'compare':
          if (msg.payload) comparePick = null;
          if (msg.payload?.id !== compare?.id) compareSelected = null;
          if (!!msg.payload !== !!compare) menu = null;
          compare = msg.payload;
          break;
        case 'compareLineStats':
          compareStats = msg.payload;
          break;
        case 'compareActiveDiff':
          if (compare && msg.payload?.id === compare.id && msg.payload.path) compareSelected = msg.payload.path;
          break;
        case 'setTreeSettings':
          uiStore.treeIndent = msg.payload.indent;
          uiStore.treeIndentGuides = msg.payload.renderIndentGuides;
          break;
        case 'setFileIconTheme':
          fileIconStore.set(msg.payload.theme, msg.payload.kind);
          break;
      }
    }
    const offMessages = onAnyMessage(onMessage);
    vscode.postMessage({ type: 'ready' });
    return offMessages;
  });
</script>

<svelte:window onkeydown={onWindowKeydown} />

<!-- No VS Code Cut/Copy/Paste menu on the empty space; rows open their own. -->
<div class="branches-app" role="presentation" oncontextmenu={(e) => e.preventDefault()}>
  {#if compare}
    <div class="compare-header">
      <button class="back-row" onclick={backToBranches} use:tooltip={t('branches.backToBranches')} aria-label="{t('branches.backToBranches')}: {compare.title}">
        <i class="codicon codicon-arrow-left"></i>
        <span class="compare-title">{compare.title}</span>
      </button>
      <button
        class="icon-btn"
        onclick={() => vscode.postMessage({ type: 'setCompareViewMode', payload: { mode: compare?.viewMode === 'list' ? 'tree' : 'list' } })}
        use:tooltip={compare.viewMode === 'list' ? t('details.viewAsTree') : t('details.viewAsList')}
        aria-label={compare.viewMode === 'list' ? t('details.viewAsTree') : t('details.viewAsList')}
      >
        <i class="codicon" class:codicon-list-tree={compare.viewMode === 'list'} class:codicon-list-flat={compare.viewMode !== 'list'}></i>
      </button>
    </div>
    {#if compare.error}
      <div class="message error">{compare.error}</div>
    {:else if compare.files === null}
      <div class="message">{t('branches.comparing')}</div>
    {:else if compare.files.length === 0}
      <div class="message">{t('branches.noDifferences')}</div>
    {:else}
      <FileTreeList
        files={compare.files}
        mode={compare.viewMode}
        lineStats={compareLineStats}
        bind:selectedPath={compareSelected}
        resetKey={compare.id}
        label={t('branches.compareFiles')}
        onOpen={openCompareDiff}
        onOpenFile={openCompareFile}
        onFileContextMenu={(f, at) => showMenu(fileMenu(f), at)}
      />
    {/if}
  {:else if loadError}
    <div class="message error">{loadError}</div>
  {:else if !loaded}
    <div class="message">{t('branches.loading')}</div>
  {:else}
    <VirtualRows
      bind:this={list}
      items={rows}
      key={(r: BranchRow) => r.node.id}
      label={t('branches.label')}
      {activeId}
      onkeydown={onKeydown}
    >
      {#snippet row(r: BranchRow, index: number)}
        {@const node = r.node}
        {@const desc = sub(node)}
        {@const color = iconColor(node)}
        {@const tip = rowTooltip(node)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          id="branch-row-{index}"
          class="branch-row"
          class:group={node.kind === 'group'}
          class:selected={selectedId === node.id}
          class:focused={focusIndex === index}
          class:action={node.kind === 'action'}
          class:current={(node.kind === 'branch' && node.branch.current && !node.branch.remote) || (node.kind === 'worktree' && node.here)}
          role="treeitem"
          tabindex="-1"
          aria-selected={selectedId === node.id}
          aria-level={r.depth + 1}
          aria-expanded={isContainer(node) ? isOpen(node) : undefined}
          data-id={node.id}
          style="padding-left: {4 + r.depth * uiStore.treeIndent}px;"
          onclick={(e) => onRowClick(e, index)}
          oncontextmenu={(e) => onRowContextMenu(e, index)}
          use:tooltip={tip}
        >
          {#if isContainer(node)}
            <i class="codicon twistie" class:codicon-chevron-down={isOpen(node)} class:codicon-chevron-right={!isOpen(node)}></i>
          {:else}
            <span class="twistie"></span>
          {/if}
          <i class="codicon codicon-{icon(node)} row-icon" style={color ? `color: ${color};` : undefined}></i>
          <span class="label">{node.label}</span>
          {#if node.kind === 'branch' || node.kind === 'worktree'}<span class="description">{desc}</span>{/if}
          {#if node.kind === 'branch' && !node.branch.remote}
            {#if node.branch.ahead > 0}<span class="count ahead">↑{node.branch.ahead}</span>{/if}
            {#if node.branch.behind > 0}<span class="count behind">↓{node.branch.behind}</span>{/if}
            {#if node.branch.upstreamGone}<UpstreamGone upstream={node.branch.upstream} />{/if}
          {/if}
          {#if node.kind === 'branch' && currentBranch && !isCurrentLocal(node.branch)}
            {@const b = node.branch}
            {@const compareTip = t('scope.compare', { ref: branchLabel(b), current: currentBranch })}
            <button
              class="row-action"
              tabindex="-1"
              aria-label={compareTip}
              use:tooltip={compareTip}
              onclick={(e) => { e.stopPropagation(); compareWithCurrent(b); }}
            >
              <i class="codicon codicon-git-compare"></i>
            </button>
          {/if}
          {#if node.kind === 'worktree' && canOpen(node)}
            {@const wtNode = node}
            <button
              class="row-action"
              tabindex="-1"
              aria-label={t('worktree.openInNewWindow')}
              use:tooltip={t('worktree.openInNewWindow')}
              onclick={(e) => { e.stopPropagation(); openWorktree(wtNode); }}
              ondblclick={(e) => e.stopPropagation()}
            >
              <i class="codicon codicon-empty-window"></i>
            </button>
          {/if}
          {#if node.kind === 'group' && node.remote}
            <button
              class="row-action"
              tabindex="-1"
              aria-label={t('branches.openInBrowser')}
              use:tooltip={t('branches.openInBrowser')}
              onclick={(e) => { e.stopPropagation(); vscode.postMessage({ type: 'openRemoteInBrowser', payload: { name: node.remote!.name } }); }}
            >
              <i class="codicon codicon-link-external"></i>
            </button>
          {/if}
          <!-- Last, so the pictures line up at the right edge whatever comes before (counts, buttons). -->
          {#if node.kind === 'branch'}
            {@const creator = branchCreatorStore.of(node.branch)}
            {#if creator}<BranchAuthor {creator} />{/if}
          {/if}
        </div>
      {/snippet}
    </VirtualRows>
    {#if groups.length === 1 && groups[0].kind === 'group' && groups[0].children.length === 0}
      <div class="message">{t('branches.empty')}</div>
    {/if}
  {/if}
</div>

{#if comparePick}
  {@const base = comparePick.base}
  {#key base}
    <RefPicker
      build={compareItems}
      placement="top: 4px; left: 4px; right: 4px; max-height: calc(100% - 8px);"
      label={t('compare.pickerTitle', { base })}
      title={t('compare.pickerTitle', { base })}
      placeholder={t('compare.pickerFilter')}
      hint={() => t('compare.pickerHint')}
      emptyText={(text) => (text ? t('compare.pickerTyped', { text }) : t('scope.noMatch'))}
      onPick={(item) => compareWith(item.label)}
      onSubmitText={compareWith}
      onToggleGroup={(key, collapsed) => uiPrefs.setPickerGroupCollapsed(key, collapsed)}
      onClose={closeComparePicker}
    />
  {/key}
{/if}

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} compact onClose={() => { menu = null; }} />
{/if}

<style>
  :global(html), :global(body) {
    height: 100%;
    margin: 0;
    padding: 0;
    overflow: hidden;
  }

  :global(body) {
    color: var(--vscode-foreground);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    background: transparent;
  }

  :global(#app) {
    height: 100%;
    /* The compare picker is placed over the view. */
    position: relative;
  }

  .branches-app {
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .branches-app > :global(.virtual-rows) {
    flex: 1;
    min-height: 0;
  }

  /* Like the commit files' header in the sidebar graph. */
  .compare-header {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 2px 4px;
    border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, var(--vscode-panel-border, rgba(128, 128, 128, 0.35)));
    flex-shrink: 0;
  }

  .back-row {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 22px;
    padding: 0 4px;
    border: none;
    border-radius: 4px;
    background: none;
    color: inherit;
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }

  .back-row .codicon {
    flex-shrink: 0;
  }

  .compare-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .icon-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: none;
    color: inherit;
    cursor: pointer;
  }

  .back-row:hover,
  .icon-btn:hover {
    background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1));
  }

  .back-row:focus-visible,
  .icon-btn:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, #007fd4);
    outline-offset: -1px;
  }

  .message {
    padding: 8px 12px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }

  .message.error {
    color: var(--vscode-errorForeground, #f48771);
    white-space: pre-wrap;
  }

  /* VS Code's tree rows: 22px, twistie, icon, label, muted description. */
  .branch-row {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    box-sizing: border-box;
    padding-right: 8px;
    cursor: pointer;
    white-space: nowrap;
  }

  .branch-row:hover {
    background: var(--vscode-list-hoverBackground);
  }

  .branch-row.selected {
    background: var(--vscode-list-inactiveSelectionBackground);
    color: var(--vscode-list-inactiveSelectionForeground, inherit);
  }

  :global(.virtual-rows:focus) .branch-row.selected {
    background: var(--vscode-list-activeSelectionBackground);
    color: var(--vscode-list-activeSelectionForeground, inherit);
  }

  :global(.virtual-rows:focus) .branch-row.focused {
    outline: 1px solid var(--vscode-list-focusOutline, var(--vscode-focusBorder));
    outline-offset: -1px;
  }

  .twistie {
    width: 16px;
    flex-shrink: 0;
    display: inline-flex;
    justify-content: center;
  }

  .row-icon {
    flex-shrink: 0;
  }

  .label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .group .label {
    font-weight: 600;
  }

  .branch-row.current .label {
    font-weight: 600;
  }

  /* Add Worktree / Prune: muted, like the picker's action rows. */
  .branch-row.action {
    color: var(--vscode-descriptionForeground);
  }

  /* As in the sidebar graph's branch picker: muted sub text filling the row, then the counts. */
  .description {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-left: 2px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }

  .count {
    flex-shrink: 0;
    font-size: 11px;
    font-weight: 600;
  }

  .count.ahead {
    color: var(--graph-outgoing, #e8a33d);
  }

  .count.behind {
    color: var(--graph-incoming, #75beff);
  }

  .branch-row.selected .description {
    color: inherit;
    opacity: 0.8;
  }

  .row-action {
    margin-left: auto;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: none;
    color: inherit;
    cursor: pointer;
    visibility: hidden;
  }

  .branch-row:hover .row-action,
  .branch-row.selected .row-action {
    visibility: visible;
  }

  .row-action:hover {
    background: var(--vscode-toolbar-hoverBackground);
  }
</style>
