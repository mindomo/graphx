import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => {
  class TreeItem {
    contextValue?: string;
    iconPath?: unknown;
    description?: string | boolean;
    tooltip?: string;
    resourceUri?: unknown;
    command?: { command: string; title: string; arguments?: unknown[] };
    constructor(public label: string, public collapsibleState: number) {}
  }
  class ThemeIcon {
    static File = new ThemeIcon('file');
    static Folder = new ThemeIcon('folder');
    constructor(public id: string) {}
  }
  class ThemeColor { constructor(public id: string) {} }
  class FileDecoration { constructor(public badge?: string, public tooltip?: string, public color?: ThemeColor) {} }
  class EventEmitter {
    private listeners: Array<(arg: unknown) => void> = [];
    event = (cb: (arg: unknown) => void) => { this.listeners.push(cb); return { dispose: () => {} }; };
    fire = (arg?: unknown) => { this.listeners.forEach(l => l(arg)); };
    dispose = () => { this.listeners = []; };
  }
  type U = { scheme: string; path: string; query: string; with(c: Partial<U>): U };
  const mk = (scheme: string, p: string, query: string): U => ({
    scheme, path: p, query,
    with(c) { return mk(c.scheme ?? this.scheme, c.path ?? this.path, c.query ?? this.query); },
  });
  return {
    TreeItem, ThemeIcon, ThemeColor, FileDecoration, EventEmitter,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { file: (p: string) => mk('file', p.replace(/\\/g, '/'), ''), parse: (s: string) => { const [scheme, rest] = s.split(':'); const [p, q = ''] = rest.split('?'); return mk(scheme, p, q); } },
    l10n: { t: (s: string, ...args: unknown[]) => args.length ? `${s}(${args.join(',')})` : s },
  };
});

import * as vscode from 'vscode';
import {
  buildFileTree,
  ChangeSetTreeProvider,
  ChangeDecorationProvider,
  CHANGE_URI_SCHEME,
  statusLetter,
  type ChangeSet,
  type ChangeNode,
} from '../changed-files-view';
import type { GitService } from '../../git/git-service';
import type { Commit } from '../../git/types';

const git = {} as GitService;

function changeSet(over: Partial<ChangeSet> = {}): ChangeSet {
  return {
    repoPath: '/repo',
    git,
    title: 'abc1234 Fix',
    diffLabel: 'abc1234',
    leftRef: null,
    rightRef: 'abc1234full',
    files: [],
    ...over,
  };
}

function commit(hash: string, subject: string): Commit {
  const who = { name: 'Ann', email: 'ann@example.com', date: '2024-01-01T00:00:00Z' };
  return { hash, abbreviatedHash: hash.slice(0, 7), author: who, committer: who, subject, body: '', parents: [], refs: [] };
}

const labels = (nodes: ChangeNode[]) => nodes.map(n => n.label);

describe('buildFileTree', () => {
  it('groups by folder and compacts single-child folder chains', () => {
    const root = buildFileTree([
      { path: 'src/git/a.ts', status: 'M' },
      { path: 'src/git/b.ts', status: 'A' },
      { path: 'README.md', status: 'M' },
    ]);
    expect([...root.dirs.keys()]).toEqual(['src/git']);
    const srcGit = root.dirs.get('src/git')!;
    expect(srcGit.path).toBe('src/git');
    expect(srcGit.files.map(f => f.path)).toEqual(['src/git/a.ts', 'src/git/b.ts']);
    expect(root.files.map(f => f.path)).toEqual(['README.md']);
  });

  it('stops compacting where a folder has files or several subfolders', () => {
    const root = buildFileTree([
      { path: 'a/x.ts', status: 'M' },
      { path: 'a/b/y.ts', status: 'M' },
      { path: 'a/c/z.ts', status: 'M' },
    ]);
    const a = root.dirs.get('a')!;
    expect([...a.dirs.keys()].sort()).toEqual(['b', 'c']);
    expect(a.files.map(f => f.path)).toEqual(['a/x.ts']);
  });

  it('keeps every level when compact is off', () => {
    const root = buildFileTree([{ path: 'a/b/c.ts', status: 'M' }], false);
    expect([...root.dirs.keys()]).toEqual(['a']);
    expect([...root.dirs.get('a')!.dirs.keys()]).toEqual(['b']);
  });
});

describe('ChangeSetTreeProvider', () => {
  it('shows nothing without a change set, and a message for an empty one', () => {
    const p = new ChangeSetTreeProvider();
    expect(p.getChildren()).toEqual([]);
    p.setChangeSet(changeSet());
    expect(labels(p.getChildren())).toEqual(['noFilesChanged']);
  });

  it('lists folders before files, each sorted, with file rows opening the diff', () => {
    const p = new ChangeSetTreeProvider();
    const cs = changeSet({ files: [
      { path: 'z.ts', status: 'M' },
      { path: 'lib/b.ts', status: 'D' },
      { path: 'a.ts', status: 'A' },
      { path: 'lib/a.ts', status: 'R100', oldPath: 'old/a.ts' },
    ] });
    p.setChangeSet(cs);
    const roots = p.getChildren();
    expect(labels(roots)).toEqual(['lib', 'a.ts', 'z.ts']);
    const lib = p.getChildren(roots[0]);
    expect(labels(lib)).toEqual(['a.ts', 'b.ts']);
    const renamed = lib[0] as ChangeNode & { file: { path: string }; command: { command: string; arguments: unknown[] } };
    expect(renamed.command.command).toBe('gitGraphPlus.openChange');
    expect(renamed.command.arguments[0]).toBe(renamed);
    expect(renamed.contextValue).toBe('changedFile');
    expect(renamed.tooltip).toContain('old/a.ts → lib/a.ts');
    const uri = renamed.resourceUri as unknown as { scheme: string; path: string; query: string };
    expect(uri.scheme).toBe(CHANGE_URI_SCHEME);
    expect(uri.path.endsWith('/repo/lib/a.ts')).toBe(true);
    expect(uri.query).toBe('status=R');
  });

  it('list mode flattens files by name and shows the folder as the description', () => {
    const p = new ChangeSetTreeProvider();
    p.setChangeSet(changeSet({ files: [
      { path: 'src/zeta.ts', status: 'M' },
      { path: 'docs/alpha.md', status: 'M' },
      { path: 'top.txt', status: 'A' },
    ] }));
    p.setViewMode('list');
    const rows = p.getChildren();
    expect(labels(rows)).toEqual(['alpha.md', 'top.txt', 'zeta.ts']);
    expect(rows.map(r => r.description)).toEqual(['docs', undefined, 'src']);
  });

  it('fires a change when the set or the view mode changes (and not for the same mode)', () => {
    const p = new ChangeSetTreeProvider();
    const listener = vi.fn();
    p.onDidChangeTreeData(listener);
    p.setChangeSet(changeSet());
    p.setViewMode('list');
    p.setViewMode('list');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('compare sets show commit groups above an expanded files group', () => {
    const p = new ChangeSetTreeProvider();
    const cs = changeSet({
      files: [{ path: 'a.ts', status: 'M' }],
      commitGroups: [
        { label: 'ahead', icon: 'arrow-up', commits: [commit('1111111aaaa', 'F2'), commit('2222222bbbb', 'F1')], total: 5 },
        { label: 'behind', icon: 'arrow-down', commits: [], total: 0 },
      ],
    });
    p.setChangeSet(cs);
    const roots = p.getChildren();
    expect(labels(roots)).toEqual(['ahead', 'behind', 'filesChangedOne']);
    expect(roots[0].collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);
    expect(roots[1].collapsibleState).toBe(vscode.TreeItemCollapsibleState.None);
    expect(roots[2].collapsibleState).toBe(vscode.TreeItemCollapsibleState.Expanded);

    const ahead = p.getChildren(roots[0]);
    // Capped list: the hidden remainder is summarised.
    expect(labels(ahead)).toEqual(['F2', 'F1', 'moreCommits(3)']);
    expect(ahead[0].description).toBe('1111111 · Ann');
    expect((ahead[0] as { command?: { command: string } }).command?.command).toBe('gitGraphPlus.showChangedCommit');
    expect(labels(p.getChildren(roots[2]))).toEqual(['a.ts']);
  });
});

describe('ChangeDecorationProvider', () => {
  const dp = new ChangeDecorationProvider();
  const uri = (scheme: string, query: string) => ({ scheme, query, path: '/repo/a.ts' }) as unknown as vscode.Uri;

  it('badges a row with its status letter and the SCM colour', () => {
    const d = dp.provideFileDecoration(uri(CHANGE_URI_SCHEME, 'status=A')) as unknown as { badge: string; color: { id: string } };
    expect(d.badge).toBe('A');
    expect(d.color.id).toBe('gitDecoration.addedResourceForeground');
    const del = dp.provideFileDecoration(uri(CHANGE_URI_SCHEME, 'status=D')) as unknown as { badge: string; color: { id: string } };
    expect(del.color.id).toBe('gitDecoration.deletedResourceForeground');
  });

  it('ignores other schemes and folder rows (no status)', () => {
    expect(dp.provideFileDecoration(uri('file', 'status=M'))).toBeUndefined();
    expect(dp.provideFileDecoration(uri(CHANGE_URI_SCHEME, ''))).toBeUndefined();
  });

  it('statusLetter normalises name-status codes', () => {
    expect(statusLetter('R087')).toBe('R');
    expect(statusLetter('')).toBe('M');
    expect(statusLetter('m')).toBe('M');
  });
});
