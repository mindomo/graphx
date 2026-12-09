<script lang="ts">
  import { shortHash } from '../../lib/utils/hash-abbrev.svelte';
  import { dateFormatStore } from '../../lib/stores/date-format.svelte';
  import { avatarStore } from '../../lib/stores/avatars.svelte';
  import Avatar from '../common/Avatar.svelte';
  import { commitStatsStore } from '../../lib/stores/commit-stats.svelte';
  import { displayName } from '../../lib/utils/github-login';
  import { t } from '../../lib/i18n/index.svelte';
  import type { Commit } from '../../lib/types';
  import { bodyStore } from '../../lib/stores/bodies.svelte';

  /**
   * The sidebar graph's hover card: the panel's full width, right below the
   * hovered row (above it when there is no room below), at most 350px tall and
   * scrollable. Styled like VS Code's own hover.
   */
  interface Props {
    commit: Commit;
    /** The hovered row, in viewport coordinates. */
    row: { top: number; bottom: number };
    onLeave: (e: MouseEvent) => void;
  }

  let { commit, row, onLeave }: Props = $props();
  let el: HTMLDivElement | undefined = $state();

  const MAX_HEIGHT = 350;
  const MARGIN = 4;

  let top = $state(0);
  let maxHeight = $state(MAX_HEIGHT);

  const stats = $derived(commitStatsStore.get(commit.hash));
  const plural = (n: number) => (n === 1 ? '' : 's');
  // The body comes when fetched (the graph's commits have none).
  $effect(() => {
    bodyStore.load([commit]).catch(() => {});
  });
  const message = $derived([commit.subject, (bodyStore.of(commit) ?? '').trim()].filter(Boolean).join('\n\n'));

  $effect(() => {
    if (!el) return;
    void message; // re-place for another commit, or when its body arrives
    const vh = window.innerHeight;
    // Content height (+ the 1px borders), capped like the CSS.
    const height = Math.min(MAX_HEIGHT, el.scrollHeight + 2);
    const below = vh - row.bottom - MARGIN;
    const above = row.top - MARGIN;
    if (height <= below) {
      top = row.bottom;
      maxHeight = MAX_HEIGHT;
    } else if (height <= above) {
      top = row.top - height;
      maxHeight = MAX_HEIGHT;
    } else if (below >= above) {
      // Fits neither way: the roomier side, scrolling sooner.
      top = row.bottom;
      maxHeight = below;
    } else {
      top = MARGIN;
      maxHeight = above;
    }
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="commit-hover-panel"
  bind:this={el}
  style="top: {top}px; max-height: {maxHeight}px;"
  onmouseleave={onLeave}
>
  <div class="head">
    {#if avatarStore.enabled}
      <span class="avatar"><Avatar email={commit.author.email} name={commit.author.name} /></span>
    {/if}
    <div class="meta">
      <div class="line">
        <span class="author">{displayName(commit.author.name, commit.author.email)}</span>
        <span class="age" title={dateFormatStore.long(commit.author.date)}>
          <i class="codicon codicon-history"></i>{dateFormatStore.relative(commit.author.date)}
        </span>
      </div>
      <div class="line">
        <span class="hash">{commit.abbreviatedHash || shortHash(commit.hash)}</span>
        {#if stats}
          <span class="stats">
            {t('sidebar.hoverFilesChanged', { count: stats.files, plural: plural(stats.files) })}
            <span class="additions">{t('sidebar.hoverAdditions', { count: stats.additions, plural: plural(stats.additions) })}</span>,
            <span class="deletions">{t('sidebar.hoverDeletions', { count: stats.deletions, plural: plural(stats.deletions) })}</span>
          </span>
        {:else if stats === undefined}
          <span class="stats pending">…</span>
        {/if}
      </div>
    </div>
  </div>
  <div class="message">{message}</div>
</div>

<style>
  /* VS Code's hover widget: its colours, border, corner and shadow. */
  .commit-hover-panel {
    position: fixed;
    left: 0;
    right: 0;
    z-index: 2000;
    box-sizing: border-box;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 6px 8px;
    background: var(--vscode-editorHoverWidget-background, #252526);
    color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground));
    border: 1px solid var(--vscode-editorHoverWidget-border, #454545);
    border-radius: 3px;
    box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36));
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    line-height: 19px;
  }

  .head {
    display: flex;
    align-items: flex-start;
    gap: 8px;
  }

  .avatar {
    display: inline-block;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    flex-shrink: 0;
    margin-top: 2px;
  }

  .meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 6px;
  }

  .author {
    font-weight: 600;
  }

  .age {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--vscode-descriptionForeground);
  }

  .age .codicon {
    font-size: 14px;
  }

  .hash {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 0.92em;
    padding: 0 3px;
    border-radius: 3px;
    color: var(--vscode-textPreformat-foreground, inherit);
    background: var(--vscode-textPreformat-background, rgba(128, 128, 128, 0.15));
  }

  .stats {
    color: var(--vscode-descriptionForeground);
  }

  .additions {
    color: var(--vscode-gitDecoration-addedResourceForeground, #81b88b);
  }

  .deletions {
    color: var(--vscode-gitDecoration-deletedResourceForeground, #c74e39);
  }

  .message {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--vscode-editorHoverWidget-border, #454545);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
