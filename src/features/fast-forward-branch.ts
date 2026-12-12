// `gitGraphPlus.fastForwardBranch`: a local branch's right-click "Fast-Forward
// to <upstream>" (Branches view, the sidebar graph's branch picker). Moves the
// branch to its already-fetched upstream wherever it is checked out: nowhere
// (only the ref), here (`merge --ff-only --autostash`), or in another worktree
// (the same merge run there, after asking when that worktree has changes).

import * as vscode from 'vscode';
import type { GitService, FastForwardPlan } from '../git/git-service';
import { t } from '../utils/l10n';

/** Fast-forwards `branch`, reporting the outcome; true when the branch moved. */
export async function fastForwardBranch(git: GitService, branch: string): Promise<boolean> {
  try {
    const plan = await git.fastForwardPlan(branch);
    if (!plan.ok) {
      if (plan.reason === 'upToDate') void vscode.window.showInformationMessage(refusal(plan, branch));
      else void vscode.window.showErrorMessage(refusal(plan, branch));
      return false;
    }
    const { upstream, place } = plan;
    if (place.kind === 'worktree' && await git.isDirty(place.path)) {
      const go = t('fastForwardAnyway');
      const choice = await vscode.window.showWarningMessage(t('fastForwardDirtyWorktree', branch, place.path), { modal: true }, go);
      if (choice !== go) return false;
    }
    await git.fastForwardBranch(branch, upstream, place);
    void vscode.window.showInformationMessage(place.kind === 'worktree'
      ? t('fastForwardedInWorktree', branch, upstream, place.path)
      : t('fastForwarded', branch, upstream));
    return true;
  } catch (err) {
    void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
    return false;
  }
}

function refusal(plan: Extract<FastForwardPlan, { ok: false }>, branch: string): string {
  switch (plan.reason) {
    case 'upToDate': return t('fastForwardUpToDate', branch, plan.upstream);
    case 'noBranch': return t('fastForwardNoBranch', branch);
    case 'noUpstream': return t('fastForwardNoUpstream', branch);
    case 'diverged': return t('fastForwardDiverged', branch, plan.upstream);
    case 'missingWorktree': return t('fastForwardMissingWorktree', branch, plan.path);
  }
}
