<script lang="ts">
  import { modals } from '../../lib/lazy-modals';
  import { shortHash } from '../../lib/utils/hash-abbrev.svelte';
  import { dateFormatStore } from '../../lib/stores/date-format.svelte';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { commitStore, workingChangeCounts } from '../../lib/stores/commits.svelte';
  import { branchStore } from '../../lib/stores/branches.svelte';
  import { uiStore } from '../../lib/stores/ui.svelte';
  import { getVsCodeApi } from '../../lib/vscode-api';
  import { t } from '../../lib/i18n/index.svelte';
  import { displayName } from '../../lib/utils/github-login';
  import { avatarStore } from '../../lib/stores/avatars.svelte';
  import { buildLinkD, buildPathD, buildScene, type GraphGeometry } from '../../lib/graph/scene';
  import { distanceToPolyline, flattenPathD, lineOwner, pathXAt } from '../../lib/graph/line-hit';
  import { GraphPainter } from '../../lib/graph/paint';
  import { commitMenuItems, uncommittedMenuItems, type CommitMenuContext } from '../../lib/graph/commit-menu';
  import { signatureStore } from '../../lib/stores/signatures.svelte';
  import { requestDirtyState } from '../../lib/utils/dirty-check';
  import { resolveGraphColor } from '../../lib/utils/graph-color';
  import { graphColorsStore } from '../../lib/stores/graph-colors.svelte';
  import ContextMenu from '../common/ContextMenu.svelte';
  import type { MenuItem } from '../common/ContextMenu.svelte';
  import { modalStore } from '../../lib/stores/modals.svelte';
  import { bodyStore } from '../../lib/stores/bodies.svelte';
  import type { Commit, GraphLinkData, GraphPathData } from '../../lib/types';
  import { tooltip } from '../../lib/actions/tooltip';
  import type { DirtyPayload } from '../../lib/utils/dirty-payload';
  import { resolveDrop } from '../../lib/utils/dragDrop';
  import { computeNavigationTarget, computeScrollTop, computeJumpTarget, isRowOffscreen, type ScrollAlign } from '../../lib/graph-navigation';
  import { isNearBottom } from '../../lib/utils/auto-load';
  import LinkifiedText from '../common/LinkifiedText.svelte';
  import CommitHoverPanel from '../sidebar/CommitHoverPanel.svelte';
  import HoverCard from './HoverCard.svelte';
  import Avatar from '../common/Avatar.svelte';
  import { labelCard, dotCard, type LabelCard } from '../../lib/graph/cards';
  import { bringIn, incomingCommitItems, upstreamSync } from '../../lib/upstream-sync.svelte';
  import type { NodeState } from '../../lib/graph/scene';
  import { CURRENT_BRANCH_FOCUS } from '@shared/graph/focus';
  import type { Snippet } from 'svelte';
  import type { Ref } from '../../lib/types';
  import { dispatchInteractiveRebase } from '../../lib/interactive-rebase';
  import { onAnyMessage } from '../../lib/host';


  interface Props {
    searchMatchedHashes?: Set<string> | null;
    searchNavigateHash?: string | null;
    /** Scroll a row into view without the search highlight (Show in Graph). */
    revealRequest?: { hash: string; nonce: number } | null;
    bisectActive?: boolean;
    bisectCulpritHash?: string | null;
    remoteFilter?: string[];
    headJumpNonce?: number;
    onHeadOffscreenChange?: (offscreen: boolean) => void;
    /** Narrow layout (the sidebar): graph / message / avatar / short-age
     *  columns with no header row, no SHA or full date; no details panel below it. */
    compact?: boolean;
    /** Double-click (or Enter) on a commit row calls this instead of checking
     *  out: the sidebar uses it to show the commit's changed files. */
    onCommitOpen?: (hash: string) => void;
    /** The sidebar's open commit: `expandedPanel` (its files) shows under its
     *  row, `expandedHeight` pixels tall, and the rows below move down. */
    expandedHash?: string | null;
    expandedHeight?: number;
    expandedPanel?: Snippet;
    /** ← or Escape on the open commit. */
    onCommitClose?: () => void;
  }

  let { searchMatchedHashes = null, searchNavigateHash = null, revealRequest = null, bisectActive = false, bisectCulpritHash = null, remoteFilter = [], headJumpNonce = 0, onHeadOffscreenChange = () => {}, compact = false, onCommitOpen, expandedHash = null, expandedHeight = 0, expandedPanel, onCommitClose }: Props = $props();

  const vscode = getVsCodeApi();

  let contextMenu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);
  let contextMenuHash = $state<string | null>(null);
  let dragSourceBranch = $state<string | null>(null);
  let dragOverBranch = $state<string | null>(null);
  const worktreeBranches = $derived(new Set(branchStore.otherWorktrees.filter(w => !w.detached).map(w => w.branch)));

  // Maps for O(1) local branch lookup (replaces repeated branches.find())
  const localBranchMap = $derived(new Map(branchStore.branches.filter(b => !b.remote).map(b => [b.name, b])));
  const upstreamBranchMap = $derived(new Map(branchStore.branches.filter(b => !b.remote && b.upstream).map(b => [b.upstream!, b])));

  // Cache key fingerprint avoids rerunning BFS when commits array is recreated
  // but logically identical (e.g., file watcher refresh while only the synthesized
  // "Uncommitted changes" virtual node body changes — first/last hash, length, and
  // branch sync state stay stable).
  type BranchSets = {
    currentBranchCommits: Set<string>;
    currentBranchLocalOnly: Set<string>;
    currentBranchRemoteAhead: Set<string>;
  };
  let branchSetsCache: { fp: string; value: BranchSets } | null = null;

  // Single pass: build hashIndex once, run all BFS traversals together
  const branchSets = $derived.by<BranchSets>(() => {
    // Walk the graph as drawn: across commits hidden by Simplify/folds (#95).
    const commits = commitStore.graphCommits;
    const empty: BranchSets = { currentBranchCommits: new Set(), currentBranchLocalOnly: new Set(), currentBranchRemoteAhead: new Set() };
    // An author's list doesn't connect (parents left out): no walk to make.
    if (commits.length === 0 || flat) return empty;

    const current = branchStore.currentBranch;
    // HEAD's hash is part of the key: with a dirty tree the first row is always
    // UNCOMMITTED, so an amend (same length, same ends, same ahead count) would
    // otherwise reuse the sets from before it and dim the new HEAD commit.
    const fp = `${commits.length}|${commitStore.hiddenHashes.size}|${commitStore.headHash ?? ''}|${commits[0].hash}|${commits[commits.length - 1].hash}|${current?.name ?? ''}|${current?.upstream ?? ''}|${current?.ahead ?? 0}|${current?.behind ?? 0}`;
    if (branchSetsCache && branchSetsCache.fp === fp) return branchSetsCache.value;

    const hashIndex = new Map<string, number>();
    for (let i = 0; i < commits.length; i++) hashIndex.set(commits[i].hash, i);

    // BFS 1: all commits reachable from HEAD
    const currentBranchCommits = new Set<string>();
    const headCommit = commits.find(c => c.refs.some(r => r.type === 'head'));
    if (headCommit) {
      const queue: string[] = [headCommit.hash];
      let head = 0;
      while (head < queue.length) {
        const hash = queue[head++];
        if (currentBranchCommits.has(hash)) continue;
        currentBranchCommits.add(hash);
        const idx = hashIndex.get(hash);
        if (idx === undefined) continue;
        for (const parent of commits[idx].parents) {
          if (!currentBranchCommits.has(parent)) queue.push(parent);
        }
      }
    }

    const currentBranchLocalOnly = new Set<string>();
    const currentBranchRemoteAhead = new Set<string>();

    if (current?.upstream) {
      const [remote, ...rest] = current.upstream.split('/');
      const remoteBranchName = rest.join('/');
      const remoteTipCommit = commits.find(c => c.refs.some(r => r.type === 'remote-branch' && r.remote === remote && r.name === remoteBranchName));

      if (remoteTipCommit) {
        // BFS 2: commits reachable from upstream tip
        const upstreamReachable = new Set<string>();
        if (current.ahead > 0) {
          const queue: string[] = [remoteTipCommit.hash];
          let head = 0;
          while (head < queue.length) {
            const hash = queue[head++];
            if (upstreamReachable.has(hash)) continue;
            upstreamReachable.add(hash);
            const idx = hashIndex.get(hash);
            if (idx === undefined) continue;
            for (const parent of commits[idx].parents) {
              if (!upstreamReachable.has(parent)) queue.push(parent);
            }
          }
          for (const hash of currentBranchCommits) {
            if (!upstreamReachable.has(hash)) currentBranchLocalOnly.add(hash);
          }
        }

        // BFS 3: commits reachable from upstream tip but not on current branch
        if (current.behind > 0) {
          const queue: string[] = [remoteTipCommit.hash];
          let head = 0;
          while (head < queue.length) {
            const hash = queue[head++];
            if (currentBranchRemoteAhead.has(hash) || currentBranchCommits.has(hash)) continue;
            currentBranchRemoteAhead.add(hash);
            const idx = hashIndex.get(hash);
            if (idx === undefined) continue;
            for (const parent of commits[idx].parents) {
              if (!currentBranchRemoteAhead.has(parent) && !currentBranchCommits.has(parent)) {
                queue.push(parent);
              }
            }
          }
        }
      }
    }

    const value: BranchSets = { currentBranchCommits, currentBranchLocalOnly, currentBranchRemoteAhead };
    branchSetsCache = { fp, value };
    return value;
  });

  const currentBranchCommits = $derived(branchSets.currentBranchCommits);
  const currentBranchLocalOnly = $derived(branchSets.currentBranchLocalOnly);
  const currentBranchRemoteAhead = $derived(branchSets.currentBranchRemoteAhead);

  let bisectBadCommit = $state<string | null>(null);
  let bisectStartBad = $state<string | null>(null);
  let bisectStartGood = $state<string | null>(null);

  $effect(() => {
    if (!bisectActive) {
      bisectBadCommit = null;
      bisectStartBad = null;
      bisectStartGood = null;
    }
  });
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  let interactiveRebaseBase = $state<string | null>(null);
  // Mirror the locally-rendered interactive rebase overlay into modalStore so
  // anyOpen sees it — otherwise the graph's ↑/↓ nav keeps scrolling underneath.
  $effect(() => {
    if (interactiveRebaseBase) { modalStore.openInteractiveRebase(); }
    else { modalStore.closeInteractiveRebase(); }
  });
  let showResetModal = $state(false);
  let resetTarget = $state('');

  // Confirmation modals
  let showRebaseModal = $state(false);
  let rebaseTarget = $state('');

  // Commits to cherry-pick (oldest→newest): one from the commit menu, or the
  // multi-selection. Both open the same modal.
  let cherryPickTargets = $state<string[] | null>(null);

  let showRevertModal = $state(false);
  let revertTarget = $state('');

  // Single target for the shared fixup/squash/amend! modal; null when closed.
  // `message` is the target's full message (prefills the amend! textarea).
  let autosquashTarget = $state<{ hash: string; subject: string; message: string; mode: 'fixup' | 'squash' | 'amend' } | null>(null);

  // Squash selected commits: the validated chain (oldest→newest) when open.
  let squashChain = $state<Commit[] | null>(null);
  // Multi cherry-pick: the selected hashes (oldest→newest) when the modal is open.

  // Interactive-rebase-from-selection state.
  // rebaseTargetBranches: candidates for the branch+dirty modal (branch pick needed).
  // rebaseDirtyBranch: target branch when only dirty handling is needed (current-branch path).
  // pendingRebaseBase: rebase base held across the checkout round-trip until the editor opens.
  let rebaseTargetBranches = $state<string[] | null>(null);
  let rebaseDirtyBranch = $state<string | null>(null);
  let pendingRebaseBase = $state<string | null>(null);
  let showCheckoutCommitModal = $state(false);
  let checkoutCommitHash = $state('');
  // True when the modal checks out the commit itself (detached HEAD), so the
  // branches at it are not offered.
  let checkoutCommitDetached = $state(false);

  function openCheckoutCommitModal(hash: string, detached = false) {
    checkoutCommitHash = hash;
    checkoutCommitDetached = detached;
    showCheckoutCommitModal = true;
  }

  // "Checkout Commit" checks out the commit itself (detached HEAD) even when
  // branches point at it; branch checkout lives in each branch's submenu and on
  // label double-click. A clean tree checks out at once; a dirty one asks how to
  // handle the local changes.
  function checkoutCommitDetachedHead(hash: string) {
    requestDirtyState().then(dirty => {
      if (dirty) { openCheckoutCommitModal(hash, true); }
      else       { vscode.postMessage({ type: 'checkout', payload: { ref: hash, pullAfter: false } }); }
    }).catch(() => {});
  }

  let showPullAfterCheckoutModal = $state(false);
  let pullAfterCheckoutRef = $state('');
  let pullAfterCheckoutBehind = $state(0);

  let showFastForwardModal = $state(false);
  let fastForwardLocalBranch = $state('');
  let fastForwardRemote = $state('');

  let pendingCheckoutDirtyPayload: Record<string, boolean> = {};

  let showWorktreeBlockedModal = $state(false);
  let worktreeBlockedRef = $state('');
  let worktreeBlockedPath = $state('');
  let worktreeBlockedAbsPath = $state('');

  // Keep the right-clicked commit outlined while a follow-up modal opened from
  // its context menu is showing, then drop the outline once every modal closes.
  // Covers both modalStore-managed modals (rendered in App.svelte, so they can't
  // clear contextMenuHash themselves) and the modals rendered locally below.
  // interactiveRebaseBase is only mirrored into modalStore via an $effect (runs
  // after the synchronous menu onClose), so it must be ORed in directly here.
  const anyModalOpen = $derived(
    modalStore.anyOpen
    || showResetModal || showRebaseModal || !!cherryPickTargets || showRevertModal || !!autosquashTarget
    || showCheckoutCommitModal || showFastForwardModal || showPullAfterCheckoutModal || showWorktreeBlockedModal
    || !!squashChain || !!interactiveRebaseBase
    || !!rebaseTargetBranches || !!rebaseDirtyBranch,
  );
  $effect(() => {
    if (!anyModalOpen) { contextMenuHash = null; }
  });

  /**
   * A double-click (or Enter) on a local branch's label: check it out, or, when another
   * worktree has it checked out (git refuses it here), open that worktree's window.
   */
  function checkOutLabel(name: string) {
    const wt = branchStore.worktreeOf(name);
    if (wt) vscode.postMessage({ type: 'openWorktreeInNewWindow', payload: { path: wt.path } });
    else doCheckout(name, false, {}, true);
  }

  function doCheckout(ref: string, pullAfter = false, dirtyPayload: Record<string, boolean> = {}, skipBehindCheck = false) {
    // Check if branch is used by a worktree
    const wt = branchStore.worktreeOf(ref);
    if (wt) {
      worktreeBlockedRef = ref;
      worktreeBlockedAbsPath = wt.path;
      worktreeBlockedPath = uiStore.homeDir && wt.path.startsWith(uiStore.homeDir) ? '~' + wt.path.substring(uiStore.homeDir.length) : wt.path;
      showWorktreeBlockedModal = true;
      return;
    }
    // Check if local branch is behind remote - offer fast-forward
    if (!skipBehindCheck) {
      const branch = localBranchMap.get(ref);
      if (branch?.behind && branch.behind > 0 && branch.upstream) {
        fastForwardLocalBranch = ref;
        fastForwardRemote = branch.upstream;
        pendingCheckoutDirtyPayload = dirtyPayload;
        showFastForwardModal = true;
        return;
      }
    }
    // If dirtyPayload already resolved (from commit modal), skip dirty check
    if (Object.keys(dirtyPayload).length > 0) {
      vscode.postMessage({ type: 'checkout', payload: { ref, pullAfter, ...dirtyPayload } });
      return;
    }
    // Check dirty first, then either checkout directly or show modal
    requestDirtyState().then(dirty => {
      if (dirty) {
        const branchCommit = commitStore.commits.find(c =>
          c.refs.some(r => r.name === ref && (r.type === 'branch' || r.type === 'head'))
        );
        openCheckoutCommitModal(branchCommit?.hash ?? ref);
      } else {
        vscode.postMessage({ type: 'checkout', payload: { ref, pullAfter } });
      }
    }).catch(() => {});
  }

  function doCheckoutRemote(remoteName: string, branchName: string, dirtyPayload: Record<string, boolean> = {}) {
    // Check if a local branch tracks this remote (upstream), or has the same name
    const localBranch = upstreamBranchMap.get(remoteName) ?? localBranchMap.get(branchName);
    if (localBranch) {
      doCheckout(localBranch.name, false, dirtyPayload);
    } else if (Object.keys(dirtyPayload).length > 0) {
      // Dirty already handled - skip dirty check in modal
      modalStore.openCheckoutRemote(remoteName, branchName, false, dirtyPayload);
    } else {
      // No local branch → check dirty, then show create modal
      requestDirtyState()
        .then(dirty => modalStore.openCheckoutRemote(remoteName, branchName, dirty))
        .catch(() => {});
    }
  }

  let isSearchActive = $derived(searchMatchedHashes !== null);

  let displayCommits = $derived(commitStore.commits);
  let displayPaths = $derived(commitStore.paths);
  let displayLinks = $derived(commitStore.links);
  let displayDots = $derived(commitStore.dots);
  let displayLeftMargin = $derived(commitStore.commitLeftMargin);
  /** One author's commits (commitStore.authorFilter): a plain list, no lane layer. */
  const flat = $derived(commitStore.authorFilter !== null);
  /** The message's left padding in that list. */
  const FLAT_PAD = 10;


  // The sidebar uses VS Code's own tree row height (22px) for a denser list.
  const ROW_HEIGHT = $derived(compact ? 22 : 30);
  // Rows of breathing room kept between the selection and the viewport edge when
  // stepping with the arrow keys, so context above/below the selection stays visible.
  const KEYBOARD_NAV_SCROLL_MARGIN_ROWS = 3;
  // Commit nodes are the author's picture (GitLens-style) unless avatars are
  // off, then plain dots. AVATAR_R is the picture's radius; its ring adds ~1px.
  // The sidebar draws plain dots (the author has a column of their own) so it
  // can show which commits are to push and to pull in the node itself.
  const nodeAvatars = $derived(avatarStore.enabled && !compact);
  const AVATAR_R = $derived(compact ? 6.5 : 8);
  // SourceGit uses unitWidth=12 for X coordinates, we scale them up for display:
  // with pictures, far enough apart that neighbouring lanes' rings don't touch.
  // (the builder's lanes are 12 units apart).
  const X_SCALE = $derived(nodeAvatars ? (2 * AVATAR_R + 3) / 12 : compact ? 0.85 : 1.05);
  // The builder puts the first lane at x = 10; on screen it sits just far
  // enough in for its node (10.5px for plain dots, as before).
  const LANE0_UNITS = 10;
  const LANE0_PX = $derived(nodeAvatars ? AVATAR_R + 2 : compact ? 9 : LANE0_UNITS * 1.05);
  // Pixel shift that lands lane 0 there (exactly 0 for plain dots).
  const LANE_SHIFT = $derived(LANE0_PX - LANE0_UNITS * X_SCALE);
  // Expand/collapse chevrons sit in a gutter in front of the graph, reserved
  // only when some row can fold.
  const hasFolds = $derived(displayDots.some(d => d.fold));
  const GUTTER_W = $derived(hasFolds ? 14 : 0);
  const BUFFER_ROWS = 20; // Larger buffer to keep lines visible during scroll

  let container: HTMLDivElement | undefined = $state();
  let scrollTop = $state(0);
  // Hovered row hash, so the row and its pinned meta overlay highlight as one row.
  let hoveredHash = $state<string | null>(null);
  // The rows surface (hover tracking), so the hover panel can tell a return to it.
  let scrollContentEl: HTMLDivElement | undefined = $state();
  let viewportHeight = $state(600);
  // Trail of commits visited during the current run of Ctrl/Cmd jumps, so reversing
  // a jump returns to where we came from. Cleared by any non-jump navigation.
  let navPath = $state<string[]>([]);
  let viewportWidth = $state(800);

  // The date column fits the widest date the current format/locale can produce
  // (relative times are much narrower than a full date), measured in the row
  // font. Falls back to 150px where text can't be measured.
  const DATE_COL_DEFAULT = 150;
  const DATE_COL_MIN = 60;
  const DATE_COL_MAX = 300;
  const DATE_COL_PADDING = 20; // .col-date horizontal padding
  let dateColWidth = $derived.by(() => {
    const samples = dateFormatStore.widthSamples();
    if (!container) return DATE_COL_DEFAULT;
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return DATE_COL_DEFAULT;
    const style = getComputedStyle(container);
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const widest = Math.max(
      ctx.measureText(t('graph.date')).width,
      ...samples.map(s => ctx.measureText(s).width),
    );
    if (!Number.isFinite(widest) || widest <= 0) return DATE_COL_DEFAULT;
    return Math.min(DATE_COL_MAX, Math.max(DATE_COL_MIN, Math.ceil(widest) + DATE_COL_PADDING));
  });

  // Right-side columns (signature slot + sha + date) and the minimum width we
  // always reserve for the commit message. They mirror the fixed CSS widths.
  // The compact (sidebar) layout has just a short age (`2d`). There is no
  // author column: the author is the picture on the commit's node.
  const SIG_SLOT_COL = 16;
  // Fits "11mo" (the widest age, ~30 px at 12 px); a wider font overhangs into the message's padding.
  const COMPACT_AGE_COL = $derived(avatarStore.enabled ? 34 : 38); // 38: last, with the edge's padding
  // The sidebar's author column: a 16 px picture at the right edge, after the age.
  const COMPACT_AVATAR_COL = $derived(avatarStore.enabled ? 24 : 0);
  let RIGHT_COLS_WIDTH = $derived(compact
    ? COMPACT_AGE_COL + COMPACT_AVATAR_COL
    : SIG_SLOT_COL + 75 + dateColWidth);
  let MIN_MESSAGE_WIDTH = $derived(compact ? 80 : 120);

  // In huge repos (e.g. nixpkgs) hundreds of concurrent branches make the graph
  // grow wider than the whole viewport, which would push the commit message off
  // screen and break column alignment. Cap the graph at whatever space is left
  // after the message + right columns; lanes beyond the cap are clipped.
  let maxGraphWidth = $derived(
    Math.max(120, viewportWidth - RIGHT_COLS_WIDTH - MIN_MESSAGE_WIDTH)
  );

  // Bring a row into view when it is off-screen. 'edge' (keyboard stepping)
  // scrolls the minimum amount so the view follows the selection one row at a
  // time; 'center' (search) centers a distant result.
  function scrollHashIntoView(hash: string, align: ScrollAlign) {
    if (!container) return;
    const idx = displayCommits.findIndex(c => c.hash === hash);
    if (idx === -1) return;
    // Keep a few rows of breathing room around the selection when stepping.
    const marginRows = align === 'edge' ? KEYBOARD_NAV_SCROLL_MARGIN_ROWS : 0;
    const next = computeScrollTop(rowTop(idx) / ROW_HEIGHT, ROW_HEIGHT, container.scrollTop, viewportHeight, align, marginRows);
    if (next !== null) container.scrollTop = next;
  }

  // Scroll to search result when navigating
  $effect(() => {
    if (searchNavigateHash && container) {
      navPath = [];
      scrollHashIntoView(searchNavigateHash, 'center');
    }
  });

  // Scroll to a revealed commit (Show in Graph / sidebar stash). Keyed on the
  // nonce so repeating the same reveal re-scrolls; displayCommits is read so a
  // reveal that lands with a new (pinned) commit set scrolls once rows exist.
  let lastRevealNonce = 0;
  $effect(() => {
    const req = revealRequest;
    // Re-run on resize so a reveal that arrived while hidden still lands.
    void viewportHeight;
    if (!req || !container || req.nonce === lastRevealNonce) return;
    if (displayCommits.findIndex(c => c.hash === req.hash) === -1) return;
    // A webview behind another tab has no layout yet (height 0) and ignores
    // scrollTop; wait for the resize that comes when it becomes visible.
    const height = container.clientHeight;
    if (height === 0) return;
    lastRevealNonce = req.nonce;
    navPath = [];
    // The reveal also opens the bottom panel, shrinking the graph before the
    // ResizeObserver reports it; center against the real height, not a stale one.
    viewportHeight = height;
    scrollHashIntoView(req.hash, 'center');
  });

  // A commit's files opening (or growing as they load): scroll just enough to
  // show the whole panel, never past its row.
  $effect(() => {
    const idx = expandedIndex;
    const h = GAP;
    if (idx < 0 || !container) return;
    untrack(() => {
      if (!container) return;
      const rowY = rowTop(idx);
      const bottom = rowY + ROW_HEIGHT + h;
      const view = container.clientHeight || viewportHeight;
      const next = Math.min(rowY, Math.max(container.scrollTop, bottom - view));
      if (Math.abs(next - container.scrollTop) > 0.5) container.scrollTop = next;
    });
  });

  // HEAD's row index, recomputed only when the commit set or HEAD changes - not
  // on every scroll - so the offscreen check below stays O(1) per scroll frame
  // instead of re-scanning displayCommits each time scrollTop updates.
  const headRowIndex = $derived.by(() => {
    const headHash = commitStore.headHash;
    return headHash ? displayCommits.findIndex(c => c.hash === headHash) : -1;
  });

  // A dashed line from the Working Changes node to HEAD's node, only when HEAD
  // is the next row in the same lane: any other route would cross the row's
  // text or other lanes, so then the dotted circle stands alone.
  const wipLinkD = $derived.by(() => {
    if (displayCommits[0]?.hash !== 'UNCOMMITTED' || headRowIndex !== 1) return '';
    const from = displayDots[0]?.center;
    const to = displayDots[1]?.center;
    return from && to && from.x === to.x ? buildPathD([from, to], geo) : '';
  });

  // Tell the toolbar's "jump to HEAD" button whether HEAD is currently off-screen,
  // so it emphasizes itself only when scrolling is actually needed. Recomputed on
  // scroll (scrollTop), resize (viewportHeight) and data changes (headRowIndex).
  // Guarded so we only notify the parent when the boolean actually flips.
  let lastHeadOffscreen: boolean | null = null;
  $effect(() => {
    const offscreen = isRowOffscreen(headRowIndex < 0 ? -1 : rowTop(headRowIndex) / ROW_HEIGHT, ROW_HEIGHT, scrollTop, viewportHeight);
    if (offscreen !== lastHeadOffscreen) {
      lastHeadOffscreen = offscreen;
      onHeadOffscreenChange(offscreen);
    }
  });

  // Scroll HEAD into view (centered) when the toolbar button is clicked. The nonce
  // (not the hash) drives this so repeated clicks re-scroll even when HEAD hasn't
  // changed. The initial value (0) is skipped so opening the graph never jumps.
  let lastHeadJumpNonce = 0;
  $effect(() => {
    if (headJumpNonce !== lastHeadJumpNonce) {
      lastHeadJumpNonce = headJumpNonce;
      const headHash = commitStore.headHash;
      if (headHash) scrollHashIntoView(headHash, 'center');
    }
  });

  // A reload or repo switch replaces the commit set; drop the jump path so it can't
  // reference commits that are no longer present.
  $effect(() => {
    void commitStore.commits;
    void uiStore.activeRepo;
    navPath = [];
  });

  // Clearing the selection (e.g. Esc deselects the commit and closes the bottom
  // panel) ends the current jump exploration, so drop the path too. The
  // keyboard focus ring goes with it: with nothing selected ↑/↓ restart from
  // the top, so a ring left on the old row would mark a position navigation no
  // longer continues from. This also matches a mouse-selected row, which never
  // shows the ring.
  $effect(() => {
    if (uiStore.selectedCommitHash === null) {
      navPath = [];
      focusRingHash = null;
    }
  });

  // ---- The open commit's panel (sidebar) ----
  // Space opens between its row and the next one; the rows below, their part
  // of the lanes and every position computed from a row index move down by it.
  // The panel fills the gap edge to edge (no margin around it).
  const expandedIndex = $derived(expandedHash && expandedPanel ? displayCommits.findIndex(c => c.hash === expandedHash) : -1);
  const GAP = $derived(expandedIndex >= 0 ? expandedHeight : 0);
  /** Pixel top of row i. */
  function rowTop(i: number): number {
    return i * ROW_HEIGHT + (expandedIndex >= 0 && i > expandedIndex ? GAP : 0);
  }
  /** Fractional row index at a y of the rows surface; -1 inside the open panel. */
  function rowAtY(y: number): number {
    if (expandedIndex < 0) return y / ROW_HEIGHT;
    const gapTop = (expandedIndex + 1) * ROW_HEIGHT;
    if (y < gapTop) return y / ROW_HEIGHT;
    if (y < gapTop + GAP) return -1;
    return (y - GAP) / ROW_HEIGHT;
  }
  /** As rowAtY, the panel counting as the row after it (for the rendered window). */
  function rowNear(y: number): number {
    const r = rowAtY(y);
    return r < 0 ? expandedIndex + 1 : r;
  }

  let totalHeight = $derived(displayCommits.length * ROW_HEIGHT + GAP);

  // Full lane span, ignoring the clip cap. Used to decide whether the graph has
  // grown wide enough to switch from clipping to horizontal scrolling.
  let naturalGraphWidth = $derived.by(() => {
    if (flat) return 0;
    if (displayLeftMargin.length === 0) return laneX(0) + 30;
    let maxMargin = 0;
    for (const m of displayLeftMargin) if (m > maxMargin) maxMargin = m;
    return Math.ceil(laneX(maxMargin)) + 4;
  });

  // Switch to horizontal scrolling only once the graph is wide enough that the
  // message would otherwise be squeezed below its minimum (i.e. exactly when we'd
  // have started clipping lanes). Below that the graph fits with a usable message
  // column, so normal mode is kept — avoids a premature scrollbar and empty space
  // on the right when the content is narrower than the viewport.
  let horizontalScroll = $derived(naturalGraphWidth > maxGraphWidth);

  // The graph always renders at its full natural width. In normal mode that fits
  // (we only switch to scroll mode once it would exceed maxGraphWidth), so the graph
  // looks identical either way — only the message column and scrolling differ.
  let graphWidth = $derived(naturalGraphWidth);

  // Explicit row/header width in scroll mode so the container shows a horizontal
  // scrollbar. Never narrower than the viewport, so rows always fill the width and
  // the pinned meta stays flush right. 0 means "let the normal flex/100% layout decide".
  let contentWidth = $derived(
    horizontalScroll ? Math.max(graphWidth + MIN_MESSAGE_WIDTH + RIGHT_COLS_WIDTH, viewportWidth) : 0
  );

  let startIndex = $derived(Math.max(0, Math.floor(rowNear(scrollTop)) - BUFFER_ROWS));
  let endIndex = $derived(
    Math.min(
      displayCommits.length,
      Math.ceil(rowNear(scrollTop + viewportHeight)) + BUFFER_ROWS
    )
  );

  let visibleCommits = $derived(
    displayCommits.slice(startIndex, endIndex).map((commit, i) => ({
      commit,
      index: startIndex + i,
    }))
  );

  // ---- Row pool ----
  // The rendered rows are a fixed set of slots: row i is drawn by slot
  // i % poolSize and positioned by its index. The slots show the rows
  // [startIndex, startIndex + poolSize) (a few past endIndex), so the row
  // leaving at one end and the one entering at the other share a slot:
  // scrolling by k rows refills k slots and leaves the others (and their DOM)
  // untouched, instead of destroying and creating rows. A slot keeps its item
  // object while it shows the same row, so nothing in it re-runs. Only rows
  // past the end of the list leave a slot empty. DOM order is not row order
  // (keyboard navigation goes by hash).
  let poolSize = 0;
  let slotItems: Array<{ commit: Commit; index: number } | null> = [];
  let rowSlots = $derived.by(() => {
    const count = endIndex - startIndex;
    // Grows to fit the window (in steps, so a resize doesn't remap every slot);
    // shrinks only when the window is far smaller.
    if (count > poolSize || count * 2 < poolSize) poolSize = Math.ceil(count / 8) * 8;
    const out: Array<{ commit: Commit; index: number } | null> = new Array(poolSize);
    const first = poolSize > 0 ? startIndex % poolSize : 0;
    for (let s = 0; s < poolSize; s++) {
      const index = startIndex + ((s - first + poolSize) % poolSize);
      const commit = displayCommits[index];
      if (!commit) { out[s] = null; continue; }
      const prev = slotItems[s];
      out[s] = prev && prev.commit === commit && prev.index === index ? prev : { commit, index };
    }
    slotItems = out;
    return out;
  });

  // A focused row whose slot now shows another commit lets go of the focus,
  // as the row did when it was destroyed on leaving the window.
  let focusedRowHash: string | null = null;
  $effect(() => {
    void rowSlots;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.classList.contains('commit-row') && container?.contains(active)
      && active.dataset.hash !== focusedRowHash) {
      active.blur();
    }
  });

  // ---- Keyboard focus ----
  // One tab stop for the whole list (roving tabindex): the selected row when it
  // is rendered, else the first rendered row. Tab enters/leaves the graph in one
  // step instead of walking every row; ↑/↓ move within it.
  let tabStopHash = $derived.by(() => {
    const sel = uiStore.selectedCommitHash;
    if (sel && visibleCommits.some(v => v.commit.hash === sel)) return sel;
    return visibleCommits[0]?.commit.hash ?? null;
  });

  // Row showing the keyboard focus ring. Decided when focus arrives, from the
  // last input (key vs. pointer), rather than by CSS :focus-visible: that would
  // also light up a mouse-clicked row as soon as any key (Esc) is pressed.
  let focusRingHash = $state<string | null>(null);
  let lastInputKeyboard = false;

  $effect(() => {
    const onKey = () => { lastInputKeyboard = true; };
    const onPointer = () => { lastInputKeyboard = false; };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  });

  function handleRowFocus(hash: string) {
    focusedRowHash = hash;
    focusRingHash = lastInputKeyboard ? hash : null;
  }

  function handleRowBlur(hash: string) {
    if (focusedRowHash === hash) focusedRowHash = null;
    if (focusRingHash === hash) focusRingHash = null;
  }

  // A focused row scrolled out of the rendered window is destroyed without a
  // blur; drop its ring so it doesn't reappear on an unfocused row later.
  $effect(() => {
    if (focusRingHash && !visibleCommits.some(v => v.commit.hash === focusRingHash)) focusRingHash = null;
  });

  // Keyboard selection moves DOM focus along with it, so the focus ring, the
  // selection and the next Tab/Enter all agree. Only when focus is already in
  // the graph (or nowhere): ↑/↓ from elsewhere must not steal it.
  async function focusRow(hash: string) {
    const active = document.activeElement;
    if (active && active !== document.body && !container?.contains(active)) return;
    await tick();
    const row = container?.querySelector<HTMLElement>(`.commit-row[data-hash="${CSS.escape(hash)}"]`);
    if (!row) return;
    row.focus({ preventScroll: true });
    // Re-selecting the row that already holds DOM focus (Esc, then ↓ landing
    // on the same top row) fires no focus event, so restore the ring here.
    if (document.activeElement === row && lastInputKeyboard) focusRingHash = hash;
  }

  // Row-chunk index over the paths, rebuilt only when the paths change: chunk
  // k lists (in draw order) every path whose Y-span touches rows
  // [k*PATH_CHUNK_ROWS, (k+1)*PATH_CHUNK_ROWS). A scroll frame then visits only
  // the chunks on screen instead of scanning every path of a long history.
  const PATH_CHUNK_ROWS = 64;
  let pathChunks = $derived.by(() => {
    const chunks: number[][] = [];
    const firstChunk: number[] = new Array(displayPaths.length);
    for (let i = 0; i < displayPaths.length; i++) {
      const points = displayPaths[i].points;
      let minY = Infinity, maxY = -Infinity;
      for (let j = 0; j < points.length; j++) {
        const y = points[j].y;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (!Number.isFinite(minY)) { firstChunk[i] = -1; continue; }
      const c0 = Math.max(0, Math.floor(minY / PATH_CHUNK_ROWS));
      const c1 = Math.max(c0, Math.floor(maxY / PATH_CHUNK_ROWS));
      firstChunk[i] = c0;
      for (let c = c0; c <= c1; c++) (chunks[c] ??= []).push(i);
    }
    return { chunks, firstChunk };
  });

  // Path geometry never changes, only which paths are on screen does. Precompute the
  // SVG "d" string once per path (on data change) so scrolling never rebuilds them.
  // Cached per path object: a logAppend keeps the objects of the paths it
  // didn't change, so only the changed ones are rebuilt. The key holds every
  // input of buildPathD (read here, so the derived tracks them on cache hits too).
  let pathDCache: { key: string; map: WeakMap<GraphPathData, string> } = { key: '', map: new WeakMap() };
  let pathDs = $derived.by(() => {
    const style = uiStore.graphStyle;
    const key = `${style}|${GUTTER_W}|${LANE_SHIFT}|${X_SCALE}|${ROW_HEIGHT}`;
    if (pathDCache.key !== key) pathDCache = { key, map: new WeakMap() };
    const { map } = pathDCache;
    return displayPaths.map(p => {
      let d = map.get(p);
      if (d === undefined) { d = buildPathD(p.points, geo); map.set(p, d); }
      return d;
    });
  });
  // Builder coordinates → pixels, for the lane layer (lib/graph/scene.ts).
  const geo: GraphGeometry = $derived({ laneX, rowHeight: ROW_HEIGHT, style: uiStore.graphStyle });

  // ---- The sidebar's node states ----
  // A commit's own history: the first parents from HEAD and from its upstream.
  // In This branch, the rest (merged in from elsewhere) is drawn faded.
  const upstreamTipHash = $derived.by(() => {
    const upstream = compact ? branchStore.currentBranch?.upstream : undefined;
    if (!upstream) return null;
    return displayCommits.find(c => c.refs.some(r => r.type === 'remote-branch' && `${r.remote}/${r.name}` === upstream))?.hash ?? null;
  });
  const ownCommits = $derived.by(() => {
    if (!compact || commitStore.focusBranch !== CURRENT_BRANCH_FOCUS) return null;
    const own = new Set<string>();
    for (const start of [commitStore.headHash, upstreamTipHash]) {
      let hash: string | null | undefined = start;
      while (hash && !own.has(hash)) {
        own.add(hash);
        hash = commitStore.getCommit(hash)?.parents[0];
      }
    }
    return own;
  });
  function nodeStateOf(commit: Commit | undefined): NodeState | undefined {
    if (!commit || !compact || commit.hash === 'UNCOMMITTED') return undefined;
    if (currentBranchLocalOnly.has(commit.hash)) return 'out';
    if (currentBranchRemoteAhead.has(commit.hash)) return 'in';
    if (ownCommits && !ownCommits.has(commit.hash) && currentBranchCommits.has(commit.hash)) return 'merged';
    return undefined;
  }
  // The incoming commits' lane is dashed down to the last of them.
  const incomingUntil = $derived.by(() => {
    if (!compact || currentBranchRemoteAhead.size === 0) return -1;
    let last = -1;
    for (let i = 0; i < displayCommits.length; i++) if (currentBranchRemoteAhead.has(displayCommits[i].hash)) last = i;
    return last;
  });
  // Hovering a label lights up its lane (by colour) and rings its commit.
  let hoveredLabelIndex = $state(-1);
  const laneHighlight = $derived.by(() => {
    // A line's card is up: that line lights up, and the commit naming it gets the ring.
    if (compact && card?.kind === 'line' && !contextMenu) return { color: card.color, dot: card.row - startIndex };
    const i = hoveredLabelIndex;
    if (!compact || i < startIndex || i >= endIndex) return null;
    const dot = displayDots[i];
    if (!dot) return null;
    return { color: resolveGraphColor(graphColorsStore.palette, dot.color, dot.colorOverride), dot: i - startIndex };
  });

  /** Indices (into displayPaths) of the paths on screen, in the builder's order. */
  let visiblePathIndices = $derived.by(() => {
    const { chunks, firstChunk } = pathChunks;
    const c0 = Math.floor(startIndex / PATH_CHUNK_ROWS);
    const c1 = Math.floor(endIndex / PATH_CHUNK_ROWS);
    const indices: number[] = [];
    for (let c = c0; c <= c1; c++) {
      const list = chunks[c];
      if (!list) continue;
      // A path spanning several visited chunks is taken from the first of them only.
      for (const i of list) if (Math.max(firstChunk[i], c0) === c) indices.push(i);
    }
    // Keep the builder's order: later paths draw on top of earlier ones.
    indices.sort((a, b) => a - b);
    return indices;
  });
  let visiblePaths = $derived.by(() => {
    return visiblePathIndices.map(i => {
      const p = displayPaths[i];
      const out: { color: number; colorOverride?: string; unreachable?: boolean; d: string; dashUntil?: number; faded?: boolean } =
        { color: p.color, colorOverride: p.colorOverride, unreachable: p.unreachable, d: pathDs[i] };
      if (compact && p.points.length) {
        // A lane starting at an incoming commit is the upstream's side.
        const first = displayCommits[Math.floor(p.points[0].y)];
        const state = nodeStateOf(first);
        if (state === 'in' && incomingUntil >= 0) out.dashUntil = (incomingUntil + 1) * ROW_HEIGHT;
        else if (state === 'merged') out.faded = true;
      }
      return out;
    });
  });

  // Links are emitted in commit order (start.y non-decreasing), each spanning
  // half a row, so the on-screen ones are a contiguous run found by binary
  // search. Checked once per data change; an unsorted list falls back to a scan.
  let linksSorted = $derived.by(() => {
    for (let i = 1; i < displayLinks.length; i++) {
      if (displayLinks[i].start.y < displayLinks[i - 1].start.y) return false;
    }
    return true;
  });
  const linkInView = (link: GraphLinkData) => {
    const sy = link.start.y, ey = link.end.y;
    const minY = sy < ey ? sy : ey;
    const maxY = sy > ey ? sy : ey;
    return maxY >= startIndex && minY <= endIndex;
  };
  let visibleLinks = $derived.by(() => {
    if (!linksSorted) return displayLinks.filter(linkInView);
    // First link whose start row could still reach the view (links span < 1 row).
    let lo = 0, hi = displayLinks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (displayLinks[mid].start.y < startIndex - 1) lo = mid + 1; else hi = mid;
    }
    const out: GraphLinkData[] = [];
    for (let i = lo; i < displayLinks.length && displayLinks[i].start.y <= endIndex + 1; i++) {
      if (linkInView(displayLinks[i])) out.push(displayLinks[i]);
    }
    return out;
  });
  // Dots are pushed 1:1 in commit order by the graph builder (dot[i].center.y === i + 0.5),
  // so slicing by [startIndex, endIndex) is equivalent to the previous y-range filter.
  let visibleDots = $derived(displayDots.slice(startIndex, endIndex));

  // ---- Lane layer: a canvas over the rendered row window ----
  // Drawn from the scene (paths, links, nodes on screen), so it is redrawn when
  // the window moves by a row, not on every scrolled pixel; the canvas moves
  // with the rows like the rest of the content.
  let scene = $derived(buildScene({
    geo,
    palette: graphColorsStore.palette,
    paths: visiblePaths,
    links: visibleLinks,
    wipLinkD,
    dots: visibleDots,
    commits: displayCommits.slice(startIndex, endIndex),
    avatars: nodeAvatars ? { r: AVATAR_R, picture: (email) => avatarStore.picture(email) } : null,
    nodeStates: compact ? displayCommits.slice(startIndex, endIndex).map(nodeStateOf) : undefined,
    highlight: laneHighlight,
  }));
  let canvasEl = $state<HTMLCanvasElement>();
  let painter = $state.raw<GraphPainter | null>(null);
  // Bumped to paint again with the same scene: a picture loaded, the theme or
  // the zoom changed. One repaint per frame however many arrive.
  let paintTick = $state(0);
  let repaintQueued = false;
  function requestRepaint() {
    if (repaintQueued) return;
    repaintQueued = true;
    requestAnimationFrame(() => { repaintQueued = false; paintTick++; });
  }
  $effect(() => {
    const el = canvasEl;
    if (!el) return;
    const p = new GraphPainter(el, requestRepaint);
    painter = p;
    // VS Code swaps the theme by changing the body class and the CSS variables
    // on <html>; a zoom change resizes the window and changes the pixel ratio.
    const onTheme = () => { p.themeChanged(); requestRepaint(); };
    const observer = new MutationObserver(onTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    window.addEventListener('resize', requestRepaint);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', requestRepaint);
      p.dispose();
      painter = null;
    };
  });
  $effect(() => {
    void paintTick;
    painter?.paint(scene, {
      width: graphWidth,
      height: rowTop(endIndex) - rowTop(startIndex),
      top: startIndex * ROW_HEIGHT,
      dpr: window.devicePixelRatio || 1,
      gap: expandedIndex >= startIndex && expandedIndex < endIndex ? { y: (expandedIndex + 1) * ROW_HEIGHT, h: GAP } : null,
    });
  });

  // One click/tooltip target over the hovered row's node (the canvas takes no
  // pointer events): names the author, and clicks on it act on the row.
  let hoveredIndex = $state(-1);
  const nodeHit = $derived.by(() => {
    const commit = displayCommits[hoveredIndex];
    const dot = displayDots[hoveredIndex];
    if (!commit || !dot || commit.hash === 'UNCOMMITTED' || commit.hash !== hoveredHash) return null;
    const r = nodeAvatars ? AVATAR_R + 1 : 5;
    return { commit, index: hoveredIndex, left: laneX(dot.center.x) - r, top: rowTop(hoveredIndex) + (dot.center.y - hoveredIndex) * ROW_HEIGHT - r, size: 2 * r };
  });

  // Rows with an expand/collapse chevron in the gutter.
  const visibleFolds = $derived.by(() => {
    const out: Array<{ dot: (typeof displayDots)[number]; commit: (typeof displayCommits)[number]; index: number }> = [];
    for (let i = startIndex; i < endIndex; i++) {
      const dot = displayDots[i];
      const commit = displayCommits[i];
      if (dot?.fold && commit) out.push({ dot, commit, index: i });
    }
    return out;
  });

  /**
   * Runs `run` with these commits' full messages: the graph's commits come
   * without their body, and an action that prefills a message must not go on
   * without it.
   */
  function withMessages(commits: Commit[], run: (full: Array<Commit & { body: string }>) => void): void {
    bodyStore.withBodies(commits).then(run, (err: unknown) => {
      uiStore.setError(t('graph.messageUnavailable', { error: err instanceof Error ? err.message : String(err) }));
    });
  }

  function setMergeCollapsed(hash: string, collapsed: boolean) {
    vscode.postMessage({ type: 'setMergeCollapsed', payload: { hash, collapsed } });
  }

  // Which shown merges are open / folded, for the "Collapse/Expand all merges"
  // menu items: all open → Collapse all only, all folded → Expand all only,
  // a mix → both.
  const mergeFoldState = $derived.by(() => {
    let anyExpanded = false, anyCollapsed = false;
    for (const d of displayDots) {
      if (d.fold === 'expanded') anyExpanded = true;
      else if (d.fold === 'collapsed') anyCollapsed = true;
      if (anyExpanded && anyCollapsed) break;
    }
    return { anyExpanded, anyCollapsed };
  });

  function foldOf(hash: string): 'collapsed' | 'expanded' | undefined {
    const i = displayCommits.findIndex(c => c.hash === hash);
    return i >= 0 ? displayDots[i]?.fold : undefined;
  }

  function foldKindOf(hash: string): 'merge' | 'branch' | undefined {
    const i = displayCommits.findIndex(c => c.hash === hash);
    return i >= 0 ? displayDots[i]?.foldKind : undefined;
  }

  /** "Expand/Collapse Merge" or "Expand/Collapse Branch" for a foldable row. */
  function foldLabel(fold: 'collapsed' | 'expanded', kind: 'merge' | 'branch' | undefined): string {
    if (kind === 'branch') return fold === 'collapsed' ? t('graph.expandBranch') : t('graph.collapseBranch');
    return fold === 'collapsed' ? t('graph.expandMerge') : t('graph.collapseMerge');
  }

  // The current branch shown on the Working Changes row (short SHA when detached).
  const wipBranch = $derived(
    branchStore.head.detached ? shortHash(branchStore.head.hash) : (branchStore.currentBranch?.name ?? ''),
  );

  function wipTooltip(row: Commit): string {
    const { staged, unstaged } = workingChangeCounts(row);
    return `${t('graph.uncommitted', { staged, unstaged })} · ${t('graph.clickToOpenScm')}`;
  }

  function authorLabel(commit: Commit): string {
    const name = displayName(commit.author.name, commit.author.email);
    return commit.author.email ? `${name} <${commit.author.email}>` : name;
  }

  /** List only this commit's author's commits (the graph is hidden), or show the graph again
   *  when they are listed already. */
  function toggleAuthorFilter(commit: Commit) {
    hideCardNow();
    hideHoverCard();
    const same = commitStore.authorFilter?.email === commit.author.email;
    commitStore.filterByAuthor(same ? null : { name: commit.author.name, email: commit.author.email });
  }

  /** Alt+click on an author's picture: toggleAuthorFilter. True when it was one (the click is used). */
  function authorAltClick(commit: Commit, e: MouseEvent): boolean {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || commit.hash === 'UNCOMMITTED') return false;
    e.preventDefault();
    e.stopPropagation();
    toggleAuthorFilter(commit);
    return true;
  }

  // Commits hidden beneath a row: folded under a collapsed merge plus any
  // Simplify-hidden run right below it, shown as one +N badge (#95).
  function hiddenTotal(hash: string): number {
    return (commitStore.collapsedCount[hash] ?? 0) + (commitStore.simplifiedCount[hash] ?? 0);
  }

  function hiddenLabel(hash: string): string {
    const merge = commitStore.collapsedCount[hash] ?? 0;
    const simplify = commitStore.simplifiedCount[hash] ?? 0;
    const count = String(merge + simplify);
    return merge > 0 && simplify > 0
      ? t('graph.hiddenCommitsSplit', { count, merge: String(merge), simplify: String(simplify) })
      : t('graph.hiddenCommits', { count });
  }

  // Builder X (lanes, margins) → pixels from the graph's left edge.
  function laneX(col: number): number {
    return GUTTER_W + LANE_SHIFT + col * X_SCALE;
  }

  // Same action as the "Load more commits" button, shared so auto-load sends an
  // identical request. The guards make it a no-op when there is nothing to load
  // or a request is already in flight; `loadingMore` is cleared by `setData`
  // when the response arrives, so it doubles as the in-flight flag.
  function loadMore() {
    if (!commitStore.hasMore || commitStore.loadingMore) return;
    commitStore.setLoadingMore(true);
    // keepFilters: this component doesn't know the host's branch/remote filters.
    // have: the reply can then be just the rows below (logAppend).
    vscode.postMessage({ type: 'getLog', payload: { limit: commitStore.currentLimit + uiStore.loadMoreCount, keepFilters: true, have: commitStore.version } });
  }

  // Issue #61: with the opt-in setting on, fetch the next chunk as soon as the
  // user scrolls near the bottom. The check is O(1) per scroll event and always
  // a no-op when the setting is off, so the default stays button-only. Skipped
  // for search results (a fixed, non-paginated set) and while the graph is
  // still loading its first page.
  function maybeAutoLoadMore() {
    if (!container || !uiStore.autoLoadHistory) return;
    if (!commitStore.hasMore || commitStore.loadingMore || commitStore.loading) return;
    if (isSearchActive) return;
    if (isNearBottom(container.scrollTop, container.clientHeight, container.scrollHeight)) loadMore();
  }

  // Coalesce scroll events into one update per animation frame. High-refresh
  // displays fire scroll 100+ times/sec; without this every event synchronously
  // pushed a new scrollTop, re-running the headOffscreen effect and the visible
  // path/link filters (which scan the full arrays) far more often than the
  // screen can repaint.
  let scrollRaf: number | null = null;
  function handleScroll() {
    if (hoverCard || hoverCardTimer) hideHoverCard();
    if (card || cardTimer) hideCardNow();
    maybeAutoLoadMore();
    if (scrollRaf !== null) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null;
      if (!container) return;
      const st = container.scrollTop;
      const verticalChanged = st !== scrollTop;
      scrollTop = st;
      // Auto-pan horizontally only when the vertical position actually moved, so
      // the user can still scroll horizontally on their own between vertical
      // scrolls.
      if (horizontalScroll && verticalChanged) autoPanHorizontal();
    });
  }

  // In horizontal-scroll mode, keep the message start (the graph's right edge) of the
  // commit at the vertical centre of the viewport aligned to ~1/4 from the left, so
  // the graph sits in the left quarter and the message gets the right three-quarters.
  // Margins are interpolated between adjacent rows so the pan follows smoothly.
  function autoPanHorizontal() {
    if (!container) return;
    const centerY = scrollTop + viewportHeight / 2;
    const f = rowNear(centerY) - 0.5; // fractional row index (row i centred at i+0.5)
    const last = displayCommits.length - 1;
    if (last < 0) return;
    const i0 = Math.max(0, Math.min(last, Math.floor(f)));
    const i1 = Math.min(last, i0 + 1);
    const t = Math.max(0, Math.min(1, f - i0));
    const m0 = displayLeftMargin[i0] ?? 0;
    const m1 = displayLeftMargin[i1] ?? 0;
    const messageStartX = laneX(m0 + (m1 - m0) * t) + 4;
    const maxLeft = Math.max(0, contentWidth - viewportWidth);
    const target = Math.max(0, Math.min(messageStartX - viewportWidth / 4, maxLeft));
    if (Math.abs(container.scrollLeft - target) > 0.5) container.scrollLeft = target;
  }

  function handleResize() {
    if (container) {
      viewportHeight = container.clientHeight;
      viewportWidth = container.clientWidth;
    }
  }

  // Row click / double-click behaviour, shared by the commit rows and the pinned
  // meta overlay so clicking the author/date area behaves the same as the row.
  function handleRowClick(commit: typeof displayCommits[0], e?: MouseEvent) {
    if (bisectBadCommit && bisectBadCommit !== commit.hash) {
      const bad = bisectBadCommit;
      bisectBadCommit = null;
      bisectStartBad = bad;
      bisectStartGood = commit.hash;
      vscode.postMessage({ type: 'bisectStart', payload: { bad, good: commit.hash } });
      return;
    }
    // The uncommitted-changes row: in the sidebar its files open under it, like a commit's
    // (staged and not); in the editor graph it opens VS Code's Source Control view.
    if (commit.hash === 'UNCOMMITTED') {
      if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
      if (compact && onCommitOpen) {
        if (e && e.detail > 1) return;
        openCommit(commit.hash);
        return;
      }
      uiStore.selectedCommitHash = null;
      vscode.postMessage({ type: 'openScmView' });
      return;
    }

    // In multi-select mode, only modifier clicks change the set. Shift extends
    // the range, Ctrl/Cmd toggles membership. A plain click falls through to the
    // debounced single-select below, which exits the mode and selects just this row.
    if (uiStore.multiSelectArmed && e && e.shiftKey) {
      if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
      uiStore.selectRange(commit.hash, displayCommits.map(c => c.hash));
      return;
    }
    if (uiStore.multiSelectArmed && e && (e.ctrlKey || e.metaKey)) {
      if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
      uiStore.toggleHash(commit.hash);
      return;
    }
    // Not armed: Ctrl/Cmd or Shift click promotes to multi-select directly.
    if (e && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
      uiStore.modifierSelect(commit.hash, { range: e.shiftKey, orderedHashes: displayCommits.map(c => c.hash), fallbackAnchor: commitStore.headHash });
      return;
    }
    // The sidebar: a click opens (or closes) the commit's files under its row.
    if (compact && onCommitOpen) {
      if (e && e.detail > 1) return;
      openCommit(commit.hash);
      return;
    }
    // Plain click single-selects (debounced).
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; return; }
    clickTimer = setTimeout(() => { clickTimer = null; selectCommit(commit.hash); }, 150);
  }

  // Ref badges are label actions (double-click = checkout), not commit selection:
  // a plain click must not bubble to the row, or it selects the commit and opens
  // the bottom panel (and flashes it during a slower double-click, #117). Clicks
  // that mean something to the row still pass through: modifier clicks for
  // multi-select, and picking the good commit while bisect waits for one.
  function handleRefBadgeClick(e: MouseEvent) {
    if (bisectBadCommit || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.stopPropagation();
  }

  /** The full ref a branch label stands for, for `commitStore.focusOnBranch`. */
  function focusRefOf(ref: { type: string; name: string; remote?: string }): string | null {
    if (ref.type === 'remote-branch') return `refs/remotes/${ref.remote}/${ref.name}`;
    if (ref.type === 'branch' || ref.type === 'head') return ref.name === 'HEAD' ? 'HEAD' : `refs/heads/${ref.name}`;
    return null;
  }

  // One click on a branch label shows only that branch; a double-click checks
  // it out, so the single click waits until a second one can't come any more.
  const FOCUS_CLICK_DELAY_MS = 250;
  let focusClickTimer: ReturnType<typeof setTimeout> | null = null;
  onDestroy(() => { if (focusClickTimer) clearTimeout(focusClickTimer); });

  function handleBranchBadgeClick(e: MouseEvent, focusRef: string | null) {
    handleRefBadgeClick(e);
    if (bisectBadCommit || e.ctrlKey || e.metaKey || e.shiftKey || !focusRef) return;
    if (focusClickTimer) clearTimeout(focusClickTimer);
    focusClickTimer = null;
    if (e.detail > 1) return;
    focusClickTimer = setTimeout(() => {
      focusClickTimer = null;
      commitStore.focusOnBranch(focusRef);
    }, FOCUS_CLICK_DELAY_MS);
  }

  // Derive the hovered row from the pointer's Y position over the whole scroll
  // surface. One coordinate-based handler covers the rows and the pinned meta
  // overlay alike, so they always resolve to the same row with no cross-element
  // enter/leave flicker.
  function handleRowHover(e: PointerEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const at = rowAtY(e.clientY - rect.top);
    const idx = at < 0 ? -1 : Math.floor(at);
    hoveredIndex = idx >= 0 && idx < displayCommits.length ? idx : -1;
    hoveredHash = hoveredIndex >= 0 ? displayCommits[idx].hash : null;
    if (compact) {
      trackHoverCard(rect.top + (idx >= 0 ? rowTop(idx) : 0));
      trackLine(e, rect.top, hoveredIndex);
    }
  }

  // ---- Small cards (sidebar): a label, a commit's dot, an author ----
  type GraphCard =
    | { kind: 'label'; rect: DOMRect; ref: Ref; cloudOnly: boolean; commit: Commit }
    | { kind: 'dot'; rect: DOMRect; commit: Commit; index: number }
    | { kind: 'author'; rect: DOMRect; commit: Commit }
    /** A graph line: the branch it belongs to (`ref`, on the commit at `row`), else the merge that brought it in. */
    | { kind: 'line'; rect: DOMRect; color: string; row: number; ref: Ref | null; commit: Commit | null; merged: { name: string; hash: string } | null };
  const CARD_DELAY_MS = 400;
  let card = $state<GraphCard | null>(null);
  let cardTimer: ReturnType<typeof setTimeout> | null = null;
  /** The pending cardTimer is a line's (so leaving the line may cancel it). */
  let lineTimerPending = false;
  function clearCardTimer() { lineTimerPending = false; if (cardTimer) { clearTimeout(cardTimer); cardTimer = null; } }
  function showCardSoon(e: Event, make: (rect: DOMRect) => GraphCard) {
    if (!compact) return;
    const el = e.currentTarget as HTMLElement;
    clearCardTimer();
    cardTimer = setTimeout(() => {
      cardTimer = null;
      if (!el.isConnected) return;
      card = make(el.getBoundingClientRect());
      hideHoverCard();
    }, card ? 0 : CARD_DELAY_MS);
  }
  // A short grace period lets the pointer move onto the card.
  function hideCardSoon() {
    clearCardTimer();
    if (card) cardTimer = setTimeout(() => { cardTimer = null; card = null; }, 150);
  }
  function hideCardNow() { clearCardTimer(); lineKey = null; card = null; }
  $effect(() => () => clearCardTimer());

  // ---- Resting on a graph line (sidebar): the card of the branch it belongs to ----
  /** Pixels from a line that still count as on it. */
  const LINE_HIT_PX = 4;
  /** The line under the pointer: `p<index>` or `l<index>` (a merge link), null when none. */
  let lineKey: string | null = null;
  const polylines = new Map<string, ReturnType<typeof flattenPathD>>();
  function polylineOf(d: string) {
    let poly = polylines.get(d);
    if (!poly) {
      if (polylines.size > 2000) polylines.clear();
      poly = flattenPathD(d);
      polylines.set(d, poly);
    }
    return poly;
  }

  /** The path (index into displayPaths) of the line at graph pixel (x, y) on row `row`, or null. */
  function lineAt(x: number, y: number, row: number): { key: string; path: number } | null {
    const dot = displayDots[row];
    if (!dot) return null;
    // The node has its own card; the text starts at the row's margin.
    const nodeR = (nodeAvatars ? AVATAR_R : 5) + 2;
    if (Math.hypot(x - laneX(dot.center.x), y - dot.center.y * ROW_HEIGHT) <= nodeR) return null;
    if (x > laneX(displayLeftMargin[row] ?? LANE0_UNITS) + 2) return null;
    let best: { key: string; path: number } | null = null;
    let bestD = LINE_HIT_PX;
    for (const i of visiblePathIndices) {
      const p = displayPaths[i];
      if (p.unreachable || p.points.length < 2) continue;
      const top = p.points[0].y * ROW_HEIGHT, bottom = p.points[p.points.length - 1].y * ROW_HEIGHT;
      if (y < top - LINE_HIT_PX || y > bottom + LINE_HIT_PX) continue;
      const d = distanceToPolyline(polylineOf(pathDs[i]), x, y);
      if (d <= bestD) { bestD = d; best = { key: `p${i}`, path: i }; }
    }
    // Merge links are drawn over the paths: one belongs to the line it comes from.
    for (const link of visibleLinks) {
      if (link.unreachable) continue;
      const d = distanceToPolyline(polylineOf(buildLinkD(link, geo)), x, y);
      if (d > bestD) continue;
      const from = visiblePathIndices.find(i => {
        const p = displayPaths[i];
        if (p.color !== link.color || p.unreachable) return false;
        const px = pathXAt(p.points, link.end.y);
        return px !== null && Math.abs(px - link.end.x) < 0.5;
      });
      if (from !== undefined) { bestD = d; best = { key: `l${link.start.y}:${link.end.x}`, path: from }; }
    }
    return best;
  }

  function lineCard(rect: DOMRect, pathIndex: number): GraphCard {
    const path = displayPaths[pathIndex];
    const owner = lineOwner(path, displayDots, displayCommits);
    return {
      kind: 'line',
      rect,
      color: resolveGraphColor(graphColorsStore.palette, path.color, path.colorOverride),
      row: owner.row >= 0 ? owner.row : owner.merged?.row ?? -1,
      ref: owner.ref,
      commit: owner.row >= 0 ? displayCommits[owner.row] ?? null : null,
      merged: owner.merged ? { name: owner.merged.name, hash: displayCommits[owner.merged.row]?.hash ?? '' } : null,
    };
  }

  /** Pointer moved over the rows: show, keep or end the card of the line under it. */
  function trackLine(e: PointerEvent, surfaceTop: number, row: number) {
    if (!compact || flat || !canvasEl || row < 0 || contextMenu) { leaveLine(); return; }
    const x = e.clientX - canvasEl.getBoundingClientRect().left;
    let y = e.clientY - surfaceTop;
    // Below the open commit's panel the rows (and their lines) are moved down by it.
    if (expandedIndex >= 0 && y >= (expandedIndex + 1) * ROW_HEIGHT) y -= GAP;
    const hit = lineAt(x, y, row);
    if (!hit) { leaveLine(); return; }
    if (hit.key === lineKey) return;
    lineKey = hit.key;
    const rect = new DOMRect(e.clientX - 6, e.clientY - 6, 12, 12);
    const path = hit.path;
    clearCardTimer();
    lineTimerPending = true;
    cardTimer = setTimeout(() => {
      cardTimer = null;
      lineTimerPending = false;
      card = lineCard(rect, path);
      hideHoverCard();
    }, card ? 0 : CARD_DELAY_MS);
  }

  /** The pointer left the line: its pending card is dropped, a shown one closes after the grace period. */
  function leaveLine() {
    if (lineKey === null) return;
    lineKey = null;
    if (lineTimerPending) clearCardTimer();
    else if (card?.kind === 'line' && !cardTimer) cardTimer = setTimeout(() => { cardTimer = null; card = null; }, 150);
  }

  const worktreePaths = $derived(new Map(branchStore.otherWorktrees.filter(w => !w.detached).map(w => [w.branch, w.path] as const)));
  const tagMessages = $derived(new Map(branchStore.tags.map(tg => [tg.name, tg.isAnnotated ? tg.message : undefined] as const)));
  /** Children shown in the graph, per commit (a split point has two or more). */
  const childCounts = $derived.by(() => {
    if (!compact) return null;
    const counts = new Map<string, number>();
    for (const c of commitStore.graphCommits) for (const p of c.parents) counts.set(p, (counts.get(p) ?? 0) + 1);
    return counts;
  });

  function labelEnter(e: Event, index: number, ref: Ref, commit: Commit, cloudOnly = false) {
    if (!compact) return;
    hoveredLabelIndex = index;
    showCardSoon(e, rect => ({ kind: 'label', rect, ref, cloudOnly, commit }));
  }
  function labelLeave() {
    hoveredLabelIndex = -1;
    hideCardSoon();
  }

  // Compact (sidebar) layout: resting on a commit for a second shows its
  // details in a hover panel under the row, since there is no details panel.
  const HOVER_CARD_DELAY_MS = 1000;
  let hoverCard = $state<{ commit: Commit; row: { top: number; bottom: number } } | null>(null);
  let hoverCardTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverCardHash: string | null = null;
  let hoverRowTop = 0;

  function trackHoverCard(rowTop: number) {
    hoverRowTop = rowTop;
    if (hoveredHash === hoverCardHash) return; // still on the same row
    hideHoverCard();
    hoverCardHash = hoveredHash;
    const hash = hoveredHash;
    if (!hash || hash === 'UNCOMMITTED') return;
    hoverCardTimer = setTimeout(() => {
      hoverCardTimer = null;
      const commit = commitStore.getCommit(hash);
      // A small card (label, dot, author) or the commit's open files say enough.
      if (commit && hoveredHash === hash && !card && hash !== expandedHash) {
        hoverCard = { commit, row: { top: hoverRowTop, bottom: hoverRowTop + ROW_HEIGHT } };
      }
    }, HOVER_CARD_DELAY_MS);
  }

  function hideHoverCard() {
    if (hoverCardTimer) { clearTimeout(hoverCardTimer); hoverCardTimer = null; }
    hoverCard = null;
    hoverCardHash = null;
  }

  const inHoverPanel = (target: EventTarget | null) =>
    target instanceof Element && !!target.closest('.commit-hover-panel');

  // The pointer can move from the row into the panel (to scroll or select its
  // text) and back without closing it; leaving both closes it.
  function handleRowsLeave(e: PointerEvent) {
    leaveLine();
    if (compact && hoverCard && inHoverPanel(e.relatedTarget)) return;
    hoveredHash = null;
    hoveredIndex = -1;
    hideHoverCard();
  }

  function handleHoverPanelLeave(e: MouseEvent) {
    const to = e.relatedTarget;
    // Back over the graph: its pointer tracking keeps or replaces the panel.
    if (to instanceof Node && scrollContentEl?.contains(to)) return;
    hoveredHash = null;
    hoveredIndex = -1;
    hideHoverCard();
  }

  $effect(() => () => { if (hoverCardTimer) clearTimeout(hoverCardTimer); });

  function handleRowDblClick(commit: typeof displayCommits[0]) {
    if (commit.hash === 'UNCOMMITTED') return;
    // In selection / compare mode a double-click is just two membership toggles —
    // never a checkout.
    if (uiStore.multiSelectArmed || uiStore.comparing) return;
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
    // The sidebar opened the files on the first click already.
    if (onCommitOpen) return;
    const localRefs = commit.refs.filter(r => r.type === 'head' || r.type === 'branch');
    if (localRefs.length === 1) {
      doCheckout(localRefs[0].name, false, {}, true);
    } else if (localRefs.length > 1) {
      openCheckoutCommitModal(commit.hash);
    } else {
      const remoteRef = commit.refs.find(r => r.type === 'remote-branch' && r.name !== 'HEAD');
      if (remoteRef) {
        doCheckoutRemote(`${remoteRef.remote}/${remoteRef.name}`, remoteRef.name);
      } else {
        checkoutCommitDetachedHead(commit.hash);
      }
    }
  }

  function selectCommit(hash: string) {
    navPath = [];
    uiStore.selectSingle(hash);
  }

  // Select without the click toggle (opening an already-selected commit keeps it).
  function openCommit(hash: string) {
    navPath = [];
    uiStore.selectCommit(hash);
    onCommitOpen?.(hash);
  }

  function onBranchDrop(e: DragEvent, targetBranch: string) {
    e.preventDefault();
    const source = dragSourceBranch;
    dragSourceBranch = null;
    dragOverBranch = null;
    if (!source) return;
    const localNames = new Set(localBranchMap.keys());
    const res = resolveDrop(source, targetBranch, localNames);
    if (res.kind === 'ignore') return;
    const hasUncommitted = commitStore.hasWorkingChanges;
    contextMenu = {
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: t('graph.dragRebaseOnto', { source: res.source, target: res.target }),
          action: () => { modalStore.runDrag('rebase', res.source, res.target, hasUncommitted); },
        },
        {
          label: t('graph.dragMergeInto', { source: res.source, target: res.target }),
          action: () => { modalStore.runDrag('merge', res.source, res.target, hasUncommitted); },
        },
        { separator: true, label: '', action: () => {} },
        { label: t('graph.cancelSelection'), action: () => {} },
      ],
    };
  }

  // Route an interactive-rebase request to the GUI modal or the classic
  // terminal flow, per the graphx.interactiveRebase.mode setting.
  function openInteractiveRebase(base: string) {
    dispatchInteractiveRebase(base, uiStore.interactiveRebaseMode, {
      // GUI mode keeps the multi-selection armed while the modal is open (the
      // modal clears it on close, like squash/cherry-pick). Classic mode hands
      // off to the terminal with no modal, so clear the selection now.
      openModal: (b) => { interactiveRebaseBase = b; },
      runClassic: (b) => {
        vscode.postMessage({ type: 'runClassicRebase', payload: { base: b } });
        uiStore.exitMultiSelect();
      },
    });
  }

  // Entry for "Interactive Rebase selected commits". `chain` is oldest→newest
  // (getSquashChain); base = parent of the oldest selected commit.
  function startSelectionRebase(chain: Commit[], candidates: string[]) {
    const base = chain[0].parents[0];
    const current = branchStore.currentBranch?.name;
    if (candidates.length === 1 && candidates[0] === current) {
      // No branch switch needed. Clean → open the editor directly. Dirty → let the
      // user stash/keep/discard first (checkout to the current branch applies the
      // stash before a no-op switch).
      const hasUncommitted = commitStore.hasWorkingChanges;
      if (!hasUncommitted) {
        openInteractiveRebase(base);
        contextMenuHash = null;
      } else {
        pendingRebaseBase = base;
        rebaseDirtyBranch = current ?? null;
      }
    } else {
      pendingRebaseBase = base;
      rebaseTargetBranches = candidates;
    }
  }

  // After the target branch is checked out (with any stash), HEAD is the branch
  // tip; open the editor with the held base so getRebaseCommits(base)→base..HEAD
  // resolves correctly.
  onMount(() => {
    const offCheckoutForRebase = onAnyMessage(msg => {
      if (!pendingRebaseBase) { return; }
      if (msg.type === 'operationComplete' && msg.payload.operation === 'checkout') {
        const resumeBase = pendingRebaseBase;
        pendingRebaseBase = null;
        openInteractiveRebase(resumeBase);
        contextMenuHash = null;
      } else if (msg.type === 'error') {
        // Checkout failed — drop the pending rebase so a later unrelated checkout
        // does not wrongly reopen the editor.
        pendingRebaseBase = null;
        uiStore.exitMultiSelect();
        contextMenuHash = null;
      }
    });
    return () => {
      offCheckoutForRebase();
      if (scrollRaf !== null) cancelAnimationFrame(scrollRaf);
    };
  });

  // The context-menu builders (lib/graph/commit-menu.ts) get the graph's
  // state and the actions that change it.
  function menuContext(): CommitMenuContext {
    return {
      compact, displayCommits, localBranchMap, currentBranchCommits, currentBranchLocalOnly,
      incomingItems: (hash) => (currentBranchRemoteAhead.has(hash) ? incomingCommitItems(hash) : []),
      bisectBadCommit, mergeFoldState, foldOf, foldKindOf, foldLabel,
      actions: {
        closeMenu: () => { contextMenu = null; },
        withMessages,
        checkout: (branch) => doCheckout(branch),
        checkoutRemote: (fullName, branch) => doCheckoutRemote(fullName, branch),
        checkoutDetached: checkoutCommitDetachedHead,
        squash: (chain) => withMessages(chain, full => { squashChain = full; }),
        selectionRebase: startSelectionRebase,
        cherryPick: (hashes) => { cherryPickTargets = hashes; },
        rebaseOnto: (hash) => { rebaseTarget = hash; showRebaseModal = true; },
        interactiveRebase: openInteractiveRebase,
        reset: (hash) => { resetTarget = hash; showResetModal = true; },
        revert: (hash) => { revertTarget = hash; showRevertModal = true; },
        autosquash: (target) => { autosquashTarget = target; },
        bisectSelectBad: (hash) => { bisectBadCommit = hash; uiStore.selectedCommitHash = null; uiStore.showBottomPanel = false; },
        bisectStart: (bad, good) => {
          bisectBadCommit = null;
          bisectStartBad = bad;
          bisectStartGood = good;
          vscode.postMessage({ type: 'bisectStart', payload: { bad, good } });
        },
        bisectCancelSelect: () => { bisectBadCommit = null; },
        setMergeCollapsed,
      },
    };
  }

  function onCommitContextMenu(e: MouseEvent, commit: Commit) {
    e.preventDefault();
    contextMenuHash = commit.hash;
    contextMenu = { x: e.clientX, y: e.clientY, items: commitMenuItems(commit, menuContext()) };
  }

  function onUncommittedContextMenu(e: MouseEvent) {
    e.preventDefault();
    const items = uncommittedMenuItems(menuContext());
    if (items.length > 0) contextMenu = { x: e.clientX, y: e.clientY, items };
  }

  // Keep the viewport size in sync with the actual container. Its height changes
  // when the bottom panel opens/closes or is resized, which fires no window
  // resize — without this, scroll-into-view would compute against a stale height
  // and could leave the selected row hidden behind the bottom panel.
  $effect(() => {
    if (!container) return;
    const el = container;
    const sync = () => {
      viewportHeight = el.clientHeight;
      viewportWidth = el.clientWidth;
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  });

  // Orchestration: when armed selection changes, request the right compare data.
  let lastCompareKey = '';
  $effect(() => {
    // Only fetch the comparison while the bottom panel is open — the panel hosts
    // CommitDetails, which is the listener for the compare/section responses.
    // Opening it via "View Changes" re-runs this effect and (re)loads the data.
    if (!uiStore.multiSelectArmed || !uiStore.showBottomPanel) { lastCompareKey = ''; return; }
    const sel = uiStore.selectedCommitHashes;
    if (sel.length < 2) { lastCompareKey = ''; return; }
    // Order by display order (newest first).
    const idx = new Map(displayCommits.map((c, i) => [c.hash, i]));
    const ordered = [...sel].sort((a, b) => (idx.get(a) ?? 0) - (idx.get(b) ?? 0));
    const key = ordered.join(',');
    if (key === lastCompareKey) return;
    lastCompareKey = key;
    uiStore.comparing = true;
    uiStore.selectedCommitHash = null;
    if (ordered.length === 2) {
      const ref2 = ordered[0];                 // newer
      const ref1 = ordered[1];                 // older
      uiStore.compareRef1 = ref1; uiStore.compareRef2 = ref2;
      vscode.postMessage({ type: 'compareCommits', payload: { ref1, ref2 } });
    } else {
      const head = ordered[0];
      const oldest = ordered[ordered.length - 1];
      uiStore.compareRef1 = `${oldest}^`; uiStore.compareRef2 = head;
      vscode.postMessage({ type: 'getMultiCommitSections', payload: { hashes: ordered } });
    }
  });

  // ←/→ fold and unfold the selected merge (#95), like a tree view.
  /** Focus is in a panel inside the graph (a commit's files, the branch picker), which has its own keys. */
  const inGraphPanel = (el: Element | null) => !!el?.closest('.inline-files, .scope-bar');

  function handleFoldKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    // A file selected in the commit details takes ←/→ (folder folding).
    if (uiStore.commitFileSelected) return;
    if (modalStore.anyOpen || uiStore.multiSelectArmed || e.ctrlKey || e.metaKey || e.altKey) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ||
               el.tagName === 'SELECT' || el.isContentEditable)) return;
    if (inGraphPanel(el)) return;
    const hash = uiStore.selectedCommitHash;
    if (!hash) return;
    const fold = foldOf(hash);
    if (e.key === 'ArrowLeft' && fold === 'expanded') { e.preventDefault(); setMergeCollapsed(hash, true); }
    else if (e.key === 'ArrowRight' && fold === 'collapsed') { e.preventDefault(); setMergeCollapsed(hash, false); }
    // The sidebar: → opens the commit's files, ← closes them.
    else if (compact && onCommitOpen) {
      if (e.key === 'ArrowRight' && expandedHash !== hash) { e.preventDefault(); openCommit(hash); }
      else if (e.key === 'ArrowLeft' && expandedHash === hash) { e.preventDefault(); onCommitClose?.(); }
    }
  }

  function handleGraphNavKey(e: KeyboardEvent) {
    handleFoldKey(e);
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    // Ignore while a modal is open, a multi-select range is armed, or the user
    // is typing in an input (e.g. the search box).
    if (modalStore.anyOpen || uiStore.multiSelectArmed) return;
    // A file selected in the commit details takes plain ↑/↓ (file navigation).
    if (uiStore.commitFileSelected && !(e.ctrlKey || e.metaKey)) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ||
               el.tagName === 'SELECT' || el.isContentEditable)) return;
    if (inGraphPanel(el)) return;

    const navCommits = commitStore.graphCommits.filter(c => c.hash !== 'UNCOMMITTED');
    const dir = e.key === 'ArrowDown' ? 'down' : 'up';
    e.preventDefault();

    if (e.ctrlKey || e.metaKey) {
      const result = computeJumpTarget(navCommits, uiStore.selectedCommitHash, dir, navPath);
      navPath = result.path;
      if (result.target) {
        uiStore.selectSingle(result.target);
        scrollHashIntoView(result.target, 'edge');
        void focusRow(result.target);
      }
      return;
    }

    // Plain step abandons the jump exploration path.
    navPath = [];
    const target = computeNavigationTarget(navCommits, uiStore.selectedCommitHash, dir, false);
    if (target) {
      uiStore.selectSingle(target);
      scrollHashIntoView(target, 'edge');
      void focusRow(target);
    }
  }

</script>

<svelte:window onresize={handleResize} onkeydown={(e) => {
  if (e.key === 'Escape') {
    if (bisectBadCommit) { bisectBadCommit = null; }
    else if (bisectCulpritHash) { vscode.postMessage({ type: 'bisectReset' }); }
    // 1st Esc closes the open bottom panel; 2nd Esc clears the selection.
    else if (uiStore.multiSelectArmed && uiStore.showBottomPanel) { uiStore.showBottomPanel = false; }
    else if (uiStore.multiSelectArmed) { uiStore.exitMultiSelect(); }
    else if (expandedIndex >= 0 && onCommitClose && !e.defaultPrevented && !modalStore.anyOpen && !contextMenu) { onCommitClose(); }
  } else {
    handleGraphNavKey(e);
  }
}} />

<div class="commit-graph" class:compact class:h-scroll={horizontalScroll} bind:this={container} onscroll={handleScroll} style="--date-col-width: {dateColWidth}px;">
  {#if commitStore.loading && !isSearchActive}
    <div class="loading"><span class="spinner"></span> {t('graph.loading')}</div>
  {:else if commitStore.notGitRepo}
    <div class="empty">{t('graph.notGitRepo')}</div>
  {:else if displayCommits.length === 0}
    <div class="empty">{isSearchActive ? t('graph.noResults') : t('graph.noCommits')}</div>
  {:else}
    {#if false}{/if}

    <!-- Hash / date cells, shared by the in-row meta (normal mode) and the
         pinned overlay (horizontal-scroll mode). The author is the picture on
         the commit's node in the graph. -->
    {#snippet metaCells(commit: typeof displayCommits[0])}
      {@const sig = uiStore.showSignatureStatus && commit.hash !== 'UNCOMMITTED' ? signatureStore.status(commit.hash) : undefined}
      {#if sig && sig !== 'none'}
        <i
          class="codicon codicon-{sig === 'good' ? 'pass' : 'question'} sig-icon sig-icon-{sig}"
          use:tooltip={sig === 'good' ? t('signature.verified') : t('signature.unverified')}
        ></i>
      {:else}
        <span class="sig-slot"></span>
      {/if}
      <div class="col-hash" use:tooltip={commit.hash !== 'UNCOMMITTED' ? commit.hash : ''}>{commit.hash !== 'UNCOMMITTED' ? commit.abbreviatedHash : ''}</div>
      <div class="col-date" use:tooltip={commit.hash !== 'UNCOMMITTED' ? () => dateFormatStore.tooltip(commit.author.date) : ''}>{commit.hash !== 'UNCOMMITTED' ? dateFormatStore.short(commit.author.date) : ''}</div>
    {/snippet}

    {#snippet compactMetaCells(commit: typeof displayCommits[0])}
      <div class="col-age" use:tooltip={commit.hash !== 'UNCOMMITTED' ? () => dateFormatStore.long(commit.author.date) : ''}>{commit.hash !== 'UNCOMMITTED' ? dateFormatStore.age(commit.author.date) : ''}</div>
      {#if avatarStore.enabled}
        <span class="col-avatar">
          {#if commit.hash !== 'UNCOMMITTED'}
            <!-- Alt+click is a shortcut: the row's menu and the author card's button do the same. -->
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
            <span
              class="avatar-hit"
              role="img"
              aria-label={authorLabel(commit)}
              onpointerenter={(e) => showCardSoon(e, rect => ({ kind: 'author', rect, commit }))}
              onpointerleave={hideCardSoon}
              onclick={(e) => authorAltClick(commit, e)}
            ><Avatar email={commit.author.email} name={commit.author.name} /></span>
          {/if}
        </span>
      {/if}
    {/snippet}

    <!-- Column headers (the narrow sidebar layout has none) -->
    {#if !compact}
    <div class="graph-header" style={contentWidth ? `width: ${contentWidth}px;` : ''}>
      <div class="col-message">{t('graph.description')}</div>
      <div class="col-meta">
        <span class="sig-slot"></span>
        <div class="col-hash">{t('graph.sha')}</div>
        <div class="col-date">{t('graph.date')}</div>
      </div>
    </div>
    {/if}

    <!-- Virtual scroll container -->
    <div
      class="scroll-content"
      style="height: {totalHeight}px; position: relative;{contentWidth ? ` width: ${contentWidth}px;` : ''}"
      role="presentation"
      onpointermove={handleRowHover}
      bind:this={scrollContentEl}
      onpointerleave={handleRowsLeave}
      onpointerdown={() => { if (compact) hideHoverCard(); }}
    >
      <!-- Lane layer: paths, merge links and commit nodes (lib/graph/scene.ts, paint.ts) -->
      {#if !flat}
      <canvas
        class="graph-lines"
        bind:this={canvasEl}
        style="position: absolute; left: 0; top: {rowTop(startIndex)}px; width: {graphWidth}px; height: {rowTop(endIndex) - rowTop(startIndex)}px;"
        aria-hidden="true"
      ></canvas>
      {/if}

      <!-- Node target: the canvas ignores pointer events (rows sit beneath it),
           so the hovered row's node gets a target on top that names its author
           (there is no author column); clicks on it act on the row. -->
      <div class="node-hits" style="width: {graphWidth}px; height: {totalHeight}px;">
        {#if nodeHit}
          {@const hitCommit = nodeHit.commit}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <span
            class="node-hit"
            style="left: {nodeHit.left}px; top: {nodeHit.top}px; width: {nodeHit.size}px; height: {nodeHit.size}px;"
            use:tooltip={compact ? '' : () => `${authorLabel(hitCommit)}\n${t('graph.authorAltClick')}`}
            onpointerenter={(e) => showCardSoon(e, rect => ({ kind: 'dot', rect, commit: hitCommit, index: nodeHit.index }))}
            onpointerleave={hideCardSoon}
            onclick={(e) => { if (!authorAltClick(hitCommit, e)) handleRowClick(hitCommit, e); }}
            ondblclick={() => handleRowDblClick(hitCommit)}
            oncontextmenu={(e) => onCommitContextMenu(e, hitCommit)}
          ></span>
        {/if}
      </div>

      <!-- Expand/collapse chevrons in the gutter in front of the graph: a merge
           folds the commits it brought in, a branch tip its own commits (#95). -->
      {#if hasFolds}
        <div class="fold-gutter" style="width: {GUTTER_W}px; height: {totalHeight}px;">
          {#each visibleFolds as { dot, commit: foldCommit, index } (foldCommit.hash)}
            {#if dot.fold}
              {@const label = foldLabel(dot.fold, dot.foldKind)}
              <button
                class="fold-toggle"
                class:collapsed={dot.fold === 'collapsed'}
                style="top: {rowTop(index)}px; height: {ROW_HEIGHT}px;"
                aria-label={label}
                aria-expanded={dot.fold !== 'collapsed'}
                use:tooltip={label}
                onpointerdown={(e) => e.stopPropagation()}
                onmousedown={(e) => e.stopPropagation()}
                onclick={(e) => { e.stopPropagation(); setMergeCollapsed(foldCommit.hash, dot.fold !== 'collapsed'); }}
                oncontextmenu={(e) => { e.stopPropagation(); onCommitContextMenu(e, foldCommit); }}
              >
                <i class="codicon codicon-chevron-{dot.fold === 'collapsed' ? 'right' : 'down'}"></i>
              </button>
            {/if}
          {/each}
        </div>
      {/if}

      <!-- Commit rows -->
      <div
        class="visible-rows"
        style="position: absolute; top: 0; width: 100%;"
        role="rowgroup"
      >
        {#each rowSlots as slot}
          {#if slot}
          {@const commit = slot.commit}
          {@const index = slot.index}
          {@const dot = displayDots[index]}
          {@const nodeColor = dot ? resolveGraphColor(graphColorsStore.palette, dot.color, dot.colorOverride) : '#888'}
          <div
            class="commit-row"
            class:hovered={hoveredHash === commit.hash}
            class:selected={uiStore.selectedCommitHashes.length > 0
              ? uiStore.selectedCommitHashes.includes(commit.hash)
              : uiStore.selectedCommitHash === commit.hash}
            class:highlighted={contextMenuHash === commit.hash}
            class:search-match={isSearchActive && searchMatchedHashes?.has(commit.hash)}
            class:search-dim={isSearchActive && !searchMatchedHashes?.has(commit.hash)}
            class:search-current={searchNavigateHash === commit.hash}
            class:other-branch={!flat && !isSearchActive && !currentBranchCommits.has(commit.hash) && commit.hash !== 'UNCOMMITTED' && !(compact && currentBranchRemoteAhead.has(commit.hash))}
            class:incoming={compact && currentBranchRemoteAhead.has(commit.hash)}
            class:unreachable={commit.unreachable === true}
            class:compare-mode={uiStore.multiSelectArmed && !uiStore.selectedCommitHashes.includes(commit.hash)}
            class:compare-base={uiStore.multiSelectArmed && uiStore.selectedCommitHashes.includes(commit.hash)}
            class:compare-active={uiStore.comparing && (uiStore.compareRef1 === commit.hash || uiStore.compareRef2 === commit.hash)}
            class:bisect-mode={bisectBadCommit !== null && bisectBadCommit !== commit.hash}
            class:bisect-bad={bisectBadCommit === commit.hash}
            class:bisect-start-bad={bisectActive && bisectStartBad === commit.hash}
            class:bisect-start-good={bisectActive && bisectStartGood === commit.hash}
            class:bisect-culprit={bisectCulpritHash !== null && commit.hash.startsWith(bisectCulpritHash)}
            class:focus-ring={focusRingHash === commit.hash}
            data-hash={commit.hash}
            aria-expanded={compact && onCommitOpen ? expandedHash === commit.hash : undefined}
            style="top: {rowTop(index)}px; height: {ROW_HEIGHT}px;"
            onclick={(e) => handleRowClick(commit, e)}
            ondblclick={() => handleRowDblClick(commit)}
            oncontextmenu={(e) => { if (commit.hash === 'UNCOMMITTED') onUncommittedContextMenu(e); else onCommitContextMenu(e, commit); }}
            use:tooltip={commit.hash === 'UNCOMMITTED' ? wipTooltip(commit) : ''}
            role="row"
            tabindex={tabStopHash === commit.hash ? 0 : -1}
            onfocus={() => handleRowFocus(commit.hash)}
            onblur={() => handleRowBlur(commit.hash)}
            onkeydown={(e) => {
              if (e.key !== 'Enter') return;
              if (onCommitOpen) {
                openCommit(commit.hash);
              } else if (commit.hash === 'UNCOMMITTED') {
                uiStore.selectedCommitHash = null;
                vscode.postMessage({ type: 'openScmView' });
              } else {
                if (onCommitOpen) openCommit(commit.hash);
                else selectCommit(commit.hash);
              }
            }}
          >
            <div class="col-message" style="padding-left: {flat ? FLAT_PAD : laneX(displayLeftMargin[index] ?? LANE0_UNITS) + 4}px;">
              {#if compact}
                <!-- The node itself shows to push / to pull. -->
              {:else if currentBranchLocalOnly.has(commit.hash)}
                <span class="local-dot" use:tooltip={t('graph.notPushed')}></span>
              {:else if currentBranchRemoteAhead.has(commit.hash)}
                <span class="remote-dot" use:tooltip={t('graph.remoteOnly')}></span>
              {/if}
              {#each commit.refs.filter(r => {
                  if (r.type === 'working-dir') return false;
                  if (r.type === 'remote-branch') {
                    if (r.name === 'HEAD') return false;
                    if (remoteFilter.length > 0 && !remoteFilter.includes(r.remote ?? '')) return false;
                    // Tracked remote branches are shown as cloud-only badges alongside the local badge.
                    // Skip this optimization when local badges are hidden — show the full remote badge instead.
                    if (remoteFilter.length === 0 || remoteFilter.includes('local')) {
                      const localRefs = commit.refs.filter(lr => lr.type === 'branch' || lr.type === 'head');
                      for (const lr of localRefs) {
                        const localInfo = localBranchMap.get(lr.name);
                        if (localInfo?.upstream === `${r.remote}/${r.name}`) return false;
                      }
                    }
                  }
                  if ((r.type === 'branch' || r.type === 'head') && remoteFilter.length > 0 && !remoteFilter.includes('local')) {
                    return false;
                  }
                  return true;
                }).sort((a, b) => {
                  const order = { head: 0, branch: 1, 'remote-branch': 2, tag: 3, stash: 4, 'working-dir': 5 };
                  return (order[a.type] ?? 4) - (order[b.type] ?? 4);
                }) as ref}
                  {@const hasRemote = (ref.type === 'branch' || ref.type === 'head') && (() => {
                    const localInfo = localBranchMap.get(ref.name);
                    if (!localInfo?.upstream) return false;
                    return commit.refs.some(r => r.type === 'remote-branch' && `${r.remote}/${r.name}` === localInfo.upstream);
                  })()}
                  {@const trackedUpstream = (ref.type === 'branch' || ref.type === 'head') ? (localBranchMap.get(ref.name)?.upstream ?? null) : null}
                  {@const isWtBranch = (ref.type === 'branch' || ref.type === 'head') && worktreeBranches.has(ref.name)}
                  {@const badgeColor = ref.type === 'tag' ? '#f0c040' : ref.type === 'stash' ? 'var(--text-secondary, #888)' : isWtBranch ? '#4caf50' : nodeColor}
                  {@const showCloudOnly = hasRemote && trackedUpstream && (remoteFilter.length === 0 || (remoteFilter.includes('local') && remoteFilter.includes(commit.refs.find(r => r.type === 'remote-branch' && `${r.remote}/${r.name}` === trackedUpstream)?.remote ?? '')))}
                  {#if showCloudOnly}
                    <span
                      class="ref-badge badge-cloud-only"
                      style="--badge-color: {badgeColor};"
                      class:badge-head={ref.type === 'head'}
                      class:badge-fixed={isWtBranch}
                      use:tooltip={compact ? '' : t('graph.branchBadgeTooltip', { ref: trackedUpstream ?? '' })}
                      onpointerenter={(e) => labelEnter(e, index, ref, commit, true)}
                      onpointerleave={labelLeave}
                      onfocus={(e) => labelEnter(e, index, ref, commit, true)}
                      onblur={labelLeave}
                      onclick={(e) => handleBranchBadgeClick(e, trackedUpstream ? `refs/remotes/${trackedUpstream}` : null)}
                      ondblclick={(e) => {
                        e.stopPropagation();
                        checkOutLabel(ref.name);
                      }}
                      role="button"
                      tabindex={0}
                      onkeydown={(e) => {
                        if (e.key === 'Enter') {
                          checkOutLabel(ref.name);
                        }
                      }}
                    >
                      <i class="codicon codicon-cloud ref-icon"></i>
                    </span>
                  {/if}
                  <span
                    class="ref-badge"
                    style="--badge-color: {badgeColor};{ref.type === 'stash' ? ' --fixed-tint: 28%;' : ''}"
                    class:badge-fixed={ref.type === 'tag' || ref.type === 'stash' || isWtBranch}
                    class:badge-head={ref.type === 'head'}
                    class:badge-no-bar={showCloudOnly}
                    draggable={ref.type === 'branch' || ref.type === 'head'}
                    class:drag-over={dragOverBranch === ref.name && (ref.type === 'branch' || ref.type === 'head')}
                    ondragstart={(e) => {
                      if (ref.type !== 'branch' && ref.type !== 'head') return;
                      dragSourceBranch = ref.name;
                      e.dataTransfer?.setData('text/plain', ref.name);
                    }}
                    ondragover={(e) => {
                      if ((ref.type === 'branch' || ref.type === 'head') && dragSourceBranch && dragSourceBranch !== ref.name) {
                        e.preventDefault();
                        dragOverBranch = ref.name;
                      }
                    }}
                    ondragleave={() => { if (dragOverBranch === ref.name) dragOverBranch = null; }}
                    ondrop={(e) => { if (ref.type === 'branch' || ref.type === 'head') onBranchDrop(e, ref.name); }}
                    ondragend={() => { dragSourceBranch = null; dragOverBranch = null; }}
                    use:tooltip={compact ? '' : isWtBranch && ref.type === 'branch'
                      ? t('graph.worktreeBadgeTooltip', { ref: ref.name })
                      : focusRefOf(ref)
                      ? t('graph.branchBadgeTooltip', { ref: ref.type === 'remote-branch' ? ref.remote + '/' + ref.name : ref.name })
                      : t('graph.dblClickCheckout', { ref: ref.name })}
                    onpointerenter={(e) => labelEnter(e, index, ref, commit)}
                    onpointerleave={labelLeave}
                    onfocus={(e) => labelEnter(e, index, ref, commit)}
                    onblur={labelLeave}
                    onclick={(e) => handleBranchBadgeClick(e, focusRefOf(ref))}
                    ondblclick={(e) => {
                      e.stopPropagation();
                      if (ref.type === 'remote-branch') {
                        const trackingLocal = upstreamBranchMap.get(`${ref.remote}/${ref.name}`);
                        const sync = compact && trackingLocal?.current ? upstreamSync() : null;
                        if (sync) {
                          // Sidebar graph, the checked-out branch's upstream: bring its commits in
                          // (fast-forward, or the merge/rebase choice under the label once diverged).
                          // The editor graph keeps the Fast-forward dialog.
                          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          bringIn(sync, items => { contextMenu = { x: r.left, y: r.bottom + 2, items }; });
                        } else if (trackingLocal) {
                          fastForwardLocalBranch = trackingLocal.name;
                          fastForwardRemote = `${ref.remote}/${ref.name}`;
                          showFastForwardModal = true;
                        } else {
                          doCheckoutRemote(`${ref.remote}/${ref.name}`, ref.name);
                        }
                      } else if (ref.type === 'tag' || ref.type === 'stash') {
                        checkoutCommitDetachedHead(ref.type === 'stash' ? commit.hash : ref.name);
                      } else {
                        checkOutLabel(ref.name);
                      }
                    }}
                    role="button"
                    tabindex={0}
                    onkeydown={(e) => {
                      if (e.key === 'Enter') {
                        if (ref.type === 'remote-branch') {
                          const trackingLocal = upstreamBranchMap.get(`${ref.remote}/${ref.name}`);
                          if (trackingLocal) {
                            fastForwardLocalBranch = trackingLocal.name;
                            fastForwardRemote = `${ref.remote}/${ref.name}`;
                            showFastForwardModal = true;
                          } else {
                            doCheckoutRemote(`${ref.remote}/${ref.name}`, ref.name);
                          }
                        } else if (ref.type === 'tag' || ref.type === 'stash') {
                          checkoutCommitDetachedHead(ref.type === 'stash' ? commit.hash : ref.name);
                        } else {
                          checkOutLabel(ref.name);
                        }
                      }
                    }}
                  >
                    {#if ref.type === 'head'}
                      <i class="codicon codicon-check ref-icon"></i>
                      {#if worktreeBranches.has(ref.name)}<i class="codicon codicon-worktree ref-icon"></i>{/if}
                      {ref.name}
                    {:else if ref.type === 'remote-branch'}
                      <i class="codicon codicon-cloud ref-icon"></i>
                      {ref.remote}/{ref.name}
                    {:else if ref.type === 'tag'}
                      <i class="codicon codicon-tag ref-icon"></i>
                      {ref.name}
                    {:else if ref.type === 'stash'}
                      <i class="codicon codicon-archive ref-icon"></i>
                      {ref.name}
                    {:else}
                      {#if (ref.type === 'branch') && worktreeBranches.has(ref.name)}<i class="codicon codicon-worktree ref-icon"></i>
                      {:else if compact}<i class="codicon codicon-git-branch ref-icon"></i>{/if}
                      {ref.name}
                    {/if}
                  </span>
                {/each}
                {#if commit.hash === 'UNCOMMITTED'}
                  <!-- Working Changes: changed-file count, label, current branch. -->
                  {@const counts = workingChangeCounts(commit)}
                  <span class="wip-count" class:wip-clean={counts.files === 0}>
                    <i class="codicon codicon-edit"></i>{counts.files}
                  </span>
                  <span class="wip-label truncate">{t('graph.workingChanges')}</span>
                  {#if wipBranch}
                    {@const wipRef = branchStore.head.detached ? 'HEAD' : `refs/heads/${wipBranch}`}
                    <span
                      class="ref-badge wip-branch"
                      style="--badge-color: {nodeColor};"
                      role="button"
                      tabindex={0}
                      use:tooltip={t('graph.wipBranchTooltip', { ref: wipBranch })}
                      onclick={(e) => {
                        if (bisectBadCommit || e.ctrlKey || e.metaKey || e.shiftKey) return;
                        e.stopPropagation();
                        commitStore.focusOnBranch(wipRef);
                      }}
                      onkeydown={(e) => { if (e.key === 'Enter') commitStore.focusOnBranch(wipRef); }}
                    >
                      <i class="codicon codicon-{branchStore.head.detached ? 'git-commit' : 'git-branch'} ref-icon"></i>
                      {wipBranch}
                      {#if !branchStore.head.detached && branchStore.currentBranch?.upstream}
                        <i class="codicon codicon-cloud ref-icon wip-upstream"></i>
                      {/if}
                    </span>
                  {/if}
                {:else}
                  <!-- The sidebar's hover panel shows the whole subject: a tooltip would cover it. -->
                  <span class="commit-subject truncate" use:tooltip={compact ? '' : commit.subject}><LinkifiedText text={commit.subject} /></span>
                  {#if hiddenTotal(commit.hash) > 0}
                    {@const foldLabel = hiddenLabel(commit.hash)}
                    <span class="fold-count" aria-label={foldLabel} use:tooltip={foldLabel}>+{hiddenTotal(commit.hash)}</span>
                  {/if}
                {/if}
            </div>
              {#if horizontalScroll}
                <!-- Space is reserved here; the visible meta is the pinned overlay below. -->
                <div class="col-meta-spacer" style="width: {RIGHT_COLS_WIDTH}px;"></div>
              {:else if compact}
                <div class="col-meta">{@render compactMetaCells(commit)}</div>
              {:else}
                <div class="col-meta">{@render metaCells(commit)}</div>
              {/if}
          </div>
          {/if}
        {/each}
      </div>

      <!-- The open commit's files (sidebar), embedded in the space under its row. -->
      {#if expandedIndex >= 0 && expandedPanel}
        <div
          class="expanded-panel"
          style="top: {(expandedIndex + 1) * ROW_HEIGHT}px; height: {expandedHeight}px;"
          role="presentation"
          onpointermove={(e) => e.stopPropagation()}
        >
          {@render expandedPanel()}
        </div>
      {/if}

      <!-- Pinned meta columns (horizontal-scroll mode). A direct child of
           .scroll-content, so its z-index reliably sits above the graph SVG without
           depending on descendants escaping the rows' stacking context. -->
      {#if horizontalScroll}
        <div
          class="meta-overlay"
          style="height: {totalHeight}px; width: {RIGHT_COLS_WIDTH}px;"
        >
          {#each rowSlots as slot}
            {#if slot}
            {@const commit = slot.commit}
            {@const index = slot.index}
            <div
              class="meta-row"
              class:selected={uiStore.selectedCommitHashes.length > 0
                ? uiStore.selectedCommitHashes.includes(commit.hash)
                : uiStore.selectedCommitHash === commit.hash}
              class:highlighted={contextMenuHash === commit.hash}
              class:search-dim={isSearchActive && !searchMatchedHashes?.has(commit.hash)}
              class:search-current={searchNavigateHash === commit.hash}
              class:other-branch={!flat && !isSearchActive && !currentBranchCommits.has(commit.hash) && commit.hash !== 'UNCOMMITTED'}
              class:unreachable={commit.unreachable === true}
              class:compare-base={uiStore.multiSelectArmed && uiStore.selectedCommitHashes.includes(commit.hash)}
              class:compare-active={uiStore.comparing && (uiStore.compareRef1 === commit.hash || uiStore.compareRef2 === commit.hash)}
              class:bisect-bad={bisectBadCommit === commit.hash}
              class:bisect-start-bad={bisectActive && bisectStartBad === commit.hash}
              class:bisect-start-good={bisectActive && bisectStartGood === commit.hash}
              class:bisect-culprit={bisectCulpritHash !== null && commit.hash.startsWith(bisectCulpritHash)}
              class:hovered={hoveredHash === commit.hash}
              class:focus-ring={focusRingHash === commit.hash}
              style="top: {rowTop(index)}px; height: {ROW_HEIGHT}px;"
              role="row"
              tabindex={-1}
              onclick={(e) => handleRowClick(commit, e)}
              ondblclick={() => handleRowDblClick(commit)}
              oncontextmenu={(e) => { if (commit.hash === 'UNCOMMITTED') onUncommittedContextMenu(e); else onCommitContextMenu(e, commit); }}
              onkeydown={(e) => { if (e.key === 'Enter') handleRowClick(commit); }}
            >
              {#if compact}{@render compactMetaCells(commit)}{:else}{@render metaCells(commit)}{/if}
            </div>
            {/if}
          {/each}
        </div>
      {/if}

    </div>

    {#if commitStore.hasMore && !isSearchActive}
      <div class="load-more-row">
        <button
          class="load-more-btn"
          disabled={commitStore.loadingMore}
          onclick={loadMore}
        >
          {#if commitStore.loadingMore}
            <span class="spinner"></span>
          {:else}
            <i class="codicon codicon-chevron-down"></i>
          {/if}
          {t('graph.loadMore')}
        </button>
      </div>
    {/if}
  {/if}
</div>

{#if bisectBadCommit}
  <div class="bisect-indicator">
    <i class="codicon codicon-search"></i>
    <span class="bisect-indicator-label">{t('bisect.clickGoodPrompt')}</span>
    <span class="bisect-indicator-hash">{shortHash(bisectBadCommit)}</span>
    <button class="bisect-indicator-cancel" aria-label={t('bisect.cancelSelect')} onclick={() => { bisectBadCommit = null; }}>
      <i class="codicon codicon-close"></i>
    </button>
  </div>
{/if}

{#snippet branchCard(info: LabelCard, hints: boolean)}
  <span class="card-kind">{info.kind}</span>
  <span class="card-title">{info.title}</span>
  {#if info.body}<span class="card-body">{info.body}</span>{/if}
  {#each info.facts as fact, i (i)}
    <span class="card-fact"><span class="card-mark tone-{fact.tone}">{fact.mark}</span>{fact.text}</span>
  {/each}
  {#if hints && info.hints.length}
    <span class="card-hints">
      {#each info.hints as hint, i (i)}<span><b>{hint.key}</b> {hint.text}</span>{/each}
    </span>
  {/if}
{/snippet}

{#if card && !contextMenu}
  {@const c = card}
  <HoverCard rect={c.rect} align={c.kind === 'author' ? 'right' : 'left'} onEnter={clearCardTimer} onLeave={hideCardSoon}>
    {#if c.kind === 'label'}
      {@render branchCard(labelCard(c.ref, { branches: branchStore.branches, current: branchStore.currentBranch, worktrees: worktreePaths, tagMessages, subject: c.commit.subject }, c.cloudOnly), true)}
    {:else if c.kind === 'line'}
      {#if c.ref && c.commit}
        <!-- The label's card, without what clicking the label does. -->
        {@render branchCard(labelCard(c.ref, { branches: branchStore.branches, current: branchStore.currentBranch, worktrees: worktreePaths, tagMessages, subject: c.commit.subject }), false)}
      {:else if c.merged}
        <span class="card-kind">{t('card.kindMergedLine')}</span>
        <span class="card-title">{c.merged.name}</span>
        <span class="card-body">{t('card.mergedLineBody', { hash: shortHash(c.merged.hash) })}</span>
      {:else}
        <span class="card-kind">{t('card.kindLine')}</span>
        <span class="card-title">{t('card.unnamedLine')}</span>
        <span class="card-body">{t('card.unnamedLineBody')}</span>
      {/if}
    {:else if c.kind === 'dot'}
      {@const info = dotCard({
        state: nodeStateOf(c.commit),
        onBranch: currentBranchCommits.has(c.commit.hash),
        parents: (commitStore.graphParents[c.commit.hash] ?? c.commit.parents).length,
        children: childCounts?.get(c.commit.hash) ?? 0,
        branch: branchStore.head.detached ? null : (branchStore.currentBranch?.name ?? null),
        upstream: branchStore.currentBranch?.upstream ?? null,
      })}
      <span class="card-title">{info.title}</span>
      <span class="card-body">{info.body}</span>
    {:else}
      {@const commit = c.commit}
      <span class="card-person">
        <span class="card-avatar"><Avatar email={commit.author.email} name={commit.author.name} /></span>
        <span class="card-person-text">
          <span class="card-title">{displayName(commit.author.name, commit.author.email)}</span>
          <span class="card-email">{commit.author.email}</span>
        </span>
      </span>
      <span class="card-body">{t('card.authored', { age: dateFormatStore.age(commit.author.date), date: dateFormatStore.long(commit.author.date) })}</span>
      {#if commit.committer.email !== commit.author.email || commit.committer.name !== commit.author.name}
        <span class="card-body muted">{t('card.committedBy', { name: displayName(commit.committer.name, commit.committer.email), age: dateFormatStore.age(commit.committer.date) })}</span>
      {/if}
      {#if commitStore.authorFilter?.email !== commit.author.email}
        <button class="card-action" onclick={() => toggleAuthorFilter(commit)}>
          <i class="codicon codicon-filter"></i>{t('card.onlyTheirCommits')}
        </button>
      {/if}
    {/if}
  </HoverCard>
{/if}

{#if hoverCard && !contextMenu}
  <CommitHoverPanel commit={hoverCard.commit} row={hoverCard.row} onLeave={handleHoverPanelLeave} />
{/if}

{#if contextMenu}
  <ContextMenu
    x={contextMenu.x}
    y={contextMenu.y}
    items={contextMenu.items}
    onClose={() => { contextMenu = null; if (!anyModalOpen) contextMenuHash = null; }}
  />
{/if}

{#if interactiveRebaseBase}
  {#await modals.InteractiveRebase() then InteractiveRebase}
    <InteractiveRebase
      base={interactiveRebaseBase}
      branchName={branchStore.currentBranch?.name ?? 'HEAD'}
      baseSubject={commitStore.getCommit(interactiveRebaseBase)?.subject ?? ''}
      onClose={() => { interactiveRebaseBase = null; uiStore.exitMultiSelect(); contextMenuHash = null; }}
    />
  {/await}
{/if}

{#if rebaseTargetBranches}
  {#await modals.RebaseTargetModal() then RebaseTargetModal}
    <RebaseTargetModal
      branches={rebaseTargetBranches}
      currentBranch={branchStore.currentBranch?.name ?? ''}
      base={pendingRebaseBase ?? ''}
      onConfirm={(branch, dirty) => {
        rebaseTargetBranches = null;
        vscode.postMessage({ type: 'checkout', payload: { ref: branch, ...dirty } });
      }}
      onClose={() => {
        if (rebaseTargetBranches) {
          rebaseTargetBranches = null;
          pendingRebaseBase = null;
          uiStore.exitMultiSelect();
          contextMenuHash = null;
        }
      }}
    />
  {/await}
{/if}

{#if rebaseDirtyBranch}
  {#await modals.DirtyActionModal() then DirtyActionModal}
    <DirtyActionModal
      title={t('dirtyAction.title')}
      confirmLabel={t('dirtyAction.continue')}
      onConfirm={(dirty: DirtyPayload) => {
        const branch = rebaseDirtyBranch!;
        rebaseDirtyBranch = null;
        vscode.postMessage({ type: 'checkout', payload: { ref: branch, ...dirty } });
      }}
      onClose={() => {
        if (rebaseDirtyBranch) {
          rebaseDirtyBranch = null;
          pendingRebaseBase = null;
          uiStore.exitMultiSelect();
          contextMenuHash = null;
        }
      }}
    />
  {/await}
{/if}

{#if showResetModal}
  {#await modals.ResetModal() then ResetModal}
    <ResetModal
      hash={resetTarget}
      branchName={branchStore.currentBranch?.name ?? 'HEAD'}
      onConfirm={(mode) => { vscode.postMessage({ type: 'reset', payload: { ref: resetTarget, mode } }); contextMenuHash = null; }}
      onClose={() => { showResetModal = false; contextMenuHash = null; }}
    />
  {/await}
{/if}

{#if showRebaseModal}
  {#await modals.RebaseBranchModal() then RebaseBranchModal}
    <RebaseBranchModal
      branch={branchStore.currentBranch?.name ?? 'current branch'}
      onto={rebaseTarget}
      onClose={() => { showRebaseModal = false; contextMenuHash = null; }}
      onRebase={(options) => { showRebaseModal = false; contextMenuHash = null; vscode.postMessage({ type: 'rebase', payload: { onto: rebaseTarget, autostash: options.autostash, pushAfter: options.pushAfter } }); }}
    />
  {/await}
{/if}

{#if cherryPickTargets}
  {#await modals.CherryPickModal() then CherryPickModal}
    <CherryPickModal
      commits={cherryPickTargets.map(hash => {
        const c = commitStore.getCommit(hash);
        return { hash, abbreviatedHash: c?.abbreviatedHash ?? shortHash(hash), subject: c?.subject ?? '' };
      })}
      branch={branchStore.currentBranch?.name ?? 'current branch'}
      onClose={() => { cherryPickTargets = null; contextMenuHash = null; }}
      onCherryPick={({ noCommit, pushAfter }) => {
        // Snapshot the $state proxy into a plain array — posting the proxy
        // directly throws DataCloneError and the message silently never sends.
        const commits = [...cherryPickTargets!];
        cherryPickTargets = null;
        contextMenuHash = null;
        if (commits.length > 1) {
          uiStore.exitMultiSelect();
          vscode.postMessage({ type: 'cherryPick', payload: { commit: commits[0], commits, noCommit, pushAfter } });
        } else {
          vscode.postMessage({ type: 'cherryPick', payload: { commit: commits[0], noCommit, pushAfter } });
        }
      }}
    />
  {/await}
{/if}

{#if showRevertModal}
  {#await modals.RevertModal() then RevertModal}
    <RevertModal
      commit={revertTarget}
      branch={branchStore.currentBranch?.name ?? 'current branch'}
      onClose={() => { showRevertModal = false; contextMenuHash = null; }}
      onRevert={({ noCommit, pushAfter }) => { showRevertModal = false; contextMenuHash = null; vscode.postMessage({ type: 'revert', payload: { commit: revertTarget, noCommit, pushAfter } }); }}
    />
  {/await}
{/if}

{#if autosquashTarget}
  {#await modals.AutosquashCommitModal() then AutosquashCommitModal}
    <AutosquashCommitModal
      mode={autosquashTarget.mode}
      commit={autosquashTarget.hash}
      subject={autosquashTarget.subject}
      message={autosquashTarget.message}
      onClose={() => { autosquashTarget = null; contextMenuHash = null; }}
      onConfirm={(message) => {
        const target = autosquashTarget!;
        autosquashTarget = null;
        contextMenuHash = null;
        if (target.mode === 'amend') {
          vscode.postMessage({ type: 'commitAmendFixup', payload: { commit: target.hash, message: message ?? '' } });
        } else {
          vscode.postMessage({ type: target.mode === 'fixup' ? 'commitFixup' : 'commitSquash', payload: { commit: target.hash } });
        }
      }}
    />
  {/await}
{/if}

{#if squashChain}
  {#await modals.SquashModal() then SquashModal}
    <SquashModal
      chain={squashChain}
      base={squashChain[0].parents[0]}
      hasPushedCommits={!!branchStore.currentBranch?.upstream
        && squashChain.some(c => !currentBranchLocalOnly.has(c.hash))}
      onClose={() => { squashChain = null; uiStore.exitMultiSelect(); contextMenuHash = null; }}
    />
  {/await}
{/if}

{#if showCheckoutCommitModal}
  {@const commitForHash = commitStore.getCommit(checkoutCommitHash)}
  {@const linkedBranches = commitForHash && !checkoutCommitDetached ? commitForHash.refs.filter(r => r.type === 'branch' || r.type === 'head').map(r => r.name) : []}
  {@const linkedRemoteBranches = commitForHash && !checkoutCommitDetached ? commitForHash.refs.filter(r => r.type === 'remote-branch' && r.name !== 'HEAD').map(r => ({ remote: r.remote!, name: r.name })) : []}
  {#await modals.CheckoutCommitModal() then CheckoutCommitModal}
    <CheckoutCommitModal
      hash={checkoutCommitHash}
      {linkedBranches}
      {linkedRemoteBranches}
      currentBranch={branchStore.currentBranch?.name}
      onCheckout={(ref, dirty) => {
        if (linkedBranches.includes(ref)) {
          doCheckout(ref, false, dirty);
        } else if (linkedRemoteBranches.some(rb => `${rb.remote}/${rb.name}` === ref)) {
          const rb = linkedRemoteBranches.find(rb => `${rb.remote}/${rb.name}` === ref)!;
          doCheckoutRemote(`${rb.remote}/${rb.name}`, rb.name, dirty);
        } else {
          doCheckout(ref, false, dirty);
        }
      }}
      onClose={() => { showCheckoutCommitModal = false; }}
    />
  {/await}
{/if}

{#if showFastForwardModal}
  {#await modals.FastForwardModal() then FastForwardModal}
    <FastForwardModal
      localBranch={fastForwardLocalBranch}
      remote={fastForwardRemote}
      isCurrentBranch={fastForwardLocalBranch === branchStore.currentBranch?.name}
      onClose={() => { showFastForwardModal = false; }}
      onConfirm={(noCheckout) => {
        showFastForwardModal = false;
        const local = fastForwardLocalBranch;
        const remote = fastForwardRemote;
        // A no-checkout fast-forward leaves the working tree alone, so the dirty
        // (stash/clean) payload is irrelevant there.
        const dp = noCheckout ? {} : { ...pendingCheckoutDirtyPayload };
        pendingCheckoutDirtyPayload = {};
        vscode.postMessage({ type: 'fastForward', payload: { local, remote, noCheckout, ...dp } });
      }}
    />
  {/await}
{/if}

{#if showPullAfterCheckoutModal}
  {#await modals.PullAfterCheckoutModal() then PullAfterCheckoutModal}
    <PullAfterCheckoutModal
      branchName={pullAfterCheckoutRef}
      behind={pullAfterCheckoutBehind}
      onClose={() => { showPullAfterCheckoutModal = false; }}
      onCheckoutOnly={() => { showPullAfterCheckoutModal = false; doCheckout(pullAfterCheckoutRef, false, pendingCheckoutDirtyPayload, true); }}
      onCheckoutAndPull={() => { showPullAfterCheckoutModal = false; doCheckout(pullAfterCheckoutRef, true, pendingCheckoutDirtyPayload, true); }}
    />
  {/await}
{/if}

{#if showWorktreeBlockedModal}
  {#await modals.WorktreeBlockedModal() then WorktreeBlockedModal}
    <WorktreeBlockedModal
      branchRef={worktreeBlockedRef}
      displayPath={worktreeBlockedPath}
      onClose={() => { showWorktreeBlockedModal = false; }}
      onOpenInNewWindow={() => {
        vscode.postMessage({ type: 'openWorktreeInNewWindow', payload: { path: worktreeBlockedAbsPath } });
        showWorktreeBlockedModal = false;
      }}
    />
  {/await}
{/if}

<style>
  /* ---- Layout ---- */
  .commit-graph {
    height: 100%;
    overflow-y: auto;
    overflow-x: auto;
    position: relative;
  }

  /* Sidebar: 22px rows with a smaller font, ref badges to match. */
  .commit-graph.compact {
    font-size: 12px;
  }

  .commit-graph.compact .ref-badge,
  .commit-graph.compact .badge-cloud-only {
    line-height: 15px;
    padding-top: 0;
    padding-bottom: 0;
  }

  .commit-graph.compact .badge-cloud-only {
    height: 17px; /* line-height + border, level with its name badge */
  }

  /* Sidebar labels: a neutral fill, the icon in the lane's colour (no bar);
     the current branch keeps its lane-coloured fill and a white check. */
  .commit-graph.compact .ref-badge {
    padding-left: 5px;
    border-color: transparent;
    background: rgba(255, 255, 255, 0.08);
  }
  .commit-graph.compact .ref-badge::before { content: none; }
  .commit-graph.compact .ref-badge .ref-icon { color: var(--badge-color); }
  .commit-graph.compact .ref-badge.badge-head { background: color-mix(in srgb, var(--badge-color) 55%, transparent); }
  .commit-graph.compact .ref-badge.badge-head .ref-icon { color: inherit; }
  .commit-graph.compact .badge-cloud-only { padding-left: 4px; }
  :global(body.vscode-light) .commit-graph.compact .ref-badge { background: rgba(0, 0, 0, 0.06); border-color: transparent; }
  :global(body.vscode-light) .commit-graph.compact .ref-badge.badge-head { background: color-mix(in srgb, var(--badge-color) 55%, #fff); }
  :global(body.vscode-high-contrast) .commit-graph.compact .ref-badge { border-color: var(--badge-color); }

  /* Sidebar: rows with commits to pull get a faint blue tint. */
  .commit-graph.compact .commit-row.incoming:not(.selected):not(.hovered) {
    background: color-mix(in srgb, var(--graph-incoming, #75beff) 7%, transparent);
  }

  /* Sidebar: the author's picture at the right edge, after the age. */
  .col-avatar {
    width: 24px;
    flex-shrink: 0;
    box-sizing: border-box;
    padding: 0 4px 0 4px;
    display: flex;
    align-items: center;
  }
  .avatar-hit {
    display: inline-block;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    overflow: hidden;
  }

  /* Sidebar: the open commit's files, between its row and the next. */
  .expanded-panel {
    position: absolute;
    left: 0;
    right: 0;
    z-index: 3;
  }
  .expanded-panel :global(.inline-files) { height: 100%; }

  /* Sidebar hover cards (HoverCard.svelte holds the box). */
  .card-kind { font-size: 10px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--vscode-descriptionForeground); }
  .card-title { font-weight: 600; word-break: break-word; }
  .card-body { word-break: break-word; }
  .card-body.muted, .card-email { color: var(--vscode-descriptionForeground); }
  .card-email { font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card-fact { display: flex; gap: 6px; }
  .card-mark { flex-shrink: 0; width: 12px; text-align: center; font-weight: 600; }
  .card-mark.tone-up { color: var(--graph-outgoing, #e8a33d); }
  .card-mark.tone-down { color: var(--graph-incoming, #75beff); }
  .card-mark.tone-muted { color: var(--vscode-descriptionForeground); }
  .card-hints {
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin-top: 2px;
    padding-top: 5px;
    border-top: 1px solid var(--vscode-editorHoverWidget-border, rgba(128, 128, 128, 0.25));
    color: var(--vscode-descriptionForeground);
    font-size: 11px;
  }
  .card-hints b { color: var(--vscode-foreground); font-weight: 600; }
  .card-person { display: flex; align-items: center; gap: 10px; }
  .card-avatar { width: 32px; height: 32px; border-radius: 50%; overflow: hidden; flex-shrink: 0; }
  .card-action {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-top: 2px;
    padding: 2px 6px 2px 4px;
    background: none;
    border: none;
    border-radius: 4px;
    color: var(--vscode-textLink-foreground, #3794ff);
    font: inherit;
    cursor: pointer;
  }
  .card-action:hover { background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1)); }
  .card-action:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: -1px; }
  .card-person-text { display: flex; flex-direction: column; min-width: 0; }

  .loading, .empty {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 100%;
    color: var(--text-secondary);
    font-size: 13px;
  }

  /* ---- Load More ---- */
  .load-more-row {
    display: flex;
    justify-content: center;
    padding: 10px 0 12px;
  }

  .load-more-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 16px;
    font-size: inherit;
    background: transparent;
    color: var(--text-secondary);
    border: 1px solid var(--border-color);
    border-radius: 4px;
    cursor: pointer;
  }

  .load-more-btn:hover:not(:disabled) {
    color: var(--text-primary);
    background: var(--bg-hover);
    border-color: var(--text-secondary);
  }

  .load-more-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* ---- Header ---- */
  .graph-header {
    display: flex;
    align-items: center;
    height: 32px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border-color);
    font-size: 0.9em;
    font-weight: 600;
    text-transform: uppercase;
    color: var(--text-secondary);
    position: sticky;
    top: 0;
    z-index: 10;
  }

  .graph-header > div {
    padding: 0 10px;
  }

  /* ---- Lane layer - must be ABOVE rows so nodes/lines are visible ---- */
  .graph-lines {
    pointer-events: none;
    z-index: 3;
  }

  .node-hits {
    position: absolute;
    top: 0;
    /* Clip like the canvas so a target on a clipped lane can't cover the message column. */
    overflow: hidden;
    pointer-events: none;
    z-index: 4;
  }

  .node-hit {
    position: absolute;
    border-radius: 50%;
    cursor: pointer;
    pointer-events: auto;
  }

  /* Expand/collapse chevrons in front of the graph. */
  .fold-gutter {
    position: absolute;
    top: 0;
    left: 0;
    pointer-events: none;
    z-index: 4;
  }

  .fold-toggle {
    position: absolute;
    left: 0;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text-secondary);
    opacity: 0.55;
    cursor: pointer;
    pointer-events: auto;
  }

  .fold-toggle.collapsed {
    opacity: 1;
    color: var(--text-primary);
  }

  .fold-toggle:hover {
    opacity: 1;
    background: var(--bg-hover);
  }

  .fold-toggle:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, #007fd4);
    outline-offset: -1px;
  }

  .fold-toggle .codicon {
    font-size: 12px;
  }

  /* Working Changes row: changed-file count, label, current branch. */
  .wip-count {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
    padding: 0 5px;
    border-radius: 3px;
    background: var(--vscode-badge-background, #4d4d4d);
    color: var(--vscode-badge-foreground, #fff);
    font-size: 0.9em;
    font-variant-numeric: tabular-nums;
  }

  .wip-count .codicon {
    font-size: 0.95em;
  }

  .wip-count.wip-clean {
    opacity: 0.6;
  }

  .wip-label {
    flex-shrink: 1;
    min-width: 0;
    font-weight: 600;
    font-style: italic;
  }

  .wip-branch {
    flex-shrink: 0;
  }

  .wip-upstream {
    margin-left: 3px;
  }

  /* Sits after the subject in .col-message (a flex row with a 5px gap): the
     subject shrinks with an ellipsis, the badge never does, so long messages
     can't cover it. */
  .fold-count {
    flex-shrink: 0;
    padding: 0 5px;
    border-radius: 8px;
    font-size: 0.85em;
    opacity: 0.8;
    background: var(--vscode-badge-background, #4d4d4d);
    color: var(--vscode-badge-foreground, #fff);
  }

  .visible-rows {
    z-index: 1;
  }

  /* ---- Commit row ---- */
  .commit-row {
    /* A pooled slot, placed at its row (top) in .visible-rows. */
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    font-size: inherit;
    cursor: pointer;
    transition: background 0.08s;
    user-select: none;
  }

  /* Driven by hoveredHash (not :hover) so the row and the pinned meta overlay
     highlight in the same reactive tick instead of a frame apart. */
  .commit-row.hovered {
    background: var(--bg-hover);
  }

  .commit-row.compare-base {
    background: rgba(99, 176, 244, 0.12);
    box-shadow: inset 3px 0 0 #63b0f4;
  }

  .commit-row.compare-active {
    background: rgba(99, 176, 244, 0.10);
    box-shadow: inset 3px 0 0 #63b0f4;
  }

  .commit-row.compare-mode {
    cursor: pointer;
  }

  .commit-row.compare-mode:hover {
    background: rgba(99, 176, 244, 0.08);
  }

  .commit-row.selected {
    background: var(--bg-selected);
    color: var(--text-selected);
  }

  /* Right-click (context menu) highlight. In normal mode this full outline encloses
     the whole row; in scroll mode the pinned overlay draws the right side (see
     .meta-row.highlighted) while this covers the message side. */
  .commit-row.highlighted:not(.selected) {
    background: var(--bg-hover);
    outline: 1px solid var(--vscode-focusBorder, #007fd4);
    outline-offset: -1px;
  }
  /* The browser ring is replaced by .focus-ring, set only for keyboard focus
     (see handleRowFocus); a mouse click shows just the selection background. */
  .commit-row:focus-visible { outline: none; }
  .commit-row.focus-ring {
    outline: 1px solid var(--vscode-list-focusOutline, var(--vscode-focusBorder, #007fd4));
    outline-offset: -1px;
  }

  .commit-row:not(.other-branch) .commit-subject {
    font-weight: normal;
  }

  .commit-row.other-branch .commit-subject,
  .commit-row.other-branch .col-hash,
  .commit-row.other-branch .col-date {
    opacity: 0.6;
  }

  .commit-row.search-dim {
    opacity: 0.3;
  }

  /* Reflog-only commits (#64): nothing but the reflog reaches them. Italic +
     faded so they read as "history that no longer exists on any ref". */
  .commit-row.unreachable .commit-subject,
  .commit-row.unreachable .col-hash,
  .commit-row.unreachable .col-date,
  .meta-row.unreachable {
    opacity: 0.45;
    font-style: italic;
  }

  .commit-row.search-match {
    opacity: 1;
  }

  .commit-row.search-current {
    background: color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 20%, transparent);
    box-shadow: inset 3px 0 0 var(--vscode-focusBorder, #007fd4);
  }

  /* ---- Columns ---- */
  .col-message {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 10px;
    overflow: hidden;
  }

  /* In normal mode the meta wrapper is transparent to layout, so author/hash/date
     behave exactly as direct flex children of the row. */
  .col-meta {
    display: contents;
  }

  /* The graph header's meta columns stay pinned to the right while the header
     scrolls horizontally. (The body rows use the overlay below instead.) */
  .commit-graph.h-scroll .col-meta {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    position: sticky;
    right: 0;
    z-index: 5;
    background-color: var(--bg-secondary);
    /* Cancel the `.graph-header > div` padding so the header labels line up exactly
       with the overlay content below (whose cells carry their own padding). */
    padding: 0;
  }

  /* Reserve the meta width inside each scrolling row. The visible meta is painted
     by the pinned overlay, which is layered separately above the graph. */
  .col-meta-spacer {
    flex-shrink: 0;
  }

  /* Isolate so the graph SVG and the pinned meta overlay resolve their z-index in
     one local context, regardless of any ancestor stacking contexts. */
  .commit-graph.h-scroll .scroll-content {
    isolation: isolate;
  }

  /* In horizontal-scroll mode the load-more row would otherwise sit at the
     content's left origin and slide out of view as the user scrolls right to
     follow a wide graph. Pin it to the left of the viewport (width stays the
     visible width, so the centered button is always reachable without
     horizontally scrolling back). */
  .commit-graph.h-scroll .load-more-row {
    position: sticky;
    left: 0;
    width: 100%;
  }

  /* Pinned meta columns. A direct child of .scroll-content with a z-index above the
     graph SVG (3), so it reliably covers the lanes scrolling underneath — no reliance
     on descendants escaping the rows' stacking context. */
  .meta-overlay {
    /* Native sticky pins it to the right edge with zero lag during horizontal
       scroll. margin-left:auto right-aligns it so its static position is the
       right of the content (the frozen-column pattern). */
    position: sticky;
    right: 0;
    margin-left: auto;
    z-index: 6;
  }

  .meta-row {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    background-color: var(--bg-primary);
    cursor: pointer;
    user-select: none;
    /* Match the commit row's background transition so the message and the pinned
       author/hash/date highlight in lock-step instead of one snapping early. */
    transition: background 0.08s;
  }

  /* The overlay's share of the right-click highlight border: top, bottom and right
     edges only, so it joins seamlessly with the commit row's outline (which covers
     the message side and left edge) into one box around the whole row — no seam. */
  .meta-row.highlighted:not(.selected) {
    background-color: var(--bg-hover);
    box-shadow:
      inset 0 1px 0 var(--vscode-focusBorder, #007fd4),
      inset 0 -1px 0 var(--vscode-focusBorder, #007fd4),
      inset -1px 0 0 var(--vscode-focusBorder, #007fd4);
  }
  /* No focus ring on click/keyboard focus. */
  .meta-row:focus-visible { outline: none; }
  /* Scroll mode: the pinned overlay's share of the keyboard focus ring, joining
     the commit row's outline like .meta-row.highlighted does. */
  .meta-row.focus-ring {
    box-shadow:
      inset 0 1px 0 var(--vscode-list-focusOutline, var(--vscode-focusBorder, #007fd4)),
      inset 0 -1px 0 var(--vscode-list-focusOutline, var(--vscode-focusBorder, #007fd4)),
      inset -1px 0 0 var(--vscode-list-focusOutline, var(--vscode-focusBorder, #007fd4));
  }

  .meta-row.hovered { background-color: var(--bg-hover); }
  .meta-row.selected { background-color: var(--bg-selected); }
  .meta-row.selected .col-hash,
  .meta-row.selected .col-date { color: var(--text-selected); opacity: 0.8; }
  .meta-row.other-branch .col-hash,
  .meta-row.other-branch .col-date { opacity: 0.6; }
  .meta-row.search-dim { opacity: 0.3; }
  .meta-row.search-current { background-color: color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 20%, var(--bg-primary)); }
  .meta-row.compare-base,
  .meta-row.compare-active { background-color: color-mix(in srgb, #63b0f4 12%, var(--bg-primary)); }
  .meta-row.bisect-bad,
  .meta-row.bisect-start-bad { background-color: color-mix(in srgb, var(--status-danger) 12%, var(--bg-primary)); }
  .meta-row.bisect-start-good { background-color: color-mix(in srgb, var(--status-success) 12%, var(--bg-primary)); }
  .meta-row.bisect-culprit { background-color: color-mix(in srgb, var(--status-attention) 15%, var(--bg-primary)); }

  .local-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--status-info);
    opacity: 0.8;
  }


  .remote-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--text-secondary, #888);
    opacity: 0.8;
  }

  .commit-row.selected .col-date,
  .commit-row.selected .col-hash {
    color: var(--text-selected);
    opacity: 0.8;
  }

  /* Compact (sidebar) layout: graph | message | age | picture. The age is right-aligned
     against the picture (or the edge, with pictures off). */
  .col-age {
    width: 34px;
    flex-shrink: 0;
    box-sizing: border-box;
    padding: 0 4px 0 0;
    color: var(--text-secondary);
    white-space: nowrap;
    text-align: right;
    font-variant-numeric: tabular-nums;
    overflow: visible;
  }
  .commit-graph.compact .col-age:last-child { padding-right: 8px; width: 38px; }
  .commit-graph.compact .col-message { padding-right: 6px; }
  /* Unless the meta columns are pinned (h-scroll), the age takes only its text's width, so the
     message reaches up to it: ~11 px before every age (6 + 5) instead of the empty part of a
     column sized for "11mo" (~22 px before a short age like 2h). Still right-aligned against
     the picture, so the ages line up. */
  .commit-graph.compact:not(.h-scroll) .col-age,
  .commit-graph.compact:not(.h-scroll) .col-age:last-child { width: auto; padding-left: 5px; }

  .commit-row.selected .col-age {
    color: var(--text-selected);
    opacity: 0.8;
  }

  .col-date {
    width: var(--date-col-width, 150px);
    flex-shrink: 0;
    padding: 0 10px;
    color: var(--text-secondary);
    white-space: nowrap;
    /* Right-aligned so locale/relative dates of varying length line up. */
    text-align: right;
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .col-hash {
    width: 75px;
    flex-shrink: 0;
    padding: 0 10px;
    font-family: var(--vscode-editor-font-family, monospace);
    color: var(--text-secondary);
    /* Large repos abbreviate hashes to 10-12 chars; clip so they never spill
       into the date column. */
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .graph-header .col-hash {
    font-family: inherit;
  }

  .commit-subject {
    flex: 1;
    min-width: 0;
  }

  /* Signature status icon, in a fixed slot before the SHA when
     graphx.showSignatureStatus is on (an empty slot otherwise, so the
     columns line up). Statuses load lazily per visible row via signatureStore (#73). */
  .sig-icon,
  .sig-slot {
    width: 16px;
    flex-shrink: 0;
    text-align: right;
  }

  .sig-icon {
    font-size: 0.95em;
    vertical-align: middle;
  }

  .sig-icon-good {
    color: var(--vscode-testing-iconPassed, #4caf50);
  }

  .sig-icon-unverified {
    color: var(--vscode-editorWarning-foreground, #d7a000);
  }

  /* ---- Ref badges ----
     Branches carry their color through a solid left accent bar (the same color
     as the commit dot, drawn as a ::before so it follows the badge's rounded
     corners cleanly instead of a mismatched thick border) over a neutral fill,
     so a branch's badge color is legible regardless of color vision. Three
     levels of emphasis share this one visual language: regular branch (no fill)
     < tag/stash/worktree (light tint) < current branch (strong tint + bold).
     The bar width is user-configurable via --badge-bar-width (see
     graphx.branchBadgeBarThickness). */
  /* Drag-over target uses the same subtle fill as hover. */
  .ref-badge.drag-over {
    box-shadow: inset 0 0 0 100px rgba(255, 255, 255, 0.12);
  }

  :global(body.vscode-light) .ref-badge.drag-over {
    box-shadow: inset 0 0 0 100px rgba(0, 0, 0, 0.06);
  }

  .ref-badge {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 7px 1px calc(var(--badge-bar-width, 4px) + 6px);
    border-radius: 4px;
    font-size: 0.95em;
    font-weight: normal;
    white-space: nowrap;
    flex-shrink: 0;
    line-height: 17px;
    cursor: pointer;
    overflow: hidden;
    transition: box-shadow 0.1s;
    /* Dark theme defaults: neutral fill */
    background: rgba(255, 255, 255, 0.05);
    color: #fff;
    border: 1px solid rgba(255, 255, 255, 0.12);
  }

  /* Colored accent bar. Clipped to the badge's rounded corners by its
     overflow:hidden, so it reads as an integrated edge accent. Painted above the
     hover overlay (inset box-shadow) while text/icons stay above both. */
  .ref-badge::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: var(--badge-bar-width, 4px);
    background: var(--badge-color);
  }

  /* No focus ring on click/keyboard focus. Otherwise clicking a badge and then
     pressing Esc flips it into :focus-visible, drawing an unwanted outline. */
  .ref-badge:focus-visible { outline: none; }

  /* Fixed-color refs: tag/worktree 20%, stash 28% (via inline --fixed-tint). */
  .ref-badge.badge-fixed {
    background: color-mix(in srgb, var(--badge-color) var(--fixed-tint, 20%), transparent);
  }

  /* Current branch: strongest tint + bold — the most prominent badge. */
  .ref-badge.badge-head {
    background: color-mix(in srgb, var(--badge-color) 55%, transparent);
    font-weight: 600;
  }

  /* Only the current-branch check mark gets a heavier stroke for emphasis.
     Other icons (cloud/worktree/tag/…) keep their normal weight — a text-stroke
     on those glyphs reads as a rendering glitch rather than emphasis. */
  .ref-badge.badge-head .ref-icon.codicon-check {
    -webkit-text-stroke: 1px currentColor;
  }

  /* Paired local badge whose colored bar lives on the cloud companion instead. */
  .ref-badge.badge-no-bar {
    padding-left: 7px;
  }
  .ref-badge.badge-no-bar::before {
    content: none;
  }

  /* Light theme overrides */
  :global(body.vscode-light) .ref-badge {
    background: rgba(0, 0, 0, 0.04);
    color: #000;
    border: 1px solid rgba(0, 0, 0, 0.15);
  }

  :global(body.vscode-light) .ref-badge.badge-fixed {
    background: color-mix(in srgb, var(--badge-color) var(--fixed-tint, 20%), #fff);
  }

  :global(body.vscode-light) .ref-badge.badge-head {
    background: color-mix(in srgb, var(--badge-color) 70%, #fff);
    color: #000;
  }

  /* High contrast overrides. HC light themes put both vscode-light and
     vscode-high-contrast on <body>, so this rule supplies the text color while
     the light rules above supply pale fills — a hardcoded white was unreadable
     there (#80). strongForeground is white in HC dark and black in HC light;
     the foreground fallback covers VS Code builds without strongForeground. */
  :global(body.vscode-high-contrast) .ref-badge {
    background: transparent;
    color: var(--vscode-strongForeground, var(--vscode-foreground, #fff));
    border: 1px solid var(--badge-color);
  }

  .badge-cloud-only {
    padding: 1px 5px 1px calc(var(--badge-bar-width, 4px) + 4px);
    height: calc(17px + 2px + 2px); /* line-height + padding top/bottom + border */
    box-sizing: border-box;
  }

  /* Pull the local name badge closer to its cloud companion: tightens the
     .col-message flex gap (5px) down to 2px for this pair only, so the two
     read as a single unit. */
  .badge-cloud-only + .ref-badge {
    margin-left: -3px;
  }

  /* Hover highlight: a translucent inset overlay painted below the text and the
     accent bar, so it stays visible even on the near-transparent regular-branch
     fill while preserving each badge's tint. Cloud pairs highlight as a unit:
     hovering either the cloud companion or the local name badge highlights both
     (:hover covers the directly-hovered one; the other two selectors cover its
     paired sibling in each direction). */
  .ref-badge:hover,
  .badge-cloud-only:hover + .ref-badge,
  .badge-cloud-only:has(+ .ref-badge:hover) {
    box-shadow: inset 0 0 0 100px rgba(255, 255, 255, 0.12);
  }

  :global(body.vscode-light) .ref-badge:hover,
  :global(body.vscode-light) .badge-cloud-only:hover + .ref-badge,
  :global(body.vscode-light) .badge-cloud-only:has(+ .ref-badge:hover) {
    box-shadow: inset 0 0 0 100px rgba(0, 0, 0, 0.06);
  }

  .ref-icon {
    font-size: 1em;
    flex-shrink: 0;
    line-height: 1;
    transform: translateY(1px);
  }


  /* ---- Bisect indicator ---- */
  .bisect-indicator {
    position: fixed;
    bottom: 12px;
    left: 50%;
    transform: translateX(-50%);
    background: color-mix(in srgb, var(--status-danger) 15%, transparent);
    border: 1px solid color-mix(in srgb, var(--status-danger) 40%, transparent);
    color: var(--status-danger);
    padding: 6px 14px;
    border-radius: 20px;
    font-size: var(--vscode-font-size, 13px);
    display: flex;
    align-items: center;
    gap: 8px;
    z-index: 100;
    box-shadow: 0 4px 16px rgba(0,0,0,0.3);
    backdrop-filter: blur(8px);
  }

  .bisect-indicator-label {
    color: var(--text-secondary);
    font-size: 0.9em;
  }

  .bisect-indicator-hash {
    font-family: var(--vscode-editor-font-family, monospace);
    color: var(--status-danger);
  }

  .bisect-indicator-cancel {
    background: transparent;
    color: var(--text-secondary);
    border: none;
    padding: 2px;
    border-radius: 4px;
    cursor: pointer;
    display: flex;
    align-items: center;
    font-size: inherit;
  }

  .bisect-indicator-cancel:hover {
    background: rgba(255, 255, 255, 0.1);
    color: var(--text-primary);
  }

  .commit-row.bisect-bad,
  .commit-row.bisect-start-bad {
    background: color-mix(in srgb, var(--status-danger) 12%, transparent);
    box-shadow: inset 3px 0 0 var(--status-danger);
  }

  .commit-row.bisect-start-good {
    background: color-mix(in srgb, var(--status-success) 12%, transparent);
    box-shadow: inset 3px 0 0 var(--status-success);
  }

  .commit-row.bisect-culprit {
    background: color-mix(in srgb, var(--status-attention) 15%, transparent);
    box-shadow: inset 3px 0 0 var(--status-attention);
  }

  .commit-row.bisect-mode {
    cursor: pointer;
  }

  .commit-row.bisect-mode:hover {
    background: rgba(99, 176, 244, 0.08);
  }

  /* ---- Light theme overrides ---- */
  :global(body.vscode-light) .bisect-indicator {
    background: color-mix(in srgb, var(--status-danger) 8%, transparent);
    border-color: color-mix(in srgb, var(--status-danger) 30%, transparent);
    color: var(--status-danger);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.1);
  }


  :global(body.vscode-light) .bisect-indicator-cancel:hover {
    background: rgba(0, 0, 0, 0.06);
  }

  :global(body.vscode-light) .commit-row.compare-base,
  :global(body.vscode-light) .commit-row.compare-active {
    background: rgba(40, 100, 180, 0.08);
    box-shadow: inset 3px 0 0 #1a5fa0;
  }




</style>
