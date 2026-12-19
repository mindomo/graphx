<script lang="ts">
  /**
   * The graph view in the Source Control panel: graph, message, author picture and short age.
   * The scope bar above it picks what it shows (the checked-out branch and its
   * upstream by default, every branch, or one branch or tag) and compares a
   * branch with the current one (the files at the top of the graph). Clicking a
   * commit opens its changed files under its row (× or Escape closes them), and
   * the commit menu offers the full editor graph for details. The scope bar's
   * search button (or Ctrl+F) puts the search field in its place until the
   * search ends; the graph then shows only the matching commits. Deliberately free
   * of the details panel, so this bundle carries no Shiki/diff viewer and opens quickly.
   */
  import { onMount, tick } from 'svelte';
  import { getVsCodeApi } from './lib/vscode-api';
  import { commitStore } from './lib/stores/commits.svelte';
  import { uiStore } from './lib/stores/ui.svelte';
  import { signatureStore } from './lib/stores/signatures.svelte';
  import { modalStore } from './lib/stores/modals.svelte';
  import { dateFormatStore } from './lib/stores/date-format.svelte';
  import { t } from './lib/i18n/index.svelte';
  import { shortHash } from './lib/utils/hash-abbrev.svelte';
  import { applySettingsMessage } from './lib/settings-messages';
  import { uiPrefs } from './lib/stores/uiPrefs.svelte';
  import { fileIconStore } from './lib/stores/fileIcons.svelte';
  import CommitGraph from './components/graph/CommitGraph.svelte';
  import ScopeBar from './components/sidebar/ScopeBar.svelte';
  import SidebarSearch from './components/sidebar/SidebarSearch.svelte';
  import IncomingBar from './components/sidebar/IncomingBar.svelte';
  import AuthorFilterBar from './components/graph/AuthorFilterBar.svelte';
  import InlineFiles from './components/sidebar/InlineFiles.svelte';
  import CommitSummary from './components/sidebar/CommitSummary.svelte';
  import PanelIcon from './components/sidebar/PanelIcon.svelte';
  import { groupedPath, type ChangedFile, type FileGroup } from './components/sidebar/FileTreeList.svelte';
  import { commitStatsStore, type FileLineStats } from './lib/stores/commit-stats.svelte';
  import { branchStore } from './lib/stores/branches.svelte';
  import { tooltip } from './lib/actions/tooltip';
  import SharedModals from './components/layout/SharedModals.svelte';
  import { onAnyMessage, request, type HostMessage } from './lib/host';
  import type { CommitGraphData } from './lib/types';
  import { graphColorsStore } from './lib/stores/graph-colors.svelte';
  import { refLaneColors } from './lib/graph/lane-colors';

  const vscode = getVsCodeApi();

  // The Branches view colours its rows like the picker: with this graph's lane colours.
  // An author's list has no lanes, and an empty log is only loading: keep the last ones.
  let sentLaneColors = '';
  $effect(() => {
    if (commitStore.authorFilter || commitStore.commits.length === 0) return;
    const colors = refLaneColors(commitStore.commits, commitStore.dots, graphColorsStore.palette);
    const json = JSON.stringify(colors);
    if (json === sentLaneColors) return;
    sentLaneColors = json;
    vscode.postMessage({ type: 'laneColors', payload: { colors } });
  });

  // The commit whose files show under its row; null: none. Working Changes (UNCOMMITTED) has
  // its files in two groups, staged and not, as in Source Control.
  let filesView = $state<{ hash: string; files: ChangedFile[] | null; error: string | null; groups?: FileGroup[] } | null>(null);
  const WORKING = 'UNCOMMITTED';
  let filesHeight = $state(0);
  let filesSelected = $state<string | null>(null);
  // The files cover the whole graph (Maximize) instead of sitting under the row.
  let filesMax = $state(false);
  // The file the active diff editor shows; the file list selects it.
  let activeDiff = $state<{ path: string; ref: string | null } | null>(null);
  const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

  function showFiles(hash: string) {
    if (filesView?.hash === hash) return;
    filesView = { hash, files: null, error: null };
    filesSelected = null;
    filesMax = false;
    if (hash === WORKING) {
      workingStats = undefined;
      vscode.postMessage({ type: 'getUncommittedDiff' });
    }
    else vscode.postMessage({ type: 'getCommitDiff', payload: { hash } });
  }

  /** Working Changes' lists as the extension sends them: Staged Changes, then Changes. */
  function workingGroups(staged: ChangedFile[], unstaged: ChangedFile[]): { files: ChangedFile[]; groups: FileGroup[] } {
    const seen = new Set<string>();
    const files = [...staged, ...unstaged].filter(f => !seen.has(f.path) && seen.add(f.path));
    return {
      files,
      groups: [
        { id: 'staged', label: t('inlineFiles.staged'), files: staged },
        { id: 'unstaged', label: t('inlineFiles.unstaged'), files: unstaged },
      ],
    };
  }

  // Working Changes' line counts, keyed by groupedPath; only the latest answer applies.
  let workingStats = $state.raw<FileLineStats | undefined>(undefined);
  let workingStatsAsk = 0;

  async function loadWorkingStats(unstaged: ChangedFile[]) {
    const ask = ++workingStatsAsk;
    try {
      const stats = await request('workingLineStats', { untracked: unstaged.filter(f => f.status === 'U').map(f => f.path) });
      if (ask !== workingStatsAsk || filesView?.hash !== WORKING) return;
      const out: FileLineStats = {};
      for (const [group, byPath] of [['staged', stats.staged], ['unstaged', stats.unstaged]] as const) {
        for (const [path, stat] of Object.entries(byPath)) out[groupedPath(group, path)] = stat;
      }
      workingStats = out;
    } catch {
      // No counts: the rows show without them.
    }
  }

  /** Open Working Changes follow the working tree: asked again after a save or a refresh (the old list stays until then). */
  function refreshWorkingFiles() {
    if (filesView?.hash === WORKING) vscode.postMessage({ type: 'getUncommittedDiff' });
  }

  /** A click on a commit: its files open, or close when they are open. */
  function toggleFiles(hash: string) {
    if (filesView?.hash === hash) closeFiles();
    else showFiles(hash);
  }

  function closeFiles() {
    const hash = filesView?.hash;
    filesView = null;
    filesMax = false;
    // Back on its row, so the keyboard carries on from there.
    if (hash) void tick().then(() => document.querySelector<HTMLElement>(`.commit-row[data-hash="${CSS.escape(hash)}"]`)?.focus({ preventScroll: true }));
  }

  /** Maximize / Restore: the panel moves between the commit's row and the whole graph; the toggle keeps the focus. */
  function toggleFilesMax() {
    filesMax = !filesMax;
    void tick().then(() => document.querySelector<HTMLElement>('.inline-files .max-toggle')?.focus({ preventScroll: true }));
  }

  // Follow the active diff editor: its file is selected in the open list.
  $effect(() => {
    const diff = activeDiff;
    const view = filesView;
    if (!diff || !view?.files) return;
    if (view.hash === WORKING) {
      // Against the working tree: Changes; against the index (ref ''): Staged Changes.
      const group = diff.ref === null ? 'unstaged' : diff.ref === '' ? 'staged' : null;
      const match = group && view.groups?.find(g => g.id === group)?.files.find(f => f.path.toLowerCase() === diff.path);
      if (group && match) filesSelected = groupedPath(group, match.path);
      return;
    }
    if (diff.ref === null) return;
    if (diff.ref !== EMPTY_TREE && !(diff.ref.length >= 7 && view.hash.startsWith(diff.ref))) return;
    const match = view.files.find(f => f.path.toLowerCase() === diff.path);
    if (match) filesSelected = match.path;
  });

  const filesLineStats = $derived(filesView?.files?.length ? commitStatsStore.files(filesView.hash) : undefined);

  function openCommitFile(file: ChangedFile, group?: string) {
    if (!filesView) return;
    if (filesView.hash === WORKING) {
      vscode.postMessage({ type: 'openDiff', payload: { file: file.path, staged: group === 'staged' } });
      return;
    }
    vscode.postMessage({ type: 'openDiff', payload: { file: file.path, commitHash: filesView.hash, ...(file.oldPath ? { oldPath: file.oldPath } : {}) } });
  }

  // ---- Compare with the current branch (the scope bar's ⇄) ----
  let compare = $state<{ ref: string; label: string; base: string; files: ChangedFile[] | null; error: string | null } | null>(null);
  let compareHeight = $state(0);
  let compareSelected = $state<string | null>(null);

  function startCompare(ref: string, label: string) {
    const base = branchStore.head.detached ? 'HEAD' : (branchStore.currentBranch?.name ?? 'HEAD');
    compare = { ref, label, base, files: null, error: null };
    compareSelected = null;
    vscode.postMessage({ type: 'compareCommits', payload: { ref1: base, ref2: ref } });
  }

  function openCompareFile(file: ChangedFile) {
    if (!compare) return;
    vscode.postMessage({ type: 'openDiff', payload: { file: file.path, ref1: compare.base, ref2: compare.ref, ...(file.oldPath ? { oldPath: file.oldPath } : {}) } });
  }

  // ---- Search (in the scope bar's place while open) ----
  let searching = $state(false);
  let searchFocusNonce = $state(0);
  let searchMatchedHashes = $state<Set<string> | null>(null);
  let searchNavigateHash = $state<string | null>(null);
  let searchQuery = $state('');

  function openSearch() {
    if (searching) searchFocusNonce++;
    else searching = true;
  }

  function closeSearch(refocus = true) {
    if (!searching) return;
    searching = false;
    searchMatchedHashes = null;
    searchNavigateHash = null;
    searchQuery = '';
    // Back on the button that opened it.
    if (refocus) void tick().then(() => document.querySelector<HTMLElement>('.scope-bar .search-btn')?.focus({ preventScroll: true }));
  }

  function onSearchResults(hashes: Set<string> | null, query: string) {
    searchMatchedHashes = hashes;
    searchQuery = query;
    // More matches (body matches, Load more) keep the current one.
    if (!hashes || (searchNavigateHash && !hashes.has(searchNavigateHash))) searchNavigateHash = null;
  }

  /** Ctrl+F (Cmd+F) anywhere in the view: the search, or back to its field. */
  function onWindowKeydown(e: KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f') return;
    if (modalStore.anyOpen) return;
    e.preventDefault();
    openSearch();
  }

  let remoteFilter = $state<string[]>([]);
  let revealRequest = $state<{ hash: string; nonce: number } | null>(null);
  // A reveal that arrived before the first graph load; replayed after it.
  let pendingRevealHash: string | null = null;

  function requestReveal(hash: string) {
    revealRequest = { hash, nonce: (revealRequest?.nonce ?? 0) + 1 };
  }

  // Select and scroll to a commit; one outside the loaded window is fetched
  // as a pinned slice (the logData handler finishes the jump).
  function showInGraph(hash: string) {
    if (commitStore.hiddenHashes.has(hash)) {
      commitStore.ensureVisible(hash, () => showInGraph(hash));
      return;
    }
    const commit = commitStore.getCommit(hash);
    if (commit) {
      uiStore.selectCommit(commit.hash);
      requestReveal(commit.hash);
    } else {
      vscode.postMessage({ type: 'revealCommitInGraph', payload: { hash } });
    }
  }

  function reload() {
    commitStore.setLoading(true);
    vscode.postMessage({ type: 'getLog', payload: { limit: commitStore.currentLimit || undefined } });
  }

  function clearPinned() {
    uiStore.pinnedHash = null;
    reload();
  }

  onMount(() => {
    // The sidebar never shows the details panel.
    uiStore.showBottomPanel = false;

    /** A log payload: a logData, or a logAppend applied to the shown one. */
    function onLogData(payload: CommitGraphData) {
      if (payload.remoteFilter !== undefined) remoteFilter = payload.remoteFilter;
      commitStore.setData(payload);
      if (uiStore.selectedCommitHash && !commitStore.getCommit(uiStore.selectedCommitHash)) uiStore.selectCommit(null);
      signatureStore.retryMissing();
      if (payload.pinnedHash) {
        uiStore.pinnedHash = payload.pinnedHash;
        uiStore.selectCommit(payload.pinnedHash);
        requestReveal(payload.pinnedHash);
      } else {
        uiStore.pinnedHash = null;
        if (pendingRevealHash) {
          const hash = pendingRevealHash;
          pendingRevealHash = null;
          showInGraph(hash);
        }
      }
    }

    function handleMessage(msg: HostMessage) {
      if (!msg || typeof msg.type !== 'string') return;
      switch (msg.type) {
        case 'logData':
          onLogData(msg.payload);
          refreshWorkingFiles();
          break;
        case 'logAppend': {
          const data = commitStore.appendData(msg.payload);
          if (data) onLogData(data);
          break;
        }
        case 'workingChanges':
          commitStore.setWorkingChanges(msg.payload.row);
          refreshWorkingFiles();
          break;
        case 'uncommittedDiffData':
          if (filesView?.hash === WORKING) {
            filesView = { ...filesView, ...workingGroups(msg.payload.staged, msg.payload.unstaged), error: null };
            void loadWorkingStats(msg.payload.unstaged);
          }
          break;
        case 'fullRefresh':
          remoteFilter = msg.payload.logData.remoteFilter ?? [];
          applySettingsMessage({ type: 'branchData', payload: msg.payload.branchData });
          commitStore.setData(msg.payload.logData);
          if (uiStore.selectedCommitHash && !commitStore.getCommit(uiStore.selectedCommitHash)) uiStore.selectCommit(null);
          signatureStore.retryMissing();
          uiStore.pinnedHash = null;
          break;
        case 'repoList':
          if (msg.payload.active !== uiStore.activeRepo) signatureStore.clear();
          uiStore.repos = msg.payload.repos;
          uiStore.activeRepo = msg.payload.active;
          commitStore.notGitRepo = false;
          break;
        case 'repoChanged':
          if (msg.payload?.what === 'repo') {
            uiStore.selectCommit(null);
            filesView = null;
            compare = null;
            // Its matches are another repository's commits.
            closeSearch(false);
          }
          break;
        case 'activeDiff':
          activeDiff = msg.payload;
          break;
        case 'commitDiffData':
          if (filesView && msg.payload.hash === filesView.hash) {
            filesView = { ...filesView, files: msg.payload.files ?? [], error: null };
          } else if (compare && compare.files === null && !msg.payload.hash) {
            // compareCommits answers without a hash.
            compare = { ...compare, files: msg.payload.files ?? [] };
          }
          break;
        case 'setTreeSettings':
          uiStore.treeIndent = msg.payload.indent;
          uiStore.treeIndentGuides = msg.payload.renderIndentGuides;
          break;
        case 'setFileIconTheme':
          fileIconStore.set(msg.payload.theme, msg.payload.kind);
          break;
        case 'setUiPrefs':
          uiPrefs.hydrate(msg.payload);
          break;
        case 'notGitRepo':
          commitStore.notGitRepo = true;
          commitStore.setLoading(false);
          break;
        case 'error':
          // A file list that failed to load says so in place of "Loading…".
          if (filesView && filesView.files === null && !filesView.error) filesView = { ...filesView, error: msg.payload.message };
          else if (compare && compare.files === null && !compare.error) compare = { ...compare, error: msg.payload.message };
          else uiStore.setError(msg.payload.message);
          commitStore.setLoading(false);
          modalStore.closeForSource(msg.payload.source);
          break;
        case 'operationComplete':
          if (msg.payload.operation === 'copied') {
            vscode.postMessage({ type: 'showNotification', payload: { message: t('copiedToClipboard') } });
          }
          break;
        case 'revealCommit':
          // Asked to show a commit's changes: its files, under its row.
          if (msg.payload.detailsTab === 'changes') showFiles(msg.payload.hash);
          if (commitStore.commits.length === 0) pendingRevealHash = msg.payload.hash;
          else showInGraph(msg.payload.hash);
          break;
        default:
          applySettingsMessage(msg);
      }
    }

    const offMessages = onAnyMessage(handleMessage);
    vscode.postMessage({ type: 'webviewReady' });
    commitStore.setLoading(true);
    vscode.postMessage({ type: 'getLog', payload: {} });
    vscode.postMessage({ type: 'getBranches' });
    vscode.postMessage({ type: 'getRepoList' });
    vscode.postMessage({ type: 'checkFlowStatus' });

    const stopDateClock = dateFormatStore.startClock();
    return () => {
      stopDateClock();
      offMessages();
    };
  });

  $effect(() => {
    document.documentElement.style.setProperty('--badge-bar-width', `${uiStore.badgeBarWidth}px`);
  });
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="sidebar-app">
  {#if uiStore.errorMessage}
    <div class="error-bar">
      <i class="codicon codicon-error error-icon"></i>
      <span class="error-text">{uiStore.errorMessage ?? ''}</span>
      <button class="error-dismiss" onclick={() => uiStore.setError(null)} title={t('common.dismiss')} aria-label={t('common.dismiss')}>
        <i class="codicon codicon-close"></i>
      </button>
    </div>
  {/if}
  {#if uiStore.pinnedHash}
    <div class="pinned-banner">
      <i class="codicon codicon-pin"></i>
      <span class="pinned-text">{t('graph.pinnedBanner', { hash: shortHash(uiStore.pinnedHash) })}</span>
      <button class="pinned-clear" onclick={clearPinned}>{t('graph.clearPinned')}</button>
    </div>
  {/if}
  {#if searching}
    <SidebarSearch
      onResults={onSearchResults}
      onNavigate={(hash) => { searchNavigateHash = hash; }}
      onClose={closeSearch}
      focusNonce={searchFocusNonce}
    />
  {/if}
  <!-- Kept while the search is open, so the picker's state and colours stay. -->
  <div class="scope-slot" hidden={searching}>
    <ScopeBar onJump={showInGraph} onCompare={startCompare} onSearch={openSearch} />
  </div>
  <IncomingBar onShow={showInGraph} />
  <AuthorFilterBar compact />
  {#if compare}
    {@const cmp = compare}
    <div class="compare-area" style="height: {compareHeight + 8}px;">
      <InlineFiles
        files={cmp.files}
        error={cmp.error}
        resetKey={cmp.ref}
        label={t('scope.compareTitle')}
        emptyText={t('scope.compareNone')}
        bind:selectedPath={compareSelected}
        bind:height={compareHeight}
        onOpen={openCompareFile}
        onOpenFile={(f) => vscode.postMessage({ type: 'openFile', payload: { file: f.path, ref: cmp.ref } })}
        onClose={() => { compare = null; }}
      >
        {#snippet title()}
          <span class="compare-title" use:tooltip={`${cmp.base} ⇄ ${cmp.label}`}>
            <i class="codicon codicon-git-branch"></i><span class="compare-ref">{cmp.base}</span>
            <span class="compare-sep">⇄</span>
            <span class="compare-ref">{cmp.label}</span>
          </span>
        {/snippet}
      </InlineFiles>
    </div>
  {/if}
  <div class="graph-area">
    <CommitGraph
      compact
      {searchMatchedHashes}
      {searchNavigateHash}
      {searchQuery}
      searchFilter
      {revealRequest}
      {remoteFilter}
      onCommitOpen={toggleFiles}
      onCommitClose={closeFiles}
      expandedHash={filesView?.hash ?? null}
      expandedHeight={filesHeight}
      expandedPanel={filesView && !filesMax ? commitFiles : undefined}
    />
    {#if filesView && filesMax}
      <div class="files-max">{@render commitFiles()}</div>
    {/if}
  </div>
</div>

{#snippet commitFiles()}
  {#if filesView}
    {@const view = filesView}
    {@const working = view.hash === WORKING}
    <InlineFiles
      files={view.files}
      groups={view.groups}
      error={view.error}
      lineStats={working ? workingStats : filesLineStats}
      resetKey={view.hash}
      label={working ? t('inlineFiles.workingChanges') : t('inlineFiles.commitFiles', { hash: shortHash(view.hash) })}
      emptyText={working ? t('inlineFiles.noWorkingChanges') : t('sidebar.noFiles')}
      bind:selectedPath={filesSelected}
      bind:height={filesHeight}
      maximized={filesMax}
      onToggleMaximize={toggleFilesMax}
      onOpen={openCommitFile}
      onOpenFile={(f) => vscode.postMessage({ type: 'openFile', payload: working ? { file: f.path } : { file: f.path, ref: view.hash } })}
      onClose={closeFiles}
    >
      {#snippet title()}
        {#if filesMax && working}
          <span class="max-title"><span class="max-subject">{t('inlineFiles.workingChanges')}</span></span>
        {:else if filesMax}
          {@const subject = commitStore.getCommit(view.hash)?.subject ?? ''}
          <span class="max-title" use:tooltip={subject}>
            <span class="max-hash">{shortHash(view.hash)}</span>
            <span class="max-subject">{subject}</span>
          </span>
        {/if}
      {/snippet}
      {#snippet details()}
        <!-- Who, when and the hash (the subject is on the row above); the whole message on demand. -->
        {@const commit = working ? undefined : commitStore.getCommit(view.hash)}
        {#if commit}
          <CommitSummary {commit} onOpenCommit={(hash) => { showInGraph(hash); showFiles(hash); }} />
        {/if}
      {/snippet}
      {#snippet actions()}
        {#if working}
          <!-- Staging, discarding and committing stay in Source Control. -->
          <button
            class="panel-btn"
            onclick={() => vscode.postMessage({ type: 'openScmView' })}
            use:tooltip={t('inlineFiles.openScmTip')}
            aria-label={t('inlineFiles.openScm')}
          ><PanelIcon name="link" /></button>
        {:else}
          <button
            class="panel-btn"
            onclick={() => vscode.postMessage({ type: 'openInEditorGraph', payload: { hash: view.hash } })}
            use:tooltip={t('inlineFiles.openInEditorTip')}
            aria-label={t('graph.openInEditorGraph')}
          ><PanelIcon name="link" /></button>
        {/if}
      {/snippet}
    </InlineFiles>
  {/if}
{/snippet}

<SharedModals />

<style>
  .sidebar-app {
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    overflow: hidden;
  }

  .scope-slot { display: contents; }
  .scope-slot[hidden] { display: none; }

  .graph-area {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  /* Maximized commit files: over the whole graph. */
  .files-max {
    position: absolute;
    inset: 0;
    z-index: 30;
    box-sizing: border-box;
    padding: 4px;
    background: var(--vscode-sideBar-background, var(--bg-primary, #1e1e1e));
  }

  .max-title {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    font-size: 12px;
    white-space: nowrap;
  }

  .max-hash { flex-shrink: 0; font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; color: var(--vscode-descriptionForeground); }
  .max-subject { overflow: hidden; text-overflow: ellipsis; }

  .compare-area {
    flex-shrink: 0;
    box-sizing: border-box;
    padding: 4px 4px;
  }

  .compare-title {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    overflow: hidden;
    font-size: 12px;
    white-space: nowrap;
  }

  .compare-ref { overflow: hidden; text-overflow: ellipsis; }
  .compare-sep { color: var(--vscode-descriptionForeground); }

  .panel-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    background: none;
    border: none;
    border-radius: 3px;
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
    cursor: pointer;
  }
  .panel-btn:hover { background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1)); }

  .error-bar, .pinned-banner {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px 4px 8px;
    font-size: 12px;
  }

  .error-bar {
    background: var(--vscode-inputValidation-errorBackground, #5a1d1d);
    border-bottom: 1px solid var(--vscode-inputValidation-errorBorder, #be1100);
  }

  .error-icon { color: var(--vscode-errorForeground, #f48771); flex-shrink: 0; }

  .error-text {
    flex: 1;
    min-width: 0;
    word-break: break-word;
    white-space: pre-wrap;
  }

  .pinned-banner {
    background: color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 8%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 30%, transparent);
  }

  .pinned-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .error-dismiss, .pinned-clear {
    flex-shrink: 0;
    background: none;
    border: none;
    cursor: pointer;
    color: inherit;
    padding: 2px 4px;
    border-radius: 3px;
  }

  .error-dismiss:hover, .pinned-clear:hover {
    background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1));
  }
</style>
