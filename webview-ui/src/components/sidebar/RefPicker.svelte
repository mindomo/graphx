<script lang="ts">
  /**
   * The branch picker popup: a filter, then foldable groups of rows (lib/ref-picker.ts
   * builds them), driven from the filter box (↑/↓, PageUp/PageDown, ←/→ fold, Enter,
   * Escape, Shift+F10 / the Menu key for a row's menu). Shared by the sidebar graph's
   * scope picker and Compare Branches' "compare with" picker (sidebar graph and Branches
   * view); the parent says what the rows are and what picking one does, and where the
   * popup sits (`placement`, an inline style on the absolutely placed popup).
   */
  import { onMount, tick, untrack } from 'svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';
  import { showable, type PickerItem, type ShowableItem } from '../../lib/ref-picker';
  import ContextMenu, { type MenuItem } from '../common/ContextMenu.svelte';
  import BranchAuthor from '../common/BranchAuthor.svelte';
  import UpstreamGone from '../common/UpstreamGone.svelte';
  import { branchCreatorStore } from '../../lib/stores/branch-creators.svelte';

  export interface RowButton { icon: string; label: string; action: () => void }

  let {
    build,
    placement,
    label,
    placeholder,
    title,
    hint,
    emptyText = () => t('scope.noMatch'),
    isSelected = () => false,
    onPick,
    onDouble,
    canDouble = () => false,
    onAlt,
    onAction,
    onSubmitText,
    rowButtons = () => [],
    menuFor = () => [],
    onToggleGroup,
    onClose,
    ignore,
  }: {
    /** The rows for a filter (reactive: read the stores inside). */
    build: (filter: string) => PickerItem[];
    placement: string;
    /** The popup's accessible name. */
    label: string;
    placeholder: string;
    /** A line above the filter saying what the pick is for. */
    title?: string;
    hint: (item: PickerItem | undefined, filtering: boolean) => string;
    emptyText?: (filter: string) => string;
    isSelected?: (item: PickerItem) => boolean;
    /** A click (once a double-click can't come any more), or Enter. */
    onPick: (item: ShowableItem) => void;
    /** A double-click, or Ctrl+Enter. */
    onDouble?: (item: ShowableItem) => void;
    /** Whether a click has to wait for a possible double-click. */
    canDouble?: (item: ShowableItem) => boolean;
    /** Alt+Enter. */
    onAlt?: (item: ShowableItem) => void;
    onAction?: (item: Extract<PickerItem, { kind: 'action' }>) => void;
    /** Enter with no row to pick: the typed text (a commit, `HEAD~2`). */
    onSubmitText?: (text: string) => void;
    /** Buttons shown on the row being pointed at. */
    rowButtons?: (item: ShowableItem) => RowButton[];
    menuFor?: (item: ShowableItem) => MenuItem[];
    onToggleGroup: (key: string, collapsed: boolean) => void;
    /** `refocus`: give the focus back to what opened the picker. */
    onClose: (refocus: boolean) => void;
    /** Presses on it don't close the picker (the button that toggles it). */
    ignore?: HTMLElement | null;
  } = $props();

  let filter = $state('');
  let active = $state(0);
  let inputEl = $state<HTMLInputElement>();
  let pickerEl = $state<HTMLDivElement>();
  let menu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);

  // The hint line keeps the tallest height it has had while the picker is
  // open: a row's hint can wrap to two lines where a group header's fits on
  // one, and a footer that grew and shrank with the row under the pointer
  // would move the list under it (hovering the last row, scrolled to the
  // bottom, flipped between two rows for ever).
  let hintHeight = $state(0);
  let hintMinHeight = $state(0);
  $effect(() => {
    if (hintHeight > untrack(() => hintMinHeight)) hintMinHeight = hintHeight;
  });

  const items = $derived(build(filter));
  const filtering = $derived(filter.trim() !== '');
  const typed = $derived(filter.trim());
  /** Enter takes the typed text: nothing to pick matches it. */
  const submitsText = $derived(!!onSubmitText && typed !== '' && !items.some(showable));

  onMount(() => {
    const selected = items.findIndex(isSelected);
    active = selected >= 0 ? selected : Math.max(0, items.findIndex(showable));
    void tick().then(() => {
      inputEl?.focus();
      document.getElementById(`scope-item-${active}`)?.scrollIntoView?.({ block: 'nearest' });
    });
  });

  // Typing a filter puts the active row on the first match (not a group header).
  let lastFilter = '';
  $effect(() => {
    const f = filter;
    if (f === lastFilter) return;
    lastFilter = f;
    active = Math.max(0, untrack(() => items.findIndex(showable)));
  });
  // Folding a group (or new data) can leave the active row past the end.
  $effect(() => {
    if (active >= items.length) active = Math.max(0, items.length - 1);
  });

  function toggleGroup(item: PickerItem) {
    if (item.kind !== 'group' || filtering) return;
    onToggleGroup(item.key, !item.collapsed);
  }

  function moveTo(next: number) {
    active = next;
    void tick().then(() => document.getElementById(`scope-item-${next}`)?.scrollIntoView?.({ block: 'nearest' }));
  }

  function move(delta: number) {
    if (!items.length) return;
    moveTo(Math.max(0, Math.min(items.length - 1, active + delta)));
  }

  function showMenu(item: PickerItem, at: { x: number; y: number }) {
    const list = showable(item) ? menuFor(item) : [];
    menu = list.length ? { ...at, items: list } : null;
  }

  // One click picks; with a double-click action the click waits until a second one can't come.
  const CLICK_DELAY_MS = 250;
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  function onItemClick(e: MouseEvent, item: PickerItem) {
    if (item.kind === 'group') { toggleGroup(item); return; }
    if (item.kind === 'action') { onAction?.(item); return; }
    if (!showable(item)) return;
    if (clickTimer) clearTimeout(clickTimer);
    clickTimer = null;
    if (e.detail > 1) {
      if (onDouble && canDouble(item)) onDouble(item);
      return;
    }
    if (!onDouble || !canDouble(item)) { onPick(item); return; }
    clickTimer = setTimeout(() => { clickTimer = null; onPick(item); }, CLICK_DELAY_MS);
  }
  $effect(() => () => { if (clickTimer) clearTimeout(clickTimer); });

  /** The header of the group the active row is in. */
  function headerAbove(i: number): number {
    for (let j = i; j >= 0; j--) if (items[j].kind === 'group') return j;
    return -1;
  }

  function onKeydown(e: KeyboardEvent) {
    const item = items[active];
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(1); break;
      case 'ArrowUp': e.preventDefault(); move(-1); break;
      case 'PageDown': e.preventDefault(); move(8); break;
      case 'PageUp': e.preventDefault(); move(-8); break;
      // ←/→ fold and unfold (the caret has nothing to move in an empty filter).
      case 'ArrowRight':
        if (filtering || item?.kind !== 'group') break;
        e.preventDefault();
        if (item.collapsed) toggleGroup(item);
        else if (items[active + 1]?.kind !== 'group') move(1);
        break;
      case 'ArrowLeft': {
        if (filtering || !item) break;
        e.preventDefault();
        if (item.kind === 'group') { if (!item.collapsed) toggleGroup(item); break; }
        const header = headerAbove(active);
        if (header >= 0) moveTo(header);
        break;
      }
      case 'Enter':
        e.preventDefault();
        if (submitsText) { onSubmitText!(typed); break; }
        if (!item) break;
        if (item.kind === 'group') toggleGroup(item);
        else if (item.kind === 'action') onAction?.(item);
        else if (!showable(item)) break;
        else if (e.ctrlKey || e.metaKey) { if (onDouble && canDouble(item)) onDouble(item); }
        else if (e.altKey) onAlt?.(item);
        else onPick(item);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        if (menu) menu = null;
        else onClose(true);
        break;
      case 'F10':
        if (!e.shiftKey) break;
      // falls through
      case 'ContextMenu': {
        e.preventDefault();
        const rect = document.getElementById(`scope-item-${active}`)?.getBoundingClientRect();
        if (item) showMenu(item, { x: (rect?.left ?? 0) + 16, y: rect?.bottom ?? 0 });
        break;
      }
    }
  }

  // Any press outside the picker closes it (`ignore`: the button that toggles it itself).
  function onWindowPointerDown(e: PointerEvent) {
    if (menu) return;
    const target = e.target instanceof Node ? e.target : null;
    if (target && (pickerEl?.contains(target) || ignore?.contains(target))) return;
    onClose(false);
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} />

<div class="picker" bind:this={pickerEl} role="dialog" aria-label={label} style={placement}>
  {#if title}<div class="picker-title">{title}</div>{/if}
  <div class="picker-filter">
    <input
      bind:this={inputEl}
      bind:value={filter}
      type="text"
      {placeholder}
      aria-label={placeholder}
      aria-controls="scope-list"
      aria-activedescendant={items.length ? `scope-item-${active}` : undefined}
      onkeydown={onKeydown}
    />
  </div>
  <div class="picker-list" id="scope-list" role="listbox" aria-label={label}>
    {#each items as item, i (i + ':' + (item.kind === 'group' ? `g:${item.key}` : item.kind === 'worktree' ? `w:${item.wt.path}` : item.value))}
      {#if item.kind === 'group'}
        <!-- svelte-ignore a11y_click_events_have_key_events (the filter input drives the keyboard) -->
        <div
          id="scope-item-{i}"
          class="picker-group"
          class:active={i === active}
          class:foldable={!filtering}
          role="option"
          tabindex="-1"
          aria-selected="false"
          aria-label={filtering ? item.label : t(item.collapsed ? 'scope.groupCollapsed' : 'scope.groupExpanded', { group: item.label, count: item.count })}
          onpointerenter={() => { active = i; }}
          onclick={() => toggleGroup(item)}
        >
          {#if !filtering}<i class="codicon codicon-chevron-{item.collapsed ? 'right' : 'down'} group-chevron"></i>{/if}
          <span class="group-label">{item.label}</span>
          {#if item.collapsed}<span class="group-count">{item.count}</span>{/if}
        </div>
      {:else if item.kind === 'action'}
        <!-- svelte-ignore a11y_click_events_have_key_events (the filter input drives the keyboard) -->
        <div
          id="scope-item-{i}"
          class="picker-row picker-action"
          class:active={i === active}
          role="option"
          tabindex="-1"
          aria-selected="false"
          onpointerenter={() => { active = i; }}
          onclick={() => onAction?.(item)}
        >
          <i class="codicon codicon-{item.icon} row-icon"></i>
          <span class="row-label">{item.label}</span>
        </div>
      {:else}
        {@const selected = isSelected(item)}
        <!-- svelte-ignore a11y_click_events_have_key_events (the filter input drives the keyboard) -->
        <div
          id="scope-item-{i}"
          class="picker-row"
          class:active={i === active}
          class:selected
          role="option"
          tabindex="-1"
          aria-selected={selected}
          onpointerenter={() => { active = i; }}
          onclick={(e) => onItemClick(e, item)}
          oncontextmenu={(e) => { e.preventDefault(); e.stopPropagation(); active = i; showMenu(item, { x: e.clientX, y: e.clientY }); }}
        >
          <i class="codicon codicon-{item.icon} row-icon" style={item.kind !== 'mode' ? `color: ${item.color};` : ''}></i>
          {#if item.kind === 'mode' && item.name}
            <!-- Like the scope button: "This branch: dev", the name in bold. -->
            <span class="row-label">{t('scope.thisBranchPrefix')} <span class="row-name">{item.name}</span></span>
          {:else if item.kind === 'worktree'}
            <span class="row-label" class:current={item.here} use:tooltip={item.wt.path}>{item.label}</span>
          {:else}
            <span class="row-label" class:current={item.kind === 'ref' && item.isCurrent}>{item.label}</span>
          {/if}
          <span class="row-sub">{item.sub}</span>
          {#if item.kind === 'ref' && item.ahead > 0}<span class="row-count ahead">↑{item.ahead}</span>{/if}
          {#if item.kind === 'ref' && item.behind > 0}<span class="row-count behind">↓{item.behind}</span>{/if}
          {#if item.kind === 'ref' && item.branch?.upstreamGone}<UpstreamGone upstream={item.branch.upstream} />{/if}
          {#if selected}<i class="codicon codicon-check row-check"></i>{/if}
          {#each rowButtons(item) as button (button.label)}
            <button
              class="row-compare"
              tabindex="-1"
              aria-label={button.label}
              use:tooltip={button.label}
              onclick={(e) => { e.stopPropagation(); button.action(); }}
              ondblclick={(e) => e.stopPropagation()}
            ><i class="codicon codicon-{button.icon}"></i></button>
          {/each}
          <!-- Last, so the pictures line up at the right edge whatever comes before (counts, check, buttons). -->
          {#if item.kind === 'ref' && item.branch}
            {@const creator = branchCreatorStore.of(item.branch)}
            {#if creator}<BranchAuthor {creator} />{/if}
          {/if}
        </div>
      {/if}
    {/each}
    {#if items.length === 0 || submitsText}
      <div class="picker-empty">{emptyText(typed)}</div>
    {/if}
  </div>
  <div class="picker-hint" bind:offsetHeight={hintHeight} style:min-height={hintMinHeight ? `${hintMinHeight}px` : undefined}>{hint(items[active], filtering)}</div>
</div>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} compact onClose={() => { menu = null; inputEl?.focus(); }} />
{/if}

<style>
  .picker {
    position: absolute;
    z-index: 50;
    display: flex;
    flex-direction: column;
    background: var(--vscode-quickInput-background, var(--vscode-editorWidget-background, #252526));
    color: var(--vscode-quickInput-foreground, inherit);
    border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35));
    border-radius: 6px;
    box-shadow: 0 8px 24px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.5));
    font-size: 12px;
  }

  .picker-title {
    padding: 6px 10px 0;
    font-size: 11px;
    font-weight: 600;
    color: var(--vscode-descriptionForeground);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .picker-filter { padding: 6px 6px 4px; }

  .picker-filter input {
    width: 100%;
    box-sizing: border-box;
    height: 24px;
    padding: 0 6px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-focusBorder, #007fd4);
    border-radius: 3px;
    font: inherit;
    outline: none;
  }

  .picker-list { flex: 1; min-height: 0; overflow-y: auto; padding-bottom: 4px; }

  .picker-group {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 22px;
    margin-top: 2px;
    padding: 0 10px 0 6px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--vscode-descriptionForeground);
  }

  .picker-group:not(.foldable) { padding-left: 10px; }
  .picker-group.foldable { cursor: pointer; }
  .picker-group.active { background: var(--vscode-quickInputList-focusBackground, var(--vscode-list-activeSelectionBackground)); color: var(--vscode-quickInputList-focusForeground, inherit); }
  .group-chevron { font-size: 14px; }
  .group-count { margin-left: 6px; font-weight: 400; letter-spacing: 0; opacity: 0.8; }
  .picker-action { color: var(--vscode-descriptionForeground); }
  .picker-action.active { color: var(--vscode-quickInputList-focusForeground, inherit); }

  .picker-row {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 4px 0 10px;
    cursor: pointer;
  }

  .picker-row.active { background: var(--vscode-quickInputList-focusBackground, var(--vscode-list-activeSelectionBackground)); color: var(--vscode-quickInputList-focusForeground, inherit); }
  .row-icon { flex-shrink: 0; width: 16px; text-align: center; }
  .row-label { flex-shrink: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row-label.current, .row-name { font-weight: 600; }
  .row-sub { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .row-count { font-size: 11px; font-weight: 600; }
  .row-count.ahead { color: var(--graph-outgoing, #e8a33d); }
  .row-count.behind { color: var(--graph-incoming, #75beff); }
  .row-check { flex-shrink: 0; }

  .row-compare {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    background: none;
    border: none;
    border-radius: 3px;
    color: inherit;
    cursor: pointer;
    opacity: 0;
  }

  .picker-row:hover .row-compare, .picker-row.active .row-compare { opacity: 1; }
  .row-compare:hover { background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1)); }
  .picker-empty { padding: 8px 10px; color: var(--vscode-descriptionForeground); }

  .picker-hint {
    flex-shrink: 0;
    box-sizing: border-box;
    padding: 4px 10px 5px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25));
  }
</style>
