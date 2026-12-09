import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import SidebarApp from '../SidebarApp.svelte';
import { commitStore } from '../lib/stores/commits.svelte';
import { branchStore } from '../lib/stores/branches.svelte';
import { uiStore } from '../lib/stores/ui.svelte';
import { modalStore } from '../lib/stores/modals.svelte';
import type { Commit } from '../lib/types';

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
    commits, graph: [], paths: [], links: [],
    dots: commits.map((_, i) => ({ center: { x: 0, y: i }, color: 0, type: 'default', localOnly: false, remoteTip: false })),
    commitLeftMargin: commits.map(() => 24), hasMore: false, currentLimit: 200, ...extra,
  };
}

beforeEach(() => {
  commitStore.commits = [];
  commitStore.loading = false;
  commitStore.notGitRepo = false;
  branchStore.branches = [];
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

  it('double-click swaps the graph for the commit’s changed files, and Back returns', async () => {
    const { container, getByLabelText } = render(SidebarApp);
    const c = makeCommit('b'.repeat(40), 'pick me');
    postMsg('logData', logData([c]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());

    await fireEvent.dblClick(container.querySelector<HTMLElement>('.commit-row')!);
    expect(uiStore.selectedCommitHash).toBe(c.hash);
    expect(posted().at(-1)).toEqual({ type: 'getCommitDiff', payload: { hash: c.hash } });
    expect(container.querySelector('.graph-area.hidden')).not.toBeNull();
    expect(container.querySelector('.files-panel')!.textContent).toContain('Loading');
    expect(container.querySelector('.files-panel')!.textContent).toContain('pick me');
    // No checkout: the sidebar's double-click only opens the file list.
    expect(posted().some(m => m.type === 'checkout')).toBe(false);

    postMsg('commitDiffData', { hash: c.hash, files: [
      { path: 'src/new.ts', status: 'R', oldPath: 'src/old.ts' },
      { path: 'README.md', status: 'M' },
    ] });
    await waitFor(() => expect(container.querySelector('.files-panel')!.textContent).toContain('new.ts'));
    const rows = [...container.querySelectorAll<HTMLElement>('.files-panel .file-row')];
    expect(rows.map(r => r.querySelector('.file-name')!.textContent)).toEqual(['src', 'new.ts', 'README.md']);

    await fireEvent.click(rows[1].querySelector('.row-main')!);
    expect(posted().at(-1)).toEqual({ type: 'openDiff', payload: { file: 'src/new.ts', commitHash: c.hash, oldPath: 'src/old.ts' } });
    await fireEvent.click(rows[1].querySelector('.row-action')!);
    expect(posted().at(-1)).toEqual({ type: 'openFile', payload: { file: 'src/new.ts', ref: c.hash } });

    // Collapsing a folder hides its files.
    await fireEvent.click(rows[0].querySelector('.row-main')!);
    expect(container.querySelectorAll('.files-panel .file-row')).toHaveLength(2);

    await fireEvent.click(getByLabelText('Back to graph (Esc)'));
    expect(container.querySelector('.files-panel')).toBeNull();
    expect(container.querySelector('.graph-area.hidden')).toBeNull();
    expect(uiStore.selectedCommitHash).toBe(c.hash);
  });

  it('shows the commit message and details above the files, with a remembered toggle', async () => {
    const { container, getByLabelText } = render(SidebarApp);
    const parent = makeCommit('1'.repeat(40), 'parent');
    const c = { ...makeCommit('2'.repeat(40), 'Fix login', [parent.hash]), body: 'Longer explanation\nof the fix.', refs: [{ type: 'branch' as const, name: 'main' }] };
    postMsg('logData', logData([c, parent]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    await fireEvent.dblClick(container.querySelector<HTMLElement>('.commit-row')!);

    const info = container.querySelector('.commit-info')!;
    expect(info).not.toBeNull();
    expect(info.querySelector('.info-subject')!.textContent).toBe('Fix login');
    expect(info.querySelector('.info-body')!.textContent).toBe('Longer explanation\nof the fix.');
    expect(info.textContent).toContain('main');
    expect(info.textContent).not.toContain('Committer'); // same person as the author
    // Only the short age: no full date, no SHA or parents.
    expect(info.querySelector('.info-meta')!.textContent).toMatch(/^\d+(mo|[mhdwy])$|^now$/);
    expect(container.querySelector('.files-panel')!.textContent).not.toContain(c.abbreviatedHash); // not in the title either
    expect(info.textContent).not.toContain(parent.abbreviatedHash);

    await fireEvent.click(getByLabelText('Hide Commit Message and Details'));
    expect(container.querySelector('.commit-info')).toBeNull();
    await fireEvent.click(getByLabelText('Show Commit Message and Details'));
    expect(container.querySelector('.commit-info')).not.toBeNull();
  });

  it('selects the file whose diff is open, following the active diff editor', async () => {
    const { container } = render(SidebarApp);
    const c = makeCommit('3'.repeat(40), 'select me');
    postMsg('logData', logData([c]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    await fireEvent.dblClick(container.querySelector<HTMLElement>('.commit-row')!);
    postMsg('commitDiffData', { hash: c.hash, files: [
      { path: 'src/a.ts', status: 'M' }, { path: 'src/b.ts', status: 'M' }, { path: 'gone.ts', status: 'D' },
    ] });
    await waitFor(() => expect(container.querySelectorAll('.files-panel .file-row')).toHaveLength(4));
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

  it('Escape leaves the file list; a stale or failed load is handled', async () => {
    const { container } = render(SidebarApp);
    const c = makeCommit('e'.repeat(40), 'esc');
    postMsg('logData', logData([c]));
    await waitFor(() => expect(container.querySelector('.commit-row')).not.toBeNull());
    await fireEvent.dblClick(container.querySelector<HTMLElement>('.commit-row')!);

    // A reply for another commit is ignored.
    postMsg('commitDiffData', { hash: 'f'.repeat(40), files: [{ path: 'other.ts', status: 'M' }] });
    postMsg('error', { message: 'bad object' });
    await waitFor(() => expect(container.querySelector('.files-panel')!.textContent).toContain('bad object'));
    expect(container.textContent).not.toContain('other.ts');
    expect(uiStore.errorMessage).toBeNull();

    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(container.querySelector('.files-panel')).toBeNull();
  });

  it('revealCommit with the changes tab opens the file list in place', async () => {
    const { container } = render(SidebarApp);
    const c = makeCommit('9'.repeat(40), 'from compare');
    postMsg('logData', logData([c]));
    await waitFor(() => expect(commitStore.commits).toHaveLength(1));
    postMsg('revealCommit', { hash: c.hash, detailsTab: 'changes' });
    await waitFor(() => expect(container.querySelector('.files-panel')).not.toBeNull());
    expect(uiStore.selectedCommitHash).toBe(c.hash);
    expect(posted()).toContainEqual({ type: 'getCommitDiff', payload: { hash: c.hash } });

    postMsg('commitDiffData', { hash: c.hash, files: [] });
    await waitFor(() => expect(container.querySelector('.files-panel')!.textContent).toContain('This commit changed no files.'));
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
