<script lang="ts">
  /**
   * The sidebar graph's scope bar: a picker for what the graph shows (This
   * branch: the checked-out branch and its upstream, the default; All
   * branches; or any one branch or tag) and the commits waiting to pull (↓)
   * and push (↑). The picker lists the branches by group, filterable, with
   * their lane colour and ahead/behind counts: click shows one, double-click
   * checks it out, ⇄ compares it with the current branch, right-click opens
   * the branch menu (the Branches view's).
   */
  import { tick } from 'svelte';
  import { CURRENT_BRANCH_FOCUS } from '@shared/graph/focus';
  import type { BranchViewCommand } from '@shared/protocol/messages';
  import { commitStore, branchRefLabel } from '../../lib/stores/commits.svelte';
  import { branchStore } from '../../lib/stores/branches.svelte';
  import { graphColorsStore } from '../../lib/stores/graph-colors.svelte';
  import { resolveGraphColor } from '../../lib/utils/graph-color';
  import { getVsCodeApi } from '../../lib/vscode-api';
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';
  import { branchMenuItems, type BranchCommandTarget } from '../../lib/branch-menu';
  import ContextMenu, { type MenuItem } from '../common/ContextMenu.svelte';
  import { bringIn, bringInItems, bringInTooltip, integrator, upstreamSync, upstreamTipHash } from '../../lib/upstream-sync.svelte';
  import type { BranchInfo } from '../../lib/types';

  let { onJump, onCompare }: {
    /** Select and scroll to a commit (a count chip: the newest commit it counts). */
    onJump: (hash: string) => void;
    /** Compare `ref` (a full ref) with the checked-out branch. */
    onCompare: (ref: string, label: string) => void;
  } = $props();

  const vscode = getVsCodeApi();
  const TAG_COLOR = '#f0c040';
  const WORKTREE_COLOR = '#4caf50';

  const current = $derived(branchStore.currentBranch && !branchStore.currentBranch.remote ? branchStore.currentBranch : undefined);
  const focus = $derived(commitStore.focusBranch);

  // What "This branch" stands for: the checked-out branch, or HEAD's short hash when detached.
  const headName = $derived(current?.name ?? (branchStore.head.detached && branchStore.head.hash ? branchStore.head.hash.slice(0, 7) : ''));

  function scopeLabel(ref: string | null): string {
    if (ref === CURRENT_BRANCH_FOCUS) return t('scope.thisBranch');
    if (ref === null) return t('scope.allBranches');
    return branchRefLabel(ref).replace(/^refs\/tags\//, '');
  }

  function pick(ref: string | null) {
    open = false;
    commitStore.focusOnBranch(ref);
  }

  // ---- Count chips ----
  /** The upstream's tip, when it is in the loaded graph. */
  const upstreamTip = $derived(upstreamTipHash(current?.upstream));

  // ---- The ↓ chip brings the upstream's commits in ----
  const sync = $derived(upstreamSync());
  let behindEl = $state<HTMLButtonElement>();

  function menuUnder(el: HTMLElement | undefined): { x: number; y: number } {
    const r = el?.getBoundingClientRect();
    return { x: r?.left ?? 0, y: (r?.bottom ?? 0) + 2 };
  }

  const showIncoming = () => { if (upstreamTip) onJump(upstreamTip); };

  /** Behind only: fast-forward at once. Diverged: Merge, Rebase or a look at them, under the chip. */
  function onBehindClick() {
    if (!sync) { showIncoming(); return; }
    bringIn(sync, () => { menu = { ...menuUnder(behindEl), items: bringInItems(sync!, upstreamTip ? showIncoming : undefined) }; });
  }

  function onBehindMenu(e: MouseEvent) {
    e.preventDefault();
    if (sync) menu = { x: e.clientX, y: e.clientY, items: bringInItems(sync, upstreamTip ? showIncoming : undefined) };
  }

  // ---- Picker ----
  let open = $state(false);
  let filter = $state('');
  let active = $state(0);
  let inputEl = $state<HTMLInputElement>();
  let rootEl = $state<HTMLDivElement>();
  let pickerEl = $state<HTMLDivElement>();
  let menu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);

  type Item =
    | { kind: 'group'; label: string }
    | { kind: 'mode'; value: string | null; label: string; sub: string; icon: string }
    | {
      kind: 'ref'; value: string; label: string; icon: string; color: string; sub: string;
      ahead: number; behind: number; isCurrent: boolean; branch?: BranchInfo;
    };

  /** Lane colour of each ref shown in the loaded graph (by its label). */
  function laneColors(): Map<string, string> {
    const out = new Map<string, string>();
    const { commits, dots } = commitStore;
    for (let i = 0; i < commits.length; i++) {
      const refs = commits[i].refs;
      if (refs.length === 0) continue;
      const dot = dots[i];
      if (!dot) continue;
      const color = resolveGraphColor(graphColorsStore.palette, dot.color, dot.colorOverride);
      for (const r of refs) {
        const key = r.type === 'remote-branch' ? `${r.remote}/${r.name}` : r.name;
        if (!out.has(key)) out.set(key, color);
      }
    }
    return out;
  }

  const items = $derived.by<Item[]>(() => {
    if (!open) return [];
    const q = filter.trim().toLowerCase();
    const colors = laneColors();
    const fg = 'var(--vscode-foreground)';
    const out: Item[] = [];
    if (!q) {
      out.push({ kind: 'mode', value: CURRENT_BRANCH_FOCUS, label: t('scope.thisBranch'), sub: current ? t('scope.thisBranchSub', { branch: current.name }) : '', icon: 'target' });
      out.push({ kind: 'mode', value: null, label: t('scope.allBranches'), sub: '', icon: 'list-flat' });
    }
    const worktrees = new Map(branchStore.worktrees.filter(w => !w.isMain).map(w => [w.branch, w.path]));
    const locals = branchStore.branches.filter(b => !b.remote && b.name.toLowerCase().includes(q));
    if (locals.length) {
      out.push({ kind: 'group', label: t('sidebar.local') });
      for (const b of locals) {
        const wt = worktrees.get(b.name);
        out.push({
          kind: 'ref', value: `refs/heads/${b.name}`, label: b.name, branch: b, isCurrent: b.current,
          icon: b.current ? 'check' : wt ? 'worktree' : 'git-branch',
          color: wt ? WORKTREE_COLOR : colors.get(b.name) ?? fg,
          sub: b.current ? t('branches.current') : wt ? wt : '',
          ahead: b.ahead, behind: b.behind,
        });
      }
    }
    const byRemote = new Map<string, BranchInfo[]>();
    for (const b of branchStore.branches) {
      if (!b.remote || b.name.endsWith('/HEAD')) continue;
      if (!b.name.toLowerCase().includes(q)) continue;
      const list = byRemote.get(b.remote) ?? [];
      list.push(b);
      byRemote.set(b.remote, list);
    }
    for (const [remote, list] of byRemote) {
      out.push({ kind: 'group', label: remote });
      for (const b of list) {
        const name = b.name.startsWith(`${remote}/`) ? b.name : `${remote}/${b.name}`;
        out.push({
          kind: 'ref', value: `refs/remotes/${name}`, label: name, branch: b, isCurrent: false,
          icon: 'cloud', color: colors.get(name) ?? fg,
          sub: current?.upstream === name ? t('scope.upstream') : '',
          ahead: 0, behind: 0,
        });
      }
    }
    const tags = branchStore.tags.filter(tg => tg.name.toLowerCase().includes(q));
    if (tags.length) {
      out.push({ kind: 'group', label: t('sidebar.tags') });
      for (const tg of tags) {
        out.push({ kind: 'ref', value: `refs/tags/${tg.name}`, label: tg.name, isCurrent: false, icon: 'tag', color: TAG_COLOR, sub: '', ahead: 0, behind: 0 });
      }
    }
    return out;
  });

  /** Indices of the rows that can be picked (not group headers). */
  const pickable = $derived(items.flatMap((it, i) => (it.kind === 'group' ? [] : [i])));

  async function openPicker() {
    open = true;
    filter = '';
    menu = null;
    await tick();
    active = Math.max(0, items.findIndex(it => it.kind !== 'group' && it.value === focus));
    inputEl?.focus();
  }

  function close(refocus = true) {
    open = false;
    menu = null;
    if (refocus) (rootEl?.querySelector('.scope-button') as HTMLElement | null)?.focus();
  }

  // Keep the active row on something pickable as the filter changes.
  $effect(() => {
    void filter;
    if (!pickable.includes(active)) active = pickable[0] ?? 0;
  });

  function move(delta: number) {
    if (!pickable.length) return;
    const at = pickable.indexOf(active);
    const next = pickable[Math.max(0, Math.min(pickable.length - 1, (at < 0 ? 0 : at) + delta))];
    active = next;
    void tick().then(() => document.getElementById(`scope-item-${next}`)?.scrollIntoView({ block: 'nearest' }));
  }

  const run = (command: BranchViewCommand, target: BranchCommandTarget = {}) => vscode.postMessage({ type: 'runCommand', payload: { command, ...target } });
  const copy = (text: string) => vscode.postMessage({ type: 'copyToClipboard', payload: { text } });

  function checkout(item: Item) {
    if (item.kind !== 'ref' || !item.branch || item.isCurrent) return;
    const b = item.branch;
    close();
    run(b.remote ? 'checkoutRemoteBranch' : 'checkoutBranch', { branch: { name: b.name, ...(b.remote ? { remote: b.remote } : {}) } });
  }

  function compare(item: Item) {
    if (item.kind !== 'ref' || item.isCurrent) return;
    close(false);
    onCompare(item.value, item.label);
  }

  function showMenu(item: Item, at: { x: number; y: number }) {
    if (item.kind !== 'ref' || !item.branch) return;
    const items = branchMenuItems(item.branch, current?.name ?? null, run, copy);
    menu = items.length ? { ...at, items } : null;
  }

  // One click shows the branch; a double-click checks it out, so the click
  // waits until a second one can't come any more.
  const CLICK_DELAY_MS = 250;
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  function onItemClick(e: MouseEvent, item: Item) {
    if (item.kind === 'group') return;
    if (clickTimer) clearTimeout(clickTimer);
    clickTimer = null;
    if (e.detail > 1) {
      checkout(item);
      return;
    }
    const value = item.value;
    // Without a branch to check out, a double-click means nothing: no wait.
    if (item.kind === 'mode' || !item.branch || item.isCurrent) { pick(value); return; }
    clickTimer = setTimeout(() => { clickTimer = null; pick(value); }, CLICK_DELAY_MS);
  }
  $effect(() => () => { if (clickTimer) clearTimeout(clickTimer); });

  function onKeydown(e: KeyboardEvent) {
    const item = items[active];
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(1); break;
      case 'ArrowUp': e.preventDefault(); move(-1); break;
      case 'PageDown': e.preventDefault(); move(8); break;
      case 'PageUp': e.preventDefault(); move(-8); break;
      case 'Enter':
        e.preventDefault();
        if (!item || item.kind === 'group') break;
        if (e.ctrlKey || e.metaKey) checkout(item);
        else if (e.altKey) compare(item);
        else pick(item.value);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        if (menu) menu = null;
        else close();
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

  // Any press outside the picker closes it, the rest of its own row included (the blank space,
  // the ↓/↑ counts). The button toggles it itself.
  function onWindowPointerDown(e: PointerEvent) {
    if (!open || menu) return;
    const target = e.target instanceof Node ? e.target : null;
    if (target && (pickerEl?.contains(target) || rootEl?.querySelector('.scope-button')?.contains(target))) return;
    close(false);
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} />

<div class="scope-bar" bind:this={rootEl}>
  <button
    class="scope-button"
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={() => (open ? close() : openPicker())}
    use:tooltip={t('scope.pickerTooltip')}
  >
    <i class="codicon codicon-git-branch scope-icon"></i>
    {#if focus === CURRENT_BRANCH_FOCUS && headName}
      <span class="scope-kind">{t('scope.thisBranchPrefix')}</span>
      <span class="scope-label scope-name">{headName}</span>
    {:else}
      <span class="scope-label">{scopeLabel(focus)}</span>
    {/if}
    <i class="codicon codicon-chevron-down"></i>
  </button>
  <span class="spacer"></span>
  {#if current && current.behind > 0}
    <button
      bind:this={behindEl}
      class="count-chip behind"
      disabled={integrator.busy || (!sync && !upstreamTip)}
      aria-busy={integrator.busy}
      aria-haspopup={sync && sync.ahead > 0 ? 'menu' : undefined}
      onclick={onBehindClick}
      oncontextmenu={onBehindMenu}
      use:tooltip={() => (integrator.busy ? t('sync.busy') : sync ? bringInTooltip(sync) : t('scope.behindTooltip', { count: current.behind }))}
      aria-label={t('toolbar.behindCount', { count: current.behind })}
    >{#if integrator.busy}<i class="codicon codicon-loading codicon-modifier-spin chip-spin"></i>{:else}↓{/if}{current.behind}</button>
  {/if}
  {#if current && current.ahead > 0}
    <button
      class="count-chip ahead"
      disabled={!commitStore.headHash}
      onclick={() => { if (commitStore.headHash) onJump(commitStore.headHash); }}
      use:tooltip={t('scope.aheadTooltip', { count: current.ahead })}
      aria-label={t('toolbar.aheadCount', { count: current.ahead })}
    >↑{current.ahead}</button>
  {/if}

  {#if open}
    <div class="picker" bind:this={pickerEl} role="dialog" aria-label={t('scope.pickerTooltip')}>
      <div class="picker-filter">
        <input
          bind:this={inputEl}
          bind:value={filter}
          type="text"
          placeholder={t('scope.filter')}
          aria-label={t('scope.filter')}
          aria-controls="scope-list"
          aria-activedescendant={pickable.length ? `scope-item-${active}` : undefined}
          onkeydown={onKeydown}
        />
      </div>
      <div class="picker-list" id="scope-list" role="listbox" aria-label={t('scope.pickerTooltip')}>
        {#each items as item, i (i + ':' + (item.kind === 'group' ? item.label : item.value))}
          {#if item.kind === 'group'}
            <div class="picker-group" role="presentation">{item.label}</div>
          {:else}
            {@const selected = item.value === focus}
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
              <i class="codicon codicon-{item.icon} row-icon" style={item.kind === 'ref' ? `color: ${item.color};` : ''}></i>
              <span class="row-label" class:current={item.kind === 'ref' && item.isCurrent}>{item.label}</span>
              <span class="row-sub">{item.sub}</span>
              {#if item.kind === 'ref' && item.ahead > 0}<span class="row-count ahead">↑{item.ahead}</span>{/if}
              {#if item.kind === 'ref' && item.behind > 0}<span class="row-count behind">↓{item.behind}</span>{/if}
              {#if selected}<i class="codicon codicon-check row-check"></i>{/if}
              {#if item.kind === 'ref' && !item.isCurrent}
                <button
                  class="row-compare"
                  tabindex="-1"
                  aria-label={t('scope.compare', { ref: item.label, current: current?.name ?? 'HEAD' })}
                  use:tooltip={t('scope.compare', { ref: item.label, current: current?.name ?? 'HEAD' })}
                  onclick={(e) => { e.stopPropagation(); compare(item); }}
                  ondblclick={(e) => e.stopPropagation()}
                ><i class="codicon codicon-git-compare"></i></button>
              {/if}
            </div>
          {/if}
        {/each}
        {#if pickable.length === 0}
          <div class="picker-empty">{t('scope.noMatch')}</div>
        {/if}
      </div>
      <div class="picker-hint">{t('scope.hint')}</div>
    </div>
  {/if}
</div>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} compact onClose={() => { menu = null; if (open) inputEl?.focus(); }} />
{/if}

<style>
  .scope-bar {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    height: 28px;
    padding: 0 8px 0 6px;
    font-size: 12px;
    border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128, 128, 128, 0.2));
  }

  .scope-button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 70%;
    height: 22px;
    padding: 0 3px 0 6px;
    background: var(--vscode-dropdown-background, transparent);
    color: var(--vscode-dropdown-foreground, inherit);
    border: 1px solid var(--vscode-dropdown-border, rgba(128, 128, 128, 0.35));
    border-radius: 4px;
    font: inherit;
    cursor: pointer;
  }

  .scope-button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .scope-icon { color: var(--vscode-gitDecoration-addedResourceForeground, #4ec9b0); }
  .scope-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .scope-kind { flex-shrink: 0; color: var(--vscode-descriptionForeground); white-space: nowrap; }
  .scope-name { font-weight: 600; }
  .spacer { flex: 1; }

  .chip-spin { font-size: 11px; margin-right: 2px; }
  .count-chip {
    height: 20px;
    padding: 0 6px;
    border: none;
    border-radius: 10px;
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .count-chip:disabled { cursor: default; opacity: 0.7; }
  .count-chip.behind { color: var(--graph-incoming, #75beff); background: color-mix(in srgb, var(--graph-incoming, #75beff) 16%, transparent); }
  .count-chip.ahead { color: var(--graph-outgoing, #e8a33d); background: color-mix(in srgb, var(--graph-outgoing, #e8a33d) 16%, transparent); }

  .picker {
    position: absolute;
    top: 27px;
    left: 4px;
    right: 4px;
    z-index: 50;
    display: flex;
    flex-direction: column;
    max-height: min(420px, 70vh);
    background: var(--vscode-quickInput-background, var(--vscode-editorWidget-background, #252526));
    color: var(--vscode-quickInput-foreground, inherit);
    border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35));
    border-radius: 6px;
    box-shadow: 0 8px 24px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.5));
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
    padding: 6px 10px 3px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--vscode-descriptionForeground);
  }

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
  .row-label.current { font-weight: 600; }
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
    padding: 4px 10px 5px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25));
  }
</style>
