<script module lang="ts">
  /** Header row height and the most file rows shown before the list scrolls. */
  export const INLINE_HEADER_H = 22;
  export const INLINE_ROW_H = 22;
  export const INLINE_MAX_ROWS = 10;
  /** Room for "Loading…", an error or "no files". */
  export const INLINE_MESSAGE_H = 28;
</script>

<script lang="ts">
  import PanelIcon from './PanelIcon.svelte';
  /**
   * A changed-files list shown inside the sidebar graph (a clicked commit's
   * files under its row, or a branch comparison at the top): a header (the
   * caller's part, then the file count and +/− lines, the tree/list toggle,
   * the caller's buttons, Maximize/Restore when the caller offers it, and ×),
   * then the files, as tall as they are up to INLINE_MAX_ROWS rows and
   * scrolling past that. Maximized, it fills its container instead. Escape
   * inside it restores it when maximized, else closes it.
   */
  import type { Snippet } from 'svelte';
  import { uiPrefs } from '../../lib/stores/uiPrefs.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';
  import type { FileLineStats } from '../../lib/stores/commit-stats.svelte';
  import FileTreeList, { type ChangedFile, type FileGroup } from './FileTreeList.svelte';

  let {
    files,
    groups,
    error = null,
    lineStats = null,
    resetKey,
    label,
    emptyText,
    selectedPath = $bindable(null),
    height = $bindable(INLINE_HEADER_H + INLINE_MESSAGE_H),
    title,
    actions,
    maximized = false,
    onToggleMaximize,
    onOpen,
    onOpenFile,
    onClose,
  }: {
    /** null while loading. With `groups`, every file of them (the count and "no files"). */
    files: readonly ChangedFile[] | null;
    /** Shown instead of `files`, each under a row of its own (Working Changes: Staged Changes, Changes). */
    groups?: readonly FileGroup[];
    error?: string | null;
    lineStats?: FileLineStats | null;
    resetKey?: unknown;
    label: string;
    emptyText: string;
    selectedPath?: string | null;
    /** Out: the panel's height in pixels (header and list). */
    height?: number;
    /** The start of the header (a title, a Back button). */
    title?: Snippet;
    /** Buttons before ×. */
    actions?: Snippet;
    /** Filling the container (the whole graph) rather than sized to its rows. */
    maximized?: boolean;
    /** Shows the Maximize/Restore button, between the actions and ×. */
    onToggleMaximize?: () => void;
    onOpen: (file: ChangedFile, group?: string) => void;
    onOpenFile?: (file: ChangedFile, group?: string) => void;
    onClose: () => void;
  } = $props();

  let rowCount = $state(0);
  const isList = $derived(uiPrefs.fileViewMode === 'list');
  const showList = $derived(!error && files !== null && files.length > 0);
  const bodyHeight = $derived(showList ? Math.max(1, Math.min(rowCount, INLINE_MAX_ROWS)) * INLINE_ROW_H : INLINE_MESSAGE_H);
  $effect(() => { height = INLINE_HEADER_H + bodyHeight + 2; });

  const totals = $derived.by(() => {
    if (!files || !lineStats) return null;
    let add = 0, del = 0;
    // With groups the counts are keyed per group (a file staged and changed again counts both parts).
    const stats = groups ? Object.values(lineStats) : files.map(f => lineStats[f.path]);
    for (const s of stats) {
      if (s) { add += s.additions; del += s.deletions; }
    }
    return { add, del };
  });

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      if (maximized && onToggleMaximize) onToggleMaximize();
      else onClose();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape from anywhere inside closes it) -->
<div class="inline-files" class:maximized role="region" aria-label={label} style={maximized ? 'height: 100%;' : `height: ${height}px;`} onkeydown={onKeydown}>
  <div class="inline-header">
    {@render title?.()}
    {#if files}
      <span class="summary">{t('inlineFiles.count', { count: files.length })}</span>
      {#if totals}
        <span class="summary added">+{totals.add}</span>
        <span class="summary deleted">−{totals.del}</span>
      {/if}
    {/if}
    <span class="spacer"></span>
    <button
      class="icon-btn"
      onclick={() => uiPrefs.setFileViewMode(isList ? 'tree' : 'list')}
      use:tooltip={isList ? t('inlineFiles.treeTip') : t('inlineFiles.listTip')}
      aria-label={isList ? t('details.viewAsTree') : t('details.viewAsList')}
    >
      <PanelIcon name={isList ? 'tree' : 'list'} />
    </button>
    {@render actions?.()}
    {#if onToggleMaximize}
      <button
        class="icon-btn max-toggle"
        onclick={onToggleMaximize}
        use:tooltip={maximized ? t('inlineFiles.restoreTip') : t('inlineFiles.maximizeTip')}
        aria-label={maximized ? t('inlineFiles.restore') : t('inlineFiles.maximize')}
        aria-pressed={maximized}
      >
        <PanelIcon name={maximized ? 'restore' : 'maximize'} />
      </button>
    {/if}
    <button class="icon-btn" onclick={onClose} use:tooltip={t('inlineFiles.closeTip')} aria-label={t('inlineFiles.close')}>
      <PanelIcon name="close" />
    </button>
  </div>
  <div class="inline-body" style={maximized ? '' : `height: ${bodyHeight}px;`}>
    {#if error}
      <div class="message error">{error}</div>
    {:else if files === null}
      <div class="message">{t('common.loading')}</div>
    {:else if files.length === 0}
      <div class="message">{emptyText}</div>
    {:else}
      <FileTreeList
        {files}
        {groups}
        mode={isList ? 'list' : 'tree'}
        sortKey={uiPrefs.fileSortKey}
        {lineStats}
        {label}
        bind:selectedPath
        bind:rowCount
        {resetKey}
        {onOpen}
        {onOpenFile}
      />
    {/if}
  </div>
</div>

<style>
  .inline-files {
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    background: var(--vscode-sideBar-background, var(--bg-primary, #1e1e1e));
    border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.3));
    border-radius: 4px;
    overflow: hidden;
  }

  .inline-header {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 22px;
    padding: 0 4px 0 10px;
    font-size: 11px;
    border-bottom: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.2));
  }

  .summary { white-space: nowrap; color: var(--vscode-descriptionForeground); }
  .summary.added { color: var(--vscode-gitDecoration-addedResourceForeground, #81b88b); }
  .summary.deleted { color: var(--vscode-gitDecoration-deletedResourceForeground, #f48771); }
  .spacer { flex: 1; }

  .icon-btn {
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

  .icon-btn:hover { background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1)); }
  .inline-body { flex-shrink: 0; min-height: 0; }
  .maximized .inline-body { flex: 1; }

  /* Every header icon is the design's 14 px outline (PanelIcon) in a 20 px button, 8 px apart. */
  .icon-btn[aria-pressed='true'] { background: var(--vscode-inputOption-activeBackground, rgba(0, 127, 212, 0.4)); }
  .message { padding: 6px 10px; font-size: 12px; color: var(--vscode-descriptionForeground); }
  .message.error { color: var(--vscode-errorForeground, #f48771); }
</style>
