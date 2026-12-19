import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import SidebarApp from '../SidebarApp.svelte';
import { commitStore } from '../lib/stores/commits.svelte';
import { branchStore } from '../lib/stores/branches.svelte';
import { uiStore } from '../lib/stores/ui.svelte';
import { modalStore } from '../lib/stores/modals.svelte';
import { uiPrefs } from '../lib/stores/uiPrefs.svelte';
import type { Commit } from '../lib/types';
import { answerRpc, lastRpc } from './rpc';

function postMsg(type: string, payload?: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data: { type, payload } }));
}
const posted = () => globalThis.__postedMessages.map(m => m.data as { type: string; payload?: Record<string, unknown> });

function makeCommit(hash: string, subject: string, parents: string[] = []): Commit {
  const who = { name: 'A', email: 'a@x.com', date: '2024-01-01T00:00:00+00:00' };
  return { hash, abbreviatedHash: hash.slice(0, 7), author: who, committer: who, subject, body: '', parents, refs: [] };
}
function logData(commits: Commit[], extra: Record<string, unknown> = {}) {
  return {
    commits, paths: [], links: [],
    dots: commits.map((_, i) => ({ center: { x: 0, y: i }, color: 0, type: 'default', localOnly: false, remoteTip: false })),
    commitLeftMargin: commits.map(() => 24), hasMore: false, currentLimit: 200, ...extra,
  };
}

beforeEach(() => {
  commitStore.commits = [];
  commitStore.loading = false;
  commitStore.notGitRepo = false;
  branchStore.branches = [];
  branchStore.worktrees = [];
  uiPrefs.reset();
  uiStore.selectedCommitHash = null;
  uiStore.pinnedHash = null;
  uiStore.showBottomPanel = true;
  uiStore.setError(null);
  modalStore.closeAll();
  globalThis.__postedMessages = [];
});

afterEach(() => cleanup());

describe('SidebarApp', () => {
  it('asks for the graph on mount and never opens the details panel', async () => {
    render(SidebarApp);
    await waitFor(() => {
      const types = posted().map(m => m.type);
      expect(types).toEqual(expect.arrayContaining(['webviewReady', 'getLog', 'getBranches', 'getRepoList']));
    });
    expect(uiStore.showBottomPanel).toBe(false);
  });

  it('renders the compact graph from logData, without a column header', async () => {
    const { container } = render(SidebarApp);
    postMsg('logData', logData([makeCommit('a'.repeat(40), 'hello sidebar')]));
    await waitFor(() => expect(container.textContent).toContain('hello sidebar'));
    expect(container.querySelector('.graph-header')).toBeNull();
    expect(container.querySelector('.col-author')).toBeNull();
  });

  it('posts the lane colour of each branch it shows (for the Branches view), only when they change', async () => {
    render(SidebarApp);
    const a = { ...makeCommit('a'.repeat(40), 'tip'), refs: [{ type: 'branch', name: 'main' }] } as Commit;
    const laneColors = () => posted().filter(m => m.type === 'laneColors').map(m => m.payload);
    postMsg('logData', logData([a, makeCommit('b'.repeat(40), 'older')]));
    await waitFor(() => expect(laneColors()).toHaveLength(1));
    expect(laneColors()[0]).toEqual({ colors: { main: expect.stringMatching(/^#/) } });
    postMsg('logData', logData([a, makeCommit('b'.repeat(40), 'older')], { version: 2 }));
    await tick();
    expect(laneColors()).toHaveLength(1);
  });

  it('the scope bar fills the checked-out half with the branch’s lane colour, and keeps it while another branch shows', async () => {
    const { container } = render(SidebarApp);
    const a = { ...makeCommit('a'.repeat(40), 'tip'), refs: [{ type: 'head', name: 'main' }] } as Commit;
    postMsg('branchData', {
      branches: [{ name: 'main', current: true, ahead: 0, behind: 0, hash: a.hash }],
      tags: [],
      head: { detached: false, hash: a.hash, branch: 'main' },
    });
    postMsg('logData', logData([a], { focusBranch: '@current' }));
    const color = () => (container.querySelector('.scope-control') as HTMLElement).style.getPropertyValue('--checked-out');
    await waitFor(() => expect(color()).toMatch(/^#/));
    const main = color();
    // The graph now shows another branch, without main: same colour.
    postMsg('logData', logData([makeCommit('d'.repeat(40), 'other')], { version: 2, focusBranch: 'refs/heads/feature/x' }));
    await waitFor(() => expect(container.querySelector('.scope-control.elsewhere')).not.toBeNull());
    expect(color()).toBe(main);
  });

  it('logAppend adds the new rows below the shown ones', async () => {
    const { container } = render(SidebarApp);
    const a = makeCommit('a'.repeat(40), 'first row');
    postMsg('logData', logData([a], { version: 3, hasMore: true }));
    await waitFor(() => expect(container.textContent).toContain('first row'));
    const b = makeCommit('b'.repeat(40), 'appended row');
    postMsg('logAppend', {
      base: 3, version: 4, fromRow: 1, commits: [b],
      dots: [{ center: { x: 0, y: 1 }, color: 0, type: 'default', localOnly: false, remoteTip: false }],
      commitLeftMargin: [24], fromLink: 0, links: [], pathCount: 0, paths: [], hasMore: false,
    });
    await waitFor(() => expect(container.textContent).toContain('appended row'));
    expect(container.textContent).toContain('first row');
    expect(commitStore.version).toBe(4);
    expect(commitStore.hasMore).toBe(false);
  });

  it('a click opens the commit’s changed files under its row; a second click or × closes them', async () => {
    const { container, getByLabelText } = render(SidebarApp);
    const c = makeCommit('b'.repeat(40), 'pick me');
    const older = makeCommit('a'.repeat(40), 'older');
    postMsg('logData', logData([c, older]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    const row = () => container.querySelector<HTMLElement>(`.commit-row[data-hash="${c.hash}"]`)!;

    await fireEvent.click(row());
    expect(uiStore.selectedCommitHash).toBe(c.hash);
    expect(posted().at(-1)).toEqual({ type: 'getCommitDiff', payload: { hash: c.hash } });
    // In place: the graph stays, the panel opens under the row and the rows below move down.
    const panel = () => container.querySelector('.expanded-panel .inline-files');
    expect(panel()!.textContent).toContain('Loading');
    expect(row().getAttribute('aria-expanded')).toBe('true');
    const olderRow = container.querySelector<HTMLElement>(`.commit-row[data-hash="${older.hash}"]`)!;
    expect(parseFloat(olderRow.style.top)).toBeGreaterThan(22);
    // No checkout: the sidebar's click only opens the file list.
    expect(posted().some(m => m.type === 'checkout')).toBe(false);

    postMsg('commitDiffData', { hash: c.hash, files: [
      { path: 'src/new.ts', status: 'R', oldPath: 'src/old.ts' },
      { path: 'README.md', status: 'M' },
    ] });
    await waitFor(() => expect(panel()!.textContent).toContain('new.ts'));
    expect(panel()!.textContent).toContain('2 files');
    const rows = [...container.querySelectorAll<HTMLElement>('.inline-files .file-row')];
    expect(rows.map(r => r.querySelector('.file-name')!.textContent)).toEqual(['src', 'new.ts', 'README.md']);

    await fireEvent.click(rows[1].querySelector('.row-main')!);
    expect(posted().at(-1)).toEqual({ type: 'openDiff', payload: { file: 'src/new.ts', commitHash: c.hash, oldPath: 'src/old.ts' } });
    await fireEvent.click(rows[1].querySelector('.row-action')!);
    expect(posted().at(-1)).toEqual({ type: 'openFile', payload: { file: 'src/new.ts', ref: c.hash } });
    await fireEvent.click(getByLabelText('Open in Graphx Editor'));
    expect(posted().at(-1)).toEqual({ type: 'openInEditorGraph', payload: { hash: c.hash } });

    // Collapsing a folder hides its files.
    await fireEvent.click(rows[0].querySelector('.row-main')!);
    expect(container.querySelectorAll('.inline-files .file-row')).toHaveLength(2);

    // A second click closes it; × too.
    await fireEvent.click(row());
    expect(panel()).toBeNull();
    expect(parseFloat(container.querySelector<HTMLElement>(`.commit-row[data-hash="${older.hash}"]`)!.style.top)).toBe(22);
    await fireEvent.click(row());
    await waitFor(() => expect(panel()).not.toBeNull());
    await fireEvent.click(getByLabelText('Close (Esc)'));
    expect(panel()).toBeNull();
    expect(uiStore.selectedCommitHash).toBe(c.hash);
  });

  it('a commit’s panel shows who, when and the hash under its header; a parent opens its own files', async () => {
    const { container } = render(SidebarApp);
    const older = makeCommit('a'.repeat(40), 'older');
    const c = makeCommit('b'.repeat(40), 'pick me', [older.hash]);
    postMsg('logData', logData([c, older]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    await fireEvent.click(container.querySelector<HTMLElement>(`.commit-row[data-hash="${c.hash}"]`)!);
    postMsg('commitDiffData', { hash: c.hash, files: [{ path: 'README.md', status: 'M' }] });
    const summary = () => container.querySelector('.inline-files .commit-summary');
    await waitFor(() => expect(summary()).not.toBeNull());
    expect(summary()!.querySelector('.hash')!.textContent).toContain('bbbbbbb');
    // The subject is on the row above: not repeated while closed.
    expect(summary()!.textContent).not.toContain('pick me');

    await fireEvent.click(summary()!.querySelector('.toggle')!);
    await fireEvent.click(summary()!.querySelector('.parents .link')!);
    expect(posted()).toContainEqual({ type: 'getCommitDiff', payload: { hash: older.hash } });
    await waitFor(() => expect(container.querySelector(`.commit-row[data-hash="${older.hash}"]`)!.getAttribute('aria-expanded')).toBe('true'));
    uiPrefs.setCommitDetailsOpen(false);
  });

  it('Working Changes opens in place, staged and unstaged apart, and follows the working tree', async () => {
    const { container, getByText, queryByText } = render(SidebarApp);
    const wip = { ...makeCommit('UNCOMMITTED', 'Working Changes'), body: JSON.stringify({ staged: 1, unstaged: 2, files: 2 }) };
    postMsg('logData', logData([wip, makeCommit('a'.repeat(40), 'first')]));
    await waitFor(() => expect(container.querySelector('.commit-row[data-hash="UNCOMMITTED"]')).not.toBeNull());
    globalThis.__postedMessages = [];
    await fireEvent.click(container.querySelector('.commit-row[data-hash="UNCOMMITTED"]')!);
    expect(posted()).toContainEqual({ type: 'getUncommittedDiff' });
    expect(posted().some(m => m.type === 'openScmView')).toBe(false);

    postMsg('uncommittedDiffData', { staged: [{ path: 'src/a.ts', status: 'M' }], unstaged: [{ path: 'src/a.ts', status: 'M' }, { path: 'b.ts', status: 'A' }] });
    await waitFor(() => expect(container.querySelector('.inline-files .group-row')).not.toBeNull());
    expect([...container.querySelectorAll('.inline-files .group-row .group-label')].map(e => e.textContent)).toEqual(['Staged Changes', 'Changes']);
    expect(container.querySelector('.inline-files')!.getAttribute('aria-label')).toBe('Working Changes');
    expect(getByText('2 files')).toBeTruthy();

    // Line counts per group; the untracked files are counted from disk.
    expect(lastRpc('workingLineStats').params).toEqual({ untracked: [] });
    answerRpc('workingLineStats', { staged: { 'src/a.ts': { additions: 4, deletions: 1 } }, unstaged: { 'src/a.ts': { additions: 2, deletions: 0 }, 'b.ts': null } });
    await waitFor(() => expect(container.querySelector('[data-path="src/a.ts"][data-group="staged"] .line-stats')?.textContent?.replace(/\s+/g, '')).toBe('+4-1'));
    expect(container.querySelector('[data-path="src/a.ts"][data-group="unstaged"] .line-stats')!.textContent!.replace(/\s+/g, '')).toBe('+2');
    expect(container.querySelector('[data-path="b.ts"] .line-stats')).toBeNull();

    // A file opens its staged or its unstaged diff.
    await fireEvent.click(container.querySelector('.inline-files [data-path="src/a.ts"][data-group="staged"] .row-main')!);
    expect(posted().at(-1)).toEqual({ type: 'openDiff', payload: { file: 'src/a.ts', staged: true } });
    await fireEvent.click(container.querySelector('.inline-files [data-path="b.ts"][data-group="unstaged"] .row-main')!);
    expect(posted().at(-1)).toEqual({ type: 'openDiff', payload: { file: 'b.ts', staged: false } });

    // The active diff editor's side picks the row: the index is Staged Changes.
    postMsg('activeDiff', { path: 'src/a.ts', ref: '' });
    await waitFor(() => expect(container.querySelector('.inline-files .file-row.selected')!.getAttribute('data-group')).toBe('staged'));
    postMsg('activeDiff', { path: 'src/a.ts', ref: null });
    await waitFor(() => expect(container.querySelector('.inline-files .file-row.selected')!.getAttribute('data-group')).toBe('unstaged'));

    // A save asks again; the list follows.
    globalThis.__postedMessages = [];
    postMsg('workingChanges', { row: { ...wip, body: JSON.stringify({ staged: 0, unstaged: 0, files: 0 }) } });
    expect(posted()).toContainEqual({ type: 'getUncommittedDiff' });
    postMsg('uncommittedDiffData', { staged: [], unstaged: [] });
    await waitFor(() => expect(queryByText('No uncommitted changes')).toBeTruthy());

    // Staging and committing stay in Source Control: the header's button opens it.
    await fireEvent.click(container.querySelector('.inline-files [aria-label="Open Source Control"]')!);
    expect(posted().at(-1)).toEqual({ type: 'openScmView' });
  });

  it('selects the file whose diff is open, following the active diff editor', async () => {
    const { container } = render(SidebarApp);
    const c = makeCommit('3'.repeat(40), 'select me');
    postMsg('logData', logData([c]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    await fireEvent.click(container.querySelector<HTMLElement>('.commit-row')!);
    postMsg('commitDiffData', { hash: c.hash, files: [
      { path: 'src/a.ts', status: 'M' }, { path: 'src/b.ts', status: 'M' }, { path: 'gone.ts', status: 'D' },
    ] });
    await waitFor(() => expect(container.querySelectorAll('.inline-files .file-row')).toHaveLength(4));
    const selected = () => container.querySelector('.file-row.selected')?.getAttribute('data-path') ?? null;
    const row = (p: string) => container.querySelector<HTMLElement>(`.file-row[data-path="${p}"]`)!;

    // Clicking a file selects it straight away.
    await fireEvent.click(row('src/a.ts').querySelector('.row-main')!);
    expect(selected()).toBe('src/a.ts');
    expect(row('src/a.ts').getAttribute('aria-selected')).toBe('true');

    // Next Change moved to another file: the extension reports the active diff.
    postMsg('activeDiff', { path: 'src/b.ts', ref: c.hash });
    await waitFor(() => expect(selected()).toBe('src/b.ts'));

    // A deleted file's diff has the empty tree on the right.
    postMsg('activeDiff', { path: 'gone.ts', ref: '4b825dc642cb6eb9a060e54bf8d69288fbee4904' });
    await waitFor(() => expect(selected()).toBe('gone.ts'));

    // Diffs of other commits or the working tree leave the selection alone.
    postMsg('activeDiff', { path: 'src/a.ts', ref: 'f'.repeat(40) });
    postMsg('activeDiff', { path: 'src/a.ts', ref: null });
    await new Promise(r => setTimeout(r, 10));
    expect(selected()).toBe('gone.ts');

    // A file inside a collapsed folder is revealed.
    await fireEvent.click(container.querySelector<HTMLElement>('.file-row:not([data-path]) .row-main')!);
    expect(row('src/a.ts')).toBeNull();
    postMsg('activeDiff', { path: 'src/a.ts', ref: c.hash.slice(0, 7) });
    await waitFor(() => expect(selected()).toBe('src/a.ts'));
  });

  it('Maximize spreads the files over the whole graph; Restore or Escape puts them back under the row', async () => {
    const { container, getByLabelText } = render(SidebarApp);
    const c = makeCommit('7'.repeat(40), 'many files here');
    const older = makeCommit('6'.repeat(40), 'older');
    c.parents = [older.hash];
    postMsg('logData', logData([c, older]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    await fireEvent.click(container.querySelector<HTMLElement>(`.commit-row[data-hash="${c.hash}"]`)!);
    postMsg('commitDiffData', { hash: c.hash, files: [{ path: 'a.ts', status: 'M' }, { path: 'b.ts', status: 'A' }] });
    await waitFor(() => expect(container.querySelector('.expanded-panel .inline-files')).not.toBeNull());

    // Between the editor-graph link and ×, each a 16 px codicon.
    const buttons = () => [...container.querySelectorAll('.inline-header button')].map(b => b.getAttribute('aria-label'));
    expect(buttons().slice(-3)).toEqual(['Open in Graphx Editor', 'Maximize', 'Close (Esc)']);
    expect(container.querySelector('.max-toggle [data-icon="maximize"]')).not.toBeNull();

    await fireEvent.click(getByLabelText('Maximize'));
    const max = container.querySelector('.graph-area > .files-max .inline-files')!;
    expect(max).not.toBeNull();
    expect(max.classList.contains('maximized')).toBe(true);
    expect(container.querySelector('.expanded-panel')).toBeNull();
    // The row is covered, so the header names the commit.
    expect(max.querySelector('.max-title')!.textContent).toContain('many files here');
    expect(max.querySelector('.max-toggle [data-icon="restore"]')).not.toBeNull();
    expect(max.querySelectorAll('.file-row')).toHaveLength(2);

    // Restore: back under the row.
    await fireEvent.click(getByLabelText('Restore (Esc)'));
    expect(container.querySelector('.files-max')).toBeNull();
    expect(container.querySelector('.expanded-panel .inline-files')).not.toBeNull();

    // Escape restores first, then closes.
    await fireEvent.click(getByLabelText('Maximize'));
    await fireEvent.keyDown(container.querySelector('.files-max .inline-files')!, { key: 'Escape' });
    expect(container.querySelector('.files-max')).toBeNull();
    expect(container.querySelector('.expanded-panel .inline-files')).not.toBeNull();
    await fireEvent.keyDown(container.querySelector('.expanded-panel .inline-files')!, { key: 'Escape' });
    expect(container.querySelector('.inline-files')).toBeNull();

    // Opening the files again starts under the row; × closes a maximized panel.
    await fireEvent.click(container.querySelector<HTMLElement>(`.commit-row[data-hash="${c.hash}"]`)!);
    await waitFor(() => expect(container.querySelector('.expanded-panel .inline-files')).not.toBeNull());
    await fireEvent.click(getByLabelText('Maximize'));
    await fireEvent.click(getByLabelText('Close (Esc)'));
    expect(container.querySelector('.inline-files')).toBeNull();
    await fireEvent.click(container.querySelector<HTMLElement>(`.commit-row[data-hash="${c.hash}"]`)!);
    await waitFor(() => expect(container.querySelector('.expanded-panel .inline-files')).not.toBeNull());
  });

  it('Escape closes the file list; a stale or failed load is handled', async () => {
    const { container } = render(SidebarApp);
    const c = makeCommit('e'.repeat(40), 'esc');
    postMsg('logData', logData([c]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    await fireEvent.click(container.querySelector<HTMLElement>('.commit-row')!);

    // A reply for another commit is ignored.
    postMsg('commitDiffData', { hash: 'f'.repeat(40), files: [{ path: 'other.ts', status: 'M' }] });
    postMsg('error', { message: 'bad object' });
    await waitFor(() => expect(container.querySelector('.inline-files')!.textContent).toContain('bad object'));
    expect(container.textContent).not.toContain('other.ts');
    expect(uiStore.errorMessage).toBeNull();

    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(container.querySelector('.inline-files')).toBeNull();
  });

  it('revealCommit with the changes tab opens the file list in place', async () => {
    const { container } = render(SidebarApp);
    const c = makeCommit('9'.repeat(40), 'from compare');
    postMsg('logData', logData([c]));
    await waitFor(() => expect(commitStore.commits).toHaveLength(1));
    postMsg('revealCommit', { hash: c.hash, detailsTab: 'changes' });
    await waitFor(() => expect(container.querySelector('.inline-files')).not.toBeNull());
    expect(uiStore.selectedCommitHash).toBe(c.hash);
    expect(posted()).toContainEqual({ type: 'getCommitDiff', payload: { hash: c.hash } });

    postMsg('commitDiffData', { hash: c.hash, files: [] });
    await waitFor(() => expect(container.querySelector('.inline-files')!.textContent).toContain('This commit changed no files.'));
  });

  it('the scope picker shows this branch, every branch or one branch, and compares a branch with the current one', async () => {
    const { container, getByText, getByLabelText } = render(SidebarApp);
    const c = makeCommit('c'.repeat(40), 'tip');
    postMsg('logData', logData([c], { focusBranch: '@current' }));
    postMsg('branchData', {
      branches: [
        { name: 'main', current: true, upstream: 'origin/main', ahead: 2, behind: 1, hash: 'c' },
        { name: 'feature/x', current: false, ahead: 0, behind: 0, hash: 'd' },
        { name: 'origin/main', remote: 'origin', current: false, ahead: 0, behind: 0, hash: 'e' },
      ],
      tags: [{ name: 'v1.0', hash: 'c', isAnnotated: false }],
      head: { detached: false, hash: c.hash, branch: 'main' },
    });
    // One control, two halves: the checked-out branch, then what the graph shows (named, without its upstream).
    const text = (sel: string) => container.querySelector(sel)!.textContent!.replace(/\s+/g, ' ').trim();
    await waitFor(() => expect(text('.scope-button')).toBe('showing main'));
    expect(text('.scope-cap')).toBe('✓main'); // the ✓ of the view's own header
    expect(container.querySelector('.scope-control.elsewhere')).toBeNull();
    // The commits waiting to pull and to push.
    expect(container.querySelector('.count-chip.behind')!.textContent).toBe('↓1');
    expect(container.querySelector('.count-chip.ahead')!.textContent).toBe('↑2');

    await fireEvent.click(container.querySelector('.scope-button')!);
    const labels = () => [...container.querySelectorAll('.picker-row .row-label')].map(e => e.textContent);
    // Remotes and tags start folded, with their counts.
    const groups = () => [...container.querySelectorAll('.picker-group')].map(e => e.textContent!.replace(/\s+/g, ' ').trim());
    expect(labels()).toEqual(['This branch: main', 'All branches', 'main', 'feature/x']);
    expect(groups()).toEqual(['Local', 'origin 1', 'Tags 1']);
    // A click unfolds one, and it is remembered.
    await fireEvent.click(getByText('origin'));
    expect(labels()).toEqual(['This branch: main', 'All branches', 'main', 'feature/x', 'origin/main']);
    expect(uiPrefs.pickerGroups).toEqual({ 'remote:origin': false });
    // The keyboard: ← on a row (main) goes to its header, ← again folds it, → unfolds it.
    const input0 = getByLabelText('Filter branches and tags') as HTMLInputElement;
    for (let i = 0; i < 3; i++) await fireEvent.keyDown(input0, { key: 'ArrowDown' });
    expect(container.querySelector('.picker-row.active .row-label')!.textContent).toBe('main');
    await fireEvent.keyDown(input0, { key: 'ArrowLeft' });
    await fireEvent.keyDown(input0, { key: 'ArrowLeft' });
    expect(groups()).toEqual(['Local 2', 'origin', 'Tags 1']);
    await fireEvent.keyDown(input0, { key: 'ArrowRight' });
    expect(groups()).toEqual(['Local', 'origin', 'Tags 1']);
    // A filter shows every match, folded or not.
    await fireEvent.input(input0, { target: { value: 'v1' } });
    expect(labels()).toEqual(['v1.0']);
    await fireEvent.input(input0, { target: { value: '' } });

    // A press inside the picker keeps it; one anywhere else closes it, on its own row too.
    await fireEvent.pointerDown(container.querySelector('.picker-filter')!);
    expect(container.querySelector('.picker')).not.toBeNull();
    await fireEvent.pointerDown(container.querySelector('.scope-bar .spacer')!);
    expect(container.querySelector('.picker')).toBeNull();
    await fireEvent.click(container.querySelector('.scope-button')!);
    await fireEvent.pointerDown(container.querySelector('.count-chip.ahead')!);
    expect(container.querySelector('.picker')).toBeNull();
    await fireEvent.click(container.querySelector('.scope-button')!);

    // Filtering narrows the list (and hides the modes).
    const input = getByLabelText('Filter branches and tags') as HTMLInputElement;
    await fireEvent.input(input, { target: { value: 'feat' } });
    expect(labels()).toEqual(['feature/x']);

    // A click shows only that branch (after the double-click wait).
    globalThis.__postedMessages = [];
    await fireEvent.click(getByText('feature/x'));
    await waitFor(() => expect(posted()).toContainEqual(expect.objectContaining({ type: 'getLog', payload: expect.objectContaining({ focusBranch: 'refs/heads/feature/x' }) })));
    expect(container.querySelector('.picker')).toBeNull();

    // Showing another branch: the "showing" half names it, in blue; the checked-out half goes back.
    commitStore.focusBranch = 'refs/heads/feature/x';
    await waitFor(() => expect(text('.scope-button')).toBe('showing feature/x'));
    expect(container.querySelector('.scope-control.elsewhere')).not.toBeNull();
    expect(container.querySelector('.scope-cap')!.getAttribute('aria-label')).toBe('Checked out: main. Click to show it in the graph');
    await fireEvent.click(container.querySelector('.scope-cap')!);
    expect(posted().at(-1)).toEqual({ type: 'getLog', payload: expect.objectContaining({ focusBranch: '@current' }) });
    expect(container.querySelector('.picker')).toBeNull();

    // All branches.
    commitStore.focusBranch = 'refs/heads/feature/x';
    await fireEvent.click(container.querySelector('.scope-button')!);
    await fireEvent.click(getByText('All branches'));
    expect(posted().at(-1)).toEqual({ type: 'getLog', payload: expect.objectContaining({ focusBranch: null }) });
    commitStore.focusBranch = null;
    await waitFor(() => expect(text('.scope-button')).toBe('showing all branches'));
    commitStore.focusBranch = 'refs/heads/feature/x';

    // ⇄ compares with the checked-out branch: the files open above the graph.
    await fireEvent.click(container.querySelector('.scope-button')!);
    await fireEvent.click(getByLabelText('Compare feature/x with main'));
    expect(posted().at(-1)).toEqual({ type: 'compareCommits', payload: { ref1: 'main', ref2: 'refs/heads/feature/x' } });
    expect(container.querySelector('.compare-area')!.textContent).toContain('Loading');
    postMsg('commitDiffData', { hash: '', files: [{ path: 'a.ts', status: 'M' }] });
    await waitFor(() => expect(container.querySelector('.compare-area')!.textContent).toContain('a.ts'));
    await fireEvent.click(container.querySelector<HTMLElement>('.compare-area .file-row[data-path="a.ts"] .row-main')!);
    expect(posted().at(-1)).toEqual({ type: 'openDiff', payload: { file: 'a.ts', ref1: 'main', ref2: 'refs/heads/feature/x' } });
    await fireEvent.click(container.querySelector<HTMLElement>('.compare-area [aria-label="Close (Esc)"]')!);
    expect(container.querySelector('.compare-area')).toBeNull();
  });

  it('a branch menu’s Compare with… turns the picker into the compare pick; the pair goes to Compare Branches', async () => {
    const { container, getByText } = render(SidebarApp);
    const c = makeCommit('c'.repeat(40), 'tip');
    postMsg('logData', logData([c], { focusBranch: '@current' }));
    postMsg('branchData', {
      branches: [
        { name: 'main', current: true, ahead: 0, behind: 0, hash: 'c' },
        { name: 'feature/x', current: false, ahead: 0, behind: 0, hash: 'd' },
      ],
      tags: [{ name: 'v1.0', hash: 'c', isAnnotated: false }],
      head: { detached: false, hash: c.hash, branch: 'main' },
    });
    await waitFor(() => expect(container.querySelector('.scope-button')!.textContent).toContain('main'));
    await fireEvent.click(container.querySelector('.scope-button')!);
    const featureRow = getByText('feature/x').closest('.picker-row')!;
    await fireEvent.contextMenu(featureRow);
    await fireEvent.click([...document.querySelectorAll<HTMLElement>('.context-menu .menu-item')].find(b => b.textContent?.trim() === 'Compare with…')!);
    expect(posted().some(m => m.type === 'runCommand')).toBe(false); // not the quick pick
    expect(container.querySelector('.picker-title')!.textContent).toBe('Compare feature/x with…');
    const labels = () => [...container.querySelectorAll('.picker-row .row-label')].map(e => e.textContent);
    expect(labels()).toEqual(['main']); // no modes, no worktrees, not feature/x itself
    globalThis.__postedMessages = [];
    await fireEvent.click(container.querySelector('.picker-row')!, { detail: 1 });
    expect(posted()).toEqual([{ type: 'compareRefs', payload: { base: 'feature/x', compare: 'main' } }]);
    expect(container.querySelector('.picker')).toBeNull();
    // The button opens the scope pick again.
    await fireEvent.click(container.querySelector('.scope-button')!);
    expect(container.querySelector('.picker-title')).toBeNull();
    expect(labels()[0]).toBe('This branch: main');
  });

  it('the scope picker lists the worktrees first: show one, open it, its menu, add and prune', async () => {
    const { container, getByText, getByLabelText, queryByText } = render(SidebarApp);
    const c = makeCommit('c'.repeat(40), 'tip');
    postMsg('logData', logData([c], { focusBranch: '@current' }));
    const wt = (path: string, branch: string, more: Record<string, unknown> = {}) =>
      ({ path, branch, hash: 'a'.repeat(40), detached: false, locked: false, prunable: false, isMain: false, ...more });
    const data = (worktrees: unknown[]) => postMsg('branchData', {
      branches: [
        { name: 'main', current: true, ahead: 0, behind: 0, hash: 'c' },
        { name: 'hotfix', current: false, ahead: 0, behind: 0, hash: 'd' },
        { name: 'old', current: false, ahead: 0, behind: 0, hash: 'e', upstream: 'origin/old', upstreamGone: true },
      ],
      tags: [],
      worktrees,
      head: { detached: false, hash: c.hash, branch: 'main' },
    });
    data([
      wt('/src/repo', 'main', { isMain: true }),
      wt('/src/app-hotfix', 'hotfix'),
      wt('/src/review', '', { detached: true, hash: 'b'.repeat(40) }),
      wt('/src/gone', 'old', { prunable: true }),
    ]);
    await waitFor(() => expect(branchStore.worktrees).toHaveLength(4));
    await fireEvent.click(container.querySelector('.scope-button')!);

    const rows = () => [...container.querySelectorAll('.picker-row')].map(r =>
      [r.querySelector('.row-label')!.textContent, r.querySelector('.row-sub')?.textContent ?? ''].join(' | ').replace(/\s+/g, ' ').trim());
    expect([...container.querySelectorAll('.picker-group .group-label')].map(e => e.textContent)).toEqual(['Worktrees', 'Local']);
    expect(rows().slice(2, 8)).toEqual([
      'repo | main · this window',
      'app-hotfix | hotfix',
      'review | detached at bbbbbbb',
      'gone | old · folder missing',
      'Add Worktree... |',
      'Prune Missing Worktrees |',
    ]);
    // In Local, a branch checked out in another worktree says where.
    expect(rows()).toContain('hotfix | /src/app-hotfix');
    // Only the branch whose upstream was deleted on the remote is marked.
    expect([...container.querySelectorAll('.picker-row .upstream-gone')].map(e => [e.closest('.picker-row')!.querySelector('.row-label')!.textContent, e.getAttribute('aria-label')]))
      .toEqual([['old', 'Upstream origin/old was deleted on the remote']]);

    // A click shows its history; a detached one starts at its commit.
    await fireEvent.click(getByText('app-hotfix'));
    await waitFor(() => expect(posted()).toContainEqual(expect.objectContaining({ type: 'getLog', payload: expect.objectContaining({ focusBranch: 'refs/heads/hotfix' }) })));
    await fireEvent.click(container.querySelector('.scope-button')!);
    await fireEvent.click(getByText('review'));
    await waitFor(() => expect(posted()).toContainEqual(expect.objectContaining({ type: 'getLog', payload: expect.objectContaining({ focusBranch: 'b'.repeat(40) }) })));

    // A double-click, or the window button, opens it in a new window.
    globalThis.__postedMessages = [];
    await fireEvent.click(container.querySelector('.scope-button')!);
    await fireEvent.click(getByText('app-hotfix'), { detail: 2 });
    expect(posted()).toContainEqual({ type: 'openWorktreeInNewWindow', payload: { path: '/src/app-hotfix' } });
    expect(posted().some(m => m.type === 'getLog')).toBe(false);
    await fireEvent.click(container.querySelector('.scope-button')!);
    expect(container.querySelectorAll('.picker-row [aria-label="Open in New Window"]')).toHaveLength(2); // not this window's, not a missing one
    await fireEvent.click(getByText('review').closest('.picker-row')!.querySelector('[aria-label="Open in New Window"]')!);
    expect(posted().at(-1)).toEqual({ type: 'openWorktreeInNewWindow', payload: { path: '/src/review' } });

    // Its menu: open, reveal, copy the path, remove (not the main one, not this window's).
    await fireEvent.click(container.querySelector('.scope-button')!);
    await fireEvent.contextMenu(getByText('app-hotfix'));
    expect(getByText('Open in File Explorer')).toBeTruthy();
    await fireEvent.click(getByText('Open in File Explorer'));
    expect(posted().at(-1)).toEqual({ type: 'revealWorktree', payload: { path: '/src/app-hotfix' } });
    await fireEvent.contextMenu(getByText('app-hotfix'));
    await fireEvent.click(getByText('Remove Worktree...'));
    expect(modalStore.removeWorktree).toEqual({ show: true, path: '/src/app-hotfix', branch: 'hotfix' });
    modalStore.closeAll();
    await fireEvent.click(container.querySelector('.scope-button')!);
    await fireEvent.contextMenu(getByText('repo'));
    expect(queryByText('Remove Worktree...')).toBeNull();
    // Escape closes the menu, then the picker.
    await fireEvent.keyDown(getByLabelText('Filter branches and tags'), { key: 'Escape' });
    await fireEvent.keyDown(getByLabelText('Filter branches and tags'), { key: 'Escape' });
    expect(container.querySelector('.picker')).toBeNull();

    // Add and prune.
    await fireEvent.click(container.querySelector('.scope-button')!);
    await fireEvent.click(getByText('Add Worktree...'));
    expect(posted().at(-1)).toEqual({ type: 'worktreeAddModalRequest', payload: {} });
    await fireEvent.click(container.querySelector('.scope-button')!);
    await fireEvent.click(getByText('Prune Missing Worktrees'));
    expect(posted().at(-1)).toEqual({ type: 'runCommand', payload: { command: 'pruneWorktrees' } });

    // Only the main worktree: no group.
    data([wt('/src/repo', 'main', { isMain: true })]);
    await waitFor(() => expect(branchStore.worktrees).toHaveLength(1));
    await fireEvent.click(container.querySelector('.scope-button')!);
    expect([...container.querySelectorAll('.picker-group .group-label')].map(e => e.textContent)).toEqual(['Local']);
  });

  it('brings the upstream in: ↓ fast-forwards when only behind, offers merge or rebase once diverged, and the bar says so', async () => {
    const { container, getByText, queryByText } = render(SidebarApp);
    const c = makeCommit('c'.repeat(40), 'tip');
    postMsg('logData', logData([c], { focusBranch: '@current' }));
    const branchData = (ahead: number, behind: number, upHash = 'e') => postMsg('branchData', {
      branches: [
        { name: 'main', current: true, upstream: 'origin/main', ahead, behind, hash: 'c' },
        { name: 'origin/main', remote: 'origin', current: false, ahead: 0, behind: 0, hash: upHash },
      ],
      tags: [],
      head: { detached: false, hash: c.hash, branch: 'main' },
    });
    const integrations = () => posted().filter(m => m.type === 'integrate').map(m => m.payload);

    // Diverged: the chip opens the choice, the bar offers both.
    branchData(2, 1);
    await waitFor(() => expect(container.querySelector('.incoming-bar')).not.toBeNull());
    expect(container.querySelector('.incoming-bar .text')!.textContent).toBe('1 new commit on origin/main');
    expect([...container.querySelectorAll('.incoming-bar .act')].map(b => b.textContent)).toEqual(['Merge', 'Rebase']);
    const chip = container.querySelector('.count-chip.behind') as HTMLButtonElement;
    expect(chip.getAttribute('aria-haspopup')).toBe('menu');
    await fireEvent.click(chip);
    expect(integrations()).toEqual([]);
    expect(getByText('Merge origin/main into main')).toBeTruthy();
    expect(getByText('Rebase main onto origin/main')).toBeTruthy();
    await fireEvent.click(getByText('Rebase main onto origin/main'));
    expect(integrations()).toEqual([{ target: 'origin/main', mode: 'rebase' }]);
    // Busy until the extension answers: the bar says so, the chip waits.
    await waitFor(() => expect(container.querySelector('.incoming-bar .busy')).not.toBeNull());
    expect(chip.disabled).toBe(true);
    postMsg('operationComplete', { operation: 'integrate', success: true });
    await waitFor(() => expect(chip.disabled).toBe(false));

    // Only behind: one click fast-forwards.
    branchData(0, 3);
    await waitFor(() => expect([...container.querySelectorAll('.incoming-bar .act')].map(b => b.textContent)).toEqual(['Fast-forward']));
    await fireEvent.click(container.querySelector('.count-chip.behind')!);
    expect(integrations().at(-1)).toEqual({ target: 'origin/main', mode: 'ff' });
    postMsg('error', { message: 'Not possible to fast-forward', source: 'integrate' });

    // × hides the bar until the upstream moves again.
    await fireEvent.click(container.querySelector('.incoming-bar .close')!);
    await waitFor(() => expect(container.querySelector('.incoming-bar')).toBeNull());
    branchData(0, 4, 'f');
    await waitFor(() => expect(container.querySelector('.incoming-bar')).not.toBeNull());
    expect(queryByText('4 new commits on origin/main')).toBeTruthy();
  });

  it('showing another branch: its own ↓/↑, and ↓ fast-forwards it without checking it out', async () => {
    const { container, getByText } = render(SidebarApp);
    const tip: Commit = { ...makeCommit('f'.repeat(40), 'feature tip'), refs: [{ name: 'feature/x', type: 'branch' }] };
    const up: Commit = { ...makeCommit('e'.repeat(40), 'incoming', [tip.hash]), refs: [{ name: 'feature/x', type: 'remote-branch', remote: 'origin' }] };
    postMsg('logData', logData([up, tip], { focusBranch: 'refs/heads/feature/x' }));
    const branchData = (ahead: number, behind: number) => postMsg('branchData', {
      branches: [
        { name: 'main', current: true, upstream: 'origin/main', ahead: 5, behind: 4, hash: 'c' },
        { name: 'feature/x', current: false, upstream: 'origin/feature/x', ahead, behind, hash: 'f' },
        { name: 'origin/main', remote: 'origin', current: false, ahead: 0, behind: 0, hash: 'e' },
        { name: 'origin/feature/x', remote: 'origin', current: false, ahead: 0, behind: 0, hash: 'e' },
      ],
      tags: [],
      head: { detached: false, hash: 'c'.repeat(40), branch: 'main' },
    });
    const commands = () => posted().filter(m => m.type === 'runCommand').map(m => m.payload);

    // Only behind: the chips are feature/x's, and a click fast-forwards it (no integrate of main).
    branchData(0, 2);
    await waitFor(() => expect(container.querySelector('.count-chip.behind')!.textContent).toBe('↓2'));
    expect(container.querySelector('.count-chip.ahead')).toBeNull();
    await fireEvent.click(container.querySelector('.count-chip.behind')!);
    expect(commands()).toEqual([{ command: 'fastForwardBranch', branch: { name: 'feature/x' } }]);
    expect(posted().some(m => m.type === 'integrate')).toBe(false);

    // Diverged: no fast-forward; the click shows the incoming commits, the menu says why.
    branchData(1, 2);
    await waitFor(() => expect(container.querySelector('.count-chip.ahead')!.textContent).toBe('↑1'));
    await fireEvent.click(container.querySelector('.count-chip.behind')!);
    expect(uiStore.selectedCommitHash).toBe(up.hash);
    await fireEvent.contextMenu(container.querySelector('.count-chip.behind')!);
    expect(getByText("Can't Fast-Forward: Diverged from 'origin/feature/x'")).toBeTruthy();
    // ↑ goes to the branch's own tip.
    await fireEvent.click(container.querySelector('.count-chip.ahead')!);
    expect(uiStore.selectedCommitHash).toBe(tip.hash);
    expect(commands()).toHaveLength(1);
  });

  it('revealCommit selects a loaded commit, and asks for a pinned slice otherwise', async () => {
    render(SidebarApp);
    const c = makeCommit('c'.repeat(40), 'here');
    postMsg('logData', logData([c]));
    await waitFor(() => expect(commitStore.commits).toHaveLength(1));
    postMsg('revealCommit', { hash: c.hash });
    await waitFor(() => expect(uiStore.selectedCommitHash).toBe(c.hash));

    postMsg('revealCommit', { hash: 'd'.repeat(40) });
    await waitFor(() => expect(posted().at(-1)).toEqual({ type: 'revealCommitInGraph', payload: { hash: 'd'.repeat(40) } }));
  });

  it('shows and dismisses errors', async () => {
    const { container, getByLabelText } = render(SidebarApp);
    postMsg('error', { message: 'boom' });
    await waitFor(() => expect(container.textContent).toContain('boom'));
    getByLabelText('Dismiss').click();
    await waitFor(() => expect(container.textContent).not.toContain('boom'));
  });

  it('opens modals the extension asks for (shared with the editor graph)', async () => {
    render(SidebarApp);
    branchStore.branches = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: 'h' }];
    postMsg('showModal', { modal: 'createBranch' });
    await waitFor(() => expect(modalStore.createBranch.show).toBe(true));
  });
});

describe('SidebarApp: who each branch is attributed to, in the picker', () => {
  it('asks for the branch creators when the picker opens and shows their pictures on branch rows', async () => {
    const { container } = render(SidebarApp);
    const c = makeCommit('c'.repeat(40), 'tip');
    postMsg('logData', logData([c], { focusBranch: '@current' }));
    postMsg('branchData', {
      branches: [
        { name: 'main', current: true, ahead: 0, behind: 0, hash: 'c' },
        { name: 'feature/x', current: false, ahead: 0, behind: 0, hash: 'd' },
      ],
      tags: [],
      head: { detached: false, hash: c.hash, branch: 'main' },
    });
    await waitFor(() => expect(container.querySelector('.scope-button')).not.toBeNull());
    await fireEvent.click(container.querySelector('.scope-button')!);
    answerRpc('branchCreators', {
      'refs/heads/feature/x': { name: 'Bob Builder', email: 'bob@x.com', date: 1700000000, source: 'first' },
      'refs/heads/main': { name: 'Ann', email: 'ann@x.com', date: 1700000000, source: 'tip' },
    });
    const rowOf = (label: string) => [...container.querySelectorAll('.picker-row')].find(r => r.querySelector('.row-label')?.textContent === label)!;
    await waitFor(() => expect(rowOf('feature/x').querySelector('.branch-author')).not.toBeNull());
    expect(rowOf('feature/x').querySelector('.branch-author')!.getAttribute('aria-label')).toMatch(/^Started by Bob Builder, .* \(first commit on this branch\)$/);
    expect(rowOf('main').querySelector('.branch-author')!.getAttribute('aria-label')).toMatch(/^Last commit by Ann, .*no commits of its own/);
    // Last in the row, after the counts, the check and the buttons.
    expect(rowOf('feature/x').lastElementChild!.classList.contains('branch-author')).toBe(true);
    expect(rowOf('main').lastElementChild!.classList.contains('branch-author')).toBe(true);
    // The mode rows (This branch, All branches) have none.
    expect(rowOf('All branches').querySelector('.branch-author')).toBeNull();
  });
});

describe('SidebarApp: search', () => {
  const rowOf = (c: HTMLElement, subject: string) =>
    [...c.querySelectorAll<HTMLElement>('.commit-row')].find(r => r.textContent?.includes(subject));
  const subjects = (c: HTMLElement) =>
    [...c.querySelectorAll<HTMLElement>('.commit-row')]
      .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
      .map(r => r.querySelector('.commit-subject')?.textContent ?? '');
  const count = (c: HTMLElement) => c.querySelector('.sidebar-search .count')?.textContent?.trim();

  it('the search button puts the field in the scope bar’s place; the graph shows only the matches; Escape brings everything back', async () => {
    const { container } = render(SidebarApp);
    const font = makeCommit('a'.repeat(40), 'Font list test: every map font');
    const other = makeCommit('b'.repeat(40), 'Topic toolbar in Safari');
    const fonts = makeCommit('c'.repeat(40), "Desktop: a map's fonts load");
    postMsg('logData', logData([font, other, fonts]));
    await waitFor(() => expect(container.querySelectorAll('.commit-row')).toHaveLength(3));

    await fireEvent.click(container.querySelector<HTMLElement>('.scope-bar .search-btn')!);
    const input = container.querySelector<HTMLInputElement>('.sidebar-search input')!;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(container.querySelector('.scope-slot')!.hasAttribute('hidden')).toBe(true);

    await fireEvent.input(input, { target: { value: 'font' } });
    await waitFor(() => expect(count(container)).toBe('1/2'));
    expect(lastRpc('searchBodies').params).toEqual({ query: 'font' });
    expect(subjects(container)).toEqual(['Font list test: every map font', "Desktop: a map's fonts load"]);
    // A plain list: no lanes, nothing faded.
    expect(container.querySelector('canvas')).toBeNull();
    expect(container.querySelector('.commit-row.search-dim')).toBeNull();
    expect(rowOf(container, 'Font list')!.classList.contains('search-current')).toBe(true);
    // The searched words are marked.
    expect([...rowOf(container, 'Font list')!.querySelectorAll('mark.search-hit')].map(m => m.textContent)).toEqual(['Font', 'font']);

    // A body match comes in later and joins them, in graph order; the current one stays.
    answerRpc('searchBodies', ['b'.repeat(40)]);
    await waitFor(() => expect(count(container)).toBe('1/3'));
    expect(subjects(container)).toEqual(['Font list test: every map font', 'Topic toolbar in Safari', "Desktop: a map's fonts load"]);
    expect(rowOf(container, 'Font list')!.classList.contains('search-current')).toBe(true);

    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(count(container)).toBe('2/3');
    await tick();
    expect(rowOf(container, 'Topic toolbar')!.classList.contains('search-current')).toBe(true);
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(count(container)).toBe('1/3');

    await fireEvent.input(input, { target: { value: 'safari' } });
    await waitFor(() => expect(subjects(container)).toEqual(['Topic toolbar in Safari']));

    await fireEvent.keyDown(input, { key: 'Escape' });
    expect(container.querySelector('.sidebar-search')).toBeNull();
    expect(container.querySelector('.scope-slot')!.hasAttribute('hidden')).toBe(false);
    await waitFor(() => expect(container.querySelectorAll('.commit-row')).toHaveLength(3));
    expect(container.querySelector('.commit-row.search-current, mark.search-hit')).toBeNull();
  });

  it('says so when nothing matches, and offers the next page; × ends the search', async () => {
    const { container } = render(SidebarApp);
    postMsg('logData', logData([makeCommit('a'.repeat(40), 'only commit')], { hasMore: true }));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    await fireEvent.click(container.querySelector<HTMLElement>('.scope-bar .search-btn')!);
    const input = container.querySelector<HTMLInputElement>('.sidebar-search input')!;
    await fireEvent.input(input, { target: { value: 'nothing here' } });
    await waitFor(() => expect(count(container)).toBe('No results'));
    expect(container.querySelector('.sidebar-search .field')!.classList.contains('no-results')).toBe(true);
    expect(container.querySelector('.commit-row')).toBeNull();
    expect(container.querySelector('.commit-graph .empty')!.textContent).toBe('No matching commits');
    expect(container.querySelector('.load-more-btn')).not.toBeNull();

    await fireEvent.click(container.querySelector<HTMLElement>('.sidebar-search [aria-label="Close search (Escape)"]')!);
    expect(container.querySelector('.sidebar-search')).toBeNull();
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
  });

  it('searches the commits Load more brings in, keeping the current match', async () => {
    const { container } = render(SidebarApp);
    const a = makeCommit('a'.repeat(40), 'Login: first match');
    const b = makeCommit('b'.repeat(40), 'unrelated');
    postMsg('logData', logData([a, b], { version: 1, hasMore: true }));
    await waitFor(() => expect(container.querySelectorAll('.commit-row')).toHaveLength(2));
    await fireEvent.click(container.querySelector<HTMLElement>('.scope-bar .search-btn')!);
    await fireEvent.input(container.querySelector<HTMLInputElement>('.sidebar-search input')!, { target: { value: 'login' } });
    await waitFor(() => expect(count(container)).toBe('1/1'));

    await fireEvent.click(container.querySelector<HTMLElement>('.load-more-btn')!);
    expect(posted().filter(m => m.type === 'getLog').at(-1)!.payload).toMatchObject({ keepFilters: true, have: 1 });
    const c = makeCommit('c'.repeat(40), 'Login page: second match');
    postMsg('logData', logData([a, b, c], { version: 2, hasMore: false }));
    await waitFor(() => expect(count(container)).toBe('1/2'));
    expect(subjects(container)).toEqual(['Login: first match', 'Login page: second match']);
    expect(rowOf(container, 'first match')!.classList.contains('search-current')).toBe(true);
    expect(container.querySelector('.load-more-btn')).toBeNull();
  });

  it('Ctrl+F opens the search; Escape in it leaves an open commit’s files alone; a repository switch ends it', async () => {
    const { container } = render(SidebarApp);
    postMsg('logData', logData([makeCommit('a'.repeat(40), 'only commit')]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    await fireEvent.click(container.querySelector<HTMLElement>('.commit-row')!);
    expect(container.querySelector('.inline-files')).not.toBeNull();

    await fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    const input = container.querySelector<HTMLInputElement>('.sidebar-search input')!;
    expect(input).not.toBeNull();
    await fireEvent.keyDown(input, { key: 'Escape' });
    expect(container.querySelector('.sidebar-search')).toBeNull();
    expect(container.querySelector('.inline-files')).not.toBeNull();

    await fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    expect(container.querySelector('.sidebar-search')).not.toBeNull();
    postMsg('repoChanged', { what: 'repo' });
    await tick();
    expect(container.querySelector('.sidebar-search')).toBeNull();
  });
});
