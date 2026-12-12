import { describe, it, expect, vi, beforeEach } from 'vitest';

const win = vi.hoisted(() => ({
  showInformationMessage: vi.fn(),
  showErrorMessage: vi.fn(),
  showWarningMessage: vi.fn(),
}));
vi.mock('vscode', () => ({ window: win, l10n: { t: (s: string) => s } }));

import type { GitService, FastForwardPlan } from '../../git/git-service';
import { fastForwardBranch } from '../fast-forward-branch';

function fakeGit(plan: FastForwardPlan, dirty = false) {
  return {
    fastForwardPlan: vi.fn(async () => plan),
    isDirty: vi.fn(async () => dirty),
    fastForwardBranch: vi.fn(async () => {}),
  };
}
const run = (git: ReturnType<typeof fakeGit>) => fastForwardBranch(git as unknown as GitService, 'topic');

describe('fastForwardBranch command', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('fast-forwards where the plan says, without asking when that is not a dirty worktree', async () => {
    const git = fakeGit({ ok: true, upstream: 'origin/topic', place: { kind: 'ref' } });
    expect(await run(git)).toBe(true);
    expect(git.isDirty).not.toHaveBeenCalled();
    expect(win.showWarningMessage).not.toHaveBeenCalled();
    expect(git.fastForwardBranch).toHaveBeenCalledWith('topic', 'origin/topic', { kind: 'ref' });
    expect(win.showInformationMessage).toHaveBeenCalledWith('fastForwarded');
  });

  it('runs in a clean other worktree without asking', async () => {
    const place = { kind: 'worktree', path: '/wt' } as const;
    const git = fakeGit({ ok: true, upstream: 'origin/topic', place });
    expect(await run(git)).toBe(true);
    expect(git.isDirty).toHaveBeenCalledWith('/wt');
    expect(win.showWarningMessage).not.toHaveBeenCalled();
    expect(git.fastForwardBranch).toHaveBeenCalledWith('topic', 'origin/topic', place);
    expect(win.showInformationMessage).toHaveBeenCalledWith('fastForwardedInWorktree');
  });

  it('asks before touching a worktree with uncommitted changes, and stops when declined', async () => {
    const git = fakeGit({ ok: true, upstream: 'origin/topic', place: { kind: 'worktree', path: '/wt' } }, true);
    win.showWarningMessage.mockResolvedValueOnce(undefined);
    expect(await run(git)).toBe(false);
    expect(win.showWarningMessage).toHaveBeenCalledWith('fastForwardDirtyWorktree', { modal: true }, 'fastForwardAnyway');
    expect(git.fastForwardBranch).not.toHaveBeenCalled();

    win.showWarningMessage.mockResolvedValueOnce('fastForwardAnyway');
    expect(await run(git)).toBe(true);
    expect(git.fastForwardBranch).toHaveBeenCalledOnce();
  });

  it('reports why it cannot, and git failures, without moving anything', async () => {
    const diverged = fakeGit({ ok: false, reason: 'diverged', upstream: 'origin/topic' });
    expect(await run(diverged)).toBe(false);
    expect(win.showErrorMessage).toHaveBeenCalledWith('fastForwardDiverged');
    expect(diverged.fastForwardBranch).not.toHaveBeenCalled();

    expect(await run(fakeGit({ ok: false, reason: 'upToDate', upstream: 'origin/topic' }))).toBe(false);
    expect(win.showInformationMessage).toHaveBeenCalledWith('fastForwardUpToDate');

    const failing = fakeGit({ ok: true, upstream: 'origin/topic', place: { kind: 'here' } });
    failing.fastForwardBranch.mockRejectedValueOnce(new Error('Not possible to fast-forward'));
    expect(await run(failing)).toBe(false);
    expect(win.showErrorMessage).toHaveBeenCalledWith('Not possible to fast-forward');
  });
});
