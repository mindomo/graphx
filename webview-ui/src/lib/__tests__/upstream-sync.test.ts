import { describe, it, expect, beforeEach } from 'vitest';
import { branchStore } from '../stores/branches.svelte';
import { commitStore } from '../stores/commits.svelte';
import {
  bringIn, bringInItems, bringInTooltip, incomingBar, incomingCommitItems, integrator, upstreamSync, upstreamTipHash,
} from '../upstream-sync.svelte';
import type { BranchInfo, Commit, Ref } from '../types';

function commit(hash: string, parents: string[] = [], refs: Ref[] = []): Commit {
  const who = { name: 'A', email: 'a@x.com', date: '2024-01-01T00:00:00Z' };
  return { hash, abbreviatedHash: hash.slice(0, 7), author: who, committer: who, subject: hash, parents, refs };
}

function setBranch(over: Partial<BranchInfo> = {}) {
  const main: BranchInfo = { name: 'main', current: true, ahead: 0, behind: 2, hash: 'aaa', upstream: 'origin/main', ...over };
  branchStore.branches = [main, { name: 'main', remote: 'origin', current: false, ahead: 0, behind: 0, hash: 'up2' }];
  branchStore.head = { detached: false, hash: 'aaa' } as typeof branchStore.head;
}

const posted = () => globalThis.__postedMessages.map(m => m.data as { type: string; payload: unknown });
function answer(type: string, payload: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data: { type, payload } }));
}

beforeEach(() => {
  globalThis.__postedMessages.length = 0;
  setBranch();
  // up2 → up1 → aaa (HEAD); a diverged history adds own → aaa.
  commitStore.commits = [
    commit('up2', ['up1'], [{ type: 'remote-branch', name: 'main', remote: 'origin' }]),
    commit('up1', ['aaa']),
    commit('aaa', ['base'], [{ type: 'head', name: 'main' }]),
  ];
  if (integrator.busy) answer('operationComplete', { operation: 'integrate', success: true });
});

describe('upstreamSync', () => {
  it('reads the checked-out branch against its upstream', () => {
    expect(upstreamSync()).toEqual({ branch: 'main', upstream: 'origin/main', ahead: 0, behind: 2, upstreamHash: 'up2' });
    expect(upstreamTipHash('origin/main')).toBe('up2');
  });

  it('is null without an upstream, with a gone one, or with HEAD detached', () => {
    setBranch({ upstream: undefined });
    expect(upstreamSync()).toBeNull();
    setBranch({ upstreamGone: true });
    expect(upstreamSync()).toBeNull();
    setBranch();
    branchStore.head = { detached: true, hash: 'aaa' } as typeof branchStore.head;
    expect(upstreamSync()).toBeNull();
  });
});

describe('bringing the upstream in', () => {
  it('fast-forwards at once when the branch is only behind, and is busy until the answer', () => {
    const menus: unknown[] = [];
    bringIn(upstreamSync()!, items => menus.push(items));
    expect(menus).toHaveLength(0);
    expect(posted()).toEqual([{ type: 'integrate', payload: { target: 'origin/main', mode: 'ff' } }]);
    expect(integrator.busy).toBe(true);
    integrator.run('origin/main', 'ff');
    expect(posted()).toHaveLength(1);
    answer('operationComplete', { operation: 'checkout', success: true });
    expect(integrator.busy).toBe(true);
    answer('operationComplete', { operation: 'integrate', success: true });
    expect(integrator.busy).toBe(false);
  });

  it('a failure or a conflict ends the busy state too', () => {
    integrator.run('origin/main', 'merge');
    answer('error', { message: 'boom', source: 'integrate' });
    expect(integrator.busy).toBe(false);
    integrator.run('origin/main', 'rebase');
    answer('conflictData', { operation: 'rebase', files: [] });
    expect(integrator.busy).toBe(false);
  });

  it('lets the person choose merge or rebase once diverged', () => {
    setBranch({ ahead: 1 });
    let items: ReturnType<typeof bringInItems> = [];
    bringIn(upstreamSync()!, m => { items = m; });
    expect(posted()).toHaveLength(0);
    expect(items.map(i => i.label)).toEqual(['Merge origin/main into main', 'Rebase main onto origin/main']);
    items[1].action();
    expect(posted()).toEqual([{ type: 'integrate', payload: { target: 'origin/main', mode: 'rebase' } }]);
  });

  it('explains what a click will do', () => {
    expect(bringInTooltip(upstreamSync()!)).toMatch(/^2 commits to pull from origin\/main\. Click to fast-forward main/);
    setBranch({ ahead: 1 });
    expect(bringInTooltip(upstreamSync()!)).toMatch(/^main and origin\/main have diverged: 2 to pull, 1 to push\. Click to choose: merge/);
  });

  it('offers a look at the incoming commits after the choices', () => {
    let shown = false;
    const items = bringInItems(upstreamSync()!, () => { shown = true; });
    expect(items.map(i => (i.separator ? '---' : i.label))).toEqual(['Fast-forward main to origin/main', '---', 'Show the incoming commits']);
    items[2].action();
    expect(shown).toBe(true);
  });
});

describe('an incoming commit\'s menu', () => {
  it('fast-forwards up to it when HEAD is below it', () => {
    const items = incomingCommitItems('up1');
    expect(items.map(i => i.label)).toEqual(['Fast-forward main to this commit']);
    items[0].action();
    expect(posted()).toEqual([{ type: 'integrate', payload: { target: 'up1', mode: 'ff' } }]);
  });

  it('merges or rebases up to it once the branch has its own commits', () => {
    commitStore.commits = [...commitStore.commits.map(c => (c.hash === 'aaa' ? commit('aaa', ['base']) : c)), commit('own', ['aaa'], [{ type: 'head', name: 'main' }])];
    const items = incomingCommitItems('up1');
    expect(items.map(i => i.label)).toEqual(['Merge into main up to this commit', 'Rebase main onto this commit']);
    items[0].action();
    expect(posted()).toEqual([{ type: 'integrate', payload: { target: 'up1', mode: 'merge' } }]);
  });
});

describe('the incoming bar', () => {
  it('shows while behind, hides when dismissed, and comes back with new commits', () => {
    const s = upstreamSync()!;
    expect(incomingBar.shows(s)).toBe(true);
    incomingBar.dismiss(s);
    expect(incomingBar.shows(upstreamSync())).toBe(false);
    setBranch({ behind: 3 });
    branchStore.branches = [branchStore.branches[0], { ...branchStore.branches[1], hash: 'up3' }];
    expect(incomingBar.shows(upstreamSync())).toBe(true);
    setBranch({ behind: 0 });
    expect(incomingBar.shows(upstreamSync())).toBe(false);
  });
});
