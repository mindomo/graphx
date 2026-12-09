<script module lang="ts">
  import { lazy } from '../../lib/lazy';

  // The lexer is 56 KB and only bodies that look like markdown need it (lib/lazy.ts).
  const loadMarked = lazy(() => import('marked').then(m => ({ default: m.marked })));
</script>

<script lang="ts">
  import type { Token } from 'marked';
  import MarkdownNode from './MarkdownNode.svelte';

  const { text }: { text: string } = $props();
</script>

{#await loadMarked() then marked}
  <!-- Lex to tokens only — never render raw HTML. `breaks` keeps single newlines
       (commit bodies hard-wrap); `gfm` enables tables / task lists / strikethrough. -->
  {@const tokens = text ? (marked.lexer(text, { gfm: true, breaks: true }) as Token[]) : []}
  <div class="md-root"><MarkdownNode {tokens} /></div>
{:catch}
  <div class="md-root md-plain">{text}</div>
{/await}

<style>
  .md-root { white-space: normal; word-break: break-word; }
  .md-root.md-plain { white-space: pre-wrap; }
  .md-root :global(.md-p:first-child) { margin-top: 0; }
  .md-root :global(.md-heading:first-child) { margin-top: 0; }
</style>
