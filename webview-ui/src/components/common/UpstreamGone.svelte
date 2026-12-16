<script lang="ts">
  // A crossed-out cloud (cloud = remote in the branch lists) on a local branch
  // whose upstream was deleted on the remote, where the ↑/↓ counts would be:
  // such a branch has none. Branches view and branch picker rows.
  import { tooltip } from '../../lib/actions/tooltip';
  import { t } from '../../lib/i18n/index.svelte';

  let { upstream = '' }: { upstream?: string } = $props();
  const text = $derived(t('branches.upstreamGone', { upstream }));
</script>

<span class="upstream-gone" role="img" aria-label={text} use:tooltip={text}>
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  ><path d="M4.5 12.5h7a2.75 2.75 0 0 0 .4-5.47A4 4 0 0 0 4.2 6.9 2.85 2.85 0 0 0 4.5 12.5zM2.5 2.5l11 11"></path></svg>
</span>

<style>
  .upstream-gone {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    opacity: 0.8;
  }
</style>
