<script lang="ts">
  /**
   * The sidebar graph's scope bar: one control in two halves, the checked-out
   * branch ("✓ dev", filled like its label in the graph; a click goes back to
   * it when the graph shows something else) and "showing <what>", the picker
   * for what the graph shows (This branch: the checked-out branch and its
   * upstream, the default, named by the branch alone; All branches; or any one
   * branch or tag; blue when it is not the checked-out branch), then the
   * commits waiting to pull (↓) and push (↑): the shown branch's when it is
   * another local branch (↓ fast-forwards it where it is, checked out or
   * not), else the checked-out branch's. The picker lists the branches by group, filterable, with
   * their lane colour and ahead/behind counts: click shows one, double-click
   * checks it out, ⇄ compares it with the current branch, right-click opens
   * the branch menu (the Branches view's). Above them, when there are linked
   * worktrees, the Worktrees group: one row per folder (click shows its
   * history, double-click or the window button opens it, right-click the
   * worktree menu), then Add Worktree and, when a folder is gone, Prune. Each
   * group folds (remotes and tags start folded; remembered in uiPrefs), and a
   * filter shows every match whatever is folded. A branch menu's Compare
   * with... opens the same picker (RefPicker) to pick what to compare it with
   * (Local, remotes, Tags; a typed commit too); the files show in the
   * Branches view. The search button at the right end hands the row to the
   * search field (SidebarSearch) until the search ends.
   */
  import { CURRENT_BRANCH_FOCUS } from '@shared/graph/focus';
  import type { BranchViewCommand } from '@shared/protocol/messages';
  import { commitStore, branchRefLabel } from '../../lib/stores/commits.svelte';
  import { branchStore } from '../../lib/stores/branches.svelte';
  import { graphColorsStore } from '../../lib/stores/graph-colors.svelte';
  import { refLaneColors, WORKTREE_COLOR } from '../../lib/graph/lane-colors';
  import { getVsCodeApi } from '../../lib/vscode-api';
  import { t } from '../../lib/i18n/index.svelte';
  import { tooltip } from '../../lib/actions/tooltip';
  import { branchMenuItems, MENU_SEPARATOR, type BranchCommandTarget } from '../../lib/branch-menu';
  import type { BranchInfo } from '../../lib/types';
  import { worktreeMenuItems, worktreeName } from '../../lib/worktree-menu';
  import ContextMenu, { type MenuItem } from '../common/ContextMenu.svelte';
  import RefPicker, { type RowButton } from './RefPicker.svelte';
  import { pickerItems, refSections, showable, type PickerItem, type RefSource, type ShowableItem } from '../../lib/ref-picker';
  import { bringIn, bringInItems, bringInTooltip, branchTipHash, integrator, upstreamSync, upstreamTipHash } from '../../lib/upstream-sync.svelte';
  import { uiPrefs } from '../../lib/stores/uiPrefs.svelte';
  import { modalStore } from '../../lib/stores/modals.svelte';
  import { branchCreatorStore } from '../../lib/stores/branch-creators.svelte';

  let { onJump, onCompare, onSearch }: {
    /** Select and scroll to a commit (a count chip: the newest commit it counts). */
    onJump: (hash: string) => void;
    /** Compare `ref` (a full ref) with the checked-out branch. */
    onCompare: (ref: string, label: string) => void;
    /** The search button: the search field takes the bar's place. */
    onSearch?: () => void;
  } = $props();

  const vscode = getVsCodeApi();

  const current = $derived(branchStore.currentBranch && !branchStore.currentBranch.remote ? branchStore.currentBranch : undefined);
  const focus = $derived(commitStore.focusBranch);

  // What "This branch" stands for: the checked-out branch, or HEAD's short hash when detached.
  const headName = $derived(current?.name ?? (branchStore.head.detached && branchStore.head.hash ? branchStore.head.hash.slice(0, 7) : ''));

  /** The graph shows something other than the checked-out branch (the "showing" half turns blue). */
  const laneColors = $derived(refLaneColors(commitStore.commits, commitStore.dots, graphColorsStore.palette));

  /** The checked-out branch's lane colour in the graph; kept while the graph shows
   *  something without it (another branch), so its half doesn't change colour. */
  let checkedOutColor = $state<string | undefined>();
  let checkedOutColorOf = '';
  $effect(() => {
    const name = current?.name ?? '';
    const color = name ? laneColors[name] : undefined;
    if (color) checkedOutColor = color;
    else if (name !== checkedOutColorOf) checkedOutColor = undefined;
    checkedOutColorOf = name;
  });

  const elsewhere = $derived(!!headName && focus !== CURRENT_BRANCH_FOCUS && !(current && focus === `refs/heads/${current.name}`));

  function scopeLabel(ref: string | null): string {
    if (ref === CURRENT_BRANCH_FOCUS) return headName || t('scope.thisBranch');
    if (ref === null) return t('scope.showingAll');
    // A detached worktree's history starts at its commit.
    if (/^[0-9a-f]{40}$/.test(ref)) return ref.slice(0, 7);
    return branchRefLabel(ref).replace(/^refs\/tags\//, '');
  }

  // ---- Count chips ----
  /** The upstream's tip, when it is in the loaded graph. */
  const upstreamTip = $derived(upstreamTipHash(current?.upstream));

  /** The local branch the graph shows when it is not the checked-out one: the chips are its own. */
  const shown = $derived.by(() => {
    if (!focus?.startsWith('refs/heads/')) return undefined;
    const name = focus.slice('refs/heads/'.length);
    if (current?.name === name) return undefined;
    return branchStore.branches.find(b => !b.remote && b.name === name);
  });
  /** Whose ↓/↑ the chips show. */
  const chips = $derived(shown ?? current);
  /** The shown branch has an upstream to fast-forward to (not gone). */
  const shownTracks = $derived(!!shown?.upstream && !shown.upstreamGone);
  const shownUpstreamTip = $derived(shownTracks ? upstreamTipHash(shown!.upstream) : null);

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
    if (shown) { if (shownTracks) menu = { x: e.clientX, y: e.clientY, items: shownBehindItems(shown) }; return; }
    if (sync) menu = { x: e.clientX, y: e.clientY, items: bringInItems(sync, upstreamTip ? showIncoming : undefined) };
  }

  // The shown (not checked-out) branch: the extension fast-forwards it where it
  // is (only the ref, or in the worktree that has it). A diverged one can only
  // be merged or rebased once checked out, so its click shows the incoming commits.
  const fastForwardShown = (b: BranchInfo) => run('fastForwardBranch', { branch: { name: b.name } });
  const showShownIncoming = () => { if (shownUpstreamTip) onJump(shownUpstreamTip); };

  function shownBehindItems(b: BranchInfo): MenuItem[] {
    const items: MenuItem[] = b.ahead === 0
      ? [{ label: t('sync.ff', { branch: b.name, upstream: b.upstream! }), icon: 'arrow-down', action: () => fastForwardShown(b) }]
      : [{ label: t('branches.fastForwardDiverged', { upstream: b.upstream! }), icon: 'arrow-down', disabled: true, action: () => {} }];
    if (shownUpstreamTip) items.push(MENU_SEPARATOR, { label: t('sync.showIncoming'), icon: 'eye', action: showShownIncoming });
    return items;
  }

  function onShownBehindClick(b: BranchInfo) {
    if (b.ahead === 0) fastForwardShown(b);
    else showShownIncoming();
  }

  function shownBehindTooltip(b: BranchInfo): string {
    const vars = { branch: b.name, upstream: b.upstream!, behind: b.behind, ahead: b.ahead, count: b.behind, plural: b.behind === 1 ? '' : 's' };
    return b.ahead === 0 ? t('scope.ffShownTooltip', vars) : t('scope.divergedShownTooltip', vars);
  }

  /** The newest commit the ↑ chip counts: the shown branch's tip, else HEAD. */
  const aheadTip = $derived(shown ? branchTipHash(shown.name) : commitStore.headHash);

  // ---- Picker ----
  /** Under the bar, across the view. */
  const PLACEMENT = 'top: 31px; left: 4px; right: 4px; max-height: min(420px, 70vh);';
  let open = $state(false);
  /** Compare Branches' "compare with" pick: the branch to compare (else the scope pick). */
  let compareBase = $state<string | null>(null);
  let buttonEl = $state<HTMLButtonElement>();
  /** Both halves: a press on either one toggles the picker itself, so the picker ignores it. */
  let controlEl = $state<HTMLDivElement>();
  let menu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);

  const collapsedOf = (key: string) => uiPrefs.pickerGroups[key];

  // The pictures of who each branch is attributed to, asked for while the
  // picker is open (again when the branches change).
  $effect(() => {
    if (open) branchCreatorStore.load(branchStore.branches);
  });

  function refSource(exclude?: string): RefSource {
    return {
      branches: branchStore.branches,
      tags: branchStore.tags.map(tg => tg.name),
      colors: laneColors,
      worktreeOf: name => branchStore.worktreeOf(name)?.path,
      upstream: current?.upstream,
      exclude,
    };
  }

  function scopeItems(filter: string): PickerItem[] {
    return pickerItems(filter, collapsedOf, (b) => {
      const { q } = b;
      const fg = 'var(--vscode-foreground)';
      if (!q) {
        b.push({ kind: 'mode', value: CURRENT_BRANCH_FOCUS, label: t('scope.thisBranch'), name: headName, sub: '', icon: 'target' });
        b.push({ kind: 'mode', value: null, label: t('scope.allBranches'), sub: '', icon: 'list-flat' });
      }
      // Worktrees first: there are few of them, and each is a place to go to. Only with linked ones.
      if (branchStore.worktrees.length > 1) {
        const here = branchStore.hereWorktree;
        const rows: PickerItem[] = [];
        for (const w of branchStore.worktrees) {
          const isHere = w === here;
          const name = worktreeName(w.path);
          const at = w.detached ? t('worktree.detachedAt', { hash: w.hash.slice(0, 7) }) : w.branch;
          if (q && ![name, w.path, at].some(s => s.toLowerCase().includes(q))) continue;
          const state = isHere ? t('worktree.here') : w.prunable ? t('worktree.missing') : w.locked ? t('worktree.locked') : '';
          rows.push({
            kind: 'worktree', wt: w, here: isHere, label: name,
            value: isHere ? CURRENT_BRANCH_FOCUS : w.detached ? w.hash : `refs/heads/${w.branch}`,
            icon: w.prunable ? 'warning' : w.locked ? 'lock' : w.isMain ? 'home' : 'worktree',
            color: isHere ? fg : WORKTREE_COLOR,
            sub: state ? `${at} · ${state}` : at,
          });
        }
        const count = rows.length;
        if (!q) {
          rows.push({ kind: 'action', value: 'addWorktree', label: t('worktree.addAction'), icon: 'add' });
          if (branchStore.worktrees.some(w => w.prunable)) rows.push({ kind: 'action', value: 'pruneWorktrees', label: t('worktree.prune'), icon: 'clear-all' });
        }
        b.section('worktrees', t('sidebar.worktrees'), rows, count);
      }
      refSections(refSource(), b);
    });
  }

  const compareItems = (filter: string) => pickerItems(filter, collapsedOf, b => refSections(refSource(compareBase ?? undefined), b));

  /** This window's worktree stands for This branch, which has its own row (and its own check mark). */
  const isSelected = (it: PickerItem) => showable(it) && it.value === focus && !(it.kind === 'worktree' && it.here);

  function openPicker(base: string | null = null) {
    compareBase = base;
    menu = null;
    open = true;
  }

  function close(refocus = true) {
    open = false;
    compareBase = null;
    if (refocus) buttonEl?.focus();
  }

  const run = (command: BranchViewCommand, target: BranchCommandTarget = {}) => vscode.postMessage({ type: 'runCommand', payload: { command, ...target } });
  const copy = (text: string) => vscode.postMessage({ type: 'copyToClipboard', payload: { text } });

  function openWorktree(item: ShowableItem) {
    if (item.kind !== 'worktree' || item.here || item.wt.prunable) return;
    close(false);
    vscode.postMessage({ type: 'openWorktreeInNewWindow', payload: { path: item.wt.path } });
  }

  function runAction(item: Extract<PickerItem, { kind: 'action' }>) {
    close(false);
    if (item.value === 'addWorktree') vscode.postMessage({ type: 'worktreeAddModalRequest', payload: {} });
    else run('pruneWorktrees');
  }

  const worktreeActions = {
    open: (path: string) => { close(false); vscode.postMessage({ type: 'openWorktreeInNewWindow', payload: { path } }); },
    reveal: (path: string) => vscode.postMessage({ type: 'revealWorktree', payload: { path } }),
    copy,
    remove: (path: string, branch: string) => { close(false); modalStore.openRemoveWorktree(path, branch); },
    prune: () => { close(false); run('pruneWorktrees'); },
  };

  function checkout(item: ShowableItem) {
    if (item.kind !== 'ref' || !item.branch || item.isCurrent) return;
    const b = item.branch;
    close();
    run(b.remote ? 'checkoutRemoteBranch' : 'checkoutBranch', { branch: { name: b.name, ...(b.remote ? { remote: b.remote } : {}) } });
  }

  function compare(item: ShowableItem) {
    if (item.kind !== 'ref' || item.isCurrent) return;
    close(false);
    onCompare(item.value, item.label);
  }

  function pickScope(item: ShowableItem) {
    open = false;
    commitStore.focusOnBranch(item.value);
  }

  /** The checked-out half: back to the checked-out branch, or the picker when the graph already shows it. */
  function onCapClick() {
    if (elsewhere) { close(false); commitStore.focusOnBranch(CURRENT_BRANCH_FOCUS); }
    else if (open) close();
    else openPicker();
  }

  /** Compare Branches with the picked ref (or a typed revision); the files show in the Branches view. */
  function compareWith(name: string) {
    const base = compareBase;
    close(false);
    if (base) vscode.postMessage({ type: 'compareRefs', payload: { base, compare: name } });
  }

  function scopeMenu(item: ShowableItem): MenuItem[] {
    if (item.kind === 'ref' && item.branch) {
      return branchMenuItems(item.branch, current?.name ?? null, run, copy, { compareWith: b => openPicker(b.name) });
    }
    if (item.kind === 'worktree') return worktreeMenuItems(item.wt, item.here, worktreeActions);
    return [];
  }

  function scopeButtons(item: ShowableItem): RowButton[] {
    if (item.kind === 'ref' && !item.isCurrent) {
      const label = t('scope.compare', { ref: item.label, current: current?.name ?? 'HEAD' });
      return [{ icon: 'git-compare', label, action: () => compare(item) }];
    }
    if (item.kind === 'worktree' && !item.here && !item.wt.prunable) {
      return [{ icon: 'empty-window', label: t('worktree.openInNewWindow'), action: () => openWorktree(item) }];
    }
    return [];
  }

  function scopeHint(item: PickerItem | undefined, filtering: boolean): string {
    if (item?.kind === 'worktree') return t('scope.hintWorktree');
    if (item?.kind === 'group' && !filtering) return t('scope.hintGroup');
    return t('scope.hint');
  }
</script>

<div class="scope-bar">
  <!-- One control, two halves: the checked-out branch, then what the graph shows (the picker). -->
  <div class="scope-control" class:elsewhere style:--checked-out={checkedOutColor} bind:this={controlEl}>
    {#if headName}
      <button
        class="scope-cap"
        onclick={onCapClick}
        use:tooltip={elsewhere ? t('scope.checkedOutBack', { name: headName }) : t('scope.checkedOut', { name: headName })}
        aria-label={elsewhere ? t('scope.checkedOutBack', { name: headName }) : t('scope.checkedOut', { name: headName })}
      ><span class="cap-check" aria-hidden="true">✓</span><span class="cap-name">{headName}</span></button>
    {/if}
    <button
      bind:this={buttonEl}
      class="scope-button"
      aria-haspopup="dialog"
      aria-expanded={open}
      onclick={() => (open ? close() : openPicker())}
      use:tooltip={t('scope.pickerTooltip')}
    >
      <span class="scope-kind">{t('scope.showing')}</span>
      <span class="scope-label scope-name">{scopeLabel(focus)}</span>
      <i class="codicon codicon-chevron-down"></i>
    </button>
  </div>
  <span class="spacer"></span>
  {#if shown}
    {#if shown.behind > 0}
      <button
        class="count-chip behind"
        disabled={!shownTracks || (shown.ahead > 0 && !shownUpstreamTip)}
        onclick={() => onShownBehindClick(shown!)}
        oncontextmenu={onBehindMenu}
        use:tooltip={() => shownBehindTooltip(shown!)}
        aria-label={t('toolbar.behindCount', { count: shown.behind })}
      >↓{shown.behind}</button>
    {/if}
  {:else if current && current.behind > 0}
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
  {#if chips && chips.ahead > 0}
    <button
      class="count-chip ahead"
      disabled={!aheadTip}
      onclick={() => { if (aheadTip) onJump(aheadTip); }}
      use:tooltip={shown ? t('scope.aheadShownTooltip', { count: chips.ahead, branch: chips.name }) : t('scope.aheadTooltip', { count: chips.ahead })}
      aria-label={t('toolbar.aheadCount', { count: chips.ahead })}
    >↑{chips.ahead}</button>
  {/if}
  {#if onSearch}
    <button
      class="search-btn"
      onclick={() => { close(false); onSearch(); }}
      use:tooltip={t('scope.searchTooltip')}
      aria-label={t('scope.searchTooltip')}
    ><i class="codicon codicon-search"></i></button>
  {/if}

  {#if open}
    <!-- A new pick (scope, or compare with another base) starts afresh. -->
    {#key compareBase}
      {#if compareBase}
        <RefPicker
          build={compareItems}
          placement={PLACEMENT}
          label={t('compare.pickerTitle', { base: compareBase })}
          title={t('compare.pickerTitle', { base: compareBase })}
          placeholder={t('compare.pickerFilter')}
          hint={() => t('compare.pickerHint')}
          emptyText={(text) => (text ? t('compare.pickerTyped', { text }) : t('scope.noMatch'))}
          onPick={(item) => compareWith(item.label)}
          onSubmitText={compareWith}
          onToggleGroup={(key, collapsed) => uiPrefs.setPickerGroupCollapsed(key, collapsed)}
          onClose={close}
          ignore={controlEl}
        />
      {:else}
        <RefPicker
          build={scopeItems}
          placement={PLACEMENT}
          label={t('scope.pickerTooltip')}
          placeholder={t('scope.filter')}
          hint={scopeHint}
          {isSelected}
          onPick={pickScope}
          onDouble={(item) => (item.kind === 'worktree' ? openWorktree(item) : checkout(item))}
          canDouble={(item) => (item.kind === 'worktree' ? !item.here && !item.wt.prunable : item.kind === 'ref' && !!item.branch && !item.isCurrent)}
          onAlt={compare}
          onAction={runAction}
          rowButtons={scopeButtons}
          menuFor={scopeMenu}
          onToggleGroup={(key, collapsed) => uiPrefs.setPickerGroupCollapsed(key, collapsed)}
          onClose={close}
          ignore={controlEl}
        />
      {/if}
    {/key}
  {/if}
</div>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} compact onClose={() => { menu = null; }} />
{/if}

<style>
  .scope-bar {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    box-sizing: border-box;
    height: 32px;
    /* The control lines up with the view header's chevron, and clears the line under it. */
    padding: 2px 8px 4px 13px;
    font-size: 12px;
    border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128, 128, 128, 0.2));
  }

  /* One box, two halves: the checked-out branch (filled like its label in the
     graph) and what the graph shows. When it shows something else, the box and
     the "showing" half turn blue. */
  .scope-control {
    --elsewhere: var(--vscode-textLink-foreground, #3794ff);
    display: inline-flex;
    align-items: stretch;
    min-width: 0;
    max-width: 80%;
    height: 22px;
    box-sizing: border-box;
    background: var(--vscode-dropdown-background, transparent);
    color: var(--vscode-dropdown-foreground, inherit);
    border: 1px solid var(--vscode-dropdown-border, rgba(128, 128, 128, 0.35));
    border-radius: 4px;
    overflow: hidden;
  }

  .scope-control.elsewhere { border-color: var(--elsewhere); }

  .scope-cap,
  .scope-button {
    display: inline-flex;
    align-items: center;
    min-width: 0;
    margin: 0;
    background: transparent;
    color: inherit;
    border: none;
    border-radius: 0;
    font: inherit;
    cursor: pointer;
  }

  .scope-cap {
    flex-shrink: 1;
    max-width: 45%;
    gap: 3px;
    padding: 0 7px 0 5px;
    /* Its lane colour in the graph (set on .scope-control), like its label there. */
    background: color-mix(in srgb, var(--checked-out, var(--vscode-gitDecoration-addedResourceForeground, #4ec9b0)) 45%, transparent);
    color: #fff;
    font-weight: 600;
  }

  .scope-cap:hover { background: color-mix(in srgb, var(--checked-out, var(--vscode-gitDecoration-addedResourceForeground, #4ec9b0)) 68%, transparent); }
  /* The same ✓ (U+2713, text) as the view's own header, "Graphx  ✓ dev". */
  .cap-check { flex-shrink: 0; }
  .cap-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .scope-button {
    flex: 1 1 auto;
    gap: 4px;
    padding: 0 3px 0 6px;
  }

  .scope-control.elsewhere .scope-button {
    background: color-mix(in srgb, var(--elsewhere) 16%, transparent);
  }

  .scope-cap:focus-visible,
  .scope-button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .scope-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .scope-kind { flex-shrink: 0; color: var(--vscode-descriptionForeground); white-space: nowrap; }
  .scope-name { font-weight: 600; }

  :global(body.vscode-light) .scope-cap { background: color-mix(in srgb, var(--checked-out, var(--vscode-gitDecoration-addedResourceForeground, #4ec9b0)) 55%, #fff); color: #000; }
  :global(body.vscode-high-contrast) .scope-cap { background: transparent; color: inherit; border-right: 1px solid var(--checked-out, var(--vscode-gitDecoration-addedResourceForeground, #4ec9b0)); }
  .spacer { flex: 1; }

  .chip-spin { font-size: 11px; margin-right: 2px; }

  /* The size of the view's own toolbar buttons. */
  .search-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    margin-right: -3px;
    padding: 0;
    background: none;
    border: none;
    border-radius: 4px;
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
    font-size: 16px;
    cursor: pointer;
  }

  .search-btn:hover { background: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, 0.31)); }
  .search-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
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
</style>
