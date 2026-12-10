<script lang="ts">
  /**
   * A small card next to what the pointer rests on in the sidebar graph (a
   * branch label, a commit's dot, an author's picture): below it, or above
   * when there is no room, kept inside the window. The pointer may move onto
   * the card (to read or select) without closing it.
   */
  import type { Snippet } from 'svelte';

  let { rect, align = 'left', width = 260, onEnter, onLeave, children }: {
    /** The element it explains (viewport coordinates). */
    rect: { left: number; right: number; top: number; bottom: number };
    /** Which edge of `rect` the card lines up with. */
    align?: 'left' | 'right';
    width?: number;
    onEnter?: () => void;
    onLeave?: () => void;
    children: Snippet;
  } = $props();

  let el = $state<HTMLDivElement>();
  let height = $state(0);

  const pos = $derived.by(() => {
    const vw = typeof window === 'undefined' ? 1000 : window.innerWidth;
    const vh = typeof window === 'undefined' ? 1000 : window.innerHeight;
    const w = Math.min(width, vw - 8);
    let left = align === 'right' ? rect.right - w : rect.left;
    left = Math.max(4, Math.min(left, vw - w - 4));
    const below = rect.bottom + 4;
    const top = below + height > vh - 4 && rect.top - 4 - height >= 4 ? rect.top - 4 - height : below;
    return { left, top, w };
  });

  $effect(() => {
    if (!el) return;
    height = el.offsetHeight;
  });
</script>

<div
  bind:this={el}
  class="hover-card"
  role="tooltip"
  style="left: {pos.left}px; top: {pos.top}px; width: {pos.w}px;"
  onpointerenter={onEnter}
  onpointerleave={onLeave}
>
  {@render children()}
</div>

<style>
  .hover-card {
    position: fixed;
    z-index: 60;
    box-sizing: border-box;
    padding: 9px 12px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 12px;
    line-height: 1.45;
    color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground));
    background: var(--vscode-editorHoverWidget-background, #252526);
    border: 1px solid var(--vscode-editorHoverWidget-border, rgba(128, 128, 128, 0.35));
    border-radius: 6px;
    box-shadow: 0 6px 20px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.45));
  }
</style>
