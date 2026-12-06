import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({
  activeInput: undefined as unknown,
  editors: [] as Array<{ document: { uri: { toString(): string } }; selection: { active: { line: number } }; revealRange: ReturnType<typeof vi.fn> }>,
  selectionListeners: [] as Array<(e: { textEditor: unknown }) => void>,
  /** What a built-in command does to the modified editor's cursor line. */
  onCommand: (() => {}) as (id: string, args: unknown[]) => void,
  executed: [] as Array<{ id: string; args: unknown[] }>,
  status: [] as string[],
  openRefDiff: vi.fn(async () => {}),
}));

vi.mock('vscode', () => {
  class TabInputTextDiff { constructor(public original: unknown, public modified: unknown) {} }
  const uri = (p: string) => ({ scheme: 'file', fsPath: p, path: p, query: '', toString: () => `file://${p}`, with(c: object) { return { ...this, ...c, toString: () => `git://${p}` }; } });
  return {
    TabInputTextDiff,
    Uri: { file: uri },
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    l10n: { t: (s: string) => s },
    window: {
      tabGroups: { get activeTabGroup() { return { activeTab: H.activeInput ? { input: H.activeInput } : undefined }; } },
      get visibleTextEditors() { return H.editors; },
      onDidChangeTextEditorSelection: (cb: (e: { textEditor: unknown }) => void) => {
        H.selectionListeners.push(cb);
        return { dispose: () => { H.selectionListeners = H.selectionListeners.filter(l => l !== cb); } };
      },
      setStatusBarMessage: (m: string) => { H.status.push(m); return { dispose() {} }; },
    },
    commands: {
      executeCommand: async (id: string, ...args: unknown[]) => { H.executed.push({ id, args }); H.onCommand(id, args); },
    },
  };
});

vi.mock('../diff-opener', () => ({
  openRefDiff: H.openRefDiff,
  abbrevRef: async (_git: unknown, ref: string) => ref.slice(0, 7),
  toGitDiffUri: async (_git: unknown, full: string, _file: string, ref: string) => ({ full, ref }),
  workingTreeDiffUri: async (_git: unknown, full: string) => ({ full, ref: null }),
}));

import * as vscode from 'vscode';
import {
  ChangeNavigator, commitChangeList, diffSide, locateEntry, treeOrder, uncommittedChangeList,
  type ChangeEntry, type ChangeList,
} from '../change-navigator';
import type { GitService } from '../../git/git-service';

const REPO = '/repo';
const gitUri = (rel: string, ref: string) => ({
  scheme: 'git', fsPath: `${REPO}/${rel}`, query: JSON.stringify({ path: `${REPO}/${rel}`, ref }), toString: () => `git:${rel}?${ref}`,
});

function makeEditor(uri: { toString(): string }, line: number) {
  const editor = { document: { uri }, selection: { active: { line } } as { active: { line: number } }, revealRange: vi.fn() };
  return editor;
}

/** Show a diff whose right side is `modified`; the built-in commands move its cursor to `lines[next|previous]`. */
function showDiff(modified: ReturnType<typeof gitUri>, line: number, moves: { next?: number; previous?: number }) {
  const editor = makeEditor(modified, line);
  H.editors = [editor];
  H.activeInput = new (vscode as unknown as { TabInputTextDiff: new (a: unknown, b: unknown) => unknown }).TabInputTextDiff({}, modified);
  H.onCommand = (id) => {
    const to = id.endsWith('nextChange') ? moves.next : id.endsWith('previousChange') ? moves.previous : undefined;
    if (to === undefined || to === editor.selection.active.line) return;
    editor.selection = { active: { line: to } };
    H.selectionListeners.forEach(l => l({ textEditor: editor }));
  };
  return editor;
}

function fakeList(paths: string[], ref = 'c'.repeat(40)): ChangeList & { open: ReturnType<typeof vi.fn> } {
  return {
    repoPath: REPO,
    entries: async () => paths.map(p => ({ path: p })),
    open: vi.fn(async () => {}),
    ownsRef: r => r === ref,
  };
}

let nav: ChangeNavigator;
beforeEach(() => {
  H.activeInput = undefined;
  H.editors = [];
  H.selectionListeners = [];
  H.executed = [];
  H.status = [];
  H.onCommand = () => {};
  H.openRefDiff.mockClear();
  nav = new ChangeNavigator();
  nav.settleMs = 5;
  nav.revealMs = 5;
});

describe('helpers', () => {
  it('treeOrder puts folders before files at each level', () => {
    const paths = ['z.ts', 'src/b.ts', 'src/lib/a.ts', 'a.ts', 'src/a.ts'];
    expect([...paths].sort(treeOrder)).toEqual(['src/lib/a.ts', 'src/a.ts', 'src/b.ts', 'a.ts', 'z.ts']);
  });

  it('diffSide reads git: and file: URIs', () => {
    expect(diffSide(gitUri('a.ts', 'abc') as never)).toEqual({ fsPath: '/repo/a.ts', ref: 'abc' });
    expect(diffSide({ scheme: 'file', fsPath: '/repo/a.ts' } as never)).toEqual({ fsPath: '/repo/a.ts', ref: null });
    expect(diffSide({ scheme: 'untitled' } as never)).toBeNull();
    expect(diffSide({ scheme: 'git', query: 'nope' } as never)).toBeNull();
  });

  it('locateEntry matches the repo-relative path, preferring the staged copy for the index side', () => {
    const entries: ChangeEntry[] = [{ path: 'a.ts', staged: true }, { path: 'a.ts', staged: false }, { path: 'B.ts', staged: false }];
    expect(locateEntry(entries, REPO, { fsPath: '/repo/a.ts', ref: '' })).toBe(0);
    expect(locateEntry(entries, REPO, { fsPath: '/repo/a.ts', ref: null })).toBe(1);
    expect(locateEntry(entries, REPO, { fsPath: '/repo/b.ts', ref: null })).toBe(2); // case-tolerant like samePath
    expect(locateEntry(entries, REPO, { fsPath: '/elsewhere/a.ts', ref: null })).toBe(-1);
  });

  it('uncommitted changes list staged first, then unstaged, each by path', async () => {
    const git = { getUncommittedDiff: vi.fn(async () => ({
      staged: [{ path: 'z.ts', status: 'M' }, { path: 'b.ts', status: 'A' }],
      unstaged: [{ path: 'c.ts', status: 'M' }, { path: 'nested', status: 'N' }, { path: 'a.ts', status: 'U' }],
    })) } as unknown as GitService;
    const list = uncommittedChangeList(REPO, git);
    expect(await list.entries()).toEqual([
      { path: 'b.ts', staged: true }, { path: 'z.ts', staged: true }, { path: 'a.ts', staged: false }, { path: 'c.ts', staged: false },
    ]);
    expect([null, '', '4b825dc642cb6eb9a060e54bf8d69288fbee4904'].every(r => list.ownsRef(r))).toBe(true);
    expect(list.ownsRef('abc1234')).toBe(false);

    await list.open({ path: 'b.ts', staged: true });
    expect(H.executed.at(-1)).toEqual({ id: 'vscode.diff', args: [{ full: expect.stringContaining('b.ts'), ref: 'HEAD' }, { full: expect.stringContaining('b.ts'), ref: '' }, 'b.ts (changeNavIndex)'] });
    await list.open({ path: 'c.ts', staged: false });
    expect(H.executed.at(-1)!.args.slice(0, 2)).toEqual([{ full: expect.stringContaining('c.ts'), ref: '' }, { full: expect.stringContaining('c.ts'), ref: null }]);
  });

  it('a commit list loads once in tree order and diffs each file against the first parent', async () => {
    const hash = 'a'.repeat(40);
    const git = {
      showCommitFiles: vi.fn(async () => [{ path: 'z.ts', status: 'M' }, { path: 'src/new.ts', status: 'R', oldPath: 'src/old.ts' }]),
      resolveDiffBaseRef: vi.fn(async () => 'p'.repeat(40)),
    } as unknown as GitService;
    const list = commitChangeList(REPO, git, hash);
    expect((await list.entries()).map(e => e.path)).toEqual(['src/new.ts', 'z.ts']);
    await list.entries();
    expect(git.showCommitFiles).toHaveBeenCalledTimes(1);
    expect(list.ownsRef(hash.slice(0, 7))).toBe(true);
    expect(list.ownsRef('4b825dc642cb6eb9a060e54bf8d69288fbee4904')).toBe(true);
    expect(list.ownsRef(null)).toBe(false);

    await list.open({ path: 'src/new.ts', oldPath: 'src/old.ts' });
    expect(H.openRefDiff).toHaveBeenCalledWith(git, { repoPath: REPO, file: 'src/new.ts', oldPath: 'src/old.ts', leftRef: 'p'.repeat(40), rightRef: hash, title: 'src/new.ts (aaaaaaa)' });
  });
});

describe('ChangeNavigator', () => {
  const ref = 'c'.repeat(40);

  it('runs the built-in command when no diff editor is active', async () => {
    await nav.next();
    expect(H.executed.map(e => e.id)).toEqual(['workbench.action.compareEditor.nextChange']);
  });

  it('stays in the file while there is a further change', async () => {
    const list = fakeList(['a.ts', 'b.ts'], ref);
    nav.remember(list);
    showDiff(gitUri('a.ts', ref), 10, { next: 20 });
    await nav.next();
    expect(list.open).not.toHaveBeenCalled();
  });

  it('opens the next file when the diff editor would wrap around', async () => {
    const list = fakeList(['a.ts', 'b.ts'], ref);
    nav.remember(list);
    showDiff(gitUri('a.ts', ref), 30, { next: 4 }); // wrapped back to the first change
    await nav.next();
    expect(list.open).toHaveBeenCalledWith({ path: 'b.ts' });
  });

  it('also moves on from a file with a single change (the cursor stays put)', async () => {
    const list = fakeList(['a.ts', 'b.ts'], ref);
    nav.remember(list);
    showDiff(gitUri('a.ts', ref), 7, {});
    await nav.next();
    expect(list.open).toHaveBeenCalledWith({ path: 'b.ts' });
  });

  it('opens the previous file at its last change', async () => {
    const list = fakeList(['a.ts', 'b.ts'], ref);
    nav.remember(list);
    showDiff(gitUri('b.ts', ref), 5, { previous: 40 }); // wrapped to the last change
    list.open.mockImplementation(async () => { showDiff(gitUri('a.ts', ref), 12, { previous: 50 }); });
    await nav.previous();
    expect(list.open).toHaveBeenCalledWith({ path: 'a.ts' });
    expect(H.executed.at(-1)!.id).toBe('workbench.action.compareEditor.previousChange');
    expect(H.editors[0].selection.active.line).toBe(50);
  });

  it('stays at the last change of the last file, and says so', async () => {
    const list = fakeList(['a.ts', 'b.ts'], ref);
    nav.remember(list);
    const editor = showDiff(gitUri('b.ts', ref), 30, { next: 4 });
    const saved = editor.selection;
    await nav.next();
    expect(list.open).not.toHaveBeenCalled();
    expect(editor.selection).toBe(saved);
    expect(editor.revealRange).toHaveBeenCalled();
    expect(H.status).toEqual(['changeNavLast']);
  });

  it('keeps the wrap-around for a diff that belongs to no list', async () => {
    const list = fakeList(['a.ts'], ref);
    nav.remember(list);
    const editor = showDiff(gitUri('other.ts', 'd'.repeat(40)), 30, { next: 4 });
    await nav.next();
    expect(list.open).not.toHaveBeenCalled();
    expect(editor.selection.active.line).toBe(4);
    expect(H.status).toEqual([]);
  });

  it('falls back to the uncommitted changes for a Source Control diff', async () => {
    const git = { getUncommittedDiff: vi.fn(async () => ({ staged: [], unstaged: [{ path: 'a.ts', status: 'M' }, { path: 'b.ts', status: 'M' }] })) } as unknown as GitService;
    nav.setRepoResolver(p => (p.startsWith(REPO) ? { repoPath: REPO, git } : null));
    nav.remember(fakeList(['x.ts'], ref)); // an older commit list doesn't own the working tree
    const fileUri = { scheme: 'file', fsPath: '/repo/a.ts', toString: () => 'file:///repo/a.ts' };
    showDiff(fileUri as never, 9, {});
    await nav.next();
    expect(H.executed.at(-1)).toEqual({ id: 'vscode.diff', args: [expect.objectContaining({ ref: '' }), expect.objectContaining({ ref: null }), 'b.ts (changeNavWorkingTree)'] });
  });
});
