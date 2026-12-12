<script lang="ts">
  /**
   * Above the graph while it lists one author's commits (an avatar was
   * Alt+clicked, or "Show Only Commits by…" picked): who, how many are
   * loaded, and the way back to the graph. Renders nothing otherwise. Used by
   * both graph hosts (editor tab and sidebar).
   */
  import { commitStore } from '../../lib/stores/commits.svelte';
  import { avatarStore } from '../../lib/stores/avatars.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';
  import { displayName } from '../../lib/utils/github-login';
  import Avatar from '../common/Avatar.svelte';

  let { compact = false }: { compact?: boolean } = $props();

  const author = $derived(commitStore.authorFilter);
  const name = $derived(author ? displayName(author.name, author.email) : '');
  const count = $derived(commitStore.commits.length + (commitStore.hasMore ? '+' : ''));
</script>

{#if author}
  <div class="author-bar" class:compact role="status">
    <button
      class="author-back"
      onclick={() => commitStore.filterByAuthor(null)}
      use:tooltip={t('graph.authorBackTooltip')}
      aria-label={t('graph.authorBackTooltip')}
    >
      <i class="codicon codicon-arrow-left"></i>
      {#if !compact}<span>{t('graph.authorBack')}</span>{/if}
    </button>
    {#if avatarStore.enabled}
      <span class="author-avatar"><Avatar email={author.email} name={author.name} /></span>
    {:else}
      <i class="codicon codicon-person author-icon"></i>
    {/if}
    <span class="author-text" use:tooltip={author.email ? `${name} <${author.email}>` : name}>
      {t('graph.authorBanner', { name })}
    </span>
    {#if !commitStore.loading}
      <span class="author-count">{t('graph.authorCount', { count })}</span>
    {/if}
  </div>
{/if}

<style>
  .author-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    padding: 3px 10px 3px 6px;
    font-size: 12px;
    background: color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 8%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 30%, transparent);
  }

  .author-bar.compact {
    gap: 4px;
    padding: 2px 6px 2px 4px;
  }

  .author-back {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    min-width: 22px;
    justify-content: center;
    padding: 0 6px;
    background: none;
    border: none;
    border-radius: 4px;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .compact .author-back { padding: 0; }

  .author-back:hover {
    background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1));
  }

  .author-back:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, #007fd4);
    outline-offset: -1px;
  }

  .author-avatar {
    flex-shrink: 0;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    overflow: hidden;
  }

  .author-icon {
    flex-shrink: 0;
    color: var(--vscode-focusBorder, #007fd4);
  }

  .author-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .author-count {
    flex-shrink: 0;
    color: var(--vscode-descriptionForeground);
  }
</style>
