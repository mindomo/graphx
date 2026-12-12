import { describe, it, expect, vi } from 'vitest';
import { branchMenuItems } from '../branch-menu';
import type { BranchInfo } from '../types';

const branch = (over: Partial<BranchInfo>): BranchInfo => ({ name: 'topic', current: false, ahead: 0, behind: 0, hash: 'abc', ...over });
const ffItem = (b: BranchInfo, current: string | null = 'main') => {
  const run = vi.fn();
  const item = branchMenuItems(b, current, run, () => {}).find(i => i.label.includes('Fast-Forward'));
  return { item, run };
};

describe('branchMenuItems: Fast-Forward to upstream', () => {
  it('is offered for a local branch behind its upstream, checked out or not', () => {
    for (const b of [branch({ upstream: 'origin/topic', behind: 2 }), branch({ upstream: 'origin/topic', behind: 2, current: true })]) {
      const { item, run } = ffItem(b, b.current ? 'topic' : 'main');
      expect(item?.label).toBe("Fast-Forward to 'origin/topic'");
      expect(item?.disabled).toBeFalsy();
      item!.action();
      expect(run).toHaveBeenCalledWith('fastForwardBranch', { branch: { name: 'topic' } });
    }
  });

  it('is disabled when the branch has diverged from its upstream', () => {
    const { item } = ffItem(branch({ upstream: 'origin/topic', behind: 2, ahead: 1 }));
    expect(item?.disabled).toBe(true);
  });

  it('is absent when there is nothing to fast-forward to', () => {
    expect(ffItem(branch({ upstream: 'origin/topic' })).item).toBeUndefined();
    expect(ffItem(branch({ behind: 2 })).item).toBeUndefined();
    expect(ffItem(branch({ upstream: 'origin/topic', behind: 2, upstreamGone: true })).item).toBeUndefined();
    expect(ffItem(branch({ name: 'origin/topic', remote: 'origin', behind: 2 })).item).toBeUndefined();
  });
});
