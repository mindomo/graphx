<script module lang="ts">
  export interface ChangedFile { path: string; status: string; oldPath?: string }
</script>

<script lang="ts">
  /**
   * The sidebar graph's file list: what a double-clicked commit changed, shown
   * in place of the graph until Back (or Escape), optionally under the commit's
   * message and details (a remembered toggle). A file opens in VS Code's
   * diff editor; deliberately no in-webview diff, so the sidebar bundle stays
   * free of Shiki.
   */
  import { tick, untrack } from 'svelte';
  import { getVsCodeApi } from '../../lib/vscode-api';
  import { commitStore } from '../../lib/stores/commits.svelte';
  import { uiStore } from '../../lib/stores/ui.svelte';
  import { uiPrefs } from '../../lib/stores/uiPrefs.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { buildFileTree, statusColor, type FileTreeNode } from '../../lib/utils/fileTree';
  import { toFlatFileList } from '../../lib/utils/fileList';
  import { tooltip } from '../../lib/actions/tooltip';
  import { dateFormatStore } from '../../lib/stores/date-format.svelte';
  import { avatarStore } from '../../lib/stores/avatars.svelte';
  import { displayName } from '../../lib/utils/github-login';
  import type { Commit } from '../../lib/types';
  import FileIcon from '../common/FileIcon.svelte';
  import LinkifiedText from '../common/LinkifiedText.svelte';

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

  // A commit outside the loaded graph (e.g. from the Compare view) is fetched.
  let fetched = $state<Commit | null>(null);
  const commit = $derived(commitStore.getCommit(hash) ?? (fetched?.hash === hash ? fetched : undefined));
  $effect(() => {
    if (commitStore.getCommit(hash) || fetched?.hash === hash) return;
    const want = hash;
    const onMessage = (e: MessageEvent) => {
      const c = e.data?.type === 'commitData' ? (e.data.payload?.commit as Commit | undefined) : undefined;
      if (c && c.hash.startsWith(want)) fetched = c;
    };
    window.addEventListener('message', onMessage);
    vscode.postMessage({ type: 'getCommitData', payload: { hash: want } });
    return () => window.removeEventListener('message', onMessage);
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

  // Folders start expanded, like the native trees; only collapsed ones are tracked.
  let collapsed = $state<Set<string>>(new Set());
  $effect(() => { void hash; collapsed = new Set(); selectedPath = null; });

  // The file whose diff is open: set on click, and followed from the active
  // diff editor (Next/Previous Change, switching tabs).
  let selectedPath = $state<string | null>(null);
  let bodyEl = $state<HTMLElement | null>(null);
  const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

  $effect(() => {
    const diff = activeDiff;
    const list = files;
    if (!diff || !list || diff.ref === null) return;
    // A deleted file's right side is the empty tree.
    if (diff.ref !== EMPTY_TREE && !(diff.ref.length >= 7 && hash.startsWith(diff.ref))) return;
    const match = list.find(f => f.path.toLowerCase() === diff.path);
    if (match) untrack(() => select(match.path));
  });

  function select(path: string) {
    selectedPath = path;
    // Reveal it: open its folders, then scroll it into view.
    const hiding = [...collapsed].filter(dir => path.startsWith(`${dir}/`));
    if (hiding.length) collapsed = new Set([...collapsed].filter(dir => !hiding.includes(dir)));
    void tick().then(() => {
      bodyEl?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView?.({ block: 'nearest' });
    });
  }

  interface Row { key: string; depth: number; node: FileTreeNode; dir?: string }

  const rows = $derived.by((): Row[] => {
    const list = files ?? [];
    if (isList) {
      return toFlatFileList(list, uiPrefs.fileSortKey).map(f => ({
        key: f.path,
        depth: 0,
        dir: f.dir,
        node: { name: f.name, path: f.path, children: [], isFile: true, status: f.status, oldPath: list.find(x => x.path === f.path)?.oldPath },
      }));
    }
    const out: Row[] = [];
    const walk = (nodes: FileTreeNode[], depth: number) => {
      for (const node of nodes) {
        out.push({ key: `${node.isFile ? 'f' : 'd'}:${node.path}`, depth, node });
        if (!node.isFile && !collapsed.has(node.path)) walk(node.children, depth + 1);
      }
    };
    walk(buildFileTree(list), 0);
    return out;
  });

  function toggleDir(path: string) {
    const next = new Set(collapsed);
    if (next.has(path)) next.delete(path); else next.add(path);
    collapsed = next;
  }

  function openDiff(node: FileTreeNode) {
    select(node.path);
    vscode.postMessage({ type: 'openDiff', payload: { file: node.path, commitHash: hash, ...(node.oldPath ? { oldPath: node.oldPath } : {}) } });
  }

  function openFile(node: FileTreeNode) {
    vscode.postMessage({ type: 'openFile', payload: { file: node.path, ref: hash } });
  }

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
      {#if commit.body.trim()}
        <div class="info-body"><LinkifiedText text={commit.body.trim()} /></div>
      {/if}
      <div class="info-person">
        {#if avatarStore.enabled}<img class="info-avatar" src={avatarStore.url(commit.author.email)} alt="" />{/if}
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

  <div class="files-body" role="tree" aria-label={t('details.files')} bind:this={bodyEl}>
    {#if error}
      <div class="files-message error">{error}</div>
    {:else if files === null}
      <div class="files-message">{t('common.loading')}</div>
    {:else if files.length === 0}
      <div class="files-message">{t('sidebar.noFiles')}</div>
    {:else}
      {#each rows as row (row.key)}
        {@const node = row.node}
        {#if node.isFile}
          <div class="file-row" class:selected={selectedPath === node.path} data-path={node.path} role="treeitem" aria-selected={selectedPath === node.path} style="padding-left: {8 + row.depth * uiStore.treeIndent + (isList ? 0 : 16)}px;">
            <button class="row-main" onclick={() => openDiff(node)} use:tooltip={node.oldPath ? `${node.oldPath} → ${node.path}` : node.path}>
              <FileIcon path={node.path} />
              <span class="file-name" class:deleted={node.status === 'D'}>{node.name}</span>
              {#if row.dir}<span class="file-dir">{row.dir}</span>{/if}
            </button>
            {#if node.status !== 'D'}
              <button class="icon-btn row-action" onclick={() => openFile(node)} use:tooltip={t('sidebar.openFile')} aria-label={t('sidebar.openFile')}>
                <i class="codicon codicon-go-to-file"></i>
              </button>
            {/if}
            <span class="file-status" style="color: {statusColor(node.status)}" use:tooltip={statusLabel(node.status)}>{node.status}</span>
          </div>
        {:else}
          {@const open = !collapsed.has(node.path)}
          <div class="file-row" role="treeitem" aria-selected="false" aria-expanded={open} style="padding-left: {8 + row.depth * uiStore.treeIndent}px;">
            <button class="row-main" onclick={() => toggleDir(node.path)}>
              <i class="codicon chevron" class:codicon-chevron-down={open} class:codicon-chevron-right={!open}></i>
              <FileIcon path={node.path} folder expanded={open} />
              <span class="file-name">{node.name}</span>
            </button>
          </div>
        {/if}
      {/each}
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

  .icon-btn:focus-visible, .row-main:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, #007fd4);
    outline-offset: -1px;
  }

  .files-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 2px 0;
  }

  .files-message {
    padding: 8px 12px;
    font-size: 12px;
    color: var(--text-secondary, var(--vscode-descriptionForeground));
  }

  .files-message.error { color: var(--vscode-errorForeground, #f48771); white-space: pre-wrap; }

  .file-row {
    display: flex;
    align-items: center;
    height: 22px;
    padding-right: 8px;
    font-size: 13px;
  }

  .file-row.selected {
    background: var(--vscode-list-inactiveSelectionBackground, rgba(255, 255, 255, 0.1));
    color: var(--vscode-list-inactiveSelectionForeground, inherit);
  }

  .files-panel:focus-within .file-row.selected {
    background: var(--vscode-list-activeSelectionBackground, #04395e);
    color: var(--vscode-list-activeSelectionForeground, inherit);
  }

  .file-row:hover {
    background: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.05));
  }

  .row-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    background: none;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    padding: 0;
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

  .row-action { visibility: hidden; }
  .file-row:hover .row-action, .row-action:focus-visible { visibility: visible; }

  .file-status {
    flex-shrink: 0;
    width: 14px;
    text-align: center;
    font-size: 12px;
    font-weight: 600;
  }
</style>
