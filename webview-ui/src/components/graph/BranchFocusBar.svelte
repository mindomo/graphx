<script lang="ts">
  /**
   * Above the graph while it shows a single branch (a branch label was
   * clicked): the branch's name and the way back to every branch. Renders
   * nothing otherwise. Used by both graph hosts (editor tab and sidebar).
   */
  import { commitStore, branchRefLabel } from '../../lib/stores/commits.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';

  let { compact = false }: { compact?: boolean } = $props();

  const branch = $derived(commitStore.focusBranch ? branchRefLabel(commitStore.focusBranch) : null);
</script>

{#if branch}
  <div class="focus-bar" class:compact role="status">
    <button
      class="focus-back"
      onclick={() => commitStore.focusOnBranch(null)}
      use:tooltip={t('graph.focusBackTooltip')}
    >
      <i class="codicon codicon-arrow-left"></i>
      {#if !compact}<span>{t('graph.focusBack')}</span>{/if}
    </button>
    <i class="codicon codicon-git-branch focus-icon"></i>
    <span class="focus-text" use:tooltip={branch}>{t('graph.focusBanner', { branch })}</span>
  </div>
{/if}

<style>
  .focus-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    padding: 3px 10px 3px 6px;
    font-size: 12px;
    background: color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 8%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 30%, transparent);
  }

  .focus-bar.compact {
    gap: 4px;
    padding: 2px 6px 2px 4px;
  }

  .focus-back {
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

  .compact .focus-back { padding: 0; }

  .focus-back:hover {
    background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1));
  }

  .focus-back:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, #007fd4);
    outline-offset: -1px;
  }

  .focus-icon {
    flex-shrink: 0;
    color: var(--vscode-focusBorder, #007fd4);
  }

  .focus-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
