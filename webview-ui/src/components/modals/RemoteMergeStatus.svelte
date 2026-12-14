<script lang="ts">
  // Whether a remote branch is merged into its remote's default branch, as
  // the delete dialogs show it (null: still checking).
  import type { RemoteBranchMergeState } from '@shared/model/git';
  import { t } from '../../lib/i18n/index.svelte';

  interface Props {
    /** `<remote>/<branch>`. */
    name: string;
    remote: string;
    state: RemoteBranchMergeState | null;
  }

  let { name, remote, state }: Props = $props();

  const warning = $derived.by(() => {
    if (!state) return '';
    switch (state.state) {
      case 'merged': case 'equivalent': return '';
      case 'unmerged': return t('remoteMerge.unmerged', { count: String(state.unmerged ?? 0), into: state.into ?? '' });
    }
    if (state.reason === 'isDefault') return t('remoteMerge.isDefault', { name, remote });
    if (state.reason === 'noDefault') return t('remoteMerge.noDefault', { remote });
    if (state.reason === 'missing') return t('remoteMerge.missing', { name });
    return t('remoteMerge.failed');
  });
</script>

{#if state === null}
  <p class="merge-status"><span class="spinner"></span><span>{t('remoteMerge.checking', { name })}</span></p>
{:else if state.state === 'merged' || state.state === 'equivalent'}
  <p class="merge-status is-success">
    <i class="codicon codicon-check modal-status-check"></i>
    <span>{t(state.state === 'merged' ? 'remoteMerge.merged' : 'remoteMerge.equivalent', { into: state.into ?? '' })}</span>
  </p>
{:else}
  <p class="modal-warning merge-warning" role="alert">
    <i class="codicon codicon-warning"></i>
    <span>{warning}{#if state.state === 'unmerged'}<span class="merge-hint"> {t('remoteMerge.squashHint')}</span>{/if}</span>
  </p>
{/if}

<style>
  .merge-status {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 0 0 10px;
    color: var(--text-secondary);
  }
  .merge-status.is-success { color: var(--status-success); }
  .merge-warning { margin-bottom: 10px; }
  .merge-hint { color: var(--text-secondary); }
</style>
