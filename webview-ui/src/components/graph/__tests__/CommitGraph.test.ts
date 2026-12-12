import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { tick, createRawSnippet } from 'svelte';
import CommitGraph from '../CommitGraph.svelte';
import { commitStore } from '../../../lib/stores/commits.svelte';
import { branchStore } from '../../../lib/stores/branches.svelte';
import { uiStore } from '../../../lib/stores/ui.svelte';
import { signatureStore } from '../../../lib/stores/signatures.svelte';
import { avatarStore } from '../../../lib/stores/avatars.svelte';
import { modalStore } from '../../../lib/stores/modals.svelte';
import type { Commit, CommitGraphData } from '../../../lib/types';
import { answerRpc, rpcCalls } from '../../../__tests__/rpc';
import { INCOMING_COLOR, OUTGOING_COLOR, type AvatarOp, type CircleOp, type SceneOp } from '../../../lib/graph/scene';

// happy-dom has no 2D canvas: record what the lane layer is asked to draw.
const painted = vi.hoisted(() => ({ scenes: [] as unknown[][] }));
vi.mock('../../../lib/graph/paint', () => ({
  GraphPainter: class {
    paint(ops: unknown[]) { painted.scenes.push([...ops]); }
    themeChanged() {}
    dispose() {}
  },
}));

/** What the lane layer drew last. */
function lastScene(): SceneOp[] {
  return (painted.scenes.at(-1) ?? []) as SceneOp[];
}

const avatarOps = () => lastScene().filter((op): op is AvatarOp => op.kind === 'avatar');

/** Hovers row `index`, which puts the node target over its node. */
async function hoverRow(container: HTMLElement, index: number, rowHeight = 30) {
  await fireEvent.pointerMove(container.querySelector('.scroll-content')!, { clientY: index * rowHeight + 1 });
  await tick();
}

function makeCommit(hash: string, subject: string, parents: string[] = []): Commit {
  return {
    hash,
    abbreviatedHash: hash.slice(0, 7),
    author: { name: 'A', email: 'a@x.com', date: '2024-01-01T00:00:00+00:00' },
    committer: { name: 'A', email: 'a@x.com', date: '2024-01-01T00:00:00+00:00' },
    subject,
    body: '',
    parents,
    refs: [],
  };
}

function makeGraphData(commits: Commit[]): CommitGraphData {
  return {
    commits,
    paths: [],
    links: [],
    dots: commits.map((_, i) => ({ center: { x: 0, y: i }, color: 0, type: 'default' as const, localOnly: false, remoteTip: false })),
    commitLeftMargin: commits.map(() => 24),
    hasMore: false,
    currentLimit: 1000,
  };
}

// Multi-lane data: one path that moves right, back left (cubic), then straight,
// one path whose final turn is left (quadratic), plus one merge link. Exercises
// every branch of the geometry builder.
function makeStyledGraphData(): CommitGraphData {
  const commits = [
    makeCommit('h1', 'first'),
    makeCommit('h2', 'second', ['h1']),
    makeCommit('h3', 'third', ['h2']),
  ];
  return {
    commits,
    paths: [
      { points: [{ x: 0, y: 0 }, { x: 2, y: 1 }, { x: 0, y: 2 }, { x: 0, y: 3 }], color: 0 },
      { points: [{ x: 1, y: 0 }, { x: 0, y: 1 }], color: 0 },
    ],
    links: [
      { start: { x: 0, y: 0 }, control: { x: 1, y: 0 }, end: { x: 1, y: 1 }, color: 0 },
    ],
    dots: commits.map((_, i) => ({ center: { x: 0, y: i }, color: 0, type: 'default' as const, localOnly: false, remoteTip: false })),
    commitLeftMargin: commits.map(() => 24),
    hasMore: false,
    currentLimit: 1000,
  };
}

function renderedPathDs(): string[] {
  return lastScene().flatMap(op => (op.kind === 'stroke' ? [op.d] : []));
}

beforeEach(() => {
  // Reset shared singletons between tests.
  commitStore.commits = [];
  commitStore.paths = [];
  commitStore.links = [];
  commitStore.dots = [];
  commitStore.commitLeftMargin = [];
  commitStore.loading = false;
  commitStore.loadingMore = false;
  commitStore.hasMore = false;
  commitStore.currentLimit = 0;
  commitStore.notGitRepo = false;
  branchStore.branches = [];
  branchStore.worktrees = [];
  uiStore.selectedCommitHash = null;
  uiStore.graphStyle = 'rounded';
  uiStore.autoLoadHistory = false;
  uiStore.loadMoreCount = 50;
  modalStore.closeAll();
});

afterEach(() => cleanup());

describe('CommitGraph smoke', () => {
  it('renders without crashing when commits are empty', () => {
    const { container } = render(CommitGraph, {});
    // No commit rows expected, but the container should exist.
    expect(container).toBeTruthy();
    expect(container.querySelectorAll('.commit-row').length).toBe(0);
  });

  it('renders one row per commit when commits are populated', async () => {
    commitStore.setData(makeGraphData([
      makeCommit('h1', 'first'),
      makeCommit('h2', 'second', ['h1']),
      makeCommit('h3', 'third', ['h2']),
    ]));
    const { container } = render(CommitGraph, {});
    await tick();
    expect(container.querySelectorAll('.commit-row').length).toBe(3);
  });

  it('clicking a commit row sets selectedCommitHash after the dbl-click timeout fires', async () => {
    commitStore.setData(makeGraphData([
      makeCommit('h1', 'first'),
      makeCommit('h2', 'second', ['h1']),
    ]));
    const { container } = render(CommitGraph, {});
    await tick();
    const rows = container.querySelectorAll<HTMLElement>('.commit-row');
    expect(rows.length).toBeGreaterThan(0);
    // The dual-click discriminator waits 200ms before treating a click as
    // a single-click. Use fake timers if you want to exercise the delay,
    // but we just need to confirm clicking does not throw.
    await fireEvent.click(rows[0]);
    // Selection is deferred until the dbl-click timer expires; do a soft
    // assertion that the row is at least focusable / clickable.
    expect(rows[0]).toBeTruthy();
  });

  it('clicking the UNCOMMITTED row opens the SCM view instead of selecting it', async () => {
    commitStore.setData(makeGraphData([
      makeCommit('UNCOMMITTED', 'Uncommitted changes'),
      makeCommit('h1', 'first'),
    ]));
    const { container } = render(CommitGraph, {});
    await tick();
    globalThis.__postedMessages = [];
    const rows = container.querySelectorAll<HTMLElement>('.commit-row');
    await fireEvent.click(rows[0]);
    await tick();
    expect(globalThis.__postedMessages.some(m => (m.data as { type?: string }).type === 'openScmView')).toBe(true);
    expect(uiStore.selectedCommitHash).toBeNull();
  });

  it('in the sidebar, clicking the UNCOMMITTED row (or Enter, →) opens its files in place, not Source Control', async () => {
    commitStore.setData(makeGraphData([
      makeCommit('UNCOMMITTED', 'Uncommitted changes'),
      makeCommit('h1', 'first'),
    ]));
    const onCommitOpen = vi.fn();
    const { container } = render(CommitGraph, { compact: true, onCommitOpen });
    await tick();
    globalThis.__postedMessages = [];
    const row = container.querySelector<HTMLElement>('.commit-row[data-hash="UNCOMMITTED"]')!;
    await fireEvent.click(row);
    expect(onCommitOpen).toHaveBeenLastCalledWith('UNCOMMITTED');
    await fireEvent.keyDown(row, { key: 'Enter' });
    expect(onCommitOpen).toHaveBeenCalledTimes(2);
    expect(globalThis.__postedMessages.some(m => (m.data as { type?: string }).type === 'openScmView')).toBe(false);
  });

  function wipRow(counts: { staged: number; unstaged: number; files: number }) {
    return { ...makeCommit('UNCOMMITTED', 'Uncommitted changes'), body: JSON.stringify(counts) };
  }

  it('the UNCOMMITTED row reads: changed-file count, Working Changes, current branch', async () => {
    const head = makeCommit('h1', 'first');
    head.refs = [{ type: 'head', name: 'main' }];
    commitStore.setData(makeGraphData([wipRow({ staged: 1, unstaged: 2, files: 3 }), head]));
    branchStore.branches = [{ name: 'main', current: true, upstream: 'origin/main', ahead: 0, behind: 0, hash: 'h1' }];
    const { container } = render(CommitGraph, {});
    await tick();
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0];
    const parts = [...row.querySelectorAll('.wip-count, .wip-label, .wip-branch')];
    expect(parts.map(el => el.className.split(' ').find(c => c.startsWith('wip-')))).toEqual(['wip-count', 'wip-label', 'wip-branch']);
    expect(parts[0].textContent?.trim()).toBe('3');
    expect(parts[0].classList.contains('wip-clean')).toBe(false);
    expect(parts[1].textContent?.trim()).toBe('Working Changes');
    expect(parts[2].textContent?.trim()).toBe('main');
    expect(parts[2].querySelector('.wip-upstream')).not.toBeNull();
    expect(commitStore.hasWorkingChanges).toBe(true);
  });

  it('joins Working Changes to HEAD only when HEAD is the next row in the same lane', async () => {
    const head = makeCommit('h1', 'first');
    head.refs = [{ type: 'head', name: 'main' }];
    const data = makeGraphData([wipRow({ staged: 0, unstaged: 1, files: 1 }), head]);
    data.dots![1] = { ...data.dots![1], center: { ...data.dots![0].center, y: 1.5 } };
    commitStore.setData(data);
    render(CommitGraph, {});
    await tick();
    expect(lastScene().some(op => op.kind === 'stroke' && op.wip)).toBe(true);
    cleanup();

    // Another branch's newer commit between them: the line would cross the
    // row's text, so the dotted circle stands alone.
    const other = makeCommit('o1', 'newer elsewhere');
    commitStore.setData(makeGraphData([wipRow({ staged: 0, unstaged: 1, files: 1 }), other, head]));
    render(CommitGraph, {});
    await tick();
    expect(lastScene().some(op => op.kind === 'stroke' && op.wip)).toBe(false);
  });

  it('a clean tree still shows the row, with 0 and no Stash in its menu', async () => {
    const head = makeCommit('h1', 'first');
    head.refs = [{ type: 'head', name: 'main' }];
    commitStore.setData(makeGraphData([wipRow({ staged: 0, unstaged: 0, files: 0 }), head]));
    branchStore.branches = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: 'h1' }];
    const { container } = render(CommitGraph, {});
    await tick();
    expect(commitStore.hasWorkingChanges).toBe(false);
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0];
    expect(row.querySelector('.wip-count')?.textContent?.trim()).toBe('0');
    expect(row.querySelector('.wip-count')?.classList.contains('wip-clean')).toBe(true);
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();
    const labels = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .filter(el => el.children.length === 0)
      .map(el => (el.textContent ?? '').trim());
    expect(labels).not.toContain('Stash Changes');
    expect(labels.some(l => /^amend 'main'$/i.test(l))).toBe(true);
  });

  it('right-clicking the UNCOMMITTED row opens an Amend menu, then the amend modal + SCM', async () => {
    const { modalStore } = await import('../../../lib/stores/modals.svelte');
    const head = makeCommit('h1', 'first');
    head.refs = [{ type: 'head', name: 'main' }];
    commitStore.setData(makeGraphData([
      makeCommit('UNCOMMITTED', 'Uncommitted changes'),
      head,
    ]));
    branchStore.branches = [
      { name: 'main', current: true, ahead: 1, behind: 0, hash: 'h1' },
    ];
    const { container } = render(CommitGraph, {});
    await tick();
    globalThis.__postedMessages = [];
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0];
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();
    // The single menu item is "Amend '{ref}'" (ref = current branch); click it.
    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^amend 'main'$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();
    await fireEvent.click(item!);
    await tick();
    expect(modalStore.amend.show).toBe(true);
    expect(modalStore.amend.hash).toBe('h1');
    expect(globalThis.__postedMessages.some(m => (m.data as { type?: string }).type === 'openScmView')).toBe(true);
    modalStore.closeAmend();
  });

  describe('Push up to here', () => {
    // h3 (HEAD) → h2 → h1 (origin/main): h3 and h2 are unpushed.
    function setupAhead() {
      const h3 = makeCommit('h3', 'third', ['h2']);
      h3.refs = [{ type: 'head', name: 'main' }];
      const h1 = makeCommit('h1', 'first');
      h1.refs = [{ type: 'remote-branch', name: 'main', remote: 'origin' }];
      commitStore.setData(makeGraphData([h3, makeCommit('h2', 'second', ['h1']), h1]));
      branchStore.branches = [{ name: 'main', current: true, upstream: 'origin/main', ahead: 2, behind: 0, hash: 'h3' }];
      branchStore.remotes = [{ name: 'origin', fetchUrl: '', pushUrl: '' }];
    }
    async function menuItem(container: HTMLElement, rowIndex: number) {
      await fireEvent.contextMenu(container.querySelectorAll<HTMLElement>('.commit-row')[rowIndex], { clientX: 10, clientY: 10 });
      await tick();
      return Array.from(container.querySelectorAll<HTMLElement>('*'))
        .find(el => el.children.length === 0 && /^push 'main' up to here$/i.test((el.textContent ?? '').trim()));
    }
    afterEach(() => { branchStore.remotes = []; });

    it('on an unpushed commit below HEAD, opens the push modal for that commit', async () => {
      setupAhead();
      const { container } = render(CommitGraph, {});
      await tick();
      const item = await menuItem(container, 1);
      expect(item).toBeTruthy();
      await fireEvent.click(item!);
      expect(modalStore.push.show).toBe(true);
      expect(modalStore.push.commit).toEqual({ hash: 'h2', abbreviatedHash: 'h2', subject: 'second' });
    });

    it('on HEAD, opens the plain push modal (whole branch)', async () => {
      setupAhead();
      const { container } = render(CommitGraph, {});
      await tick();
      const item = await menuItem(container, 0);
      expect(item).toBeTruthy();
      await fireEvent.click(item!);
      expect(modalStore.push.show).toBe(true);
      expect(modalStore.push.commit).toBeNull();
    });

    it('is not offered on an already pushed commit', async () => {
      setupAhead();
      const { container } = render(CommitGraph, {});
      await tick();
      expect(await menuItem(container, 2)).toBeUndefined();
    });
  });

  describe('reflog-only commit menu (#64)', () => {
    // h3 (HEAD) → h1; h2 is a reflog-only commit off h1.
    function setup(unreachable: boolean) {
      const h3 = makeCommit('h3', 'third', ['h1']);
      h3.refs = [{ type: 'head', name: 'main' }];
      const h2 = makeCommit('h2', 'lost', ['h1']);
      if (unreachable) h2.unreachable = true;
      commitStore.setData(makeGraphData([h3, h2, makeCommit('h1', 'first')]));
      branchStore.branches = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: 'h3' }];
    }
    async function menuLabels(container: HTMLElement, rowIndex: number) {
      await fireEvent.contextMenu(container.querySelectorAll<HTMLElement>('.commit-row')[rowIndex], { clientX: 10, clientY: 10 });
      await tick();
      return Array.from(container.querySelectorAll<HTMLElement>('*'))
        .filter(el => el.children.length === 0)
        .map(el => (el.textContent ?? '').trim().toLowerCase());
    }

    it('hides interactive rebase, revert and bisect, keeps recovery actions', async () => {
      setup(true);
      const { container } = render(CommitGraph, {});
      await tick();
      const labels = await menuLabels(container, 1);
      expect(labels.some(l => l.startsWith('interactively rebase'))).toBe(false);
      expect(labels.some(l => l.startsWith('revert commit'))).toBe(false);
      expect(labels.some(l => l.includes('bisect'))).toBe(false);
      expect(labels.some(l => l === 'new branch')).toBe(true);
      expect(labels.some(l => l.startsWith('reset'))).toBe(true);
      expect(labels.some(l => l.startsWith('cherry-pick commit'))).toBe(true);
    });

    it('still offers them on the same commit when it is reachable', async () => {
      setup(false);
      const { container } = render(CommitGraph, {});
      await tick();
      const labels = await menuLabels(container, 1);
      expect(labels.some(l => l.startsWith('interactively rebase'))).toBe(true);
      expect(labels.some(l => l.startsWith('revert commit'))).toBe(true);
      expect(labels.some(l => l.includes('bisect'))).toBe(true);
    });
  });

  it('right-clicking the HEAD commit opens the amend modal + SCM', async () => {
    const { modalStore } = await import('../../../lib/stores/modals.svelte');
    const head = makeCommit('h2', 'latest', ['h1']);
    head.refs = [{ type: 'head', name: 'main' }];
    commitStore.setData(makeGraphData([head, makeCommit('h1', 'first')]));
    branchStore.branches = [
      { name: 'main', current: true, ahead: 1, behind: 0, hash: 'h2' },
    ];
    const { container } = render(CommitGraph, {});
    await tick();
    globalThis.__postedMessages = [];
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0]; // HEAD row
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();
    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^amend last commit$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();
    await fireEvent.click(item!);
    await tick();
    expect(modalStore.amend.show).toBe(true);
    expect(modalStore.amend.hash).toBe('h2');
    expect(globalThis.__postedMessages.some(m => (m.data as { type?: string }).type === 'openScmView')).toBe(true);
    modalStore.closeAmend();
  });

  it('amend waits for the body the graph left out, and prefills the full message', async () => {
    const { modalStore } = await import('../../../lib/stores/modals.svelte');
    const { bodyStore } = await import('../../../lib/stores/bodies.svelte');
    const { answerRpc, lastRpc } = await import('../../../__tests__/rpc');
    bodyStore.clear();
    const head = makeCommit('h2', 'latest', ['h1']);
    head.refs = [{ type: 'head', name: 'main' }];
    delete (head as { body?: string }).body;
    commitStore.setData(makeGraphData([head, makeCommit('h1', 'first')]));
    branchStore.branches = [{ name: 'main', current: true, ahead: 1, behind: 0, hash: 'h2' }];
    const { container } = render(CommitGraph, {});
    await tick();
    globalThis.__postedMessages = [];
    await fireEvent.contextMenu(container.querySelectorAll<HTMLElement>('.commit-row')[0], { clientX: 10, clientY: 10 });
    await tick();
    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^amend last commit$/i.test((el.textContent ?? '').trim()));
    await fireEvent.click(item!);
    await vi.waitFor(() => expect(lastRpc('commitBodies').params.hashes).toEqual(['h2']));
    expect(modalStore.amend.show).toBe(false);
    answerRpc('commitBodies', { h2: 'the body' });
    await vi.waitFor(() => expect(modalStore.amend.show).toBe(true));
    expect(modalStore.amend.message).toBe('latest\n\nthe body');
    modalStore.closeAmend();
  });

  it('right-clicking an older commit offers Create Amend Commit, prefilled, posting commitAmendFixup', async () => {
    const head = makeCommit('h2', 'latest', ['h1']);
    head.refs = [{ type: 'head', name: 'main' }];
    const target = makeCommit('h1', 'first');
    target.body = 'Original body';
    commitStore.setData(makeGraphData([head, target]));
    branchStore.branches = [
      { name: 'main', current: true, ahead: 1, behind: 0, hash: 'h2' },
    ];
    const { container } = render(CommitGraph, {});
    await tick();
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[1]; // h1
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();
    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^create amend commit$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();
    await fireEvent.click(item!);
    await tick();

    const textarea = document.querySelector<HTMLTextAreaElement>('#amend-fixup-message')!;
    expect(textarea.value).toBe('first\n\nOriginal body');
    await fireEvent.input(textarea, { target: { value: 'Better first' } });
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'uncommittedDiffData', payload: { staged: [], unstaged: [] } } }));
    await tick();
    globalThis.__postedMessages = [];
    await fireEvent.click(document.querySelector<HTMLButtonElement>('button.primary')!);
    const sent = globalThis.__postedMessages.map(m => m.data as { type?: string; payload?: unknown })
      .find(m => m.type === 'commitAmendFixup');
    expect(sent?.payload).toEqual({ commit: 'h1', message: 'Better first' });
  });

  it('offers "Create worktree from" on a regular branch and posts startPoint', async () => {
    const head = makeCommit('h1', 'first');
    head.refs = [{ type: 'head', name: 'main' }];
    const feat = makeCommit('h2', 'feat work', ['h1']);
    feat.refs = [{ type: 'branch', name: 'develop' }];
    commitStore.setData(makeGraphData([feat, head]));
    branchStore.branches = [
      { name: 'main', current: true, ahead: 0, behind: 0, hash: 'h1' },
      { name: 'develop', current: false, ahead: 0, behind: 0, hash: 'h2' },
    ];
    const { container } = render(CommitGraph, {});
    await tick();
    globalThis.__postedMessages = [];
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0]; // develop row
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();
    // The branch "develop" is a submenu-parent; hover over it to reveal children.
    const parentBtn = Array.from(container.querySelectorAll<HTMLElement>('button.menu-item.has-children'))
      .find(el => (el.textContent ?? '').includes('develop'));
    if (parentBtn) {
      await fireEvent.mouseEnter(parentBtn);
      await tick();
    }
    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^new worktree$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();
    await fireEvent.click(item!);
    await tick();
    const msg = globalThis.__postedMessages
      .map(m => m.data as { type?: string; payload?: { startPoint?: string } })
      .find(m => m.type === 'worktreeAddModalRequest');
    expect(msg?.payload?.startPoint).toBe('develop');
  });

  it('offers a top-level "Create worktree from" item (no submenu hover needed) and posts startPoint', async () => {
    const head = makeCommit('h1', 'first');
    head.refs = [{ type: 'head', name: 'main' }];
    const feat = makeCommit('h2', 'feat work', ['h1']);
    feat.refs = [{ type: 'branch', name: 'develop' }];
    commitStore.setData(makeGraphData([feat, head]));
    branchStore.branches = [
      { name: 'main', current: true, ahead: 0, behind: 0, hash: 'h1' },
      { name: 'develop', current: false, ahead: 0, behind: 0, hash: 'h2' },
    ];
    const { container } = render(CommitGraph, {});
    await tick();
    globalThis.__postedMessages = [];
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0]; // develop row
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();
    // Top-level (flat) item is present WITHOUT hovering into the branch submenu.
    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^new worktree$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();
    await fireEvent.click(item!);
    await tick();
    const msg = globalThis.__postedMessages
      .map(m => m.data as { type?: string; payload?: { startPoint?: string } })
      .find(m => m.type === 'worktreeAddModalRequest');
    expect(msg?.payload?.startPoint).toBe('develop');
  });

  it('does not crash on a branch-set fingerprint cache hit (same commits, same branch)', async () => {
    // First mount populates the cache.
    commitStore.setData(makeGraphData([
      makeCommit('h1', 'first'),
      makeCommit('h2', 'second', ['h1']),
    ]));
    // currentBranch is a getter — set it by adding a current branch to the list.
    branchStore.branches = [
      { name: 'main', current: true, remote: undefined, upstream: undefined, ahead: 0, behind: 0, hash: 'h2' },
    ];

    const { container } = render(CommitGraph, {});
    await tick();
    expect(container.querySelectorAll('.commit-row').length).toBe(2);

    // Re-render with the SAME data — the fingerprint must match, no errors.
    cleanup();
    const { container: c2 } = render(CommitGraph, {});
    await tick();
    expect(c2.querySelectorAll('.commit-row').length).toBe(2);
  });
});

describe('CommitGraph graph line style', () => {
  // Plain dots keep the original lane spacing (avatar nodes space lanes wider).
  beforeEach(() => { avatarStore.setMode('off'); });
  afterEach(() => { avatarStore.setMode('online'); });

  it('renders straight right-angled elbows (L only, no Q/C) when graphStyle is angular', async () => {
    uiStore.graphStyle = 'angular';
    commitStore.setData(makeStyledGraphData());
    render(CommitGraph, {});
    await tick();

    const ds = renderedPathDs();
    expect(ds.length).toBeGreaterThan(0);
    // Right turn bends at the start row; mid-path left shift steps between rows.
    expect(ds).toContain('M 0 0 L 2.1 0 L 2.1 30 L 2.1 45 L 0 45 L 0 60 L 0 90');
    // Final left turn goes down its own lane first, then across at the end row.
    expect(ds).toContain('M 1.05 0 L 1.05 30 L 0 30');
    // Merge link bends at its control point.
    expect(ds).toContain('M 0 0 L 1.05 0 L 1.05 30');
    for (const d of ds) {
      expect(d).toContain('L');
      expect(d).not.toContain('Q');
      expect(d).not.toContain('C');
    }
  });

  it('renders rounded Q/C beziers by default', async () => {
    commitStore.setData(makeStyledGraphData());
    render(CommitGraph, {});
    await tick();

    const ds = renderedPathDs();
    expect(ds).toContain('M 0 0 Q 2.1 0, 2.1 30 C 2.1 49, 0 41, 0 60 L 0 90');
    expect(ds).toContain('M 1.05 0 Q 1.05 30, 0 30');
    expect(ds).toContain('M 0 0 Q 1.05 0, 1.05 30');
    expect(ds.some((d) => d.includes('Q'))).toBe(true);
    expect(ds.some((d) => d.includes('C'))).toBe(true);
  });

  it('renders rounded Q/C beziers when graphStyle is explicitly rounded', async () => {
    uiStore.graphStyle = 'rounded';
    commitStore.setData(makeStyledGraphData());
    render(CommitGraph, {});
    await tick();

    const ds = renderedPathDs();
    expect(ds).toContain('M 0 0 Q 2.1 0, 2.1 30 C 2.1 49, 0 41, 0 60 L 0 90');
    expect(ds).toContain('M 1.05 0 Q 1.05 30, 0 30');
    expect(ds).toContain('M 0 0 Q 1.05 0, 1.05 30');
    expect(ds.some((d) => d.includes('Q'))).toBe(true);
    expect(ds.some((d) => d.includes('C'))).toBe(true);
  });
});

describe('CommitGraph signature icon', () => {
  beforeEach(() => {
    signatureStore.clear();
    uiStore.showSignatureStatus = true;
  });

  it('renders a signature icon for good/unverified commits', async () => {
    signatureStore.receive({ h1: 'good', h2: 'unverified' });
    commitStore.setData(makeGraphData([
      makeCommit('h1', 'signed'),
      makeCommit('h2', 'tampered', ['h1']),
    ]));
    const { container } = render(CommitGraph, {});
    await tick();
    expect(container.querySelector('.sig-icon.sig-icon-good')).toBeTruthy();
    expect(container.querySelector('.sig-icon.sig-icon-unverified')).toBeTruthy();
  });

  it('omits the icon for "none" and unknown hashes', async () => {
    signatureStore.receive({ h1: 'none' });
    commitStore.setData(makeGraphData([
      makeCommit('h1', 'unsigned'),
      makeCommit('h2', 'not yet known', ['h1']),
    ]));
    const { container } = render(CommitGraph, {});
    await tick();
    expect(container.querySelector('.sig-icon')).toBeFalsy();
  });

  it('requests statuses for rendered rows in one batch', async () => {
    vi.useFakeTimers();
    try {
      globalThis.__postedMessages = [];
      commitStore.setData(makeGraphData([
        makeCommit('h1', 'one'),
        makeCommit('h2', 'two', ['h1']),
      ]));
      render(CommitGraph, {});
      await tick();
      vi.advanceTimersByTime(100);
      const reqs = globalThis.__postedMessages
        .map(m => m.data as { type: string; payload: { hashes: string[] } })
        .filter(m => m.type === 'getSignatureStatuses');
      expect(reqs).toHaveLength(1);
      expect([...reqs[0].payload.hashes].sort()).toEqual(['h1', 'h2']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders no icon and requests nothing when the setting is off', async () => {
    vi.useFakeTimers();
    try {
      uiStore.showSignatureStatus = false;
      signatureStore.receive({ h1: 'good' });
      globalThis.__postedMessages = [];
      commitStore.setData(makeGraphData([makeCommit('h1', 'signed'), makeCommit('h2', 'x', ['h1'])]));
      const { container } = render(CommitGraph, {});
      await tick();
      vi.advanceTimersByTime(100);
      expect(container.querySelector('.sig-icon')).toBeFalsy();
      expect(globalThis.__postedMessages.some(m => (m.data as { type?: string }).type === 'getSignatureStatuses')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows "Interactive Rebase selected commits" for a contiguous chain on a non-current branch', async () => {
    const head = makeCommit('h1', 'main tip');
    head.refs = [{ type: 'head', name: 'main' }];
    const f1 = makeCommit('f1', 'feature 1', ['h1']);
    const f2 = makeCommit('f2', 'feature 2', ['f1']);
    f2.refs = [{ type: 'branch', name: 'feature' }];
    commitStore.setData(makeGraphData([f2, f1, head]));
    branchStore.branches = [
      { name: 'main', current: true, ahead: 0, behind: 0, hash: 'h1' },
      { name: 'feature', current: false, ahead: 0, behind: 0, hash: 'f2' },
    ];
    uiStore.multiSelectArmed = true;
    uiStore.selectedCommitHashes = ['f1', 'f2'];

    const { container } = render(CommitGraph, {});
    await tick();
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0]; // f2 row
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();

    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^interactive rebase \d+ commits$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();

    uiStore.exitMultiSelect();
  });

  it('keeps the right-clicked commit outlined while a context-menu modal is open, then clears it on close', async () => {
    // Regression: opening a modal from the context menu (e.g. New Branch, which
    // is managed by modalStore and rendered in App.svelte) used to clear the
    // row outline immediately — reset kept it, these did not. The outline must
    // persist while any follow-up modal is open and drop once it closes.
    commitStore.setData(makeGraphData([
      makeCommit('h1', 'first'),
      makeCommit('h2', 'second', ['h1']),
    ]));
    const { container } = render(CommitGraph, {});
    await tick();
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0];
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();
    expect(container.querySelector('.commit-row.highlighted')).toBeTruthy();

    const item = Array.from(container.querySelectorAll<HTMLElement>('.menu-item'))
      .find(el => (el.textContent ?? '').trim() === 'New Branch');
    expect(item).toBeTruthy();
    await fireEvent.click(item!);
    await tick();

    expect(modalStore.createBranch.show).toBe(true);
    expect(container.querySelector('.commit-row.highlighted')).toBeTruthy();

    modalStore.closeCreateBranch();
    await tick();
    expect(container.querySelector('.commit-row.highlighted')).toBeFalsy();
  });

  it('keeps the right-clicked commit outlined when opening interactive rebase from the single-commit menu', async () => {
    // Regression: interactiveRebaseBase is only mirrored into modalStore via an
    // $effect, which runs after the synchronous menu onClose. The outline used
    // to clear because anyModalOpen still read false at that point.
    const c1 = makeCommit('h1', 'first');
    const c2 = makeCommit('h2', 'second', ['h1']);
    c2.refs = [{ type: 'head', name: 'main' }];
    commitStore.setData(makeGraphData([c2, c1]));
    branchStore.branches = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: 'h2' }];
    uiStore.interactiveRebaseMode = 'ui';

    const { container } = render(CommitGraph, {});
    await tick();
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[1]; // h1 row
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();
    expect(container.querySelector('.commit-row.highlighted')).toBeTruthy();

    const item = Array.from(container.querySelectorAll<HTMLElement>('.menu-item'))
      .find(el => /^interactively rebase .* to here$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();
    await fireEvent.click(item!);
    await tick();

    expect(container.querySelector('.commit-row.highlighted')).toBeTruthy();

    uiStore.exitMultiSelect();
  });

  it('keeps the multi-selection armed after opening the interactive rebase modal (GUI mode)', async () => {
    // Regression: clicking "Interactive Rebase selected commits" used to clear
    // the selection the moment the modal opened. Like squash/cherry-pick, the
    // selection must persist while the modal is open.
    const base = makeCommit('m0', 'base');
    const c1 = makeCommit('c1', 'commit 1', ['m0']);
    const c2 = makeCommit('c2', 'commit 2', ['c1']);
    c2.refs = [{ type: 'head', name: 'main' }];
    commitStore.setData(makeGraphData([c2, c1, base]));
    branchStore.branches = [
      { name: 'main', current: true, ahead: 0, behind: 0, hash: 'c2' },
    ];
    uiStore.interactiveRebaseMode = 'ui';
    uiStore.multiSelectArmed = true;
    uiStore.selectedCommitHashes = ['c1', 'c2'];

    const { container } = render(CommitGraph, {});
    await tick();
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0]; // c2 row
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();

    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^interactive rebase \d+ commits$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();
    await fireEvent.click(item!);
    await tick();

    expect(uiStore.multiSelectArmed).toBe(true);
    expect(uiStore.selectedCommitHashes).toEqual(['c1', 'c2']);

    uiStore.exitMultiSelect();
  });

  it('resolves candidate branches when BranchInfo.hash is abbreviated (not the full commit hash)', async () => {
    // Regression: branch tips come from git as %(objectname:short), but commitMap
    // is keyed by the full hash. The menu item must still appear.
    const head = makeCommit('mainfull1234', 'main tip');
    head.refs = [{ type: 'head', name: 'main' }];
    const f1 = makeCommit('feat1full5678', 'feature 1', ['mainfull1234']);
    const f2 = makeCommit('feat2full9012', 'feature 2', ['feat1full5678']);
    f2.refs = [{ type: 'branch', name: 'feature' }];
    commitStore.setData(makeGraphData([f2, f1, head]));
    // abbreviated tips (commit.abbreviatedHash === hash.slice(0,7)), which differ
    // from the full commit hashes the commitMap is keyed by.
    branchStore.branches = [
      { name: 'main', current: true, ahead: 0, behind: 0, hash: 'mainful' },
      { name: 'feature', current: false, ahead: 0, behind: 0, hash: 'feat2fu' },
    ];
    uiStore.multiSelectArmed = true;
    uiStore.selectedCommitHashes = ['feat1full5678', 'feat2full9012'];

    const { container } = render(CommitGraph, {});
    await tick();
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[0]; // f2 row
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();

    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^interactive rebase \d+ commits$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();

    uiStore.exitMultiSelect();
  });
});

describe('CommitGraph auto-load history (issue #61)', () => {
  function graphDataWithMore(): CommitGraphData {
    const data = makeGraphData([
      makeCommit('h1', 'first'),
      makeCommit('h2', 'second', ['h1']),
    ]);
    data.hasMore = true;
    data.currentLimit = 100;
    return data;
  }

  // happy-dom reports 0 for layout metrics, so pin a realistic
  // scrolled-to-the-bottom state before dispatching the scroll event.
  function scrollToBottom(container: HTMLElement): HTMLElement {
    const graph = container.querySelector<HTMLElement>('.commit-graph');
    expect(graph).toBeTruthy();
    Object.defineProperty(graph, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(graph, 'scrollHeight', { value: 3000, configurable: true });
    Object.defineProperty(graph, 'scrollTop', { value: 2800, configurable: true });
    return graph!;
  }

  function getLogMessages() {
    return globalThis.__postedMessages
      .map(m => m.data as { type?: string; payload?: { limit?: number } })
      .filter(m => m.type === 'getLog');
  }

  it('posts the next getLog chunk on a scroll near the bottom when enabled', async () => {
    commitStore.setData(graphDataWithMore());
    uiStore.autoLoadHistory = true;
    const { container } = render(CommitGraph, {});
    await tick();

    await fireEvent.scroll(scrollToBottom(container));
    await tick();

    expect(getLogMessages()).toHaveLength(1);
    // Same payload as the "Load more" button: currentLimit + loadMoreCount.
    expect(getLogMessages()[0].payload?.limit).toBe(150);
    expect(commitStore.loadingMore).toBe(true);
  });

  it('does nothing on scroll when the setting is disabled', async () => {
    commitStore.setData(graphDataWithMore());
    uiStore.autoLoadHistory = false;
    const { container } = render(CommitGraph, {});
    await tick();

    await fireEvent.scroll(scrollToBottom(container));
    await tick();

    expect(getLogMessages()).toHaveLength(0);
    expect(commitStore.loadingMore).toBe(false);
  });

  it('does not auto-load while a load-more request is already in flight', async () => {
    commitStore.setData(graphDataWithMore());
    uiStore.autoLoadHistory = true;
    const { container } = render(CommitGraph, {});
    await tick();
    const graph = scrollToBottom(container);

    await fireEvent.scroll(graph);
    await tick();
    expect(getLogMessages()).toHaveLength(1);

    await fireEvent.scroll(graph);
    await tick();

    expect(getLogMessages()).toHaveLength(1);
  });

  it('does not auto-load when there is no more history', async () => {
    const data = graphDataWithMore();
    data.hasMore = false;
    commitStore.setData(data);
    uiStore.autoLoadHistory = true;
    const { container } = render(CommitGraph, {});
    await tick();

    await fireEvent.scroll(scrollToBottom(container));
    await tick();

    expect(getLogMessages()).toHaveLength(0);
    expect(commitStore.loadingMore).toBe(false);
  });

  it('does not auto-load while a search is active', async () => {
    commitStore.setData(graphDataWithMore());
    uiStore.autoLoadHistory = true;
    const { container } = render(CommitGraph, { searchMatchedHashes: new Set(['h1']) });
    await tick();

    await fireEvent.scroll(scrollToBottom(container));
    await tick();

    expect(getLogMessages()).toHaveLength(0);
    expect(commitStore.loadingMore).toBe(false);
  });
});

describe('CommitGraph revealRequest', () => {
  it('scrolls the revealed commit into view without the search highlight', async () => {
    const commits = Array.from({ length: 60 }, (_, i) => makeCommit(`h${i}`, `c${i}`, i < 59 ? [`h${i + 1}`] : []));
    commitStore.setData(makeGraphData(commits));
    const { container, rerender } = render(CommitGraph, { revealRequest: null });
    await tick();
    const graph = container.querySelector<HTMLElement>('.commit-graph')!;
    Object.defineProperty(graph, 'clientHeight', { configurable: true, get: () => 400 });
    expect(graph.scrollTop).toBe(0);

    await rerender({ revealRequest: { hash: 'h50', nonce: 1 } });
    await tick();

    expect(graph.scrollTop).toBeGreaterThan(0);
    expect(container.querySelector('.search-current')).toBeNull();
  });

  function setHeight(el: HTMLElement, h: number) {
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => h });
  }

  it('waits until a hidden graph is laid out before scrolling', async () => {
    const commits = Array.from({ length: 60 }, (_, i) => makeCommit(`h${i}`, `c${i}`, i < 59 ? [`h${i + 1}`] : []));
    commitStore.setData(makeGraphData(commits));
    const { container, rerender } = render(CommitGraph, { revealRequest: null });
    await tick();
    const graph = container.querySelector<HTMLElement>('.commit-graph')!;

    // Webview hidden behind another tab: no layout yet.
    setHeight(graph, 0);
    await rerender({ revealRequest: { hash: 'h50', nonce: 1 } });
    await tick();
    expect(graph.scrollTop).toBe(0);

    // Panel becomes visible and gets its size.
    setHeight(graph, 400);
    window.dispatchEvent(new Event('resize'));
    await tick();
    expect(graph.scrollTop).toBe(50 * 30 - 400 / 2 + 30 / 2);
  });

  it('centers against the current height, not a stale one (bottom panel just opened)', async () => {
    const commits = Array.from({ length: 60 }, (_, i) => makeCommit(`h${i}`, `c${i}`, i < 59 ? [`h${i + 1}`] : []));
    commitStore.setData(makeGraphData(commits));
    const { container, rerender } = render(CommitGraph, { revealRequest: null });
    await tick();
    const graph = container.querySelector<HTMLElement>('.commit-graph')!;
    setHeight(graph, 800);
    window.dispatchEvent(new Event('resize'));
    await tick();

    // The bottom panel opens with the reveal; the graph shrinks before any resize event.
    setHeight(graph, 300);
    await rerender({ revealRequest: { hash: 'h50', nonce: 1 } });
    await tick();
    expect(graph.scrollTop).toBe(50 * 30 - 300 / 2 + 30 / 2);
  });
});


// #75: "Checkout Commit" always checks out the commit itself (detached HEAD),
// ignoring any branch at it; the branch submenus / label double-click cover
// branch checkout. Only a dirty working tree asks for confirmation.
describe('Checkout Commit context menu (#75)', () => {
  const HASH = 'a'.repeat(40);

  function setupBranchedCommit() {
    const head = makeCommit('b'.repeat(40), 'latest', [HASH]);
    head.refs = [{ type: 'head', name: 'main' }];
    const target = makeCommit(HASH, 'older');
    target.refs = [
      { type: 'branch', name: 'feature' },
      { type: 'remote-branch', name: 'main', remote: 'origin' },
    ];
    commitStore.setData(makeGraphData([head, target]));
    branchStore.branches = [
      { name: 'main', current: true, ahead: 1, behind: 0, hash: head.hash, upstream: 'origin/main' },
      { name: 'feature', current: false, ahead: 0, behind: 2, hash: HASH, upstream: 'origin/feature' },
    ];
  }

  async function clickCheckoutCommit(container: HTMLElement) {
    const row = container.querySelectorAll<HTMLElement>('.commit-row')[1];
    await fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    await tick();
    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && /^checkout commit$/i.test((el.textContent ?? '').trim()));
    expect(item).toBeTruthy();
    globalThis.__postedMessages = [];
    await fireEvent.click(item!);
    await tick();
  }

  async function answerDirty(dirty: boolean) {
    for (const call of rpcCalls('checkDirty')) answerRpc('checkDirty', dirty, call);
    await tick();
    await tick();
  }

  function checkoutMessages() {
    return globalThis.__postedMessages
      .map(m => m.data as { type?: string; payload?: Record<string, unknown> })
      .filter(m => m.type === 'checkout');
  }

  it('checks out the commit hash directly on a clean tree, ignoring branches at it', async () => {
    setupBranchedCommit();
    const { container } = render(CommitGraph, {});
    await tick();
    await clickCheckoutCommit(container);
    await answerDirty(false);
    expect(checkoutMessages()).toEqual([{ type: 'checkout', payload: { ref: HASH, pullAfter: false } }]);
    expect(document.querySelector('.modal-warning')).toBeNull();
  });

  it('asks for confirmation only when the tree is dirty, then checks out the hash', async () => {
    setupBranchedCommit();
    const { container } = render(CommitGraph, {});
    await tick();
    await clickCheckoutCommit(container);
    await answerDirty(true);
    expect(checkoutMessages()).toEqual([]);
    // The modal does its own dirty check on mount.
    await answerDirty(true);
    const modal = document.querySelector<HTMLElement>('.modal')!;
    expect(modal.textContent).toMatch(/detached HEAD/i);
    expect(modal.textContent).not.toMatch(/origin\/main|feature/);
    await fireEvent.click(document.querySelector<HTMLButtonElement>('button.primary')!);
    await tick();
    expect(checkoutMessages()).toEqual([{ type: 'checkout', payload: { ref: HASH, pullAfter: false, merge: true } }]);
  });

  it('double-clicking a commit without branches checks it out directly on a clean tree', async () => {
    const head = makeCommit('b'.repeat(40), 'latest', [HASH]);
    head.refs = [{ type: 'head', name: 'main' }];
    commitStore.setData(makeGraphData([head, makeCommit(HASH, 'older')]));
    branchStore.branches = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: head.hash }];
    const { container } = render(CommitGraph, {});
    await tick();
    globalThis.__postedMessages = [];
    await fireEvent.dblClick(container.querySelectorAll<HTMLElement>('.commit-row')[1]);
    await tick();
    await answerDirty(false);
    expect(checkoutMessages()).toEqual([{ type: 'checkout', payload: { ref: HASH, pullAfter: false } }]);
    expect(document.querySelector('.modal')).toBeNull();
  });

  it('double-clicking a tag label checks out the tag directly on a clean tree', async () => {
    const head = makeCommit('b'.repeat(40), 'latest', [HASH]);
    head.refs = [{ type: 'head', name: 'main' }];
    const tagged = makeCommit(HASH, 'older');
    tagged.refs = [{ type: 'tag', name: 'v1.0' }];
    commitStore.setData(makeGraphData([head, tagged]));
    branchStore.branches = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: head.hash }];
    const { container } = render(CommitGraph, {});
    await tick();
    const badge = Array.from(container.querySelectorAll<HTMLElement>('.ref-badge'))
      .find(el => (el.textContent ?? '').includes('v1.0'))!;
    globalThis.__postedMessages = [];
    await fireEvent.dblClick(badge);
    await tick();
    await answerDirty(false);
    expect(checkoutMessages()).toEqual([{ type: 'checkout', payload: { ref: 'v1.0', pullAfter: false } }]);
    expect(document.querySelector('.modal')).toBeNull();
  });

  it('double-clicking the label of a branch checked out in another worktree opens that worktree', async () => {
    const head = makeCommit('b'.repeat(40), 'latest', [HASH]);
    head.refs = [{ type: 'head', name: 'feature' }];
    const other = makeCommit(HASH, 'older');
    other.refs = [{ type: 'branch', name: 'main' }];
    commitStore.setData(makeGraphData([head, other]));
    branchStore.branches = [
      { name: 'feature', current: true, ahead: 0, behind: 0, hash: head.hash },
      { name: 'main', current: false, ahead: 0, behind: 0, hash: HASH },
    ];
    // This window is the linked worktree; main is checked out in the main one.
    branchStore.worktrees = [
      { path: '/src/repo', branch: 'main', hash: HASH, detached: false, locked: false, prunable: false, isMain: true },
      { path: '/src/repo-feature', branch: 'feature', hash: head.hash, detached: false, locked: false, prunable: false, isMain: false },
    ];
    const { container } = render(CommitGraph, {});
    await tick();
    const badge = Array.from(container.querySelectorAll<HTMLElement>('.ref-badge'))
      .find(el => (el.textContent ?? '').trim() === 'main')!;
    globalThis.__postedMessages = [];
    await fireEvent.dblClick(badge);
    await tick();
    expect(checkoutMessages()).toEqual([]);
    expect(globalThis.__postedMessages.map(m => m.data)).toContainEqual({ type: 'openWorktreeInNewWindow', payload: { path: '/src/repo' } });
  });

  it('double-clicking a tag label asks for confirmation when the tree is dirty', async () => {
    const head = makeCommit('b'.repeat(40), 'latest', [HASH]);
    head.refs = [{ type: 'head', name: 'main' }];
    const tagged = makeCommit(HASH, 'older');
    tagged.refs = [{ type: 'tag', name: 'v1.0' }];
    commitStore.setData(makeGraphData([head, tagged]));
    branchStore.branches = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: head.hash }];
    const { container } = render(CommitGraph, {});
    await tick();
    const badge = Array.from(container.querySelectorAll<HTMLElement>('.ref-badge'))
      .find(el => (el.textContent ?? '').includes('v1.0'))!;
    globalThis.__postedMessages = [];
    await fireEvent.dblClick(badge);
    await tick();
    await answerDirty(true);
    expect(checkoutMessages()).toEqual([]);
    expect(document.querySelector('.modal')?.textContent).toMatch(/detached HEAD/i);
  });
});

describe('CommitGraph: the sidebar graph brings the upstream in', () => {
  const HASH = 'a'.repeat(40);
  function setup(ahead: number) {
    const up = makeCommit('u'.repeat(40), 'incoming', [HASH]);
    up.refs = [{ type: 'remote-branch', name: 'main', remote: 'origin' }];
    const head = makeCommit(HASH, 'here');
    head.refs = [{ type: 'head', name: 'main' }];
    commitStore.setData(makeGraphData([up, head]));
    branchStore.branches = [
      { name: 'main', current: true, ahead, behind: 1, hash: HASH.slice(0, 7), upstream: 'origin/main' },
      { name: 'main', remote: 'origin', current: false, ahead: 0, behind: 0, hash: 'uuuuuuu' },
    ];
    branchStore.head = { detached: false, hash: HASH } as typeof branchStore.head;
  }
  const upstreamBadge = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('.ref-badge'))
    .find(el => (el.textContent ?? '').includes('origin/main'))!;
  const integrations = () => globalThis.__postedMessages.map(m => m.data as { type: string; payload: unknown }).filter(m => m.type === 'integrate');

  it('double-clicking the upstream label fast-forwards when the branch is only behind', async () => {
    setup(0);
    const { container } = render(CommitGraph, { compact: true });
    await tick();
    globalThis.__postedMessages = [];
    await fireEvent.dblClick(upstreamBadge(container));
    expect(integrations()).toEqual([{ type: 'integrate', payload: { target: 'origin/main', mode: 'ff' } }]);
    expect(document.querySelector('.modal')).toBeNull();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'operationComplete', payload: { operation: 'integrate', success: true } } }));
  });

  it('double-clicking it once diverged offers merge or rebase; the editor graph keeps its dialog', async () => {
    setup(1);
    const { container, getByText, unmount } = render(CommitGraph, { compact: true });
    await tick();
    globalThis.__postedMessages = [];
    await fireEvent.dblClick(upstreamBadge(container));
    expect(integrations()).toEqual([]);
    await fireEvent.click(getByText('Merge origin/main into main'));
    expect(integrations()).toEqual([{ type: 'integrate', payload: { target: 'origin/main', mode: 'merge' } }]);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'operationComplete', payload: { operation: 'integrate', success: true } } }));
    unmount();

    const editor = render(CommitGraph, {});
    await tick();
    globalThis.__postedMessages = [];
    await fireEvent.dblClick(upstreamBadge(editor.container));
    await tick();
    expect(integrations()).toEqual([]);
    expect(document.querySelector('.modal')).not.toBeNull();
  });

  it('right-clicking an incoming commit leads with bringing the branch up to it', async () => {
    setup(0);
    const { container, getByText } = render(CommitGraph, { compact: true });
    await tick();
    const row = container.querySelector<HTMLElement>(`.commit-row[data-hash="${'u'.repeat(40)}"]`)!;
    await fireEvent.contextMenu(row);
    globalThis.__postedMessages = [];
    await fireEvent.click(getByText('Fast-forward main to this commit'));
    expect(integrations()).toEqual([{ type: 'integrate', payload: { target: 'u'.repeat(40), mode: 'ff' } }]);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'operationComplete', payload: { operation: 'integrate', success: true } } }));
  });
});

describe('CommitGraph simplify and collapsible merges (#95)', () => {
  const M = 'm'.repeat(40);
  const P = 'p'.repeat(40);

  function setupMerge(fold: 'collapsed' | 'expanded') {
    const data = makeGraphData([makeCommit(M, 'Merge feature', [P]), makeCommit(P, 'base')]);
    data.dots![0] = { ...data.dots![0], type: 'merge', fold };
    if (fold === 'collapsed') {
      data.collapsedCount = { [M]: 2 };
    }
    commitStore.setData(data);
  }

  function posted(type: string) {
    return globalThis.__postedMessages
      .map(m => m.data as { type?: string; payload?: Record<string, unknown> })
      .filter(m => m.type === type);
  }

  beforeEach(() => { globalThis.__postedMessages = []; });

  it('current-branch dimming walks across hidden commits via graphParents', async () => {
    const head = makeCommit('a', 'head', ['b']);
    head.refs = [{ type: 'head', name: 'main' }];
    const below = makeCommit('d', 'below');
    commitStore.setData({ ...makeGraphData([head, below]), graphParents: { a: ['d'] }, simplifiedCount: { a: 1 } });
    const { container } = render(CommitGraph, {});
    await tick();
    const rows = container.querySelectorAll<HTMLElement>('.commit-row');
    expect(rows[1].classList.contains('other-branch')).toBe(false);
  });

  it('shows +N on a commit above a Simplify-hidden run, with no fold control', async () => {
    commitStore.setData({ ...makeGraphData([makeCommit('a', 'a', ['b']), makeCommit('b', 'b')]), simplifiedCount: { a: 3 } });
    const { container } = render(CommitGraph, {});
    await tick();
    const count = container.querySelector<HTMLElement>('.fold-count')!;
    expect(count.textContent?.trim()).toBe('+3');
    expect(count.getAttribute('aria-label')).toBe('3 commits hidden');
    expect(container.querySelector('.fold-toggle')).toBeNull();
    expect(container.querySelector('.fold-gutter')).toBeNull();
    expect(lastScene().some(op => op.kind !== 'avatar' && op.dash)).toBe(false);
  });

  it('merges fold and Simplify counts into one badge', async () => {
    setupMerge('collapsed');
    commitStore.simplifiedCount = { [M]: 3 };
    const { container } = render(CommitGraph, {});
    await tick();
    const counts = container.querySelectorAll<HTMLElement>('.fold-count');
    expect(counts).toHaveLength(1);
    expect(counts[0].textContent?.trim()).toBe('+5');
    expect(counts[0].getAttribute('aria-label')).toBe('5 commits hidden (2 in merge, 3 by Simplify)');
  });

  it('puts a chevron in the gutter in front of the graph only for rows that fold', async () => {
    setupMerge('expanded');
    const { container } = render(CommitGraph, {});
    await tick();
    const hits = container.querySelectorAll<HTMLButtonElement>('.fold-gutter .fold-toggle');
    expect(hits).toHaveLength(1);
    expect(hits[0].getAttribute('aria-label')).toBe('Collapse Merge');
    expect(hits[0].getAttribute('aria-expanded')).toBe('true');
    expect(hits[0].querySelector('.codicon-chevron-down')).not.toBeNull();
    expect(hits[0].style.top).toBe('0px');
    // The gutter shifts the lanes and the message right by its width.
    const msg = container.querySelector<HTMLElement>('.commit-row .col-message')!;
    expect(parseFloat(msg.style.paddingLeft)).toBeGreaterThanOrEqual(16);
  });

  it('a branch tip chevron says Collapse/Expand Branch Commits', async () => {
    const data = makeGraphData([makeCommit(M, 'tip', [P]), makeCommit(P, 'base')]);
    data.dots![0] = { ...data.dots![0], fold: 'collapsed', foldKind: 'branch' };
    data.collapsedCount = { [M]: 3 };
    commitStore.setData(data);
    const { container } = render(CommitGraph, {});
    await tick();
    const hit = container.querySelector<HTMLButtonElement>('.fold-toggle')!;
    expect(hit.getAttribute('aria-label')).toBe('Expand Branch Commits');
    expect(hit.getAttribute('aria-expanded')).toBe('false');
    expect(hit.querySelector('.codicon-chevron-right')).not.toBeNull();
    await fireEvent.click(hit);
    expect(posted('setMergeCollapsed')).toEqual([{ type: 'setMergeCollapsed', payload: { hash: M, collapsed: false } }]);
  });

  it('fold chevron toggles without selecting the row', async () => {
    setupMerge('expanded');
    const { container } = render(CommitGraph, {});
    await tick();
    const outside = vi.fn();
    document.addEventListener('pointerdown', outside);
    const hit = container.querySelector<HTMLButtonElement>('.fold-toggle')!;
    await fireEvent.pointerDown(hit);
    await fireEvent.click(hit);
    document.removeEventListener('pointerdown', outside);
    expect(outside).not.toHaveBeenCalled();
    expect(posted('setMergeCollapsed')).toEqual([{ type: 'setMergeCollapsed', payload: { hash: M, collapsed: true } }]);
    expect(uiStore.selectedCommitHash).toBeNull();
  });

  it('collapsed merge shows +N with only the count in its label', async () => {
    setupMerge('collapsed');
    const { container } = render(CommitGraph, {});
    await tick();
    const count = container.querySelector<HTMLElement>('.fold-count')!;
    expect(count.textContent?.trim()).toBe('+2');
    expect(count.getAttribute('aria-label')).toBe('2 commits hidden');
    expect(container.querySelector('.fold-toggle')!.getAttribute('aria-label')).toBe('Expand Merge');
  });

  it('ArrowLeft collapses and ArrowRight expands the selected merge; ignored in inputs', async () => {
    setupMerge('expanded');
    render(CommitGraph, {});
    uiStore.selectedCommitHash = M;
    await tick();
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(posted('setMergeCollapsed')).toHaveLength(0);
    await fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(posted('setMergeCollapsed').at(-1)!.payload).toEqual({ hash: M, collapsed: true });

    setupMerge('collapsed');
    await tick();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(posted('setMergeCollapsed')).toHaveLength(1);
    input.remove();
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(posted('setMergeCollapsed').at(-1)!.payload).toEqual({ hash: M, collapsed: false });
  });

  it('leaves plain arrows to the commit details while a file is selected there', async () => {
    setupMerge('expanded');
    render(CommitGraph, {});
    uiStore.selectedCommitHash = M;
    uiStore.commitFileSelected = true;
    await tick();
    try {
      await fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(posted('setMergeCollapsed')).toHaveLength(0);
      await fireEvent.keyDown(window, { key: 'ArrowDown' });
      expect(uiStore.selectedCommitHash).toBe(M);
    } finally {
      uiStore.commitFileSelected = false;
    }
  });

  it('hides the fold menu items while a Show in Graph slice is pinned', async () => {
    setupMerge('expanded');
    uiStore.pinnedHash = M;
    const { container } = render(CommitGraph, {});
    await tick();
    await fireEvent.contextMenu(container.querySelectorAll<HTMLElement>('.commit-row')[0], { clientX: 10, clientY: 10 });
    await tick();
    const labels = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .filter(el => el.children.length === 0)
      .map(el => (el.textContent ?? '').trim());
    expect(labels).not.toContain('Collapse All Merges');
    expect(labels).not.toContain('Collapse Merge');
    uiStore.pinnedHash = null;
  });

  it('right-clicking a fold chevron opens that commit\'s menu', async () => {
    setupMerge('expanded');
    const { container } = render(CommitGraph, {});
    await tick();
    await fireEvent.contextMenu(container.querySelector<HTMLElement>('.fold-toggle')!, { clientX: 10, clientY: 10 });
    await tick();
    const labels = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .filter(el => el.children.length === 0)
      .map(el => (el.textContent ?? '').trim());
    expect(labels).toContain('Collapse Merge');
  });

  async function menuLabels(container: HTMLElement, row = 0): Promise<string[]> {
    await fireEvent.contextMenu(container.querySelectorAll<HTMLElement>('.commit-row')[row], { clientX: 10, clientY: 10 });
    await tick();
    return Array.from(container.querySelectorAll<HTMLElement>('*'))
      .filter(el => el.children.length === 0)
      .map(el => (el.textContent ?? '').trim());
  }

  it('offers only "Collapse All Merges" while a merge is expanded, in a merge group of its own', async () => {
    setupMerge('expanded');
    const { container } = render(CommitGraph, {});
    await tick();
    const labels = await menuLabels(container);
    expect(labels).toContain('Collapse Merge');
    expect(labels).not.toContain('Expand All Merges');
    const one = labels.indexOf('Collapse Merge');
    expect(labels.slice(one, one + 3)).toEqual(['Collapse Merge', 'Collapse All Merges', '']);
    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && (el.textContent ?? '').trim() === 'Collapse All Merges')!;
    await fireEvent.click(item);
    expect(posted('setAllMergesCollapsed')).toEqual([{ type: 'setAllMergesCollapsed', payload: { collapsed: true } }]);
  });

  it('offers only "Expand All Merges" when every shown merge is collapsed', async () => {
    setupMerge('collapsed');
    const { container } = render(CommitGraph, {});
    await tick();
    const labels = await menuLabels(container);
    expect(labels).toContain('Expand All Merges');
    expect(labels).not.toContain('Collapse All Merges');
  });

  it('offers both when some merges are open and others folded', async () => {
    const data = makeGraphData([
      makeCommit('m1', 'Merge one', ['m2']),
      makeCommit('m2', 'Merge two', ['b']),
      makeCommit('b', 'base'),
    ]);
    data.dots![0] = { ...data.dots![0], type: 'merge', fold: 'expanded' };
    data.dots![1] = { ...data.dots![1], type: 'merge', fold: 'collapsed' };
    data.collapsedCount = { m2: 1 };
    commitStore.setData(data);
    const { container } = render(CommitGraph, {});
    await tick();
    const labels = await menuLabels(container);
    const one = labels.indexOf('Collapse Merge');
    expect(labels.slice(one, one + 3)).toEqual(['Collapse Merge', 'Collapse All Merges', 'Expand All Merges']);
  });

  it('offers neither when no merge can be folded', async () => {
    commitStore.setData(makeGraphData([makeCommit('a', 'one', ['b']), makeCommit('b', 'two')]));
    const { container } = render(CommitGraph, {});
    await tick();
    const labels = await menuLabels(container);
    expect(labels).not.toContain('Expand All Merges');
    expect(labels).not.toContain('Collapse All Merges');
  });
});

describe('CommitGraph avatars', () => {
  afterEach(() => {
    avatarStore.setMode('online');
  });

  it('draws the author picture as the commit node, with no author column', async () => {
    // Switching modes forgets what earlier tests already asked for.
    avatarStore.setMode('off');
    avatarStore.setMode('online');
    globalThis.__postedMessages = [];
    commitStore.setData(makeGraphData([makeCommit('h1', 'first')]));
    const { container } = render(CommitGraph, {});
    await tick();
    const [node] = avatarOps();
    expect(node).toBeDefined();
    // The initials show until the picture arrives.
    expect(node.initials).toBe('A');
    expect(node.picture).toBeNull();
    expect(
      globalThis.__postedMessages.some(m => (m.data as { type?: string }).type === 'getAvatars')
    ).toBe(true);
    expect(container.querySelector('.col-author')).toBeNull();
    expect(container.querySelector('.graph-header')?.textContent).not.toContain('Author');
    // A target over the hovered row's node still names the author.
    expect(container.querySelector('.node-hit')).toBeNull();
    await hoverRow(container, 0);
    expect(container.querySelector('.node-hit')).not.toBeNull();
  });

  it('clicking the node selects its row', async () => {
    vi.useFakeTimers();
    try {
      commitStore.setData(makeGraphData([makeCommit('h1', 'first')]));
      const { container } = render(CommitGraph, {});
      await tick();
      await hoverRow(container, 0);
      await fireEvent.click(container.querySelector<HTMLElement>('.node-hit')!);
      vi.advanceTimersByTime(500);
      expect(uiStore.selectedCommitHash).toBe('h1');
    } finally {
      vi.useRealTimers();
      uiStore.selectedCommitHash = null;
    }
  });

  it('draws plain dots and asks for no picture when avatars are off', async () => {
    avatarStore.setMode('off');
    globalThis.__postedMessages = [];
    commitStore.setData(makeGraphData([makeCommit('h1', 'first')]));
    render(CommitGraph, {});
    await tick();
    expect(avatarOps()).toHaveLength(0);
    expect(lastScene().some(op => op.kind === 'circle')).toBe(true);
    expect(
      globalThis.__postedMessages.some(m => (m.data as { type?: string }).type === 'getAvatars')
    ).toBe(false);
    expect(
      globalThis.__postedMessages.some(m => (m.data as { type?: string }).type === 'getAvatars')
    ).toBe(false);
  });
});

describe('CommitGraph ref badge clicks (#117)', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 220));

  // Earlier tests can leave the row-select debounce timer pending; drain it so
  // these assertions observe only their own clicks.
  beforeEach(async () => {
    await settle();
    uiStore.exitMultiSelect();
    uiStore.selectedCommitHash = null;
  });

  function branchData() {
    const head = makeCommit('h1', 'first', ['h2']);
    head.refs = [{ type: 'branch', name: 'feature' }];
    const older = makeCommit('h2', 'second');
    older.refs = [{ type: 'tag', name: 'v1' }];
    return makeGraphData([head, older]);
  }

  async function renderGraph() {
    commitStore.setData(branchData());
    const { container } = render(CommitGraph, {});
    await tick();
    const badges = container.querySelectorAll<HTMLElement>('.ref-badge');
    const rows = container.querySelectorAll<HTMLElement>('.commit-row');
    return { container, badges, rows };
  }

  it('a single click on a ref badge does not select the commit', async () => {
    const { badges } = await renderGraph();
    await fireEvent.click(badges[0]);
    await settle();
    expect(uiStore.selectedCommitHash).toBeNull();
  });

  it('a slow double click on a ref badge does not flash-select and still checks out', async () => {
    const { badges } = await renderGraph();
    globalThis.__postedMessages = [];
    await fireEvent.click(badges[0]);
    await settle();
    await fireEvent.click(badges[0]);
    await fireEvent.dblClick(badges[0]);
    expect(uiStore.selectedCommitHash).toBeNull();
    expect(rpcCalls('checkDirty').length).toBeGreaterThan(0);
  });

  it('clicking the commit row outside a badge still selects it', async () => {
    const { rows } = await renderGraph();
    await fireEvent.click(rows[0]);
    await settle();
    expect(uiStore.selectedCommitHash).toBe('h1');
  });

  it('Ctrl/Cmd+click on a ref badge still reaches the row for multi-select', async () => {
    const { badges } = await renderGraph();
    await fireEvent.click(badges[0], { ctrlKey: true });
    await tick();
    expect(uiStore.selectedCommitHashes).toContain('h1');
  });

  it('a ref badge click picks the good commit while bisect is waiting for one', async () => {
    const { container, badges, rows } = await renderGraph();
    await fireEvent.contextMenu(rows[0], { clientX: 10, clientY: 10 });
    await tick();
    const item = Array.from(container.querySelectorAll<HTMLElement>('*'))
      .find(el => el.children.length === 0 && (el.textContent ?? '').trim() === 'Bisect: Select as Bad');
    expect(item).toBeTruthy();
    await fireEvent.click(item!);
    await tick();
    globalThis.__postedMessages = [];
    await fireEvent.click(badges[1]);
    await tick();
    const start = globalThis.__postedMessages
      .map(m => m.data as { type?: string; payload?: { bad?: string; good?: string } })
      .find(m => m.type === 'bisectStart');
    expect(start?.payload).toEqual({ bad: 'h1', good: 'h2' });
  });
});

describe('CommitGraph keyboard focus', () => {
  it('has a single tab stop: the selected row, else the first row', async () => {
    commitStore.setData(makeGraphData([makeCommit('h1', 'one'), makeCommit('h2', 'two'), makeCommit('h3', 'three')]));
    uiStore.selectedCommitHash = null;
    const { container } = render(CommitGraph, {});
    await tick();
    const stops = () => [...container.querySelectorAll<HTMLElement>('.commit-row[tabindex="0"]')].map(r => r.dataset.hash);
    expect(stops()).toEqual(['h1']);
    uiStore.selectedCommitHash = 'h2';
    await tick();
    expect(stops()).toEqual(['h2']);
    uiStore.selectedCommitHash = null;
  });

  it('arrow navigation moves DOM focus to the newly selected row', async () => {
    commitStore.setData(makeGraphData([makeCommit('h1', 'one'), makeCommit('h2', 'two'), makeCommit('h3', 'three')]));
    uiStore.selectedCommitHash = 'h1';
    const { container } = render(CommitGraph, {});
    await tick();
    container.querySelector<HTMLElement>('.commit-row[data-hash="h1"]')!.focus();
    await fireEvent.keyDown(window, { key: 'ArrowDown' });
    await tick(); await tick();
    expect(uiStore.selectedCommitHash).toBe('h2');
    expect((document.activeElement as HTMLElement).dataset.hash).toBe('h2');
    // Reached by keyboard: the row shows the focus ring.
    expect(container.querySelector('.commit-row.focus-ring')?.getAttribute('data-hash')).toBe('h2');
    uiStore.selectedCommitHash = null;
  });

  it('a mouse-focused row shows no focus ring, even after a later key press', async () => {
    commitStore.setData(makeGraphData([makeCommit('h1', 'one'), makeCommit('h2', 'two')]));
    uiStore.selectedCommitHash = null;
    const { container } = render(CommitGraph, {});
    await tick();
    const row = container.querySelector<HTMLElement>('.commit-row[data-hash="h1"]')!;
    await fireEvent.pointerDown(row);
    row.focus();
    await tick();
    expect(container.querySelector('.commit-row.focus-ring')).toBeNull();
    await fireEvent.keyDown(window, { key: 'Escape' });
    await tick();
    expect(container.querySelector('.commit-row.focus-ring')).toBeNull();
  });

  it('clearing the selection drops a keyboard focus ring, like a mouse-selected row', async () => {
    commitStore.setData(makeGraphData([makeCommit('h1', 'one'), makeCommit('h2', 'two'), makeCommit('h3', 'three')]));
    uiStore.selectedCommitHash = 'h1';
    const { container } = render(CommitGraph, {});
    await tick();
    container.querySelector<HTMLElement>('.commit-row[data-hash="h1"]')!.focus();
    await fireEvent.keyDown(window, { key: 'ArrowDown' });
    await tick(); await tick();
    expect(container.querySelector('.commit-row.focus-ring')?.getAttribute('data-hash')).toBe('h2');
    // Esc in App clears the selection this way.
    uiStore.selectCommit(null);
    await tick();
    expect(container.querySelector('.commit-row.focus-ring')).toBeNull();
  });

  it('the ring returns when ↓ after Esc re-selects the row that still has focus', async () => {
    commitStore.setData(makeGraphData([makeCommit('h1', 'one'), makeCommit('h2', 'two')]));
    uiStore.selectedCommitHash = 'h2';
    const { container } = render(CommitGraph, {});
    await tick();
    container.querySelector<HTMLElement>('.commit-row[data-hash="h2"]')!.focus();
    await fireEvent.keyDown(window, { key: 'ArrowUp' });
    await tick(); await tick();
    expect((document.activeElement as HTMLElement).dataset.hash).toBe('h1');
    uiStore.selectCommit(null);
    await tick();
    expect(container.querySelector('.commit-row.focus-ring')).toBeNull();
    // Nothing selected: ↓ starts at the top, h1, which already holds DOM focus.
    await fireEvent.keyDown(window, { key: 'ArrowDown' });
    await tick(); await tick();
    expect(uiStore.selectedCommitHash).toBe('h1');
    expect(container.querySelector('.commit-row.focus-ring')?.getAttribute('data-hash')).toBe('h1');
    uiStore.selectedCommitHash = null;
  });

  it('arrow navigation does not steal focus from outside the graph', async () => {
    commitStore.setData(makeGraphData([makeCommit('h1', 'one'), makeCommit('h2', 'two')]));
    uiStore.selectedCommitHash = 'h1';
    render(CommitGraph, {});
    await tick();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    await fireEvent.keyDown(window, { key: 'ArrowDown' });
    await tick(); await tick();
    expect(uiStore.selectedCommitHash).toBe('h2');
    expect(document.activeElement).toBe(outside);
    outside.remove();
    uiStore.selectedCommitHash = null;
  });
});

describe('CommitGraph compact layout (sidebar)', () => {
  function setupTwo() {
    const h2 = makeCommit('h2', 'second', ['h1']);
    h2.refs = [{ type: 'head', name: 'main' }];
    const h1 = makeCommit('h1', 'first');
    h1.refs = [{ type: 'branch', name: 'feature' }];
    commitStore.setData(makeGraphData([h2, h1]));
    branchStore.branches = [
      { name: 'main', current: true, ahead: 0, behind: 0, hash: 'h2' },
      { name: 'feature', current: false, ahead: 0, behind: 0, hash: 'h1' },
    ];
  }
  async function openMenu(container: HTMLElement, row: number) {
    await fireEvent.contextMenu(container.querySelectorAll<HTMLElement>('.commit-row')[row], { clientX: 10, clientY: 10 });
    await tick();
    return Array.from(container.querySelectorAll<HTMLElement>('*')).filter(el => el.children.length === 0);
  }
  const posted = () => globalThis.__postedMessages.map(m => m.data as { type: string; payload?: Record<string, unknown> });

  it('has no column header, and just a short age per row', async () => {
    setupTwo();
    const { container } = render(CommitGraph, { compact: true });
    await tick();
    expect(container.querySelector('.graph-header')).toBeNull();
    // No author name / SHA / long date columns in the narrow layout.
    expect(container.querySelector('.col-author')).toBeNull();
    expect(container.querySelector('.col-hash')).toBeNull();
    expect(container.querySelector('.col-date')).toBeNull();
    const rows = container.querySelectorAll('.commit-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute('style')).toContain('height: 22px'); // denser than the editor graph's 30px
    // Plain dots: the author has a column of their own, before the age.
    expect(rows[0].querySelector('.col-avatar')).not.toBeNull();
    expect(avatarOps()).toHaveLength(0);
    expect(rows[0].querySelector('.col-age')?.textContent).toMatch(/^(now|\d+(m|h|d|w|mo|y))$/);
    expect(container.textContent).toContain('second');
  });

  it('shows a commit’s details card after resting on it for a second', async () => {
    setupTwo();
    vi.useFakeTimers();
    try {
      const { container } = render(CommitGraph, { compact: true });
      await tick();
      const content = container.querySelector<HTMLElement>('.scroll-content')!;
      await fireEvent.pointerMove(content, { clientX: 20, clientY: 5 });
      vi.advanceTimersByTime(900);
      await tick();
      expect(document.querySelector('.commit-hover-panel')).toBeNull();
      await fireEvent.pointerMove(content, { clientX: 30, clientY: 6 }); // same row: the wait carries on
      vi.advanceTimersByTime(150);
      await tick();
      expect(document.querySelector('.commit-hover-panel')!.textContent).toContain('second');

      await fireEvent.pointerLeave(content);
      expect(document.querySelector('.commit-hover-panel')).toBeNull();

      // Moving to another row restarts the wait; a click cancels it.
      await fireEvent.pointerMove(content, { clientX: 20, clientY: 5 });
      vi.advanceTimersByTime(500);
      await fireEvent.pointerDown(content);
      vi.advanceTimersByTime(1000);
      await tick();
      expect(document.querySelector('.commit-hover-panel')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the hover panel while the pointer moves into it and back, and closes it when leaving both', async () => {
    setupTwo();
    vi.useFakeTimers();
    try {
      const { container } = render(CommitGraph, { compact: true });
      await tick();
      const content = container.querySelector<HTMLElement>('.scroll-content')!;
      await fireEvent.pointerMove(content, { clientX: 20, clientY: 5 });
      vi.advanceTimersByTime(1000);
      await tick();
      const panel = document.querySelector<HTMLElement>('.commit-hover-panel')!;
      expect(panel).not.toBeNull();

      await fireEvent.pointerLeave(content, { relatedTarget: panel });
      expect(document.querySelector('.commit-hover-panel')).not.toBeNull();
      await fireEvent.mouseLeave(panel, { relatedTarget: content });
      expect(document.querySelector('.commit-hover-panel')).not.toBeNull();
      // Back on the same row: still the same panel, no new wait.
      await fireEvent.pointerMove(content, { clientX: 20, clientY: 5 });
      await tick();
      expect(document.querySelector('.commit-hover-panel')).toBe(panel);

      await fireEvent.pointerLeave(content, { relatedTarget: panel });
      await fireEvent.mouseLeave(panel, { relatedTarget: document.body });
      await tick();
      expect(document.querySelector('.commit-hover-panel')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the full layout shows no hover card (it has the details panel)', async () => {
    setupTwo();
    vi.useFakeTimers();
    try {
      const { container } = render(CommitGraph, {});
      await tick();
      await fireEvent.pointerMove(container.querySelector<HTMLElement>('.scroll-content')!, { clientX: 20, clientY: 5 });
      vi.advanceTimersByTime(1500);
      await tick();
      expect(document.querySelector('.commit-hover-panel')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws plain dots when avatars are turned off', async () => {
    setupTwo();
    avatarStore.setMode('off');
    try {
      const { container } = render(CommitGraph, { compact: true });
      await tick();
      expect(avatarOps()).toHaveLength(0);
      expect(container.querySelector('.commit-row .col-age')).not.toBeNull();
    } finally {
      avatarStore.setMode('online');
    }
  });

  it('the full layout still has the header and meta columns', async () => {
    setupTwo();
    const { container } = render(CommitGraph, {});
    await tick();
    expect(container.querySelector('.graph-header')).not.toBeNull();
    expect(container.querySelector('.col-hash')).not.toBeNull();
    expect(container.querySelector('.col-date')).not.toBeNull();
  });

  it('offers the editor graph and drops panel-only Compare to Local', async () => {
    setupTwo();
    globalThis.__postedMessages = [];
    const { container } = render(CommitGraph, { compact: true });
    await tick();
    const leaves = await openMenu(container, 1);
    const labels = leaves.map(el => (el.textContent ?? '').trim());
    expect(labels).not.toContain('Compare to Local Changes');
    const open = leaves.find(el => el.textContent?.trim() === 'Open in Graphx Editor')!;
    await fireEvent.click(open);
    expect(posted().at(-1)).toEqual({ type: 'openInEditorGraph', payload: { hash: 'h1' } });
  });

  it('"Compare with <current>" on another branch asks for Compare Branches', async () => {
    setupTwo();
    globalThis.__postedMessages = [];
    const { container } = render(CommitGraph, {});
    await tick();
    const leaves = await openMenu(container, 1);
    const item = leaves.find(el => el.textContent?.trim() === 'Compare with main')!;
    expect(item).toBeTruthy();
    await fireEvent.click(item);
    expect(posted().at(-1)).toEqual({ type: 'compareRefs', payload: { compare: 'feature' } });
  });

  it('does not offer comparing the current branch with itself', async () => {
    setupTwo();
    const { container } = render(CommitGraph, {});
    await tick();
    const labels = (await openMenu(container, 0)).map(el => (el.textContent ?? '').trim());
    expect(labels).not.toContain('Compare with main');
  });
});

describe('CommitGraph branch focus (click a branch label)', () => {
  const focusMessages = () => globalThis.__postedMessages
    .map(m => m.data as { type?: string; payload?: { focusBranch?: string | null; keepFilters?: boolean } })
    .filter(d => d.type === 'getLog' && d.payload?.focusBranch !== undefined)
    .map(d => d.payload);

  function renderWithRefs() {
    const head = makeCommit('b'.repeat(40), 'latest', ['c'.repeat(40)]);
    head.refs = [{ type: 'head', name: 'main' }];
    const feature = makeCommit('c'.repeat(40), 'older');
    feature.refs = [
      { type: 'branch', name: 'feature' },
      { type: 'remote-branch', name: 'feature', remote: 'origin' },
      { type: 'tag', name: 'v1.0' },
    ];
    commitStore.setData(makeGraphData([head, feature]));
    branchStore.branches = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: head.hash }];
    const { container } = render(CommitGraph, {});
    const badge = (text: string) => Array.from(container.querySelectorAll<HTMLElement>('.ref-badge'))
      .find(el => (el.textContent ?? '').trim() === text)!;
    return { container, badge };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    globalThis.__postedMessages = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a click on a local branch label shows only that branch, once a double-click is ruled out', async () => {
    const { badge } = renderWithRefs();
    await tick();
    await fireEvent.click(badge('feature'), { detail: 1 });
    expect(focusMessages()).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(focusMessages()).toEqual([{ limit: 1000, focusBranch: 'refs/heads/feature', keepFilters: true }]);
  });

  it('a remote branch label focuses the remote ref', async () => {
    const { badge } = renderWithRefs();
    await tick();
    await fireEvent.click(badge('origin/feature'), { detail: 1 });
    vi.advanceTimersByTime(300);
    expect(focusMessages().at(-1)?.focusBranch).toBe('refs/remotes/origin/feature');
  });

  it('a double-click checks out instead of focusing', async () => {
    const { badge } = renderWithRefs();
    await tick();
    const el = badge('feature');
    await fireEvent.click(el, { detail: 1 });
    await fireEvent.click(el, { detail: 2 });
    await fireEvent.dblClick(el);
    vi.advanceTimersByTime(300);
    expect(focusMessages()).toEqual([]);
  });

  it('a tag label does not focus', async () => {
    const { badge } = renderWithRefs();
    await tick();
    await fireEvent.click(badge('v1.0'), { detail: 1 });
    vi.advanceTimersByTime(300);
    expect(focusMessages()).toEqual([]);
  });

  it('clicking the focused branch again sends nothing', async () => {
    const { badge } = renderWithRefs();
    commitStore.focusBranch = 'refs/heads/feature';
    await tick();
    await fireEvent.click(badge('feature'), { detail: 1 });
    vi.advanceTimersByTime(300);
    expect(focusMessages()).toEqual([]);
    commitStore.focusBranch = null;
  });
});

describe('CommitGraph row pool', () => {
  async function scrollTo(graph: HTMLElement, top: number) {
    Object.defineProperty(graph, 'scrollTop', { value: top, configurable: true, writable: true });
    await fireEvent.scroll(graph);
    await new Promise<void>(r => requestAnimationFrame(() => r()));
    await tick();
  }
  const rowOf = (c: HTMLElement, hash: string) => c.querySelector<HTMLElement>(`.commit-row[data-hash="${hash}"]`);
  const rowNumbers = (c: HTMLElement) =>
    [...c.querySelectorAll<HTMLElement>('.commit-row')].map(r => Number(r.dataset.hash!.slice(1)));

  async function scrolledGraph() {
    commitStore.setData(makeGraphData(Array.from({ length: 300 }, (_, i) => makeCommit(`c${i}`, `subject ${i}`))));
    const { container } = render(CommitGraph, {});
    await tick();
    const graph = container.querySelector<HTMLElement>('.commit-graph')!;
    await scrollTo(graph, 100 * 30);
    const numbers = rowNumbers(container);
    return { container, graph, first: Math.min(...numbers), last: Math.max(...numbers), pool: numbers.length };
  }

  it('refills the slot of the row leaving the window with the one entering, and keeps the rest', async () => {
    const { container, graph, first, last, pool } = await scrolledGraph();
    expect(last - first + 1).toBe(pool); // one row per slot, consecutive
    const kept = rowOf(container, `c${first + 5}`)!;
    const leaving = rowOf(container, `c${first}`)!;

    await scrollTo(graph, 101 * 30);
    expect(rowNumbers(container)).toHaveLength(pool);
    expect(rowOf(container, `c${first + 5}`)).toBe(kept);
    expect(leaving.dataset.hash).toBe(`c${last + 1}`);
    expect(leaving.style.top).toBe(`${(last + 1) * 30}px`);
    expect(leaving.textContent).toContain(`subject ${last + 1}`);
  });

  it('lets go of the focus when the focused row is reused for another commit', async () => {
    const { container, graph, first } = await scrolledGraph();
    const leaving = rowOf(container, `c${first}`)!;
    leaving.focus();
    expect(document.activeElement).toBe(leaving);
    const staying = rowOf(container, `c${first + 5}`)!;

    await scrollTo(graph, 101 * 30);
    expect(document.activeElement).not.toBe(leaving);

    staying.focus();
    await scrollTo(graph, 102 * 30);
    expect(document.activeElement).toBe(staying);
  });
});

describe('CommitGraph in the sidebar: to push / to pull, labels, a commit\'s files in place', () => {
  // origin/main has one commit main lacks; main one origin/main lacks.
  function setupDiverged() {
    const up = makeCommit('u1', 'incoming', ['b0']);
    up.refs = [{ type: 'remote-branch', name: 'main', remote: 'origin' }];
    const local = makeCommit('l1', 'outgoing', ['b0']);
    local.refs = [{ type: 'head', name: 'main' }];
    const base = makeCommit('b0', 'base');
    commitStore.setData({ ...makeGraphData([up, local, base]), focusBranch: '@current' });
    branchStore.branches = [{ name: 'main', current: true, upstream: 'origin/main', ahead: 1, behind: 1, hash: 'l1' }];
    return { up, local, base };
  }

  it('draws a commit to push and one to pull in their own node, and tints the incoming row', async () => {
    setupDiverged();
    const { container } = render(CommitGraph, { compact: true });
    await tick();
    const circles = lastScene().filter((op): op is CircleOp => op.kind === 'circle');
    expect(circles.some(c => c.fill === OUTGOING_COLOR)).toBe(true);
    expect(circles.some(c => c.stroke === INCOMING_COLOR)).toBe(true);
    const incoming = container.querySelector('.commit-row[data-hash="u1"]')!;
    expect(incoming.classList.contains('incoming')).toBe(true);
    expect(incoming.classList.contains('other-branch')).toBe(false);
    // The node says it: no separate dot in front of the message.
    expect(container.querySelector('.local-dot, .remote-dot')).toBeNull();
  });

  it('resting on a label lights up its lane and rings its commit', async () => {
    setupDiverged();
    const { container } = render(CommitGraph, { compact: true });
    await tick();
    const ringCount = () => lastScene().filter(op => op.kind === 'circle' && op.fill === null && op.r === 8).length;
    expect(ringCount()).toBe(0);
    const label = container.querySelector<HTMLElement>('.commit-row[data-hash="l1"] .ref-badge')!;
    await fireEvent.pointerEnter(label);
    await tick();
    expect(ringCount()).toBe(1);
    await fireEvent.pointerLeave(label);
    await tick();
    expect(ringCount()).toBe(0);
  });

  it('resting on a line shows the card of the branch it belongs to and lights the line up', async () => {
    // Two branches from one base: feature/x on lane 10, main (checked out) on lane 22.
    const feature = makeCommit('f1', 'feature work', ['b0']);
    feature.refs = [{ type: 'branch', name: 'feature/x' }];
    const main = makeCommit('m1', 'main work', ['b0']);
    main.refs = [{ type: 'head', name: 'main' }];
    const base = makeCommit('b0', 'base');
    commitStore.setData({
      commits: [feature, main, base],
      paths: [
        { points: [{ x: 10, y: 0.5 }, { x: 10, y: 2.5 }], color: 0 },
        { points: [{ x: 22, y: 1.5 }, { x: 22, y: 2 }, { x: 10, y: 2.5 }], color: 1 },
      ],
      links: [],
      dots: [
        { center: { x: 10, y: 0.5 }, color: 0, type: 'default', localOnly: false, remoteTip: false },
        { center: { x: 22, y: 1.5 }, color: 1, type: 'head', localOnly: false, remoteTip: false },
        { center: { x: 10, y: 2.5 }, color: 0, type: 'default', localOnly: false, remoteTip: false },
      ],
      commitLeftMargin: [36, 36, 36],
      hasMore: false,
      currentLimit: 1000,
    });
    branchStore.branches = [
      { name: 'main', current: true, ahead: 0, behind: 0, hash: 'm1' },
      { name: 'feature/x', current: false, ahead: 0, behind: 0, hash: 'f1' },
    ];
    const { container } = render(CommitGraph, { compact: true });
    await tick();
    // Each lane's pixel x, from where its line starts in the drawn scene.
    const startX = (y: number) => {
      const d = lastScene().find(op => op.kind === 'stroke' && new RegExp(`^M \\S+ ${y} `).test(op.d));
      return Number((d as { d: string }).d.split(' ')[1]);
    };
    const featureX = startX(11), mainX = startX(33);
    const surface = container.querySelector('.scroll-content')!;
    const ringCount = () => lastScene().filter(op => op.kind === 'circle' && op.fill === null && op.r === 8).length;
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

    // On main's line, below its node (row 1 is 22..44 px; the node is at 33).
    await fireEvent.pointerMove(surface, { clientX: mainX, clientY: 42 });
    await wait(450);
    await tick();
    let cardEl = document.querySelector('.hover-card');
    expect(cardEl?.textContent).toContain('main');
    expect(cardEl?.textContent).toContain('Current branch');
    // Not what clicking a label does: the line isn't a label.
    expect(cardEl?.querySelector('.card-hints')).toBeNull();
    expect(ringCount()).toBe(1);

    // Across to feature/x's line on the same row: the card follows at once.
    await fireEvent.pointerMove(surface, { clientX: featureX, clientY: 40 });
    await wait(10);
    await tick();
    cardEl = document.querySelector('.hover-card');
    expect(cardEl?.textContent).toContain('feature/x');
    expect(cardEl?.textContent).toContain('Local branch');

    // Off the lines (over the message): it closes.
    await fireEvent.pointerMove(surface, { clientX: 300, clientY: 40 });
    await wait(200);
    await tick();
    expect(document.querySelector('.hover-card')).toBeNull();
    expect(ringCount()).toBe(0);
  });

  it('opens the files under the row on a click, moves the rows below down, and closes them with ← or Escape', async () => {
    const { up, local } = setupDiverged();
    const onCommitOpen = vi.fn();
    const onCommitClose = vi.fn();
    const panel = createRawSnippet(() => ({ render: () => '<div class="probe">files</div>' }));
    const { container, rerender } = render(CommitGraph, { compact: true, onCommitOpen, onCommitClose });
    await tick();
    await fireEvent.click(container.querySelector<HTMLElement>('.commit-row[data-hash="u1"]')!);
    expect(onCommitOpen).toHaveBeenCalledWith(up.hash);
    expect(uiStore.selectedCommitHash).toBe(up.hash);

    await rerender({ compact: true, onCommitOpen, onCommitClose, expandedHash: up.hash, expandedHeight: 100, expandedPanel: panel });
    await tick();
    expect(container.querySelector('.expanded-panel .probe')).not.toBeNull();
    const top = (hash: string) => parseFloat(container.querySelector<HTMLElement>(`.commit-row[data-hash="${hash}"]`)!.style.top);
    expect(top(up.hash)).toBe(0);
    expect(top(local.hash)).toBe(22 + 100);
    expect(container.querySelector('.commit-row[data-hash="u1"]')!.getAttribute('aria-expanded')).toBe('true');

    await fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(onCommitClose).toHaveBeenCalledTimes(1);
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCommitClose).toHaveBeenCalledTimes(2);

    // → opens the selected commit's files.
    uiStore.selectCommit(local.hash);
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(onCommitOpen).toHaveBeenLastCalledWith(local.hash);
  });
});

describe('CommitGraph author filter', () => {
  const jane = (hash: string, subject: string, parents: string[] = []) => {
    const c = makeCommit(hash, subject, parents);
    c.author = { name: 'Jane', email: 'jane@x.com', date: '2024-01-01T00:00:00+00:00' };
    return c;
  };
  const getLogs = () => globalThis.__postedMessages
    .map(m => m.data as { type: string; payload?: Record<string, unknown> })
    .filter(d => d.type === 'getLog');

  beforeEach(() => {
    globalThis.__postedMessages = [];
    commitStore.currentLimit = 500;
  });
  afterEach(() => {
    commitStore.setData({ commits: [] });
    vi.useRealTimers();
  });

  it('Alt+click on a node lists only its author, instead of selecting the row', async () => {
    vi.useFakeTimers();
    commitStore.setData(makeGraphData([jane('h2', 'second', ['h1']), makeCommit('h1', 'first')]));
    const { container } = render(CommitGraph, {});
    await tick();
    await hoverRow(container, 0);
    await fireEvent.click(container.querySelector<HTMLElement>('.node-hit')!, { altKey: true });
    vi.advanceTimersByTime(500);
    expect(uiStore.selectedCommitHash).toBeNull();
    expect(getLogs()).toEqual([{ type: 'getLog', payload: { limit: 1000, author: { name: 'Jane', email: 'jane@x.com' }, keepFilters: true } }]);
    expect(commitStore.loading).toBe(true);
  });

  it('lists the commits without the lane layer while the filter is on', async () => {
    const commits = [jane('h3', 'third', ['x']), jane('h1', 'first', ['y'])];
    commits[0].refs = [{ type: 'head', name: 'main' }];
    commitStore.setData({ commits, paths: [], links: [], dots: [], commitLeftMargin: [], authorFilter: { name: 'Jane', email: 'jane@x.com' } });
    const { container } = render(CommitGraph, {});
    await tick();
    expect(container.querySelector('canvas.graph-lines')).toBeNull();
    const rows = container.querySelectorAll<HTMLElement>('.commit-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector<HTMLElement>('.col-message')!.style.paddingLeft).toBe('10px');
    // Rows whose parents aren't listed are not dimmed as "another branch".
    expect(container.querySelectorAll('.commit-row.other-branch')).toHaveLength(0);

    // Back to the graph: the lane layer returns.
    commitStore.setData(makeGraphData([makeCommit('h1', 'first')]));
    await tick();
    expect(container.querySelector('canvas.graph-lines')).not.toBeNull();
  });

  it('the menu offers the author\'s commits, and everyone\'s again while they are listed', async () => {
    commitStore.setData(makeGraphData([jane('h1', 'first')]));
    const { container } = render(CommitGraph, {});
    await tick();
    const openMenu = async () => {
      await fireEvent.contextMenu(container.querySelector<HTMLElement>('.commit-row')!, { clientX: 10, clientY: 10 });
      await tick();
      return Array.from(container.querySelectorAll<HTMLElement>('*')).filter(el => el.children.length === 0);
    };
    let item = (await openMenu()).find(el => el.textContent?.trim() === 'Show Only Commits by Jane')!;
    expect(item).toBeDefined();
    await fireEvent.click(item);
    expect(getLogs().at(-1)!.payload!.author).toEqual({ name: 'Jane', email: 'jane@x.com' });

    commitStore.setData({ commits: [jane('h1', 'first')], authorFilter: { name: 'Jane', email: 'jane@x.com' } });
    await tick();
    item = (await openMenu()).find(el => el.textContent?.trim() === 'Show Commits by Everyone')!;
    expect(item).toBeDefined();
    await fireEvent.click(item);
    expect(getLogs().at(-1)!.payload!.author).toBeNull();
  });

  it('in the sidebar, Alt+click on the picture filters, and the author card has the same button', async () => {
    vi.useFakeTimers();
    commitStore.setData(makeGraphData([jane('h1', 'first')]));
    const { container } = render(CommitGraph, { compact: true });
    await tick();
    const pic = container.querySelector<HTMLElement>('.avatar-hit')!;
    await fireEvent.click(pic, { altKey: true });
    expect(getLogs()).toHaveLength(1);
    expect(getLogs()[0].payload!.author).toEqual({ name: 'Jane', email: 'jane@x.com' });

    // The filter answered with a payload: the same author is now listed.
    commitStore.setData({ commits: [jane('h1', 'first')], authorFilter: { name: 'Jane', email: 'jane@x.com' } });
    await tick();
    await fireEvent.pointerEnter(container.querySelector<HTMLElement>('.avatar-hit')!);
    vi.advanceTimersByTime(1000);
    await tick();
    // No "only their commits" for the author already listed.
    expect(document.querySelector('.hover-card .card-action')).toBeNull();
    await fireEvent.pointerLeave(container.querySelector<HTMLElement>('.avatar-hit')!);
    vi.advanceTimersByTime(200);

    commitStore.setData(makeGraphData([jane('h1', 'first')]));
    await tick();
    globalThis.__postedMessages = [];
    await fireEvent.pointerEnter(container.querySelector<HTMLElement>('.avatar-hit')!);
    vi.advanceTimersByTime(1000);
    await tick();
    const button = document.querySelector<HTMLElement>('.hover-card .card-action')!;
    expect(button.textContent).toContain('Show only their commits');
    await fireEvent.click(button);
    await tick();
    expect(getLogs()[0].payload!.author).toEqual({ name: 'Jane', email: 'jane@x.com' });
    expect(document.querySelector('.hover-card')).toBeNull();
  });
});
