<!--
  The sidebar graph's notice that the upstream has commits the branch doesn't:
  "3 new commits on origin/main", then Fast-forward (behind only) or Merge and
  Rebase (diverged). The text shows the newest of them in the graph; × hides the
  bar until more arrive (remembered per upstream tip).
-->
<script lang="ts">
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';
  import {
    ffTooltip, incomingBar, integrator, mergeTooltip, rebaseTooltip, upstreamSync, upstreamTipHash,
  } from '../../lib/upstream-sync.svelte';

  interface Props {
    /** Shows a commit in the graph (the newest incoming one). */
    onShow: (hash: string) => void;
  }

  let { onShow }: Props = $props();

  const sync = $derived(upstreamSync());
  const upstreamTip = $derived(upstreamTipHash(sync?.upstream));
</script>

{#if incomingBar.shows(sync)}
  {@const s = sync}
  <div class="incoming-bar" role="status">
    <i class="codicon codicon-arrow-circle-down lead"></i>
    <button
      class="text"
      disabled={!upstreamTip}
      onclick={() => { if (upstreamTip) onShow(upstreamTip); }}
      use:tooltip={t('sync.barShow')}
    >{t('sync.barText', { count: s.behind, plural: s.behind === 1 ? '' : 's', upstream: s.upstream })}</button>
    <span class="actions">
      {#if integrator.busy}
        <span class="busy"><i class="codicon codicon-loading codicon-modifier-spin"></i>{t('sync.busy')}</span>
      {:else if s.ahead === 0}
        <button class="act primary" onclick={() => integrator.run(s.upstream, 'ff')} use:tooltip={ffTooltip(s)}>{t('sync.barFf')}</button>
      {:else}
        <button class="act primary" onclick={() => integrator.run(s.upstream, 'merge')} use:tooltip={mergeTooltip(s)}>{t('sync.barMerge')}</button>
        <button class="act" onclick={() => integrator.run(s.upstream, 'rebase')} use:tooltip={rebaseTooltip(s)}>{t('sync.barRebase')}</button>
      {/if}
    </span>
    <button
      class="close"
      onclick={() => incomingBar.dismiss(s)}
      use:tooltip={t('sync.barDismiss')}
      aria-label={t('sync.barDismiss')}
    ><i class="codicon codicon-close"></i></button>
  </div>
{/if}

<style>
  .incoming-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    min-height: 26px;
    padding: 2px 4px 2px 8px;
    font-size: 12px;
    background: color-mix(in srgb, var(--vscode-charts-blue, #3794ff) 14%, var(--vscode-sideBar-background, #1e1e1e));
    border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, var(--vscode-panel-border, transparent));
  }

  .lead { flex-shrink: 0; font-size: 14px; color: var(--vscode-charts-blue, #3794ff); }

  .text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    padding: 0;
    border: none;
    background: none;
    color: var(--vscode-foreground);
    font: inherit;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
  }
  .text:hover:not(:disabled) { text-decoration: underline; }
  .text:disabled { cursor: default; }

  .actions { display: inline-flex; flex-shrink: 0; gap: 4px; }

  .act {
    height: 20px;
    padding: 0 8px;
    border: 1px solid var(--vscode-button-border, transparent);
    border-radius: 2px;
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #fff);
    font: inherit;
    cursor: pointer;
  }
  .act:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
  .act.primary { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
  .act.primary:hover { background: var(--vscode-button-hoverBackground, #1177bb); }

  .busy { display: inline-flex; align-items: center; gap: 4px; color: var(--vscode-descriptionForeground); }

  .close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: 3px;
    background: none;
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
    cursor: pointer;
  }
  .close:hover { background: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, 0.31)); }
  .close :global(.codicon) { font-size: 16px; }
</style>
