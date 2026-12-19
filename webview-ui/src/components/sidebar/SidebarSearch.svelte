<script lang="ts">
  /**
   * The sidebar graph's search: while open it takes the scope bar's place, as
   * wide as the view. It searches the loaded commits like the editor graph's
   * search bar (lib/commit-search), and the graph shows only the matches, as a
   * plain list (CommitGraph's searchFilter); Enter and Shift+Enter step
   * through them, and commits that arrive later (Load more) are searched too. Escape or × ends the search and brings the
   * scope bar back.
   */
  import { onDestroy, onMount, untrack } from 'svelte';
  import { CommitSearch } from '../../lib/commit-search.svelte';
  import { commitStore } from '../../lib/stores/commits.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';

  let { onResults, onNavigate, onClose, focusNonce = 0 }: {
    /** The matching hashes and the query they match; null: no search. */
    onResults: (matchedHashes: Set<string> | null, query: string) => void;
    /** Go to this match. */
    onNavigate: (hash: string) => void;
    /** End the search: the scope bar comes back. */
    onClose: () => void;
    /** Bumped to put the focus back in the field (Ctrl+F while it is open). */
    focusNonce?: number;
  } = $props();

  const search = new CommitSearch({
    onResults: (hashes, query) => onResults(hashes, query),
    onNavigate: (hash) => onNavigate(hash),
  });
  onDestroy(() => search.dispose());

  let inputEl = $state<HTMLInputElement>();

  // New commits (Load more, a refresh) are searched too: the graph shows only the matches.
  $effect(() => {
    void commitStore.commits;
    untrack(() => search.refresh());
  });

  onMount(() => inputEl?.focus());

  $effect(() => {
    if (focusNonce) {
      inputEl?.focus();
      inputEl?.select();
    }
  });

  function close() {
    search.clear();
    onClose();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      search.enter(e.shiftKey);
    } else if (e.key === 'Escape') {
      // Only the search ends: an open commit's files stay.
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }

  /** The count is for the query in the field (not one still being typed). */
  const searched = $derived(!!search.searchedQuery && search.searchedQuery === search.query.trim().toLowerCase());
  const noResults = $derived(searched && !search.hasMatches);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="sidebar-search" role="search" onkeydown={onKeydown}>
  <div class="field" class:no-results={noResults}>
    <i class="codicon codicon-search field-icon" aria-hidden="true"></i>
    <input
      bind:this={inputEl}
      bind:value={search.query}
      oninput={() => search.input()}
      type="text"
      class="field-input"
      placeholder={t('search.sidebarPlaceholder')}
      aria-label={t('search.placeholder')}
      autocomplete="off"
      spellcheck="false"
    />
    {#if searched}
      <span class="count" class:empty={!search.hasMatches} aria-live="polite">
        {#if search.hasMatches}
          {search.currentIndex + 1}/{search.matchedHashes.length}
        {:else}
          {t('search.noResults')}
        {/if}
      </span>
    {/if}
    <span class="divider"></span>
    <button class="nav-btn" onclick={() => search.prev()} disabled={!search.hasMatches} aria-label={t('search.prev')} use:tooltip={t('search.prev')}>
      <i class="codicon codicon-chevron-up"></i>
    </button>
    <button class="nav-btn" onclick={() => search.next()} disabled={!search.hasMatches} aria-label={t('search.next')} use:tooltip={t('search.next')}>
      <i class="codicon codicon-chevron-down"></i>
    </button>
    <button class="nav-btn" onclick={close} aria-label={t('search.close')} use:tooltip={t('search.close')}>
      <i class="codicon codicon-close"></i>
    </button>
  </div>
</div>

<style>
  /* The scope bar's row, its height and lines included, so nothing below moves. */
  .sidebar-search {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    box-sizing: border-box;
    height: 32px;
    padding: 2px 8px 4px 13px;
    font-size: 12px;
    border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128, 128, 128, 0.2));
  }

  .field {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 2px;
    height: 24px;
    box-sizing: border-box;
    padding: 0 2px 0 6px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 4px;
  }

  .field:focus-within { border-color: var(--vscode-focusBorder); }
  .field.no-results { border-color: var(--vscode-inputValidation-warningBorder, #b89500); }

  .field-icon { flex-shrink: 0; font-size: 14px; opacity: 0.7; }
  .field:focus-within .field-icon { opacity: 1; color: var(--vscode-focusBorder); }

  .field-input {
    flex: 1;
    min-width: 0;
    padding: 0 2px;
    background: transparent;
    color: inherit;
    border: none;
    outline: none;
    font: inherit;
  }

  .field-input::placeholder { color: var(--vscode-input-placeholderForeground); }

  .count {
    flex-shrink: 0;
    font-size: 11px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    color: var(--vscode-descriptionForeground);
  }

  .count.empty { color: var(--vscode-inputValidation-warningForeground, #cca700); }

  .divider {
    flex-shrink: 0;
    width: 1px;
    height: 12px;
    margin: 0 2px;
    background: var(--vscode-widget-border, rgba(128, 128, 128, 0.35));
  }

  .nav-btn {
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

  .nav-btn:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, 0.31)); }
  .nav-btn:disabled { opacity: 0.35; cursor: default; }
  .nav-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
</style>
