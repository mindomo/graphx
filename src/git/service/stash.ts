// Stash changes (the list is in refs).
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';

export const stashMethods = {
  async stashSave(this: GitService, message?: string, includeUntracked?: boolean, keepIndex?: boolean): Promise<void> {
    const args = ['stash', 'push'];
    if (message) {
      args.push('-m', message);
    }
    if (includeUntracked) {
      args.push('--include-untracked');
    }
    if (keepIndex) {
      args.push('--keep-index');
    }
    await this.exec(args);
  },

  async stashApply(this: GitService, index: number): Promise<void> {
    if (!Number.isInteger(index) || index < 0) throw new Error('Invalid stash index');
    await this.exec(['stash', 'apply', `stash@{${index}}`]);
  },

  async stashPop(this: GitService, index: number): Promise<void> {
    if (!Number.isInteger(index) || index < 0) throw new Error('Invalid stash index');
    await this.exec(['stash', 'pop', `stash@{${index}}`]);
  },

  async stashDrop(this: GitService, index: number): Promise<void> {
    if (!Number.isInteger(index) || index < 0) throw new Error('Invalid stash index');
    await this.exec(['stash', 'drop', `stash@{${index}}`]);
  },

  async stashRename(this: GitService, index: number, newMessage: string): Promise<void> {
    if (!Number.isInteger(index) || index < 0) throw new Error('Invalid stash index');
    const ref = `stash@{${index}}`;
    const sha = (await this.exec(['rev-parse', ref])).trim();
    // Renaming a stash means re-storing the same commit under a new reflog
    // subject; `stash store` only prepends a fresh entry when the stored sha
    // differs from the current tip, so it must come *after* the drop (storing
    // the tip's own sha is a no-op and would leave the name unchanged).
    // Capture the original subject first so that if `store` fails after the
    // drop, we can put the stash back instead of stranding it as a dangling
    // commit (the data-loss window of an unguarded drop-then-store).
    const original = (await this.exec(['log', '-1', '--format=%s', sha])).trim();
    await this.exec(['stash', 'drop', ref]);
    try {
      await this.exec(['stash', 'store', '-m', newMessage, sha]);
    } catch (err) {
      await this.exec(['stash', 'store', '-m', original, sha]).catch(() => { /* best effort */ });
      throw err;
    }
  },

  async stashRestoreFiles(this: GitService, index: number, paths: string[]): Promise<void> {
    if (!Number.isInteger(index) || index < 0) throw new Error('Invalid stash index');
    if (!paths || paths.length === 0) throw new Error('No paths to restore');
    for (const p of paths) {
      this.assertSafePath(p, 'stash restore');
    }
    await this.exec(['restore', `--source=stash@{${index}}`, '--', ...paths]);
  },
};
