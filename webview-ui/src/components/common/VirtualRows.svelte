<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';

  /**
   * A scrolling list that draws only the rows in view, plus a few either side,
   * so it stays fast with tens of thousands of rows. Every row has the same
   * height. The list itself takes keyboard focus (rows are not tab stops);
   * `activeId` names the keyboard-focused row for screen readers.
   */
  let {
    items,
    key,
    row,
    rowHeight = 22,
    overscan = 10,
    role = 'tree',
    label,
    activeId,
    context,
    onkeydown,
  }: {
    items: readonly T[];
    key: (item: T, index: number) => string;
    row: Snippet<[T, number]>;
    rowHeight?: number;
    overscan?: number;
    role?: string;
    label?: string;
    activeId?: string;
    /** `data-vscode-context` of the list's empty space. */
    context?: string;
    onkeydown?: (e: KeyboardEvent) => void;
  } = $props();

  let el: HTMLDivElement | undefined = $state();
  let scrollTop = $state(0);
  // Until measured (and in tests, which have no layout): a typical side bar.
  let height = $state(600);

  $effect(() => {
    const node = el;
    if (!node) return;
    const measure = () => { if (node.clientHeight > 0) height = node.clientHeight; };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  });

  const start = $derived(Math.max(0, Math.floor(scrollTop / rowHeight) - overscan));
  const end = $derived(Math.min(items.length, Math.ceil((scrollTop + height) / rowHeight) + overscan));
  const visible = $derived(items.slice(start, end));

  /** Scroll just enough to bring row `index` into view. */
  export function scrollToIndex(index: number): void {
    if (!el || index < 0 || index >= items.length) return;
    const top = index * rowHeight;
    const bottom = top + rowHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + height) el.scrollTop = bottom - height;
    scrollTop = el.scrollTop;
  }

  /** Rows that fit in the view, for Page Up/Down. */
  export function pageSize(): number {
    return Math.max(1, Math.floor(height / rowHeight) - 1);
  }

  export function focus(): void {
    el?.focus();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="virtual-rows"
  bind:this={el}
  {role}
  tabindex="0"
  aria-label={label}
  aria-activedescendant={activeId}
  data-vscode-context={context}
  onscroll={() => { if (el) scrollTop = el.scrollTop; }}
  {onkeydown}
>
  <div class="virtual-spacer" style="height: {items.length * rowHeight}px;">
    <div class="virtual-window" style="transform: translateY({start * rowHeight}px);">
      {#each visible as item, i (key(item, start + i))}
        {@render row(item, start + i)}
      {/each}
    </div>
  </div>
</div>

<style>
  .virtual-rows {
    height: 100%;
    overflow-y: auto;
    overflow-x: hidden;
    outline: none;
    position: relative;
  }

  .virtual-spacer {
    position: relative;
  }

  .virtual-window {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    will-change: transform;
  }
</style>
