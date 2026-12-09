<script module lang="ts">
  import { onMessage } from '../../lib/host';
  export type { ChangedFile } from './FileTreeList.svelte';
</script>

<script lang="ts">
  /**
   * The sidebar graph's file list: what a double-clicked commit changed, shown
   * in place of the graph until Back (or Escape), optionally under the commit's
   * message and details (a remembered toggle). A file opens in VS Code's
   * diff editor; deliberately no in-webview diff, so the sidebar bundle stays
   * free of Shiki.
   */
  import { untrack } from 'svelte';
  import { getVsCodeApi } from '../../lib/vscode-api';
  import { commitStore } from '../../lib/stores/commits.svelte';
  import { uiPrefs } from '../../lib/stores/uiPrefs.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';
  import { dateFormatStore } from '../../lib/stores/date-format.svelte';
  import { avatarStore } from '../../lib/stores/avatars.svelte';
  import Avatar from '../common/Avatar.svelte';
  import { commitStatsStore } from '../../lib/stores/commit-stats.svelte';
  import { displayName } from '../../lib/utils/github-login';
  import type { Commit } from '../../lib/types';
  import LinkifiedText from '../common/LinkifiedText.svelte';
  import { bodyStore } from '../../lib/stores/bodies.svelte';
  import FileTreeList, { type ChangedFile } from './FileTreeList.svelte';

  let { hash, files, error = null, activeDiff = null, onBack }: {
    hash: string;
    /** null while loading. */
    files: ChangedFile[] | null;
    error?: string | null;
    /** The file the active diff editor shows (from the extension): selected when it is one of these. */
    activeDiff?: { path: string; ref: string | null } | null;
    onBack: () => void;
  } = $props();

  const vscode = getVsCodeApi();

  // A commit outside the loaded graph is fetched.
  let fetched = $state<Commit | null>(null);
  const commit = $derived(commitStore.getCommit(hash) ?? (fetched?.hash === hash ? fetched : undefined));
  $effect(() => {
    if (commitStore.getCommit(hash) || fetched?.hash === hash) return;
    const want = hash;
    const off = onMessage('commitData', msg => {
      if (msg.payload.commit.hash.startsWith(want)) fetched = msg.payload.commit;
    });
    vscode.postMessage({ type: 'getCommitData', payload: { hash: want } });
    return off;
  });

  // The graph's commits come without their body: fetched when shown.
  $effect(() => {
    if (commit) bodyStore.load([commit]).catch(() => {});
  });

  // Message and details above the list; the choice is kept in the webview state.
  function readShowInfo(): boolean {
    const s = vscode.getState() as { filesPanel?: { showInfo?: boolean } } | undefined;
    return s?.filesPanel?.showInfo ?? true;
  }
  let showInfo = $state(readShowInfo());
  function toggleInfo() {
    showInfo = !showInfo;
    const s = (vscode.getState() as Record<string, unknown> | undefined) ?? {};
    vscode.setState({ ...s, filesPanel: { ...(s.filesPanel as object ?? {}), showInfo } });
  }

  const sameCommitter = $derived(!!commit && commit.committer.email === commit.author.email && commit.committer.name === commit.author.name);
  const refNames = $derived(commit ? commit.refs.filter(r => r.type !== 'stash' && r.type !== 'working-dir').map(r => (r.type === 'remote-branch' ? `${r.remote}/${r.name}` : r.name)) : []);

  const isList = $derived(uiPrefs.fileViewMode === 'list');

  // The file whose diff is open: set on click, and followed from the active
  // diff editor (Next/Previous Change, switching tabs).
  let selectedPath = $state<string | null>(null);
  $effect(() => { void hash; untrack(() => { selectedPath = null; }); });
  const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

  $effect(() => {
    const diff = activeDiff;
    const list = files;
    if (!diff || !list || diff.ref === null) return;
    // A deleted file's right side is the empty tree.
    if (diff.ref !== EMPTY_TREE && !(diff.ref.length >= 7 && hash.startsWith(diff.ref))) return;
    const match = list.find(f => f.path.toLowerCase() === diff.path);
    if (match) untrack(() => { selectedPath = match.path; });
  });

  // Lines added/removed per file, asked for once the list is in.
  const lineStats = $derived(files?.length ? commitStatsStore.files(hash) : undefined);

  function openDiff(file: ChangedFile) {
    vscode.postMessage({ type: 'openDiff', payload: { file: file.path, commitHash: hash, ...(file.oldPath ? { oldPath: file.oldPath } : {}) } });
  }

  function openFile(file: ChangedFile) {
    vscode.postMessage({ type: 'openFile', payload: { file: file.path, ref: hash } });
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      onBack();
    }
  }

  let backButton = $state<HTMLButtonElement | null>(null);
  // Keyboard users land on Back, so Enter/Escape both lead out again.
  $effect(() => { backButton?.focus(); });
</script>

<svelte:window onkeydown={onKeydown} />

<div class="files-panel">
  <div class="files-header">
    <button class="icon-btn" bind:this={backButton} onclick={onBack} use:tooltip={t('sidebar.backToGraph')} aria-label={t('sidebar.backToGraph')}>
      <i class="codicon codicon-arrow-left"></i>
    </button>
    <div class="commit-title">
      <span class="commit-subject">{commit?.subject ?? ''}</span>
    </div>
    <button
      class="icon-btn"
      class:active={showInfo}
      onclick={toggleInfo}
      use:tooltip={showInfo ? t('sidebar.hideCommitInfo') : t('sidebar.showCommitInfo')}
      aria-label={showInfo ? t('sidebar.hideCommitInfo') : t('sidebar.showCommitInfo')}
      aria-pressed={showInfo}
    >
      <i class="codicon codicon-info"></i>
    </button>
    <button
      class="icon-btn"
      onclick={() => uiPrefs.setFileViewMode(isList ? 'tree' : 'list')}
      use:tooltip={isList ? t('details.viewAsTree') : t('details.viewAsList')}
      aria-label={isList ? t('details.viewAsTree') : t('details.viewAsList')}
    >
      <i class="codicon" class:codicon-list-tree={isList} class:codicon-list-flat={!isList}></i>
    </button>
  </div>

  {#if showInfo && commit}
    <div class="commit-info">
      <div class="info-subject"><LinkifiedText text={commit.subject} /></div>
      {#if (bodyStore.of(commit) ?? '').trim()}
        <div class="info-body"><LinkifiedText text={(bodyStore.of(commit) ?? '').trim()} /></div>
      {/if}
      <div class="info-person">
        {#if avatarStore.enabled}<span class="info-avatar"><Avatar email={commit.author.email} name={commit.author.name} /></span>{/if}
        <div class="info-person-text">
          <div class="info-name" use:tooltip={commit.author.email}>{displayName(commit.author.name, commit.author.email)}</div>
          <div class="info-meta">{dateFormatStore.age(commit.author.date)}</div>
        </div>
      </div>
      {#if !sameCommitter}
        <div class="info-row"><span class="info-label">{t('details.committer')}</span><span class="info-value" use:tooltip={commit.committer.email}>{displayName(commit.committer.name, commit.committer.email)}</span></div>
      {/if}
      {#if refNames.length}
        <div class="info-row"><span class="info-label">{t('details.refs')}</span><span class="info-value">{refNames.join(', ')}</span></div>
      {/if}
    </div>
  {/if}

  <div class="files-body">
    {#if error}
      <div class="files-message error">{error}</div>
    {:else if files === null}
      <div class="files-message">{t('common.loading')}</div>
    {:else if files.length === 0}
      <div class="files-message">{t('sidebar.noFiles')}</div>
    {:else}
      <FileTreeList
        {files}
        mode={isList ? 'list' : 'tree'}
        sortKey={uiPrefs.fileSortKey}
        {lineStats}
        bind:selectedPath
        resetKey={hash}
        onOpen={openDiff}
        onOpenFile={openFile}
      />
    {/if}
  </div>
</div>

<style>
  .files-panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }

  .files-header {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 2px 4px;
    border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, var(--vscode-panel-border, rgba(128, 128, 128, 0.35)));
    flex-shrink: 0;
  }

  .commit-title {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 6px;
    font-size: 12px;
    overflow: hidden;
    white-space: nowrap;
  }

  .commit-subject {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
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

  .icon-btn.active {
    background: var(--vscode-inputOption-activeBackground, rgba(0, 127, 212, 0.25));
    color: var(--vscode-inputOption-activeForeground, inherit);
  }

  .commit-info {
    flex-shrink: 0;
    max-height: 120px;
    overflow-y: auto;
    padding: 6px 10px 8px;
    font-size: 12px;
    border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, var(--vscode-panel-border, rgba(128, 128, 128, 0.35)));
  }

  .info-subject {
    font-weight: 600;
    font-size: 13px;
    word-break: break-word;
  }

  .info-body {
    margin-top: 4px;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--vscode-foreground);
    opacity: 0.9;
  }

  .info-person {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 8px 0 4px;
  }

  .info-avatar {
    display: inline-block;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .info-person-text { min-width: 0; }

  .info-name, .info-meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .info-meta, .info-label {
    color: var(--text-secondary, var(--vscode-descriptionForeground));
  }

  .info-row {
    display: flex;
    gap: 8px;
    align-items: baseline;
    line-height: 18px;
  }

  .info-label { flex-shrink: 0; min-width: 60px; }

  .info-value {
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    word-break: break-word;
  }


  .icon-btn:hover {
    background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1));
  }

  .icon-btn:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, #007fd4);
    outline-offset: -1px;
  }

  .files-body {
    flex: 1;
    min-height: 0;
    padding: 2px 0;
  }

  .files-message {
    padding: 8px 12px;
    font-size: 12px;
    color: var(--text-secondary, var(--vscode-descriptionForeground));
  }

  .files-message.error { color: var(--vscode-errorForeground, #f48771); white-space: pre-wrap; }
</style>
