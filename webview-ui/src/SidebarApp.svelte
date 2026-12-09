<script lang="ts">
  /**
   * The graph view in the Source Control panel: graph, message, author avatar and short age.
   * Double-clicking a commit swaps the graph for that commit's changed files
   * (Back or Escape returns, the graph keeping its scroll position), and the
   * commit menu offers the full editor graph for details. Deliberately free of
   * the details panel, so this bundle carries no Shiki/diff viewer and opens quickly.
   */
  import { onMount } from 'svelte';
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
  import BranchFocusBar from './components/graph/BranchFocusBar.svelte';
  import CommitFilesPanel, { type ChangedFile } from './components/sidebar/CommitFilesPanel.svelte';
  import SharedModals from './components/layout/SharedModals.svelte';
  import { onAnyMessage, type HostMessage } from './lib/host';
  import type { CommitGraphData } from './lib/types';

  const vscode = getVsCodeApi();

  // The commit whose files replace the graph; null shows the graph.
  let filesView = $state<{ hash: string; files: ChangedFile[] | null; error: string | null } | null>(null);
  // The file the active diff editor shows; the file list selects it.
  let activeDiff = $state<{ path: string; ref: string | null } | null>(null);

  function showFiles(hash: string) {
    filesView = { hash, files: null, error: null };
    vscode.postMessage({ type: 'getCommitDiff', payload: { hash } });
  }

  function backToGraph() {
    const hash = filesView?.hash;
    filesView = null;
    if (hash && commitStore.getCommit(hash)) requestReveal(hash);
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
          break;
        case 'logAppend': {
          const data = commitStore.appendData(msg.payload);
          if (data) onLogData(data);
          break;
        }
        case 'workingChanges':
          commitStore.setWorkingChanges(msg.payload.row);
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
          }
          break;
        case 'activeDiff':
          activeDiff = msg.payload;
          break;
        case 'commitDiffData':
          if (filesView && msg.payload.hash === filesView.hash) {
            filesView = { ...filesView, files: msg.payload.files ?? [], error: null };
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
          // Asked to show a commit's changes: its files, in place.
          if (msg.payload.detailsTab === 'changes') showFiles(msg.payload.hash);
          else filesView = null;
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
  {#if filesView === null}<BranchFocusBar compact />{/if}
  <!-- Hidden, not unmounted, so Back returns to the same scroll position. -->
  <div class="graph-area" class:hidden={filesView !== null}>
    <CommitGraph compact {revealRequest} {remoteFilter} onCommitOpen={showFiles} />
  </div>
  {#if filesView}
    <div class="graph-area">
      <CommitFilesPanel hash={filesView.hash} files={filesView.files} error={filesView.error} {activeDiff} onBack={backToGraph} />
    </div>
  {/if}
</div>

<SharedModals />

<style>
  .sidebar-app {
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    overflow: hidden;
  }

  .graph-area {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .graph-area.hidden { display: none; }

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
