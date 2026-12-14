<script lang="ts">
  // The picture of who a branch is attributed to (BranchCreator), on a branch
  // row (Branches view, the branch picker); the tooltip says how it was found.
  // Nothing when avatars are off (`graphx.avatars`).
  import type { BranchCreator } from '../../lib/types';
  import Avatar from './Avatar.svelte';
  import { avatarStore } from '../../lib/stores/avatars.svelte';
  import { dateFormatStore } from '../../lib/stores/date-format.svelte';
  import { formatRelativeDate } from '../../lib/utils/date-format';
  import { tooltip } from '../../lib/actions/tooltip';
  import { t } from '../../lib/i18n/index.svelte';

  let { creator, size = 14 }: { creator: BranchCreator; size?: number } = $props();

  function describe(): string {
    const who = creator.name || creator.email;
    const age = creator.date ? formatRelativeDate(new Date(creator.date * 1000).toISOString(), dateFormatStore.locale) : '';
    return creator.source === 'first'
      ? t('branchAuthor.first', { name: who, age })
      : t('branchAuthor.tip', { name: who, age });
  }
</script>

{#if avatarStore.enabled}
  <span
    class="branch-author"
    style="width: {size}px; height: {size}px;"
    role="img"
    aria-label={describe()}
    use:tooltip={describe}
  ><Avatar email={creator.email} name={creator.name} /></span>
{/if}

<style>
  .branch-author {
    flex-shrink: 0;
    display: inline-block;
    border-radius: 50%;
    overflow: hidden;
  }
</style>
