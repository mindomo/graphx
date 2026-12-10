import { describe, it, expect } from 'vitest';
import { dotCard, labelCard, type LabelCardContext } from '../cards';
import type { BranchInfo } from '../../types';

const branch = (name: string, extra: Partial<BranchInfo> = {}): BranchInfo => ({ name, current: false, ahead: 0, behind: 0, hash: 'h', ...extra });

function ctx(extra: Partial<LabelCardContext> = {}): LabelCardContext {
  const main = branch('main', { current: true, upstream: 'origin/main', ahead: 2, behind: 3 });
  return {
    branches: [main, branch('dev', { upstream: 'origin/dev', behind: 1 }), branch('lonely'), branch('hotfix'), branch('origin/main', { remote: 'origin' })],
    current: main,
    worktrees: new Map([['hotfix', '../app-hotfix']]),
    tagMessages: new Map([['v1', 'Release 1'], ['v0', undefined]]),
    subject: 'WIP on main: tidy',
    ...extra,
  };
}

describe('labelCard', () => {
  it('explains the current branch with what there is to push and to pull', () => {
    const card = labelCard({ type: 'head', name: 'main' }, ctx());
    expect(card.kind).toBe('Current branch');
    expect(card.title).toBe('main');
    expect(card.facts.map(f => [f.mark, f.tone, f.text])).toEqual([
      ['↑', 'up', '2 commits to push: on this branch, not on origin/main yet'],
      ['↓', 'down', '3 commits to pull: on origin/main, not here yet'],
    ]);
    expect(card.hints.map(h => h.key)).toEqual(['Click', 'Right-click']);
  });

  it('tells a local branch, one in another worktree and an unpublished one apart', () => {
    expect(labelCard({ type: 'branch', name: 'dev' }, ctx()).facts[0].text).toBe('1 commit to pull: on origin/dev, not here yet');
    expect(labelCard({ type: 'branch', name: 'dev' }, ctx()).hints.map(h => h.text)).toContain('Check out');
    const wt = labelCard({ type: 'branch', name: 'hotfix' }, ctx());
    expect(wt.kind).toBe('Branch in another worktree');
    expect(wt.facts[0].text).toBe('../app-hotfix');
    expect(labelCard({ type: 'branch', name: 'lonely' }, ctx()).facts[0].text).toBe('Not published: it has no upstream');
  });

  it('names the upstream of the current branch, and the cloud chip standing for it', () => {
    const up = labelCard({ type: 'remote-branch', name: 'main', remote: 'origin' }, ctx());
    expect(up.kind).toBe('Remote branch · your upstream');
    expect(up.facts[0].text).toBe('3 commits to pull: on origin/main, not here yet');
    expect(up.hints[1].text).toBe('Merge or rebase main with it');
    // Only behind: a fast-forward. Nothing to pull: no double-click hint.
    const withMain = (main: BranchInfo) => ctx({ current: main, branches: [main, branch('origin/main', { remote: 'origin' })] });
    const behindOnly = withMain(branch('main', { current: true, upstream: 'origin/main', behind: 3 }));
    expect(labelCard({ type: 'remote-branch', name: 'main', remote: 'origin' }, behindOnly).hints[1].text).toBe('Fast-forward main to it');
    const inSync = withMain(branch('main', { current: true, upstream: 'origin/main' }));
    expect(labelCard({ type: 'remote-branch', name: 'main', remote: 'origin' }, inSync).hints).toHaveLength(1);
    const chip = labelCard({ type: 'head', name: 'main' }, ctx(), true);
    expect(chip.title).toBe('origin/main');
    expect(chip.kind).toBe('Your upstream, at this commit');
    // Another branch's cloud chip is that branch's upstream, not yours.
    expect(labelCard({ type: 'branch', name: 'dev' }, ctx(), true).kind).toBe('Upstream of dev, at this commit');
    const other = labelCard({ type: 'remote-branch', name: 'sso', remote: 'origin' }, ctx());
    expect(other.body).toBe('On origin only: no local branch tracks it.');
  });

  it('explains tags (with an annotation), stashes and a detached HEAD', () => {
    expect(labelCard({ type: 'tag', name: 'v1' }, ctx()).facts).toEqual([{ mark: '✎', tone: 'muted', text: 'Release 1' }]);
    expect(labelCard({ type: 'tag', name: 'v0' }, ctx()).facts).toEqual([]);
    expect(labelCard({ type: 'stash', name: 'stash@{0}' }, ctx()).body).toBe('WIP on main: tidy');
    expect(labelCard({ type: 'head', name: 'HEAD' }, ctx({ current: undefined })).kind).toBe('Detached HEAD');
  });
});

describe('dotCard', () => {
  const base = { state: undefined, onBranch: true, parents: 1, children: 1, branch: 'main', upstream: 'origin/main' } as const;
  it('says what kind of commit a node is', () => {
    expect(dotCard({ ...base, state: 'out' }).title).toBe('Outgoing: not pushed yet');
    expect(dotCard({ ...base, state: 'in' }).body).toBe('On origin/main but not in main. Pull to get it.');
    expect(dotCard({ ...base, parents: 2 }).title).toBe('Merge commit');
    expect(dotCard({ ...base, children: 2 }).title).toBe('Where lines split off');
    expect(dotCard({ ...base, state: 'merged' }).title).toBe('Merged in from another branch');
    expect(dotCard({ ...base, onBranch: false }).title).toBe('On another branch');
    expect(dotCard(base).title).toBe('On your branch and on origin/main');
    expect(dotCard({ ...base, upstream: null }).title).toBe('On main');
  });
});
