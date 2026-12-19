<script lang="ts">
  import { linkify } from '../../lib/linkify';
  import { markParts } from '../../lib/search-mark';
  import { commitLinkRulesStore } from '../../lib/stores/commit-link-rules.svelte';
  import { getVsCodeApi } from '../../lib/vscode-api';
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';

  /** `mark`: searched words to mark wherever they occur (case ignored), links included. */
  const { text, mark = '' }: { text: string; mark?: string } = $props();
  const vscode = getVsCodeApi();

  const segments = $derived(linkify(text, commitLinkRulesStore.rules));

  function open(e: MouseEvent, url: string) {
    e.preventDefault();
    e.stopPropagation();
    vscode.postMessage({ type: 'openExternalUrl', payload: { url } });
  }
  // The markup has no whitespace between pieces: it would show inside the text.
</script>

{#each segments as seg}{#if 'url' in seg}<a
      class="commit-link"
      href={seg.url}
      use:tooltip={t('graph.openLink')}
      onclick={(e) => open(e, seg.url)}
    >{@render marked(seg.text)}</a>{:else}{@render marked(seg.text)}{/if}{/each}

{#snippet marked(piece: string)}{#if mark}{#each markParts(piece, mark) as part}{#if part.hit}<mark class="search-hit">{part.text}</mark>{:else}{part.text}{/if}{/each}{:else}{piece}{/if}{/snippet}

<style>
  .commit-link {
    color: var(--vscode-textLink-foreground);
    text-decoration: none;
    cursor: pointer;
  }
  .commit-link:hover {
    text-decoration: underline;
    color: var(--vscode-textLink-activeForeground);
  }
  /* Suppress the focus outline left after a mouse click; keep it for keyboard navigation. */
  .commit-link:focus {
    outline: none;
  }
  .commit-link:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
    border-radius: 2px;
  }
  /* The searched words, in the editor's find-match colour. */
  .search-hit {
    background: var(--vscode-editor-findMatchHighlightBackground, rgba(234, 92, 0, 0.33));
    color: inherit;
    border-radius: 2px;
  }
</style>
