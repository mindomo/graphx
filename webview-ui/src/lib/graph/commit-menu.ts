// The graph's right-click menus (a commit's, the Working Changes row's), built
// from the shared stores and what the graph passes in: its own state and the
// actions that change it (modals it hosts, bisect selection, folds).
import type { MenuItem } from '../../components/common/ContextMenu.svelte';
import type { BranchInfo, Commit } from '../types';
import { branchStore } from '../stores/branches.svelte';
import { commitStore } from '../stores/commits.svelte';
import { modalStore } from '../stores/modals.svelte';
import { uiStore } from '../stores/ui.svelte';
import { fullMessage } from '../stores/bodies.svelte';
import { amendPrefillMessage } from '../autosquash';
import { t } from '../i18n/index.svelte';
import { getVsCodeApi } from '../vscode-api';
import { shortHash } from '../utils/hash-abbrev.svelte';
import { getSquashChain } from '../utils/squash';
import { chainBranches } from '../utils/branchChain';
import { displayName } from '../utils/github-login';

type Fold = 'collapsed' | 'expanded';
type FoldKind = 'merge' | 'branch';

/** What the graph does for a menu item. */
export interface CommitMenuActions {
  closeMenu(): void;
  /** Runs `run` with the commits' full messages (bodies are fetched). */
  withMessages(commits: Commit[], run: (full: Array<Commit & { body: string }>) => void): void;
  checkout(branch: string): void;
  checkoutRemote(fullName: string, branch: string): void;
  checkoutDetached(hash: string): void;
  squash(chain: Commit[]): void;
  selectionRebase(chain: Commit[], candidates: string[]): void;
  cherryPick(hashes: string[]): void;
  rebaseOnto(hash: string): void;
  interactiveRebase(base: string): void;
  reset(hash: string): void;
  revert(hash: string): void;
  autosquash(target: { hash: string; subject: string; message: string; mode: 'fixup' | 'squash' | 'amend' }): void;
  bisectSelectBad(hash: string): void;
  bisectStart(bad: string, good: string): void;
  bisectCancelSelect(): void;
  setMergeCollapsed(hash: string, collapsed: boolean): void;
}

/** The graph's state the menus read. */
export interface CommitMenuContext {
  compact: boolean;
  displayCommits: readonly Commit[];
  localBranchMap: ReadonlyMap<string, BranchInfo>;
  currentBranchCommits: ReadonlySet<string>;
  currentBranchLocalOnly: ReadonlySet<string>;
  /** An incoming commit's (on the upstream, not here yet) "bring the branch up to it" entries; [] for others. */
  incomingItems?(hash: string): MenuItem[];
  /** The commit picked as bad, while choosing the good one to start a bisect. */
  bisectBadCommit: string | null;
  mergeFoldState: { anyExpanded: boolean; anyCollapsed: boolean };
  foldOf(hash: string): Fold | undefined;
  foldKindOf(hash: string): FoldKind | undefined;
  foldLabel(fold: Fold, kind: FoldKind | undefined): string;
  actions: CommitMenuActions;
}

/** A commit's menu: the multi-selection's when it is part of one, else its refs and actions. */
export function commitMenuItems(commit: Commit, ctx: CommitMenuContext): MenuItem[] {
  const { actions } = ctx;
  const vscode = getVsCodeApi();
  // With a detached HEAD (also mid-rebase / bisect) there is no branch name,
  // so menu labels fall back to the short HEAD SHA.
  const head = branchStore.head;
  const currentBranch = head.detached
    ? (shortHash(head.hash) || 'HEAD')
    : (branchStore.currentBranch?.name ?? 'HEAD');

  // ── Dedicated multi-select menu ──
  // When 2+ commits are selected and the right-clicked commit is part of the
  // selection, show only actions that operate on the whole selection — not the
  // single-commit menu (whose entries would silently target just this commit).
  if (uiStore.multiSelectArmed
    && uiStore.selectedCommitHashes.length >= 2
    && uiStore.selectedCommitHashes.includes(commit.hash)) {
    const sel = uiStore.selectedCommitHashes;
    // Order the selection oldest→newest (display order is newest-first),
    // excluding the synthetic uncommitted-changes row.
    const orderedOldestFirst = ctx.displayCommits
      .filter(c => c.hash !== 'UNCOMMITTED' && sel.includes(c.hash))
      .map(c => c.hash)
      .reverse();
    const multiItems: MenuItem[] = [];

    // Toggle the bottom panel showing the comparison of the selected commits.
    multiItems.push({
      label: uiStore.showBottomPanel ? t('graph.hideChanges') : t('graph.viewChanges'),
      action: () => { uiStore.showBottomPanel = !uiStore.showBottomPanel; },
    });
    multiItems.push({ separator: true, label: '', action: () => {} });

    const chain = getSquashChain(sel, commitStore.commitMap as Map<string, Commit>);
    if (chain) {
      multiItems.push({
        label: t('graph.squashCommits', { count: String(chain.length) }),
        action: () => actions.squash(chain),
      });
      const head = chain[chain.length - 1].hash;
      // BranchInfo.hash is the abbreviated object name; commitMap is keyed by
      // the full hash. Resolve each local branch tip to its full hash so the
      // first-parent walk can start, falling back to the abbreviated value
      // (no match) when the tip is outside the loaded commit range.
      const fullByAbbrev = new Map(commitStore.commits.map(c => [c.abbreviatedHash, c.hash]));
      const localBranchTips = branchStore.localBranches.map(b => ({
        name: b.name,
        hash: fullByAbbrev.get(b.hash) ?? b.hash,
      }));
      const candidates = chainBranches(
        head,
        commitStore.commitMap as Map<string, Commit>,
        localBranchTips,
      );
      if (candidates.length >= 1) {
        multiItems.push({
          label: t('graph.interactiveRebaseSelection', { count: String(chain.length) }),
          action: () => { actions.selectionRebase(chain, candidates); },
        });
      }
    }
    multiItems.push({
      label: t('graph.cherryPickCommits', { count: String(sel.length) }),
      action: () => { actions.cherryPick(orderedOldestFirst); },
    });
    multiItems.push({ separator: true, label: '', action: () => {} });
    multiItems.push({
      label: t('graph.cancelSelection'),
      action: () => { uiStore.exitMultiSelect(); },
    });

    return multiItems;
  }

  // An incoming commit (on the upstream, not here yet) leads with bringing the branch up to it.
  const incoming = ctx.incomingItems?.(commit.hash) ?? [];
  const items: MenuItem[] = incoming.length ? [...incoming, { separator: true, label: '', action: () => {} }] : [];

  // ── Ref submenus ──
  const refs = commit.refs.filter(r => {
    if (r.type === 'remote-branch' && r.name === 'HEAD') return false;
    return true;
  }).sort((a, b) => {
    const order = { head: 0, branch: 1, 'remote-branch': 2, tag: 3, stash: 4, 'working-dir': 5 };
    const typeOrder = (order[a.type] ?? 4) - (order[b.type] ?? 4);
    if (typeOrder !== 0) return typeOrder;
    // Alphabetical within same type for branches, tags, worktrees
    const nameA = a.type === 'remote-branch' ? `${a.remote}/${a.name}` : a.name;
    const nameB = b.type === 'remote-branch' ? `${b.remote}/${b.name}` : b.name;
    return nameA.localeCompare(nameB);
  });

  for (const ref of refs) {
    if (ref.type === 'head' || ref.type === 'branch') {
      const branchName = ref.name;
      const linkedWt = branchStore.worktreeOf(branchName);

      if (linkedWt) {
        // Worktree-linked branch: show worktree menu
        items.push({
          label: branchName,
          icon: 'worktree',
          action: () => {},
          children: [
            // Checked out over there: open that window rather than checking it out here (git refuses).
            {
              label: t('worktree.openInNewWindow'),
              icon: 'empty-window',
              action: () => vscode.postMessage({ type: 'openWorktreeInNewWindow', payload: { path: linkedWt.path } }),
            },
            {
              label: t('worktree.reveal'),
              action: () => vscode.postMessage({ type: 'revealWorktree', payload: { path: linkedWt.path } }),
            },
            { separator: true, label: '', action: () => {} },
            ...(branchName !== currentBranch ? [{
              label: t('graph.mergeInto', { branch: currentBranch }),
              action: () => { modalStore.openMerge(branchName, branchStore.currentBranch?.name ?? 'current branch'); },
            }, { separator: true, label: '', action: () => {} }] : []),
            {
              label: t('graph.rename'),
              action: () => { modalStore.openRenameBranch(branchName); },
            },
            // The main worktree can't be removed (git refuses).
            ...(linkedWt.isMain ? [] : [{
              label: t('graph.removeWorktree'),
              action: () => { modalStore.openRemoveWorktree(linkedWt.path, branchName); },
              danger: true,
            }]),
            {
              label: t('graph.deleteBranch'),
              action: () => { modalStore.openDeleteBranch(branchName); },
              danger: true,
            },
            { separator: true, label: '', action: () => {} },
            {
              label: t('graph.copyBranchName'),
              action: () => vscode.postMessage({ type: 'copyToClipboard', payload: { text: branchName } }),
            },
          ],
        });
      } else {
        // Regular branch
        items.push({
          label: branchName,
          icon: 'git-branch',
          action: () => {},
          children: [
            {
              label: t('sidebar.checkout'),
              action: () => actions.checkout(branchName),
            },
            {
              label: t('graph.createWorktree'),
              action: () => vscode.postMessage({ type: 'worktreeAddModalRequest', payload: { startPoint: branchName } }),
            },
            ...(branchName !== currentBranch ? [{
              label: t('graph.mergeInto', { branch: currentBranch }),
              action: () => { modalStore.openMerge(branchName, branchStore.currentBranch?.name ?? 'current branch'); },
            }] : []),
            {
              label: t('graph.setUpstream'),
              action: () => {
                const branchInfo = ctx.localBranchMap.get(branchName);
                modalStore.openSetUpstream(branchName, branchInfo?.upstream);
              },
            },
            { separator: true, label: '', action: () => {} },
            {
              label: t('graph.rename'),
              action: () => { modalStore.openRenameBranch(branchName); },
            },
            {
              label: t('graph.deleteBranch'),
              action: () => { modalStore.openDeleteBranch(branchName); },
              danger: true,
            },
            { separator: true, label: '', action: () => {} },
            {
              label: t('graph.copyBranchName'),
              action: () => vscode.postMessage({ type: 'copyToClipboard', payload: { text: branchName } }),
            },
          ],
        });
      }
    } else if (ref.type === 'remote-branch') {
      const fullName = `${ref.remote}/${ref.name}`;
      items.push({
        label: fullName,
        icon: 'cloud',
        action: () => {},
        children: [
          {
            label: t('sidebar.checkout'),
            action: () => actions.checkoutRemote(fullName, ref.name),
          },
          {
            label: t('graph.mergeInto', { branch: currentBranch }),
            action: () => { modalStore.openMerge(fullName, branchStore.currentBranch?.name ?? 'current branch'); },
          },
          { separator: true, label: '', action: () => {} },
          {
            label: t('graph.deleteRemoteBranch'),
            action: () => { modalStore.openDeleteRemoteBranch(ref.remote!, ref.name); },
            danger: true,
          },
          { separator: true, label: '', action: () => {} },
          {
            label: t('graph.copyBranchName'),
            action: () => vscode.postMessage({ type: 'copyToClipboard', payload: { text: fullName } }),
          },
        ],
      });
    } else if (ref.type === 'tag') {
      const defaultRemote = branchStore.remotes[0]?.name ?? 'origin';
      items.push({
        label: ref.name,
        icon: 'tag',
        action: () => {},
        children: [
          {
            label: t('graph.showTagDetails', { tag: ref.name }),
            action: () => vscode.postMessage({ type: 'showTagDetails', payload: { name: ref.name } }),
          },
          {
            label: t('graph.mergeInto', { branch: currentBranch }),
            action: () => { modalStore.openMerge(ref.name, branchStore.currentBranch?.name ?? 'current branch'); },
          },
          {
            label: t('graph.pushTag', { tag: ref.name, remote: defaultRemote }),
            action: () => modalStore.openPushTag(ref.name, defaultRemote),
          },
          { separator: true, label: '', action: () => {} },
          {
            label: t('graph.deleteTag'),
            action: () => { modalStore.openDeleteTag(ref.name); },
            danger: true,
          },
          { separator: true, label: '', action: () => {} },
          {
            label: t('graph.copyTagName'),
            action: () => vscode.postMessage({ type: 'copyToClipboard', payload: { text: ref.name } }),
          },
        ],
      });
    } else if (ref.type === 'stash') {
      const stashIndex = parseInt(ref.name.match(/\{(\d+)\}/)?.[1] ?? '0', 10);
      const stashEntry = branchStore.stashes.find(s => s.index === stashIndex);
      items.push({
        label: ref.name,
        icon: 'archive',
        action: () => {},
        children: [
          {
            label: t('sidebar.apply'),
            action: () => modalStore.openStashApply(stashIndex, ref.name, false),
          },
          {
            label: t('sidebar.pop'),
            action: () => modalStore.openStashApply(stashIndex, ref.name, true),
          },
          { separator: true, label: '', action: () => {} },
          {
            label: t('sidebar.rename'),
            action: () => modalStore.openStashRename(stashIndex, stashEntry?.message ?? ''),
          },
          { separator: true, label: '', action: () => {} },
          {
            label: t('sidebar.drop'),
            action: () => vscode.postMessage({ type: 'stashDrop', payload: { index: stashIndex } }),
            danger: true,
          },
        ],
      });
    }
  }

  const isStashCommit = commit.refs.some(r => r.type === 'stash');
  const sep = { separator: true, label: '', action: () => {} };

  // Groups are collected separately, then joined with separators at the end.
  // Each non-empty group gets a separator before it (after the refs block).
  const groups: MenuItem[][] = [];

  // The sidebar has no details panel: offer the full editor graph instead.
  if (ctx.compact) {
    groups.push([{ label: t('graph.openInEditorGraph'), action: () => vscode.postMessage({ type: 'openInEditorGraph', payload: { hash: commit.hash } }) }]);
  }

  if (!isStashCommit) {
    // ── Create ──
    const createGroup: MenuItem[] = [
      { label: t('graph.createBranchHere'), action: () => { modalStore.openCreateBranch(commit.hash, commit.subject); } },
      { label: t('graph.newTag'),           action: () => { modalStore.openCreateTag(commit.hash, commit.subject); } },
    ];
    const worktreeStartRef = commit.refs.find(r => r.type === 'head' || r.type === 'branch');
    if (worktreeStartRef) {
      createGroup.push({
        label: t('graph.createWorktree'),
        action: () => vscode.postMessage({ type: 'worktreeAddModalRequest', payload: { startPoint: worktreeStartRef.name } }),
      });
    }
    groups.push(createGroup);

    // ── Branch / tag operations (merge, rebase, interactive rebase) ──
    const branchOps: MenuItem[] = [];
    const hasBranchOrTag = commit.refs.some(r => r.type === 'head' || r.type === 'branch' || r.type === 'remote-branch' || r.type === 'tag');
    if (hasBranchOrTag) {
      const localRef  = commit.refs.find(r => r.type === 'head' || r.type === 'branch');
      const remoteRef = commit.refs.find(r => r.type === 'remote-branch');
      const tagRef    = commit.refs.find(r => r.type === 'tag');
      const mergeRef  = localRef?.name ?? (remoteRef ? `${remoteRef.remote}/${remoteRef.name}` : undefined) ?? tagRef?.name ?? commit.hash;
      if (mergeRef !== currentBranch) {
        branchOps.push({ label: t('graph.mergeInto', { branch: currentBranch }), action: () => { modalStore.openMerge(mergeRef, branchStore.currentBranch?.name ?? 'current branch'); } });
        // Compares in the Branches view (base = current branch).
        branchOps.push({ label: t('graph.compareWithCurrent', { branch: currentBranch }), action: () => vscode.postMessage({ type: 'compareRefs', payload: { compare: mergeRef } }) });
      }
    }
    const isOnCurrentBranch = ctx.currentBranchCommits.has(commit.hash);
    if (!isOnCurrentBranch) {
      branchOps.push({ label: t('graph.rebaseTo', { branch: currentBranch }), action: () => { actions.rebaseOnto(commit.hash); } });
    }
    // A reflog-only commit (#64) is no ancestor of HEAD, so an interactive
    // rebase onto it would move the branch rather than edit its history.
    if (!commit.unreachable) {
      branchOps.push({ label: t('graph.interactiveRebaseTo', { branch: currentBranch }), action: () => { actions.interactiveRebase(commit.hash); } });
    }
    if (branchOps.length > 0) groups.push(branchOps);

    // ── Push up to here / Reset ──
    const isHead = commit.refs.some(r => r.type === 'head');
    const pushResetGroup: MenuItem[] = [];
    // Push up to here: any unpushed commit of the current branch. On HEAD that
    // is the whole branch, so it opens the plain Push (upstream/tags options
    // included); below HEAD it pushes only up to the commit. The modal
    // preselects the upstream's remote, as the toolbar Push does.
    if (ctx.currentBranchLocalOnly.has(commit.hash) && branchStore.remotes.length > 0) {
      pushResetGroup.push({
        label: t('graph.pushUpToHere', { branch: currentBranch }),
        action: () => modalStore.openPush(
          branchStore.remotes[0].name,
          isHead ? null : { hash: commit.hash, abbreviatedHash: commit.abbreviatedHash, subject: commit.subject },
        ),
      });
    }
    if (!isHead) {
      pushResetGroup.push({ label: t('graph.resetBranchToHere', { branch: currentBranch }), action: () => { actions.reset(commit.hash); } });
    }
    if (pushResetGroup.length > 0) groups.push(pushResetGroup);

    // ── Modify commit with staged changes (amend / fixup) ──
    // Amend rewrites HEAD; fixup records a `fixup!` commit against any commit.
    // Both fold the currently-staged changes into an existing commit, so they
    // live together. Amend only applies to HEAD.
    const modifyOps: MenuItem[] = [];
    if (isHead) {
      const cur = branchStore.currentBranch;
      const isPushed = !!cur?.upstream && !cur?.upstreamGone && (cur?.ahead ?? 0) === 0;
      modifyOps.push({
        label: t('graph.amendCommit'),
        action: () => actions.withMessages([commit], ([c]) => {
          modalStore.openAmend({ hash: c.hash, subject: c.subject, message: fullMessage(c.subject, c.body), isPushed });
          vscode.postMessage({ type: 'openScmView', payload: { returnFocus: true } });
        }),
      });
    }
    // Open the SCM view so the user can stage changes before committing the
    // marker; the modal tracks the staged count live.
    const openAutosquash = (mode: 'fixup' | 'squash' | 'amend') => actions.withMessages([commit], ([c]) => {
      actions.autosquash({ hash: c.hash, subject: c.subject, message: amendPrefillMessage(c.subject, c.body), mode });
      vscode.postMessage({ type: 'openScmView', payload: { returnFocus: true } });
    });
    // fixup!/squash! markers are committed on top of HEAD and only fold into
    // their target via `rebase --autosquash`, which can only reach commits in
    // the current branch's history. A marker against a commit on an unrelated
    // branch could never be autosquashed, so only offer it for ancestors of HEAD.
    if (isOnCurrentBranch) {
      modifyOps.push({ label: t('graph.commitFixup'),  action: () => openAutosquash('fixup') });
      modifyOps.push({ label: t('graph.commitSquash'), action: () => openAutosquash('squash') });
      modifyOps.push({ label: t('graph.commitAmendFixup'), action: () => openAutosquash('amend') });
    }
    if (modifyOps.length > 0) groups.push(modifyOps);

    // ── Commit operations ──
    // Revert is left out for reflog-only commits (#64): their changes are not
    // in the current branch, so there is nothing to revert.
    groups.push([
      {
        label: t('graph.checkoutCommit'),
        action: () => actions.checkoutDetached(commit.hash),
      },
      { label: t('graph.cherryPickCommit'), action: () => { actions.cherryPick([commit.hash]); } },
      ...(commit.unreachable ? [] : [
        { label: t('graph.revertCommit'),     action: () => { actions.revert(commit.hash); } },
      ]),
    ]);

    // ── Compare / Multi-select ──
    // Compare to local renders in the details panel, which ctx.compact lacks.
    const compareGroup: MenuItem[] = ctx.compact ? [] : [{
      label: t('graph.compareToLocal'),
      action: () => {
        uiStore.multiSelectArmed = false;
        uiStore.comparing = true; uiStore.selectedCommitHash = null;
        uiStore.selectedCommitHashes = [];
        uiStore.compareRef1 = commit.hash; uiStore.compareRef2 = null;
        uiStore.showBottomPanel = true;
        vscode.postMessage({ type: 'compareToWorking', payload: { hash: commit.hash } });
      },
    }];
    // Multi-select is driven by Shift/Cmd-click in the graph; while armed, the
    // single-commit menu still offers adding this commit or clearing the set.
    if (uiStore.multiSelectArmed) {
      compareGroup.push({
        label: t('graph.addToSelection'),
        action: () => { uiStore.toggleHash(commit.hash); },
      });
      compareGroup.push({
        label: t('graph.cancelSelection'),
        action: () => { uiStore.exitMultiSelect(); },
      });
    }
    // ── Bisect ── (shares the compare/inspect group)
    // A reflog-only commit (#64) is outside the history bisect walks, so it
    // can be neither endpoint; only cancelling a pending selection is offered.
    if (ctx.bisectBadCommit) {
      if (!commit.unreachable) {
        compareGroup.push({ label: t('bisect.startGood'), action: () => { actions.bisectStart(ctx.bisectBadCommit!, commit.hash); } });
      }
      compareGroup.push({ label: t('bisect.cancelSelect'), action: () => { actions.bisectCancelSelect(); } });
    } else if (!commit.unreachable) {
      compareGroup.push({ label: t('bisect.selectBad'), action: () => { actions.bisectSelectBad(commit.hash); } });
    }
    if (compareGroup.length > 0) groups.push(compareGroup);
  } else if (!ctx.compact) {
    // ── Stash: compare to working ──
    groups.push([{
      label: t('graph.compareToLocal'),
      action: () => {
        uiStore.comparing = true; uiStore.selectedCommitHash = null;
        uiStore.compareRef1 = commit.hash; uiStore.compareRef2 = null;
        uiStore.showBottomPanel = true;
        vscode.postMessage({ type: 'compareToWorking', payload: { hash: commit.hash } });
      },
    }]);
  }

  // ── Merge folding (#95) ── this merge, then all merges. A pinned Show in Graph slice has no
  // folds, and these would replace it with the normal log, so offer them only
  // unpinned.
  if (!uiStore.pinnedHash) {
    const foldGroup: MenuItem[] = [];
    const fold = ctx.foldOf(commit.hash);
    if (fold) {
      foldGroup.push({
        label: ctx.foldLabel(fold, ctx.foldKindOf(commit.hash)),
        action: () => actions.setMergeCollapsed(commit.hash, fold !== 'collapsed'),
      });
    }
    const { anyExpanded, anyCollapsed } = ctx.mergeFoldState;
    if (anyExpanded) {
      foldGroup.push({ label: t('graph.collapseAllMerges'), action: () => vscode.postMessage({ type: 'setAllMergesCollapsed', payload: { collapsed: true } }) });
    }
    if (anyCollapsed) {
      foldGroup.push({ label: t('graph.expandAllMerges'), action: () => vscode.postMessage({ type: 'setAllMergesCollapsed', payload: { collapsed: false } }) });
    }
    if (foldGroup.length > 0) groups.push(foldGroup);
  }

  // ── Author ── only this commit's author's commits, as a list without the
  // graph (the editor graph also has it on Alt+click of the picture), or
  // every author again while theirs are listed.
  if (!isStashCommit) {
    const filtered = commitStore.authorFilter?.email === commit.author.email;
    groups.push([filtered
      ? { label: t('graph.showAllAuthors'), action: () => commitStore.filterByAuthor(null) }
      : {
        label: t('graph.filterByAuthor', { name: displayName(commit.author.name, commit.author.email) }),
        action: () => commitStore.filterByAuthor({ name: commit.author.name, email: commit.author.email }),
      }]);
  }

  // ── Export / Copy ──
  // Read-only ways to get this commit's content out: copy identifiers to the
  // clipboard, or export the diff as a `.patch` file. Save Patch is offered
  // for real commits only (not stashes).
  const copyGroup: MenuItem[] = [];
  if (!isStashCommit) {
    copyGroup.push({ label: t('graph.savePatch'), action: () => vscode.postMessage({ type: 'saveCommitPatch', payload: { hash: commit.hash } }) });
  }
  copyGroup.push(
    { label: t('graph.copySHA'), action: () => vscode.postMessage({ type: 'copyToClipboard', payload: { text: commit.hash } }) },
    { label: t('graph.copyShortSHA'), action: () => vscode.postMessage({ type: 'copyToClipboard', payload: { text: commit.abbreviatedHash } }) },
    { label: t('graph.copyCommitInfo'), action: () => vscode.postMessage({ type: 'copyToClipboard', payload: { text: `${commit.abbreviatedHash} - ${commit.subject}` } }) },
  );
  groups.push(copyGroup);


  // Flatten groups with separators between them, preceded by a separator if there were refs
  if (refs.length > 0) items.push(sep);
  for (let i = 0; i < groups.length; i++) {
    if (i > 0) items.push(sep);
    items.push(...groups[i]);
  }

  return items;
}

/** The Working Changes row's menu: stash the changes, amend the last commit. */
export function uncommittedMenuItems(ctx: CommitMenuContext): MenuItem[] {
  const { actions } = ctx;
  const vscode = getVsCodeApi();
  const items: MenuItem[] = [];

  // The row is always shown; Stash only when there is something to stash.
  if (commitStore.hasWorkingChanges) {
    items.push({
      label: t('graph.stash'),
      action: () => {
        actions.closeMenu();
        modalStore.openStashSave();
      },
    });
  }

  const headCommit = commitStore.commits.find(c => c.refs.some(r => r.type === 'head'));
  if (headCommit) { // amend needs a HEAD commit (skip on empty repo / no HEAD loaded)
    const cur = branchStore.currentBranch;
    // HEAD is "pushed" when the branch tracks an existing upstream and is not ahead of it.
    const isPushed = !!cur?.upstream && !cur?.upstreamGone && (cur?.ahead ?? 0) === 0;
    const ref = cur?.name ?? headCommit.abbreviatedHash;
    items.push({
      label: t('graph.amendRef', { ref }),
      action: () => {
        actions.closeMenu();
        actions.withMessages([headCommit], ([c]) => {
          modalStore.openAmend({ hash: c.hash, subject: c.subject, message: fullMessage(c.subject, c.body), isPushed });
          vscode.postMessage({ type: 'openScmView', payload: { returnFocus: true } });
        });
      },
    });
  }

  return items;
}
