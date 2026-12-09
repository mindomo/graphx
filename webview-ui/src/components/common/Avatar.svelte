<script lang="ts">
  // A person's avatar picture, or their initials on a coloured disc when they
  // have none (or while it loads). Fills its parent: the parent sizes and
  // rounds it, so callers keep their own avatar class on a wrapper.
  import { avatarStore } from '../../lib/stores/avatars.svelte';
  import { initials, initialsColor, fitInitials } from '../../lib/utils/initials';

  let { email, name }: { email: string; name: string } = $props();

  const picture = $derived(avatarStore.picture(email));
  const letters = $derived(initials(name, email));
</script>

{#if picture}
  <img class="avatar-fill" src={picture} alt="" />
{:else}
  <svg class="avatar-fill" viewBox="0 0 20 20" aria-hidden="true">
    <circle cx="10" cy="10" r="10" fill={initialsColor(email, name)} />
    <text x="10" y="10.5" class="avatar-initials" font-size={fitInitials(letters, 9.5, 15)}>{letters}</text>
  </svg>
{/if}

<style>
  .avatar-fill {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    object-fit: cover;
  }

  .avatar-initials {
    fill: #fff;
    font-weight: 600;
    text-anchor: middle;
    dominant-baseline: central;
    font-family: var(--vscode-font-family, sans-serif);
  }
</style>
